/*
 * Choosing where a send goes, in the Sends view:
 *
 * - createSendPicker: a pop-up over the sends with the buses in a list that
 *   scrolls: first those that go to a track, and behind "Other…" all of them, in
 *   groups of 32 (Buses 1–32, 33–64...) so there's never a long list. The
 *   list scrolls in script, as the strips do: the page stops the browser's own
 *   scrolling, and old browsers (iOS 6) can't scroll part of a page well.
 * - createSendWalk: gets Logic to the bus. A Mackie Control can't name one: its
 *   knob walks through them all ("--", Output 1, 2..., Bus 1, 2...), and pressing
 *   it takes the one shown. So this turns the knob, reads where Logic got to,
 *   turns again, and presses only once Logic shows the right one. ES5 only.
 */
(function () {
  'use strict';

  var BUSES = 256;
  var HEAD_H = 40;
  var SWITCH = 0;      // in the list of buses: the row for the other ones
  var GROUP = 32;      // buses in a group of the others (rows -1, -2...: groups 1, 2...)
  var MOVED = 8;       // px a finger moves before a tap becomes a scroll
  var MOST_W = 250;    // px, the pop-up's widest

  /*
   * host: as in sendknobs.js; label('Bus 12'): the track it goes to, or the same text;
   * onPick(send, 'Bus 12' or '--' for none).
   */
  function createSendPicker(host, parent, label, onPick) {
    var root = host.el('div', 'send-picker', parent);
    var shade = host.el('div', 'send-shade', root);       // dims the sends behind
    var box = host.el('div', 'send-popup', root);
    var title = host.el('div', 'plugins-title', box);
    var clip = host.el('div', 'send-list', box);
    var items = host.el('div', null, clip);
    var size = { w: 0, h: 0 };
    var rows = [];
    var rowH = 40, listW = 0, clipH = 0, offset = 0;
    var send = null, current = '';
    var anchor = null;     // { x, y, w, h }: the bus tapped, which the pop-up drops down from
    var order = [];        // bus numbers, SWITCH and groups
    var level = 0;         // 0: the buses with a track; 1: the groups of the others; 2: one group
    var group = 0;         // the group shown at level 2 (0: buses 1-32)

    function button(parentEl, text, onTap) {
      var b = host.el('div', 'btn', parentEl);
      if (text) {
        host.setText(b, text);
      }
      host.bindPointer(b, function () {
        return {
          start: function () { b.className += ' pressed'; },
          move: function () {},
          end: function () {
            b.className = b.className.replace(/ pressed/g, '');
            if (send !== null) {
              onTap();
            }
          }
        };
      });
      return b;
    }

    function choose(bus) {
      var i = send;
      close();
      onPick(i, bus);
    }

    var none = button(box, 'No Send', function () { choose('--'); });
    var cancel = button(box, 'Cancel', function () { close(); });
    // Back to the buses with a track, or to the groups: over the list, so it doesn't
    // scroll away
    var back = button(box, '‹ Back', function () { list(level === 1 ? 0 : 1); });
    var hasBack = false;

    // Tapping beside the pop-up closes it.
    host.bindPointer(shade, function () {
      return { start: function () {}, move: function () {}, end: function () { close(); } };
    });

    // The list: a drag scrolls it, a tap picks the row under the finger.
    host.bindPointer(clip, function () {
      var startY, lastY, startOffset, top, moved = false, row = null;
      var speed = 0, lastT = 0;     // px/ms, for a flick
      return {
        start: function (x, y) {
          stopGlide();
          startY = lastY = y;
          lastT = new Date().getTime();
          startOffset = offset;
          top = clip.getBoundingClientRect().top;
          var i = Math.floor((y - top - offset) / rowH);
          row = rows[i] && i < order.length ? rows[i] : null;
          if (row) {
            row.button.className += ' pressed';
          }
        },
        move: function (x, y) {
          var t = new Date().getTime();
          if (t > lastT) {
            speed = 0.6 * (y - lastY) / (t - lastT) + 0.4 * speed;
            lastT = t;
          }
          lastY = y;
          if (!moved && Math.abs(y - startY) > MOVED) {
            moved = true;
            unpress();
          }
          if (moved) {
            scrollTo(startOffset + y - startY);
          }
        },
        end: function () {
          unpress();
          if (moved && new Date().getTime() - lastT < 80 && Math.abs(speed) > 0.3) {
            glide(speed);
          }
          if (!moved && send !== null) {
            var i = Math.floor((lastY - top - offset) / rowH);
            if (i >= 0 && i < order.length) {
              tapRow(order[i]);
            }
          }
        }
      };
      function unpress() {
        if (row) {
          row.button.className = row.button.className.replace(/ pressed/g, '');
          row = null;
        }
      }
    });

    function tapRow(n) {
      if (n === SWITCH) {
        list(1);
      } else if (n < 0) {
        list(2, -n - 1);
      } else {
        choose('Bus ' + n);
      }
    }

    function scrollTo(y) {
      offset = Math.round(Math.max(Math.min(0, clipH - order.length * rowH), Math.min(0, y)));
      host.setTransform(items, 'translate3d(0,' + offset + 'px,0)');
    }

    // A flick carries on and slows down. Frames from script, with a setTimeout fallback
    // for browsers without requestAnimationFrame (iOS 6, IE9).
    var glideTimer = null;
    var frame = window.requestAnimationFrame || window.webkitRequestAnimationFrame ||
      function (f) { return setTimeout(f, 16); };
    var cancelFrame = window.cancelAnimationFrame || window.webkitCancelAnimationFrame || clearTimeout;

    function glide(speed) {
      var last = new Date().getTime();
      function step() {
        var t = new Date().getTime(), dt = Math.min(50, t - last);
        last = t;
        var before = offset;
        scrollTo(offset + speed * dt);
        speed *= Math.pow(0.996, dt);
        glideTimer = Math.abs(speed) > 0.02 && offset !== before ? frame(step) : null;
      }
      glideTimer = frame(step);
    }

    function stopGlide() {
      if (glideTimer !== null) {
        cancelFrame(glideTimer);
        glideTimer = null;
      }
    }

    function makeRow() {
      var b = host.el('div', 'btn', items);
      return { button: b, name: host.el('div', null, b), bus: host.el('div', 'send-sub', b),
        arrow: host.el('div', 'send-arrow', b) };
    }

    function render() {
      if (send === null) {
        return;
      }
      var gap = 5;
      var w = Math.min(MOST_W, size.w - 16);
      // As tall as the list needs, up to the panel's height. A list that scrolls ends half
      // way through a row, so it shows there's more.
      var listH = order.length * rowH;
      var top = HEAD_H + (hasBack ? rowH : 0);
      // The groups and a group: the same size, as big as fits, so the pop-up and its Back
      // stay put going in and out (else Back moves from under the finger)
      var need = level > 0 ? HEAD_H + rowH + (GROUP + 1) * rowH : top + listH;
      var h = Math.min(size.h - 16, need + gap);
      if (h < need + gap) {
        var head = level > 0 ? HEAD_H + rowH : top;
        var whole = Math.floor((h - head - gap) / rowH - 0.5);
        h = head + gap + Math.max(1, whole + 0.5) * rowH;
      }
      var bx = (size.w - w) / 2, by = (size.h - h) / 2;
      if (anchor) {
        // Under the bus tapped, or over it where there's no room below
        bx = Math.max(8, Math.min(size.w - w - 8, anchor.x + anchor.w / 2 - w / 2));
        by = anchor.y + anchor.h + 4;
        if (by + h > size.h - 8) {
          by = anchor.y - h - 4 >= 8 ? anchor.y - h - 4 : Math.max(8, size.h - h - 8);
        }
      }
      host.place(box, bx, by, w, h);
      var x = w - gap;
      var parts = [[cancel, 54]];
      if (current) {
        parts.push([none, 62]);
      }
      none.style.display = current ? 'block' : 'none';
      for (var p = 0; p < parts.length; p++) {
        x -= parts[p][1];
        host.place(parts[p][0], x, gap, parts[p][1], HEAD_H - 2 * gap);
        parts[p][0].style.lineHeight = (HEAD_H - 2 * gap - 2) + 'px';
        x -= gap;
      }
      host.place(title, 10, 0, Math.max(0, x - 10), HEAD_H);
      host.setText(title, 'Send ' + (send + 1) + (x > 84 ? ' to' : ''));
      title.style.lineHeight = HEAD_H + 'px';
      listW = w;
      back.style.display = hasBack ? 'block' : 'none';
      if (hasBack) {
        host.place(back, gap, HEAD_H, listW - 2 * gap, rowH - gap);
        back.style.lineHeight = (rowH - gap - 2) + 'px';
      }
      clipH = h - top - gap;
      host.place(clip, 0, top, listW, clipH);
      host.place(items, 0, 0, listW, listH);
      for (var i = 0; i < Math.max(order.length, rows.length); i++) {
        if (!rows[i]) {
          rows[i] = makeRow();
        }
        var b = rows[i].button, n = order[i];
        b.style.display = n === undefined ? 'none' : 'block';
        if (n === undefined) {
          continue;
        }
        host.place(b, gap, i * rowH, listW - 2 * gap, rowH - gap);
        var bus = 'Bus ' + n, name, named = false, here = current === bus;
        // a row that opens more buses (Other Buses, a group) has an arrow at its right
        var opens = n < 0 || n === SWITCH;
        if (n === SWITCH) {
          name = 'Other Buses';
        } else if (n < 0) {
          name = 'Buses ' + ((-n - 1) * GROUP + 1) + '–' + (-n * GROUP);
          here = groupOf(current) === -n - 1;     // the group the send is in
        } else {
          name = label(bus);
          named = name !== bus;
        }
        host.setText(rows[i].name, name);
        host.setText(rows[i].bus, named ? bus : '');
        host.setText(rows[i].arrow, opens ? '›' : '');
        rows[i].arrow.style.lineHeight = (rowH - gap - 2) + 'px';
        rows[i].name.style.lineHeight = (named ? Math.ceil((rowH - gap) * 0.56) : rowH - gap - 2) + 'px';
        rows[i].bus.style.lineHeight = named ? Math.floor((rowH - gap) * 0.3) + 'px' : '0';
        b.className = 'btn' + (here ? ' here' : '');
      }
    }

    // The group (0: buses 1-32) bus ('Bus 40') is in, or -1.
    function groupOf(bus) {
      var m = /^Bus (\d+)$/.exec(bus);
      return m ? Math.floor((+m[1] - 1) / GROUP) : -1;
    }

    // The row in use in sight, else the top.
    function scrollToCurrent() {
      var y = 0;
      for (var i = 0; i < order.length; i++) {
        if ('Bus ' + order[i] === current || (order[i] < 0 && groupOf(current) === -order[i] - 1)) {
          y = clipH / 2 - (i + 0.5) * rowH;
        }
      }
      scrollTo(y);
    }

    // The buses with a track (and the one in use); or all the buses in groups of 32; or
    // every bus of one group, with its track's name where it has one. Without any with a
    // track, the groups, or the group of the one in use.
    function list(to, g) {
      var named = [], rest = [], n;
      for (n = 1; n <= BUSES; n++) {
        (label('Bus ' + n) === 'Bus ' + n ? rest : named).push(n);
      }
      level = to;
      if (level === 0 && !named.length) {
        group = groupOf(current);
        level = group >= 0 ? 2 : 1;
      } else if (level === 2) {
        group = g === undefined ? group : g;
      }
      hasBack = level === 2 || named.length > 0;
      if (level === 1) {
        order = [];
        for (n = 0; n < BUSES / GROUP; n++) {
          order.push(-n - 1);
        }
      } else if (level === 2) {
        order = [];
        for (n = group * GROUP + 1; n <= Math.min(BUSES, (group + 1) * GROUP); n++) {
          order.push(n);
        }
      } else {
        var m = /^Bus (\d+)$/.exec(current);
        if (m && label(current) === current) {
          named.push(+m[1]);
        }
        order = named.concat(rest.length ? [SWITCH] : []);
        hasBack = false;
      }
      render();
      scrollToCurrent();
    }

    function close() {
      stopGlide();
      send = null;
      root.style.display = 'none';
    }

    root.style.display = 'none';

    return {
      open: function (i, bus, from) {
        send = i;
        current = bus;
        anchor = from || null;
        root.style.display = 'block';
        list(0);
      },

      close: close,

      layout: function (w, h) {
        var other = w !== size.w || h !== size.h;
        size.w = w;
        size.h = h;
        rowH = h < 220 ? 34 : 40;     // smaller rows on a small phone
        host.place(root, 0, 0, w, h);
        host.place(shade, 0, 0, w, h);
        if (other && send !== null) {
          render();
          scrollToCurrent();
        }
      }
    };
  }

  var TICK = 60;         // ms
  var SETTLE = 200;      // ms Logic's display must stay the same before turning on
  var SURE = 350;        // ms the same before pressing
  var MOST = 15;         // steps in one turn (the protocol's limit)
  var STUCK = 1500;      // ms without the display changing: turn again
  var TRIES = 4;
  var TOO_LONG = 20000;  // ms
  var TAKEN = 1200;      // ms the bus must stay, not blinking, after the press
  var TAKEN_MAX = 4000;

  /* host: send, lcd() as in sendknobs.js; changed(text): started, ended or failed (text says so). */
  function createSendWalk(host) {
    var job = null;
    var outputs = 0;       // how many come before Bus 1, once a turn went past them

    function now() {
      return new Date().getTime();
    }

    function number(bus) {
      var m = /^Bus (\d+)$/.exec(bus);
      return m ? +m[1] : 0;
    }

    function message(extra) {
      extra.u = 0;
      extra.ch = job.ch;
      extra.sends = true;
      host.send(extra);
    }

    // Steps towards the target. Until a turn has shown how many outputs come before
    // the first bus they don't count, so it can't go past it.
    function steps(at) {
      var from = number(at), to = number(job.target);
      var out = /(\d+)$/.exec(at);
      var place = from ? from + outputs : out ? +out[1] : 0;
      var d = to ? to + outputs - place : -place;
      if (to && !from) {
        d = Math.max(1, d);
      } else if (!to) {
        d = Math.min(-1, d);
      }
      return Math.min(MOST, Math.max(-MOST, d));
    }

    // The last turn went from no bus to a bus: what it took beyond that is outputs.
    function learnOutputs() {
      if (job.from && !number(job.from) && number(job.at)) {
        var m = /(\d+)$/.exec(job.from);
        outputs = Math.max(0, (m ? +m[1] : 0) + job.d - number(job.at));
      }
    }

    function finish(text) {
      clearInterval(job.timer);
      job = null;
      host.changed(text);
    }

    function look() {
      if (!job) {
        return;
      }
      var at = window.LR.display.sendDestination(host.lcd(), job.ch);
      var t = now();
      if (at !== job.at) {
        if (at === null && job.pressed) {
          job.since = t;                   // still blinking
        }
        if (at !== null) {
          job.since = t;
          job.tries = 0;
          job.at = at;
        }
      }
    }

    function tick() {
      look();
      var t = now();
      var same = t - job.since;
      if (job.pressed) {
        if (job.at === job.target && same >= TAKEN) {
          finish('');
        } else if (t - job.pressed > TAKEN_MAX) {
          finish(job.at === job.target ? 'check this send in Logic' : 'Logic didn\'t change the send');
        }
        return;
      }
      if (t - job.started > TOO_LONG || job.tries > TRIES) {
        finish('couldn\'t get to ' + (job.target === '--' ? 'no send' : job.target));
        return;
      }
      if (job.at === null) {
        if (t - job.started > STUCK) {
          finish('couldn\'t read Logic\'s sends');
        }
        return;
      }
      if (job.at === job.target) {
        if (same >= SURE && t - job.turned >= SURE) {
          learnOutputs();
          message({ t: 'btn', name: 'vpot', down: true });
          message({ t: 'btn', name: 'vpot', down: false });
          job.pressed = job.since = t;
        }
      } else if (same >= SETTLE && (job.turned <= job.since || t - job.turned >= STUCK)) {
        learnOutputs();
        job.tries++;
        job.from = job.at;
        job.turned = t;
        job.d = steps(job.at);
        message({ t: 'vpot', d: job.d });
      }
    }

    return {
      start: function (ch, target) {
        if (job) {
          return;
        }
        var at = window.LR.display.sendDestination(host.lcd(), ch);
        if (at === target) {
          return;
        }
        var t = now();
        job = { ch: ch, target: target, at: at, since: t - SETTLE, turned: 0, tries: 0, pressed: 0, started: t };
        job.timer = setInterval(tick, TICK);
        host.changed('changing…');
      },

      // Another track or view: leave it. Logic takes nothing without the press.
      stop: function () {
        if (job) {
          finish('');
        }
      },

      look: look,

      busy: function () {
        return !!job;
      },

      // Where send ch + 1 is going, or null.
      target: function (ch) {
        return job && job.ch === ch ? job.target : null;
      }
    };
  }

  window.LR = window.LR || {};
  window.LR.createSendPicker = createSendPicker;
  window.LR.createSendWalk = createSendWalk;
}());
