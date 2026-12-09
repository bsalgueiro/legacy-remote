/*
 * The Send view's bar: which send the knobs control (1 to 8) and what about it
 * (destination or level).
 *
 * In Logic's Send view every strip's knob controls one send of its track, and
 * Logic writes that send's destination or level under the track's name. The
 * page shows those knobs and values like any others; this bar only moves Logic
 * between sends and between destination and level, the way you would on a
 * Mackie Control:
 *
 * - Logic shows "S1".."S8" on its two-character display; cursor down goes to
 *   the next send and up to the previous one.
 * - Holding Send shows Logic's Send menu over the knobs (Dest, Level, Pos,
 *   Mute...); pressing a knob picks the item above it.
 *
 * What's highlighted always comes from Logic; the page keeps no copy of the
 * sends. ES5 only.
 */
(function () {
  'use strict';

  var KEY_GAP = 60;       // ms between cursor presses
  var MENU_WAIT = 120;    // ms for Logic to show or act on its Send menu
  var TARGET_WAIT = 1500; // ms to show a send as chosen before Logic confirms it
  var LEAVE_WAIT = 600;   // ms "S1".."S8" must be gone before leaving the view
  var PARAMS = [{ name: 'dest', label: 'Destination', menu: 0 },
                { name: 'level', label: 'Level', menu: 1 }];

  /*
   * host.el(tag, className, parent), host.place(e, x, y, w, h), host.setText(e, text),
   * host.bindPointer(e, makeHandler), host.send(msg), host.shown(on): the view
   * opened or closed.
   */
  function createSendBar(host, parent) {
    var root = host.el('div', 'send-bar', parent);
    var title = host.el('div', 'send-title', root);
    host.setText(title, 'Send');
    var slotButtons = [];
    var paramButtons = [];
    var shown = false;
    var slot = null;        // Logic's send, from its display
    var target = null;      // the send asked for, until Logic shows it
    var targetTimer = null;
    var leaveTimer = null;
    var param = null;       // 'dest' or 'level', once known

    function tapButton(label, onTap) {
      var b = host.el('div', 'btn', root);
      host.setText(b, label);
      host.bindPointer(b, function () {
        return {
          start: function () {
            b.className += ' pressed';
            onTap();
          },
          move: function () {},
          end: function () {
            b.className = b.className.replace(/ pressed/g, '');
          }
        };
      });
      return b;
    }

    function press(name, u, ch) {
      var msg = { t: 'btn', name: name, down: true };
      if (u !== undefined) {
        msg.u = u;
        msg.ch = ch;
      }
      host.send(msg);
      host.send({ t: 'btn', name: name, u: msg.u, ch: msg.ch, down: false });
    }

    function goTo(n) {
      if (slot === null || n === (target || slot)) {
        return;
      }
      var from = target || slot;
      var key = n > from ? 'down' : 'up';
      var count = Math.abs(n - from);
      target = n;
      clearTimeout(targetTimer);
      targetTimer = setTimeout(function () {
        target = null;   // Logic didn't get there (no such send): show where it is
        render();
      }, TARGET_WAIT);
      render();
      (function next() {
        press(key);
        if (--count > 0) {
          setTimeout(next, KEY_GAP);
        }
      })();
    }

    function pick(p) {
      host.send({ t: 'btn', name: 'send', down: true });
      setTimeout(function () {
        press('vpot', 0, p.menu);
        setTimeout(function () {
          host.send({ t: 'btn', name: 'send', down: false });
        }, MENU_WAIT);
      }, MENU_WAIT);
      param = p.name;
      render();
    }

    var i;
    for (i = 1; i <= 8; i++) {
      slotButtons.push(tapButton(String(i), (function (n) {
        return function () { goTo(n); };
      })(i)));
    }
    for (i = 0; i < PARAMS.length; i++) {
      paramButtons.push(tapButton(PARAMS[i].label, (function (p) {
        return function () { pick(p); };
      })(PARAMS[i])));
    }

    function mark(b, on) {
      b.className = b.className.replace(/ on/g, '') + (on ? ' on' : '');
    }

    function render() {
      var at = target || slot;
      for (var n = 0; n < slotButtons.length; n++) {
        mark(slotButtons[n], at === n + 1);
      }
      for (n = 0; n < paramButtons.length; n++) {
        mark(paramButtons[n], param === PARAMS[n].name);
      }
    }

    function show(on) {
      if (on === shown) {
        return;
      }
      shown = on;
      root.style.display = on ? 'block' : 'none';
      if (!on) {
        slot = target = null;
      }
      host.shown(on);
    }

    root.style.display = 'none';

    return {
      isShown: function () {
        return shown;
      },

      // A new destination is only proposed (Logic blinks it) until the knob
      // is pressed, so in Destination letting go of a turned knob presses it.
      confirmsOnRelease: function () {
        return shown && param === 'dest';
      },

      // Logic's two-character display.
      assign: function (text) {
        var m = /^S([1-8])$/.exec(text);
        if (m) {
          slot = +m[1];
          if (slot === target) {
            target = null;
            clearTimeout(targetTimer);
          }
          clearTimeout(leaveTimer);
          leaveTimer = null;
          show(true);
          render();
        } else if (shown && !leaveTimer) {
          // It changes a character at a time, and shows "S_" while Send is held.
          leaveTimer = setTimeout(function () {
            leaveTimer = null;
            show(false);
          }, LEAVE_WAIT);
        }
      },

      // What Logic says the knobs change ("Send 2 Parameter: Send 2 Level").
      param: function (p) {
        if (p && p.param !== param && (p.param === 'dest' || p.param === 'level')) {
          param = p.param;
          render();
        }
      },

      // Height for width w: one row, or two on narrow screens (phones).
      height: function (w, rowH) {
        return w < 460 ? 2 * rowH : rowH;
      },

      layout: function (x, y, w, h) {
        host.place(root, x, y, w, h);
        var gap = 4;
        var twoRows = w < 460;
        var rowH = twoRows ? h / 2 : h;
        var bh = Math.min(rowH - 8, 36);
        var by = (rowH - bh) / 2;
        var titleW = twoRows ? 0 : Math.min(50, w * 0.09);
        var paramW = twoRows ? Math.min(110, (w - 3 * gap) / 2) : Math.min(104, w * 0.15);
        var slotsW = twoRows ? w : w - titleW - 2 * paramW - 6 * gap;
        var slotW = Math.min(44, (slotsW - gap) / 8 - gap);
        var font = Math.round(Math.max(10, Math.min(13, paramW / 8))) + 'px';
        title.style.display = twoRows ? 'none' : 'block';
        host.place(title, 0, by, titleW, bh);
        title.style.lineHeight = bh + 'px';
        var bx = twoRows ? gap : titleW + gap;
        for (var n = 0; n < slotButtons.length; n++) {
          host.place(slotButtons[n], bx, by, slotW, bh);
          slotButtons[n].style.lineHeight = (bh - 2) + 'px';
          bx += slotW + gap;
        }
        if (twoRows) {
          bx = gap;
          by += rowH;
        } else {
          bx += 3 * gap;
        }
        for (n = 0; n < paramButtons.length; n++) {
          host.place(paramButtons[n], bx, by, paramW, bh);
          paramButtons[n].style.lineHeight = (bh - 2) + 'px';
          paramButtons[n].style.fontSize = font;
          bx += paramW + gap;
        }
      }
    };
  }

  window.LR = window.LR || {};
  window.LR.createSendBar = createSendBar;
}());
