/*
 * Legacy Remote: a view for Logic's Noise Gate.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is the Noise
 * Gate, in place of its tiles ("Controls" shows them as plain knobs). It finds the settings it
 * knows by Logic's names and lays them out as Logic's window does (plugui.js),
 * in three parts: Gate or Ducker, Threshold, Reduction and Hysteresis; Attack,
 * Hold, Release and Lookahead; the side chain filter and Monitor. A drag turns a
 * setting's V-Pot, a tap presses a button. The arithmetic below (levels,
 * envelope...) is kept for the tests and for a graph, should one come back.
 *
 * ES5 only. Works in the page (window.LR.createGateView) and in node (require),
 * for the tests.
 */
(function (root) {
  'use strict';

  var F_MIN = 20;           // the filter's range, in Hz
  var F_MAX = 20000;

  // The settings the view knows, in the order their knobs come. As read from
  // Logic 11 with extenders (4 a unit, 14 characters each, no units):
  //   Mode "Gate", Threshold "-50", Reduction "-100", Hysteresis "-3.0",
  //   Attack "3", Hold "40", Release "10.0", Lookahead "0.0",
  //   Filter On "Off", Characterstcs "Bandpass", Low Cutoff "20", High Cutoff "20000",
  //   Monitor "Off".
  // The short names (one Mackie unit) were not seen: the patterns take the
  // likely ones too ("Thrs", "Hyst", "LoCut"...). sw: a choice, shown as a button.
  // min/max: the knob ring's ends (not Logic's, which were not read: a guess).
  var ROLES = [
    { id: 'thr', label: 'Threshold', re: /^thr/i, min: -100, max: 0 },
    { id: 'red', label: 'Reduction', re: /^red/i, min: -100, max: 20 },
    { id: 'hyst', label: 'Hysteresis', re: /^hys/i, min: -20, max: 0 },
    { id: 'mode', label: 'Mode', re: /^mode$/i, sw: true },
    { id: 'att', label: 'Attack', re: /^att/i, min: 0, max: 200, sqrt: true, time: true },
    { id: 'hold', label: 'Hold', re: /^hold/i, min: 0, max: 2000, sqrt: true, time: true },
    { id: 'rel', label: 'Release', re: /^rel/i, min: 2, max: 10000, log: true, time: true },
    { id: 'look', label: 'Lookahead', re: /^look/i, min: 0, max: 10, time: true },
    { id: 'filt', label: 'Filter On', short: 'Filter', re: /^(filter|filt|flt)/i, sw: true },
    { id: 'char', label: 'Characteristics', short: 'Character', re: /^char/i, sw: true },
    { id: 'lo', label: 'Low Cutoff', short: 'Low Cut', re: /^lo(w)? ?cut/i, min: F_MIN, max: F_MAX, log: true, hz: true },
    { id: 'hi', label: 'High Cutoff', short: 'High Cut', re: /^hi(gh)? ?cut/i, min: F_MIN, max: F_MAX, log: true, hz: true },
    { id: 'mon', label: 'Monitor', re: /^mon/i, sw: true }
  ];

  // Mackie meter levels (0-12) in dB, roughly as Logic sends them.
  var METER_DB = [-Infinity, -60, -50, -40, -30, -20, -14, -10, -8, -6, -4, -2, 0];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function roleOf(id) {
    for (var k = 0; k < ROLES.length; k++) {
      if (ROLES[k].id === id) {
        return ROLES[k];
      }
    }
    return null;
  }

  // Logic's Noise Gate, by the name Logic gives it: "NoiGat" in the list of
  // inserts, "Noise Gate" over its settings.
  function isNoiseGate(name) {
    return /^(noigat|noise ?gate)$/i.test(name || '');
  }

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. A threshold with a Hysteresis is the Noise Gate's.
  function looksLikeNoiseGate(items) {
    var found = match(items || []);
    return !!(found.thr && found.hyst);
  }

  // "-50", "-3.0", "10.0", "20000", "3 ms", "1.20 s", "2.5k", "-8,1 dB"
  function parseValue(role, text) {
    text = text || '';
    if (/(^|[^a-z])(inf|∞)/i.test(text)) {
      return /-\s*(inf|∞)/i.test(text) ? -Infinity : Infinity;
    }
    var m = /([-+]?\d+(?:[.,]\d+)?)\s*(ms|s\b|k)?/i.exec(text);
    if (!m) {
      return null;
    }
    var v = parseFloat(m[1].replace(',', '.'));
    var unit = (m[2] || '').toLowerCase();
    if (unit === 'k') {
      v *= 1000;
    } else if (unit === 's' && role && role.time) {
      v *= 1000;
    }
    return v;
  }

  // Which item (from display.readPlugin) is which setting. Returns
  // { thr: item, hyst: item, ..., others: [items the view doesn't know] }.
  function match(items) {
    var found = { others: [] }, i, k, it, role;
    for (i = 0; i < items.length; i++) {
      it = items[i];
      role = null;
      for (k = 0; k < ROLES.length && !role; k++) {
        if (!found[ROLES[k].id] && ROLES[k].re.test(it.label)) {
          role = ROLES[k];
        }
      }
      if (role) {
        found[role.id] = it;
      } else {
        found.others.push(it);
      }
    }
    return found;
  }

  // Logic's value with its unit, as Logic wrote the number.
  function tidy(role, text) {
    text = text || '';
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    if (!role || !m || role.sw) {
      return text;
    }
    if (role.time) {
      return m[0] + (/\ds$|\d\s+s$/i.test(text) ? ' s' : ' ms');
    }
    if (role.hz) {
      return m[0] + (/k/i.test(text) ? ' kHz' : ' Hz');
    }
    return m[0] + ' dB';
  }

  // Ducking turns the gate around: the level drops while the signal is over the threshold.
  function isDucking(mode) {
    return /^duck/i.test(mode || '');
  }

  // A switch's value that means "on": Filter On, Monitor, Mode = Ducking.
  function isOn(text) {
    return /^(on|duck)/i.test(text || '');
  }

  // The levels where the gate opens (the threshold) and closes again (Hysteresis
  // lower: Logic's is 0 or less).
  function levels(thr, hyst) {
    return { open: thr, close: thr + Math.min(0, hyst || 0) };
  }

  // Is the gate triggered (open, or ducking) after the level moves to input?
  // Over the threshold it triggers, under the closing level it lets go, in between
  // it stays as it was.
  function triggered(was, input, thr, hyst) {
    var l = levels(thr, hyst);
    if (input >= l.open) {
      return true;
    }
    return input < l.close ? false : !!was;
  }

  // The output level (dB) for an input level, triggered or not.
  function output(input, red, ducking, trig) {
    var down = ducking ? trig : !trig;
    return down ? input + red : input;
  }

  // Where the envelope's parts start and end (0-1 of the width): a little before,
  // Attack, Hold, Release, a little after. Times as sqrt, so 3 ms still shows
  // next to 2 s.
  function envelope(att, hold, rel) {
    var a = Math.sqrt(Math.max(0, att || 0)), h = Math.sqrt(Math.max(0, hold || 0));
    var r = Math.sqrt(Math.max(0, rel || 0));
    var sum = a + h + r || 1, room = 0.8, least = 0.04, k;
    var parts = [a / sum, h / sum, r / sum];
    // each at least a sliver, so it can be seen and labelled
    var extra = 0;
    for (k = 0; k < 3; k++) {
      if (parts[k] < least) {
        extra += least - parts[k];
        parts[k] = least;
      }
    }
    var over = 0;
    for (k = 0; k < 3; k++) {
      over += parts[k] > least ? parts[k] : 0;
    }
    for (k = 0; k < 3 && extra > 0 && over > 0; k++) {
      if (parts[k] > least) {
        parts[k] -= extra * parts[k] / over;
      }
    }
    var x0 = 0.1, x1 = x0 + parts[0] * room, x2 = x1 + parts[1] * room, x3 = x2 + parts[2] * room;
    return { start: x0, attack: x1, hold: x2, release: x3 };
  }

  function meterDb(level) {
    return METER_DB[clamp(Math.round(level), 0, METER_DB.length - 1)];
  }

  // ---------- view ----------

  function knob(id, lo, hi, extra) {
    var role = roleOf(id), c = { type: 'knob', id: id, label: role.label, min: role.min, max: role.max,
                                 log: role.log, lo: lo, hi: hi };
    for (var k in extra) {
      if (extra.hasOwnProperty(k)) {
        c[k] = extra[k];
      }
    }
    return c;
  }

  // Laid out like Logic's window (plugui.js), in its three parts: Gate or Ducker,
  // Threshold, Reduction and Hysteresis; Attack, Hold, Release and Lookahead; the
  // side chain filter and Monitor. No graph: Logic's has none either.
  function createGateView(opts) {
    // Open and Close, as Logic's lights: Mackie Control sends no gate state, so they
    // follow the selected track's meter against Threshold and Hysteresis. That meter is
    // after the gate, so it's a guide, not a reading. Off for the Ducker (its side
    // chain is another track).
    var open = false, view = { mode: false };
    function lit(get, inDb) {
      if (inDb === null || inDb === undefined || view.mode) {
        return -1;
      }
      var thr = get('thr');
      open = triggered(open, inDb, thr === null ? -50 : thr, get('hyst'));
      return open ? 0 : 1;
    }
    var panel = window.LR.plugUI.panel(opts, {
      cls: 'pu-gate',
      match: function (items) {
        var found = match(items);
        view.mode = found.mode ? isDucking(found.mode.value) : false;
        return found;
      },
      minH: 250,
      maxH: 330,          // close together, as in Logic's window
      number: function (id, text) {
        return parseValue(roleOf(id), text);
      },
      text: function (id, text) {
        return tidy(roleOf(id), text);
      },
      on: function (id, text) {
        return isOn(text);
      },
      sections: [
        { w: 1.25, h: [0.55, 1.6, 0.85], rows: [
          [{ type: 'choice', id: 'mode', choices: ['Gate', 'Ducker'], index: function (t) {
            return isDucking(t) ? 1 : 0;
          } }],
          [knob('thr', '-100', '0'), knob('red', '-100', '0', { max: 0 })],
          [{ type: 'slider', id: 'hyst', label: 'Hysteresis', min: -20, max: 0 }]
        ] },
        { w: 1.25, h: [0.55, 1.6, 0.85], rows: [
          [{ type: 'lights', labels: ['Open', 'Close'], lit: lit }],
          [knob('att', '0', '100', { max: 100, log: false }), knob('hold', '0', '1 k', { max: 1000 }),
           knob('rel', '0', '10 k', { min: 0, log: false })],
          [{ type: 'slider', id: 'look', label: 'Lookahead', min: 0, max: 10 }]
        ] },
        { w: 1, h: [0.55, 1.6, 0.85], rows: [
          [{ type: 'toggle', id: 'char', label: 'Characteristics', show: function (t) {
            return t;
          } }, { type: 'toggle', id: 'filt', label: 'Filter' }, { type: 'toggle', id: 'mon', label: 'Monitor' }],
          [{ type: 'slider', id: 'hi', label: 'High Cutoff', min: F_MIN, max: F_MAX, log: true }],
          [{ type: 'slider', id: 'lo', label: 'Low Cutoff', min: F_MIN, max: F_MAX, log: true }]
        ] }
      ]
    });
    return panel;
  }

  var api = {
    createGateView: createGateView,
    isNoiseGate: isNoiseGate,
    looksLikeNoiseGate: looksLikeNoiseGate,
    parseValue: parseValue,
    match: match,
    tidy: tidy,
    isDucking: isDucking,
    isOn: isOn,
    levels: levels,
    triggered: triggered,
    output: output,
    envelope: envelope,
    meterDb: meterDb,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.gate = api;
    root.LR.createGateView = createGateView;
  }
}(this));
