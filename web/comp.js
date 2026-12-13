/*
 * Legacy Remote: graph view for Logic's Compressor.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is the
 * Compressor. plugins.js already reads its settings from Logic's displays
 * (display.readPlugin) and keeps them current; this view finds the ones it knows
 * by their short names (Thresh, Ratio, Knee, Attack...), draws the transfer
 * curve they make and shows them as knobs. Dragging a knob, or the curve, turns
 * that setting's V-Pot, as dragging a tile does.
 *
 * Mackie Control sends no gain reduction, only each track's meter. The meter
 * beside the curve ("≈ GR") is an estimate: the selected track's level run
 * through the curve as if it were the Compressor's input. Logic's meter is
 * after the fader and every plug-in, so it's a guide to how hard the settings
 * press on the track, not a reading. (Taking the level as the Compressor's
 * output and working back would be exact for a last plug-in at 0 dB, but runs
 * away to tens of dB whenever Auto Gain or the fader adds level.)
 * Settings the view doesn't know still get a knob if there's room, and "Tiles"
 * shows them all as in any plug-in.
 *
 * ES5 only. Works in the page (window.LR.createCompView) and in node (require),
 * for the tests.
 */
(function (root) {
  'use strict';

  var STEP_PX = 8;          // drag distance per knob step (as for the tiles)
  var LOCK_PX = 8;          // the curve: which way the drag goes, once it went this far
  var TICK = 60;            // ms between meter redraws
  var IN_MIN = -60;         // the curve's range, in dB
  var IN_MAX = 0;
  var AMBER = '#4cb4ff';

  // The settings the view knows, in the order their knobs come. re: Logic's
  // name for it. As seen with Logic 11 and the Compressor: with one Mackie unit
  // Logic shows 8 settings with short names and units ("CirTyp" "VintgT",
  // "Thrs" "-14.0", "Attack" "5.5 ms", "Rel" "150.0", "MakeUp" "8.5 dB");
  // with extenders, 4 settings a unit, 14 characters each, with long names and
  // no units ("Circuit Type" "Vintage FET", "Threshold" "-14.0", "Attack" "5.5",
  // "Make Up" "8.5", "Mix" "100.0"). The side chain filter's "Gain" is not Make Up.
  var ROLES = [
    { id: 'thr', label: 'Threshold', re: /^thr/i, min: -60, max: 0 },
    { id: 'ratio', label: 'Ratio', re: /^rat/i, min: 1, max: 30, log: true },
    { id: 'att', label: 'Attack', re: /^att/i, min: 0.1, max: 200, log: true, time: true },
    { id: 'rel', label: 'Release', re: /^rel/i, min: 5, max: 5000, log: true, time: true },
    { id: 'make', label: 'Make Up', re: /^make ?up/i, min: -30, max: 30 },
    { id: 'knee', label: 'Knee', re: /^knee/i, min: 0, max: 1 },
    { id: 'mix', label: 'Mix', re: /^mix/i, min: 0, max: 100 }
  ];

  // Mackie meter levels (0-12) in dB, roughly as Logic sends them.
  var METER_DB = [-Infinity, -60, -50, -40, -30, -20, -14, -10, -8, -6, -4, -2, 0];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // Logic's Compressor, by the name Logic gives it: "Comprs" in the list of
  // inserts, "Compressor" over its settings.
  function isCompressor(name) {
    return /^comp(r|rs|re|res|ress|resso|ressor)?$/i.test(name || '');
  }

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. Only the Compressor has a Circuit Type (the Expander has a threshold
  // and ratio too, but another curve).
  function looksLikeCompressor(items) {
    var found = match(items || []), k;
    if (!found.thr || !found.ratio) {
      return false;
    }
    for (k = 0; k < found.others.length; k++) {
      if (/^cir/i.test(found.others[k].label)) {
        return true;
      }
    }
    return false;
  }

  // "-20.0 dB", "-8,1 dB", "4.0:1", "15.0ms", "1.20 s", "100%", "0.5", "Inf:1"
  function parseValue(role, text) {
    text = text || '';
    if (/(^|[^a-z])(inf|∞)/i.test(text)) {
      return /-\s*(inf|∞)/i.test(text) ? -Infinity : Infinity;
    }
    var m = /([-+]?\d+(?:[.,]\d+)?)\s*(ms|s\b|k)?/i.exec(text);
    if (!m) {
      return null;
    }
    var v = parseFloat(m[1].replace(',', '.'));
    var unit = (m[2] || '').toLowerCase();
    if (unit === 'k') {
      v *= 1000;
    } else if (unit === 's' && role && role.time) {
      v *= 1000;
    }
    return v;
  }

  // Which item (from display.readPlugin) is which setting. Returns
  // { thr: item, ratio: item, ..., others: [items the view doesn't know] }.
  function match(items) {
    var found = { others: [] }, i, k, it, role;
    for (i = 0; i < items.length; i++) {
      it = items[i];
      role = null;
      for (k = 0; k < ROLES.length && !role; k++) {
        if (!found[ROLES[k].id] && ROLES[k].re.test(it.label)) {
          role = ROLES[k];
        }
      }
      if (role) {
        found[role.id] = it;
      } else {
        found.others.push(it);
      }
    }
    return found;
  }

  // Knee: Logic's goes from 0 (hard) to 1 (soft). As dB, the width of the bend.
  function kneeWidth(knee) {
    if (knee === null || knee === undefined || isNaN(knee)) {
      return 0;
    }
    return knee > 1 ? knee : knee * 20;
  }

  // The output level (dB) for an input level, before make-up gain.
  function curve(input, thr, ratio, width) {
    var slope = ratio === Infinity ? 0 : 1 / Math.max(1, ratio);
    var over = input - thr;
    if (width > 0 && Math.abs(over) <= width / 2) {
      var x = over + width / 2;
      return input + (slope - 1) * x * x / (2 * width);
    }
    return over > 0 ? thr + over * slope : input;
  }

  // The gain reduction (dB, 0 or more) at an input level.
  function reduction(input, thr, ratio, width) {
    if (input === -Infinity || isNaN(input)) {
      return 0;
    }
    return Math.max(0, input - curve(input, thr, ratio, width));
  }

  // Logic's value, tidied: its cells hold 7 characters, so "-20.0 dB" comes
  // as "-20.0 d" and "120.0 ms" as "120.0 m". The number stays as Logic wrote it.
  function tidy(role, text) {
    text = text || '';
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    if (role && role.id === 'ratio' && /inf|∞/i.test(text)) {
      return '∞:1';
    }
    if (!role || !m) {
      return text;
    }
    switch (role.id) {
      case 'thr':
      case 'make':
        return m[0] + ' dB';
      case 'ratio':
        return m[0] + ':1';
      case 'att':
      case 'rel':
        return m[0] + (/\ds$|\d\s+s$/i.test(text) ? ' s' : ' ms');
      case 'mix':
        return m[0] + '%';
    }
    return text;
  }

  function meterDb(level) {
    return METER_DB[clamp(Math.round(level), 0, METER_DB.length - 1)];
  }

  // ---------- view ----------

  /*
   * opts: { parent, el(tag, cls, parent), place(el, x, y, w, h), setText(el, text),
   *         bindPointer(el, makeHandler), turn(item, steps), press(item),
   *         dragging(on), meter(): the selected track's meter (0-12) or -1 }
   */
  function createCompView(opts) {
    var el = opts.el, place = opts.place, setText = opts.setText;
    var rootEl = el('div', 'comp', opts.parent);
    rootEl.style.display = 'none';
    var canvas = el('canvas', 'comp-graph', rootEl);
    var ctx = canvas.getContext ? canvas.getContext('2d') : null;
    var knobs = [];
    var view = {
      open: false,
      items: [],
      found: { others: [] },
      sig: '',
      w: 0, h: 0,             // the canvas
      outMax: 0,              // the top of the output scale (dB)
      plotW: 0,               // the curve's part of it (the meter is on the right)
      knobW: 0, knobH: 0, cols: 1, rows: 1,
      mini: false,            // knobs as label, value and bar (short screens)
      kpage: 0,               // which knobs show, when not all of them fit
      ratio: window.devicePixelRatio || 1,
      timer: null,
      meter: -1,              // the meter as last drawn
      gr: 0,                  // the gain reduction shown (falls back slowly)
      dirty: true,
      layoutKey: ''
    };

    // ----- values -----

    function roleOf(id) {
      for (var k = 0; k < ROLES.length; k++) {
        if (ROLES[k].id === id) {
          return ROLES[k];
        }
      }
      return null;
    }

    function value(id, fallback) {
      var it = view.found[id];
      var v = it ? parseValue(roleOf(id), it.value) : null;
      return v === null || isNaN(v) ? fallback : v;
    }

    function settings() {
      return {
        thr: value('thr', -20),
        ratio: value('ratio', 1),
        width: kneeWidth(value('knee', 0)),
        make: value('make', 0),
        known: !!(view.found.thr && view.found.ratio)
      };
    }

    // ----- knobs -----

    function makeKnob() {
      var k = { item: null, role: null };
      k.root = el('div', 'btn comp-knob', rootEl);
      k.label = el('div', 'comp-knob-label', k.root);
      k.canvas = el('canvas', 'comp-knob-ring', k.root);
      k.ctx = k.canvas.getContext ? k.canvas.getContext('2d') : null;
      k.value = el('div', 'comp-knob-value', k.root);
      opts.bindPointer(k.root, function () {
        var sx, sy, sent, moved, item;
        return {
          start: function (x, y) {
            sx = x;
            sy = y;
            sent = 0;
            moved = false;
            item = k.item;
            k.root.className += ' pressed';
          },
          move: function (x, y) {
            if (!item) {
              return;
            }
            // Up or right turns it up.
            var dist = (x - sx) - (y - sy);
            if (Math.abs(dist) > 6) {
              moved = true;
            }
            var steps = Math.round(dist / STEP_PX);
            if (steps !== sent) {
              opts.dragging(true);
              opts.turn(item, steps - sent);
              sent = steps;
            }
          },
          end: function () {
            k.root.className = k.root.className.replace(/ pressed/g, '');
            opts.dragging(false);
            if (item && !moved && !k.role) {
              opts.press(item);    // a switch, say: as a tap on its tile
            }
          }
        };
      });
      return k;
    }

    // What the knobs show: the known settings in ROLES order, then the others.
    function knobItems() {
      var list = [], k;
      for (k = 0; k < ROLES.length; k++) {
        if (view.found[ROLES[k].id]) {
          list.push({ item: view.found[ROLES[k].id], role: ROLES[k] });
        }
      }
      for (k = 0; k < view.found.others.length; k++) {
        list.push({ item: view.found.others[k], role: null });
      }
      return list;
    }

    // More knobs than room: the last place turns the page.
    var more = el('div', 'btn comp-knob comp-more', rootEl);
    var moreLabel = el('div', 'comp-knob-label', more);
    var moreValue = el('div', 'comp-knob-value', more);
    setText(moreLabel, 'More');
    opts.bindPointer(more, function () {
      return {
        start: function () {
          more.className += ' pressed';
          view.kpage++;
          renderKnobs();
        },
        move: function () {},
        end: function () {
          more.className = more.className.replace(/ pressed/g, '');
        }
      };
    });

    function renderKnobs() {
      var all = knobItems(), n = view.cols * view.rows, k, kn, at;
      var per = all.length > n ? Math.max(1, n - 1) : n;
      var pages = Math.max(1, Math.ceil(all.length / per));
      view.kpage = view.kpage % pages;
      var list = all.slice(view.kpage * per, view.kpage * per + per);
      more.style.display = pages > 1 ? 'block' : 'none';
      if (pages > 1) {
        setText(moreValue, (view.kpage + 1) + '/' + pages + ' \u203a');
        at = view.layoutKey + ':more';
        if (more.placed !== at) {
          more.placed = at;
          placeKnob({ root: more, label: moreLabel, value: moreValue }, n - 1);
          moreLabel.style.lineHeight = moreValue.style.lineHeight = '';
          place(moreLabel, 0, view.knobH / 2 - 18, view.knobW, 18);
          place(moreValue, 0, view.knobH / 2, view.knobW, 20);
        }
      }
      for (k = 0; k < per || k < knobs.length; k++) {
        if (k >= knobs.length) {
          if (!list[k]) {
            break;
          }
          knobs.push(makeKnob());
        }
        kn = knobs[k];
        var entry = k < per ? list[k] : null;
        kn.item = entry ? entry.item : null;
        kn.role = entry ? entry.role : null;
        kn.root.style.display = entry ? 'block' : 'none';
        if (!entry) {
          continue;
        }
        setText(kn.label, kn.role ? kn.role.label : entry.item.label);
        setText(kn.value, entry.item.value ? tidy(kn.role, entry.item.value) : '–');
        at = view.layoutKey + ':' + k;
        if (kn.placed !== at) {
          kn.placed = at;
          placeKnob(kn, k);
        }
        drawKnob(kn);
      }
    }

    function placeKnob(kn, k) {
      var col = k % view.cols, row = Math.floor(k / view.cols);
      var w = view.knobW, h = view.knobH;
      place(kn.root, view.knobX + col * (w + 6), view.knobY + row * (h + 6), w, h);
      var labelH = 16, valueH = 20;
      place(kn.label, 0, 3, w, labelH);
      kn.label.style.lineHeight = labelH + 'px';
      if (!kn.canvas) {
        return;
      }
      if (view.mini) {
        // no room for a ring: a bar along the bottom
        kn.barW = w - 14;
        place(kn.canvas, 6, h - 10, kn.barW, 5);
        kn.canvas.width = Math.round(kn.barW * view.ratio);
        kn.canvas.height = Math.round(5 * view.ratio);
        kn.size = 5;
        place(kn.value, 0, labelH + 2, w, valueH);
      } else {
        var size = Math.max(10, Math.min(w - 8, h - labelH - valueH - 6));
        place(kn.canvas, (w - size) / 2, labelH + 3, size, size);
        kn.canvas.width = Math.round(size * view.ratio);
        kn.canvas.height = Math.round(size * view.ratio);
        kn.size = size;
        place(kn.value, 0, h - valueH - 3, w, valueH);
      }
      kn.value.style.lineHeight = valueH + 'px';
    }

    // Where a knob's value is between the setting's ends (0-1), or null.
    function fraction(kn) {
      var role = kn.role, v = role && kn.item ? parseValue(role, kn.item.value) : null;
      if (!role || v === null || isNaN(v)) {
        return null;
      }
      if (v === Infinity || v === -Infinity) {
        return v > 0 ? 1 : 0;
      }
      if (role.log) {
        return Math.log(clamp(v, role.min, role.max) / role.min) / Math.log(role.max / role.min);
      }
      return (clamp(v, role.min, role.max) - role.min) / (role.max - role.min);
    }

    // The ring: where the value is between the setting's ends.
    function drawKnob(kn) {
      var c = kn.ctx, s = kn.size;
      if (!c || !s) {
        return;
      }
      var dark = document.documentElement.className === 'dark';
      var f = fraction(kn);
      c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      if (view.mini) {
        c.fillStyle = dark ? '#111322' : '#191d2d';
        c.fillRect(0, 0, kn.barW, s);
        if (f !== null) {
          c.fillStyle = AMBER;
          c.fillRect(0, 0, Math.max(2, kn.barW * f), s);
        }
        return;
      }
      c.clearRect(0, 0, s, s);
      var r = s / 2 - 4, from = Math.PI * 0.75, span = Math.PI * 1.5;
      c.lineWidth = Math.max(3, s / 12);
      c.lineCap = 'round';
      c.strokeStyle = dark ? '#23293a' : '#323a4e';
      c.beginPath();
      c.arc(s / 2, s / 2, r, from, from + span, false);
      c.stroke();
      if (f !== null) {
        c.strokeStyle = AMBER;
        c.beginPath();
        c.arc(s / 2, s / 2, r, from, from + span * Math.max(0.001, f), false);
        c.stroke();
      }
      // the knob itself, with its pointer
      c.fillStyle = dark ? '#1b1f2f' : '#202536';
      c.beginPath();
      c.arc(s / 2, s / 2, r * 0.68, 0, Math.PI * 2, false);
      c.fill();
      if (f !== null) {
        var a = from + span * f;
        c.strokeStyle = '#dae5f5';
        c.lineWidth = Math.max(2, s / 20);
        c.beginPath();
        c.moveTo(s / 2 + Math.cos(a) * r * 0.25, s / 2 + Math.sin(a) * r * 0.25);
        c.lineTo(s / 2 + Math.cos(a) * r * 0.6, s / 2 + Math.sin(a) * r * 0.6);
        c.stroke();
      }
    }

    // ----- the curve: drag sideways for the threshold, up and down for the ratio -----

    opts.bindPointer(canvas, function () {
      var sx, sy, sent, axis;
      return {
        start: function (x, y) {
          sx = x;
          sy = y;
          sent = 0;
          axis = '';
        },
        move: function (x, y) {
          var dx = x - sx, dy = y - sy;
          if (!axis) {
            if (Math.abs(dx) < LOCK_PX && Math.abs(dy) < LOCK_PX) {
              return;
            }
            axis = Math.abs(dx) >= Math.abs(dy) ? 'thr' : 'ratio';
          }
          var item = view.found[axis];
          if (!item) {
            return;
          }
          // Right raises the threshold; down flattens the curve (more ratio).
          var steps = Math.round((axis === 'thr' ? dx : dy) / STEP_PX);
          if (steps !== sent) {
            opts.dragging(true);
            opts.turn(item, steps - sent);
            sent = steps;
          }
        },
        end: function () {
          opts.dragging(false);
        }
      };
    });

    function xOf(db) {
      return (db - IN_MIN) / (IN_MAX - IN_MIN) * view.plotW;
    }

    // Output: from IN_MIN up to 0 dB, or higher when Make Up lifts the curve over it.
    function yOf(db) {
      return view.h - (db - IN_MIN) / (view.outMax - IN_MIN) * view.h;
    }

    function drawGraph() {
      if (!ctx || !view.w) {
        return;
      }
      var c = ctx, W = view.plotW, H = view.h, k, x, y, db;
      var dark = document.documentElement.className === 'dark';
      var back = dark ? '#0d101e' : '#181b2b', line = dark ? '#202536' : '#282f41';
      var s = settings();
      view.outMax = s.known ? clamp(Math.ceil((curve(IN_MAX, s.thr, s.ratio, s.width) + s.make) / 6) * 6, 0, 30) : 0;
      c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      c.fillStyle = back;
      c.fillRect(0, 0, view.w, view.h);

      // grid, every 10 dB
      c.lineWidth = 1;
      c.font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.fillStyle = '#7888a3';
      var labelX = W / 6 < 26 ? 20 : 10, labelY = H / 6 < 18 ? 20 : 10;
      c.textAlign = 'left';
      for (db = -50; db < 0; db += 10) {
        x = Math.round(xOf(db)) + 0.5;
        c.strokeStyle = line;
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x, H);
        c.stroke();
        if (db % labelX === 0) {
          c.textBaseline = 'bottom';
          c.fillText(String(db), x + 2, H - 2);
        }
      }
      for (db = -50; db < view.outMax; db += 10) {
        y = Math.round(yOf(db)) + 0.5;
        c.strokeStyle = db === 0 ? '#434e64' : line;
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(W, y);
        c.stroke();
        if (db % labelY === 0) {
          c.textBaseline = 'top';
          c.fillText(db > 0 ? '+' + db : String(db), 3, y + 2);
        }
      }
      // 1:1, faintly
      c.strokeStyle = '#3e485d';
      c.beginPath();
      c.moveTo(0, H);
      c.lineTo(W, yOf(IN_MAX));
      c.stroke();

      if (s.known) {
        // the threshold
        x = Math.round(xOf(clamp(s.thr, IN_MIN, IN_MAX))) + 0.5;
        c.strokeStyle = 'rgba(76, 180, 255, 0.45)';
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x, H);
        c.stroke();

        // the curve, filled below
        var pts = [], n = Math.max(20, Math.round(W / 3));
        for (k = 0; k <= n; k++) {
          db = IN_MIN + (IN_MAX - IN_MIN) * k / n;
          pts.push(clamp(yOf(curve(db, s.thr, s.ratio, s.width) + s.make), -4, H + 4));
        }
        c.beginPath();
        c.moveTo(0, H);
        for (k = 0; k <= n; k++) {
          c.lineTo(W * k / n, pts[k]);
        }
        c.lineTo(W, H);
        c.closePath();
        c.fillStyle = 'rgba(76, 180, 255, 0.12)';
        c.fill();
        c.beginPath();
        for (k = 0; k <= n; k++) {
          if (k === 0) { c.moveTo(0, pts[0]); } else { c.lineTo(W * k / n, pts[k]); }
        }
        c.strokeStyle = AMBER;
        c.lineWidth = 2;
        c.stroke();

        // where the track's level is now
        var input = meterDb(view.meter);
        if (input > IN_MIN) {
          c.beginPath();
          c.arc(xOf(input), clamp(yOf(curve(input, s.thr, s.ratio, s.width) + s.make), 0, H),
                5, 0, Math.PI * 2, false);
          c.fillStyle = '#ffffff';
          c.fill();
        }

        // the threshold's value, at the top
        c.fillStyle = AMBER;
        c.textBaseline = 'top';
        c.textAlign = x > W - 60 ? 'right' : 'left';
        c.fillText(tidy(roleOf('thr'), view.found.thr.value), x + (x > W - 60 ? -4 : 4), 4);
      } else {
        c.fillStyle = '#9dacc4';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = '13px "Helvetica Neue", Helvetica, Arial, sans-serif';
        c.fillText('Waiting for values from Logic…', W / 2, H / 2);
      }
      drawMeter(s);
    }

    // Gain reduction, from the top down (as in Logic's Compressor).
    function drawMeter(s) {
      var c = ctx, x0 = view.plotW + 6, mw = view.w - x0, H = view.h;
      var top = 16, bottom = H - 4, h = bottom - top, MAX = 20, k, y;
      if (mw < 10) {
        return;
      }
      c.fillStyle = '#7888a3';
      c.font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'top';
      c.fillText('≈ GR', x0 + mw / 2, 2);
      var barX = x0 + 2, barW = Math.max(6, Math.min(16, mw - 26));
      c.fillStyle = '#000000';
      c.fillRect(barX, top, barW, h);
      var grH = Math.min(1, view.gr / MAX) * h;
      if (grH > 0.5) {
        c.fillStyle = AMBER;
        c.fillRect(barX, top, barW, grH);
      }
      c.textAlign = 'left';
      c.textBaseline = 'middle';
      var marks = [0, 3, 6, 10, 20];
      for (k = 0; k < marks.length; k++) {
        y = Math.round(top + marks[k] / MAX * h) + 0.5;
        c.strokeStyle = '#4c576f';
        c.beginPath();
        c.moveTo(barX + barW, y);
        c.lineTo(barX + barW + 3, y);
        c.stroke();
        if (barX + barW + 5 + 12 <= view.w) {
          c.fillStyle = '#7888a3';
          c.fillText(String(marks[k]), barX + barW + 5, Math.min(Math.max(y, top + 5), bottom - 5));
        }
      }
    }

    // ----- life cycle -----

    function tick() {
      if (!view.open) {
        return;
      }
      var m = opts.meter ? opts.meter() : -1;
      var s = settings(), target = 0;
      if (s.known && m > 0) {
        target = reduction(meterDb(m), s.thr, s.ratio, s.width);
      }
      // Up at once, back slowly, as a meter does.
      var gr = target >= view.gr ? target : Math.max(target, view.gr - 0.8);
      if (m !== view.meter || Math.abs(gr - view.gr) > 0.05) {
        view.meter = m;
        view.gr = gr;
        view.dirty = true;
      }
      if (view.dirty) {
        view.dirty = false;
        drawGraph();
      }
    }

    function setOpen(open) {
      if (open === view.open) {
        return;
      }
      view.open = open;
      rootEl.style.display = open ? 'block' : 'none';
      if (open && !view.timer) {
        view.timer = setInterval(tick, TICK);
      } else if (!open && view.timer) {
        clearInterval(view.timer);
        view.timer = null;
        view.gr = 0;
        view.meter = -1;
      }
      view.dirty = true;
    }

    // items: the plug-in's settings (display.readPlugin), or null to close.
    function show(items) {
      if (!items) {
        setOpen(false);
        return;
      }
      var sig = '';
      for (var k = 0; k < items.length; k++) {
        sig += items[k].u + '.' + items[k].ch + '=' + items[k].label + ':' + items[k].value + '|';
      }
      setOpen(true);
      if (sig !== view.sig) {
        view.sig = sig;
        view.items = items;
        view.found = match(items);
        renderKnobs();
        view.dirty = true;
      }
      tick();
    }

    // width, height: the area the view covers; top: where it starts in the parent
    function layout(width, height, top) {
      var p = 6;
      place(rootEl, 0, top || 0, width, height);
      var wide = width > height * 1.25;
      var small = width < 520 || height < 320;
      var minW = small ? 58 : 70, minH = small ? 66 : 82, graphW, graphH, areaX, areaY, areaW, areaH;
      if (wide) {
        // the curve on the left (with its meter), knobs on the right
        graphH = height - 2 * p;
        graphW = Math.min(Math.round(graphH * 1.2) + 40, Math.round(width * (small ? 0.45 : 0.5)));
        areaX = p + graphW + p;
        areaY = p;
        areaW = width - areaX - p;
        areaH = height - 2 * p;
        view.mini = Math.floor((areaH + 6) / (minH + 6)) < 2;
        if (view.mini) {
          minH = 48;    // label, value and a bar
        }
        view.cols = clamp(Math.floor((areaW + 6) / (minW + 6)), 1, 4);
        view.rows = clamp(Math.floor((areaH + 6) / (minH + 6)), 1, 4);
        if (view.cols * view.rows > 8) {
          view.rows = Math.ceil(8 / view.cols);
        }
      } else {
        // the curve on top, two rows of knobs under it
        view.mini = false;
        view.cols = clamp(Math.floor((width - 2 * p + 6) / (minW + 6)), 1, 4);
        var knobH = Math.min(110, Math.max(minH, Math.round(height * 0.21)));
        // two rows when the curve keeps enough room
        view.rows = height - 2 * knobH - 4 * p > Math.max(140, height * 0.4) ? 2 : 1;
        areaH = view.rows * knobH + (view.rows - 1) * 6;
        areaW = width - 2 * p;
        graphW = width - 2 * p;
        graphH = height - 3 * p - areaH;
        areaX = p;
        areaY = p + graphH + p;
      }
      view.knobW = Math.floor((areaW - (view.cols - 1) * 6) / view.cols);
      view.knobH = Math.min(wide ? 120 : 110, Math.floor((areaH - (view.rows - 1) * 6) / view.rows));
      view.knobX = areaX;
      view.knobY = areaY + Math.max(0, (areaH - view.rows * view.knobH - (view.rows - 1) * 6) / 2);
      view.w = Math.max(10, graphW);
      view.h = Math.max(10, graphH);
      view.plotW = Math.max(10, view.w - (view.w < 240 ? 30 : 46));
      place(canvas, p, p, view.w, view.h);
      canvas.width = Math.round(view.w * view.ratio);
      canvas.height = Math.round(view.h * view.ratio);
      view.layoutKey = [width, height, view.cols, view.rows].join('x');
      renderKnobs();
      view.dirty = true;
      if (view.open) {
        tick();
      }
    }

    return {
      root: rootEl,
      show: show,
      layout: layout,
      isOpen: function () {
        return view.open;
      },
      redraw: function () {
        for (var k = 0; k < knobs.length; k++) {
          drawKnob(knobs[k]);
        }
        view.dirty = true;
      }
    };
  }

  var api = {
    createCompView: createCompView,
    isCompressor: isCompressor,
    looksLikeCompressor: looksLikeCompressor,
    parseValue: parseValue,
    match: match,
    curve: curve,
    kneeWidth: kneeWidth,
    reduction: reduction,
    tidy: tidy,
    meterDb: meterDb,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.comp = api;
    root.LR.createCompView = createCompView;
  }
}(this));
