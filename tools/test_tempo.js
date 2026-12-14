// Checks the number handling in web/tempo.js. Run: node tools/test_tempo.js
'use strict';

var assert = require('assert');
global.window = {};
require('../web/tempo.js');
var t = global.window.LR.tempo;

function typed(keys) {
  var entry = '';
  keys.split('').forEach(function (key) { entry = t.type(entry, key); });
  return entry;
}

assert.strictEqual(t.format(120), '120');
assert.strictEqual(t.format(106.765), '106.77');
assert.strictEqual(t.format(98.5), '98.5');

assert.strictEqual(t.step(106.765, 1), 107.765);
assert.strictEqual(t.step(106.765, -1), 105.765);
assert.strictEqual(t.step(107, 1), 108);
assert.strictEqual(t.step(990, 1), 990);
assert.strictEqual(t.step(5.5, -1), 5);

assert.strictEqual(typed('128'), '128');
assert.strictEqual(typed('1285'), '128');
assert.strictEqual(typed('0120'), '120');

assert.strictEqual(t.parse('98'), 98);
assert.strictEqual(t.parse('4'), null);
assert.strictEqual(t.parse('991'), null);
assert.strictEqual(t.parse(''), null);
// Tap tempo: times in ms
function tapped(times) {
  var taps = [];
  times.forEach(function (time) { taps = t.tap(taps, time); });
  return taps;
}

assert.strictEqual(t.tapTempo([]), null);
assert.strictEqual(t.tapTempo(tapped([1000])), null);            // one tap: not yet
assert.strictEqual(t.tapTempo(tapped([1000, 1500])), 120);
assert.strictEqual(t.tapTempo(tapped([0, 500, 1000, 1500, 2000])), 120);
// Averages the gaps, in whole BPM: 490, 510, 495, 505 ms → 500 → 120
assert.strictEqual(t.tapTempo(tapped([0, 490, 1000, 1495, 2000])), 120);
assert.strictEqual(t.tapTempo(tapped([0, 600])), 100);
assert.strictEqual(t.tapTempo(tapped([0, 461])), 130);           // 130.15
// Only the last 4 gaps count: slow taps, then quick ones
assert.deepStrictEqual(tapped([0, 1000, 2000, 2500, 3000, 3500, 4000]), [2000, 2500, 3000, 3500, 4000]);
assert.strictEqual(t.tapTempo(tapped([0, 1000, 2000, 2500, 3000, 3500, 4000])), 120);
assert.strictEqual(t.tapTempo(tapped([0, 1000, 2000, 2500])), 72);    // 2500 / 3 gaps
// A pause of more than 2 s starts over; exactly 2 s still counts (30 BPM)
assert.deepStrictEqual(tapped([0, 500, 2501]), [2501]);
assert.strictEqual(t.tapTempo(tapped([0, 500, 2501])), null);
assert.strictEqual(t.tapTempo(tapped([0, 500, 2501, 3001])), 120);
assert.strictEqual(t.tapTempo(tapped([0, 2000])), 30);
// The clock going back starts over too
assert.deepStrictEqual(tapped([5000, 4000]), [4000]);
// Limits: no faster than Logic's 990 BPM; two taps at the same time give nothing
assert.strictEqual(t.tapTempo(tapped([0, 30])), 990);
assert.strictEqual(t.tapTempo(tapped([0, 0])), null);
// Taps are not changed in place
var before = [0, 500];
t.tap(before, 1000);
assert.deepStrictEqual(before, [0, 500]);
console.log('tempo: all passed');
