/*
 * The Sends view's panel: a knob for each send of the selected
 * track, with its bus and level. Tapping the bus opens a list to pick another
 * (sendpicker.js), and so does "Add send".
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
  var NAME_H = 26;
  var BIGGEST = 116;        // px, a knob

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
      var k = { root: host.el('div', 'send-knob', root), bus: '', off: false, touched: false, until: 0, exact: null };
      k.name = host.el('div', 'send-bus', k.root);
      k.vpot = host.el('div', 'vpot', k.root);
      k.pointer = host.el('div', 'pointer', k.vpot);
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
            k.vpot.className = 'vpot pressed';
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
            k.vpot.className = 'vpot';
            message({ t: 'touch', down: false });
          }
        };
      }

      host.bindPointer(k.vpot, drag);
      host.bindPointer(k.value, drag);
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
        picker.open(i, knobs[i].bus, host.trackName());
      }
    }

    for (var n = 0; n < COUNT; n++) {
      knobs.push(makeKnob(n));
    }

    // "Add send": the first free one.
    var add = { root: host.el('div', 'send-knob send-add', root) };
    add.name = host.el('div', 'send-add-space', add.root);
    add.vpot = host.el('div', 'vpot', add.root);
    add.value = host.el('div', 'send-level', add.root);
    host.setText(add.vpot, '+');
    host.setText(add.value, 'Add send');
    host.bindPointer(add.root, tap(function () {
      var i = freeSend();
      if (i >= 0) {
        pick(i);
      }
    }));

    // The track the bus goes to, if Logic has told (see the bridge's inputs.py).
    function busLabel(bus) {
      var m = /^Bus (\d+)$/.exec(bus);
      var tracks = m && host.inputs()[m[1]];
      return tracks && tracks.length ? tracks[0] + (tracks.length > 1 ? ' +' + (tracks.length - 1) : '') : bus;
    }

    function freeSend() {
      for (var i = 0; i < COUNT; i++) {
        if (!knobs[i].bus) {
          return i;
        }
      }
      return -1;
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
      var v = host.fader(i);
      k.pointer.style.display = v === null ? 'none' : 'block';
      if (v !== null) {
        host.setTransform(k.pointer, 'rotate(' + Math.round(-135 + Math.min(v, FULL) / FULL * 270) + 'deg)');
      }
      host.setText(k.value, v === null ? '' : k.exact || levelText(v));
    }

    function layoutKnobs() {
      var used = [], i;
      for (i = 0; i < COUNT; i++) {
        var there = knobs[i].bus || walk.target(i);
        knobs[i].root.style.display = there ? 'block' : 'none';
        if (there) {
          used.push(knobs[i]);
        }
      }
      var canAdd = known && !walk.busy() && freeSend() >= 0;
      add.root.style.display = canAdd ? 'block' : 'none';
      if (canAdd) {
        used.push(add);
      }
      if (!used.length) {
        return;
      }
      var top = size.h > 150 ? HEAD_H : 0;
      title.style.display = top ? 'block' : 'none';
      var h = size.h - top, cols = 1, best = 0, c;
      for (c = 1; c <= used.length; c++) {        // the columns that leave the biggest knobs
        var fits = Math.min(BIGGEST, size.w / c - 12, h / Math.ceil(used.length / c) - NAME_H - 28);
        if (fits > best - 16) {                   // or about as big, in fewer rows
          best = fits;
          cols = c;
        }
      }
      var knob = Math.max(24, best);
      var cellW = Math.min(size.w / cols, knob + 56);
      var cellH = Math.min(h / Math.ceil(used.length / cols), knob + 80);
      for (i = 0; i < used.length; i++) {
        var k = used[i];
        host.place(k.root, (i % cols) * cellW + 2, top + Math.floor(i / cols) * cellH, cellW - 4, cellH);
        var y = (cellH - knob - NAME_H - 24) / 2;
        var nameW = Math.min(cellW - 6, 96);
        k.name.style.fontSize = k.value.style.fontSize = cellW < 72 ? '11px' : '';
        host.place(k.name, (cellW - 4 - nameW) / 2, y, nameW, NAME_H);
        host.place(k.vpot, (cellW - 4 - knob) / 2, y + NAME_H + 4, knob, knob);
        k.vpot.style.lineHeight = (knob - 4) + 'px';
        host.place(k.value, 0, y + NAME_H + 6 + knob, cellW - 4, 18);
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
        knobs[i].root.className = 'send-knob' + (buses[i].off ? ' off' : '');
        host.setText(knobs[i].name, busLabel(buses[i].bus));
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
