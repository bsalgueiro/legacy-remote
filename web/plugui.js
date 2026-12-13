/*
 * Legacy Remote: controls that look like Logic's own plug-in windows (navy panels,
 * dark knobs with a mint ring, small OFF/ON buttons, sliders and meters), shared by
 * the plug-in views (gain.js, gate.js, deess.js, limit.js, comp.js).
 *
 * Every control turns a setting with V-Pot steps, as Logic's Mackie Control does:
 * the view says what to send (onTurn(steps), onTap()), and shows what Logic says
 * with set(...). Nothing here knows about a plug-in.
 *
 * ES5 only. In the page: window.LR.plugUI. In node (require): the same object, so
 * the tests can check the arithmetic.
 */
(function (root) {
  'use strict';

  var STEP_PX = 8;          // drag distance per V-Pot step (as for the tiles)
  var DOUBLE_MS = 350;      // two taps this close are a double tap
  var FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

  // Logic's plug-in colours.
  var C = {
    mint: '#9bf0c3',        // a knob's ring, a lit button's text
    value: '#eef3f8',
    label: '#a9b7c7',
    dim: '#7f8fa2',          // a knob's ends, scales
    knob: '#3b3f46',
    knobEdge: '#22252a',
    track: '#151f2b',
    meterBg: '#101822',
    meter: '#9bf0c3',
    reduction: '#f0c060'
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function now() {
    return new Date().getTime();
  }

  // Where a knob's ring is at fraction f (0-1): from bottom left round to bottom right.
  var A0 = 0.75 * Math.PI, SWEEP = 1.5 * Math.PI;
  function angle(f) {
    return A0 + clamp(f, 0, 1) * SWEEP;
  }

  // A value between lo and hi as 0-1; log: for frequencies and times.
  function fraction(v, lo, hi, log) {
    if (v === null || v === undefined || isNaN(v)) {
      return null;
    }
    if (log) {
      lo = Math.max(lo, 1e-6);
      return clamp(Math.log(Math.max(v, lo) / lo) / Math.log(hi / lo), 0, 1);
    }
    return clamp((v - lo) / (hi - lo), 0, 1);
  }

  function create(opts) {
    var el = opts.el, place = opts.place, setText = opts.setText;
    var ratio = window.devicePixelRatio || 1;

    function canvasFor(parent, cls) {
      var cv = el('canvas', cls, parent);
      return { el: cv, ctx: cv.getContext ? cv.getContext('2d') : null, w: 0, h: 0 };
    }

    function size(cv, x, y, w, h) {
      cv.w = Math.max(1, Math.round(w));
      cv.h = Math.max(1, Math.round(h));
      place(cv.el, x, y, cv.w, cv.h);
      cv.el.width = Math.round(cv.w * ratio);
      cv.el.height = Math.round(cv.h * ratio);
    }

    function begin(cv) {
      var c = cv.ctx;
      if (!c) {
        return null;
      }
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, cv.w, cv.h);
      return c;
    }

    // A drag turns (up or right turns it up); a tap or a double tap, if wanted.
    function dragger(target, o, pressedEl) {
      var lastTap = 0;
      opts.bindPointer(target, function () {
        var sx, sy, sent, moved;
        return {
          start: function (x, y) {
            sx = x;
            sy = y;
            sent = 0;
            moved = false;
            pressedEl.className += ' pressed';
          },
          move: function (x, y) {
            var dist = o.vertical === false ? x - sx : o.horizontal === false ? sy - y : (x - sx) + (sy - y);
            if (Math.abs(dist) > 6) {
              moved = true;
            }
            var steps = Math.round(dist / STEP_PX);
            if (steps !== sent && o.onTurn) {
              if (opts.dragging) {
                opts.dragging(true);
              }
              o.onTurn(steps - sent);
              sent = steps;
            }
          },
          end: function () {
            pressedEl.className = pressedEl.className.replace(/ pressed/g, '');
            if (opts.dragging) {
              opts.dragging(false);
            }
            if (moved) {
              return;
            }
            var t = now();
            if (o.onDoubleTap && t - lastTap < DOUBLE_MS) {
              lastTap = 0;
              o.onDoubleTap();
            } else {
              lastTap = t;
              if (o.onTap) {
                o.onTap();
              }
            }
          }
        };
      });
    }

    // ----- a knob: its name, its value, the knob and its two ends -----
    // o: { label, onTurn(steps), onTap(), onDoubleTap() }
    function knob(parent, o) {
      var k = { o: o, text: '', f: null, from: 0, lo: '', hi: '', x: 0, y: 0, w: 0, h: 0 };
      k.root = el('div', 'pu-knob', parent);
      k.label = el('div', 'pu-label', k.root);
      k.value = el('div', 'pu-value', k.root);
      k.cv = canvasFor(k.root, 'pu-canvas');
      setText(k.label, o.label || '');
      dragger(k.root, o, k.root);
      // s: { text, f (0-1 or null), from (where the ring starts: 0, or 0.5 for both ways),
      //      lo, hi (the ends' labels) }
      k.set = function (s) {
        k.text = s.text || '';
        k.f = s.f === undefined ? null : s.f;
        k.from = s.from || 0;
        k.lo = s.lo === undefined ? '' : String(s.lo);
        k.hi = s.hi === undefined ? '' : String(s.hi);
        if (s.label !== undefined) {
          setText(k.label, s.label);
        }
        setText(k.value, k.text);
        k.draw();
      };
      k.show = function (on) {
        k.root.style.display = on ? 'block' : 'none';
      };
      k.layout = function (x, y, w, h) {
        k.x = x;
        k.y = y;
        k.w = w;
        k.h = h;
        place(k.root, x, y, w, h);
        var small = h < 90;                 // the name and value in one line
        var top = small ? 16 : 34;
        if (small) {
          place(k.label, 4, 0, Math.round(w * 0.5) - 4, 16);
          place(k.value, Math.round(w * 0.5), 0, w - Math.round(w * 0.5) - 4, 16);
          k.label.style.lineHeight = k.value.style.lineHeight = '16px';
          k.label.style.textAlign = 'left';
          k.value.style.textAlign = 'right';
        } else {
          // the name and value just over the knob, the three together in the middle
          var r = Math.max(6, Math.min(w / 2 - 4, (h - top - 14) / 2, 42));
          top += Math.max(0, Math.floor((h - (top + 2 * r + 18)) / 2));
          place(k.label, 0, top - 34, w, 15);
          place(k.value, 0, top - 19, w, 19);
          k.label.style.lineHeight = '15px';
          k.value.style.lineHeight = '19px';
          k.label.style.textAlign = k.value.style.textAlign = 'center';
        }
        size(k.cv, 0, top, w, Math.max(10, h - top));
        k.draw();
      };
      k.draw = function () {
        var c = begin(k.cv);
        if (!c) {
          return;
        }
        var W = k.cv.w, H = k.cv.h;
        if (H < 30) {
          // no room for a knob: a bar
          c.fillStyle = C.track;
          c.fillRect(2, 2, W - 4, H - 4);
          if (k.f !== null) {
            var a0 = 2 + (W - 4) * Math.min(k.f, k.from), a1 = 2 + (W - 4) * Math.max(k.f, k.from);
            c.fillStyle = C.mint;
            c.fillRect(a0, 2, Math.max(2, a1 - a0), H - 4);
          }
          return;
        }
        var ends = H >= 50 && (k.lo || k.hi);
        var endsH = ends ? 14 : 4;
        var r = Math.max(6, Math.min(W / 2 - 4, (H - endsH) / 2, 42));   // as big as Logic's, at most
        var cx = W / 2, cy = Math.round(r + 3);
        var ring = Math.max(2, Math.round(r / 9));
        // the knob
        c.fillStyle = C.knobEdge;
        c.beginPath();
        c.arc(cx, cy, r, 0, Math.PI * 2, false);
        c.fill();
        c.fillStyle = C.knob;
        c.beginPath();
        c.arc(cx, cy, r - ring - 1, 0, Math.PI * 2, false);
        c.fill();
        if (k.f !== null) {
          // the ring, from where it starts to the value
          c.strokeStyle = C.mint;
          c.lineWidth = ring;
          c.beginPath();
          var a = angle(k.f), b = angle(k.from);
          c.arc(cx, cy, r - ring / 2, Math.min(a, b), Math.max(a, b) + 0.001, false);
          c.stroke();
          // the pointer
          c.lineWidth = Math.max(1.5, ring * 0.7);
          c.beginPath();
          c.moveTo(cx + Math.cos(a) * r * 0.2, cy + Math.sin(a) * r * 0.2);
          c.lineTo(cx + Math.cos(a) * (r - ring - 2), cy + Math.sin(a) * (r - ring - 2));
          c.stroke();
        }
        if (ends) {
          c.font = '9px ' + FONT;
          c.fillStyle = C.dim;
          c.textBaseline = 'top';
          c.textAlign = 'center';
          c.fillText(k.lo, cx + Math.cos(A0) * r * 0.75, cy + r + 2);
          c.fillText(k.hi, cx - Math.cos(A0) * r * 0.75, cy + r + 2);
        }
      };
      return k;
    }

    // ----- a small OFF/ON button under its name; a tap presses it -----
    // o: { label, onTap() }
    function toggle(parent, o) {
      var t = { o: o, on: false };
      t.root = el('div', 'pu-toggle', parent);
      t.label = el('div', 'pu-label', t.root);
      t.button = el('div', 'pu-button', t.root);
      setText(t.label, o.label || '');
      dragger(t.root, { onTap: o.onTap, onTurn: o.onTurn }, t.button);
      // text: what Logic shows ("Off", "Norm", "Bandpass"); on: lit
      t.set = function (text, on) {
        t.on = !!on;
        setText(t.button, text);
        t.button.className = 'pu-button' + (on ? ' on' : '');
      };
      t.show = function (on) {
        t.root.style.display = on ? 'block' : 'none';
      };
      t.layout = function (x, y, w, h) {
        place(t.root, x, y, w, h);
        var lh = o.label ? 15 : 0, bh = Math.min(26, Math.max(18, h - lh - 4));
        var bw = Math.min(w, Math.max(48, o.wide ? w : 64));
        if (lh && h < 40) {
          // short: the name, and the button beside it
          var half = Math.floor(w * 0.5);
          place(t.label, 4, 0, half - 4, h);
          t.label.style.lineHeight = h + 'px';
          t.label.style.textAlign = 'left';
          t.label.style.display = 'block';
          place(t.button, half, 3, w - half - 3, h - 6);
          t.button.style.lineHeight = (h - 8) + 'px';
          return;
        }
        t.label.style.textAlign = 'center';
        var y0 = Math.max(0, Math.floor((h - lh - 3 - bh) / 2));   // the name over the button, in the middle
        place(t.label, 0, y0, w, lh);
        t.label.style.lineHeight = lh + 'px';
        t.label.style.display = lh ? 'block' : 'none';
        place(t.button, Math.round((w - bw) / 2), y0 + lh + 3, bw, bh);
        t.button.style.lineHeight = (bh - 2) + 'px';
      };
      return t;
    }

    // ----- two or more choices side by side (Gate | Ducker, Split | Wide) -----
    // o: { label, choices: [...], onPick(index) }
    function choice(parent, o) {
      var s = { o: o, at: -1, parts: [] };
      s.root = el('div', 'pu-choice', parent);
      s.label = el('div', 'pu-label', s.root);
      setText(s.label, o.label || '');
      for (var i = 0; i < o.choices.length; i++) {
        (function (i) {
          var part = el('div', 'pu-button', s.root);
          setText(part, o.choices[i]);
          opts.bindPointer(part, function () {
            return {
              start: function () {
                part.className += ' pressed';
              },
              move: function () {},
              end: function () {
                part.className = part.className.replace(/ pressed/g, '');
                if (o.onPick && i !== s.at) {
                  o.onPick(i);
                }
              }
            };
          });
          s.parts.push(part);
        }(i));
      }
      s.set = function (index) {
        s.at = index;
        for (var i = 0; i < s.parts.length; i++) {
          s.parts[i].className = 'pu-button' + (i === index ? ' on' : '');
        }
      };
      s.show = function (on) {
        s.root.style.display = on ? 'block' : 'none';
      };
      s.layout = function (x, y, w, h) {
        place(s.root, x, y, w, h);
        var lh = o.label ? 15 : 0, bh = Math.min(26, Math.max(18, h - lh - 4));
        var n = s.parts.length, pw = Math.floor(Math.min(w, n * 72) / n);
        var x0 = Math.round((w - pw * n) / 2);
        var y0 = Math.max(0, Math.floor((h - lh - 3 - bh) / 2));
        place(s.label, 0, y0, w, lh);
        s.label.style.lineHeight = lh + 'px';
        s.label.style.display = lh ? 'block' : 'none';
        for (var i = 0; i < n; i++) {
          place(s.parts[i], x0 + i * pw, y0 + lh + 3, pw - 2, bh);
          s.parts[i].style.lineHeight = (bh - 2) + 'px';
        }
      };
      return s;
    }

    // ----- a slider along: its name and value above, the track under them -----
    // o: { label, onTurn(steps), onDoubleTap() }
    function slider(parent, o) {
      var s = { o: o, f: null, from: 0 };
      s.root = el('div', 'pu-slider', parent);
      s.label = el('div', 'pu-label', s.root);
      s.value = el('div', 'pu-value', s.root);
      s.cv = canvasFor(s.root, 'pu-canvas');
      setText(s.label, o.label || '');
      dragger(s.root, { onTurn: o.onTurn, onDoubleTap: o.onDoubleTap, vertical: false }, s.root);
      s.set = function (text, f, from) {
        s.f = f === undefined ? null : f;
        s.from = from || 0;
        setText(s.value, text);
        s.draw();
      };
      s.show = function (on) {
        s.root.style.display = on ? 'block' : 'none';
      };
      s.layout = function (x, y, w, h) {
        place(s.root, x, y, w, h);
        // the name, value and track together, in the middle of the place
        var th = Math.max(8, Math.min(24, h - 20)), y0 = Math.max(0, Math.floor((h - 20 - th) / 2));
        place(s.label, 4, y0, Math.round(w * 0.55) - 4, 18);
        place(s.value, Math.round(w * 0.55), y0, w - Math.round(w * 0.55) - 4, 18);
        s.label.style.lineHeight = s.value.style.lineHeight = '18px';
        s.label.style.textAlign = 'left';
        s.value.style.textAlign = 'right';
        size(s.cv, 0, y0 + 20, w, th);
        s.draw();
      };
      s.draw = function () {
        var c = begin(s.cv);
        if (!c) {
          return;
        }
        var W = s.cv.w, H = s.cv.h, y = Math.round(H / 2) + 0.5;
        c.strokeStyle = C.dim;
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(4, y);
        c.lineTo(W - 4, y);
        c.stroke();
        if (s.f === null) {
          return;
        }
        var at = 4 + (W - 8) * s.f, from = 4 + (W - 8) * s.from;
        c.strokeStyle = C.mint;
        c.beginPath();
        c.moveTo(Math.min(at, from), y);
        c.lineTo(Math.max(at, from), y);
        c.stroke();
        c.fillStyle = C.value;
        c.fillRect(Math.round(at) - 1.5, y - Math.min(9, H / 2 - 1), 3, Math.min(18, H - 2));
      };
      return s;
    }

    // ----- a level meter, upright, with its scale -----
    // o: { title, marks: [{ f, text }] (0 is the bottom), color }
    function meter(parent, o) {
      var m = { o: o, f: null, marker: null };
      m.root = el('div', 'pu-meter', parent);
      m.title = el('div', 'pu-meter-title', m.root);
      m.cv = canvasFor(m.root, 'pu-canvas');
      setText(m.title, o.title || '');
      // f: the level, 0-1 from the bottom (or from the top, for a reduction);
      // marker: a line across (a threshold), 0-1, or null
      m.set = function (f, marker) {
        m.f = f;
        m.marker = marker === undefined ? null : marker;
        m.draw();
      };
      m.show = function (on) {
        m.root.style.display = on ? 'block' : 'none';
      };
      m.layout = function (x, y, w, h) {
        place(m.root, x, y, w, h);
        place(m.title, 0, 0, w, 16);
        m.title.style.lineHeight = '16px';
        size(m.cv, 0, 18, w, Math.max(10, h - 18));
        m.draw();
      };
      m.draw = function () {
        var c = begin(m.cv);
        if (!c) {
          return;
        }
        var W = m.cv.w, H = m.cv.h, top = 6, bottom = H - 6, len = bottom - top;
        var barW = Math.max(8, Math.min(22, W / 4)), bx = Math.round(W / 2 - barW / 4);
        c.font = '9px ' + FONT;
        c.textBaseline = 'middle';
        c.textAlign = 'right';
        c.fillStyle = C.dim;
        var marks = o.marks || [];
        for (var i = 0; i < marks.length; i++) {
          var y = Math.round(bottom - marks[i].f * len) + 0.5;
          c.fillText(marks[i].text, bx - 4, y);
          c.strokeStyle = 'rgba(127, 143, 162, 0.25)';
          c.lineWidth = 1;
          c.beginPath();
          c.moveTo(bx, y);
          c.lineTo(Math.min(W - 2, bx + barW + 18), y);
          c.stroke();
        }
        c.fillStyle = C.meterBg;
        c.fillRect(bx, top, barW, len);
        if (m.f !== null && m.f > 0) {
          c.fillStyle = o.color || C.meter;
          var hgt = clamp(m.f, 0, 1) * len;
          if (o.fromTop) {
            c.fillRect(bx, top, barW, hgt);
          } else {
            c.fillRect(bx, bottom - hgt, barW, hgt);
          }
        }
        if (m.marker !== null) {
          var my = Math.round(bottom - m.marker * len) + 0.5;
          c.strokeStyle = '#6cb8ff';
          c.lineWidth = 1.5;
          c.beginPath();
          c.moveTo(bx - 3, my);
          c.lineTo(bx + barW + 12, my);
          c.stroke();
        }
      };
      return m;
    }

    return { knob: knob, toggle: toggle, choice: choice, slider: slider, meter: meter };
  }

  // ---------- a whole plug-in, laid out like Logic's window ----------

  var SEEK_GAP = 120;       // ms between steps on the way back to a value
  var SEEK_WAIT = 450;      // ...or longer, when Logic hasn't shown the last one yet
  var SEEK_TIME = 4000;     // give up after this long
  var METER_DB = [-Infinity, -60, -50, -40, -30, -20, -14, -10, -8, -6, -4, -2, 0];

  // The track's meter (0-12, as Mackie Control sends it) in dB.
  function meterDb(level) {
    return level < 0 ? -Infinity : METER_DB[clamp(Math.round(level), 0, METER_DB.length - 1)];
  }

  // A scale's marks: from lo to hi (dB) every 'every', as { f, text } from the bottom
  // (from the top, for a reduction meter, which counts down from 0).
  function marks(lo, hi, every, fromTop) {
    var list = [], v;
    for (v = Math.ceil(lo / every) * every; v <= hi; v += every) {
      var f = (v - lo) / (hi - lo);
      list.push({ f: fromTop ? 1 - f : f, text: v > 0 && !fromTop ? '+' + v : String(v) });
    }
    return list;
  }

  /*
   * opts: as for the views (plugins.js graphOpts).
   * spec: {
   *   cls: the root's class,
   *   match(items) -> { id: item, ..., others: [] },
   *   number(id, text) -> a number or null; text(id, text) -> the value as shown;
   *   on(id, text) -> true, false or null (for buttons and choices),
   *   sections: [{ w: share of the width, meters: true (darker, on the left),
   *                rows: [[control, ...], ...] }],
   * }
   * A control: { type: 'knob' | 'slider', id, label, min, max, log, from (where the
   *              ring starts), home (a double tap goes back there), lo, hi (the ends) }
   *          | { type: 'toggle', id, label, show(text, on) -> the button's text }
   *          | { type: 'choice', id, label, choices: [...], index(text) -> which }
   *          | { type: 'meter', title, lo, hi, every, level(get) -> dB or null,
   *              marker(get) -> dB or null, fromTop, color }
   *          | { type: 'gap' }
   * get(id) is the setting's number, as for the knobs; level(get, inDb) gets the track's
   * level in dB too.
   * Returns { root, show(items), layout(width, height, top), isOpen(), redraw() }.
   */
  function panel(opts, spec) {
    var ui = create(opts);
    var rootEl = opts.el('div', 'pu ' + (spec.cls || ''), opts.parent);
    rootEl.style.display = 'none';
    var view = { open: false, sig: '', found: { others: [] }, seek: null, seekTimer: null,
                 meterTimer: null, level: null, wide: true };
    var secs = [], all = [], s, r, k;

    function item(id) {
      return view.found[id] || null;
    }

    function num(id) {
      var it = item(id);
      var v = it ? spec.number(id, it.value) : null;
      return v === null || v === undefined || isNaN(v) ? null : v;
    }

    function turn(id, steps) {
      var it = item(id);
      stopSeek();
      if (it) {
        opts.turn(it, steps);
      }
    }

    function press(id) {
      var it = item(id);
      if (it) {
        opts.press(it);
      }
    }

    // ----- back to a value (a double tap), a step at a time -----

    function stopSeek() {
      view.seek = null;
      clearTimeout(view.seekTimer);
      view.seekTimer = null;
    }

    function seek(c) {
      var v = num(c.id);
      stopSeek();
      if (v === null || !isFinite(v) || !item(c.id) || c.home === undefined) {
        return;
      }
      view.seek = { id: c.id, target: c.home, step: c.step || (c.max - c.min) / 100, lastV: v,
                    sent: 0, sentAt: 0, until: now() + SEEK_TIME };
      seekStep();
    }

    function seekStep() {
      var q = view.seek, t = now();
      clearTimeout(view.seekTimer);
      view.seekTimer = null;
      if (!q || !view.open) {
        return;
      }
      var it = item(q.id), v = num(q.id);
      if (!it || v === null || !isFinite(v) || t > q.until) {
        stopSeek();
        return;
      }
      var moved = v !== q.lastV;
      if (q.sent && !moved && t - q.sentAt < SEEK_WAIT) {
        view.seekTimer = setTimeout(seekStep, SEEK_GAP);   // Logic hasn't shown it yet
        return;
      }
      if (q.sent && moved) {
        q.step = Math.max(0.01, Math.abs(v - q.lastV) / Math.abs(q.sent));   // learnt
      }
      var rest = q.target - v;
      if (Math.abs(rest) < Math.max(0.05, q.step / 2) || (q.sent && !moved)) {
        stopSeek();                     // there, or as near as the steps go, or stuck
        return;
      }
      var n = clamp(Math.round(rest / q.step), -15, 15) || (rest > 0 ? 1 : -1);
      q.lastV = v;
      q.sent = n;
      q.sentAt = t;
      opts.turn(it, n);
      view.seekTimer = setTimeout(seekStep, SEEK_GAP);
    }

    // ----- the controls -----

    function build(c, parent) {
      var w;
      if (c.type === 'knob' || c.type === 'slider') {
        var o = {
          label: c.label,
          onTurn: function (n) {
            turn(c.id, n);
          },
          onDoubleTap: c.home === undefined ? null : function () {
            seek(c);
          }
        };
        w = c.type === 'knob' ? ui.knob(parent, o) : ui.slider(parent, o);
      } else if (c.type === 'toggle') {
        w = ui.toggle(parent, { label: c.label, onTap: function () {
          press(c.id);
        } });
      } else if (c.type === 'choice') {
        w = ui.choice(parent, { label: c.label, choices: c.choices, onPick: function () {
          press(c.id);                  // a press moves a switch on to its next choice
        } });
      } else if (c.type === 'meter') {
        w = ui.meter(parent, { title: c.title, marks: marks(c.lo, c.hi, c.every, c.fromTop), fromTop: c.fromTop,
                               color: c.color });
      } else {
        w = { show: function () {}, layout: function () {}, root: null };
      }
      return w;
    }

    for (s = 0; s < spec.sections.length; s++) {
      var sec = { spec: spec.sections[s], rows: [] };
      sec.root = opts.el('div', 'pu-section' + (sec.spec.meters ? ' meters' : ''), rootEl);
      for (r = 0; r < sec.spec.rows.length; r++) {
        var row = [];
        for (k = 0; k < sec.spec.rows[r].length; k++) {
          var c = sec.spec.rows[r][k];
          var entry = { c: c, w: build(c, rootEl) };
          row.push(entry);
          all.push(entry);
        }
        sec.rows.push(row);
      }
      secs.push(sec);
    }

    function fraction(c, v) {
      if (v === null) {
        return null;
      }
      var lo = Math.min(c.min, v), hi = Math.max(c.max, v);
      return fractionOf(v, lo, hi, c.log);
    }

    function inDb() {
      return view.level;
    }

    function drawMeters() {
      for (var i = 0; i < all.length; i++) {
        var e = all[i], c = e.c;
        if (c.type !== 'meter') {
          continue;
        }
        var lv = c.level ? c.level(num, inDb()) : null;
        var mk = c.marker ? c.marker(num) : null;
        e.w.set(lv === null || lv === undefined ? null : clamp((lv - c.lo) / (c.hi - c.lo), 0, 1),
                mk === null || mk === undefined ? null : clamp((mk - c.lo) / (c.hi - c.lo), 0, 1));
      }
    }

    function draw() {
      for (var i = 0; i < all.length; i++) {
        var e = all[i], c = e.c, it = c.id ? item(c.id) : null, text = it ? it.value : '';
        if (c.type === 'knob') {
          var v = num(c.id);
          e.w.set({ text: it ? spec.text(c.id, text) : '–', f: fraction(c, v),
                    from: c.from === undefined ? 0 : fraction(c, c.from), lo: c.lo, hi: c.hi });
        } else if (c.type === 'slider') {
          var sv = num(c.id);
          e.w.set(it ? spec.text(c.id, text) : '–', fraction(c, sv),
                  c.from === undefined ? 0 : fraction(c, c.from));
        } else if (c.type === 'toggle') {
          var on = it ? spec.on(c.id, text) : null;
          e.w.set(!it ? '–' : c.show ? c.show(text, on) : (on ? 'ON' : 'OFF'), !!on);
        } else if (c.type === 'choice') {
          e.w.set(it ? c.index(text) : -1);
        }
      }
      drawMeters();
    }

    // The track's meter, while there are meters to show.
    function tick() {
      var lv = opts.meter ? opts.meter() : -1;
      var db = meterDb(lv);
      if (db !== view.level) {
        view.level = db;
        drawMeters();
      }
    }

    var hasMeters = false;
    for (k = 0; k < all.length; k++) {
      hasMeters = hasMeters || all[k].c.type === 'meter';
    }

    // ----- life cycle -----

    function show(items) {
      if (!items) {
        if (view.open) {
          view.open = false;
          rootEl.style.display = 'none';
          stopSeek();
          clearInterval(view.meterTimer);
          view.meterTimer = null;
        }
        return;
      }
      if (!view.open) {
        view.open = true;
        rootEl.style.display = 'block';
        view.sig = '';
        if (hasMeters && opts.meter) {
          view.meterTimer = setInterval(tick, 100);
        }
      }
      var sig = '';
      for (var i = 0; i < items.length; i++) {
        sig += items[i].u + '.' + items[i].ch + '=' + items[i].label + ':' + items[i].value + '|';
      }
      if (sig !== view.sig) {
        view.sig = sig;
        view.found = spec.match(items);
        draw();
        if (view.seek) {
          seekStep();         // the value moved: the next step at once
        }
      }
    }

    // On a small screen, the next page of controls.
    var more = opts.el('div', 'pu-button pu-more', rootEl);
    more.style.display = 'none';
    opts.bindPointer(more, function () {
      return {
        start: function () {
          more.className += ' pressed';
        },
        move: function () {},
        end: function () {
          more.className = more.className.replace(/ pressed/g, '');
          view.page = (view.page || 0) + 1;
          layout(view.size[0], view.size[1], view.size[2]);
        }
      };
    });

    // Wide: the sections side by side, as in Logic. Narrow or short: every control
    // in a grid, without the meters.
    function layout(width, height, top) {
      var p = 6, g = 4, i, j, x;
      opts.place(rootEl, 0, top || 0, width, height);
      var rowsMax = 0;
      for (i = 0; i < secs.length; i++) {
        rowsMax = Math.max(rowsMax, secs[i].rows.length);
      }
      view.wide = width >= 520 && height >= (spec.minH || rowsMax * 92 + 2 * p);
      if (view.wide) {
        var total = 0;
        for (i = 0; i < secs.length; i++) {
          total += secs[i].spec.w || 1;
        }
        x = 0;
        for (i = 0; i < secs.length; i++) {
          var sw = i === secs.length - 1 ? width - x : Math.round(width * (secs[i].spec.w || 1) / total);
          opts.place(secs[i].root, x, 0, sw, height);
          secs[i].root.style.display = 'block';
          // the rows: their share of the height (h), or the same each
          var rows = secs[i].rows, hs = secs[i].spec.h || [], sum = 0, y = p;
          for (j = 0; j < rows.length; j++) {
            sum += hs[j] || 1;
          }
          for (j = 0; j < rows.length; j++) {
            var rh = Math.floor((height - 2 * p) * (hs[j] || 1) / sum);
            var cw = Math.floor((sw - 2 * p) / rows[j].length);
            for (var n = 0; n < rows[j].length; n++) {
              var e = rows[j][n], ch = rh - g;
              var cx = x + p + n * cw, cy = y;
              if (e.c.type === 'meter') {
                ch = height - 2 * p;
              }
              e.w.show(true);
              e.w.layout(cx + 2, cy + 2, cw - g, ch);
            }
            y += rh;
          }
          x += sw;
        }
        more.style.display = 'none';
      } else {
        // a grid: the controls in turn, as many columns as fit
        var list = [];
        for (i = 0; i < secs.length; i++) {
          secs[i].root.style.display = 'none';
        }
        for (i = 0; i < all.length; i++) {
          var t = all[i].c.type;
          if (t === 'meter' || t === 'gap') {
            all[i].w.show(false);
          } else {
            list.push(all[i]);
          }
        }
        // each at least 104 by 30; more than fit: pages, the last place turns them
        var cols = clamp(Math.floor((width - 2 * p) / 104), 1, 6);
        var nrows = Math.max(1, Math.min(Math.ceil(list.length / cols), Math.floor((height - 2 * p) / 30)));
        var per = cols * nrows, paged = list.length > per;
        if (paged) {
          per -= 1;
        }
        var pages = Math.ceil(list.length / per);
        view.page = (view.page || 0) % pages;
        var gw = Math.floor((width - 2 * p) / cols), gh = Math.min(150, Math.floor((height - 2 * p) / nrows));
        for (i = 0; i < list.length; i++) {
          var at = i - view.page * per;
          if (at < 0 || at >= per) {
            list[i].w.show(false);
            continue;
          }
          list[i].w.show(true);
          list[i].w.layout(p + (at % cols) * gw, p + Math.floor(at / cols) * gh, gw - g, gh - g);
        }
        more.style.display = paged ? 'block' : 'none';
        if (paged) {
          opts.setText(more, 'More ' + (view.page + 1) + '/' + pages);
          opts.place(more, p + (per % cols) * gw, p + Math.floor(per / cols) * gh, gw - g, gh - g);
          more.style.lineHeight = (gh - g - 2) + 'px';
        }
        view.size = [width, height, top];
      }
      rootEl.className = 'pu ' + (spec.cls || '') + (view.wide ? '' : ' grid');
      draw();
    }

    return {
      root: rootEl,
      show: show,
      layout: layout,
      isOpen: function () {
        return view.open;
      },
      redraw: draw
    };
  }

  var fractionOf = fraction;

  var api = { create: create, panel: panel, fraction: fraction, angle: angle, meterDb: meterDb,
              marks: marks, COLORS: C };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.plugUI = api;
  }
}(this));
