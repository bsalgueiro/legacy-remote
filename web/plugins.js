/*
 * The Plug-in view: the selected track's plug-ins as tiles, and a plug-in's
 * settings as tiles you drag sideways. The Channel EQ opens as a graph
 * (eq.js).
 *
 * Logic shows all this on the Mackie displays (display.js reads them):
 * - Plug-in, pressed once, shows one insert of every track ("P1"); pressed
 *   again, the selected track's eight inserts ("PL"). The page presses it
 *   again for you, so you always get the selected track.
 * - In that list, pressing a knob opens the plug-in in that slot, its settings
 *   spread over the knobs of every unit. The Channel EQ opens through EQ
 *   (pressed twice the same way), which eq.js draws as a graph.
 * - The names and values only both show with Name/Value on (otherwise line 1
 *   is a header, "... Page 1/1"), so the view turns it on while it's open;
 *   surface.js turns it off again in the other views.
 *
 * Logic's instrument view (entered from Logic or another controller) shows
 * the same way; the page has no button for it. ES5 only.
 */
(function () {
  'use strict';

  var display = window.LR.display;
  var LEAVE_WAIT = 600;     // ms Logic must be out of these views before the panel closes
  var SINGLE_WAIT = 2000;   // ms after a tap here that "P1" means "press again"
  var NAMES_WAIT = 2000;    // ms between Name/Value presses
  var HEADER_WAIT = 1200;   // ms the header must stay before Name/Value is pressed
                            // (the EQ graph turns it off and on to refresh: not that)
  var STEP_PX = 8;          // drag distance per knob step
  var HEAD_H = 40;
  var TILE_W = 150;
  var TILE_H = 58;
  var GAP = 6;
  var SWITCH_W = 54;        // the On/Off switch at the right of a plug-in tile
  var BUTTONS = { plugin: 'plugin', eq: 'eq', instrument: 'instrument' };

  /*
   * host.el, host.place, host.setText, host.bindPointer, host.send(msg),
   * host.tap(name): press and release a button, host.lcd(): Logic's displays
   * ([unit][line]), host.trackName(): the selected track, host.shown(on).
   */
  function createPluginView(host, parent) {
    var root = host.el('div', 'plugins', parent);
    var head = host.el('div', 'plugins-head', root);
    var back = host.el('div', 'btn plugins-back', head);
    host.setText(back, '‹ Plug-ins');
    var title = host.el('div', 'plugins-title', head);
    var prev = host.el('div', 'btn', head);
    host.setText(prev, '◀');
    var next = host.el('div', 'btn', head);
    host.setText(next, '▶');
    var body = host.el('div', 'plugins-body', root);
    var note = host.el('div', 'plugins-note', body);
    var tiles = [];
    var shown = false;
    var view = null;          // 'plugin', 'eq' or 'instrument'
    var leaveTimer = null;
    var single = null;        // { button, until }: the page asked for one track
    var namesAt = 0;
    var namesTries = 0;       // Name/Value presses this visit (at most 2, never a loop)
    var headerSince = 0;      // when the header (Name/Value off) appeared
    var mine = false;         // this device opened the view: only it presses Name/Value,
                              // so two open pages don't undo each other's press
    var across = false;       // Logic shows every track's setting (P1): not ours to show
    var recheck = null;       // timer to look at the header again
    var placed = [];          // each tile's last position, so it isn't set again
    var items = [];           // what the tiles show
    var page = 0;
    var perPage = 1;
    var size = { w: 0, h: 0 };
    var eq = null;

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

    // Press a mode button, and once more if Logic shows every track's setting.
    function enter(button) {
      mine = true;
      single = { button: button, until: new Date().getTime() + SINGLE_WAIT };
      host.tap(button);
    }

    onTap(back, function () {
      enter('plugin');
    });
    onTap(prev, function () {
      page = Math.max(0, page - 1);
      render();
    });
    onTap(next, function () {
      page = Math.min(Math.ceil(items.length / perPage) - 1, page + 1);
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
        var startX, sent, moved, onSwitch;
        return {
          start: function (x) {
            startX = x;
            sent = 0;
            moved = false;
            var r = t.root.getBoundingClientRect();
            onSwitch = !!(t.item && t.item.slot) && x > r.right - SWITCH_W - GAP;
            t.root.className += ' pressed';
          },
          move: function (x) {
            var item = t.item;
            if (!item || item.slot) {
              return;
            }
            if (Math.abs(x - startX) > 6) {
              moved = true;
            }
            var steps = Math.round((x - startX) / STEP_PX);
            if (steps !== sent) {
              host.send({ t: 'vpot', u: item.u, ch: item.ch, d: Math.max(-15, Math.min(15, steps - sent)) });
              sent = steps;
            }
          },
          end: function () {
            t.root.className = t.root.className.replace(/ pressed/g, '');
            var item = t.item;
            if (!item || moved) {
              return;
            }
            if (onSwitch) {
              toggle(item);
            } else if (item.slot && display.isChannelEq(item.value)) {
              enter('eq');
            } else {
              knob(item, true);
              knob(item, false);
            }
          }
        };
      });
      return t;
    }

    // What Logic shows now: the selected track's plug-ins, or a plug-in's settings.
    function read() {
      var lcd = host.lcd();
      var list = [];
      if (!lcd[0]) {
        return { items: list };
      }
      if (display.showsHeader(lcd[0])) {
        return { items: list, header: true };
      }
      var found = display.slots(lcd[0]);
      if (found) {
        for (var i = 0; i < found.length; i++) {
          if (found[i].name) {
            list.push({ u: 0, ch: found[i].ch, slot: found[i].slot, on: found[i].on,
                        label: 'Insert ' + found[i].slot, value: found[i].name });
          }
        }
        return { items: list, slots: true };
      }
      for (var u = 0; u < lcd.length; u++) {
        // Logic sometimes repeats the first unit's text on the others: skip those.
        if (!lcd[u] || (u > 0 && lcd[u][0] === lcd[0][0] && lcd[u][1] === lcd[0][1])) {
          continue;
        }
        for (var ch = 0; ch < 8; ch++) {
          var label = display.cell(lcd[u][0], ch);
          if (label) {
            list.push({ u: u, ch: ch, label: label, value: display.cell(lcd[u][1], ch) });
          }
        }
      }
      return { items: list };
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
      var now = across ? { items: [], header: true } : read();
      items = now.items;
      // Name/Value off: only names. Turn it on to see the values too.
      var t = new Date().getTime();
      if (!now.header || across) {
        headerSince = 0;
      } else if (!headerSince) {
        headerSince = t;
      }
      if (now.header && mine && !across && namesTries < 2 && !recheck) {
        // Look again once the header has stayed (no display update may come).
        recheck = setTimeout(function () {
          recheck = null;
          render();
        }, Math.max(HEADER_WAIT - (t - headerSince), NAMES_WAIT - (t - namesAt), 0) + 50);
      }
      if (now.header && mine && !across && t - headerSince > HEADER_WAIT &&
          t - namesAt > NAMES_WAIT && namesTries < 2) {
        namesAt = t;
        namesTries++;
        host.tap('name_value');
      }
      var name = host.trackName();
      host.setText(title, (name ? name + ' · ' : '') +
        (now.slots ? 'Plug-ins' : view === 'instrument' ? 'Instrument' : view === 'eq' ? 'EQ' : 'Settings'));
      setVisible(back, !now.slots);
      if (eq && eq.isOpen()) {
        items = [];     // the graph covers the tiles
      }
      var pages = Math.max(1, Math.ceil(items.length / perPage));
      page = Math.min(page, pages - 1);
      setVisible(prev, pages > 1);
      setVisible(next, pages > 1);
      host.setText(note, now.header || !host.lcd()[0] ? 'Loading…' :
        now.slots && !items.length ? 'No plug-ins on this track. Tap SEL on another track.' :
        !items.length ? 'Nothing to show' : '');
      var first = page * perPage;
      for (var i = 0; i < perPage || i < tiles.length; i++) {
        var item = items[first + i];
        if (i >= tiles.length) {
          if (!item) {
            break;
          }
          tiles.push(makeTile());
        }
        var tile = tiles[i];
        tile.item = item || null;
        setVisible(tile.root, !!item && i < perPage);
        if (item) {
          host.setText(tile.label, item.label);
          host.setText(tile.value, item.value || '–');
          setVisible(tile.toggle, !!item.slot);
          if (item.slot) {
            host.setText(tile.toggle, item.on ? 'On' : 'Off');
            tile.toggle.className = 'tile-switch' + (item.on ? ' on' : '');
          }
          tile.root.className = 'btn plugin-tile' + (item.slot ? ' slot' : '') +
            (item.slot && !item.on ? ' off' : '') +
            (tile.root.className.indexOf(' pressed') >= 0 ? ' pressed' : '');
          var cols = Math.max(1, Math.floor((size.w + GAP) / (TILE_W + GAP)));
          var w = (size.w - (cols + 1) * GAP) / cols;
          var at = size.w + ':' + i;
          if (placed[i] !== at) {
            placed[i] = at;
            host.place(tile.root, GAP + (i % cols) * (w + GAP), GAP + Math.floor(i / cols) * (TILE_H + GAP), w, TILE_H);
          }
        }
      }
    }

    function show(on) {
      if (on === shown) {
        return;
      }
      shown = on;
      page = 0;
      namesTries = 0;
      headerSince = 0;
      if (!on) {
        mine = false;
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

      isShown: function () {
        return shown;
      },

      // The page's own Plug-in button was tapped.
      entered: function (button) {
        mine = true;
        single = { button: BUTTONS[button], until: new Date().getTime() + SINGLE_WAIT };
      },

      // Logic's two-character display.
      assign: function (text) {
        var v = display.viewOf(text);
        if (v === 'plugin' || v === 'eq' || v === 'instrument') {
          view = v;
          across = display.acrossTracks(text);
          clearTimeout(leaveTimer);
          leaveTimer = null;
          if (single && display.acrossTracks(text) && single.button === BUTTONS[v] &&
              new Date().getTime() < single.until) {
            single = null;
            host.tap(BUTTONS[v]);   // every track's setting: go on to the selected track
          }
          if (shown) {
            render();   // the displays may have changed before the view's name did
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

      update: render,

      // The page's own Volume or Send button was tapped: close now.
      leave: function () {
        clearTimeout(leaveTimer);
        leaveTimer = null;
        single = null;
        show(false);
      },

      layout: function (x, y, w, h) {
        host.place(root, x, y, w, h);
        host.place(head, 0, 0, w, HEAD_H);
        var bh = HEAD_H - 8;
        host.place(back, GAP, 4, 104, bh);
        back.style.lineHeight = (bh - 2) + 'px';
        host.place(title, 120, 0, Math.max(0, w - 120 - 2 * (44 + GAP) - GAP), HEAD_H);
        title.style.lineHeight = HEAD_H + 'px';
        host.place(prev, w - 2 * (44 + GAP), 4, 44, bh);
        host.place(next, w - (44 + GAP), 4, 44, bh);
        prev.style.lineHeight = next.style.lineHeight = (bh - 2) + 'px';
        size.w = w;
        size.h = h - HEAD_H;
        host.place(body, 0, HEAD_H, w, size.h);
        host.place(note, 0, size.h / 2 - 20, w, 40);
        note.style.lineHeight = '40px';
        var cols = Math.max(1, Math.floor((size.w + GAP) / (TILE_W + GAP)));
        var rows = Math.max(1, Math.floor((size.h - GAP) / (TILE_H + GAP)));
        perPage = cols * rows;
        if (eq) {
          eq.layout(w, h - HEAD_H, HEAD_H);   // the graph covers the tiles
        }
        render();
      }
    };
  }

  window.LR.createPluginView = createPluginView;
}());
