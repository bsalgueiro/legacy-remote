// Checks web/display.js against frames recorded from Logic (bridge --debug logs).
// Run: node tools/test_display.js
'use strict';

var assert = require('assert');
var path = require('path');
var display = require(path.join(__dirname, '..', 'web', 'display.js'));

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
  assert.deepStrictEqual(display.sendParam('Send 2 Parameter: Send 2 Destination'),
                         { slot: 2, param: 'dest' });
  assert.deepStrictEqual(display.sendParam('Send 1 Parameter: Send 1 Level'),
                         { slot: 1, param: 'level' });
  assert.strictEqual(display.sendParam('Click  Send 8 Parameter: -  DMB41- '), null);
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
