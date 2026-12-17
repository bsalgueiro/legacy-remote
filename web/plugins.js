/*
 * The Plug-ins view: the selected track's plug-ins as tiles, and a plug-in's
 * settings as tiles you drag sideways. The Channel EQ opens as a graph
 * (eq.js); the Compressor, Noise Gate, DeEsser 2, Adaptive Limiter and Gain as
 * graphs and knobs (comp.js, gate.js, deess.js, limit.js, gain.js: see GRAPHS); "Controls"
 * shows their settings as tiles.
 *
 * Logic shows all this on the Mackie displays; display.js readPlugin() says
 * what they hold. Logic redraws them piece by piece, so the view waits until
 * they are still (settle) and then takes one step:
 * - every track's plug-ins, one slot at a time ("P1".."P8", Plug-in pressed once;
 *   Up and Down step the slot): read slots 1 to 8 there, and show the selected
 *   track's as its list. A tap steps to its slot and presses the track's knob,
 *   which opens it. (Logic's own list of the selected track's plug-ins, "PL",
 *   doesn't follow the selected track, as recorded with Logic 11: it keeps
 *   another track's or stays blank. So it only leads to the view above.);
 * - names without values (Name/Value is off): press Name/Value;
 * - the first unit's values on every unit (a quirk of Logic's after opening a
 *   plug-in): press Name/Value, which leads to the step above;
 * - settings: show them.
 * Until then the tiles stay as they were. Only the device in use presses
 * anything, and only a few times, so it can't go round in circles.
 *
 * After a knob turned, Logic may put the old value back: so once it's still the
 * view presses Name/Value twice as well, and Logic redraws everything.
 *
 * ES5 only.
 */
(function () {
  'use strict';

  var display = window.LR.display;
  var LEAVE_WAIT = 600;     // ms Logic must be out of these views before the panel closes
  var QUIET = 150;          // ms without changes that the displays count as still
  var QUIET_MAX = 600;      // ...and the longest to wait for that (a value may never be still)
  var TURN_WAIT = 1200;     // ms after the last turn that Logic still shows its long name
  var EQ_NAMES_WAIT = 1200; // ms the EQ graph gets to turn Name/Value on again by itself
  var OPEN_WAIT = 3000;     // ms for Logic to show what was asked for
  var LOAD_WAIT = 15000;    // ...and to open a plug-in: some take long
  var PRESS_GAP = 300;      // ms between presses of the view's own
  var PRESS_MAX = 6;        // most of those...
  var PRESS_TIME = 8000;    // ...in this many ms
  var STEP_PX = 8;          // drag distance per knob step
  var HEAD_H = 40;
  var TILE_W = 150;
  var TILE_H = 58;
  var KNOB_W = 104;         // a setting as a knob (a plug-in without a view of its own)
  var KNOB_W_SHORT = 84;    // ...on a short panel (a phone), narrower
  var KNOB_H = 120;         // ...as tall as this, or less on a short screen
  var GAP = 6;
  var SWITCH_W = 54;        // the On/Off switch at the left of a plug-in slot
  var SLOT_H = 40;          // the list of plug-ins: one under the other, as in Logic's strip
  var SLOT_W = 190;         // ...at most this wide
  var SLOT_PAD = 24;        // ...and this far in from the panel's sides (half that at the top)
  var SLOT_SWITCH_W = 32;   // a slot's power switch, at its left
  var SLOTS = 8;            // a track's insert slots
  var STEP_WAIT = 500;      // ms for Logic to show the next slot (Up, Down)...
  var STEP_SETTLE = 80;     // ...and after it did, for its names to come too
  var STEP_MAX = 24;        // most steps to read or reach a slot
  var SWITCH_WAIT = 500;    // ms after switching a plug-in on or off before opening it again
  var HOLD_MAX = 20000;     // ms the page stays as it was at most, while switching

  /*
   * host.el, host.place, host.setText, host.bindPointer, host.send(msg),
   * host.tap(name): press and release a button, host.lcd(): Logic's displays as
   * sent ([unit][line]), host.trackName(): the selected track, host.names(): the first display's
   * track names from the Volume view ('' if not known), host.shown(on).
   */
  function createPluginView(host, parent) {
    var root = host.el('div', 'plugins', parent);
    var head = host.el('div', 'plugins-head', root);
    var back = host.el('div', 'btn plugins-back', head);
    host.el('span', 'plugins-back-arrow', back);   // a chevron, drawn in style.css
    var backText = host.el('span', '', back);
    host.setText(backText, 'Plug-ins');
    var BACK_W = 116, BACK_SHORT = 40;   // px; only the arrow where the head is narrow
    var NARROW = 480;
    var power = host.el('div', 'btn plugins-power', head);   // the open plug-in on or off
    host.el('span', 'plugins-power-ring', power);           // a power symbol, drawn in style.css
    host.el('span', 'plugins-power-bar', power);
    var title = host.el('div', 'plugins-title', head);
    var prev = host.el('div', 'btn', head);
    host.setText(prev, '◀');
    var next = host.el('div', 'btn', head);
    host.setText(next, '▶');
    var modeBtn = host.el('div', 'btn plugins-mode', head);   // a Compressor: its view or every control
    host.setText(modeBtn, 'Controls');
    var MODE_W = 84, MODE_SHORT = 48;   // px; "Ctrl" where the head is narrow
    var fullBtn = host.el('div', 'btn plugins-full', head);  // over the whole strips area, or back
    for (var corner = 0; corner < 4; corner++) {
      host.el('i', 'c' + corner, fullBtn);                   // four corners, drawn in style.css
    }
    var full = false;
    var body = host.el('div', 'plugins-body', root);
    var note = host.el('div', 'plugins-note', body);
    var spinner = host.el('div', 'plugins-spinner', body);   // while Logic gets there
    var tiles = [];
    // A plug-in without a view of its own: its settings as the plug-in views' knobs
    // (plugui.js), navy as they are, instead of tiles. A setting that is On or Off is a
    // button. A browser without a canvas keeps the tiles.
    var ui = window.LR.plugUI && document.createElement('canvas').getContext ?
      window.LR.plugUI.create({ el: host.el, place: host.place, setText: host.setText,
        bindPointer: host.bindPointer, dragging: function (on) { dragging = on; } }) : null;
    var knobsRoot = ui ? host.el('div', 'pu grid pu-generic', body) : null;
    var cells = [];           // a knob and a button for each place on the page
    var cell = { w: KNOB_W, h: KNOB_H, cols: 1 };
    var shown = false;
    var view = null;          // 'plugin', 'eq' or 'instrument'
    var assigned = '';        // Logic's two characters
    var leaveTimer = null;
    var mine = false;         // this device is the one in use: only it presses buttons,
                              // so two open pages don't undo each other's presses
    var waiting = null;       // 'list' or 'settings': asked for, not shown by Logic yet
    var waitingSince = 0;
    var listTrack = null;     // the selected track when Logic's list or plug-in was shown
    var acrossLine = '';      // the names Logic shows with every track's plug-ins
    var inSlots = {};         // each track's plug-ins read where Logic shows every track's:
                              // { 'DMB-Ra': { u: 0, ch: 0, slots: { 2: '*DeEs2' } } }
    var read = false;         // slots 1-8 were all read since the list was asked for
    var walk = null;          // stepping through the slots (see walkTo)
    var kind = '';            // what the tiles show: 'list' or 'settings'
    var plugin = '';          // the open plug-in's name
    var problem = '';         // why there is nothing to show
    var settleTimer = null;
    var changedAt = 0;        // the first change since the displays were last still
    var presses = [];         // when the view pressed a button by itself
    var redraw = false;       // values may be old: have Logic redraw them
    var redrawing = false;    // Name/Value was turned off for that
    var turned = null;        // the setting being turned: { u, ch, from: its value before }
    var turnedAt = 0;
    var dragging = false;
    var placed = [];          // each tile's last position, so it isn't set again
    var items = [];           // what the tiles show
    var page = 0;
    var perPage = 1;          // tiles a page (settings)
    var slotsPerPage = 1;     // plug-ins a page (the list)
    var slot = { h: SLOT_H, w: SLOT_W, rows: 1 };   // the list's slots, as laid out

    function pageSize() {
      return kind === 'list' ? slotsPerPage : perPage;
    }
    var size = { w: 0, h: 0 };
    var eq = null;
    var tilesWanted = false;  // the Compressor as tiles, not as its graph
    var headKey = '';         // how the head's buttons were last placed
    var opened = null;        // the plug-in opened from the list: { item, track, eq }
    var switching = null;     // switching it on or off (see switchOpen)
    var holding = 0;          // since when the page stays as it was (see hold)
    var holdTimer = null;
    var cover = null;

    var graphOpts = {
      parent: body, el: host.el, place: host.place, setText: host.setText,
      bindPointer: host.bindPointer,
      turn: function (item, steps) {
        turn(item);
        host.send({ t: 'vpot', u: item.u, ch: item.ch, d: Math.max(-15, Math.min(15, steps)) });
      },
      press: function (item) {
        turn(item);
        knob(item, true);
        knob(item, false);
      },
      dragging: function (on) {
        dragging = on;
      },
      meter: function () {
        return host.meter ? host.meter() : -1;
      }
    };
    // Plug-ins drawn as a graph of their own instead of tiles. Each view file adds
    // window.LR.create<Name>View and, in window.LR[lib], a test by the plug-in's name
    // and one by its settings (for a plug-in opened on the Mac, which has no name).
    var GRAPHS = [
      { create: 'createCompView', lib: 'comp', isIt: 'isCompressor', looksLike: 'looksLikeCompressor' },
      { create: 'createGateView', lib: 'gate', isIt: 'isNoiseGate', looksLike: 'looksLikeNoiseGate' },
      { create: 'createDeessView', lib: 'deess', isIt: 'isDeEsser', looksLike: 'looksLikeDeEsser' },
      { create: 'createLimitView', lib: 'limit', isIt: 'isLimiter', looksLike: 'looksLikeLimiter' },
      { create: 'createGainView', lib: 'gain', isIt: 'isGain', looksLike: 'looksLikeGain' }
    ];
    var graphs = [];
    for (var gi = 0; gi < GRAPHS.length; gi++) {
      var g = GRAPHS[gi];
      if (window.LR[g.create] && window.LR[g.lib]) {
        graphs.push({ view: window.LR[g.create](graphOpts), lib: window.LR[g.lib], isIt: g.isIt,
                      looksLike: g.looksLike });
      }
    }

    // The graph view for the open plug-in, if it has one. The settings shown tell
    // first: the name may be one the views don't know (a bypassed plug-in's is
    // shorter: "*DeEs2") or still the plug-in's before, while Logic redraws.
    function graphFor(plugin, items) {
      var k, g;
      for (k = 0; k < graphs.length; k++) {
        g = graphs[k];
        if (g.lib[g.looksLike](items)) {
          return g.view;
        }
      }
      for (k = 0; plugin && k < graphs.length; k++) {
        g = graphs[k];
        if (g.lib[g.isIt](plugin)) {
          return g.view;
        }
      }
      return null;
    }

    function eachGraph(fn) {
      for (var k = 0; k < graphs.length; k++) {
        fn(graphs[k].view);
      }
    }

    function onTap(b, fn) {
      host.bindPointer(b, function () {
        return {
          start: function () {
            b.className += ' pressed';
            fn();
          },
          move: function () {},
          end: function () {
            b.className = b.className.replace(/ pressed/g, '');
          }
        };
      });
    }

    function time() {
      return new Date().getTime();
    }

    // Something was asked for: forget what was there.
    function ask(what, keep) {
      mine = true;
      listTrack = null;
      stopWalk();
      switching = null;
      if (what === 'list') {
        opened = null;
        hold(false);
      }
      if (what === 'list' && !keep) {
        read = false;         // read them again: they may have changed on the Mac
      }
      waiting = what;
      waitingSince = time();
      presses = [];
      redraw = redrawing = false;
      turned = null;
      items = [];
      kind = problem = '';
      page = 0;
      tilesWanted = false;
      if (eq && !holding) {     // (held: the EQ stays shown, and reads Logic again after)
        eq.stop();
      }
      changed();
      render();
    }

    onTap(back, function () {
      ask('list');
      host.tap('plugin');
    });
    onTap(prev, function () {
      page = Math.max(0, page - 1);
      render();
    });
    onTap(next, function () {
      page = Math.min(Math.ceil(items.length / pageSize()) - 1, page + 1);
      render();
    });
    onTap(power, switchOpen);
    onTap(modeBtn, function () {
      tilesWanted = !tilesWanted;
      render();
    });
    onTap(fullBtn, function () {
      setFull(!full);
    });

    // Full screen: the view takes the whole area of the strips (the host lays it out).
    function setFull(on) {
      if (on !== full) {
        full = on;
        fullBtn.className = 'btn plugins-full' + (on ? ' is-full' : '');   // not 'on': no lit button
        root.className = root.className.replace(/ full/g, '') + (on ? ' full' : '');
        if (host.fullScreen) {
          host.fullScreen(on);
        }
      }
    }

    function knob(item, down) {
      host.send({ t: 'btn', name: 'vpot', u: item.u, ch: item.ch, down: down });
    }

    // Switch a plug-in on or off: SHIFT + its knob (Logic's "mute").
    function toggle(item) {
      host.send({ t: 'btn', name: 'shift', down: true });
      knob(item, true);
      knob(item, false);
      host.send({ t: 'btn', name: 'shift', down: false });
    }

    // A tile: tap it (a plug-in: open it; a setting: press its knob), or drag
    // it sideways (a setting: turn its knob).
    function makeTile() {
      var t = { root: host.el('div', 'btn plugin-tile', body), item: null };
      t.label = host.el('div', 'tile-label', t.root);
      t.value = host.el('div', 'tile-value', t.root);
      t.toggle = host.el('div', 'tile-switch', t.root);
      host.bindPointer(t.root, function () {
        var startX, sent, moved, onSwitch, item;
        return {
          start: function (x) {
            startX = x;
            sent = 0;
            moved = false;
            item = t.item;    // stays this one, whatever the tile shows meanwhile
            var r = t.root.getBoundingClientRect();
            onSwitch = !!(item && item.slot) && x < r.left + SLOT_SWITCH_W + 4;
            t.root.className += ' pressed';
          },
          move: function (x) {
            if (!item || item.slot || kind !== 'settings' || waiting) {
              return;
            }
            if (Math.abs(x - startX) > 6) {
              moved = true;
            }
            var steps = Math.round((x - startX) / STEP_PX);
            if (steps !== sent) {
              dragging = true;
              turn(item);
              host.send({ t: 'vpot', u: item.u, ch: item.ch, d: Math.max(-15, Math.min(15, steps - sent)) });
              sent = steps;
            }
          },
          end: function () {
            t.root.className = t.root.className.replace(/ pressed/g, '');
            dragging = false;
            if (!item || moved || waiting || (item.slot ? 'list' : 'settings') !== kind) {
              return;
            }
            if (onSwitch) {
              mine = true;
              walkTo(item.slot, function (ok) {
                if (ok) {
                  toggle(item);
                }
              });
            } else if (item.slot) {
              openSlot(item);
            } else {
              turn(item);
              knob(item, true);
              knob(item, false);
            }
          }
        };
      });
      return t;
    }

    function makeCell(i) {
      var c = { item: null, was: '' };
      function turnIt(steps) {
        if (c.item && kind === 'settings' && !waiting) {
          turn(c.item);
          host.send({ t: 'vpot', u: c.item.u, ch: c.item.ch, d: Math.max(-15, Math.min(15, steps)) });
        }
      }
      function pressIt() {
        if (c.item && kind === 'settings' && !waiting) {
          turn(c.item);
          knob(c.item, true);
          knob(c.item, false);
        }
      }
      c.knob = ui.knob(knobsRoot, { label: '', onTurn: turnIt, onTap: pressIt });
      c.toggle = ui.toggle(knobsRoot, { label: ' ', onTurn: turnIt, onTap: pressIt });
      cells[i] = c;
      return c;
    }

    // Logic's ring for a setting: where it is (0-1, or null where Logic shows none) and
    // where the ring starts (the middle, for a setting that goes both ways).
    function ringOf(item) {
      var v = host.vpot ? host.vpot(item.u, item.ch) : 0;
      var pos = v & 0x0F;
      return { f: pos ? (Math.min(pos, 11) - 1) / 10 : null, from: ((v >> 4) & 3) === 1 ? 0.5 : 0 };
    }

    function isSwitch(text) {
      return /^\s*(on|off)\s*$/i.test(text || '');
    }

    // The settings of this page as knobs and buttons; false: tiles instead.
    function renderKnobs(first, per, on) {
      if (!knobsRoot) {
        return false;
      }
      knobsRoot.style.display = on ? 'block' : 'none';
      if (!on) {
        return false;
      }
      for (var i = 0; i < per || i < cells.length; i++) {
        var item = i < per ? items[first + i] : null;
        if (!item && i >= cells.length) {
          break;
        }
        var c = cells[i] || makeCell(i);
        c.item = item || null;
        var sw = !!item && isSwitch(item.value);
        c.knob.show(!!item && !sw);
        c.toggle.show(sw);
        if (!item) {
          continue;
        }
        var x = GAP + (i % cell.cols) * (cell.w + GAP), y = GAP + Math.floor(i / cell.cols) * (cell.h + GAP);
        var at = x + ':' + y + ':' + cell.w + ':' + cell.h + ':' + sw;
        if (c.at !== at) {
          c.at = at;
          (sw ? c.toggle : c.knob).layout(x, y, cell.w, cell.h);
        }
        if (sw) {
          host.setText(c.toggle.label, item.label);
          c.toggle.set(item.value, /on/i.test(item.value));
        } else {
          var r = ringOf(item);
          var was = item.label + '|' + item.value + '|' + r.f + '|' + r.from;
          if (c.was !== was) {
            c.was = was;
            c.knob.set({ label: item.label, text: item.value || '–', f: r.f, from: r.from });
          }
        }
      }
      return true;
    }

    // Open a slot's plug-in from the list: the Channel EQ with EQ, any other by
    // stepping to its slot and pressing the track's knob.
    function openSlot(item) {
      var isEq = display.isChannelEq(item.value);
      plugin = item.value;
      ask('settings');
      opened = { item: item, track: host.trackName ? host.trackName() : '', eq: isEq };
      if (isEq) {
        host.tap('eq');
        return;
      }
      walkTo(item.slot, function (ok) {
        if (ok) {
          knob(item, true);
          knob(item, false);
        } else {
          waiting = null;
          problem = 'Logic isn’t showing the plug-ins. Tap Plug-ins to try again.';
          render();
        }
      });
    }

    // ----- the open plug-in on or off -----
    //
    // Logic has no way to switch the open plug-in over Mackie Control (as tried with
    // Logic 11: no Bypass among its settings; Shift + a knob switches nothing; Mute
    // mutes the track). So the power button does what the list's switch does, out of
    // sight: Plug-in, to every track's plug-ins; Up or Down to its slot; Shift + the
    // track's knob; then opens it again. Its state is the "*" read with the list.

    // Is the open plug-in on? null if the view doesn't know which slot it is in
    // (opened on the Mac, or another track's since).
    function openOn() {
      if (!opened || !opened.track || (listTrack !== null && listTrack !== opened.track)) {
        return null;
      }
      var rec = inSlots[opened.track], raw = rec && rec.slots[opened.item.slot];
      if (raw === undefined || raw === '' || /^-+$/.test(raw)) {
        return opened.item.on;
      }
      return raw.charAt(0) !== '*';
    }

    // Note the slot as on or off, until Logic's displays say again.
    function noteOn(on) {
      var rec = inSlots[opened.track], name = opened.item.value;
      opened.item.on = on;
      if (rec) {
        rec.slots[opened.item.slot] = on ? name : '*' + name;
      }
    }

    function switchOpen() {
      var on = openOn();
      if (on === null || switching || waiting || walk) {
        return;
      }
      mine = true;
      presses = [];
      turned = null;
      redraw = redrawing = false;
      switching = { stage: 'leave', since: time(), was: on };
      noteOn(!on);              // shows at once; put back if it can't be done
      hold(true);
      host.tap('plugin');
      changed();
      render();
    }

    // While it switches, the page stays as it was: Logic goes through every track's
    // plug-ins and back, and would make the strips and this view flash. The plug-in
    // stays shown (covered, so a touch can't turn another track's knob meanwhile), and
    // all catches up once Logic shows it again (see settle), or after HOLD_MAX.
    function hold(on) {
      if (!!holding === on) {
        return;
      }
      holding = on ? time() : 0;
      if (on && !cover) {
        cover = host.el('div', 'plugins-cover', root);   // over the EQ's graph too
        host.bindPointer(cover, function () {
          return { start: function () {}, move: function () {}, end: function () {} };
        });
        placeCover();
      }
      setVisible(cover, on);
      if (host.hold) {
        host.hold(on);
      }
      clearTimeout(holdTimer);
      holdTimer = on ? setTimeout(function () {
        hold(false);
        render();
      }, HOLD_MAX) : null;
    }

    function placeCover() {
      if (cover && size.w) {
        host.place(cover, 0, HEAD_H, size.w, size.h);
      }
    }

    // It couldn't be done: back to the list, with why.
    function switchFailed() {
      hold(false);
      noteOn(switching.was);
      switching = null;
      opened = null;
      stopWalk();
      waiting = null;
      items = [];
      kind = '';
      problem = 'Logic isn’t showing the plug-ins. Tap Plug-ins to try again.';
    }

    // One step of switching, once the displays are still: now, what they show.
    function stepSwitch(now) {
      var s = switching, t = time();
      if (s.stage === 'leave') {
        if (now.kind === 'across') {
          s.stage = 'walk';
          walkTo(opened.item.slot, function (ok) {
            if (switching !== s) {
              return;
            }
            if (!ok) {
              switchFailed();
              render();
              return;
            }
            toggle(opened.item);
            s.stage = 'switched';
            s.since = time();
            again(SWITCH_WAIT);
          });
        } else if (now.kind === 'list') {
          if (!press('plugin')) {            // Logic's own list: once more (see the top)
            switchFailed();
          }
        } else if (t - s.since > OPEN_WAIT) {
          switchFailed();
        } else {
          again(QUIET * 2);
        }
      } else if (s.stage === 'switched') {
        if (t - s.since < SWITCH_WAIT) {
          again(s.since + SWITCH_WAIT - t);
          return;
        }
        // Logic's message ("Insert 6 Bypass (Gain (s))") covers the track names for a
        // moment: wait for every track's plug-ins to show again.
        if (!acrossSlot() && t - s.since < OPEN_WAIT) {
          again(QUIET * 2);
          return;
        }
        noteSlots();            // on or off, as Logic now shows it (the EQ opens without stepping)
        var item = opened.item;
        switching = null;
        openSlot(item);
      }
    }

    // A setting is changed here.
    function turn(item) {
      mine = true;
      if (!turned || turned.u !== item.u || turned.ch !== item.ch) {
        turned = { u: item.u, ch: item.ch, from: item.value };
      }
      turnedAt = time();
      redraw = true;
      redrawing = false;
      changed();
    }

    // ----- following Logic's displays -----

    function changed() {
      var t = time();
      changedAt = changedAt || t;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(settle, Math.max(0, Math.min(QUIET, changedAt + QUIET_MAX - t)));
    }

    // Look again later, without a change.
    function again(ms) {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(settle, ms);
    }

    // Press a button for the user. Returns 'done', 'later' (too soon after the last
    // one: settle() comes back to it), or '' when it was done too often already.
    function press(name) {
      var t = time();
      while (presses.length && t - presses[0] > PRESS_TIME) {
        presses.shift();
      }
      if (!mine || presses.length >= PRESS_MAX) {
        return '';
      }
      var wait = presses.length ? presses[presses.length - 1] + PRESS_GAP - t : 0;
      if (wait > 0) {
        again(wait);
        return 'later';
      }
      presses.push(t);
      host.tap(name);
      again(OPEN_WAIT);     // in case Logic doesn't react
      return 'done';
    }

    function settle() {
      settleTimer = null;
      changedAt = 0;
      if (!shown || leaveTimer) {
        return;
      }
      var t = time(), pressed;
      if (turned) {
        // Logic's long name covers the names around it: wait until it's gone.
        if (dragging || t - turnedAt < TURN_WAIT) {
          again(Math.max(50, turnedAt + TURN_WAIT - t));
          return;
        }
        turned = null;
      }
      var now = readNow(host.lcd(), waiting === 'list');
      var graph = !!eq && eq.isOpen();
      if (switching) {
        stepSwitch(now);
        render();
        return;
      }
      if (now.plugin) {
        plugin = now.plugin;
      }
      var late = waiting && t - waitingSince > (waiting === 'settings' ? LOAD_WAIT : OPEN_WAIT);
      if (now.kind === 'wait') {
        waiting = late ? null : waiting;
        problem = late ? 'Logic isn\u2019t showing anything here. Tap Plug-ins to try again.' : '';
      } else if (now.kind === 'across' && view === 'plugin') {
        // Every track's plug-ins, a slot at a time: the list is read here.
        if (!walk) {
          noteSlots();
        }
        if (walk || (waiting === 'settings' && !late)) {
          problem = '';                           // stepping, or the plug-in still opening
        } else if (mine && !read) {             // (asked for: read again, see ask)
          readSlots();
        } else {
          showList();
        }
      } else if (now.kind === 'across') {
        // The EQ once more, on the way to the selected track's.
        if (waiting === 'settings' && !late) {
          if (!press(view)) {
            waiting = null;
            problem = 'Tap Plug-ins for the selected track\u2019s plug-ins.';
          }
        } else {
          waiting = null;
          items = [];
          problem = 'Tap Plug-ins for the selected track\u2019s plug-ins.';
        }
      } else if (now.kind === 'list') {
        // Logic's own list: Plug-in once more, to every track's (see the top).
        if (waiting !== 'settings' || late) {     // else the plug-in is still opening
          redrawing = false;
          plugin = '';
          if (!press('plugin')) {
            waiting = null;
            items = [];
            kind = '';
            problem = 'Tap Plug-ins for the selected track\u2019s plug-ins.';
          }
        }
      } else if (waiting === 'list' && !late && now.kind !== 'names') {
        problem = '';                             // still the plug-in from before
      } else if (graph) {
        // The EQ graph has Logic redraw by itself: only help if the values stay away.
        waiting = null;
        kind = 'settings';
        items = [];
        redraw = redrawing = false;
        if (now.kind === 'names' && t - namesSince(t) >= EQ_NAMES_WAIT) {
          press('name_value');
        } else if (now.kind === 'names') {
          again(EQ_NAMES_WAIT);
        }
      } else if (now.kind === 'names') {
        redraw = false;
        pressed = press('name_value');
        if (pressed) {
          redrawing = true;
        } else if (display.isInsertNames(now.items)) {
          waiting = null;
          items = [];
          problem = 'Tap Plug-ins for the selected track\u2019s plug-ins.';
        } else {
          redrawing = false;
          take('settings', now.items);            // names are better than nothing
        }
      } else {
        pressed = (now.kind === 'repeated' || redraw) && !redrawing ? press('name_value') : '';
        if (pressed) {
          redrawing = pressed === 'done';
        } else {
          redraw = redrawing = false;
          take('settings', now.items);
        }
      }
      if (now.kind !== 'names') {
        namesAt = 0;
      }
      if (waiting && !settleTimer) {
        again(OPEN_WAIT + 50);
      }
      if (holding && !waiting) {
        hold(false);          // switched, and the plug-in is open again (or a problem shows)
      }
      render();
    }

    // ----- the list, read where Logic shows every track's plug-ins (see the top) -----

    // What the displays hold (display.readPlugin). Every track's plug-ins have the track
    // names over them: as last seen here, or (a page just loaded) as the bridge remembers
    // them from the Volume view. Only without either, go by how the display looks: else
    // a plug-in open in slot 5 ("P5") is taken for every track's fifth, and from then on
    // every track's plug-ins for a plug-in's settings. listAsked: the list was asked for.
    function readNow(lcd, listAsked) {
      var known = acrossLine || (host.names ? host.names() : '') || '';
      return display.readPlugin(lcd, assigned, known, listAsked || !known);
    }

    // The slot Logic shows for every track ("P2": each track's second), or 0 if it isn't.
    function acrossSlot() {
      var m = /^P([1-8])$/.exec(assigned || ''), lcd = host.lcd();
      if (!m || !lcd || !lcd[0] || readNow(lcd, false).kind !== 'across') {
        return 0;
      }
      return +m[1];
    }

    // Note every track's plug-in in the slot shown: over its name, "*" before one that's off.
    function noteSlots() {
      var at = acrossSlot(), lcd = host.lcd(), u, ch, name, rec;
      if (!at || labelsShown()) {
        return;
      }
      acrossLine = lcd[0][0];
      for (u = 0; u < lcd.length; u++) {
        for (ch = 0; lcd[u] && ch < 8; ch++) {
          name = trim((lcd[u][0] || '').substr(ch * display.CELL, display.CELL));
          if (name && name !== '-') {
            rec = inSlots[name] = inSlots[name] || { slots: {} };
            rec.u = u;
            rec.ch = ch;
            rec.slots[at] = trim((lcd[u][1] || '').substr(ch * display.CELL, display.CELL));
          }
        }
      }
    }

    function trim(text) {
      return text.replace(/^\s+|\s+$/g, '');
    }

    // With Name/Value the other way, Logic shows the slot's label ("Ins3Pl") for every
    // track instead of its plug-in: not names to keep.
    function labelsShown() {
      var lcd = host.lcd(), count = 0, ch;
      for (ch = 0; lcd && lcd[0] && ch < 8; ch++) {
        if (/^Ins\dPl$/.test(trim((lcd[0][1] || '').substr(ch * display.CELL, display.CELL)))) {
          count++;
        }
      }
      return count >= 2;
    }

    // The selected track's list, from what was read.
    function showList() {
      var rec = inSlots[host.trackName ? host.trackName() : ''], list = [], n, raw, name;
      waiting = null;
      plugin = '';
      for (n = 1; rec && n <= SLOTS; n++) {
        if (!read && !rec.slots.hasOwnProperty(n)) {
          rec = null;       // not all its slots seen yet (another device may read them)
        }
      }
      if (!rec) {
        items = [];
        kind = '';
        problem = 'Tap Plug-ins for the selected track\u2019s plug-ins.';
        return;
      }
      for (n = 1; n <= SLOTS; n++) {
        raw = rec.slots[n] || '';
        name = raw.replace(/^\*/, '');
        list.push({ u: rec.u, ch: rec.ch, slot: n, name: name === '--' ? '' : name,
                    on: !!raw && raw.charAt(0) !== '*' && name !== '--' });
      }
      take('list', list);
    }

    // Read slots 1 to 8: Up to the first, then Down to the last, noting each.
    function readSlots(again) {
      walkTo(0, function (ok) {
        read = ok;
        if (ok) {
          showList();
        } else if (!again) {
          setTimeout(function () {   // once more: Logic may still be changing views
            if (shown && waiting === 'list' && !walk) {
              readSlots(true);
            }
          }, OPEN_WAIT / 6);
          return;
        } else {
          waiting = null;
          items = [];
          kind = '';
          problem = 'Logic isn\u2019t showing the plug-ins. Tap Plug-ins to try again.';
        }
        render();
      });
    }

    // Step with Up and Down to a slot (1-8), or with 0 read them all; then done(reached).
    // Logic shows the next slot a few hundredths of a second after each press; on the
    // first and the last one, the press does nothing.
    function walkTo(to, done) {
      stopWalk();
      walk = { to: to, up: !to, done: done, steps: 0, from: 0, timer: null, labels: 0 };
      stepWalk();
    }

    function stopWalk() {
      if (walk) {
        clearTimeout(walk.timer);
        walk = null;
      }
    }

    function endWalk(ok) {
      var w = walk;
      stopWalk();
      w.done(ok);
    }

    function stepWalk() {
      if (!walk) {
        return;
      }
      clearTimeout(walk.timer);
      var at = acrossSlot(), down;
      if (!at || !mine || walk.steps >= STEP_MAX) {
        endWalk(false);
        return;
      }
      if (labelsShown()) {
        // Labels, not plug-ins: Name/Value the other way, then this slot again.
        if (walk.labels >= 2) {
          endWalk(false);
          return;
        }
        walk.labels++;
        waitingSince = time();
        host.tap('name_value');
        walk.timer = setTimeout(stepWalk, STEP_WAIT);
        return;
      }
      noteSlots();
      var stuck = walk.steps > 0 && at === walk.from;   // the last press did nothing
      if (walk.to) {
        if (at === walk.to) {
          endWalk(true);
          return;
        }
        if (stuck) {
          endWalk(false);
          return;
        }
        down = walk.to > at;
      } else {
        if (walk.up && (at === 1 || stuck)) {
          walk.up = false;
        } else if (!walk.up && (at === SLOTS || stuck)) {
          endWalk(true);
          return;
        }
        down = !walk.up;
      }
      walk.from = at;
      walk.steps++;
      waitingSince = time();
      host.tap(down ? 'down' : 'up');
      walk.timer = setTimeout(stepWalk, STEP_WAIT);
    }

    var namesAt = 0;        // since when the names show without values

    function namesSince(t) {
      namesAt = namesAt || t;
      return namesAt;
    }

    function take(what, list) {
      if (kind !== what) {
        page = 0;
      }
      listTrack = host.trackName ? host.trackName() : null;
      waiting = null;
      problem = '';
      kind = what;
      items = [];
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (what === 'settings') {
          items.push(it);
        } else if (it.name) {
          items.push({ u: it.u || 0, ch: it.ch, slot: it.slot, on: it.on, label: 'Insert ' + it.slot, value: it.name });
        }
      }
    }

    // The value being turned moves right away.
    function live() {
      var lcd = host.lcd();
      if (kind !== 'settings' || waiting || redrawing || (assigned && display.held(assigned))) {
        return;
      }
      for (var i = 0; turned && i < items.length; i++) {
        var it = items[i];
        if (!lcd[it.u] || display.showsHeader(lcd[it.u])) {
          continue;
        }
        if (turned && turned.u === it.u && turned.ch === it.ch) {
          var over = lcd[it.u][0].substr(it.ch * display.CELL, it.cells * display.CELL);
          var v = display.liveValue(lcd[it.u][1], it);
          // With its short name back, Logic may show the value from before.
          if (v && (dragging || v !== turned.from || over.replace(/\s+$/, '') !== it.label)) {
            it.value = v;
          }
        }
      }
    }

    function setVisible(e, on) {
      var v = on ? 'block' : 'none';
      if (e.style.display !== v) {
        e.style.display = v;
      }
    }

    function render() {
      // Leaving: the displays already show the next view, so leave the tiles be.
      if (!shown || leaveTimer) {
        return;
      }
      var graph = !!eq && eq.isOpen();
      var list = (kind === 'list' || !kind) && !waiting;   // (nothing yet: as the list)
      var name = host.trackName();
      var what = waiting === 'list' || list ? 'Plug-ins' : graph ? 'EQ' :
        plugin || (view === 'instrument' ? 'Instrument' : 'Settings');
      host.setText(title, (name ? name + ' · ' : '') + what);
      scrollTitle();
      var withBack = !list && waiting !== 'list';
      setVisible(back, withBack);
      // the open plug-in's power button: lit when it's on (as it will be, while switching)
      var on = switching ? !switching.was : withBack && !problem ? openOn() : null;
      setVisible(power, on !== null);
      power.className = 'btn plugins-power' + (on ? ' on' : '') + (holding ? ' busy' : '') +
        (power.className.indexOf(' pressed') >= 0 ? ' pressed' : '');
      if (holding) {
        return;               // the rest stays as it was (see hold)
      }
      var per = pageSize();
      var pages = Math.max(1, Math.ceil(items.length / per));
      page = Math.min(page, pages - 1);
      // A plug-in with a graph of its own (see GRAPHS).
      var drawnBy = !graph && kind === 'settings' && !waiting && items.length > 0 ? graphFor(plugin, items) : null;
      var drawn = !!drawnBy;
      var curve = drawn && !tilesWanted;
      eachGraph(function (v) {
        v.show(curve && v === drawnBy ? items : null);
      });
      setVisible(prev, pages > 1 && !graph && !curve);
      setVisible(next, pages > 1 && !graph && !curve);
      setVisible(modeBtn, drawn);
      host.setText(modeBtn, curve ? (size.w < NARROW ? 'Ctrl' : 'Controls') : 'Graph');
      placeHead(drawn, pages > 1 && !graph && !curve, withBack, on !== null);
      var busy = !graph && !curve && !problem && (!!waiting || !kind);
      host.setText(note, graph || curve ? '' : problem ? problem : waiting === 'settings' ? 'Opening…' : waiting || !kind ? 'Loading…' :
        items.length ? '' : list ? 'No plug-ins on this track. Tap another track\u2019s name.' : 'Nothing to show');
      setVisible(spinner, busy);
      var first = page * per;
      var knobs = renderKnobs(first, per, kind === 'settings' && !graph && !curve && !waiting &&
        !problem && items.length > 0);
      for (var i = 0; i < per || i < tiles.length; i++) {
        var item = items[first + i];
        if (i >= tiles.length) {
          if (!item) {
            break;
          }
          tiles.push(makeTile());
        }
        var tile = tiles[i];
        tile.item = item || null;
        setVisible(tile.root, !!item && i < per && !curve && !(knobs && !item.slot));
        if (item) {
          host.setText(tile.label, item.slot ? String(item.slot) : item.label);   // a slot: its number
          host.setText(tile.value, item.value || '–');
          setVisible(tile.toggle, !!item.slot);
          if (item.slot) {
            host.setText(tile.toggle, '');            // a power symbol (style.css), lit when on
            tile.toggle.className = 'tile-switch' + (item.on ? ' on' : '');
          }
          tile.root.className = 'btn plugin-tile' + (item.slot ? ' slot' : '') +
            (item.slot && !item.on ? ' off' : '') +
            (tile.root.className.indexOf(' pressed') >= 0 ? ' pressed' : '');
          var at = size.w + ':' + size.h + ':' + i + ':' + !!item.slot;
          if (placed[i] !== at) {
            placed[i] = at;
            if (item.slot) {
              // the list: one under the other, as in Logic's channel strip
              // (on a short screen, the column goes on beside it)
              var col = Math.floor(i / slot.rows), row = i % slot.rows;
              host.place(tile.root, SLOT_PAD + col * (slot.w + GAP), SLOT_PAD / 2 + row * (slot.h + GAP / 2), slot.w, slot.h);
              tile.value.style.lineHeight = tile.label.style.lineHeight = (slot.h - 2) + 'px';
            } else {
              tile.value.style.lineHeight = tile.label.style.lineHeight = '';   // a tile again
              var cols = Math.max(1, Math.floor((size.w + GAP) / (TILE_W + GAP)));
              var w = (size.w - (cols + 1) * GAP) / cols;
              host.place(tile.root, GAP + (i % cols) * (w + GAP), GAP + Math.floor(i / cols) * (TILE_H + GAP), w, TILE_H);
            }
          }
        }
      }
    }

    // The head: ‹ Plug-ins, the power button (a plug-in opened from the list), the
    // title, then (a Compressor) Graph/Controls, ◀ ▶ and Full Screen. The list has no
    // ‹ Plug-ins: the title starts at the left.
    function placeHead(withMode, withPages, withBack, withPower) {
      var w = size.w, key = w + ':' + withMode + ':' + withPages + ':' + withBack + ':' + withPower;
      if (key === headKey || !w) {
        return;
      }
      headKey = key;
      var bh = HEAD_H - 8, right = w;
      host.place(fullBtn, right - (bh + GAP), 4, bh, bh);
      right -= bh + GAP;
      if (withPages) {
        host.place(next, right - (44 + GAP), 4, 44, bh);
        host.place(prev, right - 2 * (44 + GAP), 4, 44, bh);
        right -= 2 * (44 + GAP);
      }
      if (withMode) {
        var modeW = w < NARROW ? MODE_SHORT : MODE_W;
        host.place(modeBtn, right - (modeW + GAP), 4, modeW, bh);
        right -= modeW + GAP;
      }
      // A narrow head (a phone) keeps only the arrow of ‹ Plug-ins, so the title has room
      var backW = w < NARROW ? BACK_SHORT : BACK_W;
      host.place(back, GAP, 4, backW, bh);
      backText.style.display = backW === BACK_W ? '' : 'none';
      var left = withBack ? backW + 3 * GAP : 2 * GAP;
      if (withPower) {
        host.place(power, left - GAP, 4, bh, bh);
        left += bh + GAP;
      }
      host.place(title, left, 0, Math.max(0, right - left - GAP), HEAD_H);
      scrollTitle();
    }

    // A title too long for the head (a small screen) scrolls slowly to its end, rests,
    // goes back to the start and rests, over and over, so all of it can be read.
    var TITLE_STEP = 40;      // ms a pixel
    var TITLE_REST = 1500;    // ms at each end
    var titleTimer = null, titleKey = '';
    function scrollTitle() {
      var key = title.textContent + ':' + title.offsetWidth + ':' + shown;
      if (key === titleKey) {
        return;
      }
      titleKey = key;
      clearTimeout(titleTimer);
      titleTimer = null;
      title.scrollLeft = 0;
      if (!shown || title.scrollWidth <= title.clientWidth + 1) {
        return;
      }
      function step() {
        var end = title.scrollWidth - title.clientWidth;
        if (title.scrollLeft >= end) {
          titleTimer = setTimeout(function () {
            title.scrollLeft = 0;
            titleTimer = setTimeout(step, TITLE_REST);
          }, TITLE_REST);
          return;
        }
        title.scrollLeft += 1;
        titleTimer = setTimeout(step, TITLE_STEP);
      }
      titleTimer = setTimeout(step, TITLE_REST);
    }

    // Another track was selected since the list (or a plug-in) was shown, by this device
    // (the one in use) or in Logic. Not while Logic is still opening something.
    function trackChanged() {
      var now = host.trackName ? host.trackName() : '';
      if (!mine || !now || listTrack === null || now === listTrack ||
          (waiting && time() - waitingSince < OPEN_WAIT)) {
        return false;
      }
      listTrack = now;
      return true;
    }

    function show(on) {
      if (on === shown) {
        return;
      }
      shown = on;
      scrollTitle();
      page = 0;
      items = [];
      kind = plugin = problem = '';
      turned = null;
      redraw = redrawing = false;
      if (!on) {
        eachGraph(function (v) {
          v.show(null);
        });
        mine = false;
        waiting = null;
        switching = null;
        opened = null;
        hold(false);
        stopWalk();
        clearTimeout(settleTimer);
        settleTimer = null;
        changedAt = 0;
      } else {
        changed();
      }
      if (!on) {
        setFull(false);
      }
      setVisible(root, on);
      host.shown(on);
      render();
    }

    setVisible(root, false);

    return {
      root: root,

      setEq: function (view) {
        eq = view;
      },

      // The theme changed.
      redraw: function () {
        eachGraph(function (v) {
          v.redraw();
        });
      },

      isShown: function () {
        return shown;
      },

      isFull: function () {
        return shown && full;
      },

      // A track was selected on this device: it's the one in use.
      selecting: function () {
        if (shown) {
          mine = true;
          listTrack = listTrack === null && kind ? host.trackName() : listTrack;
        }
      },

      // The page's own Plug-ins button was tapped.
      entered: function () {
        ask('list');
      },

      // Logic's two-character display.
      assign: function (text) {
        var before = assigned;
        assigned = text;
        if (walk && text !== before) {
          clearTimeout(walk.timer);
          walk.timer = setTimeout(stepWalk, STEP_SETTLE);
        }
        var v = display.viewOf(text);
        if (v === 'plugin' || v === 'eq' || v === 'instrument') {
          view = v;
          clearTimeout(leaveTimer);
          leaveTimer = null;
          if (shown) {
            changed();
          } else {
            show(true);
          }
        } else if (shown && !leaveTimer) {
          leaveTimer = setTimeout(function () {
            leaveTimer = null;
            show(false);
          }, LEAVE_WAIT);
        }
      },

      // Logic's displays changed.
      // Logic turned a knob's ring: the knobs show it.
      rings: function () {
        if (shown && knobsRoot && knobsRoot.style.display === 'block') {
          render();
        }
      },

      update: function () {
        if (shown && !walk && trackChanged()) {
          if (kind === 'list' && read && acrossSlot() && inSlots[host.trackName()]) {
            showList();                       // every track's were read already
            render();
          } else {
            // A plug-in of the track before: Plug-in, as ‹ Plug-ins does, for this one's
            // (from what was read, if every track's slots were: they show at once).
            ask('list', true);
            if (!acrossSlot()) {
              host.tap('plugin');
            }
          }
          return;
        }
        if (shown) {
          if (eq && waiting === 'list') {
            eq.stop();    // Logic's displays may still hold the EQ for a moment
          }
          live();
          changed();
          render();
        }
      },

      // The page's own Volume or Send button was tapped: close now.
      leave: function () {
        clearTimeout(leaveTimer);
        leaveTimer = null;
        show(false);
      },

      layout: function (x, y, w, h) {
        host.place(root, x, y, w, h);
        host.place(head, 0, 0, w, HEAD_H);
        var bh = HEAD_H - 8;
        host.place(back, GAP, 4, w < NARROW ? BACK_SHORT : BACK_W, bh);
        back.style.lineHeight = (bh - 2) + 'px';
        title.style.lineHeight = HEAD_H + 'px';
        prev.style.lineHeight = next.style.lineHeight = modeBtn.style.lineHeight = (bh - 2) + 'px';
        headKey = '';
        size.w = w;
        size.h = h - HEAD_H;
        host.place(body, 0, HEAD_H, w, size.h);
        host.place(note, 0, size.h / 2 - 20, w, 40);
        host.place(spinner, Math.round(w / 2 - 14), Math.round(size.h / 2 - 60), 28, 28);
        placeCover();
        note.style.lineHeight = '40px';
        var cols = Math.max(1, Math.floor((size.w + GAP) / (TILE_W + GAP)));
        var rows = Math.max(1, Math.floor((size.h - GAP) / (TILE_H + GAP)));
        perPage = cols * rows;
        if (knobsRoot) {
          // the knobs: as many across as fit, the rows as tall as fits (one at least)
          host.place(knobsRoot, 0, 0, size.w, size.h);
          // (on a short panel, one row: narrower, so more fit across)
          cell.cols = Math.max(1, Math.floor((size.w - GAP) / ((size.h < 200 ? KNOB_W_SHORT : KNOB_W) + GAP)));
          var krows = Math.max(1, Math.floor((size.h - GAP) / (KNOB_H + GAP)));
          cell.w = Math.floor((size.w - GAP) / cell.cols - GAP);
          cell.h = Math.min(KNOB_H + 30, Math.floor((size.h - GAP) / krows - GAP));
          perPage = cell.cols * krows;
        }
        // the list: one column, or (a short screen) more side by side
        slot.h = size.h < 200 ? 30 : SLOT_H;
        slot.rows = Math.max(1, Math.floor((size.h - SLOT_PAD) / (slot.h + GAP / 2)));
        var slotCols = slot.rows < 4 ? Math.max(1, Math.floor((size.w - 2 * SLOT_PAD + GAP) / (200 + GAP))) : 1;
        slot.w = Math.min(SLOT_W, Math.floor((size.w - 2 * SLOT_PAD + GAP) / slotCols) - GAP);
        slotsPerPage = slot.rows * slotCols;
        if (eq) {
          eq.layout(w, h - HEAD_H, HEAD_H);   // the graph covers the tiles
        }
        eachGraph(function (v) {
          v.layout(w, size.h, 0);             // ...and so do the other plug-ins' graphs
        });
        render();
      }
    };
  }

  window.LR.createPluginView = createPluginView;
}());
