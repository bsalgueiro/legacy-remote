/* Legacy Remote: the timeline. A tap on the bar position in the top bar opens a ruler over
 * the top of the strips: the bars and beats around the playhead, with a line in the middle.
 * Drag or flick the ruler to another bar, or tap a bar, and the playhead goes there.
 *
 * Mackie Control has no "go to bar": the ruler turns the jog wheel and watches the bar
 * position Logic shows until it gets there, as the Sends picker does for a bus. In Logic a jog
 * message moves the playhead to the start of a bar: one bar for 1-4 ticks, two for 5-8, up
 * to four for 13-15 (measured with Logic 11). Messages closer than about 0.1 s apart go
 * further (Logic speeds up a fast-turned wheel), and ones sent at the same moment get lost:
 * so the ruler sends one at a time and checks where Logic got to before the next.
 *
 * Logic doesn't tell a controller the time signature, the division (a sixteenth, an eighth...)
 * or where the song ends: the ruler learns the beats in a bar and the division from the
 * position as it goes, and shows bars from 1 on.
 *
 * It works only while the position shows bars and beats, not SMPTE time.
 *
 * Old-browser safe (ES5).
 */
(function (root) {
  'use strict';

  var BEATS = 4;            // beats a bar until the ruler has seen a bar go by
  var BAR_PX = 120;         // a bar's width, on a big screen...
  var BAR_PX_SMALL = 76;    // ...and on a phone
  var HEIGHT = 84;          // the ruler's height, on a big screen...
  var HEIGHT_SMALL = 60;    // ...and on a phone
  var FOLLOW_WAIT = 1500;   // ms after a touch before the ruler follows the playhead again
  var SCROLL_WAIT = 4000;   // and after a scroll, to look around and tap a bar
  var STEP_WAIT = 300;      // ms for Logic to show the new position after a jog
  var JOG_GAP = 130;        // ms between jogs near the bar, slower than Logic's speed-up
  var FAR = 12;             // bars away: further than this, jogs as fast as Logic answers
  var SETTLE = 60;          // ms the position must stay the same before it's read
  var SEEK_MAX = 20000;     // ms at most to get to a bar
  var STILL_MAX = 4;        // jogs in a row that move nothing: give up
  var FRICTION = 0.93;      // a flick's speed kept each frame
  var FRAME = 16;           // ms
  var GLIDE = 33;           // ms a frame while the ruler glides with the song (30 a second)
  var SAMPLE_WAIT = 40;     // ms after the display changed before it's read for the glide
  var PACE_MS = 1500;       // the song's pace is worked out from this long of positions
  var ODD = 0.1;            // bars off the expected place: an odd reading, unless the next agrees
  var OPEN_MS = 180;        // the ruler slides down from under the top bar this fast
  var SLIDE_MS = 260;       // and along to a bar at most this long

  // Fast at first, gentle at the end (0-1 -> 0-1)
  function easeOut(f) {
    return 1 - (1 - f) * (1 - f) * (1 - f);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function now() {
    return new Date().getTime();
  }

  // The position display's ten digits, as a Mackie Control lays them out: bar (3), beat (2),
  // division (2), ticks (3), with or without dots between them (" 17 2 3120" or
  // " 17. 2. 3.120") -> { bar, beat, div, tick }, or null when it isn't bars and beats (SMPTE
  // time: "01.00.05.12", where minutes and seconds start at 0, beats at 1).
  var FIELDS = [3, 2, 2, 3];
  function parse(text) {
    text = String(text || '');
    var chars = text.replace(/\./g, '');
    var parts = [];
    if (chars.length === 10) {
      for (var i = 0, at = 0; i < FIELDS.length; at += FIELDS[i], i++) {
        parts.push(chars.substr(at, FIELDS[i]));
      }
    } else {
      parts = text.split('.');
    }
    if (parts.length !== 4) {
      return null;
    }
    var n = [];
    for (var j = 0; j < 4; j++) {
      var part = parts[j].replace(/\s+/g, '');
      if (!/^\d+$/.test(part)) {
        return null;
      }
      n.push(parseInt(part, 10));
    }
    if (n[0] < 1 || n[1] < 1 || n[1] > 32 || n[2] < 1 || n[2] > 16) {
      return null;
    }
    return { bar: n[0], beat: n[1], div: n[2], tick: n[3] };
  }

  // A position as bars from the start of bar 1: 17.25 is beat 2 of bar 17 (four beats,
  // four divisions a beat, 240 ticks a division: Logic's usual).
  // The position in bars (17.5: halfway through bar 17). m: the beats in a bar, divisions in
  // a beat and ticks in a division (Logic: a quarter has 960 ticks, a sixteenth 240).
  function barsOf(p, m) {
    m = m || { beats: BEATS, divs: 4, ticks: 240 };
    var tick = clamp(p.tick - 1, 0, m.ticks - 1);      // Logic's ticks start at 1
    var div = clamp(p.div - 1, 0, m.divs - 1);
    var beat = clamp(p.beat - 1, 0, m.beats - 1);
    return p.bar + (beat + (div + tick / m.ticks) / m.divs) / m.beats;
  }

  // Learn the meter from a position (and the one before it, while playing).
  function learn(m, p, prev) {
    if (p.div > m.divs) {
      m.divs = p.div;
    }
    while (p.tick > m.ticks && m.ticks < 3840) {
      m.ticks *= 2;
    }
    if (p.beat > m.beats) {
      m.beats = p.beat;
    }
    // a bar went by while playing: its last beat says how many it has
    if (prev && p.bar === prev.bar + 1 && p.beat === 1 && prev.beat > 1) {
      m.beats = prev.beat;
    }
  }

  /*
   * host: el, place, setText, bindPointer, send(msg), playing(): Logic is playing,
   * smpte(): Logic lights SMPTE (the position shows time, not bars),
   * area(): { top, h, w } where the strips are.
   */
  function createTimeline(host, display) {
    var shade = host.el('div', 'timeline-shade', document.body);
    var box = host.el('div', 'timeline', document.body);
    // The ruler is drawn once, wider than the screen, and slid along (a transform, which even
    // an old iPad's graphics chip moves smoothly); drawn again only when it runs out. The
    // playhead and the middle line are elements of their own above it.
    var track = host.el('div', 'timeline-track', box);
    var cv = host.el('canvas', 'timeline-ruler', track);
    var ctx = cv.getContext ? cv.getContext('2d') : null;
    var headEl = host.el('div', 'timeline-head', track);
    var midEl = host.el('div', 'timeline-mid', track);
    var tipEl = host.el('div', 'timeline-tip', track);
    var margin = 0;           // px of ruler drawn beyond each side of the screen
    var drawnAt = null;       // the bar under the middle line when the ruler was drawn
    var drawnKey = '';        // and what else it was drawn for (size, beats)
    var note = host.el('div', 'timeline-note', document.body);
    var SMPTE_NOTE = 'The position shows SMPTE time. Tap here to show bars and beats.';
    // Logic's SMPTE/BEATS button, from the note that asks for it
    host.bindPointer(note, function () {
      return {
        start: function () {
          if (noteText === SMPTE_NOTE) {
            host.send({ t: 'btn', name: 'smpte_beats', down: true });
            host.send({ t: 'btn', name: 'smpte_beats', down: false });
          }
        },
        move: function () {},
        end: function () {}
      };
    });
    var ratio = window.devicePixelRatio || 1;
    var open = false;
    var W = 0, H = 0, barPx = BAR_PX;
    var pos = null;           // where the playhead is, in bars (barsOf), or null if not known
    var view = 1;             // the bar under the middle line
    var touchedAt = 0;
    var waitFor = FOLLOW_WAIT;
    var backTimer = null;
    var dragging = false;
    var speed = 0;            // a flick: bars a frame
    var flickTimer = null;
    var seek = null;          // going to a bar: { bar, since, timer, sent, from, still }
    var meter = { beats: BEATS, divs: 1, ticks: 240 };   // learnt as positions come
    var lastP = null;
    var noteText = '';
    var reveal = 0;           // how far the ruler is down (0-1), while it slides
    var openTimer = null;
    var slideTimer = null;    // the ruler sliding along to a bar
    var area = { top: 0, h: 0, w: 0 };
    // Gliding with the song: Logic sends the position only now and then (a few times a
    // second), so in between the ruler moves at the song's pace, from the last position.
    var lastPos = null;       // the last position read, in bars...
    var lastAt = 0;           // ...and when
    var rate = 0;             // bars a ms, while playing
    var head = null;          // where the playhead is drawn: lastPos, moved on at the rate
    var glideTimer = null;
    var glideAt = 0;          // when the last frame was drawn
    var sampleTimer = null;
    var hist = [];            // [ms, bars] of the last positions while playing
    var odd = null;           // how far off an odd reading was, waiting for the next
    var changedAt = 0;        // when the display last changed (its digits come within a few ms)
    // the browser's own frames where it has them (smoother), else a timer
    var raf = window.requestAnimationFrame || window.webkitRequestAnimationFrame;
    var caf = window.cancelAnimationFrame || window.webkitCancelAnimationFrame;
    function later(fn) {
      return raf ? { f: raf(fn) } : { t: setTimeout(fn, GLIDE) };
    }
    function cancel(h) {
      if (h && h.f !== undefined && caf) {
        caf(h.f);
      } else if (h) {
        clearTimeout(h.t);
      }
    }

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

    function shift(el, x) {
      x = Math.round(x * ratio) / ratio;      // on the screen's own pixels
      if (el.shiftedTo === x) {
        return;                               // nothing to do: old devices feel every change
      }
      el.shiftedTo = x;
      el.style.webkitTransform = 'translate3d(' + x + 'px,0,0)';
      el.style.msTransform = 'translate(' + x + 'px,0)';
      el.style.transform = 'translate3d(' + x + 'px,0,0)';
    }

    // Where things are now: cheap, every frame.
    function draw() {
      if (!ctx || !open) {
        return;
      }
      var key = W + 'x' + H + ':' + meter.beats;
      if (drawnAt === null || key !== drawnKey || Math.abs(view - drawnAt) * barPx > margin - 4) {
        paint(key);
      }
      var mid = Math.round(W / 2);
      shift(cv, (drawnAt - view) * barPx - margin);
      // where the playhead is (white), when it isn't under the middle line
      var px = head === null ? -10 : mid + (head - view) * barPx - 1;
      shift(headEl, px > -4 && px < W + 4 ? px : -10);
      // the middle line: where the playhead goes (amber while it's on its way)
      var cls = seek ? ' seeking' : '';
      if (midEl.className !== 'timeline-mid' + cls) {
        midEl.className = 'timeline-mid' + cls;
        tipEl.className = 'timeline-tip' + cls;
      }
    }

    // Draw the ruler around the bar under the middle line, a margin beyond each side.
    function paint(key) {
      drawnAt = view;
      drawnKey = key;
      var c = ctx;
      var full = W + 2 * margin;
      var snap = function (v) {
        return Math.round(v * ratio) / ratio;
      };
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, full, H);
      var mid = margin + Math.round(W / 2);
      var left = view - mid / barPx, right = view + (full - mid) / barPx;
      // before bar 1: nothing there
      if (left < 1) {
        c.fillStyle = 'rgba(0,0,0,0.35)';
        c.fillRect(0, 0, Math.round(mid + (1 - view) * barPx), H);
      }
      var small = H < HEIGHT;
      c.font = (small ? 13 : 16) + 'px "Helvetica Neue", Helvetica, Arial, sans-serif';
      c.textBaseline = 'top';
      c.textAlign = 'left';
      c.fillStyle = '#3a3a3a';
      c.fillRect(0, Math.round(H * 0.45), full, 1);
      for (var b = Math.max(1, Math.floor(left)); b <= Math.ceil(right); b++) {
        var x = snap(mid + (b - view) * barPx);
        c.fillStyle = '#8a8a8a';
        c.fillRect(x, 6, 1, H - 6);
        c.fillStyle = '#d8d8d8';
        c.fillText(String(b), x + 5, small ? 6 : 8);
        c.fillStyle = '#6a6a6a';
        for (var k = 1; k < meter.beats; k++) {
          var bx = snap(x + k * barPx / meter.beats);
          c.fillRect(bx, H - (small ? 10 : 14), 1, small ? 10 : 14);
        }
      }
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
      seek = { bar: bar, since: now(), timer: null, sent: 0, from: pos, still: 0, at: 0 };
      setNote('Going to bar ' + bar + '…');
      seekStep();
    }

    function seekStep() {
      if (!seek) {
        return;
      }
      clearTimeout(seek.timer);
      seek.settling = false;
      var p = read();
      if (!p) {
        stopSeek('The timeline needs the position in bars and beats.');
        return;
      }
      var at = barsOf(p, meter);
      if (seek.sent) {
        if (Math.abs(at - seek.from) > 1e-6) {
          seek.still = 0;
        } else if (++seek.still >= STILL_MAX) {
          stopSeek('Logic didn’t move the playhead.');
          return;
        }
      }
      // there: in the bar while playing (the song goes on), at its start while stopped
      var there = p.bar === seek.bar && (host.playing() || (p.beat === 1 && p.div === 1 && p.tick <= 1));
      if (there || now() - seek.since > SEEK_MAX) {
        stopSeek(there ? '' : 'Couldn’t get to bar ' + seek.bar + '.');
        return;
      }
      var away = seek.bar - p.bar;
      // near the bar, the jogs go no faster than Logic takes them one by one
      var wait = Math.abs(away) > FAR ? 0 : JOG_GAP - (now() - seek.at);
      if (seek.sent && wait > 0) {
        seek.timer = setTimeout(seekStep, wait);
        return;
      }
      // going back, the first step only gets to the start of the bar it's in (and while
      // playing the playhead is always past it)
      var inside = !(p.beat === 1 && p.div === 1 && p.tick <= 1);
      var bars = away > 0 ? away : away - (inside ? 1 : 0);
      // 2, 6, 10 or 14 ticks: 1, 2, 3 or 4 bars, in the middle of Logic's steps
      var d = Math.min(Math.abs(bars), 4) * 4 - 2;
      d = bars < 0 ? -d : d;
      seek.from = at;
      seek.sent = d;
      seek.at = now();
      host.send({ t: 'jog', d: d });
      seek.timer = setTimeout(seekStep, STEP_WAIT);   // or sooner, when the position changes
    }

    // ----- the ruler under the finger -----

    function stopFlick() {
      clearTimeout(flickTimer);
      flickTimer = null;
      speed = 0;
    }

    function stopSlide() {
      clearTimeout(slideTimer);
      slideTimer = null;
    }

    // The ruler slides along until the bar is under the middle line, while the playhead
    // goes there.
    function slideTo(bar) {
      stopSlide();
      var from = view, t0 = now();
      var ms = Math.min(SLIDE_MS, 120 + Math.abs(bar - from) * 40);
      function step() {
        var f = Math.min(1, (now() - t0) / ms);
        view = from + (bar - from) * easeOut(f);
        draw();
        slideTimer = f < 1 ? setTimeout(step, FRAME) : null;
      }
      step();
      if (pos === null || Math.abs(pos - bar) > 1e-6) {
        goTo(bar);
      }
    }

    // Scrolling only looks around: the playhead moves only on a tap. Let go after a scroll
    // (or once a flick has stopped), the ruler stays there for a while, so a bar can be tapped,
    function settle() {
      touchedAt = now();
      waitFor = SCROLL_WAIT;
      // then slides back to the playhead (while stopped, nothing else would wake it)
      clearTimeout(backTimer);
      backTimer = setTimeout(function () {
        if (open && !glideTimer) {
          glideAt = now();
          glide();
        }
      }, SCROLL_WAIT + 50);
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

    host.bindPointer(track, function () {
      var startX, lastX, lastT, moved, v = 0;
      return {
        start: function (x) {
          stopFlick();
          stopSlide();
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
          waitFor = moved ? SCROLL_WAIT : FOLLOW_WAIT;
          if (!moved) {
            // a tap: the bar it's in
            var r = track.getBoundingClientRect();
            var bar = Math.floor(view + (startX - r.left - W / 2) / barPx);
            slideTo(Math.max(1, bar));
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

    // The ruler as far down as it has slid: the box grows from under the top bar, with
    // the ruler at its bottom, and the shade fades in with it.
    function placeReveal() {
      var h = Math.round(H * reveal);
      host.place(box, 0, area.top, W, h);
      host.place(track, 0, h - H, W, H);
      host.place(shade, 0, area.top + h, area.w, Math.max(0, area.h - h));
      shade.style.opacity = String(reveal);
      host.place(note, 0, area.top + h, W, 26);
    }

    function slideOpen(on) {
      clearTimeout(openTimer);
      var from = reveal, t0 = now();
      function step() {
        var f = Math.min(1, (now() - t0) / OPEN_MS);
        reveal = from + ((on ? 1 : 0) - from) * easeOut(f);
        placeReveal();
        if (f < 1) {
          openTimer = setTimeout(step, FRAME);
        } else {
          openTimer = null;
          if (!on) {
            shade.style.display = box.style.display = 'none';
          }
        }
      }
      step();
    }

    function show(on) {
      open = on;
      if (on) {
        shade.style.display = box.style.display = 'block';
        view = pos === null ? 1 : pos;
        lastPos = head = pos;
        hist = [];
        odd = null;
        lastAt = now();
        touchedAt = 0;
        layout();
        update();
      } else {
        stopFlick();
        stopSlide();
        stopSeek();
        cancel(glideTimer);
        glideTimer = null;
      }
      slideOpen(on);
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
      var a = area = host.area();
      var small = a.w < 600 || a.h < 360;
      H = small ? HEIGHT_SMALL : HEIGHT;
      W = a.w;
      barPx = small ? BAR_PX_SMALL : BAR_PX;
      // half a screen each side, within what an old iPad's canvas can be (4096 pixels wide)
      margin = Math.max(0, Math.min(Math.round(W / 2), Math.floor((4096 / ratio - W) / 2)));
      var full = W + 2 * margin;
      cv.width = Math.round(full * ratio);
      cv.height = Math.round(H * ratio);
      host.place(cv, 0, 0, full, H);
      host.place(headEl, 0, 0, 2, H);
      host.place(midEl, Math.round(W / 2) - 1, 0, 2, H);
      host.place(tipEl, Math.round(W / 2) - 7, 0, 0, 0);
      drawnAt = null;
      placeReveal();
      note.style.lineHeight = '26px';
      draw();
    }

    function following() {
      return !dragging && !flickTimer && !slideTimer && !seek && now() - touchedAt > waitFor;
    }

    // Where the playhead is now: the last position, and while playing, as far on as the song
    // has gone since (half a second at most, in case Logic stopped).
    function estimate() {
      if (lastPos === null) {
        return null;
      }
      return host.playing() ? lastPos + rate * Math.min(now() - lastAt, 500) : lastPos;
    }

    // A new position from Logic. While playing, the song's pace is the straight line through
    // the last positions (one pair alone is too uneven: they come every 25 or 50 ms, a few ms
    // late or early). A reading far from that line is odd (Logic sends a position digit by
    // digit, and one read halfway is half old, half new): it counts only when the next agrees.
    function sample() {
      var p = read(), t = changedAt;
      if (!p) {
        lastPos = head = null;
        rate = 0;
        hist = [];
        draw();
        return;
      }
      var playing = host.playing();
      learn(meter, p, playing ? lastP : null);
      lastP = p;
      var at = barsOf(p, meter);
      if (!playing) {
        hist = [];
        odd = null;
        rate = 0;
        lastPos = at;
        lastAt = t;
      } else {
        var est = estimate();
        var err = est === null ? 0 : at - est;
        if (Math.abs(err) > ODD && Math.abs(err) <= 1 && !(odd && (odd > 0) === (err > 0))) {
          odd = err;                      // wait for the next
          return;
        }
        if (Math.abs(err) > ODD) {
          hist = [];                      // somewhere else now (a locate, a cycle going back)
        }
        odd = null;
        hist.push([t, at]);
        while (hist.length > 2 && t - hist[0][0] > PACE_MS) {
          hist.shift();
        }
        fit(t, at);
      }
      if (!glideTimer) {
        glideAt = now();
        glide();
      }
    }

    // The straight line through the positions kept: the pace (bars a ms) and where it puts
    // the playhead now. With too few, the pace stays as it was.
    function fit(t, at) {
      var n = hist.length;
      if (n < 3 || t - hist[0][0] < 150) {
        lastPos = at;
        lastAt = t;
        return;
      }
      var mt = 0, ma = 0, i;
      for (i = 0; i < n; i++) {
        mt += hist[i][0];
        ma += hist[i][1];
      }
      mt /= n;
      ma /= n;
      var num = 0, den = 0;
      for (i = 0; i < n; i++) {
        num += (hist[i][0] - mt) * (hist[i][1] - ma);
        den += (hist[i][0] - mt) * (hist[i][0] - mt);
      }
      if (den > 0 && num >= 0) {
        rate = num / den;
      }
      lastPos = ma + rate * (t - mt);
      lastAt = t;
    }

    // One frame: the playhead (and, following it, the ruler) moves on at the song's pace,
    // and takes up any difference from what Logic said a little at a time, so a correction
    // doesn't show as a jump. Again while the song plays or the ruler hasn't caught up.
    function glide() {
      cancel(glideTimer);
      glideTimer = null;
      if (!open) {
        return;
      }
      var est = estimate(), t = now();
      if (est === null) {
        return;
      }
      var dt = Math.min(100, Math.max(0, t - glideAt));
      glideAt = t;
      var playing = host.playing();
      if (head === null || Math.abs(est - head) > 1) {
        head = est;                                   // a jump (a locate): there at once
      } else {
        head += (playing ? rate * dt : 0) + (est - head) * Math.min(1, dt / (playing ? 400 : 80));
      }
      if (following()) {
        // with the playhead: exactly, once it has caught up (else it would trail behind)
        // (back from a scroll, it slides there)
        var gap = Math.abs(head - view);
        view = gap < 0.1 ? head : view + (head - view) * Math.min(1, dt / 80);
      }
      draw();
      if (playing || Math.abs(est - head) > 1e-4 || (following() && Math.abs(head - view) > 1e-4)) {
        glideTimer = later(glide);
      }
    }

    // The position changed (or the page laid out again).
    function update() {
      var p = read();
      pos = p ? barsOf(p, meter) : null;
      if (!open) {
        return;
      }
      if (!p && !seek) {
        setNote(host.smpte() ? SMPTE_NOTE : 'The timeline needs the position in bars and beats.');
      } else if (p && noteText.indexOf('position') >= 0 && noteText.indexOf('bars and beats') >= 0) {
        setNote('');
      }
      // read it once its digits have all come (see below), for the glide
      // Not at once, and not put off again by the next digit: while playing they change all
      // the time, and on a slow device the reading would never come.
      changedAt = now();
      if (!sampleTimer) {
        sampleTimer = setTimeout(function () {
          sampleTimer = null;
          sample();
        }, SAMPLE_WAIT);
      }
      if (seek && seek.timer && !seek.settling) {
        // Logic moved: the next step soon. Not at once: the display's digits come one by
        // one, and halfway through they make a position that isn't there.
        clearTimeout(seek.timer);
        seek.settling = true;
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

  var api = { createTimeline: createTimeline, parse: parse, barsOf: barsOf, learn: learn };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.createTimeline = createTimeline;
    root.LR.timeline = api;
  }
}(this));
