/* Samwall shared helpers: storage, HTTP, diagnostics log, adapter registry, MD5. */
(function () {
  'use strict';
  var CW = window.CW = window.CW || {};

  CW.adapters = [];          // filled by js/adapters/*.js, in probe order
  CW.registerAdapter = function (a) { CW.adapters.push(a); };
  CW.adapterById = function (id) {
    for (var i = 0; i < CW.adapters.length; i++) if (CW.adapters[i].id === id) return CW.adapters[i];
    return null;
  };

  // ---- storage (TV-local; wrapped because storage can be unavailable) ----
  var KEY = 'camwall.v1'; // storage key kept from the original name so saved sources survive
  CW.load = function () {
    try { return JSON.parse(localStorage.getItem(KEY)) || { sources: [] }; } catch (e) { return { sources: [] }; }
  };
  CW.save = function (state) {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  };

  // ---- Samsung screen saver ----
  // On: the TV's own screen saver may start after its idle time (Settings > General > System Manager > Time > Screen saver).
  // Off: Samwall promises to keep the picture moving itself (screen care cycling + pixel shift).
  // The TV can switch it back on by itself, so callers repeat "off" as often as they need; only changes are logged.
  var saverState = null;
  CW.screenSaver = function (on) {
    var changed = saverState !== on;
    saverState = on;
    try {
      var ac = webapis.appcommon;
      ac.setScreenSaver(on ? ac.AppCommonScreenSaverState.SCREEN_SAVER_ON : ac.AppCommonScreenSaverState.SCREEN_SAVER_OFF,
        function () { if (changed) CW.log('TV screen saver ' + (on ? 'allowed' : 'held off')); },
        function (e) { CW.log('TV screen saver ' + (on ? 'on' : 'off') + ' failed: ' + (e && (e.name || e.message))); });
    } catch (e) { if (changed) CW.log('TV screen saver control unavailable: ' + e.message); }
  };

  // ---- URLs ----
  CW.trimBase = function (url) {
    url = String(url || '').trim();
    if (url && !/^https?:\/\//i.test(url)) url = 'http://' + url;
    return url.replace(/\/+$/, '');
  };
  CW.qs = function (obj) {
    return Object.keys(obj).filter(function (k) { return obj[k] !== undefined && obj[k] !== null; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]); }).join('&');
  };
  CW.basicAuth = function (user, pass) {
    if (!user) return {};
    return { Authorization: 'Basic ' + btoa(unescape(encodeURIComponent(user + ':' + (pass || '')))) };
  };

  // ---- HTTP ----
  // Always sends cookies: Frigate (and others) keep the login in a cookie the app cannot read.
  CW.http = function (url, opts) {
    opts = opts || {};
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, opts.timeout || 10000) : null;
    var init = {
      method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
      headers: opts.headers || {},
      credentials: 'include',
      cache: 'no-store',
      body: opts.body,
      signal: ctrl ? ctrl.signal : undefined
    };
    return fetch(url, init).then(function (r) {
      if (timer) clearTimeout(timer);
      return r;
    }, function (e) {
      if (timer) clearTimeout(timer);
      throw new Error(e && e.name === 'AbortError' ? 'timed out' : 'network error (' + (e && e.message || e) + ')');
    });
  };
  CW.httpOk = function (url, opts) {
    return CW.http(url, opts).then(function (r) {
      if (!r.ok) {
        var err = new Error('HTTP ' + r.status + ' from ' + shortUrl(url));
        err.status = r.status;
        throw err;
      }
      return r;
    });
  };
  CW.json = function (url, opts) { return CW.httpOk(url, opts).then(function (r) { return r.json(); }); };
  CW.text = function (url, opts) { return CW.httpOk(url, opts).then(function (r) { return r.text(); }); };
  CW.postJson = function (url, obj, headers) {
    return CW.http(url, { body: JSON.stringify(obj), headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}) });
  };
  CW.postForm = function (url, obj, headers) {
    return CW.http(url, { body: CW.qs(obj), headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, headers || {}) });
  };
  function shortUrl(u) { return String(u).replace(/([?&](token|session|auth|pass\w*)=)[^&]+/gi, '$1…'); }
  CW.shortUrl = shortUrl;

  // ---- diagnostics log (never records passwords or tokens) ----
  CW.diag = [];
  CW.log = function () {
    var line = Array.prototype.slice.call(arguments).map(function (x) {
      return typeof x === 'string' ? x : (x instanceof Error ? x.message : JSON.stringify(x));
    }).join(' ');
    line = shortUrl(line);
    CW.diag.push(new Date().toTimeString().slice(0, 8) + '  ' + line);
    if (CW.outbox) CW.outbox.push(CW.diag[CW.diag.length - 1]);
    if (CW.diag.length > 400) CW.diag.shift();
    if (window.console) console.log('[samwall]', line);
  };

  CW.delay = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  // ---- on-TV helper service (service/service.js) ----
  // Started once; `ready` resolves true when it answers /ping (false on a computer or if it won't start).
  var SVC = 'http://127.0.0.1:8095';
  CW.service = {
    base: SVC,
    ready: null,
    start: function () {
      if (CW.service.ready) return CW.service.ready;
      CW.service.ready = new Promise(function (resolve) {
        var ping = function () {
          return fetch(SVC + '/ping', { cache: 'no-store' }).then(function (r) { return r.ok; }).catch(function () { return false; });
        };
        // Store edition: Samsung allows services only to partners, so there is none to start.
        if (window.CW_EDITION === 'store') { CW.log('store edition: no helper service'); return resolve(false); }
        ping().then(function (up) {
          if (up) return resolve(true);
          if (typeof tizen === 'undefined') return resolve(false);
          try {
            var id = tizen.application.getCurrentApplication().appInfo.packageId + '.Service';
            tizen.application.launchAppControl(new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/service'), id,
              function () { CW.log('helper service launched'); }, function (e) { CW.log('helper service launch failed: ' + e.message); });
          } catch (e) { CW.log('helper service: ' + e.message); return resolve(false); }
          var tries = 0;
          (function again() {
            ping().then(function (ok) {
              if (ok) { CW.log('helper service up'); return resolve(true); }
              if (++tries > 25) { CW.log('helper service did not answer'); return resolve(false); }
              setTimeout(again, 200);
            });
          })();
        });
      });
      return CW.service.ready;
    },
    // Logs in on the service side and returns the named cookie's value (or throws)
    cookieLogin: function (url, body, cookie, contentType) {
      return CW.service.start().then(function (up) {
        if (!up) throw new Error('no helper service');
        return fetch(SVC + '/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: url, body: body, cookie: cookie, contentType: contentType || 'application/json' })
        }).then(function (r) { return r.json(); });
      });
    },
    // URL that reaches `url` (a base or a full URL) through the service relay
    via: function (url) { return SVC + '/p/' + encodeURIComponent(CW.originOf(url)) + url.replace(/^https?:\/\/[^\/]+/, ''); },
    wsVia: function (url) { return CW.service.via(url).replace(/^http/, 'ws'); },
    // Headers the relay adds for this origin (for <img>, <video>, WebSocket that can't send headers)
    setAuth: function (url, headers) {
      return fetch(SVC + '/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin: CW.originOf(url), headers: headers }) }).then(function (r) { return r.ok; });
    },
    // Private debug builds: forward the log to the service and serve it on the LAN (port 8096)
    enableDebug: function () {
      return CW.service.start().then(function (up) {
        if (!up) return;
        fetch(SVC + '/debug', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"on":true}' });
        CW.outbox = CW.diag.slice();          // everything logged so far, then each new line
        setInterval(function () {
          if (!CW.outbox.length) return;
          var lines = CW.outbox.splice(0, CW.outbox.length);
          fetch(SVC + '/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lines: lines }) })
            .catch(function () {});
        }, 1500);
      });
    }
  };
  CW.originOf = function (url) { return String(url).replace(/^((?:https?|wss?):\/\/[^\/?#]+).*$/, '$1'); };

  // ---- MD5 (Blue Iris login). Compact public-domain style implementation. ----
  CW.md5 = function (str) {
    function add(x, y) { var l = (x & 0xffff) + (y & 0xffff); return (((x >> 16) + (y >> 16) + (l >> 16)) << 16) | (l & 0xffff); }
    function rol(n, c) { return (n << c) | (n >>> (32 - c)); }
    function cmn(q, a, b, x, s, t) { return add(rol(add(add(a, q), add(x, t)), s), b); }
    function ff(a, b, c, d, x, s, t) { return cmn((b & c) | (~b & d), a, b, x, s, t); }
    function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & ~d), a, b, x, s, t); }
    function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
    function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | ~d), a, b, x, s, t); }
    var s = unescape(encodeURIComponent(str)), n = s.length, i;
    var w = new Array(((n + 8) >> 6) + 1 << 4).fill(0);
    for (i = 0; i < n; i++) w[i >> 2] |= s.charCodeAt(i) << ((i % 4) * 8);
    w[n >> 2] |= 0x80 << ((n % 4) * 8);
    w[w.length - 2] = n * 8;
    var a = 1732584193, b = -271733879, c = -1732584194, d = 271733878;
    for (i = 0; i < w.length; i += 16) {
      var oa = a, ob = b, oc = c, od = d;
      a = ff(a, b, c, d, w[i], 7, -680876936); d = ff(d, a, b, c, w[i + 1], 12, -389564586); c = ff(c, d, a, b, w[i + 2], 17, 606105819); b = ff(b, c, d, a, w[i + 3], 22, -1044525330);
      a = ff(a, b, c, d, w[i + 4], 7, -176418897); d = ff(d, a, b, c, w[i + 5], 12, 1200080426); c = ff(c, d, a, b, w[i + 6], 17, -1473231341); b = ff(b, c, d, a, w[i + 7], 22, -45705983);
      a = ff(a, b, c, d, w[i + 8], 7, 1770035416); d = ff(d, a, b, c, w[i + 9], 12, -1958414417); c = ff(c, d, a, b, w[i + 10], 17, -42063); b = ff(b, c, d, a, w[i + 11], 22, -1990404162);
      a = ff(a, b, c, d, w[i + 12], 7, 1804603682); d = ff(d, a, b, c, w[i + 13], 12, -40341101); c = ff(c, d, a, b, w[i + 14], 17, -1502002290); b = ff(b, c, d, a, w[i + 15], 22, 1236535329);
      a = gg(a, b, c, d, w[i + 1], 5, -165796510); d = gg(d, a, b, c, w[i + 6], 9, -1069501632); c = gg(c, d, a, b, w[i + 11], 14, 643717713); b = gg(b, c, d, a, w[i], 20, -373897302);
      a = gg(a, b, c, d, w[i + 5], 5, -701558691); d = gg(d, a, b, c, w[i + 10], 9, 38016083); c = gg(c, d, a, b, w[i + 15], 14, -660478335); b = gg(b, c, d, a, w[i + 4], 20, -405537848);
      a = gg(a, b, c, d, w[i + 9], 5, 568446438); d = gg(d, a, b, c, w[i + 14], 9, -1019803690); c = gg(c, d, a, b, w[i + 3], 14, -187363961); b = gg(b, c, d, a, w[i + 8], 20, 1163531501);
      a = gg(a, b, c, d, w[i + 13], 5, -1444681467); d = gg(d, a, b, c, w[i + 2], 9, -51403784); c = gg(c, d, a, b, w[i + 7], 14, 1735328473); b = gg(b, c, d, a, w[i + 12], 20, -1926607734);
      a = hh(a, b, c, d, w[i + 5], 4, -378558); d = hh(d, a, b, c, w[i + 8], 11, -2022574463); c = hh(c, d, a, b, w[i + 11], 16, 1839030562); b = hh(b, c, d, a, w[i + 14], 23, -35309556);
      a = hh(a, b, c, d, w[i + 1], 4, -1530992060); d = hh(d, a, b, c, w[i + 4], 11, 1272893353); c = hh(c, d, a, b, w[i + 7], 16, -155497632); b = hh(b, c, d, a, w[i + 10], 23, -1094730640);
      a = hh(a, b, c, d, w[i + 13], 4, 681279174); d = hh(d, a, b, c, w[i], 11, -358537222); c = hh(c, d, a, b, w[i + 3], 16, -722521979); b = hh(b, c, d, a, w[i + 6], 23, 76029189);
      a = hh(a, b, c, d, w[i + 9], 4, -640364487); d = hh(d, a, b, c, w[i + 12], 11, -421815835); c = hh(c, d, a, b, w[i + 15], 16, 530742520); b = hh(b, c, d, a, w[i + 2], 23, -995338651);
      a = ii(a, b, c, d, w[i], 6, -198630844); d = ii(d, a, b, c, w[i + 7], 10, 1126891415); c = ii(c, d, a, b, w[i + 14], 15, -1416354905); b = ii(b, c, d, a, w[i + 5], 21, -57434055);
      a = ii(a, b, c, d, w[i + 12], 6, 1700485571); d = ii(d, a, b, c, w[i + 3], 10, -1894986606); c = ii(c, d, a, b, w[i + 10], 15, -1051523); b = ii(b, c, d, a, w[i + 1], 21, -2054922799);
      a = ii(a, b, c, d, w[i + 8], 6, 1873313359); d = ii(d, a, b, c, w[i + 15], 10, -30611744); c = ii(c, d, a, b, w[i + 6], 15, -1560198380); b = ii(b, c, d, a, w[i + 13], 21, 1309151649);
      a = ii(a, b, c, d, w[i + 4], 6, -145523070); d = ii(d, a, b, c, w[i + 11], 10, -1120210379); c = ii(c, d, a, b, w[i + 2], 15, 718787259); b = ii(b, c, d, a, w[i + 9], 21, -343485551);
      a = add(a, oa); b = add(b, ob); c = add(c, oc); d = add(d, od);
    }
    var hex = '';
    [a, b, c, d].forEach(function (v) { for (var j = 0; j < 4; j++) hex += ('0' + ((v >> (j * 8)) & 255).toString(16)).slice(-2); });
    return hex;
  };
})();
