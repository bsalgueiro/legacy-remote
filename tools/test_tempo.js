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
console.log('tempo: all passed');
