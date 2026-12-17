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
  var GAP = 8;              // px over a knob's name and under its numbers, clear of what's around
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

  // The Compressor's meter: gain reduction (dB) to where the needle sits, 1 at 0 dB
  // (the right) down to 0 at 50 dB, spread as on Logic's face.
  var VU_MARKS = [50, 30, 20, 10, 5, 0];
  var VU_AT = [[0, 1], [5, 0.74], [10, 0.5], [20, 0.3], [30, 0.16], [50, 0]];
  function vuFraction(gr) {
    gr = clamp(gr || 0, 0, 50);
    for (var i = 1; i < VU_AT.length; i++) {
      if (gr <= VU_AT[i][0]) {
        var a = VU_AT[i - 1], b = VU_AT[i];
        return a[1] + (b[1] - a[1]) * (gr - a[0]) / (b[0] - a[0]);
      }
    }
    return 0;
  }

  function create(opts) {
    var el = opts.el, place = opts.place, setText = opts.setText;
    var ratio = window.devicePixelRatio || 1;

    // a panel's look (panel spec.look): the knobs' ring, the display's face and ink
    var look = { ring: null, face: null, ink: null };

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
      var k = { o: o, text: '', f: null, from: 0, lo: '', hi: '', mark: null, x: 0, y: 0, w: 0, h: 0 };
      k.root = el('div', 'pu-knob', parent);
      k.label = el('div', 'pu-label', k.root);
      k.value = el('div', 'pu-value', k.root);
      k.cv = canvasFor(k.root, 'pu-canvas');
      setText(k.label, o.label || '');
      dragger(k.root, o, k.root);
      // s: { text, f (0-1 or null), from (where the ring starts: 0, or 0.5 for both ways),
      //      lo, hi (the ends' labels), mark: { f, text } (a value marked beside the knob) }
      k.set = function (s) {
        k.text = s.text || '';
        k.f = s.f === undefined ? null : s.f;
        k.from = s.from || 0;
        k.lo = s.lo === undefined ? '' : String(s.lo);
        k.hi = s.hi === undefined ? '' : String(s.hi);
        k.mark = s.mark || null;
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
        var top = small ? 16 : 40;
        if (small) {
          place(k.label, 4, 0, Math.round(w * 0.5) - 4, 16);
          place(k.value, Math.round(w * 0.5), 0, w - Math.round(w * 0.5) - 4, 16);
          k.label.style.lineHeight = k.value.style.lineHeight = '16px';
          k.label.style.textAlign = 'left';
          k.value.style.textAlign = 'right';
        } else {
          // the name and value just over the knob, the three together in the middle
          var r = Math.max(6, Math.min(w / 2 - 4, (h - top - 14 - 2 * GAP) / 2, 42));
          top += GAP + Math.max(0, Math.floor((h - 2 * GAP - (top + 2 * r + 18)) / 2));
          // name, value, then a little room before the knob
          place(k.label, 0, top - 40, w, 15);
          place(k.value, 0, top - 24, w, 18);
          k.label.style.lineHeight = '15px';
          k.value.style.lineHeight = '18px';
          k.label.style.textAlign = k.value.style.textAlign = 'center';
        }
        // a gap under the knob's numbers, before what's below
        size(k.cv, 0, top, w, Math.max(10, h - top - (small ? 0 : GAP)));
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
            c.fillStyle = look.ring || C.mint;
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
        var face = c.createLinearGradient(0, cy - r, 0, cy + r);   // lit from above
        face.addColorStop(0, '#4a4f57');
        face.addColorStop(1, C.knob);
        c.fillStyle = face;
        c.beginPath();
        c.arc(cx, cy, r - ring - 1, 0, Math.PI * 2, false);
        c.fill();
        if (k.f !== null) {
          // the ring, from where it starts to the value
          c.strokeStyle = look.ring || C.mint;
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
          var lx = cx + Math.cos(A0) * r * 0.75, hx = cx - Math.cos(A0) * r * 0.75;
          var lw = c.measureText(k.lo).width, hw = c.measureText(k.hi).width;
          if (lx + lw / 2 + 4 > hx - hw / 2) {
            // long names (the Compressor's Mix: Input, Output) would run into each other:
            // each from the middle outwards, under its own side
            c.textAlign = 'right';
            c.fillText(k.lo, cx - 3, cy + r + 2);
            c.textAlign = 'left';
            c.fillText(k.hi, cx + 3, cy + r + 2);
          } else {
            c.fillText(k.lo, lx, cy + r + 2);
            c.fillText(k.hi, hx, cy + r + 2);
          }
        }
        if (k.mark && H >= 50 && W >= 2 * r + 24) {
          // a value marked just outside the knob (Gain's 0)
          var ma = angle(k.mark.f);
          c.font = '9px ' + FONT;
          c.fillStyle = C.dim;
          c.textBaseline = 'middle';
          c.textAlign = 'center';
          c.fillText(k.mark.text, cx + Math.cos(ma) * (r + 7), cy + Math.sin(ma) * (r + 7));
        }
      };
      return k;
    }

    // ----- the Compressor's display, as in Logic: a tap switches Meter and Graph -----
    // Meter: a needle over a light face. Graph: the curve (output for input, -40 to
    // 0 dB) and the gain reduction over the last seconds.
    // set(gr, curve): the gain reduction in dB (0 or more) or null; curve(input dB) ->
    // output dB, or null.
    var HISTORY = 60;               // gain reductions kept for the graph (one a tick)
    function vu(parent, o) {
      var m = { gr: null, curve: null, graph: false, history: [] };
      m.root = el('div', 'pu-vu', parent);
      m.cv = canvasFor(m.root, 'pu-canvas');
      opts.bindPointer(m.root, function () {
        return {
          start: function () {},
          move: function () {},
          end: function () {
            m.graph = !m.graph;
            m.draw();
          }
        };
      });
      m.set = function (gr, curve) {
        m.gr = gr;
        m.curve = curve || null;
        m.history.push(gr === null ? 0 : gr);
        if (m.history.length > HISTORY) {
          m.history.shift();
        }
        m.draw();
      };
      m.show = function (on) {
        m.root.style.display = on ? 'block' : 'none';
      };
      m.layout = function (x, y, w, h) {
        // clear of the circuit buttons above and the knobs' names below
        y += GAP;
        h = Math.max(40, h - 2 * GAP);
        var fw = Math.min(w, Math.round(h * 3.2));
        place(m.root, x + Math.round((w - fw) / 2), y, fw, h);
        size(m.cv, 0, 0, fw, h);
        m.draw();
      };
      // A rounded rectangle's path (arcTo: old browsers have it, not roundRect)
      function rounded(c, x, y, w, h, r) {
        c.beginPath();
        c.moveTo(x + r, y);
        c.arcTo(x + w, y, x + w, y + h, r);
        c.arcTo(x + w, y + h, x, y + h, r);
        c.arcTo(x, y + h, x, y, r);
        c.arcTo(x, y, x + w, y, r);
        c.closePath();
      }
      // Meter | Graph, a pill at the top of the face
      function tabs(c, W, top) {
        var tw = Math.min(112, W - 40), tx = Math.round((W - tw) / 2), th = 18;
        c.fillStyle = 'rgba(0, 0, 0, 0.18)';
        rounded(c, tx, top, tw, th, th / 2);
        c.fill();
        c.fillStyle = '#34383d';
        rounded(c, (m.graph ? tx + tw / 2 : tx) + 2, top + 2, tw / 2 - 4, th - 4, (th - 4) / 2);
        c.fill();
        c.font = '600 11px ' + FONT;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillStyle = m.graph ? (look.ink || '#2b2e31') : '#eef0f2';
        c.fillText('Meter', tx + tw / 4, top + th / 2 + 0.5);
        c.fillStyle = m.graph ? '#eef0f2' : (look.ink || '#2b2e31');
        c.fillText('Graph', tx + tw * 3 / 4, top + th / 2 + 0.5);
        return top + th;
      }
      // A needle over a scale, its pivot just under the face (as on a real meter), the
      // marks above it and the title under it, so the needle never crosses text.
      function drawMeter(c, W, H, top) {
        var i, a, f, ink = look.ink || '#2b2e31';
        // As big as the face lets it: the pivot goes below the face (clipped), as on a real
        // meter, but the whole scale stays in it, down to its ends (0.42 R under its top).
        var R = Math.max(30, Math.min((W / 2 - 30) / 0.72, (H - top - 36) / 0.42));
        var px = W / 2, py = top + 22 + R;
        var A = 0.78;                        // the scale's half angle
        var arcR = R * 0.82;
        function at(frac) {
          return -Math.PI / 2 - A + 2 * A * frac;
        }
        // the heavy end (20 dB and more) in red, under the scale's line
        c.strokeStyle = '#c0392b';
        c.globalAlpha = 0.85;
        c.lineWidth = Math.max(3, R / 22);
        c.beginPath();
        c.arc(px, py, arcR + c.lineWidth / 2 + 1, at(0), at(vuFraction(20)), false);
        c.stroke();
        c.globalAlpha = 1;
        c.strokeStyle = ink;
        c.lineWidth = 1.2;
        c.beginPath();
        c.arc(px, py, arcR, at(0), at(1), false);
        c.stroke();
        // small marks between the numbered ones
        for (f = 0; f <= 1.0001; f += 1 / 20) {
          a = at(f);
          c.beginPath();
          c.moveTo(px + Math.cos(a) * arcR, py + Math.sin(a) * arcR);
          c.lineTo(px + Math.cos(a) * (arcR + R * 0.04), py + Math.sin(a) * (arcR + R * 0.04));
          c.stroke();
        }
        c.font = '600 ' + clamp(Math.round(R / 10), 9, 12) + 'px ' + FONT;
        c.fillStyle = ink;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.lineWidth = 1.6;
        for (i = 0; i < VU_MARKS.length; i++) {
          a = at(vuFraction(VU_MARKS[i]));
          c.beginPath();
          c.moveTo(px + Math.cos(a) * arcR, py + Math.sin(a) * arcR);
          c.lineTo(px + Math.cos(a) * (arcR + R * 0.09), py + Math.sin(a) * (arcR + R * 0.09));
          c.stroke();
          c.fillText(VU_MARKS[i] ? '-' + VU_MARKS[i] : '0', px + Math.cos(a) * (arcR + R * 0.19),
                     py + Math.sin(a) * (arcR + R * 0.19));
        }
        // the title and the unit in the top corners, which the arc leaves free
        c.font = '600 9px ' + FONT;
        c.globalAlpha = 0.7;
        c.textBaseline = 'middle';
        c.textAlign = 'left';
        var title = (o.title || '').toUpperCase();
        var roomy = 16 + c.measureText(title).width < (W - 112) / 2 - 6;   // beside Meter | Graph
        c.fillText(title, roomy ? 16 : 12, roomy ? top - 9 : H - 12);
        c.textAlign = 'right';
        c.fillText('dB', W - 16, top - 9);
        c.globalAlpha = 1;
        // the needle, from just above its hub
        a = at(vuFraction(m.gr === null ? 0 : m.gr));
        c.strokeStyle = '#1b1d20';
        c.lineWidth = 1.8;
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(px + Math.cos(a) * R * 0.3, py + Math.sin(a) * R * 0.3);
        c.lineTo(px + Math.cos(a) * (arcR + R * 0.06), py + Math.sin(a) * (arcR + R * 0.06));
        c.stroke();
        c.lineCap = 'butt';
      }
      function drawGraph(c, W, H, top) {
        var ink = look.ink || '#2b2e31', i, v, gx = 30, gy = top + 8, gh = H - gy - 22, gw = Math.min(gh, Math.round((W - 60) * 0.35));
        if (gh < 20) {
          return;
        }
        c.font = '9px ' + FONT;
        c.fillStyle = ink;
        c.strokeStyle = ink;
        c.lineWidth = 1;
        c.textBaseline = 'middle';
        // the curve: -40..0 dB both ways
        for (v = -40; v <= 0; v += 10) {
          var gyv = Math.round(gy + gh * (-v / 40)) + 0.5, gxv = Math.round(gx + gw * (1 + v / 40)) + 0.5;
          c.globalAlpha = 0.3;
          c.beginPath();
          c.moveTo(gx, gyv);
          c.lineTo(gx + gw, gyv);
          c.moveTo(gxv, gy);
          c.lineTo(gxv, gy + gh);
          c.stroke();
          c.globalAlpha = 1;
          c.textAlign = 'right';
          c.fillText(String(v), gx - 3, gyv);
          c.textAlign = 'center';
          c.fillText(String(v), gxv, gy + gh + 9);
        }
        if (m.curve) {
          c.fillStyle = ink;
          c.globalAlpha = 0.5;
          c.beginPath();
          c.moveTo(gx, gy + gh);
          for (i = 0; i <= 40; i++) {
            var inp = -40 + i, out = clamp(m.curve(inp), -40, 0);
            c.lineTo(gx + gw * i / 40, gy + gh * (-out / 40));
          }
          c.lineTo(gx + gw, gy + gh);
          c.closePath();
          c.fill();
          c.globalAlpha = 1;
          c.strokeStyle = ink;
          c.lineWidth = 1.5;
          c.stroke();
        }
        // the gain reduction over time, newest on the right, 0 at the top
        var hx = gx + gw + 14, hw = W - hx - 30;
        if (hw < 30) {
          return;
        }
        c.strokeStyle = ink;
        c.lineWidth = 1;
        c.fillStyle = ink;
        c.textAlign = 'left';
        for (v = 0; v <= 40; v += 10) {
          var hy = Math.round(gy + gh * v / 40) + 0.5;
          c.globalAlpha = 0.3;
          c.beginPath();
          c.moveTo(hx, hy);
          c.lineTo(hx + hw, hy);
          c.stroke();
          c.globalAlpha = 1;
          c.fillText(v ? '-' + v : 'dB', hx + hw + 3, hy);
        }
        c.fillStyle = ink;
        c.globalAlpha = 0.5;
        var n = m.history.length, step = hw / (HISTORY - 1);
        for (i = 0; i < n; i++) {
          var hgt = gh * clamp(m.history[i], 0, 40) / 40;
          c.fillRect(hx + hw - (n - 1 - i) * step - step, gy, Math.ceil(step), hgt);
        }
        c.globalAlpha = 1;
      }
      m.draw = function () {
        var c = begin(m.cv);
        if (!c) {
          return;
        }
        var W = m.cv.w, H = m.cv.h;
        if (W < 120 || H < 70) {
          return;                      // hidden (a small screen), or no room to draw it
        }
        // a dark bezel round a face lit from above, both with round corners
        c.fillStyle = '#16191d';
        rounded(c, 0, 0, W, H, 10);
        c.fill();
        var faceColor = look.face || '#c9cdd0';
        c.fillStyle = faceColor;
        rounded(c, 5, 5, W - 10, H - 10, 7);
        c.fill();
        var shine = c.createLinearGradient(0, 5, 0, H - 5);
        shine.addColorStop(0, 'rgba(255, 255, 255, 0.18)');
        shine.addColorStop(0.6, 'rgba(255, 255, 255, 0)');
        shine.addColorStop(1, 'rgba(0, 0, 0, 0.12)');
        c.fillStyle = shine;
        rounded(c, 5, 5, W - 10, H - 10, 7);
        c.fill();
        c.save();
        rounded(c, 5, 5, W - 10, H - 10, 7);
        c.clip();                          // the needle's pivot is under the face's edge
        var top = tabs(c, W, 12);
        if (m.graph) {
          drawGraph(c, W, H, top);
        } else {
          drawMeter(c, W, H, top);
        }
        c.restore();
      };
      return m;
    }

    // ----- a small OFF/ON button under its name; a tap presses it -----
    // o: { label, bare (no name in Logic's layout: a title names the group; the name
    //      shows in the grid), onTap() }. t.grid: laid out in the grid.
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
        var named = o.label && !(o.bare && !t.grid);
        var lh = named ? 15 : 0, bh = Math.min(26, Math.max(18, h - lh - 4));
        var bw = Math.min(w, Math.max(48, o.wide ? Math.min(w, 170) : 64));
        if (named && h < 40) {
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

    // ----- a group's name, over its controls (Gain's "Phase Invert") -----
    function title(parent, o) {
      var t = {};
      t.root = el('div', 'pu-label pu-title', parent);
      setText(t.root, o.text || '');
      t.show = function (on) {
        t.root.style.display = on ? 'block' : 'none';
      };
      t.layout = function (x, y, w, h) {
        place(t.root, x, y + Math.max(0, h - 17), w, 15);   // just over the controls under it
        t.root.style.lineHeight = '15px';
      };
      return t;
    }

    // ----- lights side by side, one lit at a time (the Noise Gate's Open and Close) -----
    // o: { labels: [...] }. set(i): the light lit, or -1 for none.
    function lights(parent, o) {
      var t = { parts: [] };
      t.root = el('div', 'pu-lights', parent);
      for (var n = 0; n < o.labels.length; n++) {
        var part = el('span', 'pu-light', t.root);
        setText(part, o.labels[n]);
        el('i', null, part);
        t.parts.push(part);
      }
      t.at = null;
      t.set = function (i) {
        if (i === t.at) {
          return;
        }
        t.at = i;
        for (var k = 0; k < t.parts.length; k++) {
          t.parts[k].className = 'pu-light' + (k === i ? ' on' : '');
        }
      };
      t.show = function (on) {
        t.root.style.display = on ? 'block' : 'none';
      };
      t.layout = function (x, y, w, h) {
        place(t.root, x, y + Math.max(0, Math.round((h - 18) / 2)), w, 18);
        t.root.style.lineHeight = '18px';
      };
      return t;
    }

    // ----- two or more choices side by side (Gate | Ducker, Split | Wide) -----
    // o: { label, choices: [...], long: [names in two lines, '\n' between] (when there's
    //      room), tiny: [short names] (compact, on a small screen), minW (narrower: more
    //      rows), maxW, onPick(index) }. s.compact: as small as it goes (the grid).
    function choice(parent, o) {
      var s = { o: o, at: -1, parts: [], two: false, compact: false };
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
          s.parts[i].className = 'pu-button' + (i === index ? ' on' : '') + (s.two ? ' two' : '');
        }
      };
      s.show = function (on) {
        s.root.style.display = on ? 'block' : 'none';
      };
      // the short names, when compact and the long ones don't fit in a row
      function tiny(w) {
        return !!(s.compact && o.tiny && Math.floor(w / (o.minW || 60)) < s.parts.length);
      }
      // the rows it takes at a width
      s.rows = function (w) {
        var n = s.parts.length;
        return Math.ceil(n / Math.min(n, Math.max(1, Math.floor(w / (tiny(w) ? 50 : o.minW || 60)))));
      };
      s.layout = function (x, y, w, h) {
        place(s.root, x, y, w, h);
        var n = s.parts.length, rows = s.rows(w), cols = Math.ceil(n / rows);
        var lh = o.label && h - rows * 22 >= 18 ? 15 : 0;
        var bh = Math.min(o.long ? 36 : 26, Math.max(18, Math.floor((h - lh - 3) / rows) - 3));
        var pw = Math.floor(Math.min(w, cols * (o.maxW || 72)) / cols);
        var x0 = Math.round((w - pw * cols) / 2);
        var y0 = Math.max(0, Math.floor((h - lh - 3 - rows * (bh + 3)) / 2));
        place(s.label, 0, y0, w, lh);
        s.label.style.lineHeight = lh + 'px';
        s.label.style.display = lh ? 'block' : 'none';
        s.two = !!o.long && bh >= 30 && !s.compact;
        var names = s.two ? o.long : tiny(w) ? o.tiny : o.choices;
        // The text in the middle of each button: two lines as one block, centred (the
        // buttons' border is inside their size: box-sizing in style.css)
        var line = s.two ? Math.min(14, Math.floor((bh - 2) / 2)) : bh - 2;
        var pad = s.two ? Math.floor((bh - 2 - 2 * line) / 2) : 0;
        for (var i = 0; i < n; i++) {
          place(s.parts[i], x0 + (i % cols) * pw, y0 + lh + 3 + Math.floor(i / cols) * (bh + 3), pw - 4, bh);
          setText(s.parts[i], names[i]);
          s.parts[i].style.lineHeight = line + 'px';
          s.parts[i].style.paddingTop = pad + 'px';
        }
        s.set(s.at);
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
        c.strokeStyle = look.ring || C.mint;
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

    return { knob: knob, toggle: toggle, title: title, lights: lights, choice: choice, slider: slider, meter: meter, vu: vu, look: look };
  }

  // ---------- a whole plug-in, laid out like Logic's window ----------

  var SEEK_GAP = 120;       // ms between steps on the way back to a value
  var SEEK_WAIT = 450;      // ...or longer, when Logic hasn't shown the last one yet
  var SEEK_TIME = 4000;     // give up after this long
  var CHOICE_GAP = 120;     // ms between the steps to a choice (closer, some get lost)
  var CHOICE_WAIT = 2600;   // ...then until Logic has redrawn, to see where it got to
  var CHOICE_TIME = 9000;   // give up after this long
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
   *                rows: [[control, ...], ...], h: [each row's share of the height] }],
   *   unitW, maxH: (optional) side by side, at most unitW pixels a share of the width
   *                and maxH high, in the middle: close together, as in Logic's window,
   *                however big the screen. A section whose controls are all left out
   *                (spec.look) takes no room.
   * }
   * A control: { type: 'knob' | 'slider', id, label, min, max, log, from (where the
   *              ring starts), home (a double tap goes back there), lo, hi (the ends) }
   *          | { type: 'toggle', id, label, show(text, on) -> the button's text }
   *          | { type: 'choice', id, label, choices: [...], long: [...], index(text) -> which,
   *              seek: true (a tap turns the setting to that choice; else it presses it),
   *              fullRow: true (in the grid, a row of its own at the top) }
   *          | { type: 'meter', title, lo, hi, every, level(get) -> dB or null,
   *              marker(get) -> dB or null, fromTop, color }
   *          | { type: 'title', text } (a group's name, over the row under it; not in the grid)
   *          | { type: 'lights', labels: [...], lit(get, inDb) -> which is lit, or -1
   *              (follows the track's meter; not in the grid) }
   *          | { type: 'gap' }
   * A knob's mark: { at: value, text } shown beside the ring; a toggle's bare: no name
   * of its own beside the others (a title names them), only in the grid.
   * get(id) is the setting's number, as for the knobs; level(get, inDb) gets the track's
   * level in dB too.
   * spec.look(item) -> { cls, hide: { id: true }, ring, face, ink } or null: a look and
   * the controls left out that depend on a setting (the Compressor's Circuit Type).
   * Returns { root, show(items), layout(width, height, top), isOpen(), redraw() }.
   */
  function panel(opts, spec) {
    var ui = create(opts);
    var rootEl = opts.el('div', 'pu ' + (spec.cls || ''), opts.parent);
    rootEl.style.display = 'none';
    var view = { open: false, sig: '', found: { others: [] }, seek: null, seekTimer: null,
                 meterTimer: null, level: null, wide: true, pending: {}, pendingTimer: null };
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

    // A button lights (or goes out) at once, until Logic shows its new value: Logic
    // may take a moment, more while its displays are being redrawn (plugins.js).
    var PENDING_MS = 2500;
    function press(id) {
      var it = item(id);
      if (it) {
        var c = control(id), p = view.pending[id];
        if (c && c.type === 'toggle' && !c.turns && c.lit !== false) {
          var on = p ? p.on : !!spec.on(id, it.value);
          view.pending[id] = { from: p ? p.from : it.value, on: !on, until: now() + PENDING_MS };
          clearTimeout(view.pendingTimer);
          view.pendingTimer = setTimeout(draw, PENDING_MS + 50);
          draw();
        }
        opts.press(it);
      }
    }

    function control(id) {
      for (var i = 0; i < all.length; i++) {
        if (all[i].c.id === id) {
          return all[i].c;
        }
      }
      return null;
    }

    // A pressed button's state until Logic shows a value of its own, or null.
    function pendingOn(id, text) {
      var p = view.pending[id];
      if (p && (text !== p.from || now() > p.until)) {
        delete view.pending[id];
        p = null;
      }
      return p ? p.on : null;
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

    // To a choice (index). Each V-Pot step is a choice, but after a turn Logic shows the
    // value only once it redraws (a second or two, plugins.js), and may show the one from
    // before until then: so the steps go all at once, then it waits for the redraw, and
    // once more if it didn't get there. Meanwhile the choice (and spec.look) show the
    // one picked.
    function seekChoice(c, target) {
      var it = item(c.id), at = it ? c.index(it.value) : -1;
      stopSeek();
      if (at < 0) {
        return;
      }
      view.seek = { id: c.id, choice: c, target: target, left: Math.abs(target - at),
                    dir: target > at ? 1 : -1, round: 1, check: 0, until: now() + CHOICE_TIME };
      refresh();
      seekStep();
    }

    function seekStepChoice(q, t) {
      var it = item(q.id), at = it ? q.choice.index(it.value) : -1;
      if (!it || t > q.until) {
        stopSeek();
        refresh();
        return;
      }
      if (q.left > 0) {
        if (t - (q.sentAt || 0) < CHOICE_GAP) {
          view.seekTimer = setTimeout(seekStep, CHOICE_GAP - (t - q.sentAt));   // not too fast
          return;
        }
        q.left -= 1;
        q.sentAt = t;
        opts.turn(it, q.dir);
        q.check = t + CHOICE_WAIT;
        view.seekTimer = setTimeout(seekStep, q.left ? CHOICE_GAP : CHOICE_WAIT);
        return;
      }
      if (t < q.check) {
        view.seekTimer = setTimeout(seekStep, q.check - t);   // Logic hasn't redrawn yet
        return;
      }
      if (at === q.target || at < 0 || q.round >= 2) {
        stopSeek();                                     // there (or as near as it goes)
        refresh();
        return;
      }
      q.round += 1;                                     // not there: the steps it's short
      q.left = Math.abs(q.target - at);
      q.dir = q.target > at ? 1 : -1;
      seekStepChoice(q, t);
    }

    function seekStep() {
      var q = view.seek, t = now();
      clearTimeout(view.seekTimer);
      view.seekTimer = null;
      if (!q || !view.open) {
        return;
      }
      if (q.choice) {
        seekStepChoice(q, t);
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
        w = ui.toggle(parent, { label: c.label, wide: c.wide, bare: c.bare, onTap: function () {
          press(c.id);
        }, onTurn: c.turns ? function (n) {
          turn(c.id, n);              // a setting with several values: a drag goes through them
        } : null });
      } else if (c.type === 'choice') {
        w = ui.choice(parent, { label: c.label, choices: c.choices, long: c.long, tiny: c.tiny, minW: c.minW,
                                maxW: c.maxW, onPick: function (i) {
          if (c.seek) {
            seekChoice(c, i);
          } else {
            press(c.id);                // a press moves a switch on to its next choice
          }
        } });
      } else if (c.type === 'title') {
        w = ui.title(parent, { text: c.text });
      } else if (c.type === 'lights') {
        w = ui.lights(parent, { labels: c.labels });
      } else if (c.type === 'vu') {
        w = ui.vu(parent, { title: c.title });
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

    // The look and the controls left out, as the settings are now (spec.look).
    view.look = { cls: '', hide: {} };
    function lookNow() {
      var q = view.seek;
      return (spec.look && spec.look(function (id) {
        // on the way to a choice: as if there already
        return q && q.choice && q.id === id ? { value: q.choice.choices[q.target] } : item(id);
      })) || { cls: '', hide: {} };
    }
    // The look and the controls again, as the settings are now (or are going).
    function refresh() {
      var l = lookNow();
      if (lookKey(l) !== lookKey(view.look)) {
        view.look = l;
        if (view.size) {
          layout(view.size[0], view.size[1], view.size[2]);   // other controls, other colours
          return;
        }
      }
      draw();
    }
    function lookKey(l) {
      var k = l.cls || '', id;
      for (id in l.hide) {
        if (l.hide.hasOwnProperty(id) && l.hide[id]) {
          k += ' ' + id;
        }
      }
      return k;
    }
    function hidden(c) {
      return !!(c.id && view.look.hide && view.look.hide[c.id]);
    }

    function drawMeters() {
      for (var i = 0; i < all.length; i++) {
        var e = all[i], c = e.c;
        if (c.type === 'vu') {
          var gr = c.level ? c.level(num, inDb()) : null;
          e.w.set(gr === null || gr === undefined ? null : gr, c.curve ? c.curve(num) : null);
          continue;
        }
        if (c.type === 'lights') {
          e.w.set(c.lit ? c.lit(num, inDb()) : -1);
          continue;
        }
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
          e.w.set({ text: it ? spec.text(c.id, text) : '–', f: c.f ? (it ? c.f(text) : null) : fraction(c, v),
                    from: c.from === undefined ? 0 : fraction(c, c.from), lo: c.lo, hi: c.hi,
                    mark: c.mark ? { f: fraction(c, c.mark.at), text: c.mark.text } : null });
        } else if (c.type === 'slider') {
          var sv = num(c.id);
          e.w.set(it ? spec.text(c.id, text) : '–', fraction(c, sv),
                  c.from === undefined ? 0 : fraction(c, c.from));
        } else if (c.type === 'toggle') {
          var on = it && c.lit !== false ? spec.on(c.id, text) : null;
          var pend = it ? pendingOn(c.id, text) : null;
          on = pend === null ? on : pend;
          e.w.set(!it ? '–' : c.show ? c.show(text, on) : (on ? 'ON' : 'OFF'), !!on);
        } else if (c.type === 'choice') {
          var q = view.seek;
          e.w.set(q && q.choice === c ? q.target : (it ? c.index(text) : -1));
        }
      }
      drawMeters();
    }

    // The track's meter, while there are meters to show.
    function tick() {
      var lv = opts.meter ? opts.meter() : -1;
      var db = meterDb(lv);
      if (db !== view.level || hasVu) {      // the graph's history moves on regardless
        view.level = db;
        drawMeters();
      }
    }

    var hasMeters = false, hasVu = false;
    for (k = 0; k < all.length; k++) {
      hasVu = hasVu || all[k].c.type === 'vu';
      hasMeters = hasMeters || all[k].c.type === 'meter' || all[k].c.type === 'vu' || all[k].c.type === 'lights';
    }

    // ----- life cycle -----

    function show(items) {
      if (!items) {
        if (view.open) {
          view.open = false;
          rootEl.style.display = 'none';
          stopSeek();
          view.pending = {};
          clearTimeout(view.pendingTimer);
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
        refresh();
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
      view.size = [width, height, top];
      ui.look.ring = view.look.ring || null;
      ui.look.face = view.look.face || null;
      ui.look.ink = view.look.ink || null;
      var rowsMax = 0;
      for (i = 0; i < secs.length; i++) {
        rowsMax = Math.max(rowsMax, secs[i].rows.length);
      }
      view.wide = width >= 520 && height >= (spec.minH || rowsMax * 92 + 2 * p);
      if (view.wide) {
        // the sections shown (one whose controls are all left out takes no room)
        var shown = [], total = 0;
        for (i = 0; i < secs.length; i++) {
          var any = false;
          for (j = 0; j < secs[i].rows.length; j++) {
            for (var q = 0; q < secs[i].rows[j].length; q++) {
              any = any || (secs[i].rows[j][q].c.type !== 'gap' && !hidden(secs[i].rows[j][q].c));
            }
          }
          if (any) {
            shown.push(secs[i]);
            total += secs[i].spec.w || 1;
          } else {
            secs[i].root.style.display = 'none';
            for (j = 0; j < secs[i].rows.length; j++) {
              for (q = 0; q < secs[i].rows[j].length; q++) {
                secs[i].rows[j][q].w.show(false);
              }
            }
          }
        }
        // the whole width and height, or a group of set size in the middle (spec.unitW)
        var bw = spec.unitW ? Math.min(width, Math.round(total * spec.unitW)) : width;
        var bh = spec.maxH ? Math.min(height, spec.maxH) : height;
        var x0 = Math.floor((width - bw) / 2), y0w = Math.floor((height - bh) / 2);
        x = x0;
        for (i = 0; i < shown.length; i++) {
          var sw = i === shown.length - 1 ? x0 + bw - x : Math.round(bw * (shown[i].spec.w || 1) / total);
          opts.place(shown[i].root, x, spec.unitW ? y0w : 0, sw, spec.unitW ? bh : height);
          shown[i].root.style.display = 'block';
          // the rows: their share of the height (h), or the same each
          var rows = shown[i].rows, hs = shown[i].spec.h || [], sum = 0, y = y0w + p;
          for (j = 0; j < rows.length; j++) {
            sum += hs[j] || 1;
          }
          for (j = 0; j < rows.length; j++) {
            var rh = Math.floor((bh - 2 * p) * (hs[j] || 1) / sum);
            // the row's width shared by the controls shown in it
            var inRow = [];
            for (var n = 0; n < rows[j].length; n++) {
              if (hidden(rows[j][n].c)) {
                rows[j][n].w.show(false);
              } else {
                inRow.push(rows[j][n]);
              }
            }
            var cw = Math.floor((sw - 2 * p) / Math.max(1, inRow.length));
            for (n = 0; n < inRow.length; n++) {
              var e = inRow[n], ch = rh - g;
              var cx = x + p + n * cw, cy = y;
              if (e.c.type === 'meter') {
                ch = bh - 2 * p;
              }
              e.w.show(true);
              e.w.compact = false;
              e.w.grid = false;
              e.w.layout(cx + 2, cy + 2, cw - g, ch);
            }
            y += rh;
          }
          x += sw;
        }
        more.style.display = 'none';
      } else {
        // a grid: the controls in turn, as many columns as fit
        var list = [], y0 = p;
        for (i = 0; i < secs.length; i++) {
          secs[i].root.style.display = 'none';
        }
        for (i = 0; i < all.length; i++) {
          var t = all[i].c.type;
          all[i].w.grid = true;
          if (t === 'meter' || t === 'gap' || t === 'vu' || t === 'title' || t === 'lights' || hidden(all[i].c)) {
            all[i].w.show(false);
          } else if (all[i].c.fullRow) {
            // a row of its own, at the top (the Compressor's Circuit Type)
            all[i].w.compact = true;
            var fh = all[i].w.rows(width - 2 * p - g) * 26 + 3;
            all[i].w.show(true);
            all[i].w.layout(p, y0, width - 2 * p - g, fh);
            y0 += fh + g;
          } else {
            list.push(all[i]);
          }
        }
        // each at least 104 by 30; more than fit: pages, the last place turns them
        var cols = clamp(Math.floor((width - 2 * p) / 104), 1, 6);
        var nrows = Math.max(1, Math.min(Math.ceil(list.length / cols), Math.floor((height - y0 - p) / 30)));
        var per = cols * nrows, paged = list.length > per;
        if (paged) {
          per -= 1;
        }
        var pages = Math.ceil(list.length / per);
        view.page = (view.page || 0) % pages;
        var gw = Math.floor((width - 2 * p) / cols), gh = Math.min(150, Math.floor((height - y0 - p) / nrows));
        for (i = 0; i < list.length; i++) {
          var at = i - view.page * per;
          if (at < 0 || at >= per) {
            list[i].w.show(false);
            continue;
          }
          list[i].w.show(true);
          list[i].w.layout(p + (at % cols) * gw, y0 + Math.floor(at / cols) * gh, gw - g, gh - g);
        }
        more.style.display = paged ? 'block' : 'none';
        if (paged) {
          opts.setText(more, 'More ' + (view.page + 1) + '/' + pages);
          opts.place(more, p + (per % cols) * gw, y0 + Math.floor(per / cols) * gh, gw - g, gh - g);
          more.style.lineHeight = (gh - g - 2) + 'px';
        }
      }
      rootEl.className = 'pu ' + (spec.cls || '') + (view.look.cls ? ' ' + view.look.cls : '') +
        (view.wide ? '' : ' grid');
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
