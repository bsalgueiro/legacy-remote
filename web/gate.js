/*
 * Legacy Remote: graph view for Logic's Noise Gate.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is the
 * Noise Gate, as the Compressor's view is (comp.js). It finds the settings it
 * knows by Logic's names (Threshold, Reduction, Hysteresis, Attack...) and draws
 * three things:
 *   - the transfer curve: below the threshold the level drops by Reduction, and
 *     the gate closes again only once the level falls Hysteresis under it (the
 *     shaded band between the two);
 *   - the envelope of one opening: Attack, Hold, Release;
 *   - the side chain filter: Low Cutoff to High Cutoff, when Filter On.
 * The numbers are knobs, Mode, Filter On, Characteristics and Monitor are
 * buttons (a tap presses the V-Pot, as on the tile; a drag turns it). Dragging
 * the curve sideways sets the threshold, up and down the reduction; dragging the
 * filter moves the cutoff nearest the finger.
 *
 * Mackie Control sends no gate state, only each track's meter. "≈ Open" on the
 * curve is a guess from the selected track's level, which Logic measures after
 * every plug-in and the fader.
 *
 * ES5 only. Works in the page (window.LR.createGateView) and in node (require),
 * for the tests.
 */
(function (root) {
  'use strict';

  var STEP_PX = 8;          // drag distance per knob step (as for the tiles)
  var LOCK_PX = 8;          // which way a drag on the graph goes, once it went this far
  var TICK = 60;            // ms between meter redraws
  var IN_MIN = -100;        // the curve's range, in dB (the Threshold's)
  var IN_MAX = 0;
  var F_MIN = 20;           // the filter's range, in Hz
  var F_MAX = 20000;
  var AMBER = '#f0a030';
  var FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

  // The settings the view knows, in the order their knobs come. As read from
  // Logic 11 with extenders (4 a unit, 14 characters each, no units):
  //   Mode "Gate", Threshold "-50", Reduction "-100", Hysteresis "-3.0",
  //   Attack "3", Hold "40", Release "10.0", Lookahead "0.0",
  //   Filter On "Off", Characterstcs "Bandpass", Low Cutoff "20", High Cutoff "20000",
  //   Monitor "Off".
  // The short names (one Mackie unit) were not seen: the patterns take the
  // likely ones too ("Thrs", "Hyst", "LoCut"...). sw: a choice, shown as a button.
  // min/max: the knob ring's ends (not Logic's, which were not read: a guess).
  var ROLES = [
    { id: 'thr', label: 'Threshold', re: /^thr/i, min: -100, max: 0 },
    { id: 'red', label: 'Reduction', re: /^red/i, min: -100, max: 20 },
    { id: 'hyst', label: 'Hysteresis', re: /^hys/i, min: -20, max: 0 },
    { id: 'mode', label: 'Mode', re: /^mode$/i, sw: true },
    { id: 'att', label: 'Attack', re: /^att/i, min: 0, max: 200, sqrt: true, time: true },
    { id: 'hold', label: 'Hold', re: /^hold/i, min: 0, max: 2000, sqrt: true, time: true },
    { id: 'rel', label: 'Release', re: /^rel/i, min: 2, max: 10000, log: true, time: true },
    { id: 'look', label: 'Lookahead', re: /^look/i, min: 0, max: 10, time: true },
    { id: 'filt', label: 'Filter On', short: 'Filter', re: /^(filter|filt|flt)/i, sw: true },
    { id: 'char', label: 'Characteristics', short: 'Character', re: /^char/i, sw: true },
    { id: 'lo', label: 'Low Cutoff', short: 'Low Cut', re: /^lo(w)? ?cut/i, min: F_MIN, max: F_MAX, log: true, hz: true },
    { id: 'hi', label: 'High Cutoff', short: 'High Cut', re: /^hi(gh)? ?cut/i, min: F_MIN, max: F_MAX, log: true, hz: true },
    { id: 'mon', label: 'Monitor', re: /^mon/i, sw: true }
  ];

  // Mackie meter levels (0-12) in dB, roughly as Logic sends them.
  var METER_DB = [-Infinity, -60, -50, -40, -30, -20, -14, -10, -8, -6, -4, -2, 0];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function roleOf(id) {
    for (var k = 0; k < ROLES.length; k++) {
      if (ROLES[k].id === id) {
        return ROLES[k];
      }
    }
    return null;
  }

  // Logic's Noise Gate, by the name Logic gives it: "NoiGat" in the list of
  // inserts, "Noise Gate" over its settings.
  function isNoiseGate(name) {
    return /^(noigat|noise ?gate)$/i.test(name || '');
  }

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. A threshold with a Hysteresis is the Noise Gate's.
  function looksLikeNoiseGate(items) {
    var found = match(items || []);
    return !!(found.thr && found.hyst);
  }

  // "-50", "-3.0", "10.0", "20000", "3 ms", "1.20 s", "2.5k", "-8,1 dB"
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
  // { thr: item, hyst: item, ..., others: [items the view doesn't know] }.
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

  // Logic's value with its unit, as Logic wrote the number.
  function tidy(role, text) {
    text = text || '';
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    if (!role || !m || role.sw) {
      return text;
    }
    if (role.time) {
      return m[0] + (/\ds$|\d\s+s$/i.test(text) ? ' s' : ' ms');
    }
    if (role.hz) {
      return m[0] + (/k/i.test(text) ? ' kHz' : ' Hz');
    }
    return m[0] + ' dB';
  }

  // Ducking turns the gate around: the level drops while the signal is over the threshold.
  function isDucking(mode) {
    return /^duck/i.test(mode || '');
  }

  // A switch's value that means "on": Filter On, Monitor, Mode = Ducking.
  function isOn(text) {
    return /^(on|duck)/i.test(text || '');
  }

  // The levels where the gate opens (the threshold) and closes again (Hysteresis
  // lower: Logic's is 0 or less).
  function levels(thr, hyst) {
    return { open: thr, close: thr + Math.min(0, hyst || 0) };
  }

  // Is the gate triggered (open, or ducking) after the level moves to input?
  // Over the threshold it triggers, under the closing level it lets go, in between
  // it stays as it was.
  function triggered(was, input, thr, hyst) {
    var l = levels(thr, hyst);
    if (input >= l.open) {
      return true;
    }
    return input < l.close ? false : !!was;
  }

  // The output level (dB) for an input level, triggered or not.
  function output(input, red, ducking, trig) {
    var down = ducking ? trig : !trig;
    return down ? input + red : input;
  }

  // Where the envelope's parts start and end (0-1 of the width): a little before,
  // Attack, Hold, Release, a little after. Times as sqrt, so 3 ms still shows
  // next to 2 s.
  function envelope(att, hold, rel) {
    var a = Math.sqrt(Math.max(0, att || 0)), h = Math.sqrt(Math.max(0, hold || 0));
    var r = Math.sqrt(Math.max(0, rel || 0));
    var sum = a + h + r || 1, room = 0.8, least = 0.04, k;
    var parts = [a / sum, h / sum, r / sum];
    // each at least a sliver, so it can be seen and labelled
    var extra = 0;
    for (k = 0; k < 3; k++) {
      if (parts[k] < least) {
        extra += least - parts[k];
        parts[k] = least;
      }
    }
    var over = 0;
    for (k = 0; k < 3; k++) {
      over += parts[k] > least ? parts[k] : 0;
    }
    for (k = 0; k < 3 && extra > 0 && over > 0; k++) {
      if (parts[k] > least) {
        parts[k] -= extra * parts[k] / over;
      }
    }
    var x0 = 0.1, x1 = x0 + parts[0] * room, x2 = x1 + parts[1] * room, x3 = x2 + parts[2] * room;
    return { start: x0, attack: x1, hold: x2, release: x3 };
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
  function createGateView(opts) {
    var el = opts.el, place = opts.place, setText = opts.setText;
    var rootEl = el('div', 'comp gate', opts.parent);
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
      panels: null,           // where the curve, envelope and filter are on it
      knobW: 0, knobH: 0, cols: 1, rows: 1,
      mini: false,            // knobs as label, value and bar (short screens)
      kpage: 0,               // which knobs show, when not all of them fit
      ratio: window.devicePixelRatio || 1,
      timer: null,
      meter: -1,              // the meter as last drawn
      trig: false,            // the gate's guessed state
      dirty: true,
      layoutKey: ''
    };

    // ----- values -----

    function value(id, fallback) {
      var it = view.found[id];
      var v = it ? parseValue(roleOf(id), it.value) : null;
      return v === null || isNaN(v) ? fallback : v;
    }

    function settings() {
      var f = view.found;
      return {
        thr: value('thr', -50),
        red: value('red', -100),
        hyst: value('hyst', -3),
        att: value('att', 3),
        hold: value('hold', 40),
        rel: value('rel', 10),
        lo: value('lo', F_MIN),
        hi: value('hi', F_MAX),
        ducking: !!f.mode && isDucking(f.mode.value),
        filter: !!f.filt && isOn(f.filt.value),
        band: !f.char || /^band ?pass/i.test(f.char.value) || !f.char.value,
        known: !!f.thr
      };
    }

    // ----- knobs and buttons -----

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
            if (item && !moved && (!k.role || k.role.sw)) {
              opts.press(item);    // a button: as a tap on its tile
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
        var sw = !!kn.role && kn.role.sw;
        var label = kn.role ? (kn.role.short && view.knobW < 90 ? kn.role.short : kn.role.label) : entry.item.label;
        setText(kn.label, label);
        setText(kn.value, entry.item.value ? tidy(kn.role, entry.item.value) : '–');
        var cls = 'btn comp-knob' + (sw ? ' gate-switch' + (isOn(entry.item.value) ? ' on' : '') : '') +
          (kn.root.className.indexOf(' pressed') >= 0 ? ' pressed' : '');
        if (kn.root.className !== cls) {
          kn.root.className = cls;
        }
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
      place(kn.label, 0, 3, w, labelH);
      kn.label.style.lineHeight = labelH + 'px';
      if (!kn.canvas) {
        return;
      }
      if (sw) {
        // a button: its label and value, no ring
        kn.canvas.style.display = 'none';
        kn.size = 0;
        if (view.mini) {
          place(kn.value, 0, labelH + 2, w, valueH);
        } else {
          place(kn.label, 0, h / 2 - labelH - 1, w, labelH);
          place(kn.value, 0, h / 2 + 1, w, valueH);
        }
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
      var role = kn.role, v = role && !role.sw && kn.item ? parseValue(role, kn.item.value) : null;
      if (!role || v === null || isNaN(v)) {
        return null;
      }
      if (v === Infinity || v === -Infinity) {
        return v > 0 ? 1 : 0;
      }
      v = clamp(v, role.min, role.max);
      if (role.log) {
        return Math.log(v / role.min) / Math.log(role.max / role.min);
      }
      var f = (v - role.min) / (role.max - role.min);
      return role.sqrt ? Math.sqrt(f) : f;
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

    // ----- dragging the graph -----

    function inside(p, x, y) {
      return p && x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h;
    }

    // x, y: the pointer, in the page; the canvas's own coordinates from its box.
    function local(x, y) {
      var box = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
      return box ? { x: x - box.left, y: y - box.top } : { x: -1, y: -1 };
    }

    opts.bindPointer(canvas, function () {
      var sx, sy, sent, axis, where;
      return {
        start: function (x, y) {
          sx = x;
          sy = y;
          sent = 0;
          axis = '';
          var at = local(x, y), P = view.panels, s = settings();
          where = '';
          if (P && inside(P.filt, at.x, at.y) && s.filter) {
            // the cutoff nearer the finger
            var lx = P.filt.x + fx(P.filt, s.lo), hx = P.filt.x + fx(P.filt, s.hi);
            where = Math.abs(at.x - lx) <= Math.abs(at.x - hx) ? 'lo' : 'hi';
          } else if (!P || inside(P.curve, at.x, at.y)) {
            where = 'curve';
          }
        },
        move: function (x, y) {
          var dx = x - sx, dy = y - sy;
          if (!where) {
            return;
          }
          if (!axis) {
            if (Math.abs(dx) < LOCK_PX && Math.abs(dy) < LOCK_PX) {
              return;
            }
            axis = where !== 'curve' ? where : Math.abs(dx) >= Math.abs(dy) ? 'thr' : 'red';
          }
          var item = view.found[axis];
          if (!item) {
            return;
          }
          // Right raises the threshold (or the cutoff); down lowers the level when closed.
          var steps = Math.round((axis === 'red' ? -dy : dx) / STEP_PX);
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

    // ----- drawing -----

    function xOf(p, db) {
      return (db - IN_MIN) / (IN_MAX - IN_MIN) * p.w;
    }

    function yOf(p, db) {
      return p.h - (db - IN_MIN) / (IN_MAX - IN_MIN) * p.h;
    }

    function fx(p, hz) {
      return Math.log(clamp(hz, F_MIN, F_MAX) / F_MIN) / Math.log(F_MAX / F_MIN) * p.w;
    }

    function colors() {
      var dark = document.documentElement.className === 'dark';
      return {
        back: dark ? '#101010' : '#1c1c1c',
        line: dark ? '#262626' : '#303030',
        text: '#8c8c8c'
      };
    }

    function panelStart(p, col) {
      var c = ctx;
      c.setTransform(view.ratio, 0, 0, view.ratio, view.ratio * p.x, view.ratio * p.y);
      c.fillStyle = col.back;
      c.fillRect(0, 0, p.w, p.h);
      c.lineWidth = 1;
      c.font = '10px ' + FONT;
    }

    function drawCurve(s, col) {
      var c = ctx, p = view.panels.curve, W = p.w, H = p.h, db, x, y;
      panelStart(p, col);
      // grid, every 20 dB
      c.fillStyle = col.text;
      for (db = IN_MIN + 20; db < IN_MAX; db += 20) {
        x = Math.round(xOf(p, db)) + 0.5;
        y = Math.round(yOf(p, db)) + 0.5;
        c.strokeStyle = col.line;
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x, H);
        c.moveTo(0, y);
        c.lineTo(W, y);
        c.stroke();
        // (not in the bottom right corner: "≈ Open" goes there; nor twice in the bottom left)
        if (W >= 150 || db % 40 === 0) {
          c.textAlign = 'left';
          c.textBaseline = 'bottom';
          if (x < W - 64) {
            c.fillText(String(db), x + 2, H - 2);
          }
          c.textBaseline = 'top';
          if (y < H - 24) {
            c.fillText(String(db), 3, y + 2);
          }
        }
      }
      // 1:1, faintly
      c.strokeStyle = '#4a4a4a';
      c.beginPath();
      c.moveTo(0, H);
      c.lineTo(W, 0);
      c.stroke();
      if (!s.known) {
        c.fillStyle = '#b0b0b0';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = '13px ' + FONT;
        c.fillText('Waiting for values from Logic…', W / 2, H / 2);
        return;
      }
      var l = levels(s.thr, s.hyst);
      var xo = xOf(p, clamp(l.open, IN_MIN, IN_MAX)), xc = xOf(p, clamp(l.close, IN_MIN, IN_MAX));
      // the hysteresis: between closing and opening
      c.fillStyle = 'rgba(240, 160, 48, 0.12)';
      c.fillRect(xc, 0, Math.max(1, xo - xc), H);
      x = Math.round(xo) + 0.5;
      c.strokeStyle = 'rgba(240, 160, 48, 0.45)';
      c.beginPath();
      c.moveTo(x, 0);
      c.lineTo(x, H);
      c.stroke();

      function yAt(input, trig) {
        return clamp(yOf(p, output(input, s.red, s.ducking, trig)), 1, H - 1);
      }
      // Rising: untriggered up to the threshold, then triggered.
      // Falling: triggered down to the closing level, then untriggered.
      c.lineWidth = 2;
      c.lineJoin = 'round';
      c.strokeStyle = AMBER;
      c.beginPath();
      c.moveTo(0, yAt(IN_MIN, false));
      c.lineTo(xo, yAt(l.open, false));
      c.lineTo(xo, yAt(l.open, true));
      c.lineTo(W, yAt(IN_MAX, true));
      c.stroke();
      c.strokeStyle = 'rgba(240, 160, 48, 0.55)';
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(xo, yAt(l.open, true));
      c.lineTo(xc, yAt(l.close, true));
      c.lineTo(xc, yAt(l.close, false));
      c.stroke();

      // where the track's level is now, and the state it suggests
      var input = meterDb(view.meter);
      if (input > IN_MIN) {
        c.beginPath();
        c.arc(xOf(p, input), yAt(input, view.trig), 5, 0, Math.PI * 2, false);
        c.fillStyle = '#ffffff';
        c.fill();
        var open = s.ducking ? !view.trig : view.trig;
        c.textAlign = 'right';
        c.textBaseline = 'bottom';
        c.font = '11px ' + FONT;
        c.fillStyle = open ? '#e8e8e8' : AMBER;
        c.fillText(s.ducking ? (view.trig ? '≈ Ducking' : '≈ Open') : (open ? '≈ Open' : '≈ Closed'), W - 4, H - 14);
        c.font = '10px ' + FONT;
      }
      // the threshold's value, at the top
      c.fillStyle = AMBER;
      c.textBaseline = 'top';
      var right = x > W - 60;
      c.textAlign = right ? 'right' : 'left';
      c.fillText(tidy(roleOf('thr'), view.found.thr.value), x + (right ? -4 : 4), 4);
    }

    // One opening: Attack up, Hold, Release down.
    function drawEnvelope(s, col) {
      var c = ctx, p = view.panels.env;
      if (!p) {
        return;
      }
      var W = p.w, H = p.h, e = envelope(s.att, s.hold, s.rel);
      panelStart(p, col);
      var top = 16, bottom = H - (H > 60 ? 16 : 4);
      var xs = e.start * W, xa = e.attack * W, xh = e.hold * W, xr = e.release * W, k;
      c.fillStyle = col.text;
      c.textAlign = 'left';
      c.textBaseline = 'top';
      c.fillText(W < 130 ? 'A · H · R' : 'Attack · Hold · Release', 4, 3);
      c.beginPath();
      c.moveTo(0, bottom);
      c.lineTo(xs, bottom);
      c.lineTo(xa, top);
      c.lineTo(xh, top);
      // Release: falls quickly at first, as a level does
      for (k = 1; k <= 12; k++) {
        var f = k / 12;
        c.lineTo(xh + (xr - xh) * f, top + (bottom - top) * (1 - Math.pow(1 - f, 3)));
      }
      c.lineTo(W, bottom);
      c.lineTo(W, H);
      c.lineTo(0, H);
      c.closePath();
      c.fillStyle = 'rgba(240, 160, 48, 0.12)';
      c.fill();
      c.beginPath();
      c.moveTo(0, bottom);
      c.lineTo(xs, bottom);
      c.lineTo(xa, top);
      c.lineTo(xh, top);
      for (k = 1; k <= 12; k++) {
        var g = k / 12;
        c.lineTo(xh + (xr - xh) * g, top + (bottom - top) * (1 - Math.pow(1 - g, 3)));
      }
      c.lineTo(W, bottom);
      c.strokeStyle = AMBER;
      c.lineWidth = 2;
      c.lineJoin = 'round';
      c.stroke();
      // the parts' letters under them, when there's room
      if (H > 60) {
        var marks = [['A', xs, xa], ['H', xa, xh], ['R', xh, xr]];
        c.fillStyle = col.text;
        c.textAlign = 'center';
        c.textBaseline = 'bottom';
        for (k = 0; k < marks.length; k++) {
          if (marks[k][2] - marks[k][1] >= 8) {
            c.fillText(marks[k][0], (marks[k][1] + marks[k][2]) / 2, H - 2);
          }
        }
      }
    }

    // The side chain filter: what reaches the gate's detector.
    function drawFilter(s, col) {
      var c = ctx, p = view.panels.filt;
      if (!p) {
        return;
      }
      var W = p.w, H = p.h, k, x;
      panelStart(p, col);
      var marks = [100, 1000, 10000];
      for (k = 0; k < marks.length; k++) {
        x = Math.round(fx(p, marks[k])) + 0.5;
        c.strokeStyle = col.line;
        c.beginPath();
        c.moveTo(x, 0);
        c.lineTo(x, H);
        c.stroke();
        if (H > 50) {
          c.fillStyle = col.text;
          c.textAlign = 'left';
          c.textBaseline = 'bottom';
          c.fillText(marks[k] >= 1000 ? (marks[k] / 1000) + 'k' : String(marks[k]), x + 2, H - 2);
        }
      }
      c.fillStyle = col.text;
      c.textAlign = 'left';
      c.textBaseline = 'top';
      c.fillText(W < 130 ? 'Side Chain' : 'Side Chain Filter', 4, 3);
      if (!view.found.filt && !view.found.lo) {
        return;
      }
      var xl = fx(p, Math.min(s.lo, s.hi)), xh = fx(p, Math.max(s.lo, s.hi));
      var top = 16, bottom = H - (H > 50 ? 14 : 3);
      c.fillStyle = s.filter ? 'rgba(240, 160, 48, 0.18)' : 'rgba(255, 255, 255, 0.05)';
      if (s.band) {
        c.fillRect(xl, top, Math.max(1, xh - xl), bottom - top);
      } else {
        c.fillRect(0, top, xl, bottom - top);
        c.fillRect(xh, top, W - xh, bottom - top);
      }
      c.strokeStyle = s.filter ? AMBER : '#5a5a5a';
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(Math.round(xl) + 0.5, top);
      c.lineTo(Math.round(xl) + 0.5, bottom);
      c.moveTo(Math.round(xh) - 0.5, top);
      c.lineTo(Math.round(xh) - 0.5, bottom);
      c.stroke();
      if (!s.filter) {
        c.fillStyle = '#b0b0b0';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = '11px ' + FONT;
        c.fillText('Off', W / 2, (top + bottom) / 2);
      }
    }

    function drawGraph() {
      if (!ctx || !view.w || !view.panels) {
        return;
      }
      var col = colors(), s = settings();
      ctx.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      ctx.clearRect(0, 0, view.w, view.h);
      drawCurve(s, col);
      drawEnvelope(s, col);
      drawFilter(s, col);
    }

    // The curve square-ish; the envelope and filter beside it (wide) or under it.
    function placePanels() {
      var W = view.w, H = view.h, g = 6, P = {};
      if (W >= H * 1.35) {
        var cw = Math.min(H * 1.15, Math.round(W * 0.6));
        P.curve = { x: 0, y: 0, w: cw, h: H };
        var sw = W - cw - g, eh = Math.round((H - g) / 2);
        if (sw >= 60) {
          P.env = { x: cw + g, y: 0, w: sw, h: eh };
          P.filt = { x: cw + g, y: eh + g, w: sw, h: H - eh - g };
        } else {
          P.curve.w = W;
        }
      } else {
        var bh = Math.max(40, Math.min(110, Math.round(H * 0.3)));
        if (H - bh - g < 80) {
          P.curve = { x: 0, y: 0, w: W, h: H };
        } else {
          var half = Math.round((W - g) / 2);
          P.curve = { x: 0, y: 0, w: W, h: H - bh - g };
          P.env = { x: 0, y: H - bh, w: half, h: bh };
          P.filt = { x: half + g, y: H - bh, w: W - half - g, h: bh };
        }
      }
      view.panels = P;
    }

    // ----- life cycle -----

    function tick() {
      if (!view.open) {
        return;
      }
      var m = opts.meter ? opts.meter() : -1;
      var s = settings();
      var trig = s.known && m > 0 ? triggered(view.trig, meterDb(m), s.thr, s.hyst) : false;
      if (m !== view.meter || trig !== view.trig) {
        view.meter = m;
        view.trig = trig;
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
        view.trig = false;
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
        // the graph on the left, knobs on the right
        graphH = height - 2 * p;
        graphW = Math.min(Math.round(graphH * 1.7), Math.round(width * (small ? 0.5 : 0.56)));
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
        // the graph on top, one or two rows of knobs under it
        view.mini = false;
        view.cols = clamp(Math.floor((width - 2 * p + 6) / (minW + 6)), 1, 4);
        var knobH = Math.min(110, Math.max(minH, Math.round(height * 0.21)));
        view.rows = height - 2 * knobH - 4 * p > Math.max(160, height * 0.4) ? 2 : 1;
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
      placePanels();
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
    createGateView: createGateView,
    isNoiseGate: isNoiseGate,
    looksLikeNoiseGate: looksLikeNoiseGate,
    parseValue: parseValue,
    match: match,
    tidy: tidy,
    isDucking: isDucking,
    isOn: isOn,
    levels: levels,
    triggered: triggered,
    output: output,
    envelope: envelope,
    meterDb: meterDb,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.gate = api;
    root.LR.createGateView = createGateView;
  }
}(this));
