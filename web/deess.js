/*
 * Legacy Remote: graph view for Logic's DeEsser 2.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is DeEsser 2
 * ("DeEss2" in the list of inserts). plugins.js reads its settings from Logic's
 * displays (display.readPlugin) and keeps them current; this view finds the
 * ones it knows and draws them over a frequency axis (20 Hz to 20 kHz):
 * - the Detector Freq as a band, with a handle on it;
 * - the Threshold as the handle's height (and a line across);
 * - the Max Reduction as the depth of the dip under the handle: as far as
 *   DeEsser 2 may pull the band down.
 * Dragging the handle (or anywhere on the graph) sideways turns Detector Freq,
 * up and down turns Threshold; a drag that starts at the bottom of the dip
 * turns Max Reduction. The knobs turn them too, and Filter Solo is a button.
 *
 * The dip's shape is a picture, not DeEsser 2's filter: Mackie Control sends
 * neither the filter's shape nor the gain reduction.
 * Settings the view doesn't know still get a knob, and "Tiles" shows them all
 * as in any plug-in.
 *
 * As recorded from Logic 11 with extenders (wide layout, 4 settings a unit,
 * 14 characters each, values without units):
 *   "Detector Freq Threshold                   Max Reduction "
 *   "7001          -9.5                        20.0          "
 *   "              Filter Solo   -             -             "
 *   "              Off                                       "
 * (Logic leaves two places blank: settings it hides.)
 *
 * ES5 only. Works in the page (window.LR.createDeessView) and in node
 * (require), for the tests.
 */
(function (root) {
  'use strict';

  var STEP_PX = 8;          // drag distance per knob step (as for the tiles)
  var LOCK_PX = 8;          // the graph: which way the drag goes, once it went this far
  var F_MIN = 20;           // the frequency axis, in Hz
  var F_MAX = 20000;
  var DB_TOP = 0;           // the level axis, in dB: 0 at the top...
  var DB_LOW = -60;         // ...down to here, or lower when the dip goes further
  var SPREAD = 0.45;        // the dip's width, in octaves (a picture: see above)
  var AMBER = '#4cb4ff';

  // The settings the view knows, in the order their knobs come. re: Logic's
  // name for it, long (wide layout, as recorded) or short (one unit: guessed).
  // The ends are guesses too: they only place the knobs' rings.
  var ROLES = [
    { id: 'freq', label: 'Detector Freq', short: 'Freq', re: /^(det(ector)?\.? ?f|dtc ?f|detfr|freq|frq)/i,
      min: 500, max: 20000, log: true },
    { id: 'thr', label: 'Threshold', re: /^thr/i, min: -60, max: 0 },
    { id: 'max', label: 'Max Reduction', short: 'Max Red.', re: /^(max|mx) ?r|^max(imum)?$|^reduc/i, min: 0, max: 40 },
    { id: 'solo', label: 'Filter Solo', tiny: 'Solo', re: /^(filter ?solo|fi?lt ?sol|f\.? ?solo|solo)/i, toggle: true }
  ];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // DeEsser 2, by the name Logic gives it: "DeEss2" in the list of inserts,
  // "DeEsser 2" over its settings. Not the old DeEsser: other settings.
  function isDeEsser(name) {
    return /^de-?ess(er)? ?2$/i.test(name || '');
  }

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. Detector Freq, Threshold and Max Reduction together are DeEsser 2's.
  function looksLikeDeEsser(items) {
    var found = match(items || []);
    return !!(found.freq && found.thr && found.max);
  }

  // "7001", "7.0k", "7001 Hz", "-9.5", "-9,5 dB", "20.0"
  function parseValue(role, text) {
    text = text || '';
    var m = /([-+]?\d+(?:[.,]\d+)?)\s*(k)?/i.exec(text);
    if (!m) {
      return null;
    }
    var v = parseFloat(m[1].replace(',', '.'));
    if (m[2]) {
      v *= 1000;
    }
    return v;
  }

  // Which item (from display.readPlugin) is which setting. Returns
  // { freq: item, thr: item, max: item, solo: item, others: [the rest] }.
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

  // Is a switch's value on? ("On", "1", not "Off", "0", "")
  function isOn(text) {
    return /^(on|1|yes|solo)$/i.test((text || '').replace(/^\s+|\s+$/g, ''));
  }

  // Logic's value, tidied, with its unit. The number stays as Logic wrote it.
  function tidy(role, text) {
    text = text || '';
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    if (!role || !m || role.toggle) {
      return text;
    }
    if (role.id === 'freq') {
      return /\dk|\d\s*k/i.test(text) ? m[0] + ' kHz' : m[0] + ' Hz';
    }
    return m[0] + ' dB';
  }

  // The frequency as a short label: "7.0k", "800".
  function shortFreq(hz) {
    if (hz >= 10000) {
      return Math.round(hz / 1000) + 'k';
    }
    if (hz >= 1000) {
      return (Math.round(hz / 100) / 10) + 'k';
    }
    return String(Math.round(hz));
  }

  // How far down the dip is at a frequency (dB, 0 or more): the Max Reduction at
  // the Detector Freq, less further off.
  function dip(f, freq, depth) {
    var oct = Math.log(f / freq) / Math.LN2;
    return depth * Math.exp(-oct * oct / (2 * SPREAD * SPREAD));
  }

  // ---------- view ----------

  /*
   * opts: { parent, el(tag, cls, parent), place(el, x, y, w, h), setText(el, text),
   *         bindPointer(el, makeHandler), turn(item, steps), press(item), dragging(on) }
   */
  function createDeessView(opts) {
    var el = opts.el, place = opts.place, setText = opts.setText;
    var rootEl = el('div', 'comp deess', opts.parent);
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
      dbLow: DB_LOW,          // the bottom of the level axis
      knobW: 0, knobH: 0, cols: 1, rows: 1, knobX: 0, knobY: 0,
      mini: false,            // knobs as label, value and bar (short screens)
      kpage: 0,               // which knobs show, when not all of them fit
      count: 0,               // knobs, when last laid out
      size: null,             // [width, height, top], when last laid out
      ratio: window.devicePixelRatio || 1,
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
        freq: clamp(value('freq', 7000), F_MIN, F_MAX),
        thr: value('thr', -10),
        max: Math.max(0, value('max', 0)),
        solo: !!view.found.solo && isOn(view.found.solo.value),
        known: !!(view.found.freq && view.found.thr)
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
        var sx, sy, sent, moved, item, toggle;
        return {
          start: function (x, y) {
            sx = x;
            sy = y;
            sent = 0;
            moved = false;
            item = k.item;
            toggle = !k.role || !!k.role.toggle;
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
            if (item && !moved && toggle) {
              opts.press(item);    // Filter Solo, say: as a tap on its tile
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
        setText(moreValue, (view.kpage + 1) + '/' + pages + ' ›');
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
        var on = !!kn.role && !!kn.role.toggle && isOn(entry.item.value);
        kn.root.className = 'btn comp-knob' + (kn.role && kn.role.toggle ? ' deess-switch' : '') +
          (on ? ' on' : '') + (kn.root.className.indexOf(' pressed') >= 0 ? ' pressed' : '');
        setText(kn.label, kn.role ? (view.knobW < 64 && kn.role.tiny) || (view.knobW < 90 && kn.role.short) ||
          kn.role.label : entry.item.label);
        setText(kn.value, entry.item.value ? tidy(kn.role, entry.item.value) : '–');
        at = view.layoutKey + ':' + k + ':' + (kn.role && kn.role.toggle ? 's' : 'k');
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
      if (kn.role && kn.role.toggle) {
        // a switch: no ring, the value in the middle
        kn.canvas.style.display = 'none';
        kn.size = 0;
        place(kn.value, 0, Math.max(labelH + 2, (h - valueH) / 2 + 4), w, valueH);
      } else if (view.mini) {
        // no room for a ring: a bar along the bottom
        kn.canvas.style.display = 'block';
        kn.barW = w - 14;
        place(kn.canvas, 6, h - 10, kn.barW, 5);
        kn.canvas.width = Math.round(kn.barW * view.ratio);
        kn.canvas.height = Math.round(5 * view.ratio);
        kn.size = 5;
        place(kn.value, 0, labelH + 2, w, valueH);
      } else {
        kn.canvas.style.display = 'block';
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
      if (!role || role.toggle || v === null || isNaN(v)) {
        return null;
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

    // ----- the graph -----

    function xOf(f) {
      return Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN) * view.w;
    }

    function yOf(db) {
      return (DB_TOP - db) / (DB_TOP - view.dbLow) * view.h;
    }

    // Sideways for Detector Freq, up and down for Threshold; from the bottom of
    // the dip, up and down for Max Reduction.
    opts.bindPointer(canvas, function () {
      var sx, sy, sent, axis, low;
      return {
        start: function (x, y) {
          sx = x;
          sy = y;
          sent = 0;
          axis = '';
          // Where on the canvas: the pointer's page position less the canvas's.
          var s = settings(), r = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
          low = false;
          if (r && s.known && view.found.max && s.max > 3) {
            var cx = x - r.left, cy = y - r.top;
            var bx = xOf(s.freq), by = yOf(s.thr - s.max), hy = yOf(s.thr);
            low = Math.abs(cx - bx) < 40 && Math.abs(cy - by) < Math.abs(cy - hy) && Math.abs(cy - by) < 30;
          }
        },
        move: function (x, y) {
          var dx = x - sx, dy = y - sy;
          if (!axis) {
            if (Math.abs(dx) < LOCK_PX && Math.abs(dy) < LOCK_PX) {
              return;
            }
            axis = Math.abs(dx) >= Math.abs(dy) ? 'freq' : low ? 'max' : 'thr';
          }
          var item = view.found[axis];
          if (!item) {
            return;
          }
          // Right raises the frequency, up the threshold; down deepens the dip.
          var steps = Math.round((axis === 'freq' ? dx : axis === 'max' ? dy : -dy) / STEP_PX);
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

    var GRID_F = [50, 100, 200, 500, 1000, 2000, 5000, 10000];

    function drawGraph() {
      if (!ctx || !view.w) {
        return;
      }
      var c = ctx, W = view.w, H = view.h, k, x, y, db, f;
      var dark = document.documentElement.className === 'dark';
      var back = dark ? '#0d101e' : '#181b2b', line = dark ? '#202536' : '#282f41';
      var s = settings();
      // Deep enough for the dip, in 20 dB steps.
      view.dbLow = s.known ? clamp(Math.floor((s.thr - s.max - 6) / 20) * 20, -100, DB_LOW) : DB_LOW;
      c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      c.fillStyle = back;
      c.fillRect(0, 0, W, H);

      // grid: frequencies, and every 10 dB (20 dB when it's short)
      c.lineWidth = 1;
      c.font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.fillStyle = '#7888a3';
      c.textAlign = 'left';
      c.textBaseline = 'bottom';
      for (k = 0; k < GRID_F.length; k++) {
        f = GRID_F[k];
        x = Math.round(xOf(f)) + 0.5;
        c.strokeStyle = /^1/.test(String(f)) ? '#323a4e' : line;
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x, H);
        c.stroke();
        if (((/^1/.test(String(f)) && (W >= 160 || f >= 1000)) || W > 420) &&
            x + 4 + c.measureText(shortFreq(f)).width <= W) {
          c.fillText(shortFreq(f), x + 2, H - 2);
        }
      }
      var dbStep = H < 160 ? 20 : 10;
      for (db = DB_TOP - dbStep; db > view.dbLow; db -= dbStep) {
        y = Math.round(yOf(db)) + 0.5;
        c.strokeStyle = line;
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(W, y);
        c.stroke();
        if (db % 20 === 0) {
          c.textBaseline = 'top';
          c.fillText(String(db), 3, y + 2);
        }
      }

      if (!s.known) {
        c.fillStyle = '#9dacc4';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = '13px "Helvetica Neue", Helvetica, Arial, sans-serif';
        c.fillText('Waiting for values from Logic…', W / 2, H / 2);
        return;
      }

      var fx = xOf(s.freq), ty = yOf(s.thr);

      // the band the detector listens to (brighter while Filter Solo is on)
      var bandL = xOf(Math.max(F_MIN, s.freq / Math.pow(2, SPREAD * 1.6)));
      var bandR = xOf(Math.min(F_MAX, s.freq * Math.pow(2, SPREAD * 1.6)));
      c.fillStyle = s.solo ? 'rgba(76, 180, 255, 0.22)' : 'rgba(76, 180, 255, 0.08)';
      c.fillRect(bandL, 0, bandR - bandL, H);
      x = Math.round(fx) + 0.5;
      c.strokeStyle = 'rgba(76, 180, 255, 0.45)';
      c.beginPath();
      c.moveTo(x, 0);
      c.lineTo(x, H);
      c.stroke();

      // the threshold, across
      y = Math.round(ty) + 0.5;
      c.strokeStyle = 'rgba(76, 180, 255, 0.6)';
      c.lineWidth = 1;
      for (x = 0; x < W; x += 8) {
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(Math.min(W, x + 4), y);
        c.stroke();
      }

      // the dip: as far down as Max Reduction lets it go
      var pts = [], n = Math.max(40, Math.round(W / 3));
      for (k = 0; k <= n; k++) {
        f = F_MIN * Math.pow(F_MAX / F_MIN, k / n);
        pts.push(clamp(yOf(s.thr - dip(f, s.freq, s.max)), -4, H + 4));
      }
      c.beginPath();
      c.moveTo(0, ty);
      for (k = 0; k <= n; k++) {
        c.lineTo(W * k / n, pts[k]);
      }
      c.lineTo(W, ty);
      c.closePath();
      c.fillStyle = 'rgba(76, 180, 255, 0.18)';
      c.fill();
      c.beginPath();
      for (k = 0; k <= n; k++) {
        if (k === 0) { c.moveTo(0, pts[0]); } else { c.lineTo(W * k / n, pts[k]); }
      }
      c.strokeStyle = AMBER;
      c.lineWidth = 2;
      c.stroke();

      // Max Reduction: its depth, marked at the bottom of the dip. A small graph
      // leaves the numbers to the knobs.
      var roomy = W >= 220 && H >= 110;
      var by = yOf(s.thr - s.max);
      if (view.found.max && s.max > 0.5) {
        c.fillStyle = AMBER;
        c.beginPath();
        c.arc(fx, clamp(by, 0, H), 4, 0, Math.PI * 2, false);
        c.fill();
      }
      if (view.found.max && roomy) {
        c.fillStyle = AMBER;
        c.font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
        c.textAlign = fx > W - 70 ? 'right' : 'left';
        c.textBaseline = 'middle';
        var dy = clamp(by, 8, H - 18);
        c.fillText('−' + tidy(roleOf('max'), view.found.max.value).replace(/^[-+]/, ''),
                   fx + (fx > W - 70 ? -9 : 9), dy);
      }

      // the handle: Detector Freq across, Threshold up and down
      c.beginPath();
      c.arc(fx, clamp(ty, 0, H), 9, 0, Math.PI * 2, false);
      c.fillStyle = '#ffffff';
      c.fill();
      c.lineWidth = 3;
      c.strokeStyle = AMBER;
      c.stroke();

      // the values, at the top: frequency, threshold
      if (!roomy) {
        return;
      }
      c.fillStyle = AMBER;
      c.font = '11px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.textBaseline = 'top';
      var right = fx > W - 90;
      c.textAlign = right ? 'right' : 'left';
      c.fillText(tidy(roleOf('freq'), view.found.freq.value), fx + (right ? -6 : 6), 4);
      c.textBaseline = ty < 24 ? 'top' : 'bottom';
      c.fillText(tidy(roleOf('thr'), view.found.thr.value), fx + (right ? -14 : 14),
                 ty < 24 ? clamp(ty, 0, H) + 12 : clamp(ty, 0, H) - 6);
      if (s.solo) {
        c.textAlign = 'right';
        c.textBaseline = 'top';
        c.fillStyle = '#ffffff';
        c.fillText('Filter Solo', W - 6, right ? 20 : 4);
      }
    }

    // ----- life cycle -----

    function setOpen(open) {
      if (open === view.open) {
        return;
      }
      view.open = open;
      rootEl.style.display = open ? 'block' : 'none';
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
      var opening = !view.open;
      setOpen(true);
      if (sig !== view.sig || opening) {
        view.sig = sig;
        view.items = items;
        view.found = match(items);
        if (knobItems().length !== view.count && view.size) {
          layout(view.size[0], view.size[1], view.size[2]);   // knobs come or go
        } else {
          renderKnobs();
          drawGraph();
        }
      }
    }

    // width, height: the area the view covers; top: where it starts in the parent
    function layout(width, height, top) {
      var p = 6, count = Math.max(1, knobItems().length);
      view.size = [width, height, top];
      view.count = knobItems().length;
      place(rootEl, 0, top || 0, width, height);
      var wide = width > height * 1.25;
      var small = width < 520 || height < 320;
      var minW = small ? 58 : 70, minH = small ? 66 : 82, graphW, graphH, areaX, areaY, areaW, areaH;
      if (wide) {
        // the graph on the left, the knobs on the right in two columns
        areaH = height - 2 * p;
        view.mini = Math.floor((areaH + 6) / (minH + 6)) < 2;
        if (view.mini) {
          minH = 48;
        }
        view.rows = clamp(Math.floor((areaH + 6) / (minH + 6)), 1, 4);
        var kw = small ? (view.mini ? 58 : 74) : Math.min(130, Math.round(width * 0.13));
        // two columns, or (on a short screen) as many as leave the graph 140 px
        var most = view.mini ? Math.floor((width - 3 * p - 140 + 6) / (kw + 6)) : 2;
        view.cols = clamp(Math.ceil(count / view.rows), 1, clamp(most, 1, 4));
        areaW = view.cols * kw + (view.cols - 1) * 6;
        graphW = width - areaW - 3 * p;
        graphH = height - 2 * p;
        areaX = p + graphW + p;
        areaY = p;
        view.rows = clamp(Math.ceil(count / view.cols), 1, view.rows);
      } else {
        // the graph on top, the knobs under it: one row if they fit, else two
        view.mini = false;
        var fit = clamp(Math.floor((width - 2 * p + 6) / (minW + 6)), 1, 4);
        view.cols = Math.min(fit, count);
        var knobH = Math.min(110, Math.max(minH, Math.round(height * 0.2)));
        view.rows = count > view.cols && height - 2 * knobH - 4 * p > Math.max(140, height * 0.4) ? 2 : 1;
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
      place(canvas, p, p, view.w, view.h);
      canvas.width = Math.round(view.w * view.ratio);
      canvas.height = Math.round(view.h * view.ratio);
      view.layoutKey = [width, height, view.cols, view.rows].join('x');
      renderKnobs();
      drawGraph();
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
        drawGraph();
      }
    };
  }

  var api = {
    createDeessView: createDeessView,
    isDeEsser: isDeEsser,
    looksLikeDeEsser: looksLikeDeEsser,
    parseValue: parseValue,
    match: match,
    isOn: isOn,
    tidy: tidy,
    dip: dip,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.deess = api;
    root.LR.createDeessView = createDeessView;
  }
}(this));
