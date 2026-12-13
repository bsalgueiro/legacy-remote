/*
 * Legacy Remote: a view for Logic's Gain plug-in.
 *
 * Opened from the Plug-ins view (plugins.js) when the open plug-in is Gain, in
 * place of its tiles ("Tiles" shows those). plugins.js reads the settings from
 * Logic's displays (display.readPlugin) and keeps them current; this view finds
 * them by name and lays them out as Logic's window does (plugui.js): a Gain
 * knob, Phase Invert L and R, a Balance knob, Swap L/R and Mono. Dragging a knob
 * turns that setting's V-Pot; a double tap brings it back to 0, a step at a time,
 * watching the value Logic shows (Mackie Control can't set a value directly).
 *
 * As recorded from Logic 11 with extenders (4 settings a unit, 14 characters
 * each): "Gain" "0.0", "Balance" "0.0", "Phase Left" "Norm", "Phase Right"
 * "Norm" | "Swap L/R" "Norm", "Make Mono" "Stereo". The other values (an
 * inverted phase, swapped sides, mono) weren't recorded: anything but "Norm",
 * "Off" or "Stereo" counts as on.
 *
 * ES5 only. Works in the page (window.LR.createGainView) and in node (require),
 * for the tests.
 */
(function (root) {
  'use strict';


  // The settings the view knows. re: Logic's name for it, long (as recorded) or
  // short (one unit; not recorded, so loose). "Gain" alone is also a word in
  // other plug-ins' settings (the Compressor's side chain, the Adaptive
  // Limiter): see looksLikeGain. min/max: the guessed range, widened when Logic
  // shows more; step: the guessed V-Pot step, learnt as the value moves.
  var ROLES = [
    { id: 'gain', label: 'Gain', re: /^gain$/i, min: -50, max: 50, step: 0.5 },
    { id: 'bal', label: 'Balance', re: /^bal/i, min: -100, max: 100, step: 1 },
    { id: 'phl', label: 'Phase Left', short: 'Phase L', re: /^(ph\w*|inv\w*)\s*l/i },
    { id: 'phr', label: 'Phase Right', short: 'Phase R', re: /^(ph\w*|inv\w*)\s*r/i },
    { id: 'swap', label: 'Swap L/R', short: 'Swap L/R', re: /^sw/i },
    { id: 'mono', label: 'Make Mono', short: 'Mono', re: /mono/i }
  ];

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

  // Logic's Gain plug-in, by its name in the insert list or over its settings.
  function isGain(name) {
    return /^gain$/i.test(name || '');
  }

  // Which item (from display.readPlugin) is which setting. Returns
  // { gain: item, bal: item, ..., others: [items the view doesn't know] }.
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

  // Opened on the Mac, the page doesn't know the plug-in's name: its settings
  // tell. Gain and Balance, and two of the phase, swap and mono switches, and
  // not much else.
  function looksLikeGain(items) {
    var found = match(items || []), n = 0;
    if (!found.gain || !found.bal) {
      return false;
    }
    n += found.phl ? 1 : 0;
    n += found.phr ? 1 : 0;
    n += found.swap ? 1 : 0;
    n += found.mono ? 1 : 0;
    return n >= 2 && found.others.length <= 2;
  }

  // "0.0", "-3.5 dB", "+6,0", "-inf"
  function parseValue(text) {
    text = text || '';
    if (/-\s*(inf|∞)/i.test(text)) {
      return -Infinity;
    }
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text);
    return m ? parseFloat(m[0].replace(',', '.')) : null;
  }

  // A switch's value: true (inverted, swapped, mono), false (Norm, Off, Stereo)
  // or null (nothing shown).
  function isOn(text) {
    text = (text || '').replace(/^\s+|\s+$/g, '');
    if (!text || text === '-' || text === '--') {
      return null;
    }
    return !/^(norm|off|st|0$|no)/i.test(text);
  }

  // Make Mono: Stereo, or summed to mono (anything else).
  function isMono(text) {
    return isOn(text);
  }

  // A value as shown: "+3.0 dB", "0.0 dB"; Balance as it comes, with its side.
  function tidy(id, text) {
    var v = parseValue(text);
    if (v === null) {
      return text || '–';
    }
    var m = /[-+]?\d+(?:[.,]\d+)?/.exec(text)[0].replace(/^\+/, '');
    if (id === 'gain') {
      return v === -Infinity ? '-∞ dB' : (v > 0 ? '+' : '') + m + ' dB';
    }
    if (id === 'bal') {
      return v === 0 ? 'C' : (v < 0 ? 'L ' : 'R ') + m.replace(/^-/, '');
    }
    return text;
  }

  // The fader's ends: the guessed range, wider if Logic shows more.
  function range(role, v) {
    var lo = role.min, hi = role.max, unit = role.id === 'gain' ? 10 : 50;
    if (v !== null && isFinite(v)) {
      lo = Math.min(lo, Math.floor(v / unit) * unit);
      hi = Math.max(hi, Math.ceil(v / unit) * unit);
    }
    return { lo: lo, hi: hi };
  }

  // ---------- view ----------

  // Laid out like Logic's window (plugui.js): the Gain knob, Phase Invert L and R,
  // the Balance knob, Swap L/R and Mono. A double tap on a knob takes it back to 0.
  function createGainView(opts) {
    return window.LR.plugUI.panel(opts, {
      cls: 'pu-gain',
      match: match,
      minH: 190,
      number: function (id, text) {
        return parseValue(text);
      },
      text: tidy,
      on: function (id, text) {
        return isOn(text);
      },
      sections: [
        { w: 1.2, rows: [[{ type: 'knob', id: 'gain', label: 'Gain', min: -96, max: 24, from: 0, home: 0,
                            step: 0.5, lo: '-96', hi: '24' }]] },
        { w: 1, rows: [[{ type: 'toggle', id: 'phl', label: 'Phase Invert L' }],
                       [{ type: 'toggle', id: 'phr', label: 'Phase Invert R' }]] },
        { w: 1.2, rows: [[{ type: 'knob', id: 'bal', label: 'Balance', min: -100, max: 100, from: 0, home: 0,
                            step: 1, lo: 'L', hi: 'R' }]] },
        { w: 1, rows: [[{ type: 'toggle', id: 'swap', label: 'Swap L/R' }],
                       [{ type: 'toggle', id: 'mono', label: 'Mono' }]] }
      ]
    });
  }

  var api = {
    createGainView: createGainView,
    isGain: isGain,
    looksLikeGain: looksLikeGain,
    match: match,
    parseValue: parseValue,
    isOn: isOn,
    isMono: isMono,
    tidy: tidy,
    range: range,
    ROLES: ROLES
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.gain = api;
    root.LR.createGainView = createGainView;
  }
}(this));
