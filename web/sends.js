/*
 * Opening the Send view: every send of the selected track, which sendknobs.js
 * shows.
 *
 * That's the last item of a menu Logic shows over the knobs while Send is held
 * ("All Sends"; its two-character display then says "DL"). Tapping Sends alone
 * gives another view ("S1", one send of every track), so from there this holds
 * Send again and presses the knob under that item. Only the page where Sends was
 * tapped does it; the others follow what Logic shows. ES5 only.
 */
(function () {
  'use strict';

  var MENU_WAIT = 120;    // ms for Logic to act on its menu
  var MENU_MAX = 1500;    // ms to wait for that menu before giving up
  var ENTER_WAIT = 2500;  // ms after tapping Sends in which the view is ours to choose
  var LEAVE_WAIT = 600;   // ms "DL" must be gone before leaving the view
  var ALL_SENDS = 7;      // the menu's item
  var COMING_MAX = ENTER_WAIT + MENU_MAX;   // ms the panel waits for the view, at most

  /* host.send(msg); host.shown(): the view opened or closed, or is on its way (isComing). */
  function createSendView(host) {
    var shown = false;
    var enteredAt = 0;      // when Sends was tapped here
    var waiting = false;    // Send is held, for Logic's menu
    var menuTimer = null;
    var leaveTimer = null;
    var coming = false;     // tapped here: the panel shows while Logic gets there
    var comingTimer = null;

    function press(down) {
      host.send({ t: 'btn', name: 'vpot', u: 0, ch: ALL_SENDS, down: down });
    }

    function openMenu() {
      if (menuTimer) {
        return;
      }
      waiting = true;
      host.send({ t: 'btn', name: 'send', down: true });
      menuTimer = setTimeout(closeMenu, MENU_MAX);
    }

    function closeMenu() {
      clearTimeout(menuTimer);
      menuTimer = null;
      waiting = false;
      host.send({ t: 'btn', name: 'send', down: false });
    }

    function setComing(on) {
      clearTimeout(comingTimer);
      comingTimer = on ? setTimeout(function () { setComing(false); }, COMING_MAX) : null;
      if (on !== coming) {
        coming = on;
        if (!shown) {
          host.shown();
        }
      }
    }

    function show(on) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
      if (on) {
        clearTimeout(comingTimer);
        coming = false;
      }
      if (on !== shown) {
        shown = on;
        host.shown();
      }
    }

    return {
      isShown: function () {
        return shown;
      },

      // Tapped, and on its way.
      isOpening: function () {
        return !shown && !!menuTimer;
      },

      // Tapped here and not there yet: the page shows the panel already, so the
      // faders don't flash up while Logic changes views.
      isComing: function () {
        return coming && !shown;
      },

      // Sends was tapped on this page.
      entered: function () {
        enteredAt = new Date().getTime();
        setComing(true);
      },

      // Another view was tapped meanwhile.
      cancel: function () {
        enteredAt = 0;
        setComing(false);
      },

      // A view button is held: for Send ("S_") Logic shows its menu. The knob is
      // pressed only then: without the menu it would change a send.
      held: function (text) {
        if (text === 'S_' && waiting) {
          waiting = false;
          clearTimeout(menuTimer);
          menuTimer = setTimeout(function () {
            press(true);
            press(false);
            menuTimer = setTimeout(closeMenu, MENU_WAIT);
          }, MENU_WAIT);
        }
      },

      // Logic's two-character display.
      assign: function (text) {
        if (text === 'DL') {
          enteredAt = 0;
          show(true);
        } else if (/^S[1-8E]$/.test(text) && new Date().getTime() - enteredAt < ENTER_WAIT) {
          enteredAt = 0;
          openMenu();
        } else if (shown && window.LR.display.viewOf(text)) {
          show(false);
        } else if (shown && !leaveTimer) {
          // It changes a character at a time, and shows "S_" while Send is held.
          leaveTimer = setTimeout(function () {
            show(false);
          }, LEAVE_WAIT);
        }
      }
    };
  }

  window.LR = window.LR || {};
  window.LR.createSendView = createSendView;
}());
