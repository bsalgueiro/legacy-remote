/*
 * Legacy Remote: a view for Logic's Compressor.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is the
 * Compressor, in place of its tiles ("Controls" shows them as plain knobs). Its Circuit Types are
 * buttons; each has its colours and only the controls Logic shows for it. It finds the
 * settings it knows by their long and short names (Thresh, Ratio, Knee,
 * Attack...) and lays them out as Logic's window does (plugui.js). A drag turns
 * a setting's V-Pot, as dragging a tile does. The display shows the gain reduction
 * on a meter, or (a tap) the curve and the gain reduction over time, as Logic's
 * Meter and Graph do.
 *
 * Mackie Control sends no gain reduction, only each track's meter. The meter
 * ("≈ Gain Reduction") is an estimate: the selected track's level run through
 * the curve as if it were the Compressor's input. Logic's meter is after the
 * fader and every plug-in, so it's a guide to how hard the settings press on
 * the track, not a reading.
 *
 * ES5 only. Works in the page (window.LR.createCompView) and in node (require),
 * for the tests.
 */
(function (root) {
  'use strict';


  // The settings the view knows, in the order their knobs come. re: Logic's
  // name for it. As seen with Logic 11 and the Compressor: with one Mackie unit
  // Logic shows 8 settings with short names and units ("CirTyp" "VintgT",
  // "Thrs" "-14.0", "Attack" "5.5 ms", "Rel" "150.0", "MakeUp" "8.5 dB");
  // with extenders, 4 settings a unit, 14 characters each, with long names and
  // no units ("Circuit Type" "Vintage FET", "Threshold" "-14.0", "Attack" "5.5",
  // "Make Up" "8.5", "Mix" "100.0"). The side chain filter's "Gain" is not Make Up.
  var ROLES = [
    { id: 'thr', label: 'Threshold', re: /^thr/i, min: -60, max: 0 },
    { id: 'ratio', label: 'Ratio', re: /^rat/i, min: 1, max: 30, log: true },
    { id: 'att', label: 'Attack', re: /^att/i, min: 0.1, max: 200, log: true, time: true },
    { id: 'rel', label: 'Release', re: /^rel/i, min: 5, max: 5000, log: true, time: true },
    { id: 'make', label: 'Make Up', re: /^make ?up/i, min: -30, max: 30 },
    { id: 'knee', label: 'Knee', re: /^knee/i, min: 0, max: 1 },
    { id: 'mix', label: 'Mix', re: /^mix/i, min: 0, max: 100 },
    // after the compression and Mix ("Output Gain"; "OutGai" with one unit, guessed)
    { id: 'out', label: 'Output Gain', re: /^out\w*\s*gai/i, min: -30, max: 30 },
    // switches and choices, as Logic 11 names them ("CirTyp", "AutRel", "AutGai", "PkRMS",
    // "LimOn", "LimThr", "Distor" with one unit: the short ones partly guessed)
    { id: 'circuit', label: 'Circuit Type', re: /^cir/i, sw: true },
    { id: 'autoRel', label: 'Auto Release', re: /^aut\w*\s*rel/i, sw: true },
    { id: 'autoGain', label: 'Auto Gain', re: /^aut\w*\s*gai/i, sw: true },
    { id: 'peak', label: 'Peak/RMS', re: /^(peak|pk)/i, sw: true },
    { id: 'limOn', label: 'Limiter', re: /^lim\w*\s*on/i, sw: true },
    { id: 'limThr', label: 'Limiter Threshold', re: /^lim\w*\s*th/i, min: -10, max: 0 },
    { id: 'dist', label: 'Distortion', re: /^dist/i, sw: true }
  ];

  // Mackie meter levels (0-12) in dB, roughly as Logic sends them.
  var METER_DB = [-Infinity, -60, -50, -40, -30, -20, -14, -10, -8, -6, -4, -2, 0];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // Logic's Compressor, by the name Logic gives it: "Comprs" in the list of
  // inserts, "Compressor" over its settings.
  function isCompressor(name) {
    return /^comp(r|rs|re|res|ress|resso|ressor)?$/i.test(name || '');
  }

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. Only the Compressor has a Circuit Type (the Expander has a threshold
  // and ratio too, but another curve).
  function looksLikeCompressor(items) {
    var found = match(items || []);
    return !!(found.thr && found.ratio && found.circuit);
  }

  // "-20.0 dB", "-8,1 dB", "4.0:1", "15.0ms", "1.20 s", "100%", "0.5", "Inf:1"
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
  // { thr: item, ratio: item, ..., others: [items the view doesn't know] }.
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

  // Knee: Logic's goes from 0 (hard) to 1 (soft). As dB, the width of the bend.
  function kneeWidth(knee) {
    if (knee === null || knee === undefined || isNaN(knee)) {
      return 0;
    }
    return knee > 1 ? knee : knee * 20;
  }

  // The output level (dB) for an input level, before make-up gain.
  function curve(input, thr, ratio, width) {
    var slope = ratio === Infinity ? 0 : 1 / Math.max(1, ratio);
    var over = input - thr;
    if (width > 0 && Math.abs(over) <= width / 2) {
      var x = over + width / 2;
      return input + (slope - 1) * x * x / (2 * width);
    }
    return over > 0 ? thr + over * slope : input;
  }

  // The gain reduction (dB, 0 or more) at an input level.
  function reduction(input, thr, ratio, width) {
    if (input === -Infinity || isNaN(input)) {
      return 0;
    }
    return Math.max(0, input - curve(input, thr, ratio, width));
  }

  // Logic's value, tidied: its cells hold 7 characters, so "-20.0 dB" comes
  // as "-20.0 d" and "120.0 ms" as "120.0 m". The number stays as Logic wrote it.
  function tidy(role, text) {
    text = text || '';
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    if (role && role.id === 'ratio' && /inf|∞/i.test(text)) {
      return '∞:1';
    }
    if (!role || !m) {
      return text;
    }
    switch (role.id) {
      case 'thr':
      case 'make':
      case 'out':
        return m[0] + ' dB';
      case 'ratio':
        return m[0] + ':1';
      case 'att':
      case 'rel':
        return m[0] + (/\ds$|\d\s+s$/i.test(text) ? ' s' : ' ms');
      case 'mix':
        return m[0] + '%';
    }
    return text;
  }

  function meterDb(level) {
    return METER_DB[clamp(Math.round(level), 0, METER_DB.length - 1)];
  }

  // ---------- view ----------

  function roleOf(id) {
    for (var k = 0; k < ROLES.length; k++) {
      if (ROLES[k].id === id) {
        return ROLES[k];
      }
    }
    return null;
  }

  var DISTORTION = ['off', 'soft', 'hard', 'clip'];

  // The circuit types, in Logic's order (a V-Pot step goes to the next), each with its
  // look and the controls it has. Logic leaves out Knee on the Studio circuits and the
  // Classic VCA, and Attack and Release on the Classic VCA too.
  // cls: the colours (style.css); ring, face, ink: the knobs' ring and the display's.
  var CIRCUITS = [
    { name: 'Platinum Digital', tiny: 'Platin', cls: 'c-plat', hide: {} },
    { name: 'Studio VCA', tiny: 'Std VCA', cls: 'c-svca', hide: { knee: true }, ring: '#ffd9d2', face: '#cfc590', ink: '#3b3820' },
    { name: 'Studio FET', tiny: 'Std FET', cls: 'c-sfet', hide: { knee: true }, ring: '#f2c94c', face: '#dca25e', ink: '#3d2810' },
    { name: 'Classic VCA', tiny: 'Cls VCA', cls: 'c-cvca', hide: { knee: true, att: true, rel: true, autoRel: true },
      ring: '#f5a64a', face: '#b9cfe6', ink: '#2a4466' },
    { name: 'Vintage VCA', tiny: 'Vnt VCA', cls: 'c-vvca', hide: {}, ring: '#2f6fd0', face: '#2b2c2e', ink: '#c9cdd2' },
    { name: 'Vintage FET', tiny: 'Vnt FET', cls: 'c-vfet', hide: {}, ring: '#c8641e', face: '#c98b57', ink: '#3a2414' },
    { name: 'Vintage Opto', tiny: 'Vnt Opto', cls: 'c-vopto', hide: {}, ring: '#b8862a', face: '#e8d8aa', ink: '#4a3c1c' }
  ];

  // Which circuit Logic's value names: long ("Vintage FET") or short ("PltDig" and "VintgT"
  // as seen with Logic 11; "StdVCA", "ClsVCA", "VntOpt" guessed); -1 if none.
  function circuitIndex(text) {
    var t = (text || '').toLowerCase().replace(/[^a-z]/g, '');
    if (!t) {
      return -1;
    }
    if (/^pl/.test(t)) {             // "Platinum Digital", "Platin", "PltDig"
      return 0;
    }
    if (/opt/.test(t)) {
      return 6;
    }
    if (/^cl/.test(t)) {
      return 3;
    }
    if (/^v/.test(t)) {
      return /vca$/.test(t) ? 4 : 5;
    }
    if (/^s/.test(t)) {
      return /vca$/.test(t) ? 1 : 2;
    }
    return -1;
  }

  function knob(id, label, min, max, lo, hi, extra) {
    var c = { type: 'knob', id: id, label: label, min: min, max: max, lo: lo, hi: hi };
    for (var k in extra) {
      if (extra.hasOwnProperty(k)) {
        c[k] = extra[k];
      }
    }
    return c;
  }

  // Laid out like Logic's window (plugui.js): Circuit Type on top, the
  // meter, then Threshold, Ratio, Make Up and Auto Gain, and Knee, Attack, Release and
  // Auto Release; on the right Peak/RMS, the Limiter, Distortion, Mix and Output Gain. The side
  // chain's settings are in "Controls". Mackie Control sends no gain reduction: the
  // meter is the selected track's level run through the curve (see above).
  function createCompView(opts) {
    function settings(get) {
      var thr = get('thr'), ratio = get('ratio');
      return { thr: thr === null ? -20 : thr, ratio: ratio === null ? 1 : ratio,
               width: kneeWidth(get('knee')) };
    }
    function grow(c) {
      c.turns = true;
      return c;
    }
    var names = [], long = [], tiny = [];
    for (var i = 0; i < CIRCUITS.length; i++) {
      names.push(CIRCUITS[i].name);
      tiny.push(CIRCUITS[i].tiny);
      long.push(CIRCUITS[i].name.replace(' ', '\n'));
    }
    return window.LR.plugUI.panel(opts, {
      cls: 'pu-comp',
      match: match,
      minH: 330,
      look: function (item) {
        var it = item('circuit');
        return CIRCUITS[it ? circuitIndex(it.value) : -1] || null;
      },
      number: function (id, text) {
        return parseValue(roleOf(id), text);
      },
      text: function (id, text) {
        var role = roleOf(id);
        if (id === 'limThr') {
          var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text || '');
          return m ? m[0] + ' dB' : text;
        }
        return role && role.sw ? text : tidy(role, text);
      },
      on: function (id, text) {
        return !/^\s*(off|peak|-*)\s*$/i.test(text || '');
      },
      sections: [
        { w: 3, h: [0.55, 1.7, 1.3, 1.3], rows: [
          [{ type: 'choice', id: 'circuit', label: '', choices: names, long: long, tiny: tiny,
             index: circuitIndex,
             seek: true, fullRow: true, minW: 74, maxW: 96 }],
          [{ type: 'vu', title: '≈ Gain Reduction', level: function (get, inDb) {
            var s = settings(get);
            return inDb === null ? null : reduction(inDb, s.thr, s.ratio, s.width);
          }, curve: function (get) {
            var s = settings(get);
            return function (input) {
              return curve(input, s.thr, s.ratio, s.width);
            };
          } }],
          [knob('thr', 'Threshold', -50, 0, '-50', '0'),
           knob('ratio', 'Ratio', 1, 30, '1', '30', { log: true }),
           knob('make', 'Make Up', -20, 50, '-20', '50', { from: 0, home: 0, step: 0.5 }),
           grow({ type: 'toggle', id: 'autoGain', label: 'Auto Gain', show: function (t) {
             return t;
           } })],
          [knob('knee', 'Knee', 0, 1, '0', '1.0'),
           knob('att', 'Attack', 0.1, 200, '0', '200', { log: true }),
           knob('rel', 'Release', 5, 5000, '5', '5k', { log: true }),
           { type: 'toggle', id: 'autoRel', label: 'Auto Release', show: function (t, on) {
             return on ? 'AUTO' : 'OFF';
           } }]
        ] },
        { w: 1.15, h: [0.55, 1.7, 1.3, 1.3], rows: [
          [grow({ type: 'toggle', id: 'peak', label: 'Detection', lit: false, show: function (t) {
            return t;
          } })],
          [{ type: 'toggle', id: 'limOn', label: 'Limiter' },
           knob('limThr', 'Threshold', -10, 0, '-10', '0')],
          [grow(knob('dist', 'Distortion', 0, 3, 'Off', 'Clip', { f: function (t) {
            var i = 0;
            for (var k = 0; k < DISTORTION.length; k++) {
              i = (t || '').toLowerCase().indexOf(DISTORTION[k]) === 0 ? k : i;
            }
            return i / 3;
          } }))],
          [knob('mix', 'Mix', 0, 100, 'Input', 'Output'),
           knob('out', 'Output Gain', -30, 30, '-30', '30', { from: 0, home: 0, step: 0.5 })]
        ] }
      ]
    });
  }

  var api = {
    createCompView: createCompView,
    isCompressor: isCompressor,
    looksLikeCompressor: looksLikeCompressor,
    parseValue: parseValue,
    match: match,
    curve: curve,
    kneeWidth: kneeWidth,
    reduction: reduction,
    circuitIndex: circuitIndex,
    CIRCUITS: CIRCUITS,
    tidy: tidy,
    meterDb: meterDb,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.comp = api;
    root.LR.createCompView = createCompView;
  }
}(this));
