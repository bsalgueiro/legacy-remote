/*
 * Legacy Remote control surface.
 *
 * ES5 only (Safari on iOS 6, Android 4.4, IE10): no let/const, arrow functions,
 * classes, template strings, flexbox or pointer events. Layout is done here in
 * layout() with absolute positions, which every old browser renders the same way.
 */
(function () {
  'use strict';

  var STRIPS = 8;
  var MASTER = 8;
  var FADER_MAX = 16383;
  var LCD_CELL = 7;
  var SEND_INTERVAL = 30;   // ms between fader messages while dragging
  var VPOT_STEP_PX = 6;     // drag distance per V-Pot step

  var TRANSPORT = [
    { name: 'rewind', icon: 'i-rew', double: true },
    { name: 'fast_forward', icon: 'i-ff', double: true },
    { name: 'stop', icon: 'i-stop' },
    { name: 'play', icon: 'i-play' },
    { name: 'record', icon: 'i-rec' },
    { name: 'cycle', label: 'Cycle' },
    { name: 'click', label: 'Click' }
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
    { name: 'rec', label: 'REC' },
    { name: 'solo', label: 'SOLO' },
    { name: 'mute', label: 'MUTE' },
    { name: 'select', label: 'SEL' }
  ];

  // ---------- state ----------

  var state = {
    bridge: false,
    logic: false,
    latency: null,
    faders: [],
    touched: [],
    vpots: [],
    meters: [],
    meterTime: [],
    lcd: [pad('', 56), pad('', 56)]
  };
  for (var i = 0; i <= MASTER; i++) {
    state.faders.push(0);
    state.touched.push(false);
  }
  for (i = 0; i < STRIPS; i++) {
    state.vpots.push(0);
    state.meters.push(0);
    state.meterTime.push(0);
  }

  var ui = {
    buttons: {},     // led key -> [elements]
    buttonDefs: {},  // led key -> { name, ch }
    strips: [],
    top: byId('top'),
    bottom: byId('bottom'),
    stripsBox: byId('strips'),
    status: byId('status'),
    statusText: byId('status-text'),
    displays: byId('displays'),
    timecode: byId('timecode'),
    assign: byId('assign'),
    transport: byId('transport'),
    bottomButtons: []
  };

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

  function ledKey(name, ch) {
    return ch === null || ch === undefined ? name : name + ch;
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

  function makeButton(parent, def, ch) {
    var b = el('div', 'btn b-' + def.name, parent);
    if (def.icon) {
      el('span', 'icon ' + def.icon, b);
      if (def.double) {
        el('span', 'icon ' + def.icon, b);
      }
    } else {
      b.appendChild(document.createTextNode(def.label));
    }
    var key = ledKey(def.name, ch);
    (ui.buttons[key] = ui.buttons[key] || []).push(b);
    ui.buttonDefs[key] = { name: def.name, ch: ch === undefined ? null : ch };
    bindPointer(b, function () {
      return {
        start: function () {
          b.className += ' pressed';
          var msg = { t: 'btn', name: def.name, down: true };
          if (ch !== undefined) {
            msg.ch = ch;
          }
          send(msg);
        },
        move: function () {},
        end: function () {
          b.className = b.className.replace(/ pressed/g, '');
          var msg = { t: 'btn', name: def.name, down: false };
          if (ch !== undefined) {
            msg.ch = ch;
          }
          send(msg);
        }
      };
    });
    return b;
  }

  function setLed(name, ch, value) {
    var list = ui.buttons[ledKey(name, ch)];
    if (list) {
      for (var i = 0; i < list.length; i++) {
        var b = list[i];
        var cls = b.className.replace(/ (on|blink)\b/g, '');
        if (value === 1) {
          cls += ' on';
        } else if (value === 2) {
          cls += ' blink';
        }
        b.className = cls;
      }
    }
    if (name === 'select' && ch !== null && ch !== undefined && ui.strips[ch]) {
      var s = ui.strips[ch].root;
      s.className = s.className.replace(/ selected/g, '') + (value ? ' selected' : '');
    }
  }

  // ---------- strips ----------

  function buildStrip(ch) {
    var master = ch === MASTER;
    var s = { ch: ch };
    s.root = el('div', 'strip' + (master ? ' master' : ''), ui.stripsBox);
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
        s.buttons.push(makeButton(s.root, STRIP_BUTTONS[i], ch));
      }
      s.meter = el('div', 'meter', s.root);
      s.level = el('div', 'level', s.meter);
    }
    s.track = el('div', 'track', s.root);
    s.zone = el('div', 'zone', s.root);
    s.zone.style.position = 'absolute';
    s.cap = el('div', 'cap', s.root);
    el('div', 'line', s.cap);
    bindFader(s);
    return s;
  }

  function bindFader(s) {
    var ch = s.ch;
    var startY, startValue, lastSent = 0, timer = null;

    function flush() {
      timer = null;
      lastSent = now();
      send({ t: 'fader', ch: ch, v: state.faders[ch] });
    }

    function handler() {
      return {
        start: function (x, y) {
          startY = y;
          startValue = state.faders[ch];
          state.touched[ch] = true;
          s.cap.className = 'cap touched';
          send({ t: 'touch', ch: ch, down: true });
        },
        move: function (x, y) {
          var v = startValue - (y - startY) / s.geo.trackH * FADER_MAX;
          v = Math.round(clamp(v, 0, FADER_MAX));
          if (v === state.faders[ch]) {
            return;
          }
          state.faders[ch] = v;
          renderFader(ch);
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
          state.touched[ch] = false;
          s.cap.className = 'cap';
          send({ t: 'touch', ch: ch, down: false });
        }
      };
    }
    bindPointer(s.zone, handler);
    bindPointer(s.cap, handler);
  }

  function bindVpot(s) {
    var ch = s.ch;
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
            send({ t: 'vpot', ch: ch, d: clamp(delta, -15, 15) });
          }
        },
        end: function () {
          s.vpot.className = s.vpot.className.replace(/ pressed/g, '');
          if (!moved) {
            // A tap presses the V-Pot (e.g. resets pan in Logic).
            send({ t: 'btn', name: 'vpot', ch: ch, down: true });
            send({ t: 'btn', name: 'vpot', ch: ch, down: false });
          }
        }
      };
    });
  }

  // ---------- rendering ----------

  function renderFader(ch) {
    var s = ui.strips[ch];
    var g = s.geo;
    if (!g) {
      return;
    }
    var y = g.trackTop + (1 - state.faders[ch] / FADER_MAX) * g.trackH - g.capH / 2;
    s.cap.style.top = Math.round(y) + 'px';
  }

  function renderVpot(ch) {
    var s = ui.strips[ch];
    var v = state.vpots[ch];
    var pos = v & 0x0F;
    s.pointer.style.display = pos ? 'block' : 'none';
    if (pos) {
      var angle = -135 + (clamp(pos, 1, 11) - 1) * 27;
      setTransform(s.pointer, 'rotate(' + angle + 'deg)');
    }
    s.vpot.className = 'vpot' + (v & 0x40 ? ' center' : '');
  }

  function renderMeter(ch) {
    var level = state.meters[ch];
    var bar = ui.strips[ch].level;
    bar.style.height = Math.round(level / 12 * 100) + '%';
    bar.className = 'level' + (level >= 12 ? ' clip' : (level >= 10 ? ' hot' : ''));
  }

  function renderLcd() {
    for (var ch = 0; ch < STRIPS; ch++) {
      var s = ui.strips[ch];
      var name = state.lcd[0].substr(ch * LCD_CELL, LCD_CELL);
      var value = state.lcd[1].substr(ch * LCD_CELL, LCD_CELL);
      setText(s.name, name.replace(/^\s+|\s+$/g, ''));
      setText(s.value, value.replace(/^\s+|\s+$/g, ''));
    }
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
  }

  function renderAll() {
    for (var ch = 0; ch <= MASTER; ch++) {
      renderFader(ch);
    }
    for (ch = 0; ch < STRIPS; ch++) {
      renderVpot(ch);
      renderMeter(ch);
    }
    renderLcd();
    renderStatus();
  }

  // Meters fall back on their own between updates from Logic.
  setInterval(function () {
    var t = now();
    for (var ch = 0; ch < STRIPS; ch++) {
      if (state.meters[ch] > 0 && t - state.meterTime[ch] > 150) {
        state.meters[ch] -= 1;
        state.meterTime[ch] = t - 50;
        renderMeter(ch);
      }
    }
  }, 100);

  // ---------- events from the bridge ----------

  function applyEvent(ev) {
    var ch = ev.ch;
    switch (ev.t) {
      case 'state':
        state.logic = !!ev.logic;
        for (ch = 0; ch <= MASTER; ch++) {
          if (!state.touched[ch]) {
            state.faders[ch] = ev.faders[ch] || 0;
          }
        }
        for (ch = 0; ch < STRIPS; ch++) {
          state.vpots[ch] = ev.vpots[ch] || 0;
          state.meters[ch] = ev.meters[ch] || 0;
        }
        state.lcd = ev.lcd;
        setText(ui.timecode, ev.tc);
        setText(ui.assign, ev.assign);
        for (var key in ui.buttons) {
          if (ui.buttons.hasOwnProperty(key)) {
            var def = ui.buttonDefs[key];
            setLed(def.name, def.ch, ev.leds[key] || 0);
          }
        }
        renderAll();
        break;
      case 'logic':
        state.logic = ev.on;
        renderStatus();
        break;
      case 'fader':
        if (!state.touched[ch]) {
          state.faders[ch] = ev.v;
          renderFader(ch);
        }
        break;
      case 'led':
        setLed(ev.name, ev.ch, ev.v);
        break;
      case 'lcd':
        state.lcd = ev.lines;
        renderLcd();
        break;
      case 'vpot':
        state.vpots[ch] = ev.v;
        renderVpot(ch);
        break;
      case 'meter':
        state.meters[ch] = ev.v;
        state.meterTime[ch] = now();
        renderMeter(ch);
        break;
      case 'tc':
        setText(ui.timecode, ev.text);
        break;
      case 'assign':
        setText(ui.assign, ev.text);
        break;
    }
  }

  // ---------- layout ----------

  function layout() {
    var W = window.innerWidth;
    var H = window.innerHeight;
    var barH = Math.round(clamp(H * 0.075, 40, 60));

    // top bar
    ui.top.style.height = barH + 'px';
    ui.status.style.lineHeight = barH + 'px';
    var tw = Math.min(W * 0.5, TRANSPORT.length * 66);
    var tb = ui.transport.childNodes;
    var bw = tw / TRANSPORT.length;
    for (var i = 0; i < tb.length; i++) {
      place(tb[i], W - tw + i * bw + 2, 5, bw - 4, barH - 10);
      tb[i].style.lineHeight = (barH - 12) + 'px';
    }
    var segFont = Math.round(barH * 0.42);
    ui.timecode.style.fontSize = segFont + 'px';
    ui.assign.style.fontSize = segFont + 'px';
    ui.timecode.style.lineHeight = (barH - 14) + 'px';
    ui.assign.style.lineHeight = (barH - 14) + 'px';
    var statusW = Math.min(170, W * 0.2);
    var dispLeft = statusW;
    var dispW = W - tw - statusW;
    ui.displays.style.left = dispLeft + 'px';
    ui.displays.style.width = dispW + 'px';
    ui.displays.style.textAlign = 'center';
    ui.displays.style.lineHeight = barH + 'px';

    // bottom bar
    ui.bottom.style.height = barH + 'px';
    var gaps = 0, count = 0;
    for (i = 0; i < BOTTOM.length; i++) {
      if (BOTTOM[i]) { count++; } else { gaps++; }
    }
    var gapW = 14;
    var bbw = (W - 8 - gaps * gapW) / count;
    var x = 4;
    var k = 0;
    for (i = 0; i < BOTTOM.length; i++) {
      if (!BOTTOM[i]) {
        x += gapW;
        continue;
      }
      var b = ui.bottomButtons[k++];
      place(b, x + 2, 5, bbw - 4, barH - 10);
      b.style.lineHeight = (barH - 12) + 'px';
      b.style.fontSize = Math.round(clamp(bbw / 6.2, 8, 12)) + 'px';
      x += bbw;
    }

    // strips
    var SH = H - 2 * barH;
    var SW = W / (STRIPS + 1);
    place(ui.stripsBox, 0, barH, W, SH);
    var p = 4;
    var nameH = Math.round(clamp(SH * 0.045, 14, 22));
    var fontPx = Math.round(clamp(Math.min(nameH * 0.72, SW / 7.5), 9, 15));
    var knob = Math.round(Math.min(SW * 0.5, SH * 0.11, 56));
    var knobTop = p + nameH * 2 + 6;
    var btnH = Math.round(clamp(SH * 0.06, 22, 40));
    var btnW = (SW - 3 * p) / 2;
    var btnTop = knobTop + knob + 8;
    var faderTop = btnTop + 2 * btnH + p + 10;
    var capH = Math.round(clamp(SH * 0.07, 24, 44));
    var capW = Math.round(Math.min(SW * 0.62, 60));
    var bottomEdge = SH - p - 2;

    for (var ch = 0; ch <= MASTER; ch++) {
      var s = ui.strips[ch];
      var top = ch === MASTER ? p + nameH + 10 : faderTop;
      place(s.root, ch * SW, 0, SW, SH);
      place(s.name, 2, p, SW - 4, nameH);
      s.name.style.fontSize = fontPx + 'px';
      s.name.style.lineHeight = nameH + 'px';
      if (ch !== MASTER) {
        place(s.value, 2, p + nameH, SW - 4, nameH);
        s.value.style.fontSize = fontPx + 'px';
        s.value.style.lineHeight = nameH + 'px';
        place(s.vpot, (SW - knob) / 2, knobTop, knob, knob);
        for (i = 0; i < s.buttons.length; i++) {
          var col = i % 2, row = (i - col) / 2;
          place(s.buttons[i], p + col * (btnW + p), btnTop + row * (btnH + p), btnW, btnH);
          s.buttons[i].style.lineHeight = (btnH - 2) + 'px';
          s.buttons[i].style.fontSize = Math.round(clamp(btnW / 4.6, 9, 12)) + 'px';
        }
      }
      // fader: track runs between the centres of the cap's highest and lowest positions
      var trackTop = top + capH / 2;
      var trackH = bottomEdge - capH / 2 - trackTop;
      var cx = SW / 2 + (ch === MASTER ? 0 : 5);
      place(s.track, cx - 3, trackTop, 6, trackH);
      place(s.zone, 0, top, SW, bottomEdge - top);
      place(s.cap, cx - capW / 2, 0, capW, capH);
      if (ch !== MASTER) {
        place(s.meter, cx - capW / 2 - 9, trackTop, 5, trackH);
      }
      s.geo = { trackTop: trackTop, trackH: trackH, capH: capH };
    }
    renderAll();
  }

  // ---------- build ----------

  function build() {
    for (var i = 0; i < TRANSPORT.length; i++) {
      makeButton(ui.transport, TRANSPORT[i]);
    }
    for (i = 0; i < BOTTOM.length; i++) {
      if (BOTTOM[i]) {
        ui.bottomButtons.push(makeButton(ui.bottom, BOTTOM[i]));
      }
    }
    for (var ch = 0; ch <= MASTER; ch++) {
      ui.strips.push(buildStrip(ch));
    }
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
      }
      if (!connected) {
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
