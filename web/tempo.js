/* Legacy Remote: the project's tempo, in the top bar. Tapping it opens a small keypad, with a
 * Tap key to set the tempo by tapping in time: from the second tap on, Logic follows.
 *
 * The bridge reads the tempo from Logic's control bar and sends { t: 'tempo', v: 120 }, or
 * v: null while it can't tell; then the display is hidden. The page asks for a tempo with the
 * same message, and the bridge answers with the one Logic ended up with.
 *
 * Old-browser safe (ES5). Its own keypad, so that the system's keyboard doesn't push the page
 * around on old devices.
 */
(function () {
  'use strict';

  var LR = window.LR = window.LR || {};
  var MIN = 5, MAX = 990;             // what Logic accepts
  var ANSWER_WAIT = 4000;             // ms to show the tempo asked for before giving up on it
  var HOLD_DELAY = 450, HOLD_EVERY = 110;
  var TAP_RESET = 2000;               // ms: a longer pause between taps starts over
  var TAP_GAPS = 4;                   // the tempo is the average of the last 4 gaps (5 taps)
  // Where each key goes: column, row, columns wide, rows tall
  var KEYS = {
    '1': [0, 0, 1, 1], '2': [1, 0, 1, 1], '3': [2, 0, 1, 1], '+': [3, 0, 1, 2],
    '4': [0, 1, 1, 1], '5': [1, 1, 1, 1], '6': [2, 1, 1, 1],
    '7': [0, 2, 1, 1], '8': [1, 2, 1, 1], '9': [2, 2, 1, 1], '−': [3, 2, 1, 2],
    '0': [0, 3, 3, 1],
    'del': [0, 4, 2, 1], 'set': [2, 4, 2, 1],
    'tap': [0, 5, 4, 1]
  };
  // Tap goes in a column on the right where a row under the others would make the keys too
  // small: on a sideways phone.
  var TAP_SIDE = [4, 0, 1, 5];
  var MIN_KEY = 40;
  var LABELS = { del: 'Clear', set: 'Set', tap: 'Tap' };
  var CLASSES = { '+': 'btn step', '−': 'btn step', del: 'btn clear', set: 'btn set', tap: 'btn tap' };

  function keyClass(name) {
    return CLASSES[name] || 'btn';
  }

  // "106.77", "120": up to 2 decimals, as short as possible
  function format(bpm) {
    return String(Math.round(bpm * 100) / 100);
  }

  // 1 BPM up or down. Logic keeps the decimals: 106.765 goes to 107.765 (see logic_menu.py)
  function step(bpm, direction) {
    return Math.max(MIN, Math.min(MAX, Math.round((bpm + direction) * 10000) / 10000));
  }

  // What the keypad shows after a digit: at most 3. Whole tempos only, as Logic can't be
  // given decimals from outside.
  function type(entry, digit) {
    var next = entry === '0' ? digit : entry + digit;
    return next.length <= 3 ? next : entry;
  }

  // The tempo typed, or null if Logic wouldn't accept it
  function parse(entry) {
    var bpm = parseInt(entry, 10);
    return bpm >= MIN && bpm <= MAX ? bpm : null;
  }

  // The taps (times in ms) that count after a tap at time: the last TAP_GAPS gaps, and only
  // this one after a pause longer than TAP_RESET (or if the clock went back).
  function tap(taps, time) {
    var last = taps.length ? taps[taps.length - 1] : null;
    var kept = last === null || time - last > TAP_RESET || time < last ? [] : taps.slice(-TAP_GAPS);
    kept.push(time);
    return kept;
  }

  // The tempo the taps give, in whole BPM as Logic can only be given those, or null before the
  // second tap
  function tapTempo(taps) {
    if (taps.length < 2) {
      return null;
    }
    var gap = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    if (!(gap > 0)) {
      return null;
    }
    return Math.max(MIN, Math.min(MAX, Math.round(60000 / gap)));
  }

  LR.tempo = { format: format, step: step, type: type, parse: parse, tap: tap, tapTempo: tapTempo };

  /* host: { el, place, setText, bindPointer, send, changed() } (changed: it appeared or went) */
  LR.createTempo = function (host, display) {
    var tempo = null;        // Logic's
    var wanted = null;       // asked for, until the bridge answers
    var wantedTimer = null;
    var entry = '';          // being typed
    var open = false;
    var holdTimer = null;
    var taps = [];
    var keys = {};
    var shade = host.el('div', 'tempo-shade', document.body);
    var panel = host.el('div', 'tempo-panel', document.body);
    var value = host.el('div', 'tempo-value', panel);
    var notice = host.el('div', 'tempo-notice', document.body);
    var noticeTitle = host.el('b', null, notice);
    var noticeText = host.el('div', null, notice);
    var noticeOk = host.el('div', 'btn', notice);
    host.setText(noticeOk, 'OK');

    function current() {
      return wanted !== null ? wanted : tempo;
    }

    function render() {
      var bpm = current();
      host.setText(display, bpm === null ? '' : format(bpm));
      host.setText(value, (entry || (bpm === null ? '' : format(bpm))) + ' BPM');
      value.className = 'tempo-value' + (entry ? ' typing' : '');
      keys.set.className = keyClass('set') + (entry && parse(entry) !== null ? ' on' : '');
    }

    function ask(bpm) {
      wanted = bpm;
      clearTimeout(wantedTimer);
      wantedTimer = setTimeout(function () {
        wanted = null;
        render();
      }, ANSWER_WAIT);
      host.send({ t: 'tempo', v: bpm });
      render();
    }

    function nudge(direction) {
      entry = '';
      var bpm = current();
      if (bpm !== null && step(bpm, direction) !== bpm) {
        ask(step(bpm, direction));
      }
    }

    function stopHold() {
      clearTimeout(holdTimer);
      holdTimer = null;
    }

    function hold(direction, wait) {
      holdTimer = setTimeout(function () {
        nudge(direction);
        hold(direction, HOLD_EVERY);
      }, wait);
    }

    function press(key) {
      if (key === '+' || key === '−') {
        var direction = key === '+' ? 1 : -1;
        nudge(direction);
        stopHold();
        hold(direction, HOLD_DELAY);
      } else if (key === 'del') {
        entry = '';
        render();
      } else if (key === 'tap') {
        entry = '';
        taps = tap(taps, new Date().getTime());
        var tapped = tapTempo(taps);
        if (tapped !== null && tapped !== current()) {
          ask(tapped);
        } else {
          render();
        }
      } else if (key === 'set') {
        var bpm = parse(entry);
        if (bpm !== null) {
          entry = '';
          ask(bpm);
          setOpen(false);
        }
      } else {
        entry = type(entry, key);
        render();
      }
    }

    // The popup uses the keypad's shade, and replaces it.
    function setNotice(on) {
      if (on) {
        setOpen(false);
      }
      notice.style.display = shade.style.display = on ? 'block' : 'none';
    }

    function setOpen(on) {
      open = on && tempo !== null;
      notice.style.display = 'none';
      entry = '';
      taps = [];
      stopHold();
      shade.style.display = panel.style.display = open ? 'block' : 'none';
      if (open) {
        layout();
      }
      render();
    }

    // Under the display, and always inside the screen
    function layout() {
      if (!open) {
        return;
      }
      var W = window.innerWidth, H = window.innerHeight;
      var box = display.getBoundingClientRect();
      var top = Math.round(box.bottom + 8);
      var gap = 6, pad = 10, valueH = 34;
      var high = H - top - 8 - 2 * pad - valueH, wide = W - 16 - 2 * pad;
      var side = (high - 6 * gap) / 6 < MIN_KEY && (wide - 4 * gap) / 5 >= MIN_KEY;
      var columns = side ? 5 : 4, rows = side ? 5 : 6;
      var keyH = Math.floor(Math.min(48, (high - rows * gap) / rows));
      var keyW = Math.floor(Math.min(62, (wide - (columns - 1) * gap) / columns));
      var width = 2 * pad + columns * keyW + (columns - 1) * gap;
      var left = Math.max(8, Math.min(W - width - 8, (box.left + box.right - width) / 2));
      host.place(panel, left, top, width, 2 * pad + valueH + rows * (keyH + gap));
      for (var name in KEYS) {
        if (KEYS.hasOwnProperty(name)) {
          var at = name === 'tap' && side ? TAP_SIDE : KEYS[name];
          var height = at[3] * (keyH + gap) - gap;
          host.place(keys[name], pad + at[0] * (keyW + gap), pad + valueH + gap + at[1] * (keyH + gap),
            at[2] * (keyW + gap) - gap, height);
          keys[name].style.lineHeight = (height - 2) + 'px';
        }
      }
    }

    function addKey(name) {
      var key = keys[name] = host.el('div', keyClass(name), panel);
      host.setText(key, LABELS[name] || name);
      host.bindPointer(key, function () {
        return {
          start: function () {
            press(name);
            if (name !== 'set') {
              key.className = keyClass(name) + ' pressed';
            }
          },
          move: function () {},
          end: function () {
            stopHold();
            if (name !== 'set') {
              key.className = keyClass(name);
            }
          }
        };
      });
    }

    for (var name in KEYS) {
      if (KEYS.hasOwnProperty(name)) {
        addKey(name);
      }
    }
    host.bindPointer(display, function () {
      return { start: function () { setOpen(!open); }, move: function () {}, end: function () {} };
    });
    host.bindPointer(noticeOk, function () {
      return { start: function () { setNotice(false); }, move: function () {}, end: function () {} };
    });
    host.bindPointer(shade, function () {
      return { start: function () { setOpen(false); }, move: function () {}, end: function () {} };
    });
    render();

    return {
      isKnown: function () {
        return tempo !== null;
      },
      layout: layout,
      // The tempo wasn't changed. 'multiple': the project has tempo changes; 'screen': the
      // bridge can't reach Logic's tempo while the Mac's screen is off or locked.
      refused: function (reason) {
        var screen = reason === 'screen';
        host.setText(noticeTitle, screen ? 'The Mac\u2019s screen is off' : 'This project has multiple tempos');
        host.setText(noticeText, screen ? 'Turn it on or unlock it to change the tempo from here.' :
          'Change them directly in Logic, in its Tempo Track or Tempo List.');
        wanted = null;
        clearTimeout(wantedTimer);
        setNotice(true);
      },
      // From the bridge: what Logic shows
      set: function (bpm) {
        var known = tempo !== null;
        tempo = typeof bpm === 'number' ? bpm : null;
        wanted = null;
        clearTimeout(wantedTimer);
        if (known !== (tempo !== null)) {
          display.style.display = tempo === null ? 'none' : '';
          host.changed();
        }
        if (tempo === null && open) {
          setOpen(false);
        }
        render();
      }
    };
  };
}());
