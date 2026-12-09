/*
 * Reading Logic's displays.
 *
 * Each Mackie unit has a two-line display, 56 characters a line, 7 per strip:
 * line 1 the track names, line 2 a value (pan, a send's destination or level).
 * Logic also writes things over it that aren't names or values:
 *
 * - while a fader is touched or a knob turned, "Volume", "Pan" or "Send 2
 *   Destination" over that strip, its value nearby, and blanks around it;
 * - a message across the display when a knob starts turning ("Pan/Surround
 *   parameter: Pan", "Send 2 Parameter: Send 2 Destination");
 * - its Send menu while Send is held ("Dest Level Pos Mute CStrip ...");
 * - in Name/Value mode the knobs' names ("Sen2De") instead of their values.
 *
 * The reader turns each frame from Logic into the lines to show on the strips
 * (names and values only) plus what it learnt (a touched fader's level, which
 * send and parameter the knobs are on). It does nothing else: no page, no
 * sending. tools/test_display.js checks it against frames recorded from Logic.
 *
 * ES5 only. Works in the page (window.LR.display) and in node (require).
 */
(function (root) {
  'use strict';

  var PER_UNIT = 8;
  var CELL = 7;
  var HOLD = 1500;   // ms after a fader moved / a knob turned that an overlay is its

  var LEVEL_RE = /([-+]?\d+(?:[.,]\d+)?)\s*dB|(-?(?:inf|\u221e))/i;
  var MESSAGE_RE = / parameter: /i;
  var SEND_MENU_RE = /Dest\s+Level\s+Pos\s+Mute|CStrip|Ds\/Lv/;
  // Name/Value mode: line 2 holds what the knobs control, not values.
  var KNOB_NAME_RE = /^(?:Pan|Volume|Sen\d+[A-Za-z]+)$/;   // "Pan", "Sen2De"
  var SEND_LABEL_RE = /^Send \d+ /;                    // "Send 2 Destination", "Send 2  Bus 4"
  var PARAM_RE = /Send (\d+) (Dest|Lev|Pos|Mut)/i;
  var PARAMS = { dest: 'dest', lev: 'level', pos: 'pos', mut: 'mute' };

  function pad(text, n) {
    text = text || '';
    while (text.length < n) {
      text += ' ';
    }
    return text;
  }

  function trim(text) {
    return (text || '').replace(/^\s+|\s+$/g, '');
  }

  function cell(line, ch) {
    return trim((line || '').substr(ch * CELL, CELL));
  }

  function setCell(line, ch, text) {
    return line.substr(0, ch * CELL) + pad(text, CELL).substr(0, CELL) + line.substr((ch + 1) * CELL);
  }

  // Logic's Send menu is on line 2.
  function isSendMenu(lines) {
    return SEND_MENU_RE.test(lines[1] || '');
  }

  // Name/Value mode: line 2 holds the knobs' names ("Pan", "Sen2De") instead
  // of their values. Two of them, so a value caught mid-change isn't taken for it.
  function showsNames(lines) {
    var count = 0;
    for (var ch = 0; ch < PER_UNIT; ch++) {
      if (KNOB_NAME_RE.test(cell(lines[1], ch))) {
        count++;
      }
    }
    return count >= 2;
  }

  function portsChanged(lines) {
    return /MIDI ports changed/.test(lines[0] || '');
  }

  // Which view Logic's two-character display names: 'volume' (PN), 'send'
  // (S1..S8), 'plugin' (P1..P8, PL), 'eq' (E1..E8, EQ), 'instrument' (I1..I8,
  // IN), or null (also for "S_", "P_"...: see held()).
  function viewOf(assign) {
    var a = assign || '';
    if (a === 'PN') {
      return 'volume';
    }
    if (/^S[1-8]$/.test(a)) {
      return 'send';
    }
    if (/^P[1-8L]$/.test(a)) {
      return 'plugin';
    }
    if (/^E[1-8QL]$/.test(a)) {
      return 'eq';
    }
    if (/^I[1-8N]$/.test(a)) {
      return 'instrument';
    }
    return null;
  }

  // "P_", "S_"...: a view button is held. Not a view: "P_" is shown while
  // Volume (Pan) is held as well as Plug-in, so wait for what comes next.
  function held(assign) {
    return /^._$/.test(assign || '');
  }

  // One setting of every track ("P1": each track's first insert) rather than
  // the selected track's settings.
  function acrossTracks(assign) {
    return /^[PEI][1-8]$/.test(assign || '');
  }

  // With Name/Value off, a one-track view's first line is a header such as
  // 'Track 7 "Lead Vx"   EQs   Page 1/1', and the names are on line 2.
  function showsHeader(lines) {
    return /Page \d+\/\d+/.test(lines[0] || '');
  }

  // The selected track's insert slots: "Ins1Pl".."Ins8Pl" over the knobs and
  // the plug-in in each ("Cha EQ", "--" for an empty slot). Returns
  // [{ ch, slot, name }] for every slot, or null if that isn't on the display.
  function slots(lines) {
    var list = [];
    for (var ch = 0; ch < PER_UNIT; ch++) {
      var m = /^Ins(\d+)Pl$/.exec(cell(lines[0], ch));
      if (m) {
        // Logic puts "*" before a plug-in that is on (Apple's guide says
        // "muted", but every working plug-in shows it).
        var raw = cell(lines[1], ch);
        var name = raw.replace(/^\*/, '');
        list.push({ ch: ch, slot: +m[1], name: name === '--' ? '' : name, on: raw.charAt(0) === '*' });
      }
    }
    return list.length >= 4 ? list : null;
  }

  function isChannelEq(name) {
    return /^Ch(a|annel)? ?EQ$/i.test(name || '');
  }

  // Which send and parameter Logic names: { slot: 2, param: 'dest' } or null.
  function sendParam(line) {
    var m = PARAM_RE.exec(line || '');
    return m ? { slot: +m[1], param: PARAMS[m[2].toLowerCase()] } : null;
  }

  // The level Logic shows for strip ch: in a 14-character field over it and the
  // next strip, or for the last strip over it and the one before.
  function levelAt(line, ch) {
    var last = ch === PER_UNIT - 1;
    var from = last ? (ch - 1) * CELL : Math.max(0, ch * CELL - 1);
    var m = LEVEL_RE.exec(line.substr(from, 2 * CELL + 1));
    // Line 2 can lag behind line 1: a level further right is an older one.
    if (!m || (!last && m.index > ch * CELL - from + 1)) {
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
      var last = Math.floor((m.index + m[0].length - 1) / CELL);
      for (var ch = Math.floor(m.index / CELL); ch <= last; ch++) {
        cells[ch] = true;
      }
    }
    return cells;
  }

  /*
   * opts.now()              -> ms
   * opts.touched(g)         -> is strip g's fader held on this page
   * opts.masterTouched()    -> is the master fader held on this page
   *
   * reader.read(u, lines) -> {
   *   lines:  [name line, value line] to show on unit u's strips,
   *   levels: [{ g: strip number or 'master', level: '-12,0' }] faders moving now
   * }
   */
  function createReader(opts) {
    var clean = [];     // per unit: the last names and values (no overlays)
    var over = [];      // per unit: was an overlay up
    var moved = {};     // strip -> when Logic last moved its fader
    var turned = {};    // strip -> when its knob was last turned here
    var masterAt = 0;

    function recent(t) {
      return opts.now() - (t || 0) < HOLD;
    }

    function faderBusy(g) {
      return opts.touched(g) || recent(moved[g]);
    }

    function masterBusy() {
      return opts.masterTouched() || recent(masterAt);
    }

    // Which strips carry an overlay: 'Volume', 'Pan' or 'Send' per cell.
    function overlays(u, lines, was) {
      var found = [];
      for (var ch = 0; ch < PER_UNIT; ch++) {
        // Logic's label for the fader or knob being moved; a track really called
        // that already had it before.
        var label = cell(lines[0], ch);
        if ((label === 'Volume' || label === 'Pan') && cell(was[0], ch) !== label) {
          found[ch] = label;
        } else if (SEND_LABEL_RE.test(lines[0].substr(ch * CELL)) &&
                   !SEND_LABEL_RE.test(was[0].substr(ch * CELL)) &&
                   recent(turned[u * PER_UNIT + ch])) {
          // Runs over three strips from the knob just turned. (With one track's
          // sends on the knobs "Send 1" is an ordinary name: hence the turn.)
          found[ch] = 'Send';
          ch += 2;
        }
      }
      return found;
    }

    function read(u, lines) {
      lines = [pad(lines[0], 56), pad(lines[1], 56)];
      var was = clean[u] || lines;
      var levels = [];
      var ch;
      // Messages and menus: keep the strips as they were.
      if (clean[u] && (MESSAGE_RE.test(lines[0]) || isSendMenu(lines))) {
        return { lines: was, levels: levels };
      }
      var found = overlays(u, lines, was);
      var any = found.length > 0;
      var wasOver = over[u];
      over[u] = any;
      if (any) {
        // Other strips keep their last real text; a moving fader shows its level.
        var keep = was[1];
        var shown = was[1];
        for (ch = 0; ch < PER_UNIT; ch++) {
          if (found[ch] === 'Send') {
            // Its value ("Output 10", "Bus 4", "-6,0 dB") is under it: shorten it to fit.
            var v = trim(lines[1].substr(ch * CELL, 3 * CELL)).replace(/\s{2,}.*$/, '');
            shown = setCell(shown, ch, v.replace(/^Output /, 'Out ').replace(/ dB$/, 'dB'));
          } else if (found[ch] === 'Pan') {
            // A knob being turned: its new pan value is under it, as usual.
            var p = lines[1].substr(ch * CELL, CELL);
            keep = setCell(keep, ch, p);
            shown = setCell(shown, ch, p);
          } else if (found[ch] === 'Volume') {
            var level = levelAt(lines[1], ch);
            var g = u * PER_UNIT + ch;
            if (!level) {
              continue;
            }
            // The master has no display: Logic uses the first unit's last strip.
            if (u === 0 && ch === PER_UNIT - 1 && masterBusy()) {
              levels.push({ g: 'master', level: level });
            } else if (faderBusy(g)) {
              levels.push({ g: g, level: level });
            }
          }
        }
        clean[u] = [was[0], keep];
        return { lines: [was[0], shown], levels: levels };
      }
      // Just after the faders are let go (or while the master moves) the names
      // come back a moment before the levels under them are cleared.
      var cells = levelCells(lines[1]);
      var masterLeft = u === 0 && masterBusy() && cells[PER_UNIT - 1];
      var line1 = '';
      for (ch = 0; ch < PER_UNIT; ch++) {
        var c = lines[1].substr(ch * CELL, CELL);
        if ((wasOver && cells.length) ||
            (cells[ch] && masterLeft && ch >= PER_UNIT - 2 &&
             !LEVEL_RE.test(was[1].substr(ch * CELL, CELL)))) {
          c = was[1].substr(ch * CELL, CELL);
        }
        line1 += pad(c, CELL);
      }
      clean[u] = [lines[0], line1];
      return { lines: clean[u], levels: levels };
    }

    return {
      read: read,
      faderMoved: function (g) { moved[g] = opts.now(); },
      knobTurned: function (g) { turned[g] = opts.now(); },
      masterMoved: function () { masterAt = opts.now(); },
      reset: function () { clean = []; over = []; }
    };
  }

  var api = {
    CELL: CELL,
    PER_UNIT: PER_UNIT,
    cell: cell,
    isSendMenu: isSendMenu,
    showsNames: showsNames,
    portsChanged: portsChanged,
    sendParam: sendParam,
    viewOf: viewOf,
    acrossTracks: acrossTracks,
    held: held,
    showsHeader: showsHeader,
    slots: slots,
    isChannelEq: isChannelEq,
    createReader: createReader
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.LR = root.LR || {};
    root.LR.display = api;
  }
}(this));
