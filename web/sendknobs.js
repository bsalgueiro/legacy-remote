/*
 * The Sends view's panel: a knob for each send of the selected track, with its
 * level and, under it, its bus. Tapping the bus opens a pop-up to pick another
 * (sendpicker.js), and so does "Add Send". On big screens the knobs go down in
 * columns, on small ones across in rows.
 *
 * Logic's "All Sends" layout (it shows "DL") puts the sends' buses on the
 * displays, and their levels on the faders of the first eight strips. So a knob
 * here moves one of those faders; the messages say so ("sends": true), and the
 * bridge drops them if Logic has left the layout meanwhile. ES5 only.
 */
(function () {
  'use strict';

  var display = window.LR.display;
  var COUNT = 8;
  var FULL = 14900;         // the fader position of Logic's maximum, +6 dB
  var TRAVEL = 260;         // px to drag from silence to the maximum
  var SEND_INTERVAL = 30;   // ms between messages while dragging
  var EXACT_WAIT = 1000;    // ms after letting go in which Logic's own reading still counts
  var HEAD_H = 28;
  var BUS_H = 22;           // the bus's dropdown, under the knob
  var LEVEL_H = 16;
  var KNOB_BIG = 64;        // px, a knob on a big screen
  var KNOB_SMALL = 38;      // on a small one, at most
  var SLOTS = 4;            // sends always shown, a placeholder where there's none
  var BIG_W = 600;          // px of panel from which a screen counts as big

  /*
   * host: el, place, setText, bindPointer, send, setTransform as in sends.js;
   * lcd(): Logic's displays; trackName(); fader(i): the position Logic sent for
   * strip i, or null; setFader(i, v); touched(i, on): don't follow Logic meanwhile; db(v): a position in dB.
   */
  function createSendKnobs(host, parent) {
    var walkText = '';      // what's happening to a send, for the title
    var root = host.el('div', 'plugins send-knobs', parent);
    var title = host.el('div', 'plugins-title', root);
    var knobs = [];
    var shown = false;
    var known = false;      // Logic has said which sends there are
    var track = null;
    var size = { w: 0, h: 0 };

    function now() {
      return new Date().getTime();
    }

    function makeKnob(i) {
      var k = { index: i, root: host.el('div', 'send-knob', root), bus: '', off: false, touched: false, until: 0, exact: null };
      k.name = host.el('div', 'send-bus', k.root);
      k.vpot = host.el('div', 'vpot', k.root);
      // As the pan knobs: a ring (drawn on a canvas) round a grey face; a browser without a
      // canvas keeps the plain knob.
      var canvas = document.createElement('canvas');
      k.cls = 'vpot';
      if (canvas.getContext) {
        k.ring = canvas;
        canvas.className = 'vpot-ring';
        k.vpot.appendChild(canvas);
        k.face = host.el('div', 'vpot-face', k.vpot);
        k.cls = 'vpot ringed';
        k.vpot.className = k.cls;
      }
      k.pointer = host.el('div', 'pointer', k.vpot);
      // shown while there's no send here: a + of two bars (a "+" in a font sits off centre)
      k.plus = host.el('div', 'send-plus', k.vpot);
      k.plusH = host.el('div', 'send-plus-bar', k.plus);
      k.plusV = host.el('div', 'send-plus-bar', k.plus);
      k.value = host.el('div', 'send-level', k.root);
      var startY, startValue, lastSent = 0, timer = null;

      function message(extra) {
        extra.u = 0;
        extra.ch = i;
        extra.sends = true;
        host.send(extra);
      }

      function flush() {
        clearTimeout(timer);
        timer = null;
        lastSent = now();
        message({ t: 'fader', v: host.fader(i) });
      }

      function drag() {
        return {
          start: function (x, y) {
            startY = y;
            startValue = host.fader(i);
            k.touched = true;
            host.touched(i, true);
            k.vpot.className = k.cls + ' pressed';
            message({ t: 'touch', down: true });
          },
          move: function (x, y) {
            if (!shown || startValue === null) {
              return;
            }
            var v = Math.min(startValue, FULL) + (startY - y) / TRAVEL * FULL;
            v = Math.round(Math.max(0, Math.min(FULL, v)));
            if (v === host.fader(i)) {
              return;
            }
            host.setFader(i, v);
            k.exact = null;
            renderKnob(i);
            var wait = SEND_INTERVAL - (now() - lastSent);
            if (wait <= 0) {
              flush();
            } else if (!timer) {
              timer = setTimeout(flush, wait);
            }
          },
          end: function () {
            if (timer) {
              flush();
            }
            k.touched = false;
            host.touched(i, false);
            k.until = now() + EXACT_WAIT;
            k.vpot.className = k.cls;
            message({ t: 'touch', down: false });
          }
        };
      }

      // An empty one is a placeholder: a tap anywhere on it picks a bus
      function dragOrPick() {
        return empty(i) ? tap(function () { pick(i); })() : drag();
      }
      host.bindPointer(k.vpot, dragOrPick);
      host.bindPointer(k.value, dragOrPick);
      host.bindPointer(k.name, tap(function () { pick(i); }));
      return k;
    }

    function tap(action) {
      return function () {
        return { start: action, move: function () {}, end: function () {} };
      };
    }

    function pick(i) {
      if (!walk.busy()) {
        walkText = '';
        // The pop-up drops down from the bus
        var r = knobs[i].root, e = knobs[i].name;
        picker.open(i, knobs[i].bus, {
          x: r.offsetLeft + e.offsetLeft, y: r.offsetTop + e.offsetTop, w: e.offsetWidth, h: e.offsetHeight
        });
      }
    }

    for (var n = 0; n < COUNT; n++) {
      knobs.push(makeKnob(n));
    }

    // The track the bus goes to, if Logic has told (see the bridge's inputs.py).
    function busLabel(bus) {
      var m = /^Bus (\d+)$/.exec(bus);
      var tracks = m && host.inputs()[m[1]];
      return tracks && tracks.length ? tracks[0] + (tracks.length > 1 ? ' +' + (tracks.length - 1) : '') : bus;
    }

    // No send here, and none on its way
    function empty(i) {
      return !knobs[i].bus && !walk.target(i);
    }

    var walk = window.LR.createSendWalk({
      send: host.send,
      lcd: host.lcd,
      changed: function (text) {
        walkText = text;
        layoutKnobs();
        update();
      }
    });
    var picker = window.LR.createSendPicker(host, root, busLabel, function (i, bus) {
      walk.start(i, bus);
    });
    root.style.display = 'none';

    function levelText(v) {
      var db = host.db(v);
      if (db === -Infinity) {
        return '-∞ dB';
      }
      // Read from a measured scale: no decimals where it isn't that exact.
      var text = db < -10 ? String(Math.round(db)) : db.toFixed(1);
      return (db >= 0.05 ? '+' : '') + text.replace(/^-0\.0$/, '0.0') + ' dB';
    }

    function renderKnob(i) {
      var k = knobs[i];
      var v = empty(i) ? null : host.fader(i);
      k.pointer.style.display = v === null ? 'none' : 'block';
      k.plus.style.display = empty(i) ? 'block' : 'none';
      var angle = v === null ? null : Math.round(-135 + Math.min(v, FULL) / FULL * 270);
      if (v !== null) {
        host.setTransform(k.pointer, 'rotate(' + angle + 'deg)');
      }
      drawRing(k, angle);
      host.setText(k.value, v === null ? '' : k.exact || levelText(v));
    }

    // The ring: dark with a gap at the bottom, blue from the start to the level (angle,
    // degrees from the top; null: none), grey while the send is off.
    function drawRing(k, angle) {
      if (!k.ring || !k.ringSize) {
        return;
      }
      var off = / off/.test(k.root.className);
      var dark = document.documentElement.className === 'dark';
      var key = angle + (off ? 'o' : '') + (dark ? 'd' : '') + k.ringSize;
      if (k.drawn === key) {
        return;
      }
      k.drawn = key;
      var ratio = window.devicePixelRatio || 1;
      var size = k.ringSize, w = k.ringW;
      var c = k.ring.getContext('2d');
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, size, size);
      var mid = size / 2, r = size / 2 - w / 2;
      var top = -Math.PI / 2, deg = Math.PI / 180;
      c.lineWidth = w;
      c.strokeStyle = dark ? '#3a3a3a' : '#1c1c1c';
      c.beginPath();
      c.arc(mid, mid, r, top - 135 * deg, top + 135 * deg, false);
      c.stroke();
      if (angle === null || angle <= -135) {
        return;
      }
      c.strokeStyle = off ? '#8c8c8c' : '#3d9bf0';
      c.beginPath();
      c.arc(mid, mid, r, top - 135 * deg, top + angle * deg, false);
      c.stroke();
    }

    function layoutKnobs() {
      // Sends 1 to 4 always (in their places, as in Logic), more up to the last there is,
      // and one more where those are all taken, so there's always one to add.
      var used = [], i, last = -1, full = true;
      for (i = 0; i < COUNT; i++) {
        if (!empty(i)) {
          last = i;
        }
      }
      var slots = known ? Math.max(SLOTS, last + 1) : 0;
      for (i = 0; i < slots; i++) {
        full = full && !empty(i);
      }
      if (known && full && slots < COUNT && !walk.busy()) {
        slots++;
      }
      for (i = 0; i < COUNT; i++) {
        knobs[i].root.style.display = i < slots ? 'block' : 'none';
        if (i < slots) {
          used.push(knobs[i]);
        }
      }
      if (!used.length) {
        return;
      }
      var top = size.h > 150 ? HEAD_H : 0;
      title.style.display = top ? 'block' : 'none';
      var h = size.h - top - 4, w = size.w - 8, n = used.length;
      var big = size.w >= BIG_W;
      var knob = big ? KNOB_BIG : KNOB_SMALL;
      var busH = big ? BUS_H + 4 : BUS_H, levelH = big ? LEVEL_H + 2 : LEVEL_H;
      var extra = 4 + levelH + 4 + busH + 10;          // under the knob: level, then bus
      var cellW = big ? knob + 52 : Math.max(64, Math.min(92, w / Math.min(n, 4)));
      // Across a row, then the next row; smaller knobs where the rows don't fit
      var cols = Math.max(1, Math.floor(w / cellW));
      var rows = Math.ceil(n / cols);
      knob = Math.max(24, Math.min(knob, Math.floor(h / rows) - extra));
      if (!big) {
        cellW = w / cols;
      }
      var cellH = knob + extra;
      cellW = Math.min(cellW, big ? knob + 52 : 104);
      for (i = 0; i < n; i++) {
        var k = used[i];
        var col = i % cols, row = Math.floor(i / cols);      // in reading order
        host.place(k.root, 4 + col * cellW, top + 4 + row * cellH, cellW, cellH);
        host.place(k.vpot, (cellW - knob) / 2, 0, knob, knob);
        if (k.ring && k.ringSize !== knob) {
          var ratio = window.devicePixelRatio || 1;
          var ringW = Math.max(3, Math.round(knob / 7));
          k.ringSize = knob;
          k.ringW = ringW;
          k.ring.width = Math.round(knob * ratio);
          k.ring.height = Math.round(knob * ratio);
          host.place(k.ring, 0, 0, knob, knob);
          var inset = ringW - 1;      // the face meets the ring, no gap
          host.place(k.face, inset, inset, knob - 2 * inset, knob - 2 * inset);
          k.pointer.style.top = inset + 'px';
          k.pointer.style.height = (knob / 2 - inset) + 'px';
          k.drawn = null;
          renderKnob(k.index);
        }
        // In whole pixels, the same odd or even as the inside of the ring, so it's exactly centred
        var inner = knob - 4, bar = inner % 2 ? 3 : 2;            // the ring's border is 2px
        var cross = Math.round(inner * 0.36);
        cross += (inner - cross) % 2;
        var at = (inner - cross) / 2, mid = (cross - bar) / 2;
        host.place(k.plus, at, at, cross, cross);
        host.place(k.plusH, 0, mid, cross, bar);
        host.place(k.plusV, mid, 0, bar, cross);
        host.place(k.value, 0, knob + 4, cellW, levelH);
        k.value.style.lineHeight = levelH + 'px';
        var busW = cellW - 8;
        host.place(k.name, 4, knob + 4 + levelH + 4, busW, busH);
        k.name.style.lineHeight = busH + 'px';
        k.value.style.fontSize = k.name.style.fontSize = big ? '13px' : cellW < 80 ? '11px' : '';
      }
    }

    function update() {
      if (!shown) {
        return;
      }
      var name = host.trackName();
      if (name !== track) {       // another track: what was being done was for the last one
        track = name;
        walkText = '';
        picker.close();
        walk.stop();
      }
      host.setText(title, (name ? name + ' · ' : '') + 'Sends' + (walkText ? ' · ' + walkText : ''));
      walk.look();
      var lcd = host.lcd();
      var buses = display.sendBuses(lcd);
      var changed = false, i;
      for (i = 0; buses && i < COUNT; i++) {
        var going = walk.target(i);
        if (going !== null || buses[i].bus === null) {
          if (going !== null) {
            knobs[i].root.className = 'send-knob walking';
            host.setText(knobs[i].name, busLabel(going === '--' ? knobs[i].bus : going));
          }
          continue;                // on its way to another bus, or blinking
        }
        if (buses[i].bus !== knobs[i].bus) {
          knobs[i].bus = buses[i].bus;
          knobs[i].exact = null;
          changed = true;
        }
        knobs[i].root.className = 'send-knob' + (!buses[i].bus ? ' empty' : buses[i].off ? ' off' : '');
        host.setText(knobs[i].name, buses[i].bus ? busLabel(buses[i].bus) : 'No Send');
      }
      if (buses && !known) {
        known = changed = true;
      }
      if (changed) {
        layoutKnobs();
      }
      for (i = 0; i < COUNT; i++) {
        var k = knobs[i];
        if (k.touched || now() < k.until) {
          k.exact = display.sendLevelAt(lcd[0], i) || k.exact;
        }
        renderKnob(i);
      }
    }

    return {
      show: function (on) {
        if (on === shown) {
          return;
        }
        shown = on;
        known = false;
        picker.close();
        walk.stop();
        for (var i = 0; i < COUNT; i++) {
          knobs[i].bus = '';
          knobs[i].exact = null;
        }
        root.style.display = on ? 'block' : 'none';
        layoutKnobs();
        update();
      },

      update: update,

      // Logic sent strip i's fader.
      faderMoved: function (i) {
        if (shown && i < COUNT) {
          if (!knobs[i].touched && now() >= knobs[i].until) {
            knobs[i].exact = null;
          }
          renderKnob(i);
        }
      },

      layout: function (x, y, w, h) {
        host.place(root, x, y, w, h);
        host.place(title, 10, 0, w - 20, HEAD_H);
        title.style.lineHeight = HEAD_H + 'px';
        picker.layout(w, h);
        size.w = w;
        size.h = h;
        layoutKnobs();
        update();
      }
    };
  }

  window.LR.createSendKnobs = createSendKnobs;
}());
