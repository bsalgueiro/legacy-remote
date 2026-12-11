/*
 * Pairing: the first time a device connects, the bridge asks for the code shown
 * in its window. In exchange it gives a long random token, which the bridge also
 * sets as a cookie. The page keeps a copy in localStorage and sends it with the
 * WebSocket, because home-screen apps on old iOS can lose cookies.
 *
 * ES5 only: this file must run in Safari on iOS 6. No fetch, no promises, no
 * flexbox; storage access is wrapped in try/catch (it throws in private mode).
 *
 * The QR code in the Mac app's window opens the page with "#pair=<code>": then the
 * page sends that code by itself, once. A wrong or old one leaves the code screen.
 *
 * LR.Pairing.token()           saved token or ''
 * LR.Pairing.show(onPaired)    shows the code screen; calls onPaired() once paired
 */
var LR = window.LR || {};

LR.Pairing = (function () {
  var KEY = 'lr_token';
  var box = null;
  var input, button, message;
  var callback = null;
  var busy = false;
  var scanned = takeScanned();

  /* The code from a scanned address, or ''. Takes it out of the address, so that it
     isn't kept in the history, a bookmark or the Home Screen. */
  function takeScanned() {
    var found = /^#pair=([0-9]{1,12})$/.exec(window.location.hash);
    if (!found) {
      return '';
    }
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (e) {
      window.location.hash = '';
    }
    return found[1];
  }

  function useScanned() {
    if (scanned && !busy) {
      input.value = scanned;
      scanned = '';
      submit();
    }
  }

  // A device that is already paired doesn't need it: don't try an old code much later.
  setTimeout(function () { scanned = ''; }, 30000);

  // Scanned again while the page is open: the browser may only change the "#" part.
  window.onhashchange = function () {
    var code = takeScanned();
    if (code && callback) {
      scanned = code;
      useScanned();
    }
  };

  function token() {
    try {
      return window.localStorage.getItem(KEY) || '';
    } catch (e) {
      return '';
    }
  }

  function save(value) {
    try {
      if (value) {
        window.localStorage.setItem(KEY, value);
      } else {
        window.localStorage.removeItem(KEY);
      }
    } catch (e) {
      // private browsing: the cookie set by the bridge still works
    }
  }

  function el(tag, className, parent, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text) {
      node.appendChild(document.createTextNode(text));
    }
    if (parent) {
      parent.appendChild(node);
    }
    return node;
  }

  function say(text, isError) {
    message.innerHTML = '';
    message.appendChild(document.createTextNode(text));
    message.className = 'pair-message' + (isError ? ' pair-error' : '');
  }

  function build() {
    box = el('div', 'pair', document.body);
    var panel = el('div', 'pair-panel', box);
    el('h1', '', panel, 'Pair this device');
    el('p', '', panel, 'Type the pairing code shown in the Legacy Remote window on your Mac. ' +
      'You only need to do this once on each device.');
    var form = el('form', '', panel);
    form.setAttribute('novalidate', 'novalidate');   // the pattern is only for the keypad
    input = el('input', 'pair-input', form);
    input.setAttribute('type', 'text');
    input.setAttribute('pattern', '[0-9]*');        // number pad on iOS
    input.setAttribute('inputmode', 'numeric');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('maxlength', '12');
    input.setAttribute('placeholder', '123 456');
    button = el('button', 'pair-button', form, 'Pair');
    button.setAttribute('type', 'submit');
    message = el('div', 'pair-message', panel);
    form.onsubmit = function () {
      submit();
      return false;
    };
  }

  function finish(text, status) {
    busy = false;
    button.disabled = false;
    var data = null;
    try {
      data = JSON.parse(text);
    } catch (e) { /* not JSON */ }
    if (status === 200 && data && data.ok) {
      save(data.token || '');
      input.value = '';
      say('');
      box.style.display = 'none';
      if (input.blur) {
        input.blur();
      }
      var done = callback;
      callback = null;
      if (done) {
        done();
      }
    } else if (status === 429 && data && data.wait > 0) {
      say('Too many wrong codes. Try again in ' + data.wait + ' seconds.', true);
    } else if (status === 429) {
      say('Pairing is off after too many wrong codes. Quit Legacy Remote on your Mac, open it again ' +
        'and use the new code.', true);
    } else if (status === 403) {
      say('That code isn’t right. Check the Legacy Remote window on your Mac.', true);
      input.value = '';
    } else {
      say('Can’t reach your Mac. Check Legacy Remote is running there, then try again.', true);
    }
  }

  function submit() {
    if (busy) {
      return;
    }
    var code = input.value.replace(/[^0-9]/g, '');
    if (!code) {
      say('Type the code from the Legacy Remote window on your Mac.', true);
      return;
    }
    busy = true;
    button.disabled = true;
    say('Checking…');
    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/pair', true);
    xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
    xhr.onreadystatechange = function () {
      if (xhr.readyState === 4) {
        finish(xhr.responseText, xhr.status);
      }
    };
    try {
      xhr.send('code=' + encodeURIComponent(code));
    } catch (e) {
      finish('', 0);
    }
  }

  function show(onPaired) {
    callback = onPaired;
    save('');                // whatever we had isn't accepted any more
    if (!box) {
      build();
    }
    box.style.display = 'block';
    useScanned();
  }

  return { token: token, show: show };
}());

window.LR = LR;
