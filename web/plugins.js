/*
 * The Plug-ins view: the selected track's plug-ins as tiles, and a plug-in's
 * settings as tiles you drag sideways. The Channel EQ opens as a graph
 * (eq.js); the Compressor, Noise Gate, DeEsser 2, Adaptive Limiter and Gain as
 * graphs and knobs (comp.js, gate.js, deess.js, limit.js, gain.js: see GRAPHS); "Tiles"
 * shows their settings as tiles.
 *
 * Logic shows all this on the Mackie displays; display.js readPlugin() says
 * what they hold. Logic redraws them piece by piece, so the view waits until
 * they are still (settle) and then takes one step:
 * - every track's plug-ins ("P1", Plug-in pressed once): press it again, for
 *   the selected track's ("PL"). Only after the list was asked for: pressing it
 *   in an open plug-in would close that;
 * - that list: show it. A tap presses a knob, which opens that plug-in;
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
  var GAP = 6;
  var SWITCH_W = 54;        // the On/Off switch at the left of a plug-in slot
  var SLOT_H = 40;          // the list of plug-ins: one under the other, as in Logic's strip
  var SLOT_W = 190;         // ...at most this wide
  var SLOT_SWITCH_W = 32;   // a slot's power switch, at its left

  /*
   * host.el, host.place, host.setText, host.bindPointer, host.send(msg),
   * host.tap(name): press and release a button, host.lcd(): Logic's displays as
   * sent ([unit][line]), host.trackName(): the selected track, host.shown(on).
   */
  function createPluginView(host, parent) {
    var root = host.el('div', 'plugins', parent);
    var head = host.el('div', 'plugins-head', root);
    var back = host.el('div', 'btn plugins-back', head);
    host.el('span', 'plugins-back-arrow', back);   // a chevron, drawn in style.css
    host.setText(host.el('span', '', back), 'Plug-ins');
    var title = host.el('div', 'plugins-title', head);
    var prev = host.el('div', 'btn', head);
    host.setText(prev, '◀');
    var next = host.el('div', 'btn', head);
    host.setText(next, '▶');
    var modeBtn = host.el('div', 'btn plugins-mode', head);   // a Compressor: curve or tiles
    host.setText(modeBtn, 'Tiles');
    var body = host.el('div', 'plugins-body', root);
    var note = host.el('div', 'plugins-note', body);
    var tiles = [];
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
    var acrossSeen = '';      // ...what they seem to be, until the list follows
    var inSlots = {};         // each track's plug-ins seen where Logic shows every track's
                              // ({ 'DMB-Ra': { 2: 'DeEs2' } })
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

    // The graph view for the open plug-in, if it has one.
    function graphFor(plugin, items) {
      for (var k = 0; k < graphs.length; k++) {
        var g = graphs[k];
        if (plugin ? g.lib[g.isIt](plugin) : g.lib[g.looksLike](items)) {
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
    function ask(what) {
      mine = true;
      listTrack = null;
      waiting = what;
      waitingSince = time();
      presses = [];
      redraw = redrawing = false;
      turned = null;
      items = [];
      kind = problem = '';
      page = 0;
      tilesWanted = false;
      if (eq) {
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
    onTap(modeBtn, function () {
      tilesWanted = !tilesWanted;
      render();
    });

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
              toggle(item);
            } else if (item.slot) {
              plugin = item.value;
              var isEq = display.isChannelEq(item.value);
              ask('settings');
              if (isEq) {
                host.tap('eq');
              } else {
                knob(item, true);
                knob(item, false);
              }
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
      var now = display.readPlugin(host.lcd(), assigned, acrossLine, waiting === 'list' || !acrossLine);
      var graph = !!eq && eq.isOpen();
      if (now.plugin) {
        plugin = now.plugin;
      }
      var late = waiting && t - waitingSince > (waiting === 'settings' ? LOAD_WAIT : OPEN_WAIT);
      if (now.kind === 'wait') {
        waiting = late ? null : waiting;
        problem = late ? 'Logic isn\u2019t showing anything here. Tap Plug-ins to try again.' : '';
      } else if (now.kind === 'across') {
        // Plug-in (or EQ) once more, but only on the way to what was asked for.
        var onTheWay = waiting === 'list' && view === 'plugin' || waiting === 'settings' && view === 'eq';
        if (onTheWay && view === 'plugin') {
          acrossSeen = host.lcd()[0][0];
        }
        if (waiting === 'settings' && !onTheWay && !late) {
          problem = '';                           // the plug-in is still opening
        } else if (!onTheWay || !press(view)) {
          waiting = null;
          items = [];
          problem = 'Tap Plug-ins for the selected track\u2019s plug-ins.';
        }
      } else if (now.kind === 'list') {
        if (waiting !== 'settings' || late) {     // else the plug-in is still opening
          waiting = null;
          redrawing = false;
          acrossLine = acrossSeen || acrossLine;
          acrossSeen = '';
          plugin = '';
          if (otherTracks(now.items)) {
            items = [];
            kind = '';
            problem = 'Logic isn\u2019t listing this track\u2019s plug-ins. Tap Plug-ins to try again.';
          } else {
            take('list', now.items);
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
      render();
    }

    // The view with every track's plug-ins ("P2": each track's second) is on: note them all.
    // The page passes it in a quarter of a second, so on every change of the displays.
    function noteSlots() {
      var m = /^P(\d)$/.exec(assigned || ''), lcd = host.lcd(), u, ch, name;
      if (!m || !lcd || !lcd[0] || display.readPlugin(lcd, assigned, acrossLine, true).kind !== 'across') {
        return;
      }
      for (u = 0; u < lcd.length; u++) {
        for (ch = 0; lcd[u] && ch < 8; ch++) {
          name = (lcd[u][0] || '').substr(ch * 7, 7).replace(/^\s+|\s+$/g, '');
          if (name && name !== '-') {
            (inSlots[name] = inSlots[name] || {})[m[1]] = plainName((lcd[u][1] || '').substr(ch * 7, 7));
          }
        }
      }
    }

    function plainName(text) {
      var name = text.replace(/^\s+|\s+$/g, '').replace(/^\*/, '');
      return name === '--' ? '' : name;
    }

    // Logic keeps the list of the track it was first shown for (recorded with Logic 11; for
    // some tracks it never shows theirs): the list doesn't have the plug-in seen on the way.
    function otherTracks(list) {
      var seen = inSlots[host.trackName ? host.trackName() : ''], i, a, b;
      for (i = 0; seen && i < list.length; i++) {
        if (seen.hasOwnProperty(list[i].slot)) {
          // (Off, Logic gives one letter less to the "*": "*AdLim", "AdLimt".)
          a = list[i].name;
          b = seen[list[i].slot];
          if (a !== b && !(a && b && (a.indexOf(b) === 0 || b.indexOf(a) === 0))) {
            return true;
          }
        }
      }
      return false;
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
          items.push({ u: 0, ch: it.ch, slot: it.slot, on: it.on, label: 'Insert ' + it.slot, value: it.name });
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
      var list = kind === 'list' && !waiting;
      var name = host.trackName();
      var what = waiting === 'list' || list ? 'Plug-ins' : graph ? 'EQ' :
        plugin || (view === 'instrument' ? 'Instrument' : 'Settings');
      host.setText(title, (name ? name + ' · ' : '') + what);
      var withBack = !list && waiting !== 'list';
      setVisible(back, withBack);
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
      host.setText(modeBtn, curve ? 'Tiles' : 'Graph');
      placeHead(drawn, pages > 1 && !graph && !curve, withBack);
      host.setText(note, graph || curve ? '' : problem ? problem : waiting === 'settings' ? 'Opening…' : waiting || !kind ? 'Loading…' :
        items.length ? '' : list ? 'No plug-ins on this track. Tap SEL on another track.' : 'Nothing to show');
      var first = page * per;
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
        setVisible(tile.root, !!item && i < per && !curve);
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
              host.place(tile.root, GAP + col * (slot.w + GAP), GAP + row * (slot.h + GAP / 2), slot.w, slot.h);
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

    // The head: ‹ Plug-ins, the title, then (a Compressor) Graph/Tiles and ◀ ▶.
    // The list has no ‹ Plug-ins: the title starts at the left.
    function placeHead(withMode, withPages, withBack) {
      var w = size.w, key = w + ':' + withMode + ':' + withPages + ':' + withBack;
      if (key === headKey || !w) {
        return;
      }
      headKey = key;
      var bh = HEAD_H - 8, right = w;
      if (withPages) {
        host.place(next, right - (44 + GAP), 4, 44, bh);
        host.place(prev, right - 2 * (44 + GAP), 4, 44, bh);
        right -= 2 * (44 + GAP);
      }
      if (withMode) {
        host.place(modeBtn, right - (64 + GAP), 4, 64, bh);
        right -= 64 + GAP;
      }
      var left = withBack ? 116 + 3 * GAP : 2 * GAP;
      host.place(title, left, 0, Math.max(0, right - left - GAP), HEAD_H);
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
        clearTimeout(settleTimer);
        settleTimer = null;
        changedAt = 0;
      } else {
        changed();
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

      // A SEL of this device's was tapped: it's the one in use.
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
        assigned = text;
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
      update: function () {
        noteSlots();
        if (shown && trackChanged()) {
          // Logic keeps showing the list (or plug-in) of the track it was opened on, as
          // recorded with Logic 11: Plug-in again (as ‹ Plug-ins does) for this track's.
          ask('list');
          host.tap('plugin');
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
        host.place(back, GAP, 4, 116, bh);
        back.style.lineHeight = (bh - 2) + 'px';
        title.style.lineHeight = HEAD_H + 'px';
        prev.style.lineHeight = next.style.lineHeight = modeBtn.style.lineHeight = (bh - 2) + 'px';
        headKey = '';
        size.w = w;
        size.h = h - HEAD_H;
        host.place(body, 0, HEAD_H, w, size.h);
        host.place(note, 0, size.h / 2 - 20, w, 40);
        note.style.lineHeight = '40px';
        var cols = Math.max(1, Math.floor((size.w + GAP) / (TILE_W + GAP)));
        var rows = Math.max(1, Math.floor((size.h - GAP) / (TILE_H + GAP)));
        perPage = cols * rows;
        // the list: one column, or (a short screen) more side by side
        slot.h = size.h < 200 ? 30 : SLOT_H;
        slot.rows = Math.max(1, Math.floor((size.h - GAP) / (slot.h + GAP / 2)));
        var slotCols = slot.rows < 4 ? Math.max(1, Math.floor((size.w - GAP) / (200 + GAP))) : 1;
        slot.w = Math.min(SLOT_W, Math.floor((size.w - GAP) / slotCols) - GAP);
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
