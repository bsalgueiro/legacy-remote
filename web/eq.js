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
 * - Opening the Channel EQ from the list of inserts with Name/Value on, Logic
 *   can show the right names but the first unit's values shifted along: each
 *   unit's values start one cell further into the first unit's (seen with
 *   Logic 11, 8 units). The names look fine, so the values are checked too
 *   (shiftedValues), with the same remedy.
 *
 * ES5 only, like surface.js. surface.js creates the view and feeds it the
 * display lines: see createEqView() at the bottom.
 */
(function () {
  'use strict';

  var LR = window.LR = window.LR || {};

  var LCD_CELL = 7;
  var PER_UNIT = 8;
  var F_MIN = 20, F_MAX = 20000;     // on a log scale, as Logic's (560 px a decade, measured)
  // Logic's grid lines, and which labels go first where they don't all fit
  var GRID_F = [20, 30, 40, 50, 60, 80, 100, 200, 300, 400, 500, 800,
                1000, 2000, 3000, 4000, 6000, 8000, 10000, 20000];
  var LABEL_ORDER = [100, 1000, 10000, 20, 20000, 200, 2000, 50, 500, 30, 300, 3000,
                     40, 400, 4000, 60, 6000, 80, 800, 8000];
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

  // The Channel EQ's other settings the view shows (as seen with Logic 11):
  // Master Gain (the slider at the right of Logic's window), Processing on
  // stereo tracks ("CPrcss": "SidOnl" for Side Only), Gain-Q Couple ("Ga-QCo"
  // On/Off, "G-QCou" its strength: "AsmStr" for Asymmetric Strong) and
  // Oversampling. Only "SidOnl" and "AsmStr" were seen: the other choices are
  // read by how they start, so "Stereo", "Left Only" or "LftOnl" all do.
  // The EQ's other settings (analyzer and display), as seen in Logic 11: the view
  // doesn't use them, but they tell it a display still shows the Channel EQ.
  var OTHER_NAMES = { 'AnOn/O': 1, AnlRes: 1, AnlTop: 1, AnlPos: 1, AnlrMd: 1, AnlzrD: 1,
                      ViMaGa: 1, EQDBSM: 1, AnlRan: 1, EQScSh: 1 };
  var EXTRAS = { mg: 'MasGai', proc: 'CPrcss', gq: 'Ga-QCo', gqs: 'G-QCou', os: 'Ovrsmp' };
  var PROCESSING = ['Stereo', 'Left', 'Right', 'Mid', 'Side'];
  var COUPLING = ['Light', 'Medium', 'Strong', 'Asym Light', 'Asym Medium', 'Asym Strong'];
  var MG_RANGE = 24;         // Master Gain, dB either way

  // A Processing choice: 0 Stereo, 1 Left, 2 Right, 3 Mid, 4 Side.
  function parseProcessing(text) {
    var m = /^(st|l|r|m|si)/i.exec(trim(text || ''));
    return m ? { st: 0, l: 1, r: 2, m: 3, si: 4 }[m[1].toLowerCase()] : null;
  }

  // A Gain-Q Couple strength: 0-2 Light, Medium, Strong; 3-5 the same, Asymmetric.
  function parseCoupling(text) {
    var m = /^(as(?:ym|m)?\w*?\s*)?(l|m|s)/i.exec(trim(text || ''));
    if (!m) {
      return null;
    }
    return (m[1] ? 3 : 0) + { l: 0, m: 1, s: 2 }[m[2].toLowerCase()];
  }

  // Starting guesses for one V-Pot step, in "units": log for frequency and Q,
  // dB for gain. Refined from what Logic reports.
  var STEP = { f: Math.log(1.08), q: Math.log(1.1), g: 0.3, mg: 0.3 };
  var RANGE = { f: [F_MIN, F_MAX], g: [-G_RANGE, G_RANGE], q: [0.1, 100], mg: [-MG_RANGE, MG_RANGE],
                proc: [0, 4], gqs: [0, 5] };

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
    switch (kind) {
      case 'on':
      case 'gq':
      case 'os':
        return parseOn(text);
      case 'proc':
        return parseProcessing(text);
      case 'gqs':
        return parseCoupling(text);
    }
    return parseNumber(text);
  }

  // Switches and choices: turned a step at a time, as Logic's order isn't known.
  function isChoice(kind) {
    return kind === 'on' || kind === 'gq' || kind === 'os' || kind === 'proc' || kind === 'gqs';
  }

  function blankLine(line) {
    return !line || !/\S/.test(line);
  }

  // Logic's shifted values (see the top): some unit's value line is the one
  // before it moved along by one cell.
  function shiftedValues(lcd, units) {
    var n = (PER_UNIT - 1) * LCD_CELL;
    for (var u = 1; u < units; u++) {
      if (lcd[u] && lcd[u - 1] && !blankLine(lcd[u][1]) && !blankLine(lcd[u - 1][1].substr(LCD_CELL, n)) &&
          lcd[u][1].substr(0, n) === lcd[u - 1][1].substr(LCD_CELL, n)) {
        return true;
      }
    }
    return false;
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
    var extra = {};           // Master Gain etc.: kind -> param
    for (var kind in EXTRAS) {
      if (EXTRAS.hasOwnProperty(kind)) {
        extra[kind] = { name: EXTRAS[kind], kind: kind, band: null, u: -1, ch: -1, value: null, text: '',
                        target: null, sentAt: 0, sentD: 0, sentFrom: null, misses: 0, live: false,
                        step: STEP[kind] || 1, turns: 0 };
        params[EXTRAS[kind]] = extra[kind];
        list.push(extra[kind]);
      }
    }

    var view = {
      active: false,      // a Channel EQ is on the displays
      open: false,        // the graph is showing
      missingSince: 0,    // when the EQ left the displays (Logic briefly clears them when switching)
      valuesShown: false,
      garbled: false,     // the displays repeat themselves (see above)
      lastTurn: 0,
      replyMs: 100,         // how long Logic takes to show a turn (measured)
      turned: {},         // per unit: the setting last turned (Logic shows its long name)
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
    var ctx = canvas.getContext ? canvas.getContext('2d') : null;
    // Master Gain: a slider at the right of the graph, as in Logic's window
    var mgCanvas = el('canvas', 'eq-master', root);
    var mgCtx = mgCanvas.getContext ? mgCanvas.getContext('2d') : null;
    // Processing, Gain-Q Couple and Oversampling: buttons in the head, with a
    // menu for the first two
    var procBtn = pick('Processing');
    var gqBtn = pick('Gain-Q Couple');
    var osBtn = pick('Oversampling');
    // Short screens: the head stays hidden until More is tapped (see layout).
    var moreBtn = el('div', 'btn', info);
    setText(moreBtn, 'More');
    var menu = el('div', 'eq-menu', root);
    menu.style.display = 'none';
    var menuItems = [];
    var menuFor = null;       // the button whose menu is open

    // A head button: its name small, its value under it.
    function pick(label) {
      var b = el('div', 'btn eq-pick', head);
      setText(el('div', 'eq-pick-label', b), label);
      b.valueEl = el('div', 'eq-pick-value', b);
      b.style.display = 'none';
      return b;
    }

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

    button(procBtn, function () {
      openMenu(procBtn, PROCESSING, shown(extra.proc), function (i) {
        setTarget(extra.proc, i);
      });
    });
    button(gqBtn, function () {
      openMenu(gqBtn, ['Off'].concat(COUPLING), couplingIndex(), function (i) {
        setTarget(extra.gq, i > 0);
        if (i > 0 && extra.gqs.u >= 0) {
          setTarget(extra.gqs, i - 1);
        }
      });
    });
    button(moreBtn, function () {
      closeMenu();
      view.headOpen = !view.headOpen;
      showHead();
    });

    function showHead() {
      head.style.display = !view.compact || view.headOpen ? 'block' : 'none';
      moreBtn.className = 'btn' + (view.headOpen ? ' on' : '');
    }

    button(osBtn, function () {
      closeMenu();
      var on = shown(extra.os);
      if (on !== null) {
        setTarget(extra.os, !on);
      }
    });

    // Gain-Q Couple as one choice: 0 Off, then COUPLING's.
    function couplingIndex() {
      var on = shown(extra.gq), strength = shown(extra.gqs);
      if (on === false) {
        return 0;
      }
      return on && strength !== null ? strength + 1 : null;
    }

    // A menu under the head: its choices in as many columns as it needs.
    function openMenu(owner, labels, current, choose) {
      if (menuFor === owner) {
        closeMenu();
        return;
      }
      menuFor = owner;
      // Short screens: over the head too, for room.
      var itemH = view.compact ? 30 : 36, gap = 4, top = view.compact ? 0 : view.headH;
      var avail = Math.max(itemH, view.rootH - top - 14);
      var rows = Math.max(1, Math.min(labels.length, Math.floor((avail + gap) / (itemH + gap))));
      var cols = Math.ceil(labels.length / rows);
      var w = Math.min(150, Math.floor((view.rootW - 24 - (cols - 1) * gap) / cols));
      var left = Math.max(6, Math.min(owner.offsetLeft, view.rootW - 6 - cols * w - (cols - 1) * gap - 12));
      place(menu, left, top, cols * w + (cols - 1) * gap + 12,
            rows * itemH + (rows - 1) * gap + 12);
      for (var k = 0; k < labels.length || k < menuItems.length; k++) {
        if (k >= menuItems.length) {
          menuItems.push(menuItem());
        }
        var it = menuItems[k];
        it.style.display = k < labels.length ? 'block' : 'none';
        if (k < labels.length) {
          setText(it, labels[k]);
          it.choice = k;
          it.choose = choose;
          it.className = 'btn' + (k === current ? ' on' : '');
          place(it, 6 + Math.floor(k / rows) * (w + gap), 6 + (k % rows) * (itemH + gap), w, itemH);
          it.style.lineHeight = (itemH - 2) + 'px';
        }
      }
      menu.style.display = 'block';
    }

    function menuItem() {
      var it = el('div', 'btn', menu);
      opts.bindPointer(it, function () {
        return {
          start: function () {
            it.className += ' pressed';
          },
          move: function () {},
          end: function () {
            var choose = it.choose, k = it.choice;
            closeMenu();
            if (choose) {
              choose(k);
            }
          }
        };
      });
      return it;
    }

    function closeMenu() {
      menuFor = null;
      menu.style.display = 'none';
    }

    // ----- Master Gain: drag the slider, double tap for 0 dB -----

    function mgToY(g) {
      return view.mgTop + (0.5 - g / (2 * MG_RANGE)) * view.mgTrack;
    }

    opts.bindPointer(mgCanvas, function () {
      var rect, off = 0;
      return {
        start: function (x, y) {
          closeMenu();
          var p = extra.mg, g = shown(p);
          if (g === null) {
            return;
          }
          rect = mgCanvas.getBoundingClientRect();
          var t = now();
          if (view.lastTap.band === 'mg' && t - view.lastTap.time < 350) {
            setTarget(p, 0);
            g = 0;
          }
          view.lastTap = { band: 'mg', time: t };
          // Grab the thumb where it is; elsewhere on the track, jump there.
          var at = mgToY(g), yy = y - rect.top;
          off = Math.abs(yy - at) < 24 ? at - yy : 0;
          dragging.mg = true;
          if (!off) {
            this.move(x, y);
          }
        },
        move: function (x, y) {
          if (!dragging.mg || !rect) {
            return;
          }
          var yy = clamp(y - rect.top + off, view.mgTop, view.mgTop + view.mgTrack);
          var g = (0.5 - (yy - view.mgTop) / view.mgTrack) * 2 * MG_RANGE;
          setTarget(extra.mg, Math.round(g * 10) / 10);
        },
        end: function () {
          delete dragging.mg;
        }
      };
    });

    function drawMaster() {
      if (!mgCtx || !view.mgW) {
        return;
      }
      var c = mgCtx, W = view.mgW, H = view.h, g = shown(extra.mg);
      var dark = document.documentElement.className === 'dark';
      c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      c.fillStyle = dark ? '#0d101e' : '#181b2b';
      c.fillRect(0, 0, W, H);
      c.font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'top';
      c.fillStyle = '#7888a3';
      if (!view.compact) {
        c.fillText('Gain', W / 2, 4);
      }
      c.fillStyle = '#d1ddef';
      c.fillText(g === null ? '\u2013' : (g > 0 ? '+' : '') + g.toFixed(1), W / 2, view.compact ? 4 : 17);
      var x = Math.round(W / 2) + 0.5, top = view.mgTop, bottom = view.mgTop + view.mgTrack;
      c.fillStyle = '#000000';
      c.fillRect(x - 2.5, top, 4, bottom - top);
      c.strokeStyle = '#596781';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(x - 9, Math.round(mgToY(0)) + 0.5);
      c.lineTo(x + 9, Math.round(mgToY(0)) + 0.5);
      c.stroke();
      if (g !== null) {
        var y = mgToY(g);
        c.fillStyle = '#67c1ff';
        c.fillRect(x - 2.5, Math.min(y, mgToY(0)), 4, Math.abs(y - mgToY(0)));
        c.fillStyle = '#c8d5e8';
        c.fillRect(Math.round(W / 2 - 13), Math.round(y - 6), 26, 12);
        c.fillStyle = '#434e64';
        c.fillRect(Math.round(W / 2 - 9), Math.round(y) - 1, 18, 2);
      }
    }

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
      // Positions come from the names; the values may still be shifted.
      view.garbled = garbled || (found >= MIN_FOUND && shiftedValues(lcd, units));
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
      if (view.garbled) {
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
      }
      // Names only (Name/Value off): the Plug-ins view (plugins.js) turns it on.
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
        if (nameCell !== p.name) {
          // A long name is over this cell: only the setting being turned shows
          // its value here (the others are covered), and Logic may start it in
          // the cell before (the last cell: "     18" "400 Hz " is 18400 Hz).
          if (view.turned[p.u] !== p) {
            continue;
          }
          text = liveText(lcd[p.u][1], p.ch);
        }
        // After a turn, only the live value (shown with the long name) is current
        // until the next resync: the short-name cell may be redrawn with an old one.
        if (p.live && nameCell === p.name) {
          continue;
        }
        p.raw = text;           // Logic's text, even when the view can't read it
        var v = parseValue(p.kind, text);
        if (v === null) {
          continue;
        }
        if (v !== p.value) {
          if (p.sentD && p.sentAt) {
            // How long Logic takes to answer (network, old device, busy Mac).
            view.replyMs = 0.7 * view.replyMs + 0.3 * Math.min(2000, now() - p.sentAt);
          }
          learnStep(p, v);
          p.value = v;
          p.misses = 0;
        }
        p.text = text;
      }
    }

    // The value in cell ch, with any part of it that spills from the cell before.
    function liveText(line, ch) {
      var start = ch * LCD_CELL;
      while (start > 0 && line.charAt(start - 1) !== ' ') {
        start--;
      }
      return trim(line.substr(start, (ch + 1) * LCD_CELL - start));
    }

    function lineHasNames(line) {
      for (var ch = 0; ch < PER_UNIT; ch++) {
        var name = trim(line.substr(ch * LCD_CELL, LCD_CELL));
        if (params.hasOwnProperty(name) || OTHER_NAMES.hasOwnProperty(name)) {
          return true;
        }
      }
      return false;
    }

    // ----- turning V-Pots -----

    function units(p, v) {
      if (isChoice(p.kind)) {
        return typeof v === 'boolean' ? (v ? 1 : 0) : v;
      }
      return p.kind === 'f' || p.kind === 'q' ? Math.log(Math.max(v, 1e-6)) : v;
    }

    function learnStep(p, v) {
      if (!p.sentD || p.sentFrom === null || isChoice(p.kind) || p.kind === 's') {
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
      view.turned[p.u] = p;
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
      p.turns = 0;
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
      var wait = clamp(2 * view.replyMs, WAIT_REPLY, 1500);
      if (p.sentAt && t - p.sentAt < wait && p.value === p.sentFrom) {
        return;   // Logic hasn't answered the last turn yet
      }
      if (p.sentAt && p.value === p.sentFrom && p.sentD) {
        // No change after a turn: at the end of the range, or Logic didn't take it.
        p.sentD = 0;
        if (++p.misses >= 2) {
          // While the finger is down, wait for it to move (a new target) rather
          // than let the thumb jump back to Logic's value.
          if (!dragging[p.band ? p.band.id : p.kind]) {
            p.target = null;
            view.dirty = true;
          }
          return;
        }
      }
      if (p.misses >= 2) {
        if (!dragging[p.band ? p.band.id : p.kind]) {
          p.target = null;    // let go while holding: show Logic's value
          view.dirty = true;
        }
        return;   // holding (see above) until the finger moves
      }
      var d;
      if (isChoice(p.kind)) {
        // A step at a time, and not for ever if Logic's order isn't the one expected.
        if (p.value === p.target || ++p.turns > 12) {
          p.target = null;
          view.dirty = true;
          return;
        }
        d = units(p, p.target) > units(p, p.value) ? 1 : -1;
      } else {
        var steps = (units(p, p.target) - units(p, p.value)) / p.step;
        if (Math.abs(steps) < 0.5) {
          if (!dragging[p.band ? p.band.id : p.kind]) {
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

    // Two fingers on the graph: a pinch sets the selected band's Q, like spreading the band
    // in Logic (fingers apart: wider, a lower Q). The band stops following either finger
    // until both are lifted. The Q buttons stay, for mice and old devices without multitouch.
    var fingers = [];
    var pinch = null;       // { band, q, spread }

    function spread() {
      return Math.max(24, Math.abs(fingers[0].x - fingers[1].x));
    }

    function startPinch() {
      var band = view.selected;
      for (var i = 0; i < fingers.length; i++) {
        fingers[i].stopped = true;
      }
      var q = band && band.p.q ? shown(band.p.q) : null;
      if (q === null) {
        return;
      }
      pinch = { band: band, q: q, spread: spread() };
      dragging[band.id] = true;
    }

    function movePinch() {
      if (pinch && fingers.length >= 2) {
        setTarget(pinch.band.p.q, pinch.q * pinch.spread / spread());
      }
    }

    function endPinch() {
      if (pinch && fingers.length < 2) {
        delete dragging[pinch.band.id];
        pinch = null;
      }
    }

    opts.bindPointer(canvas, function () {
      var band = null, dx = 0, dy = 0, rect;
      var me = { x: 0, y: 0, stopped: false };
      return {
        start: function (x, y) {
          closeMenu();
          me.x = x;
          me.y = y;
          fingers.push(me);
          if (fingers.length === 2) {
            startPinch();
          }
          if (me.stopped || fingers.length > 2) {
            me.stopped = true;
            return;
          }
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
          me.x = x;
          me.y = y;
          if (me.stopped) {
            movePinch();
            return;
          }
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
          for (var i = 0; i < fingers.length; i++) {
            if (fingers[i] === me) {
              fingers.splice(i, 1);
              break;
            }
          }
          endPinch();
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
      var dark = document.documentElement.className === 'dark';
      var back = dark ? '#0d101e' : '#181b2b', line = dark ? '#202536' : '#282f41';
      c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      c.fillStyle = back;
      c.fillRect(0, 0, W, H);

      // grid
      c.lineWidth = 1;
      c.font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.textBaseline = 'top';
      c.textAlign = 'left';
      // Logic's lines, each labelled under the 0 dB line, centred on it (the ends kept
      // inside); a label that would run into one that matters more is left out.
      var y0 = Math.round(gToY(0)) + 4, taken = [];
      for (k = 0; k < GRID_F.length; k++) {
        x = Math.round(fToX(GRID_F[k])) + 0.5;
        c.strokeStyle = line;
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x, H);
        c.stroke();
      }
      c.fillStyle = '#7888a3';
      for (k = 0; k < LABEL_ORDER.length; k++) {
        f = LABEL_ORDER[k];
        var text = f >= 1000 ? f / 1000 + 'k' : String(f);
        var tw = c.measureText(text).width;
        var left = Math.max(2, Math.min(W - tw - 2, fToX(f) - tw / 2));
        var clear = true;
        for (var t = 0; t < taken.length && clear; t++) {
          clear = left + tw + 6 <= taken[t][0] || left >= taken[t][1] + 6;
        }
        if (clear) {
          taken.push([left, left + tw]);
          c.fillText(text, left, y0);
        }
      }
      c.textBaseline = 'middle';
      for (g = -18; g <= 18; g += 6) {
        y = Math.round(gToY(g)) + 0.5;
        c.strokeStyle = g === 0 ? '#434e64' : line;
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(W, y);
        c.stroke();
        c.fillStyle = g === 0 ? '#9dacc4' : '#7888a3';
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

      // Short screens: the selected band's name and values over the graph.
      if (view.compact) {
        c.font = 'bold 12px "Helvetica Neue", Helvetica, Arial, sans-serif';
        c.textAlign = 'left';
        c.textBaseline = 'top';
        c.fillStyle = sel.color;
        c.fillText(sel.label, 30, 4);
        var nameW = c.measureText(sel.label + '  ').width;
        c.font = '11px Menlo, Monaco, "Courier New", monospace';
        c.fillStyle = '#d1ddef';
        c.fillText(bandValues(sel, '  '), 30 + nameW, 4);
      }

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
          c.fillStyle = back;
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

    // The selected band's values, as text.
    function bandValues(b, gap) {
      var parts = [format(b.p.f)];
      if (b.p.g) {
        parts.push(format(b.p.g));
      }
      if (b.p.s) {
        parts.push(format(b.p.s));
      }
      parts.push(format(b.p.q));
      return parts.join(gap || '   ');
    }

    function renderInfo() {
      var b = view.selected;
      setText(infoName, b.label);
      infoName.style.color = b.color;
      setText(infoText, bandValues(b));
      var on = bandOn(b);
      setText(onBtn, on ? 'On' : 'Off');
      onBtn.className = 'btn eq-on' + (on ? ' on' : '');
      var cut = !!b.p.s;
      slopeDown.style.display = slopeUp.style.display = cut ? 'block' : 'none';
      var waiting = !view.valuesShown && !view.resyncPhase;
      setText(hint, waiting ? 'Waiting for values from Logic…' : '');
      hint.style.display = waiting ? 'block' : 'none';
      renderExtras();
    }

    // The head's buttons and the Master Gain slider, for the settings Logic shows.
    function renderExtras() {
      var proc = shown(extra.proc), gq = couplingIndex(), os = shown(extra.os);
      showPick(procBtn, extra.proc.u >= 0, proc !== null ? PROCESSING[proc] : extra.proc.raw);
      showPick(gqBtn, extra.gq.u >= 0, gq !== null ? ['Off'].concat(COUPLING)[gq] :
        shown(extra.gq) ? extra.gqs.raw || 'On' : extra.gq.raw);
      showPick(osBtn, extra.os.u >= 0, os === null ? extra.os.raw : os ? 'On' : 'Off');
      osBtn.className = 'btn eq-pick' + (os ? ' on' : '');
      var mg = extra.mg.u >= 0;
      if (mg !== view.mgLaid && view.dims) {
        layout(view.dims[0], view.dims[1], view.dims[2]);   // room for the slider, or not
        return;
      }
      placePicks();
      drawMaster();
    }

    function showPick(b, on, value) {
      var v = on ? 'block' : 'none';
      if (b.style.display !== v) {
        b.style.display = v;
        view.picksKey = '';
      }
      setText(b.valueEl, (value || '\u2013') + (b === osBtn ? '' : ' \u25be'));
    }

    // The head: the title, then the buttons Logic's settings call for, at the right.
    function placePicks() {
      var picks = [procBtn, gqBtn, osBtn], shownPicks = [], k;
      for (k = 0; k < picks.length; k++) {
        if (picks[k].style.display !== 'none') {
          shownPicks.push(picks[k]);
        }
      }
      var key = view.rootW + ':' + shownPicks.length;
      if (key === view.picksKey) {
        return;
      }
      view.picksKey = key;
      var W = view.rootW, gap = 6, bh = view.headH - 6, n = shownPicks.length;
      var narrow = W < 480;
      var bw = narrow ? Math.floor((W - 2 * gap - (n - 1) * gap) / Math.max(1, n)) : 118;
      var x = narrow ? gap : W - gap - n * bw - (n - 1) * gap;
      title.style.display = narrow && n ? 'none' : 'block';
      for (k = 0; k < n; k++) {
        place(shownPicks[k], x + k * (bw + gap), 3, bw, bh);
      }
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
      setOpen(true);
    }

    // The Channel EQ left the displays (another mode, another plug-in, Logic gone).
    function stop() {
      view.active = false;
      if (view.timer) {
        clearInterval(view.timer);
        view.timer = null;
      }
      view.resyncPhase = 0;
      for (var k = 0; k < list.length; k++) {
        var p = list[k];
        p.u = p.ch = -1;
        p.value = p.target = null;
        p.text = p.raw = '';
        p.sentAt = p.sentD = 0;
        p.live = false;
      }
      dragging = {};
      closeMenu();
      view.turned = {};
      view.garbled = false;
      view.resyncAt = 0;
      setOpen(false);
    }

    function setOpen(open) {
      view.open = open;
      root.style.display = open ? 'block' : 'none';
      view.dirty = true;
    }

    // width, height: the area for the graph, top: where it starts in the parent
    function layout(width, height, top) {
      // Narrow screens (phones held upright): the band's values get a row of their own.
      var narrow = width < 560;
      // Short screens (phones, and tablets with few rows): one row of buttons under
      // the graph, the band's name and values over it.
      var compact = height < 300;
      var headH = 38, rowH = compact ? 38 : 42, p = 6;
      var graphTop = compact ? 0 : headH;     // compact: the head opens over the graph
      var infoH = narrow && !compact ? 2 * rowH : rowH;
      view.compact = compact;
      view.dims = [width, height, top];
      view.rootW = width;
      view.rootH = height;
      view.headH = headH;
      view.picksKey = '';
      closeMenu();
      place(root, 0, top || 0, width, height);
      place(head, 0, 0, width, headH);
      showHead();
      place(title, 12, 0, width / 2, headH);
      title.style.lineHeight = headH + 'px';
      // Master Gain, when Logic shows it, takes a strip at the right.
      view.mgLaid = extra.mg.u >= 0;
      view.mgW = view.mgLaid ? (width < 480 ? 40 : 48) : 0;
      view.w = Math.max(10, width - 2 * p - (view.mgW ? view.mgW + p : 0));
      view.h = Math.max(10, height - graphTop - infoH - 2 * p);
      place(canvas, p, graphTop + p, view.w, view.h);
      canvas.width = Math.round(view.w * view.ratio);
      canvas.height = Math.round(view.h * view.ratio);
      mgCanvas.style.display = view.mgW ? 'block' : 'none';
      if (view.mgW) {
        place(mgCanvas, width - p - view.mgW, graphTop + p, view.mgW, view.h);
        mgCanvas.width = Math.round(view.mgW * view.ratio);
        mgCanvas.height = Math.round(view.h * view.ratio);
        view.mgTop = compact ? 22 : 40;
        view.mgTrack = Math.max(10, view.h - view.mgTop - 12);
      }
      place(hint, 0, graphTop + view.h / 2 - 20, width, 40);
      hint.style.lineHeight = '40px';

      place(info, 0, graphTop + view.h + 2 * p, width, infoH);
      var bh = rowH - 10, btnTop = narrow && !compact ? rowH + 4 : 4;
      var order = [onBtn, qDown, qUp, slopeDown, slopeUp];
      if (compact) {
        order.push(moreBtn);
      }
      moreBtn.style.display = compact ? 'block' : 'none';
      var n = order.length, full = narrow || compact;
      var bw = full ? (width - 2 * p - (n - 1) * 4) / n : Math.min(90, width / 9);
      var x = full ? p : width - p - n * (bw + 4) + 4;
      infoName.style.display = infoText.style.display = compact ? 'none' : 'block';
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

      view.dirty = true;
      if (view.open) {
        tick();
      }
    }

    return {
      update: update,
      layout: layout,
      isOpen: function () {
        return view.open;
      },
      redraw: function () {
        view.dirty = true;
      },
      stop: function () {
        if (view.active) {
          stop();
        }
      }
    };
  }

  LR.createEqView = createEqView;
  // For tests
  LR.eqInternals = { parseNumber: parseNumber, parseOn: parseOn, bandDb: bandDb, BANDS: BANDS,
                     parseProcessing: parseProcessing, parseCoupling: parseCoupling,
                     shiftedValues: shiftedValues, EXTRAS: EXTRAS,
                     OTHER_NAMES: OTHER_NAMES };
}());
