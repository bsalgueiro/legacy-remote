/*
 * Legacy Remote control surface.
 *
 * ES5 only (Safari on iOS 6, Android 4.4, IE10): no let/const, arrow functions,
 * classes, template strings, flexbox or pointer events. Layout is done here in
 * layout() with absolute positions, which every old browser renders the same way.
 *
 * Strips are numbered 0..N-1 across all Mackie units (8 per unit): strip g is
 * unit floor(g / 8), channel g % 8. The master fader is unit 0, channel 8.
 * The strips sit on a "rail" that scrolls sideways when they don't all fit;
 * the master stays fixed on the right.
 */
(function () {
  'use strict';

  var PER_UNIT = 8;
  var MASTER_CH = 8;
  var FADER_MAX = 16383;
  var LCD_CELL = 7;
  var SEND_INTERVAL = 30;   // ms between fader messages while dragging
  var VPOT_STEP_PX = 6;     // drag distance per V-Pot step
  var MAX_STRIP_W = 120;    // wider screens show more strips instead of wider ones
  var HIDE_DELAY = 1000;    // ms a strip must stay empty before it is hidden

  // Logic fader position (0-16383) -> dB, read from Logic's own display while
  // touching faders. Points marked "est." are estimates until measured.
  var DB_POINTS = [
    [0, -Infinity],
    [700, -60],     // est.
    [2000, -40],    // est.
    [3300, -30],    // est.
    [5000, -20],    // est.
    [6300, -15],    // est.
    [7600, -10],    // est.
    [8962, -7.6],
    [11208, -3.1],
    [11407, -2.6],
    [12044, -1.0],
    [12443, 0],
    [12765, 0.8],
    [13650, 3],     // est.
    [16383, 6]      // est. (Logic's maximum)
  ];
  var RULER_MARKS = [6, 3, 0, -3, -6, -10, -15, -20, -30, -40, -60, -Infinity];

  var TRANSPORT = [
    { name: 'rtz', icons: ['i-bar', 'i-rew'], press: returnToZero },
    { name: 'rewind', icon: 'i-rew', double: true },
    { name: 'fast_forward', icon: 'i-ff', double: true },
    { name: 'stop', icon: 'i-stop' },
    { name: 'play', icon: 'i-play' },
    { name: 'record', icon: 'i-rec' },
    { name: 'cycle', label: 'Cycle' },
    { name: 'click', label: 'Click' },
    // Not a Mackie Control button: the bridge toggles it in Logic's Record menu.
    { name: 'low_latency', label: 'Low Lat', wrap: true }
  ];

  // null = a gap between groups
  var BOTTOM = [
    { name: 'bank_left', label: '« Bank' },
    { name: 'bank_right', label: 'Bank »' },
    { name: 'channel_left', label: '‹ Ch' },
    { name: 'channel_right', label: 'Ch ›' },
    null,
    { name: 'track', label: 'Track' },
    { name: 'pan', label: 'Pan' },
    { name: 'send', label: 'Send' },
    { name: 'plugin', label: 'Plug-in' },
    { name: 'eq', label: 'EQ' },
    { name: 'instrument', label: 'Instr' },
    null,
    { name: 'flip', label: 'Flip' },
    { name: 'name_value', label: 'Name/Val' },
    null,
    { name: 'undo', label: 'Undo' },
    { name: 'save', label: 'Save' },
    { name: 'marker', label: 'Marker' }
  ];

  var STRIP_BUTTONS = [
    { name: 'rec', label: 'REC', short: 'R' },
    { name: 'solo', label: 'SOLO', short: 'S' },
    { name: 'mute', label: 'MUTE', short: 'M' },
    { name: 'select', label: 'SEL', short: 'Sel' }
  ];

  // ---------- state ----------

  var state = {
    bridge: false,
    logic: false,
    latency: null,
    units: 0,
    lcd: [],        // per unit: [line1, line2]
    strips: [],     // per strip: { fader, touched, vpot, meter, meterTime }
    master: { fader: null, touched: false },
    leds: {}        // led key -> 0 / 1 / 2
  };

  var ui = {
    buttons: {},     // led key -> [elements]
    strips: [],
    master: null,
    top: byId('top'),
    bottom: byId('bottom'),
    stripsBox: byId('strips'),
    status: byId('status'),
    statusText: byId('status-text'),
    displays: byId('displays'),
    timecode: byId('timecode'),
    assign: byId('assign'),
    transport: byId('transport'),
    bottomButtons: [],
    rail: null,
    panZone: null,
    scrollbar: null,
    thumb: null
  };

  // Scrolling of the rail. visible = strips shown: the empty ones at the end
  // (no track in Logic) are hidden.
  var view = { stripW: 100, viewW: 0, offset: 0, visible: 0, hideTimer: null, emptyTimer: null };

  // ---------- helpers ----------

  function byId(id) {
    return document.getElementById(id);
  }

  function pad(text, n) {
    while (text.length < n) {
      text += ' ';
    }
    return text;
  }

  function el(tag, className, parent) {
    var e = document.createElement(tag);
    if (className) {
      e.className = className;
    }
    if (parent) {
      parent.appendChild(e);
    }
    return e;
  }

  function place(e, left, top, width, height) {
    var s = e.style;
    s.left = Math.round(left) + 'px';
    s.top = Math.round(top) + 'px';
    if (width !== undefined) {
      s.width = Math.round(width) + 'px';
    }
    if (height !== undefined) {
      s.height = Math.round(height) + 'px';
    }
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function now() {
    return new Date().getTime();
  }

  function setTransform(e, value) {
    e.style.webkitTransform = value;
    e.style.msTransform = value;
    e.style.transform = value;
  }

  function trim(text) {
    return text.replace(/^\s+|\s+$/g, '');
  }

  // Logic shows a touched fader as e.g. "-12,4 dB". Narrow strips can't fit 7
  // characters and old Safari clips centred text on both sides, losing the
  // minus sign, so drop the unit: the ruler already says these are dB.
  function shortValue(text) {
    return trim(text).replace(/\s*dB$/, '');
  }

  function setText(e, text) {
    if (e.firstChild && e.firstChild.nodeValue === text) {
      return;
    }
    while (e.firstChild) {
      e.removeChild(e.firstChild);
    }
    e.appendChild(document.createTextNode(text));
  }

  // LED keys: global buttons use their name, strip buttons "name:strip".
  function ledKey(name, strip) {
    return strip === null || strip === undefined ? name : name + ':' + strip;
  }

  function stripAddress(g) {
    return { u: Math.floor(g / PER_UNIT), ch: g % PER_UNIT };
  }

  // ---------- touch & mouse ----------
  // handler = { start(x, y), move(x, y), end() }

  var activeTouches = {};
  var mouseHandler = null;

  function bindPointer(element, makeHandler) {
    element.addEventListener('touchstart', function (e) {
      e.preventDefault();   // also stops the emulated mouse events
      for (var i = 0; i < e.changedTouches.length; i++) {
        var t = e.changedTouches[i];
        var h = makeHandler();
        activeTouches[t.identifier] = h;
        h.start(t.clientX, t.clientY);
      }
    }, false);
    element.addEventListener('mousedown', function (e) {
      if (e.button !== 0) {
        return;
      }
      e.preventDefault();
      mouseHandler = makeHandler();
      mouseHandler.start(e.clientX, e.clientY);
    }, false);
  }

  function touchEnd(e) {
    for (var i = 0; i < e.changedTouches.length; i++) {
      var id = e.changedTouches[i].identifier;
      var h = activeTouches[id];
      if (h) {
        delete activeTouches[id];
        h.end();
      }
    }
  }

  document.addEventListener('touchmove', function (e) {
    e.preventDefault();   // no page scrolling / rubber-banding
    for (var i = 0; i < e.changedTouches.length; i++) {
      var t = e.changedTouches[i];
      var h = activeTouches[t.identifier];
      if (h) {
        h.move(t.clientX, t.clientY);
      }
    }
  }, false);
  document.addEventListener('touchend', touchEnd, false);
  document.addEventListener('touchcancel', touchEnd, false);
  document.addEventListener('mousemove', function (e) {
    if (mouseHandler) {
      mouseHandler.move(e.clientX, e.clientY);
    }
  }, false);
  document.addEventListener('mouseup', function () {
    if (mouseHandler) {
      var h = mouseHandler;
      mouseHandler = null;
      h.end();
    }
  }, false);

  // ---------- sending ----------

  var connection;

  function send(obj) {
    if (connection) {
      connection.send(obj);
    }
  }

  // ---------- buttons ----------

  // address: undefined for global buttons, or { u, ch, g } for strip buttons
  function makeButton(parent, def, address) {
    var b = el('div', 'btn b-' + def.name, parent);
    if (def.icons) {
      for (var n = 0; n < def.icons.length; n++) {
        el('span', 'icon ' + def.icons[n], b);
      }
    } else if (def.icon) {
      el('span', 'icon ' + def.icon, b);
      if (def.double) {
        el('span', 'icon ' + def.icon, b);
      }
    } else {
      b.appendChild(document.createTextNode(def.label));
    }
    var key = ledKey(def.name, address ? address.g : null);
    (ui.buttons[key] = ui.buttons[key] || []).push(b);
    applyLedClass(b, state.leds[key] || 0);

    function message(down) {
      var msg = { t: 'btn', name: def.name, down: down };
      if (address) {
        msg.u = address.u;
        msg.ch = address.ch;
      }
      return msg;
    }

    bindPointer(b, function () {
      return {
        start: function () {
          b.className += ' pressed';
          if (def.press) {
            def.press();
          } else {
            send(message(true));
          }
        },
        move: function () {},
        end: function () {
          b.className = b.className.replace(/ pressed/g, '');
          if (!def.press) {
            send(message(false));
          }
        }
      };
    });
    return b;
  }

  function applyLedClass(b, value) {
    var cls = b.className.replace(/ (on|blink)\b/g, '');
    if (value === 1) {
      cls += ' on';
    } else if (value === 2) {
      cls += ' blink';
    }
    b.className = cls;
  }

  function setLed(name, strip, value) {
    var key = ledKey(name, strip);
    state.leds[key] = value;
    var list = ui.buttons[key];
    if (list) {
      for (var i = 0; i < list.length; i++) {
        applyLedClass(list[i], value);
      }
    }
    if (name === 'select' && strip !== null && ui.strips[strip]) {
      var root = ui.strips[strip].root;
      root.className = root.className.replace(/ selected/g, '') + (value ? ' selected' : '');
    }
  }

  // ---------- strips ----------

  function newStripState() {
    return { fader: null, touched: false, vpot: 0, meter: 0, meterTime: 0 };
  }

  // g: strip number, or null for the master
  function buildStrip(parent, g) {
    var master = g === null;
    var s = { g: g };
    s.state = master ? state.master : state.strips[g];
    s.address = master ? { u: 0, ch: MASTER_CH } : stripAddress(g);
    s.address.g = g;
    s.root = el('div', 'strip' + (master ? ' master' : ''), parent);
    s.name = el('div', 'name', s.root);
    if (master) {
      s.name.appendChild(document.createTextNode('Master'));
    } else {
      s.value = el('div', 'value', s.root);
      s.vpot = el('div', 'vpot', s.root);
      s.pointer = el('div', 'pointer', s.vpot);
      bindVpot(s);
      s.buttons = [];
      for (var i = 0; i < STRIP_BUTTONS.length; i++) {
        s.buttons.push(makeButton(s.root, STRIP_BUTTONS[i], s.address));
      }
      s.meter = el('div', 'meter', s.root);
      s.level = el('div', 'level', s.meter);
    }
    if (!master) {
      s.grip = el('div', 'grip', s.root);
    }
    s.ruler = el('div', 'ruler', s.root);
    s.track = el('div', 'track', s.root);
    s.zone = el('div', 'zone', s.root);
    s.zone.style.position = 'absolute';
    s.cap = el('div', 'cap', s.root);
    el('div', 'line', s.cap);
    // The level Logic shows while this fader is touched here.
    s.tip = el('div', 'tip', s.cap);
    s.levelText = null;
    bindFader(s);
    return s;
  }

  function buildStrips(units) {
    // Remove the old strips' buttons from the LED index, then the elements.
    for (var key in ui.buttons) {
      if (ui.buttons.hasOwnProperty(key) && key.indexOf(':') >= 0) {
        delete ui.buttons[key];
      }
    }
    while (ui.rail.firstChild) {
      ui.rail.removeChild(ui.rail.firstChild);
    }
    state.units = units;
    state.strips = [];
    state.lcd = [];
    ui.strips = [];
    for (var u = 0; u < units; u++) {
      state.lcd.push([pad('', 56), pad('', 56)]);
    }
    for (var g = 0; g < units * PER_UNIT; g++) {
      state.strips.push(newStripState());
      ui.strips.push(buildStrip(ui.rail, g));
    }
    view.visible = state.strips.length;
  }

  // ---------- hiding unused strips ----------

  function stripUsed(g) {
    var lines = state.lcd[Math.floor(g / PER_UNIT)];
    if (!lines) {
      return false;
    }
    var at = (g % PER_UNIT) * LCD_CELL;
    // Logic leaves the name blank on strips without a track, and shows "-" as their value.
    var name = trim(lines[0].substr(at, LCD_CELL));
    var value = trim(lines[1].substr(at, LCD_CELL));
    return name !== '' || (value !== '' && value !== '-');
  }

  // Number of strips up to and including the last one with a track in Logic.
  function usedCount() {
    for (var g = state.strips.length - 1; g >= 0; g--) {
      if (stripUsed(g)) {
        return g + 1;
      }
    }
    return 0;
  }

  function setVisible(count) {
    if (count === view.visible) {
      return;
    }
    view.visible = count;
    for (var g = 0; g < ui.strips.length; g++) {
      ui.strips[g].root.style.display = g < count ? 'block' : 'none';
    }
    place(ui.rail, 0, 0, railWidth(), ui.rail.offsetHeight);
    setOffset(view.offset);
  }

  // New tracks show up at once; strips are hidden only after staying empty for
  // a moment, because Logic briefly clears the display when switching views.
  function updateVisible() {
    var used = usedCount();
    // Before Logic sends any names, show the first unit so the page isn't blank.
    var wanted = used || Math.min(PER_UNIT, state.strips.length);
    if (wanted >= view.visible) {
      if (view.hideTimer) {
        clearTimeout(view.hideTimer);
        view.hideTimer = null;
      }
      setVisible(wanted);
    } else if (!view.hideTimer) {
      view.hideTimer = setTimeout(function () {
        view.hideTimer = null;
        var count = usedCount() || Math.min(PER_UNIT, state.strips.length);
        if (count < view.visible) {
          setVisible(count);
        }
      }, HIDE_DELAY);
    }
  }

  // ---------- strips without a track ----------
  // Strips Logic leaves blank are dimmed and labelled "Empty", and when every
  // strip is blank a hint says why. That happens when the page points past the
  // last track, e.g. when it shares a Control Surfaces group with a hardware
  // controller. Like hiding, this waits a moment, because Logic briefly clears
  // the display when switching views.

  function setEmpty(s, on) {
    s.empty = on;
    s.root.className = s.root.className.replace(/ empty/g, '') + (on ? ' empty' : '');
    var lines = state.lcd[s.address.u];
    if (lines) {
      setText(s.name, on ? 'Empty' : trim(lines[0].substr(s.address.ch * LCD_CELL, LCD_CELL)));
    }
  }

  function noTracks() {
    return state.logic && usedCount() === 0;
  }

  function updateEmpty() {
    var pending = false;
    for (var g = 0; g < ui.strips.length; g++) {
      var s = ui.strips[g];
      if (!state.logic || stripUsed(g)) {
        if (s.empty) {
          setEmpty(s, false);
        }
      } else if (!s.empty) {
        pending = true;
      }
    }
    if (!noTracks()) {
      ui.emptyHint.style.display = 'none';
    } else if (ui.emptyHint.style.display !== 'block') {
      pending = true;
    }
    if (pending && !view.emptyTimer) {
      view.emptyTimer = setTimeout(function () {
        view.emptyTimer = null;
        for (var g = 0; g < ui.strips.length; g++) {
          if (state.logic && !stripUsed(g) && !ui.strips[g].empty) {
            setEmpty(ui.strips[g], true);
          }
        }
        if (noTracks()) {
          ui.emptyHint.style.display = 'block';
        }
      }, HIDE_DELAY);
    }
  }

  function faderMessage(s, extra) {
    var msg = { u: s.address.u, ch: s.address.ch };
    for (var k in extra) {
      if (extra.hasOwnProperty(k)) {
        msg[k] = extra[k];
      }
    }
    return msg;
  }

  function bindFader(s) {
    var st = s.state;
    var startY, startValue, lastSent = 0, timer = null;

    function flush() {
      timer = null;
      lastSent = now();
      send(faderMessage(s, { t: 'fader', v: st.fader }));
    }

    function handler() {
      return {
        start: function (x, y) {
          startY = y;
          startValue = st.fader;
          st.touched = true;
          s.levelText = null;
          renderFader(s);
          send(faderMessage(s, { t: 'touch', down: true }));
        },
        move: function (x, y) {
          if (startValue === null) {
            // Position unknown (the bridge has asked Logic for it): never guess,
            // or Logic's fader would jump. Start moving once it arrives.
            if (st.fader === null) {
              return;
            }
            startValue = st.fader;
            startY = y;
          }
          var v = startValue - (y - startY) / s.geo.trackH * FADER_MAX;
          v = Math.round(clamp(v, 0, FADER_MAX));
          if (v === st.fader) {
            return;
          }
          st.fader = v;
          renderFader(s);
          var wait = SEND_INTERVAL - (now() - lastSent);
          if (wait <= 0) {
            if (timer) {
              clearTimeout(timer);
            }
            flush();
          } else if (!timer) {
            timer = setTimeout(flush, wait);
          }
        },
        end: function () {
          if (timer) {
            clearTimeout(timer);
            flush();
          }
          st.touched = false;
          renderFader(s);
          send(faderMessage(s, { t: 'touch', down: false }));
          if (s.g === null) {
            masterMoved();
          }
        }
      };
    }
    bindPointer(s.zone, handler);
    bindPointer(s.cap, handler);
  }

  function bindVpot(s) {
    var a = s.address;
    bindPointer(s.vpot, function () {
      var startY, sentSteps, moved;
      return {
        start: function (x, y) {
          startY = y;
          sentSteps = 0;
          moved = false;
          s.vpot.className += ' pressed';
        },
        move: function (x, y) {
          var steps = Math.round((startY - y) / VPOT_STEP_PX);
          if (Math.abs(startY - y) > 4) {
            moved = true;
          }
          var delta = steps - sentSteps;
          if (delta !== 0) {
            sentSteps = steps;
            send({ t: 'vpot', u: a.u, ch: a.ch, d: clamp(delta, -15, 15) });
          }
        },
        end: function () {
          s.vpot.className = s.vpot.className.replace(/ pressed/g, '');
          if (!moved) {
            // A tap presses the V-Pot (e.g. resets pan in Logic).
            send({ t: 'btn', name: 'vpot', u: a.u, ch: a.ch, down: true });
            send({ t: 'btn', name: 'vpot', u: a.u, ch: a.ch, down: false });
          }
        }
      };
    });
  }

  // ---------- scrolling the strips ----------

  function railWidth() {
    return view.visible * view.stripW;
  }

  function setOffset(x) {
    var min = Math.min(0, view.viewW - railWidth());
    view.offset = clamp(x, min, 0);
    setTransform(ui.rail, 'translate3d(' + Math.round(view.offset) + 'px,0,0)');
    renderScrollbar();
  }

  function renderScrollbar() {
    var total = railWidth();
    var moreLeft = view.offset < -1;
    var moreRight = view.offset + total > view.viewW + 1;
    ui.moreLeft.style.display = moreLeft ? 'block' : 'none';
    ui.moreRight.style.display = moreRight ? 'block' : 'none';
    if (total <= view.viewW + 1) {
      ui.scrollbar.style.display = 'none';
      return;
    }
    ui.scrollbar.style.display = 'block';
    var w = view.viewW / total * view.viewW;
    var left = -view.offset / total * view.viewW;
    place(ui.thumb, left, 0, w, 4);
  }

  function bindPan() {
    bindPointer(ui.panZone, function () {
      var startX, startOffset;
      return {
        start: function (x) {
          startX = x;
          startOffset = view.offset;
          ui.viewport.className = 'viewport panning';
        },
        move: function (x) {
          setOffset(startOffset + (x - startX));
        },
        end: function () {
          ui.viewport.className = 'viewport';
          // Snap so that a whole strip sits at the left edge.
          setOffset(Math.round(view.offset / view.stripW) * view.stripW);
        }
      };
    });
  }

  // ---------- rendering ----------

  // null means "Logic has not told us yet"
  function faderValue(v) {
    return typeof v === 'number' ? v : null;
  }

  function renderFader(s) {
    var g = s.geo;
    if (!g) {
      return;
    }
    var known = s.state.fader !== null;
    var cls = 'cap' + (s.state.touched ? ' touched' : '') + (known ? '' : ' unknown');
    if (s.cap.className !== cls) {
      s.cap.className = cls;
    }
    var tip = s.state.touched && s.levelText ? 'block' : 'none';
    if (tip === 'block') {
      setText(s.tip, s.levelText);
    }
    if (s.tip.style.display !== tip) {
      s.tip.style.display = tip;
    }
    // Unknown position (Logic has not sent it yet): park the cap at 0 dB, dimmed.
    var value = known ? s.state.fader : dbToValue(0);
    var y = g.trackTop + (1 - value / FADER_MAX) * g.trackH - g.capH / 2;
    s.cap.style.top = Math.round(y) + 'px';
  }

  function renderVpot(s) {
    var v = s.state.vpot;
    var pos = v & 0x0F;
    s.pointer.style.display = pos ? 'block' : 'none';
    if (pos) {
      var angle = -135 + (clamp(pos, 1, 11) - 1) * 27;
      setTransform(s.pointer, 'rotate(' + angle + 'deg)');
    }
    s.vpot.className = 'vpot' + (v & 0x40 ? ' center' : '');
  }

  function renderMeter(s) {
    var level = s.state.meter;
    s.level.style.height = Math.round(level / 12 * 100) + '%';
    s.level.className = 'level' + (level >= 12 ? ' clip' : (level >= 10 ? ' hot' : ''));
  }

  function renderLcd(unit) {
    var lines = state.lcd[unit];
    if (!lines) {
      return;
    }
    for (var ch = 0; ch < PER_UNIT; ch++) {
      var s = ui.strips[unit * PER_UNIT + ch];
      if (!s) {
        continue;
      }
      setText(s.name, s.empty ? 'Empty' : trim(lines[0].substr(ch * LCD_CELL, LCD_CELL)));
      setText(s.value, shortValue(lines[1].substr(ch * LCD_CELL, LCD_CELL)));
    }
    updateVisible();
    updateEmpty();
  }

  function renderStatus() {
    var cls = '', text;
    if (!state.bridge) {
      text = 'Connecting to bridge…';
    } else if (!state.logic) {
      cls = 'bridge';
      text = 'Waiting for Logic';
    } else {
      cls = 'logic';
      text = 'Logic' + (state.latency !== null ? ' · ' + state.latency + ' ms' : '');
    }
    ui.status.className = cls;
    setText(ui.statusText, text);
    if (ui.emptyHint) {
      updateEmpty();
    }
  }

  function renderAll() {
    for (var g = 0; g < ui.strips.length; g++) {
      var s = ui.strips[g];
      renderFader(s);
      renderVpot(s);
      renderMeter(s);
    }
    renderFader(ui.master);
    for (var u = 0; u < state.units; u++) {
      renderLcd(u);
    }
    renderStatus();
  }

  // Meters fall back on their own between updates from Logic.
  setInterval(function () {
    var t = now();
    for (var g = 0; g < ui.strips.length; g++) {
      var st = state.strips[g];
      if (st.meter > 0 && t - st.meterTime > 150) {
        st.meter -= 1;
        st.meterTime = t - 50;
        renderMeter(ui.strips[g]);
      }
    }
  }, 100);

  // ---------- a touched fader's level ----------
  // While a fader is touched (here, on another device or on hardware), Logic
  // shows its level on the display: it writes "Volume" over that strip's name,
  // the level near its value, and blanks the strips to its right on the same
  // unit. The master has no display, so Logic uses the last strip of the first
  // unit for it. The page keeps showing every strip's own text (so none of them
  // looks empty) and puts the level in that strip's value, or the master's label.

  var MASTER_HOLD = 1500;    // ms after the master last moved that "Volume" on strip 8 is its level
  var LEVEL_RE = /([-+]?\d+(?:[.,]\d+)?)\s*dB|(-?(?:inf|\u221e))/i;
  var levelView = { clean: [], over: [], moved: {}, masterMoved: 0 };

  // Show a fader's level on its cap (only while it is touched here).
  function setCapLevel(s, level) {
    var text = level ? level + ' dB' : null;
    if (s && s.levelText !== text) {
      s.levelText = text;
      renderFader(s);
    }
  }

  function cellText(line, ch) {
    return trim(line.substr(ch * LCD_CELL, LCD_CELL));
  }

  var MOVED_HOLD = 1500;     // ms after a fader last moved that "Volume" over it is its level

  function faderBusy(u, ch) {
    var g = u * PER_UNIT + ch;
    var st = state.strips[g];
    return !!st && (st.touched || now() - (levelView.moved[g] || 0) < MOVED_HOLD);
  }

  function masterBusy() {
    return state.master.touched || now() - levelView.masterMoved < MASTER_HOLD;
  }

  // The level Logic shows over strip ch: in a 14-character field over it and
  // the next strip, or for the last strip over it and the one before.
  function levelAt(line, ch) {
    var last = ch === PER_UNIT - 1;
    var from = last ? (ch - 1) * LCD_CELL : Math.max(0, ch * LCD_CELL - 1);
    var m = LEVEL_RE.exec(line.substr(from, 2 * LCD_CELL + 1));
    // Line 2 can lag behind line 1: a level further right is an older one.
    if (!m || (!last && m.index > ch * LCD_CELL - from + 1)) {
      return null;
    }
    return m[1] || m[2];
  }

  // Which cells a level ("-12,0 dB") covers on a line; it may run over two.
  function levelCells(line) {
    var cells = [];
    var re = new RegExp(LEVEL_RE.source, 'gi');
    var m;
    while ((m = re.exec(line))) {
      var last = Math.floor((m.index + m[0].length - 1) / LCD_CELL);
      for (var ch = Math.floor(m.index / LCD_CELL); ch <= last; ch++) {
        cells[ch] = true;
      }
    }
    return cells;
  }

  // lines: a unit's display from Logic. Returns the lines to show on the strips.
  // While a fader is touched (or a knob turned: "Pan") Logic writes "Volume" and its level over its strip
  // and a neighbour, sends the two lines apart, and leaves all of it there until
  // every fader is let go. So while any strip says "Volume" the others keep
  // their last real text, and a fader being moved shows its level.
  function touchedLevel(u, lines) {
    var clean = levelView.clean[u] || lines;
    var ch;
    // A message across several strips ("Pan/Surround parameter: Pan") while a
    // knob starts turning: keep the strips as they were.
    if (levelView.clean[u] && / parameter: /.test(lines[0])) {
      return clean;
    }
    var over = [];
    var any = false;
    for (ch = 0; ch < PER_UNIT; ch++) {
      // Logic's label for the fader or knob being moved; a track really called
      // that was already there before.
      var label = cellText(lines[0], ch);
      over[ch] = (label === 'Volume' || label === 'Pan') && cellText(clean[0], ch) !== label;
      any = any || over[ch];
    }
    var master = u === 0 && over[PER_UNIT - 1] && masterBusy();
    var wasOver = levelView.over[u];
    levelView.over[u] = any;
    if (any) {
      var keep1 = clean[1];
      for (ch = 0; ch < PER_UNIT; ch++) {
        if (over[ch] && cellText(lines[0], ch) === 'Pan') {
          // A knob being turned: its new pan value is under it, as usual.
          var at = ch * LCD_CELL;
          keep1 = keep1.substr(0, at) + pad(lines[1].substr(at, LCD_CELL), LCD_CELL) +
            keep1.substr(at + LCD_CELL);
          continue;
        }
        var level = over[ch] ? levelAt(lines[1], ch) : null;
        if (!level) {
          continue;
        }
        if (master && ch === PER_UNIT - 1) {
          setCapLevel(ui.master, level);
        } else if (faderBusy(u, ch)) {
          setCapLevel(ui.strips[u * PER_UNIT + ch], level);
        }
      }
      levelView.clean[u] = clean = [clean[0], keep1];
      return clean;
    }
    // Just after the faders are let go (or while the master moves) the names
    // come back a moment before the levels under them are cleared.
    var levels = levelCells(lines[1]);
    var masterLeft = u === 0 && masterBusy() && levels[PER_UNIT - 1];
    var line1 = '';
    for (ch = 0; ch < PER_UNIT; ch++) {
      var cell = lines[1].substr(ch * LCD_CELL, LCD_CELL);
      if ((wasOver && levels.length) ||
          (levels[ch] && masterLeft && ch >= PER_UNIT - 2 &&
           !LEVEL_RE.test(clean[1].substr(ch * LCD_CELL, LCD_CELL)))) {
        cell = clean[1].substr(ch * LCD_CELL, LCD_CELL);
      }
      line1 += pad(cell, LCD_CELL);
    }
    levelView.clean[u] = [lines[0], line1];
    return levelView.clean[u];
  }

  // The master moved (here or elsewhere): its level may be on strip 8 for a moment.
  function masterMoved() {
    levelView.masterMoved = now();
  }

  // ---------- events from the bridge ----------

  function stripFor(ev) {
    var g = (ev.u || 0) * PER_UNIT + ev.ch;
    return ui.strips[g] || null;
  }

  function applyState(ev) {
    var units = ev.units || [];
    if (units.length !== state.units) {
      buildStrips(units.length);
      layout();
    }
    state.logic = !!ev.logic;
    setText(ui.timecode, ev.tc || '');
    setText(ui.assign, ev.assign || '');
    // Global button lights come from the main unit.
    var key;
    for (key in ui.buttons) {
      if (ui.buttons.hasOwnProperty(key) && key.indexOf(':') < 0) {
        setLed(key, null, (units[0] && units[0].leds[key]) || 0);
      }
    }
    for (var u = 0; u < units.length; u++) {
      var unit = units[u];
      state.lcd[u] = touchedLevel(u, unit.lcd);
      for (var ch = 0; ch < PER_UNIT; ch++) {
        var g = u * PER_UNIT + ch;
        var st = state.strips[g];
        if (!st.touched) {
          st.fader = faderValue(unit.faders[ch]);
        }
        st.vpot = unit.vpots[ch] || 0;
        st.meter = unit.meters[ch] || 0;
        for (var b = 0; b < STRIP_BUTTONS.length; b++) {
          var name = STRIP_BUTTONS[b].name;
          setLed(name, g, unit.leds[name + ch] || 0);
        }
      }
    }
    if (units[0] && !state.master.touched) {
      state.master.fader = faderValue(units[0].faders[MASTER_CH]);
    }
    // On a fresh state, hide unused strips right away (no delay, no flash of empty strips).
    setVisible(usedCount() || Math.min(PER_UNIT, state.strips.length));
    renderAll();
  }

  function applyEvent(ev) {
    var s;
    switch (ev.t) {
      case 'state':
        applyState(ev);
        break;
      case 'logic':
        state.logic = ev.on;
        renderStatus();
        break;
      case 'fader':
        if (ev.ch === MASTER_CH && !ev.u) {
          masterMoved();
        } else if (ev.ch < MASTER_CH) {
          levelView.moved[(ev.u || 0) * PER_UNIT + ev.ch] = now();
        }
        s = ev.ch === MASTER_CH ? ui.master : stripFor(ev);
        // While touched the page owns the fader, unless it is still waiting to learn where it is.
        if (s && (!s.state.touched || s.state.fader === null)) {
          s.state.fader = ev.v;
          renderFader(s);
        }
        break;
      case 'led':
        if (ev.ch === null || ev.ch === undefined) {
          if (!ev.u) {
            setLed(ev.name, null, ev.v);
          }
        } else {
          setLed(ev.name, (ev.u || 0) * PER_UNIT + ev.ch, ev.v);
        }
        break;
      case 'lcd':
        // Logic's own notice that its MIDI ports changed (a device came or went).
        if (ui.portsWarning && /MIDI ports changed/.test(ev.lines[0] || '')) {
          ui.portsWarning.style.display = 'block';
        }
        if (state.lcd[ev.u || 0]) {
          state.lcd[ev.u || 0] = touchedLevel(ev.u || 0, ev.lines);
          renderLcd(ev.u || 0);
        }
        break;
      case 'vpot':
        s = stripFor(ev);
        if (s) {
          s.state.vpot = ev.v;
          renderVpot(s);
        }
        break;
      case 'meter':
        s = stripFor(ev);
        if (s) {
          s.state.meter = ev.v;
          s.state.meterTime = now();
          renderMeter(s);
        }
        break;
      case 'tc':
        setText(ui.timecode, ev.text);
        break;
      case 'assign':
        setText(ui.assign, ev.text);
        break;
    }
  }

  // ---------- fader scale ----------

  var RULER_PAD = 7;       // room above/below the track for the end labels
  var rulerCache = {};

  // dB -> fader position (0-16383), interpolating DB_POINTS.
  function dbToValue(db) {
    if (db === -Infinity) {
      return 0;
    }
    for (var i = 1; i < DB_POINTS.length; i++) {
      var a = DB_POINTS[i - 1], b = DB_POINTS[i];
      if (db <= b[1]) {
        if (a[1] === -Infinity) {
          return b[0];
        }
        return a[0] + (db - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
      }
    }
    return FADER_MAX;
  }

  function dbLabel(db) {
    if (db === -Infinity) {
      return '-∞';
    }
    return (db > 0 ? '+' : '') + db;
  }

  // Draws the scale once per size into an image that every strip reuses.
  // Returns { url, w, h } or null when the browser has no canvas.
  function rulerImage(trackH, width, capHalf) {
    width = Math.floor(width);
    if (width < 6) {
      return null;
    }
    var key = Math.round(trackH) + 'x' + width + 'x' + Math.round(capHalf);
    if (rulerCache.hasOwnProperty(key)) {
      return rulerCache[key];
    }
    var canvas = document.createElement('canvas');
    if (!canvas.getContext) {
      rulerCache[key] = null;
      return null;
    }
    var ratio = window.devicePixelRatio || 1;
    var h = Math.round(trackH) + 2 * RULER_PAD;
    canvas.width = width * ratio;
    canvas.height = h * ratio;
    var c = canvas.getContext('2d');
    c.scale(ratio, ratio);
    // Labels only if they fit beside the fader cap.
    var labels = width - capHalf >= 15;
    c.font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
    c.textAlign = 'right';
    c.textBaseline = 'middle';
    var lastY = -100;
    for (var i = 0; i < RULER_MARKS.length; i++) {
      var db = RULER_MARKS[i];
      var y = Math.round(RULER_PAD + (1 - dbToValue(db) / FADER_MAX) * trackH) + 0.5;
      var zero = db === 0;
      c.strokeStyle = zero ? '#b4bac2' : '#5c626a';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(0, y);
      c.lineTo(zero ? 8 : 5, y);
      c.stroke();
      if (labels && y - lastY >= 10) {
        c.fillStyle = zero ? '#e0e3e6' : '#8f959d';
        c.fillText(dbLabel(db), width - 1, y);
        lastY = y;
      }
    }
    var result = { url: canvas.toDataURL('image/png'), w: width, h: h };
    rulerCache[key] = result;
    return result;
  }

  // ---------- go to beginning ----------

  function tap(name) {
    send({ t: 'btn', name: name, down: true });
    send({ t: 'btn', name: name, down: false });
  }

  // Logic's Mackie mapping: pressing Stop a second time returns the playhead to
  // the project start (or the cycle start when Cycle is on). If Logic was
  // playing, start it again from there.
  function returnToZero() {
    var playing = state.leds.play === 1;
    tap('stop');
    setTimeout(function () {
      tap('stop');
      if (playing) {
        setTimeout(function () { tap('play'); }, 80);
      }
    }, 80);
  }

  // ---------- layout ----------

  function layoutStrip(s, SW, SH, d) {
    var master = s.g === null;
    // The master fader lines up with the strip faders (same length), so it doesn't dominate
    var top = d.faderTop;
    place(s.root, master ? 0 : s.g * SW, 0, SW, SH);
    place(s.name, 2, d.p, SW - 4, d.nameH);
    s.name.style.fontSize = d.fontPx + 'px';
    s.name.style.lineHeight = d.nameH + 'px';
    if (!master) {
      place(s.value, 2, d.p + d.nameH, SW - 4, d.nameH);
      s.value.style.fontSize = d.fontPx + 'px';
      s.value.style.lineHeight = d.nameH + 'px';
      place(s.grip, d.p + 2, d.gripTop, SW - 2 * d.p - 4, d.gripH);
      place(s.vpot, (SW - d.knob) / 2, d.knobTop, d.knob, d.knob);
      var btnW = (SW - (d.btnCols + 1) * d.p) / d.btnCols;
      for (var i = 0; i < s.buttons.length; i++) {
        var col = i % d.btnCols, row = (i - col) / d.btnCols;
        place(s.buttons[i], d.p + col * (btnW + d.p), d.btnTop + row * (d.btnH + d.p), btnW, d.btnH);
        s.buttons[i].style.lineHeight = (d.btnH - 2) + 'px';
        // Narrow strips (phones): short labels, so they aren't cut off
        var font = Math.round(clamp(btnW / 4.6, 9, 12));
        var label = STRIP_BUTTONS[i].label;
        if (label.length * font * 0.7 + 4 > btnW) {
          label = STRIP_BUTTONS[i].short;
          font = Math.round(clamp((btnW - 4) / (label.length * 0.7), 7, 12));
        }
        s.buttons[i].style.fontSize = font + 'px';
        setText(s.buttons[i], label);
      }
    }
    // fader: track runs between the centres of the cap's highest and lowest positions
    var trackTop = top + d.capH / 2;
    var trackH = d.bottomEdge - d.capH / 2 - trackTop;
    var cx = SW / 2 + (master ? 0 : 5);
    place(s.track, cx - 3, trackTop, 6, trackH);
    var ruler = rulerImage(trackH, SW - cx - 5, d.capW / 2 - 3);
    if (ruler) {
      place(s.ruler, cx + 3, trackTop - RULER_PAD, ruler.w, trackH + 2 * RULER_PAD);
      if (s.rulerUrl !== ruler.url) {
        s.rulerUrl = ruler.url;
        s.ruler.style.backgroundImage = 'url(' + ruler.url + ')';
        s.ruler.style.webkitBackgroundSize = ruler.w + 'px ' + ruler.h + 'px';
        s.ruler.style.backgroundSize = ruler.w + 'px ' + ruler.h + 'px';
      }
    }
    place(s.zone, 0, top, SW, d.bottomEdge - top);
    place(s.cap, cx - d.capW / 2, 0, d.capW, d.capH);
    if (!master) {
      place(s.meter, cx - d.capW / 2 - 9, trackTop, 5, trackH);
    }
    s.geo = { trackTop: trackTop, trackH: trackH, capH: d.capH };
  }

  function layout() {
    var W = window.innerWidth;
    var H = window.innerHeight;
    var barH = Math.round(clamp(H * 0.075, 40, 60));
    var i;

    // top bar: status, displays and transport in one row; on narrow screens
    // (phones) the transport gets a row of its own below the displays
    var segFont = Math.round(barH * 0.42);
    ui.timecode.style.fontSize = segFont + 'px';
    ui.assign.style.fontSize = segFont + 'px';
    ui.timecode.style.lineHeight = (barH - 14) + 'px';
    ui.assign.style.lineHeight = (barH - 14) + 'px';
    // Measure the displays at their widest (the timecode may still be empty)
    var tcText = ui.timecode.firstChild ? ui.timecode.firstChild.nodeValue : '';
    setText(ui.timecode, '888. 8. 8.888');
    ui.displays.style.width = 'auto';
    var displaysW = ui.displays.offsetWidth + 16;
    setText(ui.timecode, tcText);
    var statusW = Math.min(170, W * 0.2);
    var tb = ui.transport.childNodes;
    var n = TRANSPORT.length;
    var tw = Math.min(W * 0.5, n * 66);
    var twoRows = tw / n < 40 || W - tw - statusW < displaysW;
    var topH = twoRows ? 2 * barH : barH;
    var bw, tx, ty;
    if (twoRows) {
      bw = Math.min((W - 8) / n, 90);
      tx = (W - bw * n) / 2;
      ty = barH;
    } else {
      bw = tw / n;
      tx = W - tw;
      ty = 0;
    }
    for (i = 0; i < tb.length; i++) {
      place(tb[i], tx + i * bw + 2, ty + 5, bw - 4, barH - 10);
      // A long label goes on two lines when it doesn't fit on one (phones): split it
      // at the space ourselves, so it's always exactly two lines, centred.
      var wrap = false;
      if (TRANSPORT[i].wrap) {
        setText(tb[i], TRANSPORT[i].label);
        wrap = tb[i].scrollWidth > tb[i].clientWidth;
        if (wrap) {
          var words = TRANSPORT[i].label.split(' ');
          setText(tb[i], words[0]);
          tb[i].appendChild(document.createElement('br'));
          tb[i].appendChild(document.createTextNode(words.slice(1).join(' ')));
        }
      }
      tb[i].style.lineHeight = (wrap ? (barH - 12) / 2 : barH - 12) + 'px';
    }
    ui.top.style.height = topH + 'px';
    ui.status.style.lineHeight = barH + 'px';
    ui.displays.style.left = statusW + 'px';
    ui.displays.style.width = (twoRows ? W - statusW - 10 : W - tw - statusW) + 'px';
    ui.displays.style.textAlign = twoRows ? 'right' : 'center';
    ui.displays.style.lineHeight = barH + 'px';

    // bottom bar: the buttons come in groups (split by null in BOTTOM). On narrow
    // screens they take two rows: navigation + edit on top, view modes + flip below.
    var groups = [[]];
    for (i = 0; i < BOTTOM.length; i++) {
      if (BOTTOM[i]) {
        groups[groups.length - 1].push(i);
      } else {
        groups.push([]);
      }
    }
    var gapW = 14;
    var oneRowW = (W - 8 - (groups.length - 1) * gapW) / (BOTTOM.length - groups.length + 1);
    var rows = oneRowW < 40 ? [[0, 3], [1, 2]] : [[0, 1, 2, 3]];
    var bottomH = rows.length * barH;
    ui.bottom.style.height = bottomH + 'px';
    var buttonOf = {}, k = 0;
    for (i = 0; i < BOTTOM.length; i++) {
      if (BOTTOM[i]) { buttonOf[i] = ui.bottomButtons[k++]; }
    }
    for (var r = 0; r < rows.length; r++) {
      var count = 0;
      for (var gi = 0; gi < rows[r].length; gi++) {
        count += groups[rows[r][gi]].length;
      }
      var bbw = (W - 8 - (rows[r].length - 1) * gapW) / count;
      var x = 4;
      for (gi = 0; gi < rows[r].length; gi++) {
        var group = groups[rows[r][gi]];
        for (var j = 0; j < group.length; j++) {
          var b = buttonOf[group[j]];
          place(b, x + 2, r * barH + 5, bbw - 4, barH - 10);
          b.style.lineHeight = (barH - 12) + 'px';
          b.style.fontSize = Math.round(clamp(bbw / 6.2, 8, 12)) + 'px';
          x += bbw;
        }
        x += gapW;
      }
    }

    // strips: the master is a fixed column on the right, the rest scroll
    var SH = H - topH - bottomH;
    var SW = Math.min(W / 9, MAX_STRIP_W);
    place(ui.stripsBox, 0, topH, W, SH);
    view.stripW = SW;
    view.viewW = W - SW;
    place(ui.viewport, 0, 0, view.viewW, SH);
    place(ui.masterBox, view.viewW, 0, SW, SH);

    var d = { p: 4 };
    d.nameH = Math.round(clamp(SH * 0.045, 14, 22));
    d.fontPx = Math.round(clamp(Math.min(d.nameH * 0.72, SW / 7.5), 9, 15));
    d.knob = Math.round(Math.min(SW * 0.5, SH * 0.11, 56));
    d.gripH = 10;
    d.gripTop = d.p + d.nameH * 2 + 3;
    d.knobTop = d.gripTop + d.gripH + 6;
    // Strip buttons: a 2 x 2 block, or one column on narrow strips (phones held
    // upright), where side by side they'd be too small to hit. The fader gets shorter.
    d.btnCols = (SW - 3 * d.p) / 2 < 30 ? 1 : 2;
    var btnRows = STRIP_BUTTONS.length / d.btnCols;
    d.btnH = d.btnCols === 1 ? Math.round(clamp(SH * 0.05, 28, 36)) : Math.round(clamp(SH * 0.06, 22, 40));
    d.btnTop = d.knobTop + d.knob + 8;
    d.faderTop = d.btnTop + btnRows * d.btnH + (btnRows - 1) * d.p + 10;
    d.capH = Math.round(clamp(SH * 0.07, 24, 44));
    d.capW = Math.round(Math.min(SW * 0.62, 60));
    d.bottomEdge = SH - d.p - 2;

    for (i = 0; i < ui.strips.length; i++) {
      layoutStrip(ui.strips[i], SW, SH, d);
    }
    layoutStrip(ui.master, SW, SH, d);
    place(ui.rail, 0, 0, railWidth(), SH);

    // Swiping over the names scrolls the strips; the bar above shows where you are.
    place(ui.panZone, 0, 0, view.viewW, d.gripTop + d.gripH + 3);
    place(ui.moreLeft, 0, d.gripTop - 4, 18, d.gripH + 8);
    place(ui.moreRight, view.viewW - 18, d.gripTop - 4, 18, d.gripH + 8);
    ui.moreLeft.style.lineHeight = ui.moreRight.style.lineHeight = (d.gripH + 6) + 'px';
    place(ui.scrollbar, 0, 0, view.viewW, 4);
    var hintW = Math.min(view.viewW - 24, 360);
    place(ui.emptyHint, (view.viewW - hintW) / 2, d.faderTop + 20, hintW);
    setOffset(Math.round(view.offset / SW) * SW);
    renderAll();
  }

  // ---------- build ----------

  function build() {
    var i;
    for (i = 0; i < TRANSPORT.length; i++) {
      makeButton(ui.transport, TRANSPORT[i]);
    }
    for (i = 0; i < BOTTOM.length; i++) {
      if (BOTTOM[i]) {
        ui.bottomButtons.push(makeButton(ui.bottom, BOTTOM[i]));
      }
    }
    ui.portsWarning = el('div', 'ports-warning', document.body);
    setText(ui.portsWarning, 'A MIDI device was plugged in or out, and Logic may now treat ' +
      'Legacy Remote as a keyboard: its buttons can play notes on a record-enabled track. ' +
      'If they do, quit and reopen Logic, or in Logic Pro \u2192 Control Surfaces \u2192 Setup ' +
      'choose Legacy Remote again as the input and output port. Tap to close.');
    ui.portsWarning.onclick = function () {
      ui.portsWarning.style.display = 'none';
    };
    ui.viewport = el('div', 'viewport', ui.stripsBox);
    ui.rail = el('div', 'rail', ui.viewport);
    ui.panZone = el('div', 'pan-zone', ui.viewport);
    ui.scrollbar = el('div', 'scrollbar', ui.viewport);
    ui.thumb = el('div', 'thumb', ui.scrollbar);
    ui.emptyHint = el('div', 'empty-hint', ui.viewport);
    el('b', null, ui.emptyHint).appendChild(document.createTextNode('No tracks on these strips'));
    el('div', null, ui.emptyHint).appendChild(document.createTextNode(
      'Tap \u00ab Bank to go back to your first tracks, or Pan for volume and pan. ' +
      'Also using a hardware controller? Give Legacy Remote its own row in ' +
      'Logic\u2019s Control Surfaces Setup.'));
    ui.moreLeft = el('div', 'more more-left', ui.viewport);
    ui.moreLeft.appendChild(document.createTextNode('\u2039'));
    ui.moreRight = el('div', 'more more-right', ui.viewport);
    ui.moreRight.appendChild(document.createTextNode('\u203a'));
    ui.masterBox = el('div', 'master-box', ui.stripsBox);
    ui.master = buildStrip(ui.masterBox, null);
    bindPan();
    buildStrips(1);   // until the bridge says how many units there are
  }

  build();
  layout();
  window.addEventListener('resize', layout, false);
  window.addEventListener('orientationchange', function () {
    setTimeout(layout, 300);
  }, false);

  connection = new window.LR.Connection('ws://' + window.location.host + '/ws', {
    onEvents: function (events) {
      for (var i = 0; i < events.length; i++) {
        applyEvent(events[i]);
      }
    },
    onStatus: function (connected) {
      state.bridge = connected;
      if (connected) {
        connection.log('connected: ' + navigator.userAgent);
      } else {
        state.logic = false;
        state.latency = null;
      }
      renderStatus();
    },
    onLatency: function (ms) {
      state.latency = ms;
      renderStatus();
    }
  });
}());
