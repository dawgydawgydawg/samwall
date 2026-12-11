/* Frigate NVR (0.14+ with its own login on port 8971, or 0.13-/port 5000 without login).
 * Tested against Frigate 0.18.2.
 *   login   POST /api/login {user,password}  -> JWT in an HTTP-only cookie: the on-TV helper reads it (full edition).
 *           Without the helper (store edition): HTTP basic auth (Frigate behind a reverse proxy), then the
 *           device's cookie jar, or paste a JWT as the token to use a Bearer header.
 *   list    GET  /api/config  -> cameras{name: {enabled, live.streams, ui.order}}
 *   video   WS   /live/mse/api/ws?src=<stream>     (go2rtc MSE; only via the on-TV helper, which adds the token)
 *           POST /api/go2rtc/webrtc?src=<stream>   (go2rtc WebRTC, full resolution)
 *           GET  /api/<camera>?fps=10&h=720         (Frigate's MJPEG feed, detect resolution)
 *   still   GET  /api/<camera>/latest.jpg?h=360
 * Frigate rejects cross-origin requests that lack an X-CSRF-TOKEN header (any value).
 */
(function () {
  'use strict';
  var CW = window.CW;

  CW.registerAdapter({
    id: 'frigate',
    name: 'Frigate',
    fields: 'user + password',

    probe: function (base, root) {
      if (/<title>\s*Frigate/i.test(root.html) || /frigate/i.test(root.html.slice(0, 4000))) return true;
      return CW.http(base + '/api/version', { timeout: 4000 }).then(function (r) {
        // 401 with Frigate's JSON body, or a bare version string like "0.18.2-abc"
        return r.text().then(function (t) { return /^0\.\d+\.\d+/.test(t) || (r.status === 401 && /unauthor/i.test(t) && /frigate/i.test(root.html)); });
      }).catch(function () { return false; });
    },

    connect: function (src) {
      var base = src.url;
      var headers = { 'X-CSRF-TOKEN': '1' };
      if (src.token) headers.Authorization = 'Bearer ' + src.token;
      var s = { base: base, headers: headers };
      var tryConfig = function () { return CW.json(base + '/api/config', { headers: headers }); };

      if (src.token || !src.user) {
        return tryConfig().then(function (cfg) { s.config = cfg; return s; }, function (e) {
          if (e.status === 401) throw new Error('Frigate wants a login: enter user and password');
          throw e;
        });
      }
      // Preferred: the on-TV helper logs in and hands back the HTTP-only token -> Bearer header.
      var body = JSON.stringify({ user: src.user, password: src.pass || '' });
      return CW.service.cookieLogin((src.realUrl || base) + '/api/login', body, 'frigate_token').then(function (r) {
        if (r.status === 401) throw new Error('Frigate: wrong user or password');
        if (r.status === 429) throw new Error('Frigate: too many login attempts, wait a minute');
        if (!r.value) throw new Error('Frigate login via helper: HTTP ' + r.status + ', no token');
        CW.log('frigate: token via helper service');
        headers.Authorization = 'Bearer ' + r.value;
        s.real = src.realUrl || base;
        s.helper = true;
        return CW.service.setAuth(s.real, { Authorization: headers.Authorization, 'X-CSRF-TOKEN': '1' })
          .then(tryConfig).then(function (cfg) { s.config = cfg; return s; });
      }, function (e) {
        CW.log('frigate: helper login unavailable (' + e.message + '), trying basic auth, then cookie login');
        return basicLogin().catch(function () { return cookieLogin(); }).catch(function (e2) {
          if (window.CW_EDITION === 'store' && /cookie|HTTP 4/.test(e2.message)) {
            throw new Error('This Frigate needs its own login, which only the sideloaded Samwall can do. ' +
              'Use Frigate\'s port 5000 or go2rtc (port 1984) on your network, or a reverse proxy with basic auth.');
          }
          throw e2;
        });
      });

      // Frigate behind a reverse proxy with HTTP basic auth (or port 5000 behind one): send the login with every request.
      function basicLogin() {
        var h = Object.assign({}, headers, { Authorization: 'Basic ' + btoa(unescape(encodeURIComponent(src.user + ':' + (src.pass || '')))) });
        return CW.json(base + '/api/config', { headers: h }).then(function (cfg) {
          CW.log('frigate: basic auth ok');
          headers.Authorization = h.Authorization;
          s.config = cfg; return s;
        });
      }

      function cookieLogin() {
      return CW.postJson(base + '/api/login', { user: src.user, password: src.pass || '' }, headers)
        .then(function (r) {
          if (r.status === 401) throw new Error('Frigate: wrong user or password');
          if (r.status === 429) throw new Error('Frigate: too many login attempts, wait a minute');
          if (!r.ok) throw new Error('Frigate login: HTTP ' + r.status);
          CW.log('frigate: login ok, checking the session cookie is sent back');
          return tryConfig();
        })
        .then(function (cfg) { s.config = cfg; s.cookie = true; return s; }, function (e) {
          if (e.status === 401) {
            throw new Error('Logged in, but this device did not send Frigate\'s session cookie back. ' +
              'See Diagnostics for the token workaround.');
          }
          throw e;
        });
      }
    },

    // Frigate tokens last auth.session_length (default 24 h): log in again twice a day.
    refreshMs: 12 * 60 * 60 * 1000,

    cameras: function (s) {
      var cams = s.config.cameras || {};
      var names = Object.keys(cams).filter(function (n) {
        var c = cams[n];
        return c.enabled !== false && !(c.ui && c.ui.dashboard === false);
      });
      names.sort(function (a, b) { return ((cams[a].ui || {}).order || 0) - ((cams[b].ui || {}).order || 0); });
      var auth = s.cookie ? { cookie: true } : {};
      return names.map(function (n) {
        var c = cams[n];
        var live = (c.live && c.live.streams) || {};
        var labels = Object.keys(live);
        if (!labels.length) { live = { Main: n }; labels = ['Main']; }
        var mjpegPath = '/api/' + encodeURIComponent(n) + '?fps=10&h=720';
        // With the on-TV helper holding the token, plain <img>/<video>/WebSocket go through its relay.
        var mjpeg = s.helper ? { kind: 'mjpeg', url: CW.service.via(s.real + mjpegPath) }
                             : Object.assign({ kind: 'mjpeg', url: s.base + mjpegPath, headers: s.headers }, auth);
        return {
          id: n,
          name: c.friendly_name || prettify(n),     // the name the owner gave it in Frigate, if any
          // picture shape from the detect size (Frigate's snapshots and MJPEG use it); learnt from the picture otherwise
          aspect: c.detect && c.detect.width && c.detect.height ? c.detect.width / c.detect.height : 0,
          // Live grid tile: small, low-fps MJPEG through the helper relay (plain <img>, no video decoder used)
          gridLive: s.helper ? CW.service.via(s.real + '/api/' + encodeURIComponent(n) + '?fps=5&h=360') : null,
          snapshot: { url: s.base + '/api/' + encodeURIComponent(n) + '/latest.jpg?h=360', headers: s.headers },
          streams: labels.map(function (label) {
            return {
              label: label,
              // WebRTC first (full resolution; works on Tizen 8). MSE last: Tizen 8 never opens a MediaSource here.
              modes: [{ kind: 'webrtc', url: s.base + '/api/go2rtc/webrtc?src=' + encodeURIComponent(live[label]), headers: s.headers }, mjpeg]
                .concat(s.helper ? [{ kind: 'mse', url: CW.service.wsVia(s.real + '/live/mse/api/ws?src=' + encodeURIComponent(live[label])) }] : [])
            };
          })
        };
      });
    }
  });

  function prettify(n) { return n.replace(/_+$/, '').replace(/_/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); }); }
})();
