/* Legacy Remote: a track's automation mode. The AUTO button on each strip opens a small
 * pop-up with Off, Read, Touch, Latch and Write.
 *
 * Logic's Mackie Control automation buttons (Read/Off, Touch, Latch, Write) set the mode of
 * the selected track, and light for its mode: none lit is Off. So the AUTO button selects its
 * track as it opens the pop-up, which then ticks the mode Logic lights. Read/Off goes between Read and Off: Off from
 * another mode may take two presses, so each press is checked against the lights.
 *
 * Old-browser safe (ES5).
 */
(function () {
  'use strict';

  var LR = window.LR = window.LR || {};

  var MODES = [
    { id: 'off', label: 'Off', button: 'OFF', short: 'Off' },
    { id: 'read', label: 'Read', button: 'READ', short: 'Rd' },
    { id: 'touch', label: 'Touch', button: 'TOUCH', short: 'Tch' },
    { id: 'latch', label: 'Latch', button: 'LATCH', short: 'Ltc' },
    { id: 'write', label: 'Write', button: 'WRITE', short: 'Wr' }
  ];
  // The Mackie button for each mode
  var PRESS = { off: 'read_off', read: 'read_off', touch: 'touch', latch: 'latch', write: 'write' };
  var SELECT_WAIT = 1000;   // ms for Logic to select the track
  var LIGHTS_WAIT = 250;    // ms for Logic to light the mode after a press or a selection
  var TRIES = 3;

  function modeOf(id) {
    for (var i = 0; i < MODES.length; i++) {
      if (MODES[i].id === id) {
        return MODES[i];
      }
    }
    return MODES[0];
  }

  /*
   * host: el, place, setText, bindPointer, tap(name): press a global button,
   * led(name): its light, selected(g), select(g), trackName(g).
   */
  LR.createAutomation = function (host) {
    var shade = host.el('div', 'auto-shade', document.body);
    var box = host.el('div', 'auto-popup', document.body);
    var title = host.el('div', 'auto-title', box);
    var rows = [];
    var strip = null;     // the strip the pop-up is open for
    var turn = 0;         // a newer pick stops an older one that is still waiting

    // The selected track's mode, from the lights
    function current() {
      if (host.led('write')) {
        return 'write';
      }
      if (host.led('latch')) {
        return 'latch';
      }
      if (host.led('touch')) {
        return 'touch';
      }
      return host.led('read_off') ? 'read' : 'off';
    }

    function close() {
      strip = null;
      shade.style.display = box.style.display = 'none';
    }

    function later(mine, ms, f) {
      setTimeout(function () {
        if (mine === turn) {
          f();
        }
      }, ms);
    }

    function apply(mine, id, tries) {
      if (current() === id || tries >= TRIES) {
        return;
      }
      host.tap(PRESS[id]);
      later(mine, LIGHTS_WAIT, function () {
        apply(mine, id, tries + 1);
      });
    }

    function pick(g, id) {
      var mine = ++turn;
      close();
      if (host.selected(g)) {
        apply(mine, id, 0);
        return;
      }
      host.select(g);
      var waited = 0;
      (function wait() {
        if (host.selected(g)) {
          later(mine, LIGHTS_WAIT, function () {
            apply(mine, id, 0);
          });
        } else if (waited < SELECT_WAIT) {
          waited += 50;
          later(mine, 50, wait);
        }
      }());
    }

    function addRow(mode) {
      var b = host.el('div', 'btn auto-row', box);
      host.setText(b, mode.label);
      host.bindPointer(b, function () {
        return {
          start: function () {
            b.className += ' pressed';
          },
          move: function () {},
          end: function () {
            b.className = b.className.replace(/ pressed/g, '');
            if (strip !== null) {
              pick(strip, mode.id);
            }
          }
        };
      });
      rows.push(b);
    }

    for (var i = 0; i < MODES.length; i++) {
      addRow(MODES[i]);
    }
    host.bindPointer(shade, function () {
      return { start: function () {}, move: function () {}, end: close };
    });
    close();

    // Ticks the mode of the strip it's open for, when that is the selected track (Logic
    // shows no other track's).
    function render() {
      if (strip === null) {
        return;
      }
      var shown = host.selected(strip) ? current() : null;
      for (var n = 0; n < MODES.length; n++) {
        rows[n].className = 'btn auto-row m-' + MODES[n].id + (MODES[n].id === shown ? ' here' : '');
      }
    }

    // Under the button, or over it if there isn't room, and always inside the screen
    function layout(anchor) {
      var W = window.innerWidth, H = window.innerHeight;
      var pad = 8, gap = 6, titleH = 26;
      var rowH = Math.max(30, Math.min(42, Math.floor((H - 16 - 2 * pad - titleH - MODES.length * gap) / MODES.length)));
      var width = Math.min(200, W - 16);
      var height = 2 * pad + titleH + MODES.length * (rowH + gap);
      var top = anchor.bottom + 6;
      if (top + height > H - 8) {
        top = anchor.top - 6 - height;
      }
      top = Math.max(8, Math.min(H - height - 8, top));
      var left = Math.max(8, Math.min(W - width - 8, (anchor.left + anchor.right - width) / 2));
      host.place(shade, 0, 0, W, H);
      host.place(box, Math.round(left), Math.round(top), width, height);
      host.place(title, pad, pad, width - 2 * pad, titleH);
      title.style.lineHeight = titleH + 'px';
      for (var n = 0; n < rows.length; n++) {
        host.place(rows[n], pad, pad + titleH + n * (rowH + gap), width - 2 * pad, rowH);
        rows[n].style.lineHeight = (rowH - 2) + 'px';
      }
    }

    return {
      open: function (g, button) {
        turn++;
        strip = g;
        if (!host.selected(g)) {
          host.select(g);
        }
        var name = host.trackName(g);
        host.setText(title, (name ? name + ': ' : '') + 'Automation');
        shade.style.display = box.style.display = 'block';
        layout(button.getBoundingClientRect());
        render();
      },
      close: close,
      isOpen: function () {
        return strip !== null;
      },
      // Lights or the selection changed
      update: render,
      // What a strip's button shows: its mode if it's the selected track's, else AUTO.
      label: function (g) {
        if (!host.selected(g)) {
          return { cls: '', text: 'AUTO', short: 'Aut' };
        }
        var mode = modeOf(current());
        return { cls: ' m-' + mode.id, text: mode.button, short: mode.short };
      }
    };
  };
}());
