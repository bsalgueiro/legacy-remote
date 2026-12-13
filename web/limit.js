/*
 * Legacy Remote: a view for Logic's Adaptive Limiter.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is the
 * Adaptive Limiter ("AdLimt" in the list of inserts), in place of its tiles. It
 * lays out the settings as Logic's window does (plugui.js): the Input,
 * Reduction and Output meters, then Gain, Out Ceiling and Lookahead as knobs,
 * Remove DC as a button and Input Scale (not in Logic's main view) as a knob.
 * Mackie Control sends no gain reduction: the meters take the selected track's
 * level as the input and work out the rest from the settings (a guide, not a
 * reading).
 *
 * As seen with Logic 11 and extenders (wide layout, 4 settings a unit,
 * 14 characters each, values without units):
 *   "Input Scale" "0.0" | "Gain" "3.0" | "Out Ceiling" "0.0" | (blank)
 *   "Lookahead" "50"    | "Remove DC" "On"
 *
 * ES5 only. Works in the page (window.LR.createLimitView) and in node
 * (require), for the tests.
 */
(function (root) {
  'use strict';


  // The settings the view knows, in the order their knobs come. Ranges are
  // only for the rings (guessed: Logic shows no units or ends on the display).
  var ROLES = [
    { id: 'scale', label: 'Input Scale', re: /^in(put)? ?sc/i, min: -30, max: 12, unit: 'dB' },
    { id: 'gain', label: 'Gain', re: /^gain$/i, min: 0, max: 30, unit: 'dB' },
    { id: 'ceil', label: 'Out Ceiling', re: /^(out ?c|ceil)/i, min: -20, max: 0, unit: 'dB' },
    { id: 'look', label: 'Lookahead', re: /^look/i, min: 0, max: 100, unit: 'ms' },
    { id: 'dc', label: 'Remove DC', re: /^(rem(ove)? ?dc|remdc|dc)/i, sw: true }
  ];

  // Mackie meter levels (0-12) in dB, roughly as Logic sends them (as comp.js).
  var METER_DB = [-Infinity, -60, -50, -40, -30, -20, -14, -10, -8, -6, -4, -2, 0];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // Logic's Adaptive Limiter, by the name Logic gives it: "AdLimt" in the
  // list of inserts, "Adaptive Limiter" over its settings. (Not the plain
  // Limiter, which is another plug-in.)
  function isLimiter(name) {
    return /^ad(apt(ive)?)? ?lim(i?t(er)?)?$/i.test(name || '');
  }

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. Only the Adaptive Limiter has an Out Ceiling with a Gain (the Gain
  // plug-in has a Gain too).
  function looksLikeLimiter(items) {
    var found = match(items || []);
    return !!(found.ceil && (found.gain || found.scale));
  }

  // "-3.0", "-3,0 dB", "50", "50 ms", "On"
  function parseValue(role, text) {
    text = text || '';
    if (role && role.sw) {
      return /^on/i.test(text) ? 1 : /^off/i.test(text) ? 0 : null;
    }
    var m = /([-+]?\d+(?:[.,]\d+)?)/.exec(text);
    return m ? parseFloat(m[1].replace(',', '.')) : null;
  }

  // Which item (from display.readPlugin) is which setting. Returns
  // { scale: item, gain: item, ..., others: [items the view doesn't know] }.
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

  // The level (dB) after Input Scale and Gain, and what leaves the Limiter.
  function levels(input, scale, gain, ceil) {
    var driven = input + scale + gain;
    return { driven: driven, out: Math.min(driven, ceil) };
  }

  // How much the Limiter takes off (dB, 0 or more) at an input level.
  function reduction(input, scale, gain, ceil) {
    if (input === -Infinity || isNaN(input)) {
      return 0;
    }
    return Math.max(0, input + scale + gain - ceil);
  }

  // Logic's value, with its unit: "3.0" -> "3.0 dB", "50" -> "50 ms".
  function tidy(role, text) {
    text = text || '';
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    if (!role || role.sw || !m) {
      return text;
    }
    return m[0] + ' ' + role.unit;
  }

  function meterDb(level) {
    return METER_DB[clamp(Math.round(level), 0, METER_DB.length - 1)];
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

  // Laid out like Logic's window (plugui.js): the Input, Reduction and Output meters
  // on the left; Gain, Out Ceiling and Lookahead, then Remove DC and Input Scale.
  // The meters show the track's level and what the settings would do to it: worked
  // out here, not Logic's own.
  function createLimitView(opts) {
    function at(get) {
      return { scale: get('scale') || 0, gain: get('gain') || 0,
               ceil: get('ceil') === null ? 0 : get('ceil') };
    }
    return window.LR.plugUI.panel(opts, {
      cls: 'pu-limit',
      match: match,
      minH: 220,
      number: function (id, text) {
        return parseValue(roleOf(id), text);
      },
      text: function (id, text) {
        return tidy(roleOf(id), text);
      },
      on: function (id, text) {
        return /^on/i.test(text || '');
      },
      sections: [
        { w: 1.3, meters: true, rows: [[
          { type: 'meter', title: 'Input', lo: -60, hi: 12, every: 12,
            level: function (get, inDb) {
              return inDb === null || inDb === -Infinity ? null : inDb;
            } },
          { type: 'meter', title: 'Reduction', lo: 0, hi: 60, every: 10, fromTop: true,
            level: function (get, inDb) {
              var s = at(get);
              return inDb === null ? null : reduction(inDb, s.scale, s.gain, s.ceil);
            } },
          { type: 'meter', title: 'Output', lo: -60, hi: 0, every: 12,
            level: function (get, inDb) {
              var s = at(get);
              return inDb === null || inDb === -Infinity ? null : levels(inDb, s.scale, s.gain, s.ceil).out;
            },
            marker: function (get) {
              return get('ceil');
            } }
        ]] },
        { w: 1.6, h: [1.7, 0.8], rows: [
          [{ type: 'knob', id: 'gain', label: 'Gain', min: 0, max: 12, lo: '0', hi: '12' },
           { type: 'knob', id: 'ceil', label: 'Out Ceiling', min: -2, max: 0, lo: '-2', hi: '0' },
           { type: 'knob', id: 'look', label: 'Lookahead', min: 20, max: 200, lo: '20', hi: '200' }],
          [{ type: 'toggle', id: 'dc', label: 'Remove DC Offset' },
           { type: 'knob', id: 'scale', label: 'Input Scale', min: -30, max: 12, from: 0, home: 0, step: 0.1 },
           { type: 'gap' }]
        ] }
      ]
    });
  }

  var api = {
    createLimitView: createLimitView,
    isLimiter: isLimiter,
    looksLikeLimiter: looksLikeLimiter,
    parseValue: parseValue,
    match: match,
    levels: levels,
    reduction: reduction,
    tidy: tidy,
    meterDb: meterDb,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.limit = api;
    root.LR.createLimitView = createLimitView;
  }
}(this));
