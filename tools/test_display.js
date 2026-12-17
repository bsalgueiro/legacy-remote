// Checks web/display.js against frames recorded from Logic (bridge --debug logs).
// Run: node tools/test_display.js
'use strict';

var assert = require('assert');
var path = require('path');
var display = require(path.join(__dirname, '..', 'web', 'display.js'));
var comp = require(path.join(__dirname, '..', 'web', 'comp.js'));
var gate = require(path.join(__dirname, '..', 'web', 'gate.js'));
var deess = require(path.join(__dirname, '..', 'web', 'deess.js'));
var limit = require(path.join(__dirname, '..', 'web', 'limit.js'));
var gain = require(path.join(__dirname, '..', 'web', 'gain.js'));
var timeline = require(path.join(__dirname, '..', 'web', 'timeline.js'));

var clock = 0;
var touched = {};
function reader() {
  touched = {};
  return display.createReader({
    now: function () { return clock; },
    touched: function (g) { return !!touched[g]; },
    masterTouched: function () { return !!touched.master; }
  });
}

var tests = [];
function test(name, fn) {
  tests.push([name, fn]);
}

// Unit 1 in Logic's Send view, Dest: tracks without a send show "--".
var NAMES1 = 'DMB41- RefrnT DRUMSP EZDrm3 SamplP KICK S SNARES OH BUS ';
var DESTS1 = '--     --            --     --     --     --     --     ';
var MENU = '                                                        ';
var MENU2 = 'Dest   Level  Pos    Mute   CStrip CStr2  Ds/LvM Ds/LvC ';

test('the Send menu leaves the strips as they were', function () {
  var r = reader();
  r.read(1, [NAMES1, DESTS1]);
  assert.deepStrictEqual(r.read(1, [MENU, MENU2]).lines, [NAMES1, DESTS1]);
  assert.ok(display.isSendMenu([MENU, MENU2]));
  assert.ok(!display.isSendMenu([NAMES1, DESTS1]));
});

test('a parameter message leaves the strips as they were', function () {
  var r = reader();
  r.read(0, ['Click  Guia   DMB41- DMB41- DMB41- DMB41- DMB41- DMB41- ', DESTS1]);
  var out = r.read(0, ['Send 2 Parameter: Send 2 Destination      DMB41- DMB41- ', DESTS1]);
  assert.strictEqual(out.lines[0], 'Click  Guia   DMB41- DMB41- DMB41- DMB41- DMB41- DMB41- ');
});

test('a send knob turned here: its value on its strip, the names kept', function () {
  var r = reader();
  r.read(1, [NAMES1, DESTS1]);
  r.knobTurned(11);
  var out = r.read(1, ['DMB41- RefrnT DRUMSP Send 2 Destination   SNARES OH BUS ',
                       '--     --            Output 5             --     --     ']);
  assert.strictEqual(out.lines[0], NAMES1);
  assert.strictEqual(display.cell(out.lines[1], 3), 'Out 5');
  out = r.read(1, ['DMB41- RefrnT DRUMSP Send 2  Output 1     SNARES OH BUS ',
                   '                     -26,3 dB                           ']);
  assert.strictEqual(out.lines[0], NAMES1);
  assert.strictEqual(display.cell(out.lines[1], 3), '-26,3dB');
});

test('"Send 1" as a name (one track on the knobs) is left alone', function () {
  var r = reader();
  var lines = ['Send 1 Send 2 Send 3                                    ', DESTS1];
  r.read(0, lines);
  assert.deepStrictEqual(r.read(0, lines).lines, lines);
});

test('Name/Value mode is recognised', function () {
  assert.ok(display.showsNames([NAMES1, 'Sen2De Sen2De -      Sen2De Sen2De Sen2De Sen2De Sen2De ']));
  assert.ok(display.showsNames([NAMES1, 'Pan    Pan    -      Pan    Pan    Pan    Pan    Pan    ']));
  assert.ok(!display.showsNames([NAMES1, DESTS1]));
  assert.ok(!display.showsNames([NAMES1, '-      -      -      Send 1 -      -      -      -      ']));
  assert.ok(!display.showsNames([NAMES1, '-12,0dB Bus 16 *B 29                                   ']));
});

var NAMES2 = 'DRM UM DIGITA PL P S DRUMS  SUM 1  INSTRU VOCALS SC K   ';
var PANS2 = '  0    +12    -20    0      0      0      0      0      ';

test('a touched fader: its level, the other strips kept', function () {
  var r = reader();
  r.read(2, [NAMES2, PANS2]);
  touched[16] = true;
  var out = r.read(2, ['Volume        PL P S DRUMS  SUM 1  INSTRU VOCALS SC K   ',
                       '-12,0 dB                                                ']);
  assert.deepStrictEqual(out.lines, [NAMES2, PANS2]);
  assert.deepStrictEqual(out.levels, [{ g: 16, level: '-12,0' }]);
  // Let go: the names come back a moment before the level is cleared.
  touched[16] = false;
  out = r.read(2, [NAMES2, '-12,0 dB                                                ']);
  assert.deepStrictEqual(out.lines, [NAMES2, PANS2]);
  out = r.read(2, [NAMES2, PANS2]);
  assert.deepStrictEqual(out.lines, [NAMES2, PANS2]);
});

test('a fader moved elsewhere shows no level here', function () {
  var r = reader();
  r.read(2, [NAMES2, PANS2]);
  var out = r.read(2, ['Volume        PL P S DRUMS  SUM 1  INSTRU VOCALS SC K   ',
                       '-12,0 dB                                                ']);
  assert.deepStrictEqual(out.levels, []);
  assert.deepStrictEqual(out.lines, [NAMES2, PANS2]);
});

test('a turned pan knob shows its new value', function () {
  var r = reader();
  r.read(2, [NAMES2, PANS2]);
  var out = r.read(2, ['Pan           PL P S DRUMS  SUM 1  INSTRU VOCALS SC K   ',
                       ' +30                                                    ']);
  assert.strictEqual(out.lines[0], NAMES2);
  assert.strictEqual(display.cell(out.lines[1], 0), '+30');
  assert.strictEqual(display.cell(out.lines[1], 1), '+12');
});

test("Logic's MIDI ports notice is recognised", function () {
  assert.ok(display.portsChanged(['Number of MIDI ports changed Now 15 inputs are availabl ', '']));
  assert.ok(!display.portsChanged([NAMES1, DESTS1]));
});

test("Logic's views from its two-character display", function () {
  assert.strictEqual(display.viewOf('PN'), 'volume');
  assert.strictEqual(display.viewOf('S3'), 'send');
  assert.strictEqual(display.viewOf('P1'), 'plugin');
  assert.strictEqual(display.viewOf('PL'), 'plugin');
  assert.strictEqual(display.viewOf('PM'), 'plugin');   // Shift held in the list
  assert.strictEqual(display.viewOf('EQ'), 'eq');
  assert.strictEqual(display.viewOf('IN'), 'instrument');
  assert.strictEqual(display.viewOf('TR'), null);
  // While Volume is held Logic shows "P_" (Pan), not the Plug-in view.
  assert.strictEqual(display.viewOf('P_'), null);
  assert.ok(display.held('P_') && display.held('S_') && !display.held('PL') && !display.held('PN'));
  assert.ok(display.acrossTracks('P1') && display.acrossTracks('E1'));
  assert.ok(!display.acrossTracks('PL') && !display.acrossTracks('EQ') && !display.acrossTracks('S1'));
});

test("the selected track's insert slots", function () {
  var list = display.slots(['Ins1Pl Ins2Pl Ins3Pl Ins4Pl Ins5Pl Ins6Pl Ins7Pl Ins8Pl ',
                            '*Ch EQ Compr  --     --     --     --     --     --     ']);
  assert.strictEqual(list.length, 8);
  assert.deepStrictEqual(list[0], { ch: 0, slot: 1, name: 'Ch EQ', on: false }   /* "*": bypassed */);
  assert.deepStrictEqual(list[1], { ch: 1, slot: 2, name: 'Compr', on: true });
  assert.deepStrictEqual(list[2], { ch: 2, slot: 3, name: '', on: false });
  assert.ok(display.isChannelEq(list[0].name));
  assert.ok(display.isChannelEq('Ch EQ'));
  assert.ok(!display.isChannelEq('H-Com'));
  assert.strictEqual(display.slots([NAMES1, DESTS1]), null);
});

// A plug-in opened from the list with Name/Value on: Logic shows its slot ("P1"),
// and the first unit's values on every unit.
var HCOMP = [
  ['ThreshoRatio  Mix    Attack Punch  Rel    Sync   Analog ', '-18.0  3.00   100.0  7.00ms 1.0    100 ms ms     Mod2   '],
  ['Punch         Release       Sync          Analog Analog ', '-18.0  3.00   100.0  7.00ms 1.0    100 ms ms     Mod2   '],
  ['Output        Limiter       Meter Select  ReleaseBPM    ', '-18.0  3.00   100.0  7.00ms 1.0    100 ms ms     Mod2   ']];

test('an opened plug-in ("P1") is its settings, not every track', function () {
  var r = display.readPlugin(HCOMP, 'P1', lcdAcross[0][0], false);
  assert.strictEqual(r.kind, 'repeated');
  assert.strictEqual(r.items.length, 8);
  assert.deepStrictEqual(r.items[0], { ch: 0, cells: 1, label: 'Thresho', value: '-18.0', u: 0 });
  assert.strictEqual(r.items[3].value, '7.00ms');
});

test('"P1" with inserts under the names is every track', function () {
  var lcd = lcdAcross;
  assert.strictEqual(display.readPlugin(lcd, 'P1', lcd[0][0], false).kind, 'across');
  assert.strictEqual(display.readPlugin(lcd, 'P1', '', true).kind, 'across');
  // Its names moved along since: by its looks, but only when asked to guess.
  assert.strictEqual(display.readPlugin(lcd, 'P1', NAMES1, true).kind, 'across');
});

// A page just loaded in the Plug-in view (plugins.js readNow): the track names from the
// Volume view tell every track's plug-ins ("P5") from a plug-in open in slot 5.
test('a page just loaded tells "P5" apart by the track names from Volume', function () {
  var names = 'Kick   Snare  OH     Bass   Keys   Piano  Lead V BV     ';
  var across = [[names, 'DeEss2 Gain   NoiGat Comprs Cha EQ AdLimt DeEss2 Gain   ']];
  assert.strictEqual(display.readPlugin(across, 'P5', names, false).kind, 'across');
  assert.strictEqual(display.readPlugin(DEESS_WIDE, 'P5', names, false).kind, 'settings');
});

var lcdAcross = [['Click  Guia   DMB41- DMB41- DMB41- DMB41- DMB41- DMB41- ', '--     --     --     --     --     --     --     --     '],
             ['DMB41- RefrnT DRUMSP EZDrm3 SamplP KICK S SNARES OH BUS ', '--     *Gain         Cha EQ --     --     *H-Com *Ch EQ ']];

// One track's sends, recorded from Logic ("DL", and "SE" for the other layouts).
test("one track's sends are read from Logic's All Sends layout", function () {
  var names = 'Sen1In Sen2In Sen3In Sen4In Sen5In Sen6In Sen7In Sen8In ';
  var buses = 'Bus 33 Bus 34 *B 35  Bus 36 --     --     --     --     ';
  var message = 'Sen1In All Sends: Destination on VPots, Level on Faders ';
  assert.strictEqual(display.viewOf('DL'), 'trackSends');
  [[[names, buses]], [[message, buses], [names, buses]], [[message, buses]]].forEach(function (lcd) {
    var list = display.sendBuses(lcd);
    assert.deepStrictEqual(list.map(function (s) { return s.bus; }),
      ['Bus 33', 'Bus 34', 'Bus 35', 'Bus 36', '', '', '', '']);
    assert.strictEqual(list[2].off, true);
    assert.strictEqual(list[0].off, false);
  });
  assert.strictEqual(display.sendBuses([lcdAcross[0]]), null);
});

test("the knob names of one track's sends aren't taken for track names", function () {
  ['Sen1In Sen2In Sen3In Sen4In Sen5In Sen6In Sen7In Sen8In ',
   'Sen1In Send 1 Sen1Po Sen1Mu Sen2In Send 2 Sen2Po Sen2Mu ',
   'Sen9In -      -      -      Sen10I -      -      -      ',
   '-      -      -      -      -      -      -      -      ',
   'Sen1In All Sends: Destination on VPots, Level on Faders '].forEach(function (line) {
    assert.strictEqual(display.isSendNames(line), true, line);
  });
  ['Click  Guia   RefrnT DRUMSP EZDrm3 SamplP KICK S SNARES ', new Array(57).join(' '),
   'Send A Send B Vox    Gtr    Bass   Keys   Pad    Drums  '].forEach(function (line) {
    assert.strictEqual(display.isSendNames(line), false, line);
  });
});

test("where one track's send goes, also while its knob walks through the buses", function () {
  var names = 'Sen1In Sen2In Sen3In Sen4In Sen5In Sen6In Sen7In Sen8In ';
  function at(line1, line2, ch) {
    return display.sendDestination([[line1, line2]], ch);
  }
  var buses = 'Bus 33 *B 34  Out 3  Bus 120--     --            --     ';
  assert.deepStrictEqual([0, 1, 2, 3, 4, 6].map(function (ch) { return at(names, buses, ch); }),
    ['Bus 33', 'Bus 34', 'Output 3', 'Bus 120', '--', null]);
  // Recorded from Logic, in its other one-track view:
  assert.strictEqual(at('Send 1 Destination   -      Sen2In -      -      -      ',
    'Output 11                   --                          ', 0), 'Output 11');
  assert.strictEqual(at('Sen1In Sen2In Sen3In Send 4 Destination   Sen7In Sen8In ',
    'Bus 33 Bus 34 Bus 35 --                   --     --     ', 3), '--');
  assert.strictEqual(at('Sen1In Sen2In Sen3In Sen4In Sen5In Send 8 Destination   ',
    'Bus 33 Bus 34 Bus 35 Bus 36 --     Bus 5                ', 7), 'Bus 5');
  // Another send's message says nothing about this one.
  assert.strictEqual(at('Send 1 Destination   -      Sen2In -      -      -      ',
    'Output 11                   --                          ', 1), null);
});

test("the Track view's menu and message leave the names as they were", function () {
  var r = reader();
  var names = 'Click  Guia   RefrnT DRUMSP EZDrm3 SamplP KICK S SNARES ';
  r.read(0, [names, '']);
  [[new Array(57).join(' '), 'Volume Pan    TrkFmt Input  Output Auto   DisplP Setup  '],
   ['Click  Guia   RefrnT Channel Strip parameter: -  SNARES ', '       --     --                   Bus 2  Bus 28 Bus 27 ']
  ].forEach(function (lines) {
    assert.strictEqual(r.read(0, lines).lines[0], names);
  });
});

test('a level Logic shows while a fader moves', function () {
  var line = 'Bus 33 -21,1 dB      Bus 36 --     --     --     --     ';
  assert.strictEqual(display.sendLevelAt(['', line], 1), '-21.1 dB');
  assert.strictEqual(display.sendLevelAt(['', line], 3), null);
});

test('"--" as a value doesn\'t make a plug-in the track list', function () {
  var r = display.readPlugin([['Dry    Wet    PreDly Length Size   LoShel HiShel FltOff ',
                               '0.0 dB -6.0dB 0 ms   100%   1.0    --     --     --     ']], 'P3', lcdAcross[0][0], false);
  assert.strictEqual(r.kind, 'settings');
  assert.strictEqual(r.items[7].value, '--');
});

test("a plug-in's names under a header cut short", function () {
  var r = display.readPlugin([
    ['Track 12 "EZDrummer 3" Ins.1 "Channel EQ (s/s)" Page 1/ ', 'LoCutS LoShGa Pea1Ga Pea2Ga Pea3Ga Pea4Ga HiShGa HiCutS '],
    ['Track 12 "EZDrummer 3" Ins.1 "Channel EQ (s/s)" Page 1/ ', 'G-QCou MasGai -      -      -      -      -      -      ']], 'P1', '', true);
  assert.strictEqual(r.kind, 'names');
  assert.strictEqual(r.plugin, 'Channel EQ');
  assert.strictEqual(r.items.length, 10);
  assert.strictEqual(r.items[9].label, 'MasGai');
});

test("Logic's message over the list is waited out", function () {
  assert.strictEqual(display.readPlugin([['Insert 1 Instantiate Ins4Pl Ins5Pl Ins6Pl Ins7Pl Ins8Pl ',
    '*H-Com --     --     --     --     --     --     --     ']], 'PL', '', false).kind, 'wait');
});

test('a setting with two knobs', function () {
  var r = display.readPlugin([['Punch         Release       Meter Select  ReleaseBPM    ',
                               '1.0           100 ms        Input         120.0         ']], 'P3', NAMES1, false);
  assert.strictEqual(r.kind, 'settings');
  assert.deepStrictEqual(r.items.map(function (i) { return [i.ch, i.label, i.value]; }),
    [[0, 'Punch', '1.0'], [2, 'Release', '100 ms'], [4, 'Meter Select', 'Input'], [6, 'ReleaseBPM', '120.0']]);
});

test('the value of a knob being turned', function () {
  var line = '20.0Hz 240 Hz 100 Hz 250 Hz 1360 Hz              20000  ';
  assert.strictEqual(display.liveValue(line, { ch: 4, cells: 1 }), '1360 Hz');
  assert.strictEqual(display.liveValue('0.71   0.80   0.60   0.30   1.50                 1.20   ', { ch: 7, cells: 1 }), '1.20');
  assert.strictEqual(display.liveValue('                                                 400 Hz '.replace('     400', '   18400'), { ch: 7, cells: 1 }), '18400 Hz');
});

test('Name/Value off in a one-track view: a header on line 1', function () {
  assert.ok(display.showsHeader(['Track 7 "Lead Vx"                EQs           Page 1/1 ',
                                 'LoCutF LoCutS LoCutQ LCO/Of LoShF  LoShGa LoShQ  LSO/Of ']));
  assert.ok(!display.showsHeader(['LoCutF LoCutS LoCutQ LCO/Of LoShF  LoShGa LoShQ  LSO/Of ',
                                  '20.0Hz 12     0.71   Off    75.0Hz 0.0 dB 1.00   On     ']));
});

test("an alert isn't track names", function () {
  // As recorded: closing a project with changes. Its buttons are over the last knobs.
  var alert = ['Do you want to save the changes made to the document "B ',
               '                                   Save   Don\'tS Cancel '];
  var r = display.createReader({ now: function () { return clock; },
    touched: function () { return false; }, masterTouched: function () { return false; } });
  var zeros = '0      0      0      0      0      0      0      0      ';
  r.read(0, [NAMES1, zeros]);
  assert.deepStrictEqual(r.read(0, alert).lines, [NAMES1, zeros]);
  assert.deepStrictEqual(r.read(0, ['', '']).lines[0].trim(), '');   // closed
  assert.ok(display.isAlert(alert));
  assert.ok(!display.isAlert([NAMES1, zeros]));
});

// The Compressor view (comp.js), with frames recorded from Logic 11. With extenders: 4
// settings a unit, long names, values without units. With one unit (or on every unit
// after opening it with Name/Value on): the first 8, short names, some units.
var COMP_WIDE = [
  ['Circuit Type  Threshold     Ratio         Attack        ',
   'Vintage FET   -14.0         2.2:1         5.5           '],
  ['Release       Auto Release  Make Up       Auto Gain     ',
   '150.0         Off           8.5           Off           '],
  ['Knee          Peak/RMS      Limiter On    Limiter Thrs  ',
   '0.5           Peak          On            -0.4          '],
  ['Distortion    Mix           SidChinDetcto State         ',
   'Soft          100.0         Max           Off           '],
  ['Mode          Frequency     Q             Gain          ',
   'LP            7040.0        1.00          0.0           '],
  ['-             -             -             -             ',
   '                                                        ']
];
var COMP_SHORT = ['CirTyp Thrs   Ratio  Attack Rel    AutRel MakeUp AutGai ',
                  'VintgT -14.0  2.2:1  5.5 ms 150.0  Off    8.5 dB Off    '];

test('the Circuit Type is read whole, even where it breaks at the cells\u2019 edge', function () {
  ['Platinum Digital', 'Studio VCA', 'Studio FET', 'Classic VCA', 'Vintage VCA', 'Vintage FET',
   'Vintage Opto'].forEach(function (name, i) {
    var lcd = COMP_WIDE.slice();
    lcd[0] = [COMP_WIDE[0][0], (name + '              ').slice(0, 14) + COMP_WIDE[0][1].slice(14)];
    var found = comp.match(display.readPlugin(lcd, 'P2', '', false).items);
    assert.strictEqual(found.circuit.value, name.slice(0, 14));   // as Logic cuts it
    assert.strictEqual(comp.circuitIndex(found.circuit.value), i);
    assert.strictEqual(found.thr.value, '-14.0');
  });
  // the short names (one unit)
  assert.strictEqual(comp.circuitIndex('VintgT'), 5);
  assert.strictEqual(comp.circuitIndex('StdVCA'), 1);
  assert.strictEqual(comp.circuitIndex('VntOpt'), 6);
  assert.strictEqual(comp.circuitIndex('Off'), -1);
});

// Recorded from Logic 11: selecting a track shows "Select" over its long name for two
// seconds, over the list or a blank display. Not a plug-in's settings.
test('Logic\u2019s "Select" message is waited out, not read as settings', function () {
  var blankLine = '-      -      -      -      -      -      -      -       ';
  var frames = [
    ['Select -      -      -      -      -      -      -       ', 'Dave Matthews Band - Rapunzel                           '],
    ['-      -      Select -      -      -      -      -       ', '              Master                                    '],
    ['Ins1Pl Select Ins3Pl Ins4Pl Ins5Pl Ins6Pl Ins7Pl Ins8Pl ', '--     Stereo Out    --     --     --     --     --     '],
    ['Ins1Pl Select Solo          Ins5Pl Ins6Pl Ins7Pl Ins8Pl ', '--     Stereo Soloed        --     --     --     --     '],
    ['Select Ins2Pl Ins3Pl Ins4Pl Ins5Pl Ins6Pl Ins7Pl Ins8Pl ', 'Dave Matthews Band - Rapunzel      --     --     --     ']
  ];
  frames.forEach(function (f) {
    assert.strictEqual(display.readPlugin([f, [blankLine, '']], 'PL', '', true).kind, 'wait');
  });
  // a plug-in's settings may still have a "Select" in a longer name
  assert.notStrictEqual(display.readPlugin(HCOMP, 'P1', lcdAcross[0][0], false).kind, 'wait');
  // the short Circuit Type with one unit, as recorded
  assert.strictEqual(comp.circuitIndex('PltDig'), 0);
});

test('the Compressor is found by its name, in the list or the header', function () {
  assert.ok(comp.isCompressor('Comprs'));
  assert.ok(comp.isCompressor('Compressor'));
  assert.ok(!comp.isCompressor('Ch EQ'));
  assert.ok(!comp.isCompressor('Compander'));
});

test('the Compressor\u2019s settings are matched by their long names', function () {
  var items = display.readPlugin(COMP_WIDE, 'P2', '', false).items;
  var found = comp.match(items);
  assert.strictEqual(found.thr.value, '-14.0');
  assert.strictEqual(found.thr.ch, 2);
  assert.strictEqual(found.ratio.value, '2.2:1');
  assert.strictEqual(found.att.value, '5.5');
  assert.strictEqual(found.rel.value, '150.0');
  assert.strictEqual(found.make.label, 'Make Up');
  assert.strictEqual(found.make.u, 1);
  assert.strictEqual(found.knee.value, '0.5');
  assert.strictEqual(found.mix.value, '100.0');
  // Not Make Up: the side chain filter's gain. Not the threshold: the limiter's.
  assert.ok(found.others.some(function (it) { return it.label === 'Gain'; }));
  assert.strictEqual(found.limThr.value, '-0.4');
  assert.ok(found.circuit);
  assert.strictEqual(found.autoRel.u, 1);
  assert.strictEqual(found.autoGain.u, 1);
  assert.strictEqual(found.limOn.value, 'On');
  assert.strictEqual(found.dist.value, 'Soft');
  assert.ok(comp.looksLikeCompressor(items));
});

test('the Compressor\u2019s settings are matched by their short names', function () {
  var items = display.readPlugin([COMP_SHORT], 'P2', '', false).items;
  var found = comp.match(items);
  assert.strictEqual(found.thr.label, 'Thrs');
  assert.strictEqual(found.rel.label, 'Rel');
  assert.strictEqual(found.make.value, '8.5 dB');
  assert.ok(comp.looksLikeCompressor(items));
  // The Channel EQ's settings are not a Compressor's.
  assert.ok(!comp.looksLikeCompressor(display.readPlugin([['LoCutF LoShF  Peak1F ', '20.0Hz 75.0Hz 100Hz  ']],
                                                         'P1', '', false).items));
});

test('Compressor values are read and tidied', function () {
  var R = {};
  comp.ROLES.forEach(function (r) { R[r.id] = r; });
  assert.strictEqual(comp.parseValue(R.thr, '-20.0 d'), -20);
  assert.strictEqual(comp.parseValue(R.thr, '-8,1 dB'), -8.1);
  assert.strictEqual(comp.parseValue(R.ratio, '4.0:1'), 4);
  assert.strictEqual(comp.parseValue(R.ratio, 'Inf:1'), Infinity);
  assert.strictEqual(comp.parseValue(R.rel, '1.20 s'), 1200);
  assert.strictEqual(comp.parseValue(R.att, '15.0ms'), 15);
  assert.strictEqual(comp.parseValue(R.mix, '--'), null);
  assert.strictEqual(comp.tidy(R.thr, '-20.0 d'), '-20.0 dB');
  assert.strictEqual(comp.tidy(R.thr, '-14.0'), '-14.0 dB');
  assert.strictEqual(comp.tidy(R.rel, '150.0'), '150.0 ms');
  assert.strictEqual(comp.tidy(R.mix, '100.0'), '100.0%');
  assert.strictEqual(comp.tidy(R.att, '120.0 m'), '120.0 ms');
  assert.strictEqual(comp.tidy(R.rel, '1.20 s'), '1.20 s');
  assert.strictEqual(comp.tidy(R.ratio, 'Inf:1'), '\u221e:1');
  assert.strictEqual(comp.tidy(null, 'Platin'), 'Platin');
  assert.strictEqual(comp.tidy(R.out, '-3.5'), '-3.5 dB');
});

test('the Compressor\u2019s Output Gain, by its long or short name, is not the side chain\u2019s Gain', function () {
  var found = comp.match([{ label: 'Output Gain', value: '0.0' }, { label: 'Gain', value: '2.0' }]);
  assert.strictEqual(found.out.value, '0.0');
  assert.strictEqual(found.others[0].label, 'Gain');
  assert.strictEqual(comp.match([{ label: 'OutGai', value: '0.0 dB' }]).out.value, '0.0 dB');
  assert.ok(!comp.match([{ label: 'Out Ceiling', value: '0.0' }]).out);
});

test('the Compressor\u2019s curve and gain reduction', function () {
  // Below the threshold nothing happens; above it, 1 dB out for every 4 in.
  assert.strictEqual(comp.curve(-40, -20, 4, 0), -40);
  assert.strictEqual(comp.curve(-4, -20, 4, 0), -16);
  assert.strictEqual(comp.reduction(-4, -20, 4, 0), 12);
  assert.strictEqual(comp.reduction(-30, -20, 4, 0), 0);
  assert.strictEqual(comp.curve(0, -20, Infinity, 0), -20);
  // A soft knee bends early and meets the straight lines at its ends.
  assert.ok(comp.reduction(-22, -20, 4, comp.kneeWidth(0.5)) > 0);
  assert.ok(Math.abs(comp.curve(-10, -20, 4, 10) - comp.curve(-10, -20, 4, 0)) < 1e-9);
  assert.strictEqual(comp.reduction(-Infinity, -20, 4, 0), 0);
  assert.strictEqual(comp.meterDb(12), 0);
  assert.strictEqual(comp.meterDb(0), -Infinity);
});

// The Channel EQ view (eq.js), with frames recorded from Logic 11 on a stereo track.
global.window = global.window || {};
require(path.join(__dirname, '..', 'web', 'eq.js'));
var eq = global.window.LR.eqInternals;
var EQ_NAMES = [
  'LoCutF LoCutS LoCutQ LCO/Of LoShF  LoShGa LoShQ  LSO/Of ',
  'Peak1F Pea1Ga Peak1Q Pe1On/ Peak2F Pea2Ga Peak2Q Pe2On/ ',
  'Peak3F Pea3Ga Peak3Q Pe3On/ Peak4F Pea4Ga Peak4Q Pe4On/ ',
  'HiShF  HiShGa HiShQ  HSO/Of HiCutF HiCutS HiCutQ HCO/Of ',
  'AnOn/O AnlRes AnlTop MasGai        AnlPos AnlrMd        ',
  'Ga-QCo G-QCou        AnlzrD CPrcss ViMaGa EQDBSM Ovrsmp ',
  'AnlRan               EQScSh                             ',
  '                                                        '
];
var EQ_VALUES = [
  '131 Hz 48     0.60   On     75.0Hz 0.0 dB 1.00   On     ',
  '100 Hz 0.0 dB 0.60   On     250 Hz 0.0 dB 0.30   On     ',
  '750 Hz 0.0 dB 0.30   On     2500Hz 0.0 dB 0.20   On     ',
  '7500Hz 0.0 dB 1.00   On     20000  24     0.71   Off    ',
  'On     Medium 0 dB   0.0 dB        Post Q Peak          ',
  'On     AsmStr        10dB/s SidOnl On     Warped On     ',
  '60 dB  --            0                                  ',
  '                                                        '
];
// Opened from the list of inserts with Name/Value on: the first unit's values, moved along.
var EQ_SHIFTED = [
  '131 Hz 48     0.60   On     75.0Hz 0.0 dB 1.00   On     ',
  '48     0.60   On     75.0Hz 0.0 dB 1.00   On     100 Hz ',
  '0.60   On     75.0Hz 0.0 dB 1.00   On     100 Hz 0.0 dB ',
  'On     75.0Hz 0.0 dB 1.00   On     100 Hz 0.0 dB 0.60   ',
  '75.0Hz 0.0 dB 1.00   On     100 Hz 0.0 dB 0.60   On     ',
  '0.0 dB 1.00   On     100 Hz 0.0 dB 0.60   On     250 Hz ',
  '1.00   On     100 Hz 0.0 dB 0.60   On     250 Hz 0.0 dB ',
  'On     100 Hz 0.0 dB 0.60   On     250 Hz 0.0 dB 0.30   '
];
function eqFrames(values) {
  return EQ_NAMES.map(function (names, u) { return [names, values[u]]; });
}

test('the EQ’s values shifted along the units are noticed', function () {
  assert.ok(eq.shiftedValues(eqFrames(EQ_SHIFTED), 8));
  assert.ok(!eq.shiftedValues(eqFrames(EQ_VALUES), 8));
  // Blank units are not shifted ones.
  var blank = new Array(57).join(' ');
  assert.ok(!eq.shiftedValues([[EQ_NAMES[0], EQ_VALUES[0]], [blank, blank], [blank, blank]], 3));
});

test('the EQ’s Processing and Gain-Q Couple are read', function () {
  assert.strictEqual(eq.parseProcessing('SidOnl'), 4);
  assert.strictEqual(eq.parseProcessing('Stereo'), 0);
  assert.strictEqual(eq.parseProcessing('LftOnl'), 1);
  assert.strictEqual(eq.parseProcessing('Right Only'), 2);
  assert.strictEqual(eq.parseProcessing('MidOnl'), 3);
  assert.strictEqual(eq.parseProcessing('--'), null);
  assert.strictEqual(eq.parseCoupling('AsmStr'), 5);
  assert.strictEqual(eq.parseCoupling('Asym Light'), 3);
  assert.strictEqual(eq.parseCoupling('Medium'), 1);
  assert.strictEqual(eq.parseCoupling('Strong'), 2);
  assert.strictEqual(eq.parseCoupling('Light'), 0);
  assert.strictEqual(eq.parseNumber('0.0 dB'), 0);
  // Where they are: found by name, like the bands.
  assert.strictEqual(display.cell(EQ_NAMES[5], 4), 'CPrcss');
  assert.strictEqual(display.cell(EQ_VALUES[5], 4), 'SidOnl');
  assert.strictEqual(display.cell(EQ_NAMES[4], 3), eq.EXTRAS.mg);
});

test('every name the real Channel EQ shows is known (the view tells the EQ by them)', function () {
  // While Master Gain turns, its long name covers it: the rest of its unit
  // (analyzer settings) must still say "this is the EQ", or the value is ignored.
  var known = {};
  eq.BANDS.forEach(function (b) {
    ['f', 'g', 's', 'q', 'on'].forEach(function (k) {
      if (b[k]) {
        known[b[k]] = true;
      }
    });
  });
  Object.keys(eq.EXTRAS).forEach(function (k) {
    known[eq.EXTRAS[k]] = true;
  });
  Object.keys(eq.OTHER_NAMES).forEach(function (k) {
    known[k] = true;
  });
  EQ_NAMES.forEach(function (line) {
    for (var ch = 0; ch < 8; ch++) {
      var name = display.cell(line, ch);
      if (name) {
        assert.ok(known[name], 'unknown name ' + name);
      }
    }
  });
});

// The Noise Gate view (gate.js), with the frame recorded from Logic 11 with extenders
// (wide layout, default settings). "Bandpass" runs one character into the next cell.
var GATE_WIDE = [
  ['Mode          Threshold     Reduction     Hysteresis    ',
   'Gate          -50           -100          -3.0          '],
  ['Attack        Hold          Release       Lookahead     ',
   '3             40            10.0          0.0           '],
  ['Filter On     Characterstcs Low Cutoff    High Cutoff   ',
   'Off           Bandpass      20            20000         '],
  ['Monitor       -             -             -             ',
   'Off                                                     '],
  ['-             -             -             -             ',
   '                                                        ']
];

// The Gain view (gain.js), with the frame recorded from Logic 11 (mono track, extenders).
var GAIN_WIDE = [
  ['Gain          Balance       Phase Left    Phase Right   ',
   '0.0           0.0           Norm          Norm          '],
  ['Swap L/R      Make Mono     -             -             ',
   'Norm          Stereo                                    '],
  ['-             -             -             -             ',
   '                                                        ']
];

test('the Noise Gate’s settings are read whole, though "Bandpass" runs over a cell', function () {
  var r = display.readPlugin(GATE_WIDE, 'P1', '', false);
  assert.strictEqual(r.kind, 'settings');
  assert.deepStrictEqual(r.items.map(function (i) { return [i.u, i.ch, i.cells, i.label, i.value]; }), [
    [0, 0, 2, 'Mode', 'Gate'], [0, 2, 2, 'Threshold', '-50'], [0, 4, 2, 'Reduction', '-100'],
    [0, 6, 2, 'Hysteresis', '-3.0'],
    [1, 0, 2, 'Attack', '3'], [1, 2, 2, 'Hold', '40'], [1, 4, 2, 'Release', '10.0'], [1, 6, 2, 'Lookahead', '0.0'],
    [2, 0, 2, 'Filter On', 'Off'], [2, 2, 2, 'Characterstcs', 'Bandpass'], [2, 4, 2, 'Low Cutoff', '20'],
    [2, 6, 2, 'High Cutoff', '20000'],
    [3, 0, 2, 'Monitor', 'Off']]);
  // Short names with a value filling its cell are still one knob each.
  var narrow = display.readPlugin([['Thrs   Ratio  Attack ', '-20.0 d4.0:1  5.5 ms ']], 'P2', '', false);
  assert.deepStrictEqual(narrow.items.map(function (i) { return i.label; }), ['Thrs', 'Ratio', 'Attack']);
});

test('the Noise Gate is found by its name, or by its settings', function () {
  assert.ok(gate.isNoiseGate('NoiGat'));
  assert.ok(gate.isNoiseGate('Noise Gate'));
  assert.ok(!gate.isNoiseGate('Comprs'));
  var items = display.readPlugin(GATE_WIDE, 'P1', '', false).items;
  assert.ok(gate.looksLikeNoiseGate(items));
  assert.ok(!comp.looksLikeCompressor(items));
  assert.ok(!gate.looksLikeNoiseGate(display.readPlugin(COMP_WIDE, 'P2', '', false).items));
  assert.ok(gate.looksLikeNoiseGate(display.readPlugin([['Mode   Thrs   Reduct Hyst   ',
                                                         'Gate   -50 dB -100 dB-3.0 dB']], 'P1', '', false).items));
});

test('the Noise Gate’s settings are matched and tidied', function () {
  var found = gate.match(display.readPlugin(GATE_WIDE, 'P1', '', false).items);
  ['mode', 'thr', 'red', 'hyst', 'att', 'hold', 'rel', 'look', 'filt', 'char', 'lo', 'hi', 'mon'].forEach(function (id) {
    assert.ok(found[id], id);
  });
  assert.strictEqual(found.others.length, 0);
  assert.strictEqual(found.char.value, 'Bandpass');
  assert.strictEqual(found.hi.u, 2);
  var R = {};
  gate.ROLES.forEach(function (r) { R[r.id] = r; });
  assert.strictEqual(gate.parseValue(R.thr, '-50'), -50);
  assert.strictEqual(gate.parseValue(R.rel, '1.20 s'), 1200);
  assert.strictEqual(gate.parseValue(R.hi, '20.0k'), 20000);
  assert.strictEqual(gate.tidy(R.thr, '-50'), '-50 dB');
  assert.strictEqual(gate.tidy(R.hyst, '-3.0'), '-3.0 dB');
  assert.strictEqual(gate.tidy(R.hold, '40'), '40 ms');
  assert.strictEqual(gate.tidy(R.hi, '20000'), '20000 Hz');
  assert.strictEqual(gate.tidy(R.mode, 'Gate'), 'Gate');
  assert.ok(gate.isOn('On') && gate.isOn('Ducking') && !gate.isOn('Off') && !gate.isOn('Gate'));
});

test('the Noise Gate opens at the threshold and closes Hysteresis under it', function () {
  assert.deepStrictEqual(gate.levels(-50, -3), { open: -50, close: -53 });
  assert.strictEqual(gate.triggered(false, -51, -50, -3), false);
  assert.strictEqual(gate.triggered(false, -50, -50, -3), true);
  assert.strictEqual(gate.triggered(true, -52, -50, -3), true);    // in the band: stays open
  assert.strictEqual(gate.triggered(true, -54, -50, -3), false);
  // Closed, the level drops by Reduction; ducking, it drops while triggered.
  assert.strictEqual(gate.output(-60, -100, false, false), -160);
  assert.strictEqual(gate.output(-20, -100, false, true), -20);
  assert.strictEqual(gate.output(-20, -12, true, true), -32);
  assert.strictEqual(gate.output(-60, -12, true, false), -60);
  // The envelope's parts in order, each to be seen.
  var e = gate.envelope(3, 40, 10);
  assert.ok(e.start < e.attack && e.attack < e.hold && e.hold < e.release && e.release <= 0.9 + 1e-9);
  e = gate.envelope(0, 0, 0);
  assert.ok(e.attack > e.start && e.hold > e.attack && e.release > e.hold);
});

// The DeEsser 2 view (deess.js), with the frame recorded from Logic 11 (default settings,
// extenders): 4 settings a unit, 14 characters each; Logic leaves two places blank.
var DEESS_WIDE = [
  ['Detector Freq Threshold                   Max Reduction ',
   '7001          -9.5                        20.0          '],
  ['              Filter Solo   -             -             ',
   '              Off                                       '],
  ['-      -      -      -      -      -      -      -      ',
   '                                                        ']
];

test('DeEsser 2 is found by its name, in the list or the header', function () {
  assert.ok(deess.isDeEsser('DeEss2'));
  assert.ok(deess.isDeEsser('DeEsser 2'));
  assert.ok(!deess.isDeEsser('DeEsser'));
  assert.ok(!deess.isDeEsser('Comprs'));
});

test('DeEsser 2’s settings are read from the recorded frame, blanks skipped', function () {
  var r = display.readPlugin(DEESS_WIDE, 'P2', '', false);
  assert.strictEqual(r.kind, 'settings');
  assert.deepStrictEqual(r.items.map(function (it) { return it.label + '=' + it.value; }),
                         ['Detector Freq=7001', 'Threshold=-9.5', 'Max Reduction=20.0', 'Filter Solo=Off']);
  var found = deess.match(r.items);
  assert.strictEqual(found.freq.ch, 0);
  assert.strictEqual(found.thr.ch, 2);
  assert.strictEqual(found.max.ch, 6);
  assert.strictEqual(found.solo.u, 1);
  assert.strictEqual(found.solo.ch, 2);
  assert.strictEqual(found.others.length, 0);
  assert.ok(deess.looksLikeDeEsser(r.items));
  // Nor the Compressor's, nor DeEsser 2's for the Compressor.
  assert.ok(!comp.looksLikeCompressor(r.items));
  assert.ok(!deess.looksLikeDeEsser(display.readPlugin(COMP_WIDE, 'P2', '', false).items));
});

test('DeEsser 2 values are read and tidied', function () {
  var R = {};
  deess.ROLES.forEach(function (r) { R[r.id] = r; });
  assert.strictEqual(deess.parseValue(R.freq, '7001'), 7001);
  assert.strictEqual(deess.parseValue(R.freq, '7.0k'), 7000);
  assert.strictEqual(deess.parseValue(R.thr, '-9,5 dB'), -9.5);
  assert.strictEqual(deess.parseValue(R.max, ''), null);
  assert.strictEqual(deess.tidy(R.freq, '7001'), '7001 Hz');
  assert.strictEqual(deess.tidy(R.freq, '7.0k'), '7.0 kHz');
  assert.strictEqual(deess.tidy(R.thr, '-9.5'), '-9.5 dB');
  assert.strictEqual(deess.tidy(R.max, '20.0'), '20.0 dB');
  assert.strictEqual(deess.tidy(R.solo, 'Off'), 'Off');
  assert.ok(deess.isOn('On') && !deess.isOn('Off') && !deess.isOn(''));
  // The dip: Max Reduction at the Detector Freq, less an octave off, none far away.
  assert.strictEqual(deess.dip(7001, 7001, 20), 20);
  assert.ok(deess.dip(14002, 7001, 20) < 10);
  assert.ok(deess.dip(100, 7001, 20) < 0.01);
});

// The Adaptive Limiter view (limit.js), with the frame recorded from Logic 11 with
// extenders ("AdLimt" in the insert list, P3): wide layout, one setting left blank.
var DASHES = '-             -             -             -             ';
var BLANK = '                                                        ';
var LIMIT_WIDE = [
  ['Input Scale   Gain          Out Ceiling                 ',
   '0.0           3.0           0.0                         '],
  ['Lookahead     Remove DC     -             -             ',
   '50            On                                        '],
  [DASHES, BLANK], [DASHES, BLANK], [DASHES, BLANK], [DASHES, BLANK], [DASHES, BLANK], [DASHES, BLANK]
];

test('the Adaptive Limiter is found by its name, or by its settings', function () {
  assert.ok(limit.isLimiter('AdLimt'));
  assert.ok(limit.isLimiter('Adaptive Limiter'));
  assert.ok(!limit.isLimiter('Limitr'));
  assert.ok(!limit.isLimiter('Comprs'));
  assert.ok(!comp.isCompressor('AdLimt'));
  var items = display.readPlugin(LIMIT_WIDE, 'P3', '', false).items;
  assert.ok(limit.looksLikeLimiter(items));
  assert.ok(!comp.looksLikeCompressor(items));
  // Neither the Compressor's settings (it has a Gain too) nor the Gain plug-in's.
  assert.ok(!limit.looksLikeLimiter(display.readPlugin(COMP_WIDE, 'P2', '', false).items));
  assert.ok(!limit.looksLikeLimiter(display.readPlugin([
    ['Gain          Balance       Phase Left    Phase Right   ',
     '0.0           0.0           Norm          Norm          ']], 'P4', '', false).items));
});

test('the Adaptive Limiter\u2019s settings are matched by their names', function () {
  var read = display.readPlugin(LIMIT_WIDE, 'P3', '', false);
  assert.strictEqual(read.kind, 'settings');
  // Five settings: the blank one and the dashes are not settings.
  assert.strictEqual(read.items.length, 5);
  var found = limit.match(read.items);
  assert.strictEqual(found.scale.value, '0.0');
  assert.strictEqual(found.gain.value, '3.0');
  assert.strictEqual(found.gain.ch, 2);
  assert.strictEqual(found.ceil.label, 'Out Ceiling');
  assert.strictEqual(found.ceil.ch, 4);
  assert.strictEqual(found.look.value, '50');
  assert.strictEqual(found.look.u, 1);
  assert.strictEqual(found.dc.value, 'On');
  assert.strictEqual(found.dc.cells, 2);
  assert.strictEqual(found.others.length, 0);
});

test('Adaptive Limiter values are read and tidied', function () {
  var R = {};
  limit.ROLES.forEach(function (r) { R[r.id] = r; });
  assert.strictEqual(limit.parseValue(R.gain, '3.0'), 3);
  assert.strictEqual(limit.parseValue(R.ceil, '-0,3 dB'), -0.3);
  assert.strictEqual(limit.parseValue(R.dc, 'On'), 1);
  assert.strictEqual(limit.parseValue(R.dc, 'Off'), 0);
  assert.strictEqual(limit.parseValue(R.look, ''), null);
  assert.strictEqual(limit.tidy(R.gain, '3.0'), '3.0 dB');
  assert.strictEqual(limit.tidy(R.look, '50'), '50 ms');
  assert.strictEqual(limit.tidy(R.dc, 'On'), 'On');
});

test('the Adaptive Limiter\u2019s levels and estimated reduction', function () {
  // A full-scale peak, 3 dB of Gain against a 0 dB ceiling: 3 dB taken off.
  assert.deepStrictEqual(limit.levels(0, 0, 3, 0), { driven: 3, out: 0 });
  assert.strictEqual(limit.reduction(0, 0, 3, 0), 3);
  assert.strictEqual(limit.reduction(-10, 0, 3, 0), 0);
  assert.strictEqual(limit.reduction(-2, -1, 6, -1), 4);
  assert.strictEqual(limit.reduction(-Infinity, 0, 3, 0), 0);
  assert.strictEqual(limit.meterDb(12), 0);
});

test('Gain is found by its name, and by its settings', function () {
  assert.ok(gain.isGain('Gain'));
  assert.ok(!gain.isGain('AdLimt'));
  assert.ok(!gain.isGain('Gainer'));
  var items = display.readPlugin(GAIN_WIDE, 'P4', '', false).items;
  var found = gain.match(items);
  assert.strictEqual(found.gain.value, '0.0');
  assert.strictEqual(found.gain.ch, 0);
  assert.strictEqual(found.bal.label, 'Balance');
  assert.strictEqual(found.phl.label, 'Phase Left');
  assert.strictEqual(found.phr.ch, 6);
  assert.strictEqual(found.swap.u, 1);
  assert.strictEqual(found.mono.value, 'Stereo');
  assert.ok(gain.looksLikeGain(items));
  // Other plug-ins with a "Gain" setting are not Gain.
  assert.ok(!gain.looksLikeGain(display.readPlugin(COMP_WIDE, 'P2', '', false).items));
  assert.ok(!gain.looksLikeGain(display.readPlugin([
    ['Input Scale   Gain          Out Ceiling                 ',
     '0.0           3.0           0.0                         '],
    ['Lookahead     Remove DC     -             -             ',
     '50            On                                        ']], 'P3', '', false).items));
  assert.ok(!comp.looksLikeCompressor(items));
  // Recorded on a mono track, with the stereo settings: shown as stereo.
  assert.ok(!gain.isMonoChannel(found));
});

test('Gain on a mono channel: only Gain and Phase Invert', function () {
  var items = display.readPlugin([
    ['Gain          Phase Invert  -             -             ',
     '0.0           Norm                                      ']], 'P4', '', false).items;
  var found = gain.match(items);
  assert.strictEqual(found.ph.label, 'Phase Invert');
  assert.ok(!found.phl && !found.phr);
  assert.ok(gain.isMonoChannel(found));
  assert.ok(gain.looksLikeGain(items));
  // A lone "Gain" setting is not Gain.
  assert.ok(!gain.looksLikeGain(display.readPlugin([
    ['Gain          -             -             -             ',
     '0.0                                                     ']], 'P4', '', false).items));
});

// plugins.js picks a plug-in's view by its settings first: each view must know its
// own and no other's.
test('each plug-in\u2019s settings are claimed by its own view only', function () {
  var views = { comp: comp.looksLikeCompressor, gate: gate.looksLikeNoiseGate, deess: deess.looksLikeDeEsser,
                limit: limit.looksLikeLimiter, gain: gain.looksLikeGain };
  var frames = { comp: COMP_WIDE, gate: GATE_WIDE, deess: DEESS_WIDE, limit: LIMIT_WIDE, gain: GAIN_WIDE };
  Object.keys(frames).forEach(function (f) {
    var items = display.readPlugin(frames[f], 'P1', '', false).items;
    Object.keys(views).forEach(function (v) {
      assert.strictEqual(views[v](items), v === f, v + ' on ' + f);
    });
  });
});

test('Gain’s values are read and tidied', function () {
  assert.strictEqual(gain.parseValue('-3.5 dB'), -3.5);
  assert.strictEqual(gain.parseValue('+6,0'), 6);
  assert.strictEqual(gain.parseValue('-inf'), -Infinity);
  assert.strictEqual(gain.tidy('gain', '0.0'), '0.0 dB');
  assert.strictEqual(gain.tidy('gain', '6.5'), '+6.5 dB');
  assert.strictEqual(gain.tidy('gain', '-12.0 d'), '-12.0 dB');
  assert.strictEqual(gain.tidy('bal', '0.0'), '0.0 %');      // as in Logic's window
  assert.strictEqual(gain.tidy('bal', '-30.0'), '-30.0 %');
  assert.strictEqual(gain.tidy('bal', '25.0'), '25.0 %');
  // The switches: only "Norm", "Off" and "Stereo" were seen; anything else is on.
  assert.strictEqual(gain.isOn('Norm'), false);
  assert.strictEqual(gain.isOn('Invert'), true);
  assert.strictEqual(gain.isOn('Inv'), true);
  assert.strictEqual(gain.isOn('On'), true);
  assert.strictEqual(gain.isOn(''), null);
  assert.strictEqual(gain.isMono('Stereo'), false);
  assert.strictEqual(gain.isMono('Mono'), true);
  assert.strictEqual(gain.isMono('L+R'), true);
  // The fader's ends widen when Logic shows more than the guess.
  assert.deepStrictEqual(gain.range(gain.ROLES[0], 0), { lo: -50, hi: 50 });
  assert.deepStrictEqual(gain.range(gain.ROLES[0], -72.5), { lo: -80, hi: 50 });
});

// The timeline reads the bar position as the page shows it (mackie.py: a dot after a digit).
test('timeline: bars and beats, not SMPTE time', function () {
  assert.deepStrictEqual(timeline.parse(' 17. 2. 3.120'), { bar: 17, beat: 2, div: 3, tick: 120 });
  assert.deepStrictEqual(timeline.parse('  1. 1. 1.  0'), { bar: 1, beat: 1, div: 1, tick: 0 });
  assert.deepStrictEqual(timeline.parse('102. 4. 1.  1'), { bar: 102, beat: 4, div: 1, tick: 1 });
  // without dots, as the digits come in their places (3, 2, 2, 3)
  assert.deepStrictEqual(timeline.parse(' 17 2 3120'), { bar: 17, beat: 2, div: 3, tick: 120 });
  assert.deepStrictEqual(timeline.parse('  1 1 1  0'), { bar: 1, beat: 1, div: 1, tick: 0 });
  assert.deepStrictEqual(timeline.parse('102 4 1  1'), { bar: 102, beat: 4, div: 1, tick: 1 });
  assert.deepStrictEqual(timeline.parse('0010101001'), { bar: 1, beat: 1, div: 1, tick: 1 });
  assert.strictEqual(timeline.parse(' 01000512 '), null);         // SMPTE, without dots
  assert.strictEqual(timeline.parse(' 01.00.05.12'), null);     // SMPTE: minutes and seconds from 0
  assert.strictEqual(timeline.parse(' 00.01.45.20'), null);
  assert.strictEqual(timeline.parse(''), null);
  assert.strictEqual(timeline.parse('    .  .  .   '), null);
  assert.strictEqual(timeline.barsOf(timeline.parse(' 17. 1. 1.  0')), 17);
  assert.strictEqual(timeline.barsOf(timeline.parse(' 17. 3. 1.  0')), 17.5);
  assert.strictEqual(timeline.barsOf(timeline.parse(' 17. 2. 3.  0')), 17.375);
  // Logic's ticks start at 1; with an eighth's division (two a beat, 480 ticks each)
  var m = { beats: 4, divs: 2, ticks: 480 };
  assert.strictEqual(timeline.barsOf(timeline.parse('179 3 2  1'), m), 179 + 2.5 / 4);
  assert.strictEqual(timeline.barsOf(timeline.parse('179 3 1241'), m), 179 + 2.25 / 4);
});

test('timeline: learns the division and the beats in a bar from the position', function () {
  var m = { beats: 4, divs: 1, ticks: 240 };
  timeline.learn(m, timeline.parse('179 3 1332'));
  assert.deepStrictEqual(m, { beats: 4, divs: 1, ticks: 480 });
  timeline.learn(m, timeline.parse('179 3 2 46'));
  assert.deepStrictEqual(m, { beats: 4, divs: 2, ticks: 480 });
  // 3/4: a bar goes by after beat 3
  timeline.learn(m, timeline.parse(' 12 1 1  5'), timeline.parse(' 11 3 2470'));
  assert.strictEqual(m.beats, 3);
});

var failed = 0;
tests.forEach(function (t) {
  clock = 10000;
  try {
    t[1]();
    console.log('ok    ' + t[0]);
  } catch (e) {
    failed++;
    console.log('FAIL  ' + t[0] + '\n      ' + e.message.split('\n').join('\n      '));
  }
});
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exit(failed ? 1 : 0);
