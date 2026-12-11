// Checks pairing from a scanned address (the Mac app's QR code) in web/pair.js.
// Run: node tools/test_pair.js
'use strict';

var assert = require('assert');
var file = require.resolve('../web/pair.js');

// Opens the page at an address with this "#" part, in a browser with just what pair.js uses.
function open(hash, oldBrowser) {
  var page = { sent: [], stored: {}, paired: 0, timers: [] };
  function node() {
    return {
      style: {}, value: '', setAttribute: function () {},
      appendChild: function (child) { return child; }
    };
  }
  global.document = { body: node(), createElement: node, createTextNode: node };
  global.setTimeout = function (run) { page.timers.push(run); };
  global.XMLHttpRequest = function () {
    var xhr = this;
    xhr.open = function (method, url) { xhr.url = method + ' ' + url; };
    xhr.setRequestHeader = function () {};
    xhr.send = function (body) { page.sent.push(xhr.url + ' ' + body); page.xhr = xhr; };
  };
  page.location = { hash: hash, pathname: '/', search: '' };
  global.window = {
    location: page.location,
    history: oldBrowser ? {} : { replaceState: function (a, b, url) { page.location.hash = ''; page.url = url; } },
    localStorage: {
      getItem: function (key) { return page.stored[key]; },
      setItem: function (key, value) { page.stored[key] = value; },
      removeItem: function (key) { delete page.stored[key]; }
    }
  };
  delete require.cache[file];
  require(file);
  page.window = global.window;
  page.show = function () { page.window.LR.Pairing.show(function () { page.paired += 1; }); };
  page.answer = function (status, text) {
    page.xhr.readyState = 4;
    page.xhr.status = status;
    page.xhr.responseText = text;
    page.xhr.onreadystatechange();
  };
  return page;
}

var realTimeout = global.setTimeout;

// Scanned: the code leaves the address, is sent once, and the device is paired.
var page = open('#pair=482913');
assert.strictEqual(page.location.hash, '');
assert.strictEqual(page.url, '/');
assert.deepStrictEqual(page.sent, []);               // only if the bridge asks for it
page.show();
assert.deepStrictEqual(page.sent, ['POST /pair code=482913']);
page.answer(200, '{"ok":true,"token":"abc"}');
assert.strictEqual(page.paired, 1);
assert.strictEqual(page.stored.lr_token, 'abc');
page.show();                                         // a new code on the Mac: type it
assert.strictEqual(page.sent.length, 1);

// An old code: it isn't tried again, and scanning the new one on the open page works.
page = open('#pair=111111');
page.show();
page.answer(403, '{"ok":false}');
assert.strictEqual(page.sent.length, 1);
page.location.hash = '#pair=222222';
page.window.onhashchange();
assert.deepStrictEqual(page.sent, ['POST /pair code=111111', 'POST /pair code=222222']);
page.answer(200, '{"ok":true,"token":"new"}');
assert.strictEqual(page.paired, 1);

// Already paired: the code is dropped after a while, and a new scan sends nothing.
page = open('#pair=482913');
page.timers.forEach(function (run) { run(); });
page.location.hash = '#pair=482913';
page.window.onhashchange();
page.show();
assert.deepStrictEqual(page.sent, []);

// No history.replaceState, no code, and other "#" parts.
page = open('#pair=482913', true);
assert.strictEqual(page.location.hash, '');
page.show();
assert.strictEqual(page.sent.length, 1);
['', '#', '#pair=', '#pair=12a456', '#pair=<b>1</b>', '#pair=1234567890123', '#other'].forEach(function (hash) {
  page = open(hash);
  page.show();
  assert.deepStrictEqual(page.sent, []);
});

global.setTimeout = realTimeout;
console.log('pair: all passed');
