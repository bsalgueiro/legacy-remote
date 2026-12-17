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
  var SIDE_MAX_H = 420;     // strips shorter than this (a phone on its side): plug-ins beside them
  var SIDE_STRIPS = 0.4;    // ...and the strips take about this much of the width
  var HIDE_DELAY = 1000;    // ms a strip must stay empty before it is hidden

  // Logic fader position (0-16383) -> dB, measured: the levels Logic showed on
  // its display while faders moved (1,900 readings).
  var DB_POINTS = [
    [0, -Infinity],
    [500, -60],
    [1000, -55],
    [1600, -49],
    [2000, -45],
    [2400, -41],
    [2800, -37.3],
    [3200, -34.5],
    [3600, -32.5],
    [4000, -30],
    [4400, -27],
    [4938, -23.1],
    [5167, -21.1],
    [5600, -18.8],
    [6000, -17.1],
    [6400, -15.3],
    [6800, -13.6],
    [7200, -12],
    [7600, -10.1],
    [8000, -9.4],
    [8400, -8.7],
    [8962, -7.6],
    [9600, -6.5],
    [10200, -5.5],
    [10800, -4.1],
    [11208, -3.1],
    [11407, -2.6],
    [12044, -1.0],
    [12443, 0],
    [12765, 0.8],
    [13200, 1.8],
    [13650, 3],
    [14200, 4.2],
    [14900, 6]      // Logic's maximum: further up stays +6
  ];
  var ZERO_DB = 12443;       // the fader at 0 dB (in DB_POINTS)
  var RULER_MARKS = [6, 3, 0, -3, -6, -10, -15, -20, -30, -40, -60, -Infinity];
  var RULER_SHORT = [0, -60, -20, 6, -10, -40];   // the ones a short fader names, in order

  var TRANSPORT = [
    { name: 'rtz', icons: ['i-bar', 'i-rew'], press: returnToZero },
    { name: 'rewind', icon: 'i-rew', double: true },
    { name: 'fast_forward', icon: 'i-ff', double: true },
    { name: 'stop', icon: 'i-stop' },
    { name: 'play', icon: 'i-play' },
    { name: 'record', icon: 'i-rec' },
    { name: 'cycle', label: 'Cycle', svg: 'cycle' },
    { name: 'click', label: 'Click', svg: 'click' },
    // Not a Mackie Control button: the bridge toggles it in Logic's Record menu, so
    // it's shown only while macOS lets it (state.menu); the others take its place otherwise.
    { name: 'low_latency', label: 'Low Latency Mode', svg: 'lowlat', menu: true }
  ];

  // Icons drawn in SVG on a 24-pixel grid, in the button's text colour (inline SVG works from
  // iOS 5, Android 3 and IE9): lines, and shapes filled. Cycle's loop, the metronome (an
  // equal-sided triangle with rounded corners and its arm) and Low Latency Mode's gauge.
  var SVG_ICONS = {
    // a track's automation, as Logic draws it: a line between two points
    auto: { lines: ['M2.5 16H6', 'M9.2 14.8L14.3 9.7', 'M17.5 8.5H21.5',
                    'M5.9 16a1.75 1.75 0 1 0 3.5 0a1.75 1.75 0 1 0 -3.5 0',
                    'M14.1 8.5a1.75 1.75 0 1 0 3.5 0a1.75 1.75 0 1 0 -3.5 0'] },
    cycle: { lines: ['M4.5 12.5V10a3.5 3.5 0 0 1 3.5-3.5h11', 'M16.5 4l2.5 2.5-2.5 2.5',
      'M19.5 11.5V14a3.5 3.5 0 0 1-3.5 3.5H5', 'M7.5 20l-2.5-2.5 2.5-2.5'] },
    click: { lines: ['M10.9 6.4Q12 4.5 13.1 6.4L19.9 18.2Q21 20.1 18.8 20.1H5.2Q3 20.1 4.1 18.2Z', 'M6.6 15.5h10.8', 'M12 15.5L18.5 5.5'] },
    lowlat: {
      lines: ['M12 13.5L16 8.5'],
      fills: ['M12 3a10 10 0 0 0-7.8 16.3l1.6-1.3A8 8 0 1 1 18.2 18l1.6 1.3A10 10 0 0 0 12 3Z',
        'M12 13.5m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0']
    }
  };
  var SVG_NS = 'http://www.w3.org/2000/svg';

  function svgIcon(parent, name) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'svg-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '28');
    svg.setAttribute('height', '28');
    var icon = SVG_ICONS[name];
    var lines = icon.lines || [];
    var fills = icon.fills || [];
    var n, path;
    for (n = 0; n < lines.length; n++) {
      path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', lines[n]);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.7');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(path);
    }
    for (n = 0; n < fills.length; n++) {
      path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', fills[n]);
      path.setAttribute('fill', 'currentColor');
      svg.appendChild(path);
    }
    parent.appendChild(svg);
  }


  // null = a gap between groups
  var BOTTOM = [
    // Logic's Pan view: faders for volume, knobs for pan. (Its Track view,
    // with track settings on the knobs, isn't offered.) Flip (faders and knobs
    // swapped) has no button either: if Logic is left in it, Volume turns it off.
    { name: 'pan', label: 'Volume', view: 'i-fader', after: function () {
      sendView.cancel();
      pluginView.leave();
      if (state.leds.flip) {
        tap('flip');
      }
    } },
    { name: 'send', label: 'Sends', view: 'i-knob',
      // Already there: another press would make Logic go to its next Send view.
      skip: function () { return sendView.isShown() || sendView.isOpening() || sendView.isComing(); },
      after: function () {
        pluginView.leave();
        sendView.entered();
      } },
    // Plug-in shows the selected track's plug-ins (the Channel EQ as a graph): see plugins.js.
    { name: 'plugin', label: 'Plug-ins', view: 'i-plug', after: function () {
      sendView.cancel();
      pluginView.entered();
    } },
    null,
    { name: 'undo', label: 'Undo' },
    { name: 'save', label: 'Save' },
    // Not a Mackie Control button: the bridge clicks Create Marker in Logic's menu. Shown
    // only while macOS lets it (state.menu); Undo and Save take its place otherwise.
    { name: 'marker', label: 'Marker', menu: true }
  ];

  // Sends shows only the last two: Logic uses Mute and Solo for the sends there.
  // AUTO isn't a Mackie Control button: it selects the track and opens the pop-up of its
  // automation modes (automation.js). A tap on a track's name selects it.
  var STRIP_BUTTONS = [
    { name: 'mute', label: 'M', short: 'M' },
    { name: 'solo', label: 'S', short: 'S' },
    { name: 'auto', label: 'AUTO', short: 'Aut', press: function (address, b) {
      automation.open(address.g, b);
    } },
    { name: 'rec', label: 'R', short: 'R' }
  ];

  // The strips' lights from Logic: SEL has no button here, but shows as the selected strip.
  var STRIP_LEDS = ['mute', 'solo', 'rec', 'select'];

  // Above the master, for all the tracks. Not Mackie Control buttons: the bridge clears every
  // Mute, and clears the solos or brings them back. Reset (it unmutes), not Mute: it never mutes
  // the master.
  var ALL_BUTTONS = [
    { name: 'unmute_all', label: 'RESET', short: 'RST' },
    { name: 'solo_any', label: 'SOLO', short: 'S' }
  ];

  // ---------- state ----------

  var state = {
    bridge: false,
    paused: false,
    menu: false,    // the bridge can use Logic's menus (macOS allows it): Marker, Low Lat
    logic: false,
    latency: null,
    units: 0,
    lcd: [],        // per unit: [line1, line2], for the strips
    raw: [],        // the same as Logic sent it
    assign: '',     // Logic's two-character display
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
    tempoText: byId('tempo'),
    transport: byId('transport'),
    bottomButtons: [],
    rail: null,
    namesZone: null,
    overview: null,   // the whole mixer in small, above the strips (see layoutOverview)
    ovStrips: null,
    ovShadeL: null,   // the overview darkened outside the strips on screen
    ovShadeR: null
  };

  // Scrolling of the rail. visible = strips shown: the empty ones at the end
  // (no track in Logic) are hidden.
  var view = { stripW: 100, viewW: 0, ovW: 0, ovH: 30, switched: 0, growTimer: null, offset: 0, visible: 0, compact: false, hideTimer: null, emptyTimer: null,
              lost: false, lostTimer: null };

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

  var lastInput = 0;   // when this device was last touched

  function bindPointer(element, makeHandler) {
    element.addEventListener('touchstart', function (e) {
      e.preventDefault();   // also stops the emulated mouse events
      lastInput = now();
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
      lastInput = now();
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

  // Let go of everything at once, as if the fingers were lifted.
  function endTouches() {
    var held = activeTouches, mouse = mouseHandler;
    activeTouches = {};
    mouseHandler = null;
    for (var id in held) {
      if (held.hasOwnProperty(id)) {
        held[id].end();
      }
    }
    if (mouse) {
      mouse.end();
    }
  }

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
    if (def.svg) {
      svgIcon(b, def.svg);
      b.title = def.label;
    } else if (def.icons) {
      for (var n = 0; n < def.icons.length; n++) {
        el('span', 'icon ' + def.icons[n], b);
      }
    } else if (def.icon) {
      el('span', 'icon ' + def.icon, b);
      if (def.double) {
        el('span', 'icon ' + def.icon, b);
      }
    } else {
      if (def.view) {
        b.className += ' view';
        el('span', 'icon ' + def.view, b);
      }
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
      var skipped = !!def.skip && def.skip();
      return {
        start: function () {
          b.className += ' pressed';
          if (skipped) {
            return;
          }
          if (def.press) {
            def.press(address, b);
          } else {
            send(message(true));
          }
          if (def.after) {
            def.after();
          }
        },
        move: function () {},
        end: function () {
          b.className = b.className.replace(/ pressed/g, '');
          if (!def.press && !skipped) {
            send(message(false));
          }
        }
      };
    });
    return b;
  }

  // Selects a track in Logic, as its SEL button would (a tap on its name, or its AUTO button).
  function selectStrip(g) {
    var a = stripAddress(g);
    send({ t: 'btn', name: 'select', u: a.u, ch: a.ch, down: true });
    send({ t: 'btn', name: 'select', u: a.u, ch: a.ch, down: false });
    if (pluginView) {
      pluginView.selecting();   // this device picks the track: it shows its plug-ins
    }
  }

  // The AUTO buttons show the selected track's automation mode (automation.js).
  function renderAutos() {
    if (still || !automation) {
      return;
    }
    for (var g = 0; g < ui.strips.length; g++) {
      var b = ui.strips[g].autoButton;
      if (b) {
        var look = automation.label(g);
        var cls = 'btn b-auto' + look.cls + (/ pressed/.test(b.className) ? ' pressed' : '');
        if (b.className !== cls) {
          b.className = cls;
        }
        if (look.cls === '' || look.cls === ' m-off') {
          autoIcon(b);         // no mode to show: Logic's automation icon
        } else {
          fitLabel(b, look.text, look.short, b.fitW);
        }
      }
    }
    automation.update();
  }

  // The automation icon on an AUTO button, as big as the button allows.
  function autoIcon(b) {
    var size = Math.round(clamp(Math.min(b.fitW || 24, b.fitH || 24) - 6, 12, 24));
    if (!b.firstChild || b.firstChild.nodeName.toLowerCase() !== 'svg') {
      while (b.firstChild) {
        b.removeChild(b.firstChild);
      }
      svgIcon(b, 'auto');
      b.iconSize = 0;
    }
    if (b.iconSize !== size) {
      b.iconSize = size;
      b.firstChild.setAttribute('width', String(size));
      b.firstChild.setAttribute('height', String(size));
    }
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

  // While the Plug-ins view switches a plug-in on or off, Logic goes through other views
  // and lights (and every Mute, for a moment): the strips and the two-letter display stay
  // as they were, and catch up at the end. Logic's displays are still read meanwhile.
  var still = false;

  function holdStill(on) {
    if (on === still) {
      return;
    }
    still = on;
    if (on) {
      return;
    }
    for (var key in ui.buttons) {
      if (ui.buttons.hasOwnProperty(key)) {
        for (var i = 0; i < ui.buttons[key].length; i++) {
          applyLedClass(ui.buttons[key][i], state.leds[key] || 0);
        }
      }
    }
    for (var g = 0; g < ui.strips.length; g++) {
      var root = ui.strips[g].root;
      root.className = root.className.replace(/ selected/g, '') + (state.leds[ledKey('select', g)] ? ' selected' : '');
      renderMini(ui.strips[g]);
    }
    renderAutos();
    renderAll();
  }

  function setLed(name, strip, value) {
    var key = ledKey(name, strip);
    state.leds[key] = value;
    if (still) {
      return;
    }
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
    if ((name === 'select' || name === 'mute' || name === 'solo') && strip !== null && ui.strips[strip]) {
      renderMini(ui.strips[strip]);
    }
    if (name === 'select' || AUTO_LEDS[name]) {
      renderAutos();
    }
  }

  var AUTO_LEDS = { read_off: true, touch: true, latch: true, write: true };

  // A strip in the overview: the selected one lighter; Mute and Solo light its number, as
  // their buttons light (blue, yellow); a red cap on its bar once it has clipped, until the
  // peaks are reset.
  function renderMini(s) {
    if (!s.mini) {
      return;
    }
    var g = s.g;
    var cls = 'mini' + (state.leds[ledKey('select', g)] ? ' selected' : '') +
      (state.leds[ledKey('mute', g)] ? ' muted' : '') +
      (s.over ? ' clipped' : '') + (s.empty ? ' empty' : '');
    if (s.mini.className !== cls) {
      s.mini.className = cls;
    }
    var numCls = 'mini-num' + (state.leds[ledKey('select', g)] ? ' selected' : '') +
      (state.leds[ledKey('solo', g)] ? ' soloed' : (state.leds[ledKey('mute', g)] ? ' muted' : ''));
    if (s.miniNum.className !== numCls) {
      s.miniNum.className = numCls;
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
    if (!master) {
      // The track's number, small at the bottom of its name (strips are tracks 1, 2, … in order)
      s.num = el('div', 'num', s.root);
      setText(s.num, String(g + 1));
    }
    if (master) {
      s.name.appendChild(document.createTextNode('Master'));
      s.buttons = [];
      for (var n = 0; n < ALL_BUTTONS.length; n++) {
        s.buttons.push(makeButton(s.root, ALL_BUTTONS[n], null));
      }
    } else {
      s.vpot = el('div', 'vpot', s.root);
      // As the plug-ins' knobs: a ring filled from the top to the pan, the face inside it
      // (drawn on a canvas; without one, the plain knob as before).
      s.ring = document.createElement('canvas');
      if (s.ring.getContext) {
        s.ring.className = 'vpot-ring';
        s.vpot.appendChild(s.ring);
        s.face = el('div', 'vpot-face', s.vpot);
        s.vpot.className += ' ringed';
      } else {
        s.ring = null;
      }
      s.pointer = el('div', 'pointer', s.vpot);
      // The knob's value (the pan), shown above it only while it is held here: in a layer of
      // its own over the page, so that the strips don't clip it under the overview.
      s.knobTip = el('div', 'knob-tip', ui.tipLayer);
      s.knobTipBelow = false;
      s.knobText = '';
      s.knobHeld = false;
      s.knobTimer = null;
      bindVpot(s);
      s.buttons = [];
      for (var i = 0; i < STRIP_BUTTONS.length; i++) {
        s.buttons.push(makeButton(s.root, STRIP_BUTTONS[i], s.address));
        if (STRIP_BUTTONS[i].name === 'auto') {
          s.autoButton = s.buttons[i];
        }
      }
      s.meter = el('div', 'meter', s.root);
      s.level = el('div', 'level', s.meter);
      // The highest level since the last reset, over the meter (orange at 0 dB: Mackie
      // Control's top step). A tap resets every track's, as in Logic.
      s.peakBox = el('div', 'peak', s.root);
      s.peak = 0;
      bindPointer(s.peakBox, function () {
        return { start: resetPeaks, move: function () {}, end: function () {} };
      });
      // Its place in the overview above the strips: a small meter, lit like its Mute and Solo.
      s.mini = el('div', 'mini', ui.ovStrips);
      s.miniBar = el('div', 'mini-bar', s.mini);
      s.miniLevel = el('div', 'level', s.miniBar);
      s.miniNum = el('div', 'mini-num', ui.ovStrips);
      setText(el('span', '', s.miniNum), String(g + 1));
      renderMini(s);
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
    while (ui.ovStrips.firstChild) {
      ui.ovStrips.removeChild(ui.ovStrips.firstChild);
    }
    while (ui.tipLayer.firstChild) {
      ui.tipLayer.removeChild(ui.tipLayer.firstChild);
    }
    state.units = units;
    state.strips = [];
    state.lcd = [];
    state.raw = [];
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

  // Each display's track names, from the bridge. Only the volume view shows them
  // for sure: others use the displays for something else, or blank them for a moment.
  var trackNames = [];

  function rememberNames(u, line) {
    if (typeof line === 'string') {
      trackNames[u] = line;
    }
  }

  // The Plug-ins view is open, or Logic hasn't left it yet.
  function inPlugins() {
    var v = display.viewOf(state.assign);
    return !!pluginView && (pluginView.isShown() || v === 'plugin' || v === 'eq' || v === 'instrument');
  }

  // Logic's displays are about the selected track (its plug-ins or its sends).
  function aboutOneTrack() {
    return inPlugins() || (!!sendView && sendView.isShown());
  }

  // Not so while a display still has the names of sends or inserts on it.
  function showsTracks(lines) {
    // (Leaving the list, Logic rewrites only some strips: "DMB-Ra St Out Master Ins4Pl".)
    return !lines || !(display.isSendNames(lines[0]) || display.slots(lines) ||
      /(^|\s)(Ins\d+Pl|Select)(\s|$)/.test(lines[0]));
  }

  function namesLine(u) {
    var live = state.lcd[u] ? state.lcd[u][0] : '';
    // Also in Volume: Logic writes over the names there for a moment ("Solo").
    if (typeof trackNames[u] === 'string') {
      return trackNames[u];
    }
    // Until the bridge has told: what Logic shows, if those are track names.
    return state.shownAssign === 'PN' ? (live && display.isAlert(state.lcd[u]) ? '' : live) : aboutOneTrack() || !showsTracks(state.lcd[u]) ? '' : live;
  }

  function stripUsed(g) {
    var u = Math.floor(g / PER_UNIT);
    var lines = state.lcd[u];
    if (!lines) {
      return false;
    }
    var at = (g % PER_UNIT) * LCD_CELL;
    // Logic leaves the name blank on strips without a track, and shows "-" as their value.
    var name = trim(namesLine(u).substr(at, LCD_CELL));
    if (aboutOneTrack()) {
      return trackNames[u] === undefined || name !== '';
    }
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
    place(ui.rail, 0, 0, Math.max(railWidth(), view.viewW), ui.rail.offsetHeight);
    layoutOverview();
    setOffset(view.offset);
  }

  // New tracks show up at once; strips are hidden only after staying empty for
  // a moment, because Logic briefly clears the display when switching views.
  // Logic can't go before its first track, so pressing Bank Left enough times gets there.
  function firstTracks() {
    var left = 16;   // enough for 128 tracks
    (function press() {
      tap('bank_left');
      if (--left > 0) {
        setTimeout(press, 80);
      }
    }());
  }

  // Just after a change of view, Logic's displays still show the old view for a moment (the
  // sends' values, under every strip): more strips then wait as long as fewer do, so that the
  // overview doesn't flash all of them.
  function viewChanged() {
    view.switched = now();
  }

  function updateVisible() {
    var used = usedCount();
    // Before Logic sends any names, show the first unit so the page isn't blank.
    var wanted = used || Math.min(PER_UNIT, state.strips.length);
    var settling = now() - view.switched < HIDE_DELAY;
    if (wanted > view.visible && settling) {
      if (!view.growTimer) {
        view.growTimer = setTimeout(function () {
          view.growTimer = null;
          updateVisible();
        }, HIDE_DELAY - (now() - view.switched) + 20);
      }
      return;
    }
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
    renderMini(s);
    renderVpot(s);
    s.root.className = s.root.className.replace(/ empty/g, '') + (on ? ' empty' : '');
    if (state.lcd[s.address.u]) {
      setText(s.name, on ? 'Empty' : trim(namesLine(s.address.u).substr(s.address.ch * LCD_CELL, LCD_CELL)));
    }
  }

  function noTracks() {
    return state.logic && usedCount() === 0;
  }

  // Logic blanks the view's two letters when no project is open.
  function renderEmptyHint() {
    var closed = !/[^ @]/.test(state.shownAssign || '');
    setText(ui.emptyTitle, closed ? 'No project open in Logic' : 'No tracks on these strips');
    setText(ui.emptyText, closed ? 'Open one on the Mac and its tracks appear here.' :
      'Logic is showing the strips past your last track. ' +
      'Also using a hardware controller? Give Legacy Remote its own row in ' +
      'Logic\u2019s Control Surfaces Setup.');
    ui.emptyFirst.style.display = closed ? 'none' : 'block';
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
          renderEmptyHint();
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

  // A double tap on a fader puts it at 0 dB. The page times the taps itself: old
  // browsers have no double-click for touches.
  var DOUBLE_TAP = 350;     // ms between the two taps...
  var TAP_MOVE = 8;         // ...each moving less than this many px

  function bindFader(s) {
    var st = s.state;
    var startY, startValue, lastSent = 0, timer = null;
    var moved = false, reset = false, lastTap = 0;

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
          moved = false;
          reset = now() - lastTap < DOUBLE_TAP;
          st.touched = true;
          s.levelText = null;
          renderFader(s);
          send(faderMessage(s, { t: 'touch', down: true }));
          if (reset) {
            lastTap = 0;
            st.fader = ZERO_DB;
            renderFader(s);
            flush();
          }
        },
        move: function (x, y) {
          if (Math.abs(y - startY) >= TAP_MOVE) {
            moved = true;
          }
          if (reset) {
            return;       // the second tap of a double tap: it stays at 0 dB
          }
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
          if (!reset) {
            lastTap = moved ? 0 : now();
          }
          st.touched = false;
          renderFader(s);
          send(faderMessage(s, { t: 'touch', down: false }));
          if (s.g === null) {
            reader.masterMoved();
          }
        }
      };
    }
    bindPointer(s.zone, handler);
    bindPointer(s.cap, handler);
  }

  function bindVpot(s) {
    var a = s.address;
    var lastTap = 0;
    bindPointer(s.vpot, function () {
      var startY, sentSteps, moved;
      return {
        start: function (x, y) {
          startY = y;
          sentSteps = 0;
          moved = false;
          s.vpot.className += ' pressed';
          setKnobTipBelow(s, view.compact);
          holdKnob(s, true);
        },
        move: function (x, y) {
          var steps = Math.round((startY - y) / VPOT_STEP_PX);
          if (Math.abs(startY - y) > 4) {
            moved = true;
          }
          // Above the knob, or below it where the finger has gone up over that place
          // (and on short screens, where there's no room above).
          setKnobTipBelow(s, view.compact || startY - y > 8);
          var delta = steps - sentSteps;
          if (delta !== 0) {
            sentSteps = steps;
            send({ t: 'vpot', u: a.u, ch: a.ch, d: clamp(delta, -15, 15) });
            reader.knobTurned(a.u * PER_UNIT + a.ch);
          }
        },
        end: function () {
          s.vpot.className = s.vpot.className.replace(/ pressed/g, '');
          holdKnob(s, false);
          if (!moved && state.assign === 'PN') {
            // Pressing the V-Pot puts the pan in the centre: on a double tap, as a fader
            // goes to 0 dB, so that a tap by mistake doesn't.
            if (now() - lastTap < DOUBLE_TAP) {
              lastTap = 0;
              pressVpot(a);
            } else {
              lastTap = now();
            }
          } else if (!moved) {
            pressVpot(a);       // elsewhere a tap presses it, as before
          }
        }
      };
    });
  }

  // The knob's tip stays a moment after the finger lifts: Logic's last value comes just after.
  var KNOB_TIP_LINGER = 1000;  // ms

  function holdKnob(s, held) {
    clearTimeout(s.knobTimer);
    s.knobTimer = null;
    if (held) {
      s.knobHeld = true;
      renderKnobTip(s);
    } else {
      s.knobTimer = setTimeout(function () {
        s.knobTimer = null;
        s.knobHeld = false;
        renderKnobTip(s);
      }, KNOB_TIP_LINGER);
    }
  }

  function setKnobTipBelow(s, below) {
    if (s.knobTipBelow !== below) {
      s.knobTipBelow = below;
      placeKnobTip(s);
    }
  }

  function renderKnobTip(s) {
    var tip = s.knobHeld && s.knobText ? 'block' : 'none';
    if (tip === 'block') {
      setText(s.knobTip, s.knobText);
    }
    if (s.knobTip.style.display !== tip) {
      s.knobTip.style.display = tip;
    }
    placeKnobTip(s);
  }

  // Over the knob (or under it), a little wider than it, wherever the strips have scrolled it.
  function placeKnobTip(s) {
    if (s.knobTip.style.display !== 'block') {
      return;
    }
    var r = s.vpot.getBoundingClientRect();
    var top = s.knobTipBelow ? r.bottom + 4 : r.top - 4 - s.knobTip.offsetHeight;
    place(s.knobTip, r.left - 10, top, r.right - r.left + 20);
  }

  // ---------- scrolling the strips ----------

  function railWidth() {
    return view.visible * view.stripW;
  }

  function minOffset() {
    return Math.min(0, view.viewW - railWidth());
  }

  function setOffset(x) {
    stopGlide();
    moveRail(clamp(x, minOffset(), 0));
  }

  // Moves the strips without keeping them in range: past an end is the elastic stretch.
  function moveRail(x) {
    view.offset = x;
    setTransform(ui.rail, 'translate3d(' + Math.round(view.offset) + 'px,0,0)');
    renderOverview();
  }

  // Past the first or last strip the strips stretch like elastic: the further the
  // finger goes, the less they follow, never more than STRETCH_MAX.
  var STRETCH_MAX = 120;       // px
  var SPRING_BACK_MS = 320;    // back from a stretch to the end
  var BOUNCE_MAX = 36;         // px a flick bounces past an end

  function stretch(over) {
    return over * STRETCH_MAX / (over + STRETCH_MAX);
  }

  // Where the strips sit for a place the finger asks for, stretched past the ends.
  function elastic(x) {
    var min = minOffset();
    if (x > 0) {
      return stretch(x);
    }
    if (x < min) {
      return min - stretch(min - x);
    }
    return x;
  }

  // After a pan the strips glide to the snapped place instead of jumping there.
  // Driven from script (not a CSS transition) so the overview's frame follows along, with
  // a setTimeout fallback for browsers without requestAnimationFrame (iOS 6, IE9).
  var GLIDE_MS = 180;
  function nextFrame(f) {
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(f);
    } else if (window.webkitRequestAnimationFrame) {
      window.webkitRequestAnimationFrame(f);
    } else {
      setTimeout(f, 16);
    }
  }
  var glide = null;

  function stopGlide() {
    glide = null;
  }

  function easeOut(t) {
    return 1 - (1 - t) * (1 - t) * (1 - t);
  }

  function easeInOut(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - 4 * (1 - t) * (1 - t) * (1 - t);
  }

  // Glides to x (not kept in range: a bounce goes past an end), then calls after.
  function glideTo(to, ms, ease, after) {
    var from = view.offset;
    if (Math.abs(to - from) < 1) {
      glide = null;
      moveRail(to);
      if (after) {
        after();
      }
      return;
    }
    var g = glide = { from: from, to: to, start: now(), ms: ms || GLIDE_MS,
      ease: ease || easeOut };
    var step = function () {
      if (glide !== g) {
        return;         // a new pan or a resize took over
      }
      var t = Math.min(1, (now() - g.start) / g.ms);
      moveRail(g.from + (g.to - g.from) * g.ease(t));
      if (t < 1) {
        nextFrame(step);
      } else {
        glide = null;
        if (after) {
          after();
        }
      }
    };
    nextFrame(step);
  }

  function renderOverview() {
    var total = railWidth();
    // In the overview, the strips that aren't on screen are darkened. All of them fit: none are.
    if (total <= view.viewW + 1) {
      ui.ovShadeL.style.display = ui.ovShadeR.style.display = 'none';
      return;
    }
    // The overview is wider than the strips (it goes on over the master): it scales them.
    var w = view.viewW / total * view.ovW;
    var left = Math.round(-clamp(view.offset, minOffset(), 0) / total * view.ovW);
    var right = Math.round(left + w);
    ui.ovShadeL.style.display = left > 0 ? 'block' : 'none';
    ui.ovShadeR.style.display = right < view.ovW ? 'block' : 'none';
    place(ui.ovShadeL, 0, 0, left, view.ovH);
    place(ui.ovShadeR, right, 0, view.ovW - right, view.ovH);
  }

  // The overview: every strip with a track, side by side across the whole width,
  // as a thin meter with its number below. Where the numbers don't fit side by side, only
  // every 2nd, 4th or 8th has one (1, 9, 17: the first strip of each unit of 8).
  var MINI_NUM_W = 16;   // px a number needs
  function layoutOverview() {
    var n = Math.max(1, view.visible);
    var slot = view.ovW / n;
    var numH = view.ovNumH;
    var barW = clamp(Math.round(slot * 0.3), 2, 6);
    var step = 1;
    while (step < PER_UNIT && slot * step < MINI_NUM_W) {
      step *= 2;
    }
    for (var g = 0; g < ui.strips.length; g++) {
      var s = ui.strips[g];
      var shown = g < view.visible;
      s.mini.style.display = shown ? 'block' : 'none';
      s.miniNum.style.display = shown && g % step === 0 ? 'block' : 'none';
      if (!shown) {
        continue;
      }
      var left = Math.round(g * slot);
      var w = Math.round((g + 1) * slot) - left;
      // a gap between the cells, so each track shows (none where they're very narrow)
      var gap = slot >= 8 ? 1 : 0;
      place(s.mini, left + gap, gap, w - 2 * gap, view.ovH - 2 * gap);
      place(s.miniBar, Math.floor((w - 2 * gap - barW) / 2), 4 - gap, barW, view.ovH - numH - 6);
      place(s.miniNum, left + w / 2 - MINI_NUM_W, view.ovH - numH - 1, 2 * MINI_NUM_W, numH);
      s.miniNum.style.lineHeight = numH + 'px';
      s.miniNum.style.fontSize = (numH - 1) + 'px';
    }
  }

  // Touching the overview brings those strips into view: drag the frame, or tap elsewhere to
  // jump there. It moves like a swipe over the strips: they stretch past an end, a flick
  // carries on and slows down, and they settle on a whole strip.
  function bindOverview(zone) {
    bindPointer(zone, function () {
      var grab = null, track = [];
      function scrollTo(x) {
        var total = railWidth();
        if (total <= view.viewW + 1) {
          return;
        }
        var frameW = view.viewW / total * view.ovW;
        var left = x - ui.overview.getBoundingClientRect().left - grab * frameW;
        stopGlide();
        moveRail(elastic(-left * total / view.ovW));
        // The strips' own movement gives the flick's speed (the frame moves less than they do).
        track.push({ x: view.offset, t: now() });
        if (track.length > 20) {
          track.shift();
        }
      }
      return {
        start: function (x) {
          stopGlide();
          var total = railWidth();
          var frameW = view.viewW / total * view.ovW;
          var frameLeft = -view.offset / total * view.ovW;
          var at = x - ui.overview.getBoundingClientRect().left;
          // Grabbed where the finger is on the frame; outside it, the frame centres on the finger.
          grab = at >= frameLeft && at <= frameLeft + frameW ? (at - frameLeft) / frameW : 0.5;
          scrollTo(x);
          track = [];   // a jump to the finger is not a flick
        },
        move: function (x) {
          scrollTo(x);
        },
        end: function () {
          settle(fingerSpeed(track));
        }
      };
    });
  }

  // A flick carries on: the strips keep the finger's speed and slow down, then settle
  // on a whole strip. FLING_MS says how far a flick throws (speed × time).
  var FLING_MS = 250;
  var FLING_MIN_SPEED = 0.3;   // px/ms; slower than this is a drag, not a flick
  var FLING_MAX_MS = 900;      // the longest glide a flick makes
  var SPEED_WINDOW = 100;      // ms of the latest moves that give the speed

  // The finger's speed in px/ms from its latest moves; 0 if it stopped before lifting.
  function fingerSpeed(track) {
    var last = track[track.length - 1];
    if (!last || now() - last.t > 60) {
      return 0;
    }
    var first = last;
    for (var i = track.length - 1; i >= 0 && last.t - track[i].t <= SPEED_WINDOW; i--) {
      first = track[i];
    }
    return last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
  }

  // The ease-out starts at 3 × its average speed: matching it to the finger's speed
  // lets the strips leave the finger without a jolt.
  function flingMs(dist, speed) {
    return clamp(3 * dist / speed, GLIDE_MS, FLING_MAX_MS);
  }

  function settle(speed) {
    var w = view.stripW;
    var min = minOffset();
    var stretched = view.offset > 0 || view.offset < min;
    var outward = (view.offset > 0 && speed >= 0) || (view.offset < min && speed <= 0);
    if (stretched && (outward || Math.abs(speed) < FLING_MIN_SPEED)) {
      // Let go of a stretch: spring back to the end.
      glideTo(clamp(view.offset, min, 0), SPRING_BACK_MS, easeOut);
      return;
    }
    if (Math.abs(speed) < FLING_MIN_SPEED) {
      glideTo(clamp(Math.round(view.offset / w) * w, min, 0));
      return;
    }
    var aim = view.offset + speed * FLING_MS;
    var to = clamp(Math.round(aim / w) * w, min, 0);
    var edge = aim > 0 ? 0 : (aim < min ? min : null);
    if (edge !== null) {
      // A flick into an end: run past it a little, as far as the flick had left to
      // go, then spring back.
      var bounce = Math.min(BOUNCE_MAX, stretch(Math.abs(aim - edge)) / 2);
      var peak = edge + (speed > 0 ? bounce : -bounce);
      glideTo(peak, flingMs(peak - view.offset, speed), easeOut, function () {
        glideTo(edge, SPRING_BACK_MS, easeInOut);
      });
      return;
    }
    glideTo(to, flingMs(to - view.offset, speed));
  }

  // A tap (not a swipe) on a name selects its track, unless it stops the strips gliding.
  var NAME_TAP_PX = 8, NAME_TAP_MS = 500;

  function bindPan(zone) {
    bindPointer(zone, function () {
      var startX, startOffset, track, tapped;
      return {
        start: function (x) {
          tapped = glide === null;
          stopGlide();
          startX = x;
          startOffset = view.offset;
          track = [{ x: x, t: now() }];
          ui.viewport.className = 'viewport panning';
        },
        move: function (x) {
          if (Math.abs(x - startX) > NAME_TAP_PX) {
            tapped = false;
          }
          stopGlide();
          moveRail(elastic(startOffset + (x - startX)));
          track.push({ x: x, t: now() });
          if (track.length > 20) {
            track.shift();
          }
        },
        end: function () {
          ui.viewport.className = 'viewport';
          if (tapped && now() - track[0].t < NAME_TAP_MS) {
            var g = Math.floor((startX - ui.viewport.getBoundingClientRect().left - view.offset) / view.stripW);
            if (g >= 0 && g < view.visible && ui.strips[g] && !ui.strips[g].empty) {
              selectStrip(g);
            }
          }
          // Settle so that a whole strip sits at the left edge.
          settle(fingerSpeed(track));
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
    if (known && s.glide) {
      if (s.state.touched || s.glide.to !== s.state.fader) {
        s.glide = null;     // a finger, or a position from elsewhere: no more gliding
      } else {
        value = gliding(s.glide);
      }
    }
    var y = g.trackTop + (1 - value / FADER_MAX) * g.trackH - g.capH / 2;
    s.cap.style.top = Math.round(y) + 'px';
  }

  // Logic sends a moving fader's positions (automation, another device, the Mac) only every
  // so often: going straight to each one, the cap moves in jumps. It glides there instead,
  // in about the time Logic took to send it, so that it gets there as the next one comes.
  var GLIDE_MIN = 20, GLIDE_MAX = 120;   // ms
  var gliders = [];

  function gliding(g) {
    var t = Math.min(1, (now() - g.start) / g.ms);
    return g.from + (g.to - g.from) * t;
  }

  function moveFader(s, value) {
    var t = now();
    var gap = s.faderTime ? t - s.faderTime : GLIDE_MAX;
    s.faderTime = t;
    var from = s.glide ? gliding(s.glide) : s.state.fader;
    s.state.fader = value;
    if (from === null || s.state.touched || still || !s.geo) {
      s.glide = null;
    } else if (from !== value) {
      s.glide = { from: from, to: value, start: t, ms: clamp(gap, GLIDE_MIN, GLIDE_MAX) };
      if (!gliders.length) {
        nextFrame(glideFrame);
      }
      if (gliders.indexOf(s) < 0) {
        gliders.push(s);
      }
    }
    renderFader(s);
  }

  // One frame for every gliding fader, and none once they have all arrived.
  function glideFrame() {
    var t = now();
    for (var i = gliders.length - 1; i >= 0; i--) {
      var s = gliders[i];
      if (s.glide && t - s.glide.start >= s.glide.ms) {
        s.glide = null;
      }
      renderFader(s);
      if (!s.glide) {
        gliders.splice(i, 1);
      }
    }
    if (gliders.length) {
      nextFrame(glideFrame);
    }
  }

  function renderVpot(s) {
    if (still) {
      return;
    }
    var v = s.state.vpot;
    var pos = v & 0x0F;
    var center = !!(v & 0x40);
    if (!pos && panRingEmpty(s)) {
      // A track's pan with an empty ring is in the centre: Logic sometimes leaves a centred
      // pan's ring dark (after the app restarts while Logic is open, for one).
      pos = 6;
      center = true;
    }
    var angle = pos ? panAngle(s, pos) : 0;
    var drawn = pos + (center ? 'c' : '') + angle;
    if (s.vpotDrawn === drawn) {
      return;
    }
    s.vpotDrawn = drawn;
    s.pointer.style.display = pos ? 'block' : 'none';
    if (pos) {
      setTransform(s.pointer, 'rotate(' + angle + 'deg)');   // glides there (style.css)
    }
    var pressed = / pressed/.test(s.vpot.className);
    s.vpot.className = 'vpot' + (s.ring ? ' ringed' : '') + (center ? ' center' : '') +
      (pressed ? ' pressed' : '');
    drawRing(s, pos ? angle : null);
  }

  // The pan knob's ring: dark, with a gap at the bottom, green from the top to the pan
  // (angle, degrees from the top; null: no pan). Centred, a short green mark at the top.
  var RING_TRACK = '#1c1c1c';
  var RING_TRACK_DARK = '#3a3a3a';     // the Dark theme: lighter, or it disappears
  var RING_FILL = '#4bd963';
  function drawRing(s, angle) {
    if (!s.ring || !s.ringSize) {
      return;
    }
    var ratio = window.devicePixelRatio || 1;
    var size = s.ringSize, w = s.ringW;
    var c = s.ring.getContext('2d');
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, size, size);
    var cx = size / 2, r = size / 2 - w / 2;
    var top = -Math.PI / 2, deg = Math.PI / 180;
    c.lineWidth = w;
    c.strokeStyle = document.documentElement.className === 'dark' ? RING_TRACK_DARK : RING_TRACK;
    c.beginPath();
    c.arc(cx, cx, r, top - 135 * deg, top + 135 * deg, false);
    c.stroke();
    if (angle === null) {
      return;
    }
    var from = top + Math.min(angle, 0) * deg, to = top + Math.max(angle, 0) * deg;
    if (Math.abs(angle) < 3) {
      from = top - 3 * deg;     // centred: a short mark at the top
      to = top + 3 * deg;
    }
    c.strokeStyle = RING_FILL;
    c.beginPath();
    c.arc(cx, cx, r, from, to, false);
    c.stroke();
  }

  // Logic's ring has only 11 steps, so the pointer would jump 27 degrees at a time. In the
  // Volume view Logic's display also shows the pan itself (-64 to +63): the pointer follows
  // that, as long as it agrees with the ring (so a value that isn't the pan never moves it).
  function panAngle(s, pos) {
    var ring = -135 + (clamp(pos, 1, 11) - 1) * 27;
    if (display.viewOf(state.assign) !== 'volume' || !/^[+\-]?\d+$/.test(s.knobText || '')) {
      return ring;
    }
    var v = parseInt(s.knobText, 10);
    if (v < -64 || v > 63) {
      return ring;
    }
    var angle = Math.round(v < 0 ? v / 64 * 135 : v / 63 * 135);
    return Math.abs(angle - ring) <= 27 ? angle : ring;
  }

  // In the Volume view every track has a pan, so its ring is never really dark.
  function panRingEmpty(s) {
    return display.viewOf(state.assign) === 'volume' && !s.empty &&
      stripUsed(s.address.u * PER_UNIT + s.address.ch);
  }

  // The meters behave like a weight under gravity. Each level from Logic pushes
  // the bar up to it (almost at once, so a hit still shows, and never past it);
  // a push holds the bar up for a moment, and when nothing holds it up any more
  // the bar falls, slowly at first and faster as it goes, until it lands on the
  // level Logic now sends (or the bottom). One animation loop moves all of them
  // and stops when they have settled, so an idle page costs nothing.
  var METER_RISE_MS = 30;    // time constant of the rise
  var METER_HOLD_MS = 150;   // how long a push from Logic holds the bar up
  var METER_GRAVITY = 40;    // steps per second per second (top to bottom in about 0.8 s)
  var meterLoop = false;
  var meterLast = 0;

  // Mackie Control's meter steps (1-12) in dB, as Logic sends them. Each is a range: Logic sends
  // the top one (0, in yellow) from about -2 dB, so it isn't a clip; only Logic's overload is (a red C).
  var STEP_DB = [null, -60, -50, -40, -30, -20, -14, -10, -8, -6, -4, -2, 0];

  function renderPeak(s) {
    var db = STEP_DB[clamp(s.peak, 0, 12)];
    // over 0 dB: a C (Logic says only that it went over), even where a number doesn't fit
    setText(s.peakBox, s.over ? 'C' : (db === null || !s.peakText ? '' : String(db)));
    var cls = 'peak' + (s.over ? ' over' : (s.peak >= 12 ? ' top' : ''));
    if (s.peakBox.className !== cls) {
      s.peakBox.className = cls;
      renderMini(s);
    }
  }

  function resetPeaks() {
    for (var g = 0; g < ui.strips.length; g++) {
      if (ui.strips[g].peakBox) {
        ui.strips[g].peak = 0;
        ui.strips[g].over = false;
        renderPeak(ui.strips[g]);
      }
    }
  }

  function renderMeter(s) {
    if (s.level && !meterLoop) {
      meterLoop = true;
      meterLast = now();
      nextFrame(meterFrame);
    }
  }

  function drawMeter(s, shown) {
    s.meterShown = shown;
    var h = (shown / 12 * 100).toFixed(1) + '%';
    if (s.meterH !== h) {
      s.meterH = h;
      s.level.style.height = h;
    }
    var cls = 'level' + (shown >= 12 ? ' clip' : (shown >= 10 ? ' hot' : ''));
    if (s.meterCls !== cls) {
      s.meterCls = cls;
      s.level.className = cls;
      s.miniLevel.className = cls;
    }
    s.miniLevel.style.height = h;
  }

  function meterFrame() {
    var t = now();
    var dt = clamp(t - meterLast, 0, 100);
    meterLast = t;
    var moving = false;
    for (var g = 0; g < ui.strips.length; g++) {
      var s = ui.strips[g];
      if (!s.level) {
        continue;
      }
      var st = s.state;
      // What holds the bar up: Logic's last level, while it is fresh.
      var floor = t - (st.meterInTime || 0) < METER_HOLD_MS ? (st.meterIn || 0) : 0;
      var shown = s.meterShown || 0;
      var v = s.meterV || 0;
      if (shown < floor) {
        shown += (floor - shown) * (1 - Math.exp(-dt / METER_RISE_MS));
        if (floor - shown < 0.02) {
          shown = floor;
        }
        v = 0;
      } else if (shown > floor) {
        v += METER_GRAVITY * dt / 1000;
        shown -= v * dt / 1000;
        if (shown <= floor) {
          shown = floor;
          v = 0;
        }
      } else {
        v = 0;
      }
      s.meterV = v;
      if (shown > 0 || floor > 0) {
        moving = true;
      }
      if (shown !== s.meterShown) {
        drawMeter(s, shown);
      }
    }
    if (moving) {
      nextFrame(meterFrame);
    } else {
      meterLoop = false;
    }
  }

  function renderLcd(unit) {
    var lines = state.lcd[unit];
    if (!lines) {
      return;
    }
    if (still) {
      if (pluginView) {
        pluginView.update();      // it reads Logic's displays to switch the plug-in
      }
      return;
    }
    for (var ch = 0; ch < PER_UNIT; ch++) {
      var s = ui.strips[unit * PER_UNIT + ch];
      if (!s) {
        continue;
      }
      setText(s.name, s.empty ? 'Empty' : trim(namesLine(unit).substr(ch * LCD_CELL, LCD_CELL)));
      s.knobText = aboutOneTrack() ? '' : shortValue(lines[1].substr(ch * LCD_CELL, LCD_CELL));
      renderKnobTip(s);
      renderVpot(s);     // a track may have come or gone (see panRingEmpty)
    }
    updateVisible();
    updateEmpty();
    if (ui.eq) {
      ui.eq.update(state.lcd, state.units);
    }
    if (pluginView) {
      pluginView.update();
      sendKnobs.update();
    }
  }

  function renderStatus() {
    var cls = '', text;
    if (!state.bridge) {
      text = 'Connecting to bridge…';
    } else if (state.paused) {
      cls = 'bridge';
      text = 'Paused';
    } else if (!state.logic) {
      cls = 'bridge';
      text = 'Waiting for Logic';
    } else {
      cls = 'logic';
      text = 'Logic' + (state.latency !== null ? ' · ' + state.latency + ' ms' : '');
    }
    ui.status.className = cls;
    setText(ui.statusText, text);
    renderShade();
    if (ui.emptyHint) {
      updateEmpty();
    }
  }

  function renderVpots() {
    for (var g = 0; g < ui.strips.length; g++) {
      renderVpot(ui.strips[g]);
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

  // ---------- reading Logic's displays ----------
  // display.js turns Logic's frames into names and values for the strips
  // (taking out "Volume", "Pan" or "Send 2 Destination" while something moves,
  // Logic's messages and its Send menu) and says what it learnt.

  var display = window.LR.display;
  var reader = display.createReader({
    now: now,
    touched: function (g) {
      return !!state.strips[g] && state.strips[g].touched;
    },
    masterTouched: function () {
      return state.master.touched;
    }
  });
  var sendView = null;
  var sendKnobs = null;
  var sendLevels = [];       // where its knobs are (fader positions)
  var tempo = null;
  var timeline = null;     // the ruler under the bar position (timeline.js)
  var pluginView = null;
  var automation = null;   // the pop-up of automation modes (automation.js)

  // The name of the track selected in Logic (its SEL is lit), or ''.
  function selectedTrackName() {
    for (var g = 0; g < ui.strips.length; g++) {
      if (state.leds[ledKey('select', g)]) {
        return trim(namesLine(Math.floor(g / PER_UNIT)).substr((g % PER_UNIT) * LCD_CELL, LCD_CELL));
      }
    }
    return '';
  }

  // The selected track's meter (0-12), or -1 when no track is selected.
  function selectedMeter() {
    for (var g = 0; g < ui.strips.length; g++) {
      if (state.leds[ledKey('select', g)]) {
        return ui.strips[g].state.meter;
      }
    }
    return -1;
  }

  // Show a fader's level on its cap (only while it is touched here).
  function setCapLevel(s, level) {
    var text = level ? level + ' dB' : null;
    if (s && s.levelText !== text) {
      s.levelText = text;
      renderFader(s);
    }
  }

  // A frame from Logic for unit u: returns the lines for its strips.
  function readLcd(u, lines) {
    var out = reader.read(u, lines);
    for (var i = 0; i < out.levels.length; i++) {
      var l = out.levels[i];
      setCapLevel(l.g === 'master' ? ui.master : ui.strips[l.g], l.level);
    }
    // Logic's own notice that its MIDI ports changed (a device came or went).
    if (ui.portsWarning && display.portsChanged(lines)) {
      ui.portsWarning.style.display = 'block';
    }
    return out.lines;
  }

  // In Name/Value mode Logic shows what each knob controls ("Pan", "Sen1De")
  // instead of its value, and the strips already show the track names: so
  // whenever Logic is in it, press Name/Value once to get the values back.
  var NAMES_RETRY = 3000;   // ms before pressing it again if Logic stays there
  var namesPressed = 0;
  var NAMES_OWNER = 60000;  // ms after its last touch a device still looks after Name/Value

  function leaveNamesMode() {
    var v = display.viewOf(state.assign);
    // Only the device in use presses it: with two pages open, both pressing
    // would turn it off and on again.
    if (pluginView.isShown() || sendView.isShown() || v === 'trackSends' || v === 'plugin' || v === 'eq' || v === 'instrument' ||
        now() - lastInput > NAMES_OWNER) {
      return;
    }
    for (var u = 0; u < state.lcd.length; u++) {
      if (state.lcd[u] && display.showsNames(state.lcd[u])) {
        if (now() - namesPressed > NAMES_RETRY) {
          namesPressed = now();
          send({ t: 'btn', name: 'name_value', down: true });
          send({ t: 'btn', name: 'name_value', down: false });
        }
        return;
      }
    }
  }

  // The Sends panel: open, or on its way (tapped here)
  function sendsPanel() {
    return sendView.isShown() || sendView.isComing();
  }

  // The Plug-ins or Sends view opened or closed.
  function showPanels() {
    viewChanged();
    // Logic lights EQ, not Plug-in, while the EQ graph is open: the page has no such button.
    var b = ui.buttons.plugin[0];
    b.className = b.className.replace(/ here/g, '') + (pluginView.isShown() ? ' here' : '');
    sendKnobs.show(sendsPanel());
    layout();      // sets the view's class
  }

  function pressVpot(a) {
    send({ t: 'btn', name: 'vpot', u: a.u, ch: a.ch, down: true });
    send({ t: 'btn', name: 'vpot', u: a.u, ch: a.ch, down: false });
  }

  // ---------- events from the bridge ----------

  function stripFor(ev) {
    var g = (ev.u || 0) * PER_UNIT + ev.ch;
    return ui.strips[g] || null;
  }

  // The colors chosen on the Mac, 'grey' or 'dark', for every device: see the top of style.css.
  function setTheme(name) {
    var root = document.documentElement, wanted = name === 'dark' ? 'dark' : '';
    if (name && root.className !== wanted) {
      root.className = wanted;
      if (ui.eq) {
        ui.eq.redraw();
      }
      if (pluginView) {
        pluginView.redraw();
      }
      for (var g = 0; g < ui.strips.length; g++) {
        ui.strips[g].vpotDrawn = null;     // the pan rings' colours go with the theme
      }
      renderVpots();
    }
  }

  // The shade over the page, which takes every touch: Paused on the Mac, or the
  // connection to the Mac lost. Lost, it waits a moment, so a quick reconnect (or
  // the page opening) doesn't flash it; it goes as soon as the page is back.
  var LOST_DELAY = 1500;
  function renderShade() {
    var lost = !state.bridge;
    if (!lost) {
      clearTimeout(view.lostTimer);
      view.lostTimer = null;
      view.lost = false;
    } else if (!view.lost && !view.lostTimer) {
      view.lostTimer = setTimeout(function () {
        view.lostTimer = null;
        if (!state.bridge) {
          view.lost = true;
          endTouches();
          renderShade();
        }
      }, LOST_DELAY);
    }
    var show = view.lost || (state.bridge && state.paused);
    if (show) {
      setText(ui.shadeTitle, view.lost ? 'Connection Lost' : 'Paused on the Mac');
      setText(ui.shadeText, view.lost ?
        'Trying to reach Legacy Remote on the Mac again. Check that it\u2019s open and on the same network.' :
        'The controls work again once Legacy Remote resumes the devices there.');
    }
    ui.paused.style.display = show ? 'block' : 'none';
  }

  // Paused on the Mac: the page still follows Logic, under the shade. (The bridge
  // ignores the page meanwhile; this only shows it.)
  function setPaused(on) {
    if (on && !state.paused) {
      endTouches();
    }
    state.paused = !!on;
    renderStatus();
  }

  function shown(button) {
    return !button.menu || state.menu;
  }

  function setMenu(on) {
    if (!!on !== state.menu) {
      state.menu = !!on;
      layout();
    }
  }

  function applyState(ev) {
    setTheme(ev.theme);
    setPaused(ev.paused);
    setMenu(ev.menu);
    var units = ev.units || [];
    if (units.length !== state.units) {
      buildStrips(units.length);
      layout();
    }
    state.logic = !!ev.logic;
    setText(ui.timecode, ev.tc || '');
    timeline.update();
    state.shownAssign = ev.assign;
    tempo.set(ev.tempo);
    state.inputs = ev.inputs || {};
    if (!display.held(ev.assign)) {
      state.assign = ev.assign || '';
      sendView.assign(state.assign);
      pluginView.assign(state.assign);
    }
    // Global button lights come from the main unit.
    var key;
    for (key in ui.buttons) {
      if (ui.buttons.hasOwnProperty(key) && key.indexOf(':') < 0) {
        setLed(key, null, (units[0] && units[0].leds[key]) || 0);
      }
    }
    for (key in AUTO_LEDS) {      // no buttons of their own: the AUTO buttons show them
      if (AUTO_LEDS.hasOwnProperty(key)) {
        setLed(key, null, (units[0] && units[0].leds[key]) || 0);
      }
    }
    for (var u = 0; u < units.length; u++) {
      var unit = units[u];
      state.raw[u] = unit.lcd;
      state.lcd[u] = readLcd(u, unit.lcd);
      rememberNames(u, (ev.names || [])[u]);
      for (var ch = 0; ch < PER_UNIT; ch++) {
        var g = u * PER_UNIT + ch;
        var st = state.strips[g];
        if (!st.touched) {
          st.fader = faderValue(unit.faders[ch]);
        }
        st.vpot = unit.vpots[ch] || 0;
        st.meter = unit.meters[ch] || 0;
        st.meterIn = st.meter;
        st.meterInTime = now();
        for (var b = 0; b < STRIP_LEDS.length; b++) {
          setLed(STRIP_LEDS[b], g, unit.leds[STRIP_LEDS[b] + ch] || 0);
        }
      }
    }
    if (units[0] && !state.master.touched) {
      state.master.fader = faderValue(units[0].faders[MASTER_CH]);
    }
    leaveNamesMode();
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
        if (!ev.on && ui.eq) {
          ui.eq.stop();
        }
        renderStatus();
        break;
      case 'fader':
        if (ev.ch === MASTER_CH && !ev.u) {
          reader.masterMoved();
        } else if (ev.ch < MASTER_CH) {
          reader.faderMoved((ev.u || 0) * PER_UNIT + ev.ch);
        }
        // Only the main unit has a master fader: Logic also sends the
        // extenders one, always at 0, which must not move the real one.
        if (ev.ch === MASTER_CH && ev.u) {
          break;
        }
        s = ev.ch === MASTER_CH ? ui.master : stripFor(ev);
        // While touched the page owns the fader, unless it is still waiting to learn where it is.
        if (s && (!s.state.touched || s.state.fader === null)) {
          moveFader(s, ev.v);
        }
        if (!ev.u) {
          sendKnobs.faderMoved(ev.ch);
        }
        break;
      case 'led':
        if (ev.ch === null || ev.ch === undefined) {
          if (!ev.u) {
            setLed(ev.name, null, ev.v);
          }
        } else {
          setLed(ev.name, (ev.u || 0) * PER_UNIT + ev.ch, ev.v);
          if (ev.name === 'select') {
            sendKnobs.update();
            if (pluginView) {
              pluginView.update();    // another track: its plug-ins (plugins.js)
            }
          }
        }
        break;
      case 'lcd':
        if (state.lcd[ev.u || 0]) {
          state.raw[ev.u || 0] = ev.lines;
          state.lcd[ev.u || 0] = readLcd(ev.u || 0, ev.lines);
          renderLcd(ev.u || 0);
          leaveNamesMode();
        }
        break;
      case 'vpot':
        s = stripFor(ev);
        if (s) {
          s.state.vpot = ev.v;
          renderVpot(s);
          if (pluginView) {
            pluginView.rings();      // a plug-in's knobs show Logic's rings
          }
        }
        break;
      case 'meter':
        s = stripFor(ev);
        if (s) {
          s.state.meter = ev.v;
          s.state.meterTime = now();
          s.state.meterIn = ev.v;
          s.state.meterInTime = s.state.meterTime;
          renderMeter(s);
          if (s.peakBox && ev.v > s.peak) {
            s.peak = ev.v;
            renderPeak(s);
          }
        }
        break;
      case 'over':
        // Over 0 dB: Logic doesn't say by how much (its levels stop at 0 dB), so a C
        s = stripFor(ev);
        if (s && s.peakBox && !s.over) {
          s.over = true;
          s.peak = 12;
          renderPeak(s);
        }
        break;
      case 'tc':
        setText(ui.timecode, ev.text);
        timeline.update();
        break;
      case 'names':
        rememberNames(ev.u, ev.v);
        renderLcd(ev.u);
        break;
      case 'inputs':
        state.inputs = ev.v;
        sendKnobs.update();
        break;
      case 'theme':
        setTheme(ev.v);
        break;
      case 'paused':
        setPaused(ev.v);
        break;
      case 'menu':
        setMenu(ev.v);
        break;
      case 'tempo':
        tempo.set(ev.v);
        break;
      case 'tempo_refused':
        tempo.refused(ev.reason);
        break;
      case 'assign':
        state.shownAssign = ev.text;
        renderEmptyHint();
        if (display.held(ev.text)) {
          sendView.held(ev.text);
          break;   // a button is held: wait for the view it leads to
        }
        var wasOneTrack = aboutOneTrack();
        if (state.assign !== ev.text) {
          viewChanged();
        }
        state.assign = ev.text;
        renderVpots();
        sendView.assign(ev.text);
        pluginView.assign(ev.text);
        if (wasOneTrack !== aboutOneTrack()) {
          renderAll();   // the names and values held back while in the Plug-ins view
        }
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

  function valueToDb(v) {
    for (var i = 1; i < DB_POINTS.length; i++) {
      var a = DB_POINTS[i - 1], b = DB_POINTS[i];
      if (v <= b[0]) {
        return a[1] === -Infinity ? (v < b[0] / 2 ? -Infinity : b[1]) :
          a[1] + (v - a[0]) / (b[0] - a[0]) * (b[1] - a[1]);
      }
    }
    return DB_POINTS[DB_POINTS.length - 1][1];
  }

  function dbLabel(db) {
    if (db === -Infinity) {
      return '-∞';
    }
    return (db > 0 ? '+' : '') + db;
  }

  // Draws the scale once per size into an image that every strip reuses: the marks at its
  // right edge (next to the meter), the labels right-aligned before them where they fit.
  // Returns { url, w, h } or null when the browser has no canvas.
  var RULER_TICKS = 7;     // px of marks
  var RULER_LABELS = 20;   // px of labels ("-60", "+6")
  function rulerImage(trackH, width) {
    width = Math.floor(width);
    if (width < 6) {
      return null;
    }
    var key = Math.round(trackH) + 'x' + width;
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
    var labels = width >= RULER_TICKS + RULER_LABELS;
    c.font = '10px "Helvetica Neue", Helvetica, Arial, sans-serif';
    c.textAlign = 'right';
    c.textBaseline = 'middle';
    function markY(db) {
      return Math.round(RULER_PAD + (1 - dbToValue(db) / FADER_MAX) * trackH) + 0.5;
    }
    // A short fader (a phone on its side) names only a few marks, 0 dB first, well apart;
    // the others keep their marks without a number.
    var named = null;
    if (trackH < 120) {
      named = {};
      var taken = [];
      for (var k = 0; k < RULER_SHORT.length; k++) {
        var ky = markY(RULER_SHORT[k]), apart = true;
        for (var t = 0; t < taken.length; t++) {
          apart = apart && Math.abs(ky - taken[t]) >= 14;
        }
        if (apart) {
          named[RULER_SHORT[k]] = true;
          taken.push(ky);
        }
      }
    }
    var lastY = -100;
    for (var i = 0; i < RULER_MARKS.length; i++) {
      var db = RULER_MARKS[i];
      var y = markY(db);
      var zero = db === 0;
      c.strokeStyle = zero ? '#ffffff' : '#969696';
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(width - (zero ? 6 : 4), y);
      c.lineTo(width, y);
      c.stroke();
      if (labels && (named ? named[db] : y - lastY >= 10)) {
        c.fillStyle = zero ? '#ffffff' : '#d0d0d0';
        c.fillText(dbLabel(db), width - RULER_TICKS - 1, y);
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

  function layoutButtons(buttons, defs, SW, d) {
    var btnTop = d.panel ? d.knobTop : d.btnTop;
    var btnW = (SW - (d.btnCols + 1) * d.p) / d.btnCols;
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].style.display = i < Math.max(d.firstBtn, d.hideBtns || 0) ? 'none' : 'block';
      var col = i % d.btnCols, row = (i - d.firstBtn - col) / d.btnCols;
      place(buttons[i], d.p + col * (btnW + d.p), btnTop + row * (d.btnH + d.p), btnW, d.btnH);
      buttons[i].style.lineHeight = (d.btnH - 2) + 'px';
      buttons[i].fitW = btnW;
      buttons[i].fitH = d.btnH;
      fitLabel(buttons[i], defs[i].label, defs[i].short, btnW);
    }
    renderAutos();
  }

  // Narrow strips (phones): short labels, so they aren't cut off
  function fitLabel(b, label, short, btnW) {
    var font = Math.round(clamp(btnW / 4.6, 9, 12));
    if (label.length * font * 0.7 + 4 > btnW) {
      label = short;
      font = Math.round(clamp((btnW - 4) / (label.length * 0.7), 7, 12));
    }
    if (b.fitFont !== font) {
      b.fitFont = font;
      b.style.fontSize = font + 'px';
    }
    setText(b, label);
  }

  function layoutStrip(s, SW, SH, d) {
    var master = s.g === null;
    // The master fader lines up with the strip faders (same length), so it doesn't dominate.
    // The peak box sits just over the meter, which starts level with the cap's middle at the
    // top of its travel: the faders move down only as far as the box needs (the master's too,
    // to line up).
    // Smaller on narrow strips (phones), where it would crowd the fader.
    var narrow = SW < 60;
    var peakH = narrow ? 10 : Math.round(clamp(d.capH * 0.45, 11, 15));
    var top = d.faderTop + Math.max(0, peakH + 2 - Math.floor(d.capH / 2));
    // Each strip ends where the next begins: rounding its left and its width apart would put
    // every few strips 1px over the line on the right of the one before (SW isn't whole).
    var left = master ? 0 : Math.round(s.g * SW);
    var right = master ? Math.round(SW) : Math.round((s.g + 1) * SW);
    place(s.root, left, 0, right - left, SH);
    SW = right - left;     // what's inside fits this strip, not the average one
    // The name is at the bottom of what the view shows of the strip.
    var nameTop = (master ? SH : d.stripBottom) - d.tileH;
    place(s.name, 0, nameTop, SW - 1, d.tileH);
    s.name.style.fontSize = d.tileFontPx + 'px';
    s.name.style.lineHeight = d.tileH + 'px';
    // The track's number, under the name, only where the name has room above it (not on a
    // phone on its side). The names move up to make room; the master's too, to line up.
    var numPx = Math.max(7, Math.round(d.tileFontPx * 0.7));
    var numH = numPx + 2;
    var withNum = d.tileH >= 26;
    if (withNum) {
      s.name.style.lineHeight = (d.tileH - numH) + 'px';
    }
    if (s.num) {
      s.num.style.display = withNum ? 'block' : 'none';
      if (withNum) {
        place(s.num, 0, nameTop + d.tileH - numH - 2, SW - 1, numH);
        s.num.style.fontSize = numPx + 'px';
        s.num.style.lineHeight = numH + 'px';
      }
    }
    if (!master) {
      place(s.vpot, (SW - d.knob) / 2, d.knobTop, d.knob, d.knob);
      if (s.ring && s.ringSize !== d.knob) {
        var ratio = window.devicePixelRatio || 1;
        var ringW = Math.max(3, Math.round(d.knob / 7));
        s.ringSize = d.knob;
        s.ringW = ringW;
        s.ring.width = Math.round(d.knob * ratio);
        s.ring.height = Math.round(d.knob * ratio);
        place(s.ring, 0, 0, d.knob, d.knob);
        var inset = ringW - 1;     // the face meets the ring, no gap (it covers the ring's inner edge)
        place(s.face, inset, inset, d.knob - 2 * inset, d.knob - 2 * inset);
        // the pointer from the middle to the face's edge
        s.pointer.style.top = inset + 'px';
        s.pointer.style.height = (d.knob / 2 - inset) + 'px';
        s.vpotDrawn = null;
        renderVpot(s);
      }
      layoutButtons(s.buttons, STRIP_BUTTONS, SW, d);
    } else {
      layoutButtons(s.buttons, ALL_BUTTONS, SW, d);   // no "All" over them: Solo isn't for all
    }
    // fader: track runs between the centres of the cap's highest and lowest positions
    var trackTop = top + d.capH / 2;
    var trackH = d.bottomEdge - d.capH / 2 - trackTop;
    // Left to right, centred on the strip as one group: the scale (labels where they fit,
    // then marks), the meter, the fader. The master has no meter.
    var meterW = master ? 0 : d.meterW;
    var meterGap = master ? 2 : 5;          // between the meter and the fader cap
    var rest = 1 + meterW + meterGap + d.capW;
    var rulerW = SW - 6 >= RULER_TICKS + RULER_LABELS + rest ? RULER_TICKS + RULER_LABELS :
      RULER_TICKS;
    var groupX = Math.round((SW - rulerW - rest) / 2);
    var meterX = groupX + rulerW + 1;
    var cx = Math.round(meterX + meterW + meterGap + d.capW / 2);
    place(s.track, cx - 1.5, trackTop, 3, trackH);
    var ruler = rulerImage(trackH, rulerW);
    if (ruler) {
      place(s.ruler, groupX, trackTop - RULER_PAD, ruler.w, trackH + 2 * RULER_PAD);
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
      // The peak box just over the meter: on big screens centred on top of it, as in Logic,
      // the same margin on each side; on narrow strips (phones) centred on the strip, where
      // its number fits. The fader cap passes over it at the very top of its travel. The
      // meter beside the fader, its gradient as tall as the meter.
      var peakW, peakX;
      if (!narrow) {
        var side = Math.max(6, Math.ceil((26 - d.meterW) / 2));
        side = Math.min(side, meterX - 1);
        peakW = d.meterW + 2 * side;
        peakX = meterX - side;
      } else {
        peakW = Math.round(Math.min(SW - 10, 20));
        peakX = Math.round((SW - peakW) / 2);
      }
      // a little above the meter's top, but not into the buttons
      place(s.peakBox, peakX, Math.max(d.faderTop, trackTop - peakH - 6), peakW, peakH);
      s.peakBox.style.lineHeight = peakH + 'px';
      s.peakBox.style.fontSize = (narrow ? 8 : Math.round(peakH * 0.72)) + 'px';
      s.peakText = peakW >= 14;     // a number only where one fits
      renderPeak(s);
      var meterH = trackH;
      place(s.meter, meterX, trackTop, d.meterW, meterH);
      if (s.meterPx !== meterH) {
        s.meterPx = meterH;
        s.level.style.webkitBackgroundSize = '100% ' + Math.round(meterH) + 'px';
        s.level.style.backgroundSize = '100% ' + Math.round(meterH) + 'px';
      }
    }
    s.geo = { trackTop: trackTop, trackH: trackH, capH: d.capH };
  }

  function layout() {
    var W = window.innerWidth;
    var H = window.innerHeight;
    var barH = Math.round(clamp(H * 0.075, 40, 60));
    var i;

    // top bar: the status on the left, then, as in Logic's control bar, the transport with Cycle,
    // the displays (the tempo and the position, each in its own box), and Click and Low Latency
    // Mode after them, all in one row; on narrow screens (phones) the buttons get a row of their
    // own below the displays.
    var boxH = Math.round(barH * 0.66);
    var segFont = Math.round(barH * 0.34);
    var segs = [ui.timecode, ui.tempoText];
    function setSegFont(px) {
      for (var n = 0; n < segs.length; n++) {
        segs[n].style.fontSize = px + 'px';
        segs[n].style.lineHeight = (boxH - 2) + 'px';
      }
    }
    setSegFont(segFont);
    // Measure the display at its widest (the timecode may still be empty)
    var tcText = ui.timecode.firstChild ? ui.timecode.firstChild.nodeValue : '';
    var tempoText = ui.tempoText.firstChild ? ui.tempoText.firstChild.nodeValue : '';
    setText(ui.timecode, '888. 8. 8.888');
    setText(ui.tempoText, '888.88');
    ui.displays.style.width = 'auto';
    var gap = 8;
    var displaysW = ui.displays.offsetWidth;
    // room for the status with the latency ("Logic · 888 ms") in full, as it's measured: on an
    // upright phone the display moves right to make it
    var statusText = ui.statusText.firstChild ? ui.statusText.firstChild.nodeValue : '';
    setText(ui.statusText, 'Logic · 888 ms');
    ui.status.style.width = 'auto';
    var statusW = Math.max(Math.min(170, W * 0.2), ui.status.offsetWidth + 14);
    setText(ui.statusText, statusText);
    var tb = ui.transport.childNodes;
    var n = 0;     // the buttons shown (Low Lat only while macOS lets it)
    var nLeft = 0; // ...of which before the display: up to Cycle
    var pastCycle = false;
    for (i = 0; i < TRANSPORT.length; i++) {
      if (shown(TRANSPORT[i])) {
        n++;
        nLeft += pastCycle ? 0 : 1;
      }
      pastCycle = pastCycle || TRANSPORT[i].name === 'cycle';
    }
    var tw = Math.min(W * 0.5, n * 60);
    // With the tempo the display is wider: smaller digits rather than a second row, and
    // in the second row, small enough for the screen.
    function shrinkTo(width, smallest) {
      for (var px = segFont; px > smallest && displaysW > width;) {
        setSegFont(--px);
        displaysW = ui.displays.offsetWidth;
      }
      return displaysW <= width;
    }
    var twoRows = tw / n < 40 ||
      !shrinkTo(W - tw - statusW - 2 * gap - 6, tempo.isKnown() ? segFont * 0.75 : segFont);
    if (twoRows) {
      setSegFont(segFont);
      displaysW = ui.displays.offsetWidth;
      shrinkTo(W - statusW - 12, 10);
    }
    setText(ui.timecode, tcText);
    setText(ui.tempoText, tempoText);
    var topH = twoRows ? 2 * barH : barH;
    var bw, tx, ty, dx;
    if (twoRows) {
      bw = Math.min((W - 8) / n, 90);
      tx = (W - bw * n) / 2;
      ty = barH;
      dx = Math.min(Math.max(statusW, (W - displaysW) / 2), W - displaysW - 6);
    } else {
      bw = tw / n;
      // the whole group centred on the screen if it can be, else just clear of the status
      var groupW = tw + displaysW + 2 * gap;
      tx = Math.min(Math.max(statusW, (W - groupW) / 2), W - groupW - 4);
      ty = 0;
      dx = tx + nLeft * bw + gap;
    }
    var at = 0;
    for (i = 0; i < tb.length; i++) {
      tb[i].style.display = shown(TRANSPORT[i]) ? 'block' : 'none';
      if (!shown(TRANSPORT[i])) {
        continue;
      }
      // in one row, the buttons after Cycle go to the right of the display
      var bx = tx + at * bw + (!twoRows && at >= nLeft ? displaysW + 2 * gap : 0);
      place(tb[i], bx + 2, ty + 5, bw - 4, barH - 10);
      at++;
      tb[i].style.lineHeight = (barH - 12) + 'px';
    }
    ui.top.style.height = topH + 'px';
    ui.status.style.lineHeight = barH + 'px';
    place(ui.displays, dx, (barH - boxH) / 2, displaysW, boxH);
    ui.status.style.width = Math.max(0, (twoRows ? dx : tx) - 14) + 'px';
    ui.displays.style.lineHeight = (boxH - 2) + 'px';

    // bottom bar: the buttons come in groups (split by null in BOTTOM). On narrow
    // screens they take two rows: edit on top, the views below.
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
    var rows = oneRowW < 40 ? [[1], [0]] : [[0, 1]];
    var bottomH = rows.length * barH;
    ui.bottom.style.height = bottomH + 'px';
    var buttonOf = {}, k = 0;
    for (i = 0; i < BOTTOM.length; i++) {
      if (BOTTOM[i]) {
        buttonOf[i] = ui.bottomButtons[k++];
      }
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
        // A hidden button's room goes to the others in its group (Marker's to Undo and Save)
        var visible = 0;
        for (var j = 0; j < group.length; j++) {
          visible += shown(BOTTOM[group[j]]) ? 1 : 0;
        }
        var gw = visible ? group.length * bbw / visible : bbw;
        for (j = 0; j < group.length; j++) {
          var b = buttonOf[group[j]];
          b.style.display = shown(BOTTOM[group[j]]) ? 'block' : 'none';
          if (b.style.display === 'none') {
            continue;
          }
          place(b, x + 2, r * barH + 5, gw - 4, barH - 10);
          b.style.lineHeight = (barH - 12) + 'px';
          // The views are bigger, with an icon where there's room.
          var isView = !!BOTTOM[group[j]].view;
          b.style.fontSize = Math.round(isView ? clamp(bbw / 5.2, 10, 15) : clamp(bbw / 5.8, 8, 13)) + 'px';
          if (isView) {
            b.firstChild.style.display = bbw < 96 ? 'none' : 'inline-block';
          }
          x += gw;
        }
        if (BOTTOM[group[0]].view) {
          place(ui.viewTray, x - group.length * bbw - 1, r * barH + 2, group.length * bbw + 2, barH - 4);
        }
        x += gapW;
      }
    }

    // strips: the master is a fixed column on the right, the rest scroll. Above them, the
    // overview: the whole mixer in small, about as tall as a Mute button.
    var boxH = H - topH - bottomH;
    view.ovNumH = Math.round(clamp(boxH * 0.018, 9, 13));
    view.ovH = Math.round(clamp(boxH * 0.075, 32, 52));
    var SH = boxH - view.ovH;
    var SW = Math.min(W / 9, MAX_STRIP_W);
    place(ui.stripsBox, 0, topH, W, boxH);
    view.area = { top: topH, h: boxH, w: W };
    view.stripW = SW;
    // A phone on its side has little height under the strips for the plug-ins: there the
    // strips (without the master) go on the left, the plug-ins beside them.
    var side = pluginView.isShown() && W > H && SH < SIDE_MAX_H;
    view.viewW = side ? Math.max(2, Math.floor(W * SIDE_STRIPS / SW)) * SW : W - SW;
    // The overview goes all the way across, over the master too (not beside the plug-ins).
    view.ovW = side ? view.viewW : W;
    place(ui.overview, 0, 0, view.ovW, view.ovH);
    place(ui.viewport, 0, view.ovH, view.viewW, SH);
    place(ui.masterBox, view.viewW, view.ovH, SW, SH);
    place(ui.ovCorner, view.viewW, 0, side ? 0 : SW, view.ovH);
    ui.ovCorner.style.display = 'none';
    ui.masterBox.style.display = side ? 'none' : 'block';

    var d = { p: 4 };
    d.nameH = Math.round(clamp(SH * 0.045, 14, 22));
    d.fontPx = Math.round(clamp(Math.min(d.nameH * 0.72, SW / 7.5), 9, 15));
    d.tileFontPx = Math.min(d.fontPx, Math.max(7, Math.floor(SW / 4.3)));   // 7 characters must fit
    d.knob = Math.round(Math.min(SW * 0.72, SH * 0.12, 56));   // bigger on narrow strips (phones)
    // The track name, at the bottom: tall enough to swipe across, less so on short screens
    d.tileH = Math.round(clamp(SH * 0.08, 18, 56));
    d.bottomEdge = SH - d.tileH - d.p;
    // Where the knob, the buttons and the fader go, for g.firstBtn buttons hidden at the top.
    function placeRows(g) {
      // Room to breathe above and below the knob in the Volume view; tight where space is short
      var gap = g.compact || g.panel ? 6 : Math.round(clamp(SH * 0.02, 8, 16));
      g.knobTop = g.compact ? g.p + 2 : gap;
      // Strip buttons: a 2 x 2 block, or one column on narrow strips (phones held
      // upright), where side by side they'd be too small to hit. The fader gets shorter.
      g.btnCols = (SW - 3 * g.p) / 2 < (g.compact ? 16 : 30) ? 1 : 2;
      g.btnRows = (STRIP_BUTTONS.length - g.firstBtn) / g.btnCols;
      g.btnH = g.btnCols === 1 ? Math.round(clamp(SH * 0.05, 28, 36)) : Math.round(clamp(SH * 0.06, 22, 40));
      // Beside the plug-ins (a phone on its side) the strips have no knob: the buttons move up.
      g.btnTop = g.noKnob ? g.knobTop : g.knobTop + g.knob + gap;
      g.faderTop = g.btnTop + g.btnRows * g.btnH + (g.btnRows - 1) * g.p + 6;
    }
    function placeFader(g) {
      g.compact = false;
      placeRows(g);
      if (g.bottomEdge - g.faderTop < 60) {
        // A short screen (a phone on its side): less room around the knob, so that the fader and the
        // name fit. Swiping over the names still scrolls.
        g.compact = true;
        placeRows(g);
      }
      // Tall and narrow, but short enough to leave the fader room to move
      g.capH = Math.round(clamp(Math.min(SH * 0.09, (g.bottomEdge - g.faderTop) * 0.3), 20, 60));
      g.capW = Math.round(Math.min(SW * 0.42, g.capH * 0.72, 28));   // slim on big screens
    }
    // The master is laid out as in the Volume view in every view, so its fader keeps its size.
    var dm = {};
    for (var key in d) {
      if (d.hasOwnProperty(key)) {
        dm[key] = d[key];
      }
    }
    dm.panel = false;
    dm.noKnob = false;
    dm.firstBtn = 0;
    placeFader(dm);
    dm.stripBottom = SH;
    // In Sends there's no Mute or Solo (see STRIP_BUTTONS): the master hides them where they are.
    dm.hideBtns = sendsPanel() ? 2 : 0;
    // The selected track's plug-ins or sends take the place of the faders.
    d.panel = !side && (pluginView.isShown() || sendsPanel());
    d.noKnob = side;
    d.firstBtn = sendsPanel() ? 2 : 0;
    placeFader(d);
    var btnRows = d.btnRows;
    ui.stripsBox.className = (d.panel ? 'panel-view' : '') + (side ? ' side-view' : '') + (d.compact ? ' compact' : '');
    view.compact = d.compact;
    d.meterW = Math.round(clamp(SW * 0.1, 5, 12));
    d.stripBottom = SH;
    var pluginFull = pluginView.isFull();
    pluginView.root.className = 'plugins' + (side ? ' side' : '') + (pluginFull ? ' full' : '');
    if (side) {
      pluginView.layout(view.viewW, 0, W - view.viewW, boxH);
    }
    if (d.panel) {
      // Under the strips' names and buttons (a tap on a name picks the track).
      var panelTop = d.knobTop + btnRows * d.btnH + (btnRows - 1) * d.p + 8 + d.tileH;
      d.stripBottom = panelTop;
      pluginView.layout(0, view.ovH + panelTop, view.viewW, SH - panelTop);
      sendKnobs.layout(0, panelTop, view.viewW, SH - panelTop);
    }
    if (pluginFull) {
      // Full Screen: over the strips, the overview and the master
      pluginView.layout(0, 0, W, boxH);
    }
    for (i = 0; i < ui.strips.length; i++) {
      layoutStrip(ui.strips[i], SW, SH, d);
    }
    layoutStrip(ui.master, SW, SH, dm);
    place(ui.rail, 0, 0, Math.max(railWidth(), view.viewW), SH);

    // Swiping over the names scrolls the strips; so does the overview above, which shows where you are.
    place(ui.namesZone, 0, d.stripBottom - d.tileH, view.viewW, d.tileH);
    layoutOverview();
    var hintW = Math.min(view.viewW - 24, 360);
    place(ui.emptyHint, (view.viewW - hintW) / 2, d.faderTop + 20, hintW);
    var offset = Math.round(view.offset / SW) * SW;
    if (side && !view.side) {
      // Beside the plug-ins only a few strips show: the selected one among them.
      for (i = 0; i < ui.strips.length; i++) {
        if (state.leds[ledKey('select', i)] && (i * SW < -offset || (i + 1) * SW > view.viewW - offset)) {
          offset = -i * SW;
        }
      }
    }
    view.side = side;
    setOffset(offset);
    tempo.layout();
    timeline.layout();
    renderAll();
  }

  // ---------- build ----------

  function build() {
    var i;
    for (i = 0; i < TRANSPORT.length; i++) {
      makeButton(ui.transport, TRANSPORT[i]);
    }
    ui.viewTray = el('div', 'view-tray', ui.bottom);
    for (i = 0; i < BOTTOM.length; i++) {
      if (BOTTOM[i]) {
        ui.bottomButtons.push(makeButton(ui.bottom, BOTTOM[i]));
      }
    }
    tempo = window.LR.createTempo({
      el: el,
      place: place,
      setText: setText,
      bindPointer: bindPointer,
      send: send,
      changed: function () {
        layout();
      }
    }, ui.tempoText);
    timeline = window.LR.createTimeline({
      el: el,
      place: place,
      setText: setText,
      bindPointer: bindPointer,
      send: send,
      playing: function () {
        return !!state.leds.play;
      },
      smpte: function () {
        return !!state.leds.smpte;
      },
      area: function () {
        return view.area || { top: 0, h: window.innerHeight, w: window.innerWidth };
      }
    }, ui.timecode);
    ui.portsWarning = el('div', 'ports-warning', document.body);
    setText(ui.portsWarning, 'A MIDI device was plugged in or out, and Logic may now treat ' +
      'Legacy Remote as a keyboard: its buttons can play notes on a record-enabled track. ' +
      'If they do, quit and reopen Logic, or in Logic Pro \u2192 Control Surfaces \u2192 Setup ' +
      'choose Legacy Remote again as the input and output port. Tap to close.');
    ui.portsWarning.onclick = function () {
      ui.portsWarning.style.display = 'none';
    };
    ui.overview = el('div', 'overview', ui.stripsBox);
    ui.tipLayer = el('div', 'tip-layer', document.body);
    ui.ovStrips = el('div', null, ui.overview);
    ui.ovShadeL = el('div', 'ov-shade', ui.overview);
    ui.ovShadeR = el('div', 'ov-shade', ui.overview);
    ui.ovCorner = el('div', 'ov-corner', ui.stripsBox);
    ui.viewport = el('div', 'viewport', ui.stripsBox);
    ui.rail = el('div', 'rail', ui.viewport);
    ui.namesZone = el('div', 'pan-zone', ui.viewport);
    automation = window.LR.createAutomation({
      el: el,
      place: place,
      setText: setText,
      bindPointer: bindPointer,
      tap: tap,
      led: function (name) {
        return state.leds[name] || 0;
      },
      selected: function (g) {
        return !!state.leds[ledKey('select', g)];
      },
      select: selectStrip,
      // The bridge can close Logic's alert about Write mode (setMenu lays out again, which
      // tells the pop-up).
      menuOk: function () {
        return state.menu;
      },
      trackName: function (g) {
        return trim(namesLine(Math.floor(g / PER_UNIT)).substr((g % PER_UNIT) * LCD_CELL, LCD_CELL));
      }
    });
    ui.emptyHint = el('div', 'empty-hint', ui.viewport);
    sendView = window.LR.createSendView({ send: send, shown: showPanels });
    sendKnobs = window.LR.createSendKnobs({
      el: el,
      place: place,
      setText: setText,
      setTransform: setTransform,
      bindPointer: bindPointer,
      send: send,
      trackName: selectedTrackName,
      // The tracks that bus n goes to: { '24': ['Reverb'] }.
      inputs: function () {
        return state.inputs || {};
      },
      db: valueToDb,
      lcd: function () {
        return state.raw;
      },
      // On the way out the faders already show volumes again: keep the sends' levels.
      fader: function (i) {
        if (state.shownAssign === 'DL') {
          sendLevels[i] = state.strips[i] ? state.strips[i].fader : null;
        }
        return sendLevels[i];
      },
      setFader: function (i, v) {
        if (state.shownAssign === 'DL') {
          state.strips[i].fader = v;
        }
      },
      touched: function (i, on) {
        state.strips[i].touched = on;
      }
    }, ui.viewport);
    ui.emptyTitle = el('b', null, ui.emptyHint);
    ui.emptyText = el('div', null, ui.emptyHint);
    var firstBtn = ui.emptyFirst = el('div', 'btn empty-first', ui.emptyHint);
    setText(firstBtn, 'Show my first tracks');
    bindPointer(firstBtn, function () {
      return { start: firstTracks, move: function () {}, end: function () {} };
    });
    ui.masterBox = el('div', 'master-box', ui.stripsBox);
    ui.master = buildStrip(ui.masterBox, null);
    pluginView = window.LR.createPluginView({
      el: el,
      place: place,
      setText: setText,
      bindPointer: bindPointer,
      send: send,
      tap: tap,
      lcd: function () {
        return state.raw;
      },
      trackName: selectedTrackName,
      // The first display's track names, as the bridge remembers them from Volume.
      names: function () {
        return typeof trackNames[0] === 'string' ? trackNames[0] : '';
      },
      meter: selectedMeter,
      // Logic's ring on a knob (unit u, strip ch): its position and mode, as Mackie sends it
      vpot: function (u, ch) {
        var st = state.strips[u * PER_UNIT + ch];
        return st ? st.vpot : 0;
      },
      shown: showPanels,
      hold: holdStill,
      fullScreen: function () {
        layout();
      }
    }, ui.stripsBox);     // over the strips, or beside them (see layout)
    ui.eq = window.LR.createEqView({
      parent: pluginView.root, send: send, bindPointer: bindPointer,
      el: el, place: place, setText: setText, tap: tap
    });
    pluginView.setEq(ui.eq);
    ui.paused = el('div', 'paused', document.body);
    var pausedBox = el('div', 'paused-box', ui.paused);
    ui.shadeTitle = el('b', null, pausedBox);
    ui.shadeText = el('div', null, pausedBox);
    bindPointer(ui.paused, function () {
      return { start: function () {}, move: function () {}, end: function () {} };
    });
    bindPan(ui.namesZone);
    bindOverview(ui.overview);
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
        ui.eq.stop();
      }
      renderStatus();
    },
    onLatency: function (ms) {
      state.latency = ms;
      renderStatus();
    }
  });
}());
