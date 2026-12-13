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
 * - its alerts ("Do you want to save the changes made to the document...");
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
  // (And the menu of the Track view, which the bridge opens to read the tracks' inputs.)
  var SEND_MENU_RE = /Dest\s+Level\s+Pos\s+Mute|CStrip|Ds\/Lv|TrkFmt|DisplP/;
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

  // An alert's sentence across the strips ("Do you want to save the changes made
  // to..."), with its buttons on line 2. In names the last character is blank.
  function isAlert(lines) {
    var count = 0;
    for (var ch = 0; ch < PER_UNIT; ch++) {
      if (trim((lines[0] || '').charAt(ch * CELL + CELL - 1))) {
        count++;
      }
    }
    return count >= 3 && !/All Sends:/.test(lines[0]);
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

  // The first line of Logic's views of one track's sends ("Sen1In Send 1 Sen1Po
  // Sen1Mu..."): knob names, where the other Send views have the track names.
  function isSendNames(line) {
    var count = 0;
    if (/All Sends:/.test(line || '')) {
      return true;
    }
    for (var ch = 0; ch < PER_UNIT; ch++) {
      var c = cell(line, ch);
      if (!/^(Se(n|nd )?\d+\w*|-)$/.test(c)) {
        return false;
      }
      count += c === '-' ? 0 : 1;
    }
    return count !== 1;
  }

  // A destination as Logic writes it: "Bus 12", "*B 12", "Output 3", "Out 3", "--".
  function busName(text) {
    return trimEnds(text).replace(/^\*/, '').replace(/^B (\d+)$/, 'Bus $1').replace(/^Out (\d+)$/, 'Output $1');
  }

  function trimEnds(text) {
    return text.replace(/^\s+|\s+$/g, '');
  }

  // The destination Logic shows for send ch + 1 in that layout, also while its knob
  // walks through them ("Send 1 Destination" over "Output 11", three cells wide), or
  // null while it blinks or can't be read.
  function sendDestination(lcd, ch) {
    var lines = lcd[0];
    if (lines && new RegExp('Send ' + (ch + 1) + ' (Destination|Instantiate)').test(lines[0])) {
      var wide = lines[1].substr(ch * CELL, 3 * CELL);
      if (!trimEnds(wide)) {              // the last ones have no room to their right
        wide = lines[1].substr((PER_UNIT - 3) * CELL, 3 * CELL);
      }
      var m = /^ *(--|[A-Za-z*][^ ]*( [^ ]+)*)/.exec(wide);
      return m ? busName(m[1]) : null;
    }
    var buses = sendBuses(lcd);
    return buses && buses[ch].bus !== null ? buses[ch].bus || '--' : null;
  }

  // The "All Sends" layout: [{ bus, off }] for sends 1 to 8 (bus '' without one),
  // or null if no display shows them now. Every unit shows the same, and a
  // message or the fader being moved only covers one.
  function sendBuses(lcd) {
    for (var pass = 0; pass < 2; pass++) {
      for (var u = 0; u < lcd.length; u++) {
        var lines = lcd[u];
        if (lines && (pass ? /All Sends:/ : /^(Sen[1-8]\w\w ?){8}$/).test(lines[0])) {
          var list = [];
          for (var ch = 0; ch < PER_UNIT; ch++) {
            var raw = cell(lines[1], ch);
            // "*": off, and shortened to make room for it ("*B 16").
            // Nothing: the blink of a destination waiting for its knob to be pressed.
            var bus = busName(raw);
            list.push({ bus: bus === '--' ? '' : bus || null, off: raw.charAt(0) === '*' });
          }
          return list;
        }
      }
    }
    return null;
  }

  // A level Logic shows at strip ch while its fader moves: "-21.1 dB", or null.
  function sendLevelAt(lines, ch) {
    var m = /^ ?([+-]?\d+[.,]\d) ?dB/.exec((lines ? lines[1] : '').substr(ch * CELL, 10)) ||
      /^ ?([+-]?\d+[.,]\d) ?dB/.exec((lines ? lines[1] : '').substr(Math.max(0, ch * CELL - 1), 10));
    return m ? m[1].replace(',', '.').replace(/^\+0\.0$/, '0.0') + ' dB' : null;
  }

  function portsChanged(lines) {
    return /MIDI ports changed/.test(lines[0] || '');
  }

  // Which view Logic's two-character display names: 'volume' (PN), 'send'
  // (S1..S8), 'trackSends' (DL: every send of one track), 'plugin' (P1..P8, PL, and PM while Shift is held), 'eq' (E1..E8, EQ), 'instrument' (I1..I8,
  // IN), or null (also for "S_", "P_"...: see held()).
  function viewOf(assign) {
    var a = assign || '';
    if (a === 'PN') {
      return 'volume';
    }
    if (/^S[1-8]$/.test(a)) {
      return 'send';
    }
    if (a === 'DL') {
      return 'trackSends';
    }
    if (/^P[1-8LM]$/.test(a)) {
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

  // A number: one setting of every track ("P1": each track's first insert), or,
  // for plug-ins, also the open plug-in's slot: see readPlugin().
  function acrossTracks(assign) {
    return /^[PEI][1-8]$/.test(assign || '');
  }

  // With Name/Value off, a one-track view's first line is a header such as
  // 'Track 7 "Lead Vx"   EQs   Page 1/1', and the names are on line 2. A long
  // one is cut short: 'Track 12 "EZDrummer 3" Ins.1 "Channel EQ (s/s)" Page 1/'.
  function showsHeader(lines) {
    return /^Track \d+ "|Page \d+\//.test(lines[0] || '');
  }

  // The selected track's insert slots: "Ins1Pl".."Ins8Pl" over the knobs and
  // the plug-in in each ("Cha EQ", "--" for an empty slot). Returns
  // [{ ch, slot, name }] for every slot, or null if that isn't on the display.
  function slots(lines) {
    var list = [];
    for (var ch = 0; ch < PER_UNIT; ch++) {
      var m = /^Ins(\d+)Pl$/.exec(cell(lines[0], ch));
      if (m) {
        // Logic puts "*" before a plug-in that is bypassed (off).
        var raw = cell(lines[1], ch);
        var name = raw.replace(/^\*/, '');
        list.push({ ch: ch, slot: +m[1], name: name === '--' ? '' : name, on: !!raw && raw.charAt(0) !== '*' && name !== '--' });
      }
    }
    return list.length === PER_UNIT ? list : null;
  }

  // "Ins1Pl Select Ins3Pl ...", "-      -      Select -      ...": Logic's message on
  // selecting a track, in the cell over it, the rest the list or "-".
  function selectMessage(line) {
    var seen = false, ch, c;
    for (ch = 0; ch < PER_UNIT; ch++) {
      c = cell(line, ch);
      if (c === 'Select') {
        seen = true;
      } else if (c && c !== '-' && c !== 'Solo' && !/^Ins\d+Pl$/.test(c)) {
        return false;
      }
    }
    return seen;
  }

  function blank(line) {
    return !trim((line || '').replace(/-/g, ' '));
  }

  // Opening a plug-in with Name/Value on, Logic can put the first unit's values
  // on every unit (until Name/Value is pressed twice).
  function repeatsValues(lcd) {
    return !!lcd[0] && !!lcd[1] && !blank(lcd[0][1]) && lcd[0][1] === lcd[1][1];
  }

  // Text that goes on from the cell before into cell ch, with no space between.
  function runsOn(line, ch) {
    var at = ch * CELL;
    line = line || '';
    return at > 0 && /\S/.test(line.charAt(at - 1)) && /\S/.test(line.charAt(at));
  }

  // One unit's knobs with a name: [{ ch, label, value }]. With few parameters
  // Logic gives each one two knobs, and its name and value 14 characters.
  // A wide value can run a character into the next cell ("Bandpass" under the
  // Noise Gate's "Characterstcs"): then the name runs on into it as well, which a
  // short name (6 characters and a space) never does.
  function knobs(lines, namesOnly) {
    var list = [], wide = !namesOnly && !blank(lines[1]), ch, n, label, long = false;
    for (ch = 1; ch < PER_UNIT; ch += 2) {
      wide = wide && (!cell(lines[1], ch) || (runsOn(lines[1], ch) && runsOn(lines[0], ch)));
    }
    // A long name, two cells wide, breaking just at the cells' edge ("Circuit Type" over
    // "Vintage Opto"): it fills the cell, a space, then goes on. A short name fills its
    // cell too ("ThreshoRatio"), but none starts with a space.
    for (ch = 0; ch < PER_UNIT; ch += 2) {
      long = long || /^\S \S/.test((lines[0] || '').substr(ch * CELL + CELL - 1, 3));
    }
    wide = wide || (long && !namesOnly && !blank(lines[1]));
    n = wide ? 2 : 1;
    for (ch = 0; ch < PER_UNIT; ch += n) {
      label = trim((namesOnly ? lines[1] : lines[0]).substr(ch * CELL, n * CELL));
      if (label && label !== '-') {
        list.push({ ch: ch, cells: n, label: label,
                    value: namesOnly ? '' : trim(lines[1].substr(ch * CELL, n * CELL)) });
      }
    }
    return list;
  }

  /*
   * What the displays hold in the Plug-in, EQ and Instrument views.
   * assign: Logic's two characters. "P1" is every track's first insert, but also
   * the plug-in open in slot 1. known: the names line of every track's view, if
   * it was seen (it tells them apart); guess: also go by how the display looks.
   * Returns { kind, items, plugin }, kind being
   *   'wait'     nothing to show, or a message of Logic's is over the display
   *   'across'   one setting of every track
   *   'list'     the selected track's inserts: items are slots()
   *   'settings' a plug-in's settings: items [{ u, ch, cells, label, value }]
   *   'names'    the same without values (Name/Value is off)
   *   'repeated' the same, but only the first unit's values can be trusted
   */
  function readPlugin(lcd, assign, known, guess) {
    var empty = true, k;
    for (k = 0; k < lcd.length; k++) {
      empty = empty && (!lcd[k] || (blank(lcd[k][0]) && blank(lcd[k][1])));
    }
    if (!lcd[0] || empty) {
      return { kind: 'wait', items: [] };
    }
    var header = showsHeader(lcd[0]);
    var found = header ? null : slots(lcd[0]);
    if (found) {
      return { kind: 'list', items: found };
    }
    // Part of the list under a message ("Insert 1 Instantiate Ins4Pl Ins5Pl ...").
    if (/Ins\dPl Ins\dPl/.test(lcd[0][0])) {
      return { kind: 'wait', items: [] };
    }
    // Logic's message on selecting a track, over the list or a blank display, for two
    // seconds: "Select" (and "Solo") over the track's long name. Not a plug-in's settings.
    if (selectMessage(lcd[0][0])) {
      return { kind: 'wait', items: [] };
    }
    var repeated = !header && repeatsValues(lcd);
    var u, i, inserts = 0;
    if (acrossTracks(assign) && !header) {
      if (assign.charAt(0) !== 'P') {
        return { kind: 'across', items: [] };
      }
      for (u = 0; u < lcd.length && !(repeated && u); u++) {
        for (i = 0; lcd[u] && i < PER_UNIT; i++) {
          if (/^(--|\*.+|Ins\dPl)$/.test(cell(lcd[u][1], i))) {
            inserts++;
          }
        }
      }
      if (known ? lcd[0][0] === known || (guess && inserts) : guess) {
        return { kind: 'across', items: [] };
      }
    }
    var list = [];
    for (u = 0; u < lcd.length && !(repeated && u); u++) {
      var unit = lcd[u] ? knobs(lcd[u], header) : [];
      for (i = 0; i < unit.length; i++) {
        unit[i].u = u;
        list.push(unit[i]);
      }
    }
    var name = /Ins\.\d+ "([^"]+?)(?: \([^()"]*\))?"/.exec(lcd[0][0]);
    return { kind: header ? 'names' : repeated ? 'repeated' : 'settings', items: list,
             plugin: header && name ? name[1] : '' };
  }

  // The names of the insert list ("Ins1Pl" "Ins2Pl" ...), not a plug-in's settings.
  function isInsertNames(items) {
    return items.length > 0 && /^Ins\dPl$/.test(items[0].label);
  }

  // The value of a setting while its knob turns: Logic writes the long name over
  // the names around it ("Peak 3 Frequency"), and the value stays over the knob.
  // On the last strip it may start in the cell before.
  function liveValue(line, item) {
    var start = item.ch * CELL, end = (item.ch + item.cells) * CELL;
    while (item.ch === PER_UNIT - 1 && start > 0 && line.charAt(start - 1) !== ' ') {
      start--;
    }
    return trim(line.substr(start, end - start));
  }

  function isChannelEq(name) {
    return /^Ch(a|annel)? ?EQ$/i.test(name || '');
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
      if (clean[u] && (MESSAGE_RE.test(lines[0]) || isSendMenu(lines) || isAlert(lines))) {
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
    isAlert: isAlert,
    showsNames: showsNames,
    portsChanged: portsChanged,
    isSendNames: isSendNames,
    sendBuses: sendBuses,
    sendLevelAt: sendLevelAt,
    sendDestination: sendDestination,
    viewOf: viewOf,
    acrossTracks: acrossTracks,
    held: held,
    showsHeader: showsHeader,
    slots: slots,
    readPlugin: readPlugin,
    isInsertNames: isInsertNames,
    liveValue: liveValue,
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
