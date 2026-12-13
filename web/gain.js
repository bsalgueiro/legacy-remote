/*
 * Legacy Remote: a view for Logic's Gain plug-in.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is Gain, in
 * place of its tiles ("Tiles" shows those). plugins.js reads the settings from
 * Logic's displays (display.readPlugin) and keeps them current; this view finds
 * them by name and shows a large Gain fader, a Balance slider, buttons for
 * Phase Left, Phase Right and Swap L/R, and a Stereo/Mono switch for Make Mono.
 * Dragging the fader or the slider turns that setting's V-Pot, as dragging a
 * tile does; a double tap brings it back to 0, a step at a time, watching the
 * value Logic shows (Mackie Control can't set a value directly).
 *
 * As recorded from Logic 11 with extenders (4 settings a unit, 14 characters
 * each): "Gain" "0.0", "Balance" "0.0", "Phase Left" "Norm", "Phase Right"
 * "Norm" | "Swap L/R" "Norm", "Make Mono" "Stereo". The other values (an
 * inverted phase, swapped sides, mono) weren't recorded: anything but "Norm",
 * "Off" or "Stereo" counts as on.
 *
 * ES5 only. Works in the page (window.LR.createGainView) and in node (require),
 * for the tests.
 */
(function (root) {
  'use strict';

  var STEP_PX = 8;          // drag distance per V-Pot step (as for the tiles)
  var DOUBLE_MS = 350;      // two taps this close are a double tap
  var SEEK_GAP = 120;       // ms between steps on the way back to 0
  var SEEK_WAIT = 450;      // ...or longer, when Logic hasn't shown the last one yet
  var SEEK_TIME = 4000;     // give up after this long
  var AMBER = '#4cb4ff';
  var FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

  // The settings the view knows. re: Logic's name for it, long (as recorded) or
  // short (one unit; not recorded, so loose). "Gain" alone is also a word in
  // other plug-ins' settings (the Compressor's side chain, the Adaptive
  // Limiter): see looksLikeGain. min/max: the guessed range, widened when Logic
  // shows more; step: the guessed V-Pot step, learnt as the value moves.
  var ROLES = [
    { id: 'gain', label: 'Gain', re: /^gain$/i, min: -50, max: 50, step: 0.5 },
    { id: 'bal', label: 'Balance', re: /^bal/i, min: -100, max: 100, step: 1 },
    { id: 'phl', label: 'Phase Left', short: 'Phase L', re: /^(ph\w*|inv\w*)\s*l/i },
    { id: 'phr', label: 'Phase Right', short: 'Phase R', re: /^(ph\w*|inv\w*)\s*r/i },
    { id: 'swap', label: 'Swap L/R', short: 'Swap L/R', re: /^sw/i },
    { id: 'mono', label: 'Make Mono', short: 'Mono', re: /mono/i }
  ];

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

  // Logic's Gain plug-in, by its name in the insert list or over its settings.
  function isGain(name) {
    return /^gain$/i.test(name || '');
  }

  // Which item (from display.readPlugin) is which setting. Returns
  // { gain: item, bal: item, ..., others: [items the view doesn't know] }.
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

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. Gain and Balance, and two of the phase, swap and mono switches, and
  // not much else.
  function looksLikeGain(items) {
    var found = match(items || []), n = 0;
    if (!found.gain || !found.bal) {
      return false;
    }
    n += found.phl ? 1 : 0;
    n += found.phr ? 1 : 0;
    n += found.swap ? 1 : 0;
    n += found.mono ? 1 : 0;
    return n >= 2 && found.others.length <= 2;
  }

  // "0.0", "-3.5 dB", "+6,0", "-inf"
  function parseValue(text) {
    text = text || '';
    if (/-\s*(inf|∞)/i.test(text)) {
      return -Infinity;
    }
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    return m ? parseFloat(m[0].replace(',', '.')) : null;
  }

  // A switch's value: true (inverted, swapped, mono), false (Norm, Off, Stereo)
  // or null (nothing shown).
  function isOn(text) {
    text = (text || '').replace(/^\s+|\s+$/g, '');
    if (!text || text === '-' || text === '--') {
      return null;
    }
    return !/^(norm|off|st|0$|no)/i.test(text);
  }

  // Make Mono: Stereo, or summed to mono (anything else).
  function isMono(text) {
    return isOn(text);
  }

  // A value as shown: "+3.0 dB", "0.0 dB"; Balance as it comes, with its side.
  function tidy(id, text) {
    var v = parseValue(text);
    if (v === null) {
      return text || '–';
    }
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text)[0].replace(/^\+/, '');
    if (id === 'gain') {
      return v === -Infinity ? '-∞ dB' : (v > 0 ? '+' : '') + m + ' dB';
    }
    if (id === 'bal') {
      return v === 0 ? 'C' : (v < 0 ? 'L ' : 'R ') + m.replace(/^-/, '');
    }
    return text;
  }

  // The fader's ends: the guessed range, wider if Logic shows more.
  function range(role, v) {
    var lo = role.min, hi = role.max, unit = role.id === 'gain' ? 10 : 50;
    if (v !== null && isFinite(v)) {
      lo = Math.min(lo, Math.floor(v / unit) * unit);
      hi = Math.max(hi, Math.ceil(v / unit) * unit);
    }
    return { lo: lo, hi: hi };
  }

  // ---------- view ----------

  /*
   * opts: { parent, el(tag, cls, parent), place(el, x, y, w, h), setText(el, text),
   *         bindPointer(el, makeHandler), turn(item, steps), press(item), dragging(on) }
   */
  function createGainView(opts) {
    var el = opts.el, place = opts.place, setText = opts.setText;
    var rootEl = el('div', 'gain', opts.parent);
    rootEl.style.display = 'none';
    var view = {
      open: false,
      sig: '',
      found: { others: [] },
      ratio: (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
      seek: null,
      seekTimer: null
    };

    function now() {
      return new Date().getTime();
    }

    function value(id) {
      var it = view.found[id];
      var v = it ? parseValue(it.value) : null;
      return v === null || isNaN(v) ? null : v;
    }

    function dark() {
      return document.documentElement.className === 'dark';
    }

    // ----- back to 0, a step at a time -----

    function stopSeek() {
      view.seek = null;
      clearTimeout(view.seekTimer);
      view.seekTimer = null;
    }

    function seek(id, target) {
      var v = value(id), role = roleOf(id);
      stopSeek();
      if (v === null || !isFinite(v) || !view.found[id]) {
        return;
      }
      view.seek = { id: id, target: target, step: role.step, lastV: v, sent: 0, sentAt: 0,
                    until: now() + SEEK_TIME };
      seekStep();
    }

    function seekStep() {
      var s = view.seek, t = now();
      clearTimeout(view.seekTimer);
      view.seekTimer = null;
      if (!s || !view.open) {
        return;
      }
      var item = view.found[s.id], v = value(s.id);
      if (!item || v === null || !isFinite(v) || t > s.until) {
        stopSeek();
        return;
      }
      var moved = v !== s.lastV;
      if (s.sent && !moved && t - s.sentAt < SEEK_WAIT) {
        view.seekTimer = setTimeout(seekStep, SEEK_GAP);   // Logic hasn't shown it yet
        return;
      }
      if (s.sent && moved) {
        s.step = Math.max(0.01, Math.abs(v - s.lastV) / Math.abs(s.sent));   // learnt
      }
      var rest = s.target - v;
      if (Math.abs(rest) < Math.max(0.05, s.step / 2) || (s.sent && !moved)) {
        stopSeek();                     // there, or as near as the steps go, or stuck
        return;
      }
      var n = clamp(Math.round(rest / s.step), -15, 15) || (rest > 0 ? 1 : -1);
      s.lastV = v;
      s.sent = n;
      s.sentAt = t;
      opts.turn(item, n);
      view.seekTimer = setTimeout(seekStep, SEEK_GAP);
    }

    // ----- a slider (the Gain fader, upright, or Balance, sideways) -----

    function makeSlider(id, upright) {
      var s = { id: id, upright: upright, w: 0, h: 0 };
      s.root = el('div', 'btn gain-slider' + (upright ? '' : ' side'), rootEl);
      s.label = el('div', 'gain-label', s.root);
      s.value = el('div', 'gain-value', s.root);
      s.canvas = el('canvas', 'gain-canvas', s.root);
      s.ctx = s.canvas.getContext ? s.canvas.getContext('2d') : null;
      setText(s.label, roleOf(id).label);
      opts.bindPointer(s.root, function () {
        var sx, sy, sent, moved, item, lastTap = 0;
        return {
          start: function (x, y) {
            sx = x;
            sy = y;
            sent = 0;
            moved = false;
            item = view.found[id];
            stopSeek();
            s.root.className += ' pressed';
          },
          move: function (x, y) {
            if (!item) {
              return;
            }
            var dist = s.upright ? sy - y : x - sx;   // up, or right, turns it up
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
            s.root.className = s.root.className.replace(/ pressed/g, '');
            opts.dragging(false);
            var t = now();
            if (!moved && item) {
              if (t - s.lastTap < DOUBLE_MS) {
                s.lastTap = 0;
                seek(id, 0);
              } else {
                s.lastTap = t;
              }
            }
          }
        };
      });
      s.lastTap = 0;
      return s;
    }

    function layoutSlider(s, x, y, w, h) {
      place(s.root, x, y, w, h);
      s.lw = w;
      s.lh = h;
      var oneLine = !s.upright || view.compact;   // label and value side by side
      s.root.className = s.root.className.replace(/ side/g, '') + (oneLine ? ' side' : '');
      if (view.tiny) {
        // very short: the name, the slider and the value in one line
        place(s.label, 6, 0, 44, h);
        place(s.value, w - 66, 0, 62, h);
        s.label.style.lineHeight = s.value.style.lineHeight = (h - 2) + 'px';
        s.cx = 48;
        s.cy = 2;
        s.w = Math.max(10, w - 48 - 68);
        s.h = Math.max(10, h - 6);
        place(s.canvas, s.cx, s.cy, s.w, s.h);
        s.canvas.width = Math.round(s.w * view.ratio);
        s.canvas.height = Math.round(s.h * view.ratio);
        return;
      }
      if (!oneLine) {
        place(s.label, 0, 4, w, 16);
        place(s.value, 0, 20, w, 22);
        s.cx = 4;
        s.cy = 46;
      } else {
        var half = s.upright ? 34 : Math.floor(w / 2);   // the fader: room for "-12.5 dB"
        place(s.label, 8, 4, half, 18);
        place(s.value, half, 4, w - half - 6, 18);
        s.cx = 6;
        s.cy = 24;
      }
      s.label.style.lineHeight = oneLine ? '18px' : '16px';
      s.value.style.lineHeight = oneLine ? '18px' : '22px';
      s.w = Math.max(10, w - 2 * s.cx);
      s.h = Math.max(10, h - s.cy - 6);
      place(s.canvas, s.cx, s.cy, s.w, s.h);
      s.canvas.width = Math.round(s.w * view.ratio);
      s.canvas.height = Math.round(s.h * view.ratio);
    }

    function drawSlider(s) {
      var c = s.ctx, item = view.found[s.id], role = roleOf(s.id);
      setText(s.value, item ? tidy(s.id, item.value) : '–');
      if (!c || !s.w) {
        return;
      }
      var v = value(s.id), r = range(role, v), W = s.w, H = s.h;
      var d = dark(), k, p, len, f;
      c.setTransform(view.ratio, 0, 0, view.ratio, 0, 0);
      c.clearRect(0, 0, W, H);
      c.font = '10px ' + FONT;
      c.lineWidth = 1;
      var capH = s.upright ? clamp(Math.round(H / 7), 12, 26) : 0;
      var ends = s.id === 'bal' ? 20 : 10;      // Balance: room for L and R
      len = s.upright ? H - capH - 4 : W - 2 * ends;  // the track's length
      var at0 = s.upright ? capH / 2 + 2 : ends;      // where it starts
      function pos(x) {                         // value -> distance along the track
        return (clamp(x, r.lo, r.hi) - r.lo) / (r.hi - r.lo) * len;
      }
      f = v === null ? null : (v === -Infinity ? 0 : pos(v));
      var zero = pos(0);
      if (s.upright) {
        var tx = Math.round(W / 2), tw = 8;
        // the scale, every 10 dB, labels where there's room
        var every = 10;
        while (len / ((r.hi - r.lo) / every) < 14 && every < 100) {
          every = every === 10 ? 20 : every === 20 ? 50 : 100;
        }
        c.textBaseline = 'middle';
        for (k = r.lo; k <= r.hi; k += 10) {
          p = Math.round(at0 + len - pos(k)) + 0.5;
          c.strokeStyle = k === 0 ? '#7888a3' : '#47526a';
          c.beginPath();
          c.moveTo(tx - 22, p);
          c.lineTo(tx - 10, p);
          c.moveTo(tx + 10, p);
          c.lineTo(tx + 22, p);
          c.stroke();
          if (k % every === 0) {
            c.fillStyle = k === 0 ? '#bfcde1' : '#7888a3';
            c.textAlign = 'right';
            c.fillText(k > 0 ? '+' + k : String(k), tx - 26, p);
          }
        }
        c.fillStyle = d ? '#0a0c19' : '#121524';
        c.fillRect(tx - tw / 2, at0, tw, len);
        if (f !== null) {
          // from 0 dB to the value, in amber
          c.fillStyle = AMBER;
          var a = Math.min(f, zero), b = Math.max(f, zero);
          c.fillRect(tx - tw / 2 + 2, at0 + len - b, tw - 4, Math.max(1, b - a));
          // the cap
          var capW = Math.min(64, W - 12), cy = at0 + len - f;
          c.fillStyle = d ? '#31384c' : '#4c576f';
          c.fillRect(tx - capW / 2, cy - capH / 2, capW, capH);
          c.fillStyle = d ? '#3e485d' : '#5c6b85';
          c.fillRect(tx - capW / 2, cy - capH / 2, capW, 3);
          c.fillStyle = '#ffffff';
          c.fillRect(tx - capW / 2 + 4, Math.round(cy) - 1, capW - 8, 2);
        }
      } else {
        var ty = Math.round(H / 2), th = 8;
        c.fillStyle = '#7888a3';
        c.textBaseline = 'middle';
        c.textAlign = 'center';
        if (s.id === 'bal') {
          c.fillText('L', 8, ty);
          c.fillText('R', W - 8, ty);
        }
        c.strokeStyle = '#7888a3';
        c.beginPath();
        c.moveTo(Math.round(at0 + zero) + 0.5, ty - Math.min(12, H / 2));
        c.lineTo(Math.round(at0 + zero) + 0.5, ty + Math.min(12, H / 2));
        c.stroke();
        c.fillStyle = d ? '#0a0c19' : '#121524';
        c.fillRect(at0, ty - th / 2, len, th);
        if (f !== null) {
          c.fillStyle = AMBER;
          var a2 = Math.min(f, zero), b2 = Math.max(f, zero);
          c.fillRect(at0 + a2, ty - th / 2 + 2, Math.max(1, b2 - a2), th - 4);
          var kw = 14, kh = Math.min(30, H - 4);
          c.fillStyle = d ? '#31384c' : '#4c576f';
          c.fillRect(at0 + f - kw / 2, ty - kh / 2, kw, kh);
          c.fillStyle = '#ffffff';
          c.fillRect(Math.round(at0 + f) - 1, ty - kh / 2 + 4, 2, kh - 8);
        }
      }
    }

    // ----- the switches -----

    // Phase Left, Phase Right, Swap L/R: one button each, lit when on.
    function makeSwitch(id) {
      var b = { id: id };
      b.root = el('div', 'btn gain-switch', rootEl);
      b.label = el('div', 'gain-switch-label', b.root);
      b.value = el('div', 'gain-switch-value', b.root);
      opts.bindPointer(b.root, function () {
        var item;
        return {
          start: function () {
            item = view.found[id];
            b.root.className += ' pressed';
          },
          move: function () {},
          end: function () {
            b.root.className = b.root.className.replace(/ pressed/g, '');
            if (item) {
              // A turn sets it from one to the other, whatever a press does.
              opts.turn(item, isOn(item.value) ? -1 : 1);
            }
          }
        };
      });
      return b;
    }

    // Make Mono: Stereo | Mono, the one in use lit.
    function makeMonoSwitch() {
      var m = { id: 'mono', halves: [] };
      m.root = el('div', 'gain-mono', rootEl);
      m.label = el('div', 'gain-mono-label', m.root);
      setText(m.label, 'Make Mono');
      function half(mono, text) {
        var h = el('div', 'btn gain-mono-half', m.root);
        setText(h, text);
        opts.bindPointer(h, function () {
          var item;
          return {
            start: function () {
              item = view.found.mono;
              h.className += ' pressed';
            },
            move: function () {},
            end: function () {
              h.className = h.className.replace(/ pressed/g, '');
              if (item && isMono(item.value) !== mono) {
                opts.turn(item, mono ? 1 : -1);
              }
            }
          };
        });
        m.halves.push(h);
      }
      half(false, 'Stereo');
      half(true, 'Mono');
      return m;
    }

    var fader = makeSlider('gain', true);
    var balance = makeSlider('bal', false);
    var switches = [makeSwitch('phl'), makeSwitch('phr'), makeSwitch('swap')];
    var mono = makeMonoSwitch();

    function drawSwitches() {
      var k, b, item, on, role;
      for (k = 0; k < switches.length; k++) {
        b = switches[k];
        item = view.found[b.id];
        role = roleOf(b.id);
        on = item ? isOn(item.value) : null;
        setText(b.label, b.narrow ? role.short : role.label);
        setText(b.value, !item ? '–' : on === null ? '–' :
          b.id === 'swap' ? (on ? 'Swapped' : 'Normal') : (on ? 'Inverted' : 'Normal'));
        b.root.className = 'btn gain-switch' + (on ? ' on' : '') + (item ? '' : ' off') +
          (b.root.className.indexOf(' pressed') >= 0 ? ' pressed' : '');
        b.root.style.display = item ? 'block' : 'none';
      }
      item = view.found.mono;
      on = item ? isMono(item.value) : null;
      mono.root.style.display = item ? 'block' : 'none';
      for (k = 0; k < 2; k++) {
        var lit = on !== null && (k === 1) === on;
        var h = mono.halves[k];
        h.className = 'btn gain-mono-half' + (lit ? ' on' : '') +
          (h.className.indexOf(' pressed') >= 0 ? ' pressed' : '');
      }
      // Mono, as Logic shows it, when it's not plain Mono ("L+R", say)
      setText(mono.halves[1], on && item.value && !/^mono$/i.test(item.value) ? item.value : 'Mono');
    }

    function draw() {
      drawSlider(fader);
      drawSlider(balance);
      balance.root.style.display = view.found.bal ? 'block' : 'none';
      drawSwitches();
    }

    // ----- life cycle -----

    // items: the plug-in's settings (display.readPlugin), or null to close.
    function show(items) {
      if (!items) {
        if (view.open) {
          view.open = false;
          rootEl.style.display = 'none';
          stopSeek();
        }
        return;
      }
      if (!view.open) {
        view.open = true;
        rootEl.style.display = 'block';
        view.sig = '';
      }
      var sig = '';
      for (var k = 0; k < items.length; k++) {
        sig += items[k].u + '.' + items[k].ch + '=' + items[k].label + ':' + items[k].value + '|';
      }
      if (sig !== view.sig) {
        view.sig = sig;
        view.found = match(items);
        draw();
        if (view.seek) {
          seekStep();         // the value moved: the next step at once
        }
      }
    }

    // width, height: the area the view covers; top: where it starts in the parent
    function layout(width, height, top) {
      var p = 6, g = 6;
      view.compact = height < 240;        // a phone, or a phone sideways
      view.tiny = height < 150 && width >= 420;   // a phone sideways: two rows
      fader.upright = !view.tiny;
      place(rootEl, 0, top || 0, width, height);
      if (view.tiny) {
        layoutTiny(width, height, p, g);
        return;
      }
      // the fader on the left, the rest on the right
      var faderW = clamp(Math.round(width * (width > height ? 0.3 : 0.36)), 96, 220);
      var areaX = p + faderW + g, areaW = width - areaX - p, areaH = height - 2 * p;
      layoutSlider(fader, p, p, faderW, areaH);
      var balH = view.compact ? 50 : clamp(Math.round(areaH * 0.3), 60, 96);
      layoutSlider(balance, areaX, p, areaW, balH);
      // the switches under Balance: in a row, two columns or one
      var y0 = p + balH + g, restH = height - p - y0;
      var cols = areaW >= 4 * 76 + 3 * g && restH < 110 ? 4 :
        areaW >= 300 || (restH - 3 * g) / 4 < 50 ? 2 : 1;
      placeSwitches(areaX, y0, areaW, restH, cols, g);
    }

    // Gain and Balance side by side, the switches in a row under them.
    function layoutTiny(width, height, p, g) {
      var rowH = Math.floor((height - 2 * p - g) / 2), half = Math.floor((width - 2 * p - g) / 2);
      layoutSlider(fader, p, p, half, rowH);
      layoutSlider(balance, p + half + g, p, width - 2 * p - g - half, rowH);
      placeSwitches(p, p + rowH + g, width - 2 * p, height - 2 * p - g - rowH, 4, g);
    }

    function placeSwitches(areaX, y0, areaW, restH, cols, g) {
      var k;
      var rows = 4 / cols;
      var bw = Math.floor((areaW - (cols - 1) * g) / cols);
      var bh = Math.min(cols === 1 ? 80 : 110, Math.floor((restH - (rows - 1) * g) / rows));
      var small = bh < 50;                // the name alone, lit when on
      var cells = switches.concat([mono]);
      var labelH = 16, valueH = 20;
      for (k = 0; k < cells.length; k++) {
        var x = areaX + (k % cols) * (bw + g), y = y0 + Math.floor(k / cols) * (bh + g);
        place(cells[k].root, x, y, bw, bh);
        if (cells[k] === mono) {
          var labelAt = small ? 0 : labelH + 3;
          var halfH = Math.max(18, bh - labelAt);
          mono.label.style.display = small ? 'none' : 'block';
          place(mono.label, 0, 1, bw, labelH);
          mono.label.style.lineHeight = labelH + 'px';
          var hw = Math.floor((bw - 2) / 2);
          if (bw < 100 && halfH >= 44) {
            // narrow: Stereo over Mono
            hw = Math.floor((halfH - 2) / 2);
            place(mono.halves[0], 0, labelAt, bw, hw);
            place(mono.halves[1], 0, labelAt + halfH - hw, bw, hw);
            mono.halves[0].style.lineHeight = mono.halves[1].style.lineHeight = (hw - 2) + 'px';
          } else {
            place(mono.halves[0], 0, labelAt, hw, halfH);
            place(mono.halves[1], bw - hw, labelAt, hw, halfH);
            mono.halves[0].style.lineHeight = mono.halves[1].style.lineHeight = (halfH - 2) + 'px';
          }
        } else {
          cells[k].narrow = bw < 96;
          var top0 = small ? Math.round((bh - 2 - labelH) / 2) :
            Math.max(2, Math.round((bh - labelH - valueH - 2) / 2));
          place(cells[k].label, 0, top0, bw, labelH);
          place(cells[k].value, 0, top0 + labelH + 2, bw, valueH);
          cells[k].value.style.display = small ? 'none' : 'block';
          cells[k].label.style.lineHeight = labelH + 'px';
          cells[k].value.style.lineHeight = valueH + 'px';
        }
      }
      rootEl.className = 'gain' + (view.compact ? ' compact' : '');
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

  var api = {
    createGainView: createGainView,
    isGain: isGain,
    looksLikeGain: looksLikeGain,
    match: match,
    parseValue: parseValue,
    isOn: isOn,
    isMono: isMono,
    tidy: tidy,
    range: range,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.gain = api;
    root.LR.createGainView = createGainView;
  }
}(this));
