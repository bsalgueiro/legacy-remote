/*
 * Legacy Remote: graph view for Logic's Channel EQ.
 *
 * Mackie Control has no graphics: Logic only sends text. In EQ mode (press EQ
 * twice: the selected track's Channel EQ) and with Name/Value on, the displays
 * show each parameter's short name on line 1 and its value on line 2, spread
 * over the strips. This view finds the Channel EQ parameters by name, draws the
 * curve from their values and turns dragging a band into V-Pot turns.
 *
 * V-Pots are relative and Logic's step size varies (about 8% of frequency or
 * 0.3 dB per step, larger when turning fast), so dragging sets a target and the
 * view keeps turning until the value Logic reports is as close as it gets.
 *
 * Two Logic quirks the view works around (Logic 11 and 12):
 * - After a turn Logic shows the new value with the parameter's long name for
 *   about a second, then may redraw the cell with the value from before. So
 *   after turning, only those live values count until the view has Logic
 *   redraw everything (Name/Value off and on again: "resync").
 * - Entering EQ mode with Name/Value already on, Logic can show the first
 *   unit's text on every unit. A name found on two units means the displays
 *   can't be trusted: the view turns nothing and resyncs.
 *
 * ES5 only, like surface.js. surface.js creates the view and feeds it the
 * display lines: see createEqView() at the bottom.
 */
(function () {
  'use strict';

  var LR = window.LR = window.LR || {};

  var LCD_CELL = 7;
  var PER_UNIT = 8;
  var F_MIN = 20, F_MAX = 20000;
  var G_RANGE = 24;          // dB shown above and below 0 (Channel EQ's own range)
  var MIN_FOUND = 8;         // parameters that must be on the displays to call it a Channel EQ
  var CLOSE_DELAY = 1200;    // ms the EQ must stay off the displays before the view closes
  var TICK = 40;             // ms between control/draw passes
  var WAIT_REPLY = 300;      // ms to wait for Logic to report a turn before turning again
  var MAX_TURN = 8;          // most V-Pot steps sent at once
  var SETTLE = 1500;         // ms after the last turn before asking Logic to redraw (see resync)

  // Channel EQ parameters as Logic abbreviates them on a Mackie display.
  var BANDS = [
    { id: 'lc', label: 'Low Cut', type: 'lowcut', color: '#9aa3ad', f: 'LoCutF', s: 'LoCutS', q: 'LoCutQ', on: 'LCO/Of' },
    { id: 'ls', label: 'Low Shelf', type: 'lowshelf', color: '#e8643c', f: 'LoShF', g: 'LoShGa', q: 'LoShQ', on: 'LSO/Of' },
    { id: 'p1', label: 'Peak 1', type: 'peak', color: '#e8a93a', f: 'Peak1F', g: 'Pea1Ga', q: 'Peak1Q', on: 'Pe1On/' },
    { id: 'p2', label: 'Peak 2', type: 'peak', color: '#c9d63c', f: 'Peak2F', g: 'Pea2Ga', q: 'Peak2Q', on: 'Pe2On/' },
    { id: 'p3', label: 'Peak 3', type: 'peak', color: '#45c46e', f: 'Peak3F', g: 'Pea3Ga', q: 'Peak3Q', on: 'Pe3On/' },
    { id: 'p4', label: 'Peak 4', type: 'peak', color: '#3cbcd0', f: 'Peak4F', g: 'Pea4Ga', q: 'Peak4Q', on: 'Pe4On/' },
    { id: 'hs', label: 'High Shelf', type: 'highshelf', color: '#5585ec', f: 'HiShF', g: 'HiShGa', q: 'HiShQ', on: 'HSO/Of' },
    { id: 'hc', label: 'High Cut', type: 'highcut', color: '#a874e4', f: 'HiCutF', s: 'HiCutS', q: 'HiCutQ', on: 'HCO/Of' }
  ];

  // Starting guesses for one V-Pot step, in "units": log for frequency and Q,
  // dB for gain. Refined from what Logic reports.
  var STEP = { f: Math.log(1.08), q: Math.log(1.1), g: 0.3 };
  var RANGE = { f: [F_MIN, F_MAX], g: [-G_RANGE, G_RANGE], q: [0.1, 100] };

  function now() {
    return new Date().getTime();
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function trim(text) {
    return text.replace(/^\s+|\s+$/g, '');
  }

  // ---------- reading values ----------

  // "20.0Hz", "1040Hz", "20000", "1.20kHz", "+0.3 dB", "-0.1dB", "0.71", "12"
  function parseNumber(text) {
    var m = /([-+]?\d+(?:\.\d+)?)\s*(k)?/i.exec(text);
    if (!m) {
      return null;
    }
    var v = parseFloat(m[1]);
    return m[2] ? v * 1000 : v;
  }

  function parseOn(text) {
    if (/^on/i.test(text)) {
      return true;
    }
    if (/^off/i.test(text)) {
      return false;
    }
    return null;
  }

  function parseValue(kind, text) {
    return kind === 'on' ? parseOn(text) : parseNumber(text);
  }

  // ---------- curve ----------

  // |a(jw)^2 + b(jw) + c|
  function quad(a, b, c, w) {
    var re = c - a * w * w, im = b * w;
    return Math.sqrt(re * re + im * im);
  }

  // A cut filter's response at w = f / cutoff (w < 1 is the stop band):
  // Butterworth of the slope's order, with a 2nd-order resonance from Q.
  function cutGain(w, slope, q) {
    var order = Math.max(1, Math.round(slope / 6));
    var mag = 1 / Math.sqrt(1 + Math.pow(1 / w, 2 * order));
    if (order >= 2 && q > 0) {
      var withQ = w * w / quad(1, 1 / q, 1, w);
      var flat = w * w / quad(1, Math.SQRT2, 1, w);
      mag *= withQ / flat;
    }
    return mag;
  }

  // One band's contribution in dB at frequency f.
  function bandDb(b, f) {
    var w = f / b.vf, q = b.vq > 0 ? b.vq : 0.71, A, s, mag;
    switch (b.type) {
      case 'peak':
        A = Math.pow(10, b.vg / 40);
        mag = quad(1, A / q, 1, w) / quad(1, 1 / (A * q), 1, w);
        break;
      case 'lowshelf':
        A = Math.pow(10, b.vg / 40);
        s = Math.sqrt(A) / q;
        mag = A * quad(1, s, A, w) / quad(A, s, 1, w);
        break;
      case 'highshelf':
        A = Math.pow(10, b.vg / 40);
        s = Math.sqrt(A) / q;
        mag = A * quad(A, s, 1, w) / quad(1, s, A, w);
        break;
      case 'lowcut':
        mag = cutGain(w, b.vs, q);
        break;
      case 'highcut':
        mag = cutGain(1 / w, b.vs, q);
        break;
    }
    return 20 * Math.log(mag) / Math.LN10;
  }

  // ---------- view ----------

  // opts: { parent, send(obj), bindPointer(el, makeHandler), el(tag, cls, parent),
  //         place(el, x, y, w, h), setText(el, text), tap(name) }
  function createEqView(opts) {
    var el = opts.el, place = opts.place, setText = opts.setText;
    var params = {};          // short name -> param
    var list = [];
    var bands = [];
    var i, j;

    for (i = 0; i < BANDS.length; i++) {
      var def = BANDS[i];
      var band = { def: def, id: def.id, type: def.type, label: def.label, color: def.color, p: {} };
      var kinds = ['f', 'g', 'q', 's', 'on'];
      for (j = 0; j < kinds.length; j++) {
        var name = def[kinds[j]];
        if (name) {
          var p = { name: name, kind: kinds[j], band: band, u: -1, ch: -1, value: null, text: '',
                    target: null, sentAt: 0, sentD: 0, sentFrom: null, misses: 0, live: false,
                    step: STEP[kinds[j]] || 1 };
          band.p[kinds[j]] = p;
          params[name] = p;
          list.push(p);
        }
      }
      bands.push(band);
    }

    var view = {
      active: false,      // a Channel EQ is on the displays
      open: false,        // the graph is showing
      hidden: false,      // the user chose the knobs for this visit
      missingSince: 0,    // when the EQ left the displays (Logic briefly clears them when switching)
      valuesShown: false,
      pressedNameValue: false,
      nameValueAt: 0,
      garbled: false,     // the displays repeat themselves (see above)
      lastTurn: 0,
      resyncPhase: 0,     // 1: Name/Value tapped off, 2: tapped on again
      resyncAt: 0,
      selected: bands[2],
      timer: null,
      dirty: true,
      lastTap: { band: null, time: 0 },
      w: 0, h: 0, ratio: window.devicePixelRatio || 1
    };

    // ----- elements -----
    var root = el('div', 'eq', opts.parent);
    root.style.display = 'none';
    var head = el('div', 'eq-head', root);
    var title = el('div', 'eq-title', head);
    setText(title, 'Channel EQ');
    var knobsBtn = el('div', 'btn eq-knobs', head);
    setText(knobsBtn, 'Knobs');
    var canvas = el('canvas', 'eq-graph', root);
    var info = el('div', 'eq-info', root);
    var infoName = el('div', 'eq-band', info);
    var infoText = el('div', 'eq-values', info);
    var onBtn = el('div', 'btn eq-on', info);
    setText(onBtn, 'On');
    var qDown = el('div', 'btn', info);
    setText(qDown, 'Q −');
    var qUp = el('div', 'btn', info);
    setText(qUp, 'Q +');
    var slopeDown = el('div', 'btn', info);
    setText(slopeDown, 'Slope −');
    var slopeUp = el('div', 'btn', info);
    setText(slopeUp, 'Slope +');
    var hint = el('div', 'eq-hint', root);
    var openBtn = el('div', 'btn eq-open', opts.parent);
    setText(openBtn, 'EQ graph');
    openBtn.style.display = 'none';
    var ctx = canvas.getContext ? canvas.getContext('2d') : null;

    function button(b, press) {
      opts.bindPointer(b, function () {
        return {
          start: function () {
            b.className += ' pressed';
            press();
          },
          move: function () {},
          end: function () {
            b.className = b.className.replace(/ pressed/g, '');
          }
        };
      });
    }

    button(knobsBtn, function () {
      view.hidden = true;
      setOpen(false);
    });
    button(openBtn, function () {
      view.hidden = false;
      setOpen(true);
    });
    button(onBtn, function () {
      var p = view.selected.p.on;
      var on = shown(p);
      if (on !== null) {
        setTarget(p, !on);
      }
    });
    button(qDown, function () { nudgeQ(1 / 1.25); });
    button(qUp, function () { nudgeQ(1.25); });
    button(slopeDown, function () { turn(view.selected.p.s, -1); });
    button(slopeUp, function () { turn(view.selected.p.s, 1); });

    function nudgeQ(factor) {
      var p = view.selected.p.q;
      var q = shown(p);
      if (q !== null) {
        setTarget(p, q * factor);
      }
    }

    // ----- what the displays say -----

    function update(lcd, units) {
      var found = 0, onTop = 0, below = 0, at = {}, garbled = false, u, ch, line, cell, k;
      for (u = 0; u < units; u++) {
        if (!lcd[u]) {
          continue;
        }
        for (line = 0; line < 2; line++) {
          for (ch = 0; ch < PER_UNIT; ch++) {
            cell = trim(lcd[u][line].substr(ch * LCD_CELL, LCD_CELL));
            if (params.hasOwnProperty(cell)) {
              if (at.hasOwnProperty(cell)) {
                garbled = true;
              }
              at[cell] = { u: u, ch: ch };
              found++;
              if (line === 0) { onTop++; } else { below++; }
            }
          }
        }
      }
      view.garbled = garbled;
      if (!garbled) {
        for (k in at) {
          if (at.hasOwnProperty(k)) {
            params[k].u = at[k].u;
            params[k].ch = at[k].ch;
          }
        }
      }
      if (found >= MIN_FOUND) {
        view.missingSince = 0;
        view.valuesShown = onTop >= below;
        if (!view.active) {
          view.active = true;
          view.hidden = false;
          view.pressedNameValue = false;
          start();
        }
      }
      if (!view.active) {
        return;
      }
      if (found < MIN_FOUND) {
        if (!view.missingSince) {
          view.missingSince = now();
        }
        return;
      }
      if (garbled) {
        resync();
      } else if (view.valuesShown) {
        if (view.resyncPhase === 2) {
          view.resyncPhase = 0;    // everything was just redrawn: all values are current
          for (k = 0; k < list.length; k++) {
            list[k].live = false;
          }
        }
        if (!view.resyncPhase) {
          readValues(lcd);
        }
      } else if (!view.resyncPhase && !view.pressedNameValue && now() - view.nameValueAt > 2000) {
        // Names only: turn on Name/Value to get the values, and turn it off again on the way out.
        view.pressedNameValue = true;
        view.nameValueAt = now();
        opts.tap('name_value');
      }
      view.dirty = true;
    }

    function readValues(lcd) {
      for (var k = 0; k < list.length; k++) {
        var p = list[k];
        if (p.u < 0 || !lcd[p.u]) {
          continue;
        }
        // While a V-Pot turns, Logic writes that parameter's long name over the
        // cells around it and blanks their values: keep what we had.
        // A unit that hasn't switched to values yet still shows names on line 2.
        var nameCell = trim(lcd[p.u][0].substr(p.ch * LCD_CELL, LCD_CELL));
        var text = trim(lcd[p.u][1].substr(p.ch * LCD_CELL, LCD_CELL));
        if ((nameCell !== p.name && params.hasOwnProperty(nameCell)) || params.hasOwnProperty(text) ||
            (nameCell !== p.name && !lineHasNames(lcd[p.u][0]))) {
          continue;
        }
        // After a turn, only the live value (shown with the long name) is current
        // until the next resync: the short-name cell may be redrawn with an old one.
        if (p.live && nameCell === p.name) {
          continue;
        }
        var v = parseValue(p.kind, text);
        if (v === null) {
          continue;
        }
        if (v !== p.value) {
          learnStep(p, v);
          p.value = v;
          p.misses = 0;
        }
        p.text = text;
      }
    }

    function lineHasNames(line) {
      for (var ch = 0; ch < PER_UNIT; ch++) {
        if (params.hasOwnProperty(trim(line.substr(ch * LCD_CELL, LCD_CELL)))) {
          return true;
        }
      }
      return false;
    }

    // ----- turning V-Pots -----

    function units(p, v) {
      if (p.kind === 'on') {
        return v ? 1 : 0;
      }
      return p.kind === 'f' || p.kind === 'q' ? Math.log(Math.max(v, 1e-6)) : v;
    }

    function learnStep(p, v) {
      if (!p.sentD || p.sentFrom === null || p.kind === 'on' || p.kind === 's') {
        p.sentD = 0;
        return;
      }
      var moved = (units(p, v) - units(p, p.sentFrom)) / p.sentD;
      if (moved > 0) {
        p.step = clamp(0.5 * p.step + 0.5 * moved, STEP[p.kind] / 4, STEP[p.kind] * 4);
      }
      p.sentD = 0;
    }

    function turn(p, d) {
      if (!p || p.u < 0 || !d) {
        return;
      }
      opts.send({ t: 'vpot', u: p.u, ch: p.ch, d: clamp(d, -15, 15) });
      p.live = true;
      view.lastTurn = now();
      view.resyncAt = view.lastTurn + SETTLE;
      p.sentAt = now();
      p.sentD = d;
      p.sentFrom = p.value;
    }

    // Name/Value off and on again: Logic redraws every display with current values.
    function resync() {
      if (view.resyncPhase) {
        return;
      }
      view.resyncPhase = 1;
      view.resyncAt = 0;
      opts.tap('name_value');
      setTimeout(function () {
        if (view.resyncPhase === 1) {
          view.resyncPhase = 2;
          opts.tap('name_value');
          // If Logic never answers, don't stay stuck.
          setTimeout(function () {
            if (view.resyncPhase === 2) {
              view.resyncPhase = 0;
            }
          }, 3000);
        }
      }, 700);
    }

    function busy() {
      for (var k = 0; k < list.length; k++) {
        if (list[k].target !== null) {
          return true;
        }
      }
      for (var id in dragging) {
        if (dragging.hasOwnProperty(id)) {
          return true;
        }
      }
      return false;
    }

    function setTarget(p, v) {
      if (!p) {
        return;
      }
      if (RANGE[p.kind]) {
        v = clamp(v, RANGE[p.kind][0], RANGE[p.kind][1]);
      }
      p.target = v;
      p.misses = 0;
      view.dirty = true;
    }

    // Value to draw: the target while we're getting there, else what Logic says.
    function shown(p) {
      if (!p) {
        return null;
      }
      return p.target !== null ? p.target : p.value;
    }

    function chase(p) {
      if (p.target === null || p.value === null || p.u < 0) {
        return;
      }
      if (view.missingSince) {
        // The EQ just left the displays: the same V-Pots may now be pans or sends. Stop at once.
        p.target = null;
        return;
      }
      if (view.garbled || view.resyncPhase) {
        return;   // wait until the displays can be trusted again
      }
      var t = now();
      if (p.sentAt && t - p.sentAt < WAIT_REPLY && p.value === p.sentFrom) {
        return;   // Logic hasn't answered the last turn yet
      }
      if (p.sentAt && p.value === p.sentFrom && p.sentD) {
        // No change after a turn: at the end of the range, or Logic didn't take it.
        p.sentD = 0;
        if (++p.misses >= 2) {
          p.target = null;
          view.dirty = true;
          return;
        }
      }
      var d;
      if (p.kind === 'on') {
        if (p.value === p.target) {
          p.target = null;
          view.dirty = true;
          return;
        }
        d = p.target ? 1 : -1;
      } else {
        var steps = (units(p, p.target) - units(p, p.value)) / p.step;
        if (Math.abs(steps) < 0.5) {
          if (!dragging[p.band.id]) {
            p.target = null;
            view.dirty = true;
          }
          return;
        }
        d = clamp(Math.round(steps), -MAX_TURN, MAX_TURN);
      }
      turn(p, d);
    }

    // ----- dragging bands -----

    var dragging = {};

    function fToX(f) {
      return Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN) * view.w;
    }

    function xToF(x) {
      return F_MIN * Math.pow(F_MAX / F_MIN, x / view.w);
    }

    function gToY(g) {
      return (0.5 - g / (2 * G_RANGE) * 0.9) * view.h;
    }

    function yToG(y) {
      return (0.5 - y / view.h) * 2 * G_RANGE / 0.9;
    }

    // Cuts have no gain: like in Logic, their point sits at the resonance their Q
    // gives (Q 0.71 = flat, on the 0 dB line) and moving it up or down changes Q.
    var FLAT_Q = 0.71;
    var CUT_Q = [0.1, 10];

    function cutQToDb(q) {
      return 20 * Math.log(q / FLAT_Q) / Math.LN10;
    }

    function dbToCutQ(db) {
      return clamp(FLAT_Q * Math.pow(10, db / 20), CUT_Q[0], CUT_Q[1]);
    }

    function bandPoint(b) {
      var f = shown(b.p.f);
      if (f === null) {
        return null;
      }
      var g = 0;
      if (b.p.g) {
        g = shown(b.p.g);
      } else if (b.p.q && shown(b.p.q) !== null) {
        g = cutQToDb(shown(b.p.q));
      }
      return { x: fToX(f), y: gToY(g === null ? 0 : g) };
    }

    function bandOn(b) {
      return shown(b.p.on) !== false;
    }

    opts.bindPointer(canvas, function () {
      var band = null, dx = 0, dy = 0, rect;
      return {
        start: function (x, y) {
          rect = canvas.getBoundingClientRect();
          x -= rect.left;
          y -= rect.top;
          var best = null, bestD = Math.max(28, view.w * 0.04);
          for (var k = 0; k < bands.length; k++) {
            var pt = bandPoint(bands[k]);
            if (pt) {
              var dist = Math.sqrt((pt.x - x) * (pt.x - x) + (pt.y - y) * (pt.y - y));
              // Prefer the selected band when points overlap.
              if (dist < bestD || (dist === bestD && bands[k] === view.selected)) {
                best = bands[k];
                bestD = dist;
                dx = pt.x - x;
                dy = pt.y - y;
              }
            }
          }
          band = best;
          if (!band) {
            return;
          }
          view.selected = band;
          dragging[band.id] = true;
          var t = now();
          if (view.lastTap.band === band && t - view.lastTap.time < 350) {
            // double tap: back to 0 dB, or a flat cut
            if (band.p.g) {
              setTarget(band.p.g, 0);
            } else if (band.p.q) {
              setTarget(band.p.q, FLAT_Q);
            }
          }
          view.lastTap = { band: band, time: t };
          if (!bandOn(band)) {
            setTarget(band.p.on, true);   // like Logic: moving a band turns it on
          }
          view.dirty = true;
        },
        move: function (x, y) {
          if (!band) {
            return;
          }
          x = x - rect.left + dx;
          y = y - rect.top + dy;
          setTarget(band.p.f, xToF(clamp(x, 0, view.w)));
          var g = yToG(clamp(y, 0, view.h));
          if (band.p.g) {
            setTarget(band.p.g, Math.round(g * 10) / 10);
          } else if (band.p.q) {
            setTarget(band.p.q, dbToCutQ(g));
          }
        },
        end: function () {
          if (band) {
            delete dragging[band.id];
          }
        }
      };
    });

    // ----- drawing -----

    function draw() {
      if (!ctx || !view.w) {
        return;
      }
      var c = ctx, W = view.w, H = view.h, k, x, y, f, g;
      c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      c.fillStyle = '#0d0e10';
      c.fillRect(0, 0, W, H);

      // grid
      c.lineWidth = 1;
      c.font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.textBaseline = 'top';
      c.textAlign = 'left';
      var freqs = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
      for (k = 0; k < freqs.length; k++) {
        x = Math.round(fToX(freqs[k])) + 0.5;
        c.strokeStyle = '#22252a';
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x, H);
        c.stroke();
        c.fillStyle = '#5c626a';
        c.fillText(freqs[k] >= 1000 ? freqs[k] / 1000 + 'k' : String(freqs[k]), x + 3, H - 14);
      }
      c.textBaseline = 'middle';
      for (g = -18; g <= 18; g += 6) {
        y = Math.round(gToY(g)) + 0.5;
        c.strokeStyle = g === 0 ? '#3a3e44' : '#22252a';
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(W, y);
        c.stroke();
        c.fillStyle = g === 0 ? '#8f959d' : '#5c626a';
        c.fillText((g > 0 ? '+' : '') + g, 4, y - 7);
      }

      // the bands' values for the curve
      var live = [];
      for (k = 0; k < bands.length; k++) {
        var b = bands[k];
        b.vf = shown(b.p.f);
        b.vg = b.p.g ? shown(b.p.g) : 0;
        b.vq = shown(b.p.q);
        b.vs = b.p.s ? shown(b.p.s) : 12;
        if (b.vf && b.vg !== null && bandOn(b)) {
          live.push(b);
        }
      }

      var step = 3, n = Math.ceil(W / step), pts = [];
      for (k = 0; k <= n; k++) {
        x = Math.min(k * step, W);
        f = xToF(x);
        var db = 0;
        for (var m = 0; m < live.length; m++) {
          db += bandDb(live[m], f);
        }
        pts.push(clamp(gToY(db), -10, H + 10));
      }

      // selected band on its own, faintly
      var sel = view.selected;
      if (sel.vf && sel.vg !== null && bandOn(sel)) {
        c.strokeStyle = sel.color;
        c.globalAlpha = 0.45;
        c.lineWidth = 1.5;
        c.beginPath();
        for (k = 0; k <= n; k++) {
          x = Math.min(k * step, W);
          y = clamp(gToY(bandDb(sel, xToF(x))), -10, H + 10);
          if (k === 0) { c.moveTo(x, y); } else { c.lineTo(x, y); }
        }
        c.stroke();
        c.globalAlpha = 1;
      }

      // the whole curve, filled down to 0 dB
      var zero = gToY(0);
      c.beginPath();
      c.moveTo(0, zero);
      for (k = 0; k <= n; k++) {
        c.lineTo(Math.min(k * step, W), pts[k]);
      }
      c.lineTo(W, zero);
      c.closePath();
      c.fillStyle = 'rgba(103, 193, 255, 0.14)';
      c.fill();
      c.beginPath();
      for (k = 0; k <= n; k++) {
        if (k === 0) { c.moveTo(0, pts[0]); } else { c.lineTo(Math.min(k * step, W), pts[k]); }
      }
      c.strokeStyle = '#67c1ff';
      c.lineWidth = 2;
      c.stroke();

      // band points
      for (k = 0; k < bands.length; k++) {
        var bb = bands[k], pt = bandPoint(bb);
        if (!pt) {
          continue;
        }
        var r = bb === sel ? 11 : 8;
        c.beginPath();
        c.arc(pt.x, pt.y, r, 0, Math.PI * 2);
        if (bandOn(bb)) {
          c.fillStyle = bb.color;
          c.fill();
        } else {
          c.fillStyle = '#16181b';
          c.fill();
          c.strokeStyle = bb.color;
          c.lineWidth = 2;
          c.stroke();
        }
        if (bb === sel) {
          c.strokeStyle = '#ffffff';
          c.lineWidth = 2;
          c.stroke();
        }
      }
    }

    function format(p) {
      if (!p) {
        return '';
      }
      var v = shown(p);
      if (v === null) {
        return '–';
      }
      if (p.target === null && p.text) {
        // Logic's own text, tidied ("20000" has no room for its unit)
        if (p.kind === 'f' && !/hz/i.test(p.text)) {
          return p.text + ' Hz';
        }
        if (p.kind === 's') {
          return p.text + ' dB/oct';
        }
        if (p.kind === 'g' && !/db/i.test(p.text)) {
          return p.text + ' dB';    // "+11.7": no room for the unit
        }
        if (p.kind === 'q') {
          return 'Q ' + p.text;
        }
        return p.text;
      }
      switch (p.kind) {
        case 'f':
          return v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz' : Math.round(v) + ' Hz';
        case 'g':
          return (v > 0 ? '+' : '') + v.toFixed(1) + ' dB';
        case 'q':
          return 'Q ' + v.toFixed(2);
        case 's':
          return v + ' dB/oct';
      }
      return '';
    }

    function renderInfo() {
      var b = view.selected;
      setText(infoName, b.label);
      infoName.style.color = b.color;
      var parts = [format(b.p.f)];
      if (b.p.g) {
        parts.push(format(b.p.g));
      }
      if (b.p.s) {
        parts.push(format(b.p.s));
      }
      parts.push(format(b.p.q));
      setText(infoText, parts.join('   '));
      var on = bandOn(b);
      setText(onBtn, on ? 'On' : 'Off');
      onBtn.className = 'btn eq-on' + (on ? ' on' : '');
      var cut = !!b.p.s;
      slopeDown.style.display = slopeUp.style.display = cut ? 'block' : 'none';
      var waiting = !view.valuesShown && !view.resyncPhase;
      setText(hint, waiting ? 'Waiting for values from Logic…' : '');
      hint.style.display = waiting ? 'block' : 'none';
    }

    // ----- life cycle -----

    function tick() {
      if (view.active && view.missingSince && now() - view.missingSince > CLOSE_DELAY) {
        stop();
        return;
      }
      for (var k = 0; k < list.length; k++) {
        chase(list[k]);
      }
      if (view.resyncAt && now() > view.resyncAt && !busy()) {
        resync();
      }
      if (view.dirty && view.open) {
        view.dirty = false;
        draw();
        renderInfo();
      }
    }

    function start() {
      if (!view.timer) {
        view.timer = setInterval(tick, TICK);
      }
      setOpen(!view.hidden);
    }

    // The Channel EQ left the displays (another mode, another plug-in, Logic gone).
    function stop() {
      view.active = false;
      if (view.timer) {
        clearInterval(view.timer);
        view.timer = null;
      }
      // Leave Name/Value as it was before the view, counting a resync caught halfway.
      var restore = view.pressedNameValue;
      if (view.resyncPhase === 1) {
        restore = !restore;
      }
      view.pressedNameValue = false;
      view.resyncPhase = 0;
      if (restore) {
        view.nameValueAt = now();
        opts.tap('name_value');
      }
      for (var k = 0; k < list.length; k++) {
        var p = list[k];
        p.u = p.ch = -1;
        p.value = p.target = null;
        p.text = '';
        p.sentAt = p.sentD = 0;
        p.live = false;
      }
      dragging = {};
      view.garbled = false;
      view.resyncAt = 0;
      setOpen(false);
      openBtn.style.display = 'none';
    }

    function setOpen(open) {
      view.open = open;
      root.style.display = open ? 'block' : 'none';
      openBtn.style.display = view.active && !open ? 'block' : 'none';
      view.dirty = true;
    }

    // width, height: the strips area; openRect: where the "EQ graph" button goes
    function layout(width, height, openRect) {
      // Narrow screens (phones held upright): the band's values get a row of their own.
      var narrow = width < 560;
      var headH = 36, rowH = 42, p = 6;
      var infoH = narrow ? 2 * rowH : rowH;
      place(root, 0, 0, width, height);
      place(head, 0, 0, width, headH);
      place(title, 12, 0, width / 2, headH);
      title.style.lineHeight = headH + 'px';
      place(knobsBtn, width - 96, 5, 86, headH - 10);
      knobsBtn.style.lineHeight = (headH - 12) + 'px';
      view.w = Math.max(10, width - 2 * p);
      view.h = Math.max(10, height - headH - infoH - 2 * p);
      place(canvas, p, headH + p, view.w, view.h);
      canvas.width = Math.round(view.w * view.ratio);
      canvas.height = Math.round(view.h * view.ratio);
      place(hint, 0, headH + view.h / 2 - 20, width, 40);
      hint.style.lineHeight = '40px';

      place(info, 0, headH + view.h + 2 * p, width, infoH);
      var bh = rowH - 10, btnTop = narrow ? rowH + 4 : 4;
      var order = [onBtn, qDown, qUp, slopeDown, slopeUp];
      var bw = narrow ? (width - 2 * p - 4 * 4) / 5 : Math.min(90, width / 9);
      var x = narrow ? p : width - p - 5 * (bw + 4) + 4;
      for (var k = 0; k < order.length; k++) {
        place(order[k], x + k * (bw + 4), btnTop, bw, bh);
        order[k].style.lineHeight = (bh - 2) + 'px';
      }
      var textW = narrow ? width - 24 : x - 24;
      var nameW = Math.min(100, textW / 3);
      place(infoName, 12, 0, nameW, rowH);
      infoName.style.lineHeight = rowH + 'px';
      place(infoText, 12 + nameW, 0, Math.max(0, textW - nameW), rowH);
      infoText.style.lineHeight = rowH + 'px';

      if (openRect) {
        place(openBtn, openRect.x, openRect.y, openRect.w, openRect.h);
        openBtn.style.lineHeight = (openRect.h - 2) + 'px';
      }
      view.dirty = true;
      if (view.open) {
        tick();
      }
    }

    return { update: update, layout: layout, stop: function () { if (view.active) { stop(); } } };
  }

  LR.createEqView = createEqView;
  // For tests
  LR.eqInternals = { parseNumber: parseNumber, parseOn: parseOn, bandDb: bandDb, BANDS: BANDS };
}());
