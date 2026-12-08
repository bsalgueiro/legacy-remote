/*
 * Connection to the bridge. Kept separate from the surface so another
 * transport (e.g. HTTP polling for iOS 5 and older) can replace it later.
 *
 * ES5 only: this file must run in Safari on iOS 6.
 *
 * LR.Connection(url, handlers)
 *   handlers.onEvents(arrayOfEvents)
 *   handlers.onStatus(connected)        bridge connection up / down
 *   handlers.onLatency(milliseconds)
 *   .send(object)
 *
 * If the bridge answers {"t":"unpaired"} (or closes with code 4001), the device
 * isn't paired: it shows LR.Pairing's code screen and connects again once paired.
 */
var LR = window.LR || {};

LR.Connection = function (url, handlers) {
  this.url = url;
  this.handlers = handlers;
  this.ws = null;
  this.connected = false;
  this.retryDelay = 500;
  this.pingId = 0;
  this.pingSent = {};
  this.pendingLogs = [];   // errors that happened while disconnected
  this.unpaired = false;
  this.open();
  this.reportErrors();
  var self = this;
  setInterval(function () { self.ping(); }, 5000);
};

LR.Connection.prototype.open = function () {
  var self = this;
  var ws;
  var url = this.url;
  var token = LR.Pairing ? LR.Pairing.token() : '';
  if (token) {
    url += (url.indexOf('?') < 0 ? '?' : '&') + 'token=' + encodeURIComponent(token);
  }
  try {
    ws = new WebSocket(url);
  } catch (e) {
    this.scheduleRetry();
    return;
  }
  this.ws = ws;
  ws.onopen = function () {
    self.connected = true;
    self.retryDelay = 500;
    self.handlers.onStatus(true);
    var logs = self.pendingLogs;
    self.pendingLogs = [];
    for (var i = 0; i < logs.length; i++) {
      self.send(logs[i]);
    }
    self.ping();
  };
  ws.onmessage = function (msg) {
    var events;
    try {
      events = JSON.parse(msg.data);
    } catch (e) {
      return;
    }
    if (!(events instanceof Array)) {
      events = [events];
    }
    var rest = [];
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.t === 'unpaired') {
        self.unpaired = true;
      } else if (ev.t === 'pong') {
        var sent = self.pingSent[ev.id];
        if (sent) {
          delete self.pingSent[ev.id];
          self.handlers.onLatency(new Date().getTime() - sent);
        }
      } else {
        rest.push(ev);
      }
    }
    if (rest.length) {
      self.handlers.onEvents(rest);
    }
  };
  ws.onclose = function (e) {
    if (self.ws !== ws) {
      return;
    }
    self.ws = null;
    if (self.connected) {
      self.connected = false;
      self.handlers.onStatus(false);
    }
    if ((self.unpaired || (e && e.code === 4001)) && LR.Pairing) {
      self.unpaired = false;
      LR.Pairing.show(function () {
        self.retryDelay = 500;
        self.open();
      });
      return;
    }
    self.scheduleRetry();
  };
  ws.onerror = function () {
    // onclose follows and handles reconnecting
  };
};

LR.Connection.prototype.forceReconnect = function () {
  var ws = this.ws;
  this.ws = null;
  this.pingSent = {};
  if (ws) {
    try { ws.close(); } catch (e) { /* ignore */ }
  }
  if (this.connected) {
    this.connected = false;
    this.handlers.onStatus(false);
  }
  this.scheduleRetry();
};

LR.Connection.prototype.scheduleRetry = function () {
  var self = this;
  setTimeout(function () { self.open(); }, this.retryDelay);
  this.retryDelay = Math.min(this.retryDelay * 2, 5000);
};

LR.Connection.prototype.send = function (obj) {
  if (this.ws && this.connected) {
    try {
      this.ws.send(JSON.stringify(obj));
    } catch (e) {
      if (obj.t !== 'log') {
        this.log('send failed: ' + e);
      }
    }
  } else if (obj.t === 'log' && this.pendingLogs.length < 20) {
    this.pendingLogs.push(obj);
  }
};

LR.Connection.prototype.log = function (message) {
  this.send({ t: 'log', msg: String(message) });
};

// Report errors to the bridge window: old devices have no console to look at.
LR.Connection.prototype.reportErrors = function () {
  var self = this;
  window.onerror = function (message, source, line) {
    self.log(message + ' (' + source + ':' + line + ')');
    return false;
  };
};

LR.Connection.prototype.ping = function () {
  if (!this.connected) {
    return;
  }
  // No answer to the last ping (e.g. the device slept): drop and reconnect.
  var now = new Date().getTime();
  for (var id in this.pingSent) {
    if (this.pingSent.hasOwnProperty(id) && now - this.pingSent[id] > 9000) {
      this.forceReconnect();
      return;
    }
  }
  this.pingId += 1;
  this.pingSent = {};
  this.pingSent[this.pingId] = new Date().getTime();
  this.send({ t: 'ping', id: this.pingId });
};

window.LR = LR;
