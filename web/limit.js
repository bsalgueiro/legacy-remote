/*
 * Legacy Remote: graph view for Logic's Adaptive Limiter.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is the
 * Adaptive Limiter ("AdLimt" in the list of inserts). plugins.js reads its
 * settings from Logic's displays (display.readPlugin) and keeps them current;
 * this view finds the ones it knows (Input Scale, Gain, Out Ceiling, Lookahead,
 * Remove DC), draws the level a full-scale peak takes through Input Scale and
 * Gain up to the Out Ceiling, and shows the numbers as knobs and Remove DC as
 * a button. Dragging the diagram turns Gain, or Out Ceiling when the drag
 * starts on its line.
 *
 * Mackie Control sends no gain reduction, only each track's meter. The line
 * marked "≈ Track" and the "≈ GR" meter are estimates: the selected track's
 * level taken as the Limiter's input and run through Input Scale and Gain
 * against the ceiling. Logic's meter is after the fader and every plug-in, so
 * this is a guide to how hard the settings push, not a reading.
 *
 * As seen with Logic 11 and extenders (wide layout, 4 settings a unit,
 * 14 characters each, values without units):
 *   "Input Scale" "0.0" | "Gain" "3.0" | "Out Ceiling" "0.0" | (blank)
 *   "Lookahead" "50"    | "Remove DC" "On"
 *
 * ES5 only. Works in the page (window.LR.createLimitView) and in node
 * (require), for the tests. Uses the Compressor view's styles (comp-*).
 */
(function (root) {
  'use strict';

  var STEP_PX = 8;          // drag distance per knob step (as for the tiles)
  var LOCK_PX = 6;          // the diagram: a drag starts once it went this far
  var GRAB_PX = 22;         // how near the ceiling line a drag must start to move it
  var TICK = 60;            // ms between meter redraws
  var AMBER = '#f0a030';

  // The settings the view knows, in the order their knobs come. Ranges are
  // only for the rings (guessed: Logic shows no units or ends on the display).
  var ROLES = [
    { id: 'scale', label: 'Input Scale', re: /^in(put)? ?sc/i, min: -30, max: 12, unit: 'dB' },
    { id: 'gain', label: 'Gain', re: /^gain$/i, min: 0, max: 30, unit: 'dB' },
    { id: 'ceil', label: 'Out Ceiling', re: /^(out ?c|ceil)/i, min: -20, max: 0, unit: 'dB' },
    { id: 'look', label: 'Lookahead', re: /^look/i, min: 0, max: 100, unit: 'ms' },
    { id: 'dc', label: 'Remove DC', re: /^(rem(ove)? ?dc|remdc|dc)/i, sw: true }
  ];

  // Mackie meter levels (0-12) in dB, roughly as Logic sends them (as comp.js).
  var METER_DB = [-Infinity, -60, -50, -40, -30, -20, -14, -10, -8, -6, -4, -2, 0];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // Logic's Adaptive Limiter, by the name Logic gives it: "AdLimt" in the
  // list of inserts, "Adaptive Limiter" over its settings. (Not the plain
  // Limiter, which is another plug-in.)
  function isLimiter(name) {
    return /^ad(apt(ive)?)? ?lim(i?t(er)?)?$/i.test(name || '');
  }

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. Only the Adaptive Limiter has an Out Ceiling with a Gain (the Gain
  // plug-in has a Gain too).
  function looksLikeLimiter(items) {
    var found = match(items || []);
    return !!(found.ceil && (found.gain || found.scale));
  }

  // "-3.0", "-3,0 dB", "50", "50 ms", "On"
  function parseValue(role, text) {
    text = text || '';
    if (role && role.sw) {
      return /^on/i.test(text) ? 1 : /^off/i.test(text) ? 0 : null;
    }
    var m = /([-+]?\d+(?:[.,]\d+)?)/.exec(text);
    return m ? parseFloat(m[1].replace(',', '.')) : null;
  }

  // Which item (from display.readPlugin) is which setting. Returns
  // { scale: item, gain: item, ..., others: [items the view doesn't know] }.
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

  // The level (dB) after Input Scale and Gain, and what leaves the Limiter.
  function levels(input, scale, gain, ceil) {
    var driven = input + scale + gain;
    return { driven: driven, out: Math.min(driven, ceil) };
  }

  // How much the Limiter takes off (dB, 0 or more) at an input level.
  function reduction(input, scale, gain, ceil) {
    if (input === -Infinity || isNaN(input)) {
      return 0;
    }
    return Math.max(0, input + scale + gain - ceil);
  }

  // Logic's value, with its unit: "3.0" -> "3.0 dB", "50" -> "50 ms".
  function tidy(role, text) {
    text = text || '';
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    if (!role || role.sw || !m) {
      return text;
    }
    return m[0] + ' ' + role.unit;
  }

  function meterDb(level) {
    return METER_DB[clamp(Math.round(level), 0, METER_DB.length - 1)];
  }

  function signed(v) {
    var t = (Math.round(v * 10) / 10).toFixed(1);
    return v > 0.04 ? '+' + t : t === '-0.0' ? '0.0' : t;
  }

  // ---------- view ----------

  /*
   * opts: { parent, el(tag, cls, parent), place(el, x, y, w, h), setText(el, text),
   *         bindPointer(el, makeHandler), turn(item, steps), press(item),
   *         dragging(on), meter(): the selected track's meter (0-12) or -1 }
   */
  function createLimitView(opts) {
    var el = opts.el, place = opts.place, setText = opts.setText;
    var rootEl = el('div', 'comp lim', opts.parent);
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
      plotW: 0,               // the diagram's part of it (the meter is on the right)
      top: 6, bottom: 0,      // the dB scale's ends, as the diagram last drew them
      dbMin: -24, dbMax: 6,
      knobW: 0, knobH: 0, cols: 1, rows: 1,
      mini: false,            // knobs as label, value and bar (short screens)
      kpage: 0,               // which knobs show, when not all of them fit
      ratio: window.devicePixelRatio || 1,
      timer: null,
      meter: -1,              // the meter as last drawn
      gr: 0,                  // the reduction shown (falls back slowly)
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
        scale: value('scale', 0),
        gain: value('gain', 0),
        ceil: value('ceil', 0),
        known: !!(view.found.ceil && (view.found.gain || view.found.scale))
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
        var sx, sy, sent, moved, item, sw;
        return {
          start: function (x, y) {
            sx = x;
            sy = y;
            sent = 0;
            moved = false;
            item = k.item;
            sw = !!(k.role && k.role.sw);
            k.root.className += ' pressed';
          },
          move: function (x, y) {
            if (!item || sw) {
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
            if (item && !moved && (sw || !k.role)) {
              opts.press(item);    // Remove DC, or a switch the view doesn't know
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
        var sw = !!(kn.role && kn.role.sw);
        var on = sw && parseValue(kn.role, entry.item.value) === 1;
        kn.root.className = 'btn comp-knob' + (sw ? ' lim-switch' : '') + (on ? ' lim-on' : '') +
          (kn.root.className.indexOf(' pressed') >= 0 ? ' pressed' : '');
        setText(kn.label, kn.role ? kn.role.label : entry.item.label);
        setText(kn.value, entry.item.value ? tidy(kn.role, entry.item.value) : '–');
        at = view.layoutKey + ':' + k + ':' + sw;
        if (kn.placed !== at) {
          kn.placed = at;
          placeKnob(kn, k, sw);
        }
        drawKnob(kn);
      }
    }

    function placeKnob(kn, k, sw) {
      var col = k % view.cols, row = Math.floor(k / view.cols);
      var w = view.knobW, h = view.knobH;
      place(kn.root, view.knobX + col * (w + 6), view.knobY + row * (h + 6), w, h);
      var labelH = 16, valueH = 20;
      if (sw) {
        // a button: its name and state in the middle
        kn.canvas.style.display = 'none';
        kn.size = 0;
        var lines = w < 68 ? 2 : 1;    // a narrow cell: "Remove" over "DC"
        kn.label.style.whiteSpace = lines > 1 ? 'normal' : '';
        place(kn.label, 2, h / 2 - lines * 13 - 1, w - 4, lines * 13);
        place(kn.value, 0, h / 2 + 1, w, valueH);
        kn.label.style.lineHeight = '13px';
        kn.value.style.lineHeight = valueH + 'px';
        return;
      }
      place(kn.label, 0, 3, w, labelH);
      kn.label.style.lineHeight = labelH + 'px';
      kn.label.style.whiteSpace = '';
      if (!kn.canvas) {
        return;
      }
      kn.canvas.style.display = 'block';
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
      if (!role || role.sw || v === null || isNaN(v)) {
        return null;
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
        c.fillStyle = dark ? '#141414' : '#1e1e1e';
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
      c.strokeStyle = dark ? '#2a2a2a' : '#3c3c3c';
      c.beginPath();
      c.arc(s / 2, s / 2, r, from, from + span, false);
      c.stroke();
      if (f !== null) {
        c.strokeStyle = AMBER;
        c.beginPath();
        c.arc(s / 2, s / 2, r, from, from + span * Math.max(0.001, f), false);
        c.stroke();
      }
      c.fillStyle = dark ? '#202020' : '#262626';
      c.beginPath();
      c.arc(s / 2, s / 2, r * 0.68, 0, Math.PI * 2, false);
      c.fill();
      if (f !== null) {
        var a = from + span * f;
        c.strokeStyle = '#e8e8e8';
        c.lineWidth = Math.max(2, s / 20);
        c.beginPath();
        c.moveTo(s / 2 + Math.cos(a) * r * 0.25, s / 2 + Math.sin(a) * r * 0.25);
        c.lineTo(s / 2 + Math.cos(a) * r * 0.6, s / 2 + Math.sin(a) * r * 0.6);
        c.stroke();
      }
    }

    // ----- the diagram: drag up and down for Gain, or on the ceiling line for Out Ceiling -----

    function canvasY(y) {
      var r = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
      return r ? y - r.top : y;
    }

    opts.bindPointer(canvas, function () {
      var sy, sent, what;
      return {
        start: function (x, y) {
          var s = settings();
          sy = y;
          sent = 0;
          what = s.known && view.found.ceil &&
            Math.abs(canvasY(y) - yOf(clamp(s.ceil, view.dbMin, view.dbMax))) <= GRAB_PX ? 'ceil' : 'gain';
          if (!view.found[what]) {
            what = view.found.gain ? 'gain' : '';
          }
        },
        move: function (x, y) {
          var dy = sy - y, item = what ? view.found[what] : null;
          if (!item || (!sent && Math.abs(dy) < LOCK_PX)) {
            return;
          }
          // Up raises it.
          var steps = Math.round(dy / STEP_PX);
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

    function yOf(db) {
      return view.top + (view.dbMax - db) / (view.dbMax - view.dbMin) * (view.bottom - view.top);
    }

    // The four stages across the diagram: where each one's level is drawn.
    function stageX(k) {
      var col = view.plotW / 4;
      return { from: k * col + (k ? col * 0.18 : 0), to: (k + 1) * col, mid: (k + 0.5) * col };
    }

    // A level's path through the stages: In, after Input Scale, after Gain, Out.
    // Returns the y of its last stage.
    function path(c, lv) {
      var k, st, y = 0;
      c.beginPath();
      for (k = 0; k < 4; k++) {
        st = stageX(k);
        y = clamp(yOf(lv[k]), -4, view.h + 4);
        if (k === 0) {
          c.moveTo(st.from, y);
        } else {
          c.lineTo(st.from, y);    // a ramp from the stage before
        }
        c.lineTo(st.to, y);
      }
      return y;
    }

    function drawGraph() {
      if (!ctx || !view.w) {
        return;
      }
      var c = ctx, W = view.plotW, H = view.h, k, y, db, st;
      var dark = document.documentElement.className === 'dark';
      var back = dark ? '#101010' : '#1c1c1c', line = dark ? '#262626' : '#303030';
      var s = settings();
      var small = W < 200;
      var tiny = W < 160 || H < 130;    // too small for values: the knobs show them
      var font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
      var driven = s.scale + s.gain;
      view.dbMax = clamp(Math.ceil((Math.max(0, driven, s.ceil) + 1) / 6) * 6, 6, 48);
      view.dbMin = clamp(Math.floor((Math.min(-24, s.scale - 6, s.ceil - 12)) / 6) * 6, -60, -24);
      view.top = 6;
      view.bottom = H - 18;      // the stages' names under the diagram
      c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      c.fillStyle = back;
      c.fillRect(0, 0, view.w, view.h);
      c.lineWidth = 1;
      c.font = font;

      // grid, every 6 dB (labels every 6 or 12)
      var every = (view.bottom - view.top) / ((view.dbMax - view.dbMin) / 6) < 18 ? 12 : 6;
      c.textAlign = 'left';
      c.textBaseline = 'top';
      for (db = view.dbMin + 6; db < view.dbMax; db += 6) {
        y = Math.round(yOf(db)) + 0.5;
        c.strokeStyle = db === 0 ? '#505050' : line;
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(W, y);
        c.stroke();
        if (db % every === 0) {
          c.fillStyle = '#8c8c8c';
          c.fillText(db > 0 ? '+' + db : String(db), 3, y + 2);
        }
      }
      // the stages, with their names at the bottom
      var names = small ? ['In', 'Scale', 'Gain', 'Out'] : ['In', 'Input Scale', 'Gain', 'Out'];
      c.textAlign = 'center';
      c.textBaseline = 'bottom';
      for (k = 0; k < 4; k++) {
        st = stageX(k);
        if (k) {
          c.strokeStyle = line;
          c.beginPath();
          c.moveTo(Math.round(k * W / 4) + 0.5, view.top);
          c.lineTo(Math.round(k * W / 4) + 0.5, view.bottom);
          c.stroke();
        }
        c.fillStyle = '#8c8c8c';
        c.fillText(names[k], st.mid, H - 3);
      }

      if (!s.known) {
        c.fillStyle = '#b0b0b0';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = '13px "Helvetica Neue", Helvetica, Arial, sans-serif';
        c.fillText('Waiting for values from Logic…', W / 2, H / 2);
        drawMeter();
        return;
      }

      // A full-scale peak (0 dB in): filled below, amber.
      var peak = levels(0, s.scale, s.gain, s.ceil);
      var lv = [0, s.scale, driven, peak.out];
      path(c, lv);
      c.lineTo(W, view.bottom);
      c.lineTo(0, view.bottom);
      c.closePath();
      c.fillStyle = 'rgba(240, 160, 48, 0.12)';
      c.fill();
      path(c, lv);
      c.strokeStyle = AMBER;
      c.lineWidth = 2;
      c.stroke();
      c.lineWidth = 1;

      // What the ceiling takes off that peak, in the Out stage.
      var yCeil = Math.round(yOf(clamp(s.ceil, view.dbMin, view.dbMax))) + 0.5;
      st = stageX(3);
      if (driven > s.ceil + 0.05) {
        var yOver = clamp(yOf(driven), 0, H);
        c.fillStyle = 'rgba(220, 70, 50, 0.30)';
        c.fillRect(st.from, yOver, st.to - st.from, yCeil - yOver);
        c.strokeStyle = 'rgba(240, 160, 48, 0.6)';
        c.beginPath();
        for (var dx = st.from; dx < st.to; dx += 6) {
          c.moveTo(dx, Math.round(yOver) + 0.5);
          c.lineTo(Math.min(st.to, dx + 3), Math.round(yOver) + 0.5);
        }
        c.stroke();
        if (yCeil - yOver >= 12 && !tiny) {
          c.fillStyle = '#ffffff';
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText(signed(s.ceil - driven), st.mid, (yOver + yCeil) / 2);
        }
      }

      // The ceiling: a line across, its value and a grip on the right.
      c.strokeStyle = AMBER;
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(0, yCeil);
      c.lineTo(W, yCeil);
      c.stroke();
      c.lineWidth = 1;
      c.fillStyle = AMBER;
      c.fillRect(W - 6, yCeil - 9, 6, 18);
      c.textAlign = 'right';
      c.textBaseline = yCeil > view.bottom - 14 ? 'bottom' : 'top';
      if (!tiny) {
        c.fillText((small ? '' : 'Ceiling ') + signed(s.ceil) + ' dB', W - 10,
                   yCeil + (c.textBaseline === 'top' ? 4 : -4));
      }

      // The Gain handle, on the peak's level after Gain.
      if (view.found.gain) {
        st = stageX(2);
        y = clamp(yOf(driven), 6, view.bottom);
        c.beginPath();
        c.arc(st.mid, y, 6, 0, Math.PI * 2, false);
        c.fillStyle = AMBER;
        c.fill();
        c.strokeStyle = '#ffffff';
        c.lineWidth = 2;
        c.stroke();
        c.lineWidth = 1;
        c.fillStyle = AMBER;
        c.textAlign = 'center';
        c.textBaseline = y < view.top + 22 ? 'top' : 'bottom';
        if (!tiny) {
          c.fillText(signed(s.gain) + ' dB', st.mid, y + (c.textBaseline === 'top' ? 9 : -9));
        }
      }

      // Where the track's level is now (estimated): a thin white line.
      var input = meterDb(view.meter);
      if (input > view.dbMin) {
        var live = levels(input, s.scale, s.gain, s.ceil);
        var end = path(c, [input, input + s.scale, live.driven, live.out]);
        c.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        c.lineWidth = 1.5;
        c.stroke();
        c.lineWidth = 1;
        c.beginPath();
        c.arc(stageX(3).from + 8, end, 4, 0, Math.PI * 2, false);
        c.fillStyle = '#ffffff';
        c.fill();
        c.textAlign = 'left';
        c.textBaseline = 'bottom';
        c.fillText('≈ Track', 26, clamp(yOf(input), view.top + 12, view.bottom) - 3);
      }
      drawMeter();
    }

    // Estimated reduction, from the top down (as in the Compressor view).
    function drawMeter() {
      var c = ctx, x0 = view.plotW + 6, mw = view.w - x0, H = view.h;
      var top = 16, bottom = H - 4, h = bottom - top, MAX = 12, k, y;
      if (mw < 10) {
        return;
      }
      c.fillStyle = '#8c8c8c';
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
      var marks = [0, 3, 6, 9, 12];
      for (k = 0; k < marks.length; k++) {
        y = Math.round(top + marks[k] / MAX * h) + 0.5;
        c.strokeStyle = '#5a5a5a';
        c.beginPath();
        c.moveTo(barX + barW, y);
        c.lineTo(barX + barW + 3, y);
        c.stroke();
        if (barX + barW + 5 + 12 <= view.w) {
          c.fillStyle = '#8c8c8c';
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
        target = reduction(meterDb(m), s.scale, s.gain, s.ceil);
      }
      // Up at once, back slowly, as a meter does.
      var gr = target >= view.gr ? target : Math.max(target, view.gr - 0.5);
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
        var count = knobItems().length;
        view.sig = sig;
        view.items = items;
        view.found = match(items);
        if (knobItems().length !== count && view.w) {
          view.layoutKey = '';
          layout(view.width, view.height, view.at);   // the knobs' rows depend on how many
          return;
        }
        renderKnobs();
        view.dirty = true;
      }
      tick();
    }

    // width, height: the area the view covers; top: where it starts in the parent
    function layout(width, height, top) {
      var p = 6, n = Math.max(1, knobItems().length);
      view.width = width;
      view.height = height;
      view.at = top || 0;
      place(rootEl, 0, top || 0, width, height);
      var wide = width > height * 1.25;
      var small = width < 520 || height < 320;
      var minW = small ? 54 : 70, minH = small ? 66 : 82, graphW, graphH, areaX, areaY, areaW, areaH;
      if (wide) {
        // the diagram on the left (with its meter), knobs on the right
        graphH = height - 2 * p;
        graphW = Math.min(Math.round(graphH * 1.2) + 40, Math.round(width * (small ? 0.48 : 0.5)));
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
        view.rows = Math.min(view.rows, Math.ceil(n / view.cols));
        view.cols = Math.min(view.cols, Math.ceil(n / view.rows));
      } else {
        // the diagram on top, one or two rows of knobs under it
        view.mini = false;
        view.cols = clamp(Math.floor((width - 2 * p + 6) / (minW + 6)), 1, Math.max(4, Math.min(n, 5)));
        var knobH = Math.min(110, Math.max(minH, Math.round(height * 0.21)));
        var room = height - 2 * knobH - 4 * p > Math.max(140, height * 0.4) ? 2 : 1;
        view.rows = Math.min(room, Math.ceil(n / view.cols));
        view.cols = Math.min(view.cols, Math.ceil(n / view.rows));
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
    createLimitView: createLimitView,
    isLimiter: isLimiter,
    looksLikeLimiter: looksLikeLimiter,
    parseValue: parseValue,
    match: match,
    levels: levels,
    reduction: reduction,
    tidy: tidy,
    meterDb: meterDb,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.limit = api;
    root.LR.createLimitView = createLimitView;
  }
}(this));
