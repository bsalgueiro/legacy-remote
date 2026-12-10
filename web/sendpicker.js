/*
 * Choosing where a send goes, in the Sends view:
 *
 * - createSendPicker: the buses that go to a track, and behind "Other…" the
 *   rest. In pages (old browsers can't scroll part of a page well).
 * - createSendWalk: gets Logic to the bus. A Mackie Control can't name one: its
 *   knob walks through them all ("--", Output 1, 2..., Bus 1, 2...), and pressing
 *   it takes the one shown. So this turns the knob, reads where Logic got to,
 *   turns again, and presses only once Logic shows the right one. ES5 only.
 */
(function () {
  'use strict';

  var BUSES = 256;
  var HEAD_H = 40;
  var SWITCH = 0;      // in the list of buses: the button for the other ones

  /*
   * host: as in sendknobs.js; label('Bus 12'): the track it goes to, or the same text;
   * onPick(send, 'Bus 12' or '--' for none).
   */
  function createSendPicker(host, parent, label, onPick) {
    var root = host.el('div', 'send-picker', parent);
    var title = host.el('div', 'plugins-title', root);
    var size = { w: 0, h: 0 };
    var buttons = [];
    var perPage = 1, page = 0;
    var send = null, current = '';
    var order = [];        // bus numbers and SWITCH
    var others = false;    // showing the buses without a track

    function button(text, onTap) {
      var b = host.el('div', 'btn', root);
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

    var none = button('No send', function () { choose('--'); });
    var back = button('‹', function () { turn(-1); });
    var next = button('›', function () { turn(1); });
    back.style.fontSize = next.style.fontSize = '18px';
    var cancel = button('Cancel', function () { close(); });

    function turn(by) {
      page = Math.max(0, Math.min(Math.ceil(order.length / perPage) - 1, page + by));
      render();
    }

    function busButton(i) {
      var b = button('', function () {
        var n = order[page * perPage + i];
        if (n === SWITCH) {
          list(!others);
        } else {
          choose('Bus ' + n);
        }
      });
      var lines = { button: b, name: host.el('div', null, b), bus: host.el('div', 'send-sub', b) };
      return lines;
    }

    function put(b, x, y, w, h) {
      host.place(b, x, y, w, h);
      b.style.lineHeight = (h - 2) + 'px';
    }

    function render() {
      if (send === null) {
        return;
      }
      var x = size.w - 4, gap = 4;
      var parts = [[cancel, 58]];
      var pages = order.length > perPage;
      back.style.display = next.style.display = pages ? 'block' : 'none';
      if (pages) {
        parts.push([next, 40], [back, 40]);
      }
      if (current) {
        parts.push([none, 64]);
      }
      none.style.display = current ? 'block' : 'none';
      for (var p = 0; p < parts.length; p++) {
        x -= parts[p][1];
        put(parts[p][0], x, gap, parts[p][1], HEAD_H - 2 * gap);
        x -= gap;
      }
      host.place(title, 8, 0, Math.max(0, x - 8), HEAD_H);
      host.setText(title, 'Send ' + (send + 1) + (x > 84 ? ' to' : ''));
      title.style.lineHeight = HEAD_H + 'px';
      var cols = Math.max(1, Math.floor((size.w - gap) / (small() ? 54 : 72)));
      var rows = Math.max(1, Math.floor((size.h - HEAD_H - gap) / (small() ? 30 : 40)));
      var w = (size.w - gap) / cols, h = Math.min(52, (size.h - HEAD_H - gap) / rows);
      for (var i = 0; i < Math.max(cols * rows, buttons.length); i++) {
        if (!buttons[i]) {
          buttons[i] = busButton(i);
        }
        var b = buttons[i].button, n = order[page * perPage + i];
        var used = i < cols * rows && n !== undefined;
        b.style.display = used ? 'block' : 'none';
        if (used) {
          put(b, gap + (i % cols) * w, HEAD_H + Math.floor(i / cols) * h, w - gap, h - gap);
          var bus = 'Bus ' + n, name = label(bus), named = name !== bus;
          if (n === SWITCH) {
            name = others ? 'Back' : 'Other…';
            named = false;
          }
          host.setText(buttons[i].name, name);
          host.setText(buttons[i].bus, named ? bus : '');
          buttons[i].name.style.lineHeight = (named ? Math.ceil((h - gap) * 0.56) : h - gap - 2) + 'px';
          buttons[i].bus.style.lineHeight = named ? Math.floor((h - gap) * 0.3) + 'px' : '0';
          b.style.fontSize = small() ? '10px' : '12px';
          b.className = 'btn' + (current === 'Bus ' + n ? ' here' : '');
        }
      }
    }

    // A small phone: smaller buttons, or a page would hold three.
    function small() {
      return size.h < 190;
    }

    function measure() {
      var cols = Math.max(1, Math.floor((size.w - 4) / (small() ? 54 : 72)));
      var rows = Math.max(1, Math.floor((size.h - HEAD_H - 4) / (small() ? 30 : 40)));
      perPage = cols * rows;
      page = 0;
      for (var i = 0; i < order.length; i++) {
        if ('Bus ' + order[i] === current) {
          page = Math.floor(i / perPage);
        }
      }
    }

    // The buses with a track (and the one in use), or the others. Without any known, all of them.
    function list(showOthers) {
      var named = [], rest = [];
      for (var n = 1; n <= BUSES; n++) {
        (label('Bus ' + n) === 'Bus ' + n ? rest : named).push(n);
      }
      others = showOthers;
      if (!named.length) {
        order = rest;
      } else if (others) {
        order = [SWITCH].concat(rest);
      } else {
        var m = /^Bus (\d+)$/.exec(current);
        if (m && label(current) === current) {
          named.push(+m[1]);
        }
        order = named.concat(rest.length ? [SWITCH] : []);
      }
      measure();
      if (others) {
        page = 0;
      }
      render();
    }

    function close() {
      send = null;
      root.style.display = 'none';
    }

    root.style.display = 'none';

    return {
      open: function (i, bus) {
        send = i;
        current = bus;
        root.style.display = 'block';
        list(false);
      },

      close: close,

      layout: function (w, h) {
        var other = w !== size.w || h !== size.h;
        size.w = w;
        size.h = h;
        host.place(root, 0, 0, w, h);
        if (other && send !== null) {
          measure();
          render();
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
