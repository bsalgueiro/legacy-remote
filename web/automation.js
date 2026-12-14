/* Legacy Remote: a track's automation mode. The AUTO button on each strip opens a small
 * pop-up with Off, Read, Touch, Latch and Write.
 *
 * Logic's Mackie Control automation buttons (Read/Off, Touch, Latch, Write) set the mode of
 * the selected track, and light for its mode: none lit is Off. So the AUTO button selects its
 * track as it opens the pop-up, which then ticks the mode Logic lights. Read/Off goes between
 * Read and Off: Off from another mode may take two presses, so each press is checked against
 * the lights.
 *
 * Write erases automation, and Logic says so in an alert on the Mac; until its OK is pressed
 * Logic doesn't answer the surface. So the pop-up asks first, with Logic's words, and the
 * bridge presses that OK. It can only while macOS lets it use Logic's menus (host.menuOk):
 * otherwise Write isn't offered, so that a device can't leave Logic stuck.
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
  // Presses at most: Read/Off may need two. Write only one, as each opens Logic's alert.
  var TRIES = { off: 3, read: 3, touch: 3, latch: 3, write: 1 };
  var SELECT_WAIT = 1000;   // ms for Logic to select the track
  var LIGHTS_WAIT = 250;    // ms for Logic to light the mode after a press or a selection
  var WARNING = '“Write” mode erases multiple parameters in one go without touching ' +
    'anything! In most cases it is better to use “Latch” or “Touch”.';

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
   * led(name): its light, selected(g), select(g), trackName(g), menuOk(): the bridge can
   * use Logic's menus.
   */
  LR.createAutomation = function (host) {
    var shade = host.el('div', 'auto-shade', document.body);
    var box = host.el('div', 'auto-popup', document.body);
    var title = host.el('div', 'auto-title', box);
    var warning = host.el('div', 'auto-warning', box);
    var rows = [];
    var strip = null;     // the strip the pop-up is open for
    var anchor = null;    // where its button is
    var asking = false;   // showing Logic's warning about Write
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
      asking = false;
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
      if (current() === id || tries >= TRIES[id]) {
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

    function choose(id) {
      if (strip === null) {
        return;
      }
      if (id === 'write' && !asking && current() !== 'write') {
        asking = true;
        render();
        return;
      }
      if (id === 'write' && !host.menuOk()) {
        close();       // the bridge can't close Logic's alert any more
        return;
      }
      pick(strip, id);
    }

    function addButton(id, text) {
      var b = host.el('div', 'btn auto-row', box);
      host.setText(b, text);
      host.bindPointer(b, function () {
        return {
          start: function () {
            b.className += ' pressed';
          },
          move: function () {},
          end: function () {
            b.className = b.className.replace(/ pressed/g, '');
            if (id === 'cancel') {
              asking = false;
              render();
            } else {
              choose(id);
            }
          }
        };
      });
      return b;
    }

    for (var i = 0; i < MODES.length; i++) {
      rows.push(addButton(MODES[i].id, MODES[i].label));
    }
    var cancel = addButton('cancel', 'Cancel');
    var useWrite = addButton('write', 'Use Write');
    host.setText(warning, WARNING);
    host.bindPointer(shade, function () {
      return { start: function () {}, move: function () {}, end: close };
    });
    close();

    // The modes to offer: Write only while the bridge can close Logic's alert, or if the
    // track is in Write already (to show it).
    function offered(id) {
      return id !== 'write' || host.menuOk() || (strip !== null && host.selected(strip) && current() === 'write');
    }

    // Under the button, or over it if there isn't room, and always inside the screen
    function layout() {
      var W = window.innerWidth, H = window.innerHeight;
      var pad = 8, gap = 6, titleH = 26, n, count = 0;
      var width = Math.min(asking ? 260 : 200, W - 16);
      var rowH, height, warnH = 0;
      warning.style.display = asking ? 'block' : 'none';    // shown, to be measured
      if (asking) {
        rowH = 40;
        warning.style.width = (width - 2 * pad) + 'px';
        warning.style.height = 'auto';
        warnH = warning.offsetHeight;
        height = 2 * pad + titleH + warnH + gap + rowH;
      } else {
        for (n = 0; n < MODES.length; n++) {
          count += offered(MODES[n].id) ? 1 : 0;
        }
        rowH = Math.max(30, Math.min(42, Math.floor((H - 16 - 2 * pad - titleH - count * gap) / count)));
        height = 2 * pad + titleH + count * (rowH + gap);
      }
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
      if (asking) {
        host.place(warning, pad, pad + titleH, width - 2 * pad, warnH);
        var half = (width - 2 * pad - gap) / 2;
        host.place(cancel, pad, pad + titleH + warnH + gap, half, rowH);
        host.place(useWrite, pad + half + gap, pad + titleH + warnH + gap, half, rowH);
      }
      cancel.style.display = useWrite.style.display = asking ? 'block' : 'none';
      cancel.style.lineHeight = useWrite.style.lineHeight = (rowH - 2) + 'px';
      var at = 0;
      for (n = 0; n < rows.length; n++) {
        var show = !asking && offered(MODES[n].id);
        rows[n].style.display = show ? 'block' : 'none';
        if (show) {
          host.place(rows[n], pad, pad + titleH + at * (rowH + gap), width - 2 * pad, rowH);
          rows[n].style.lineHeight = (rowH - 2) + 'px';
          at++;
        }
      }
    }

    // Ticks the mode of the strip it's open for, when that is the selected track (Logic
    // shows no other track's).
    function render() {
      if (strip === null) {
        return;
      }
      var name = host.trackName(strip);
      host.setText(title, asking ? 'Use Write Mode?' : (name ? name + ': ' : '') + 'Automation');
      var shown = host.selected(strip) ? current() : null;
      for (var n = 0; n < MODES.length; n++) {
        rows[n].className = 'btn auto-row m-' + MODES[n].id + (MODES[n].id === shown ? ' here' : '');
      }
      useWrite.className = 'btn auto-row auto-write';
      layout();
    }

    return {
      open: function (g, button) {
        turn++;
        strip = g;
        asking = false;
        anchor = button.getBoundingClientRect();
        if (!host.selected(g)) {
          host.select(g);
        }
        shade.style.display = box.style.display = 'block';
        render();
      },
      close: close,
      isOpen: function () {
        return strip !== null;
      },
      // Lights, the selection or the menus changed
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
