/*
 * Legacy Remote: a view for Logic's DeEsser 2.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is DeEsser 2
 * ("DeEss2" in the list of inserts), in place of its tiles. It lays out the
 * settings as Logic's window does (plugui.js): the Detection and Reduction
 * meters, then Threshold, Max Reduction and Frequency as knobs and Filter Solo
 * as a button. Mackie Control sends no gain reduction: the meters show the
 * selected track's level, and what a level that loud would lose (a guess).
 *
 * As recorded from Logic 11 with extenders (wide layout, 4 settings a unit,
 * 14 characters each, values without units):
 *   "Detector Freq Threshold                   Max Reduction "
 *   "7001          -9.5                        20.0          "
 *   "              Filter Solo   -             -             "
 *   "              Off                                       "
 * (Logic leaves two places blank: settings it hides.)
 *
 * ES5 only. Works in the page (window.LR.createDeessView) and in node
 * (require), for the tests.
 */
(function (root) {
  'use strict';

  var SPREAD = 0.45;        // the dip's width, in octaves (a picture, not the filter)

  // The settings the view knows, in the order their knobs come. re: Logic's
  // name for it, long (wide layout, as recorded) or short (one unit: guessed).
  // The ends are guesses too: they only place the knobs' rings.
  var ROLES = [
    { id: 'freq', label: 'Detector Freq', short: 'Freq', re: /^(det(ector)?\.? ?f|dtc ?f|detfr|freq|frq)/i,
      min: 500, max: 20000, log: true },
    { id: 'thr', label: 'Threshold', re: /^thr/i, min: -60, max: 0 },
    { id: 'max', label: 'Max Reduction', short: 'Max Red.', re: /^(max|mx) ?r|^max(imum)?$|^reduc/i, min: 0, max: 40 },
    { id: 'solo', label: 'Filter Solo', tiny: 'Solo', re: /^(filter ?solo|fi?lt ?sol|f\.? ?solo|solo)/i, toggle: true }
  ];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // DeEsser 2, by the name Logic gives it: "DeEss2" in the list of inserts,
  // "DeEsser 2" over its settings. Not the old DeEsser: other settings.
  function isDeEsser(name) {
    return /^de-?ess(er)? ?2$/i.test(name || '');
  }

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. Detector Freq, Threshold and Max Reduction together are DeEsser 2's.
  function looksLikeDeEsser(items) {
    var found = match(items || []);
    return !!(found.freq && found.thr && found.max);
  }

  // "7001", "7.0k", "7001 Hz", "-9.5", "-9,5 dB", "20.0"
  function parseValue(role, text) {
    text = text || '';
    var m = /([-+]?\d+(?:[.,]\d+)?)\s*(k)?/i.exec(text);
    if (!m) {
      return null;
    }
    var v = parseFloat(m[1].replace(',', '.'));
    if (m[2]) {
      v *= 1000;
    }
    return v;
  }

  // Which item (from display.readPlugin) is which setting. Returns
  // { freq: item, thr: item, max: item, solo: item, others: [the rest] }.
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

  // Is a switch's value on? ("On", "1", not "Off", "0", "")
  function isOn(text) {
    return /^(on|1|yes|solo)$/i.test((text || '').replace(/^\s+|\s+$/g, ''));
  }

  // Logic's value, tidied, with its unit. The number stays as Logic wrote it.
  function tidy(role, text) {
    text = text || '';
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    if (!role || !m || role.toggle) {
      return text;
    }
    if (role.id === 'freq') {
      return /\dk|\d\s*k/i.test(text) ? m[0] + ' kHz' : m[0] + ' Hz';
    }
    return m[0] + ' dB';
  }

  // How far down the dip is at a frequency (dB, 0 or more): the Max Reduction at
  // the Detector Freq, less further off.
  function dip(f, freq, depth) {
    var oct = Math.log(f / freq) / Math.LN2;
    return depth * Math.exp(-oct * oct / (2 * SPREAD * SPREAD));
  }

  function roleOf(id) {
    for (var k = 0; k < ROLES.length; k++) {
      if (ROLES[k].id === id) {
        return ROLES[k];
      }
    }
    return null;
  }

  // ---------- view ----------

  // Laid out like Logic's window (plugui.js): the Detection and Reduction meters on
  // the left; Threshold, Max Reduction and Frequency, and Filter Solo. Logic's Mode,
  // Range and Filter aren't on the Mackie displays. The meters show the track's
  // level, and how much a level that loud would be cut: a guess, not Logic's own.
  function createDeessView(opts) {
    return window.LR.plugUI.panel(opts, {
      cls: 'pu-deess',
      match: match,
      minH: 220,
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
        { w: 0.9, meters: true, rows: [[
          { type: 'meter', title: 'Detection', lo: -60, hi: 6, every: 12,
            level: function (get, inDb) {
              return inDb === null || inDb === -Infinity ? null : inDb;
            },
            marker: function (get) {
              return get('thr');
            } },
          { type: 'meter', title: 'Reduction', lo: 0, hi: 25, every: 5, fromTop: true,
            level: function (get, inDb) {
              var thr = get('thr'), max = get('max');
              if (inDb === null || inDb === -Infinity || thr === null) {
                return null;
              }
              return Math.min(max === null ? 25 : max, Math.max(0, inDb - thr));
            } }
        ]] },
        { w: 1.6, h: [1.7, 0.8], rows: [
          [{ type: 'knob', id: 'thr', label: 'Threshold', min: -60, max: 0, lo: '-60', hi: '0' },
           { type: 'knob', id: 'max', label: 'Max Reduction', min: 0, max: 25, lo: '25', hi: '0' },
           { type: 'knob', id: 'freq', label: 'Frequency', min: 1200, max: 12000, log: true,
             lo: '1200', hi: '12k' }],
          [{ type: 'gap' }, { type: 'gap' }, { type: 'toggle', id: 'solo', label: 'Filter Solo' }]
        ] }
      ]
    });
  }

  var api = {
    createDeessView: createDeessView,
    isDeEsser: isDeEsser,
    looksLikeDeEsser: looksLikeDeEsser,
    parseValue: parseValue,
    match: match,
    isOn: isOn,
    tidy: tidy,
    dip: dip,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.deess = api;
    root.LR.createDeessView = createDeessView;
  }
}(this));
