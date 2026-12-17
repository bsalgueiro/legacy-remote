/* Legacy Remote: the timeline. A tap on the bar position in the top bar opens a ruler over
 * the top of the strips: the bars and beats around the playhead, with a line in the middle.
 * Drag or flick the ruler to another bar, or tap a bar, and the playhead goes there.
 *
 * Mackie Control has no "go to bar": the ruler turns the jog wheel and watches the bar
 * position Logic shows until it gets there, as the Sends picker does for a bus. How far a
 * tick of the jog wheel moves isn't known (it may follow Logic's settings), so it learns it
 * from what Logic shows. Logic doesn't tell a controller the time signature or where the
 * song ends: the ruler shows bars from 1 on, with four beats each.
 *
 * It works only while the position shows bars and beats, not SMPTE time.
 *
 * Old-browser safe (ES5).
 */
(function (root) {
  'use strict';

  var BEATS = 4;            // beats drawn a bar (Logic doesn't say)
  var BAR_PX = 120;         // a bar's width, on a big screen...
  var BAR_PX_SMALL = 76;    // ...and on a phone
  var HEIGHT = 84;          // the ruler's height, on a big screen...
  var HEIGHT_SMALL = 60;    // ...and on a phone
  var FOLLOW_WAIT = 1500;   // ms after a touch before the ruler follows the playhead again
  var STEP_WAIT = 300;      // ms for Logic to show the new position after a jog
  var BURST = 4;            // jog messages at once, at most
  var SETTLE = 60;          // ms the position must stay the same before it's read
  var SEEK_MAX = 20000;     // ms at most to get to a bar
  var STILL_MAX = 4;        // jogs in a row that move nothing: give up
  var FRICTION = 0.93;      // a flick's speed kept each frame
  var FRAME = 16;           // ms

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function now() {
    return new Date().getTime();
  }

  // "17. 2. 3.120" (bar, beat, division, tick) -> { bar, beat, div, tick }, or null when the
  // display shows SMPTE time ("01.00.05.12": minutes and seconds start at 0, beats at 1).
  function parse(text) {
    var parts = String(text || '').replace(/\s+/g, '').split('.');
    if (parts.length !== 4) {
      return null;
    }
    var n = [];
    for (var i = 0; i < 4; i++) {
      if (!/^\d+$/.test(parts[i])) {
        return null;
      }
      n.push(parseInt(parts[i], 10));
    }
    if (n[0] < 1 || n[1] < 1 || n[1] > 32 || n[2] < 1 || n[2] > 16) {
      return null;
    }
    return { bar: n[0], beat: n[1], div: n[2], tick: n[3] };
  }

  // A position as bars from the start of bar 1: 17.25 is beat 2 of bar 17 (four beats,
  // four divisions a beat, 240 ticks a division: Logic's usual).
  function barsOf(p) {
    return p.bar + ((p.beat - 1) + ((p.div - 1) + Math.min(p.tick, 239) / 240) / 4) / BEATS;
  }

  /*
   * host: el, place, setText, bindPointer, send(msg), playing(): Logic is playing,
   * smpte(): Logic lights SMPTE (the position shows time, not bars),
   * area(): { top, h, w } where the strips are.
   */
  function createTimeline(host, display) {
    var shade = host.el('div', 'timeline-shade', document.body);
    var box = host.el('div', 'timeline', document.body);
    var cv = host.el('canvas', 'timeline-ruler', box);
    var ctx = cv.getContext ? cv.getContext('2d') : null;
    var note = host.el('div', 'timeline-note', box);
    var ratio = window.devicePixelRatio || 1;
    var open = false;
    var W = 0, H = 0, barPx = BAR_PX;
    var pos = null;           // where the playhead is, in bars (barsOf), or null if not known
    var view = 1;             // the bar under the middle line
    var touchedAt = 0;
    var dragging = false;
    var speed = 0;            // a flick: bars a frame
    var flickTimer = null;
    var seek = null;          // going to a bar: { bar, since, timer, sent, from, still }
    var perBar = 16;          // jog ticks a bar (learnt)
    var noteText = '';

    shade.style.display = box.style.display = 'none';

    // What the display shows, or null when it isn't bars and beats.
    function read() {
      return host.smpte() ? null : parse(display.firstChild ? display.firstChild.nodeValue : '');
    }

    function setNote(text) {
      if (text !== noteText) {
        noteText = text;
        host.setText(note, text);
        note.style.display = text ? 'block' : 'none';
      }
    }

    function draw() {
      if (!ctx || !open) {
        return;
      }
      var c = ctx;
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, W, H);
      var mid = Math.round(W / 2);
      var left = view - mid / barPx, right = view + (W - mid) / barPx;
      // before bar 1: nothing there
      if (left < 1) {
        c.fillStyle = 'rgba(0,0,0,0.35)';
        c.fillRect(0, 0, Math.round(mid + (1 - view) * barPx), H);
      }
      var small = H < HEIGHT;
      c.font = (small ? 13 : 16) + 'px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.textBaseline = 'top';
      c.textAlign = 'left';
      var lineY = Math.round(H * 0.45);
      c.fillStyle = '#3a3a3a';
      c.fillRect(0, lineY, W, 1);
      for (var b = Math.max(1, Math.floor(left)); b <= Math.ceil(right); b++) {
        var x = Math.round(mid + (b - view) * barPx) + 0.5;
        c.fillStyle = '#8a8a8a';
        c.fillRect(x - 0.5, 6, 1, H - 6);
        c.fillStyle = '#d8d8d8';
        c.fillText(String(b), x + 5, small ? 6 : 8);
        c.fillStyle = '#6a6a6a';
        for (var k = 1; k < BEATS; k++) {
          var bx = Math.round(x + k * barPx / BEATS);
          c.fillRect(bx - 0.5, H - (small ? 10 : 14), 1, small ? 10 : 14);
        }
      }
      // where the playhead is (white), when it isn't under the middle line
      if (pos !== null) {
        var px = Math.round(mid + (pos - view) * barPx) + 0.5;
        if (px > -2 && px < W + 2) {
          c.fillStyle = '#ffffff';
          c.fillRect(px - 1, 0, 2, H);
        }
      }
      // the middle line: where the playhead goes (amber while it's on its way)
      c.fillStyle = seek ? '#f0a030' : '#ffffff';
      c.fillRect(mid - 1, 0, 2, H);
      c.beginPath();
      c.moveTo(mid - 7, 0);
      c.lineTo(mid + 7, 0);
      c.lineTo(mid, 8);
      c.closePath();
      c.fill();
    }

    // ----- going to a bar: the jog wheel, until Logic shows that bar -----

    function stopSeek(text) {
      if (seek) {
        clearTimeout(seek.timer);
        seek = null;
      }
      setNote(text || '');
      draw();
    }

    function goTo(bar) {
      stopSeek();
      if (pos === null) {
        return;
      }
      bar = Math.max(1, bar);
      seek = { bar: bar, since: now(), timer: null, sent: 0, from: pos, still: 0 };
      setNote('Going to bar ' + bar + '…');
      seekStep();
    }

    function seekStep() {
      if (!seek) {
        return;
      }
      clearTimeout(seek.timer);
      var p = read();
      if (!p) {
        stopSeek('Show the position in bars and beats to use the timeline.');
        return;
      }
      var at = barsOf(p);
      // learn how far a tick goes, from the last jog (not while playing: the song moves too)
      if (seek.sent && !host.playing()) {
        var moved = at - seek.from;
        if (Math.abs(moved) > 1e-6) {
          seek.still = 0;
          if (Math.abs(seek.sent) >= 4) {
            perBar = clamp(Math.abs(seek.sent / moved), 1, 960);
          }
        } else if (++seek.still >= STILL_MAX) {
          stopSeek('Logic didn’t move the playhead.');
          return;
        }
      }
      var there = p.bar === seek.bar && (host.playing() || (p.beat === 1 && p.div === 1));
      if (there || now() - seek.since > SEEK_MAX) {
        stopSeek(there ? '' : 'Couldn’t get to bar ' + seek.bar + '.');
        return;
      }
      var need = (seek.bar - at) * perBar;
      var n = Math.round(need);
      if (!n) {
        n = need > 0 ? 1 : -1;
      }
      // a jog message turns 15 ticks at most: far away, a few at once
      n = clamp(n, -15 * BURST, 15 * BURST);
      seek.from = at;
      seek.sent = n;
      for (var left = n; left; ) {
        var d = clamp(left, -15, 15);
        host.send({ t: 'jog', d: d });
        left -= d;
      }
      seek.timer = setTimeout(seekStep, STEP_WAIT);   // or sooner, when the position changes
    }

    // ----- the ruler under the finger -----

    function stopFlick() {
      clearTimeout(flickTimer);
      flickTimer = null;
      speed = 0;
    }

    // Let go: to the bar nearest the middle line, the ruler sliding there first.
    function settle() {
      var bar = Math.max(1, Math.round(view));
      view = bar;
      draw();
      if (pos === null || Math.abs(pos - bar) > 1e-6) {
        goTo(bar);
      }
    }

    function flick() {
      view = Math.max(1, view + speed);
      speed *= FRICTION;
      draw();
      if (Math.abs(speed) < 0.002 || view <= 1) {
        stopFlick();
        settle();
        return;
      }
      flickTimer = setTimeout(flick, FRAME);
    }

    host.bindPointer(cv, function () {
      var startX, lastX, lastT, moved, v = 0;
      return {
        start: function (x) {
          stopFlick();
          stopSeek();
          dragging = true;
          moved = false;
          startX = lastX = x;
          lastT = now();
          touchedAt = lastT;
        },
        move: function (x) {
          if (Math.abs(x - startX) > 6) {
            moved = true;
          }
          var t = now(), dx = x - lastX;
          view = Math.max(1, view - dx / barPx);
          if (t > lastT) {
            v = 0.6 * v + 0.4 * (-dx / barPx) * FRAME / (t - lastT);
          }
          lastX = x;
          lastT = t;
          touchedAt = t;
          draw();
        },
        end: function () {
          dragging = false;
          touchedAt = now();
          if (!moved) {
            // a tap: the bar it's in
            var r = cv.getBoundingClientRect();
            var bar = Math.floor(view + (startX - r.left - W / 2) / barPx);
            view = Math.max(1, bar);
            draw();
            goTo(view);
            return;
          }
          if (now() - lastT < 80 && Math.abs(v) > 0.01) {
            speed = v;
            flick();
          } else {
            settle();
          }
        }
      };
    });

    function show(on) {
      open = on;
      shade.style.display = box.style.display = on ? 'block' : 'none';
      if (on) {
        view = pos === null ? 1 : pos;
        touchedAt = 0;
        layout();
        update();
      } else {
        stopFlick();
        stopSeek();
      }
      display.className = display.className.replace(/ open/g, '') + (on ? ' open' : '');
    }

    host.bindPointer(display, function () {
      return { start: function () { show(!open); }, move: function () {}, end: function () {} };
    });
    host.bindPointer(shade, function () {
      return { start: function () { show(false); }, move: function () {}, end: function () {} };
    });

    function layout() {
      if (!open) {
        return;
      }
      var a = host.area();
      var small = a.w < 600 || a.h < 360;
      H = small ? HEIGHT_SMALL : HEIGHT;
      W = a.w;
      barPx = small ? BAR_PX_SMALL : BAR_PX;
      host.place(shade, 0, a.top + H, a.w, Math.max(0, a.h - H));
      host.place(box, 0, a.top, W, H);
      host.place(cv, 0, 0, W, H);
      cv.width = Math.round(W * ratio);
      cv.height = Math.round(H * ratio);
      host.place(note, 0, H, W, 26);
      note.style.lineHeight = '26px';
      draw();
    }

    // The position changed (or the page laid out again).
    function update() {
      var p = read();
      pos = p ? barsOf(p) : null;
      if (!open) {
        return;
      }
      if (!p && !seek) {
        setNote('Show the position in bars and beats to use the timeline.');
      } else if (p && noteText.indexOf('Show the position') === 0) {
        setNote('');
      }
      if (p && !dragging && !flickTimer && !seek && now() - touchedAt > FOLLOW_WAIT) {
        view = pos;
      }
      draw();
      if (seek && seek.timer) {
        // Logic moved: the next step soon. Not at once: the display's digits come one by
        // one, and halfway through they make a position that isn't there.
        clearTimeout(seek.timer);
        seek.timer = setTimeout(seekStep, SETTLE);
      }
    }

    return {
      layout: layout,
      update: update,
      isOpen: function () {
        return open;
      },
      close: function () {
        if (open) {
          show(false);
        }
      }
    };
  }

  var api = { createTimeline: createTimeline, parse: parse, barsOf: barsOf };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.createTimeline = createTimeline;
    root.LR.timeline = api;
  }
}(this));
