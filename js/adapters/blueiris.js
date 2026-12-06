/* Blue Iris (Windows). Its web server port is set in Blue Iris settings (often 81).
 *   login  POST /json {cmd:"login"} -> session; then {cmd:"login", session, response: md5(user:session:pass)}
 *   list   POST /json {cmd:"camlist", session}  -> data[{optionValue, optionDisplay, isEnabled, group?}]
 *   video  GET /mjpg/<short>/video.mjpg?session=..   (MJPEG), /h264/<short>/temp.m3u8?session=.. (HLS)
 *   still  GET /image/<short>?w=640&q=60&session=..
 * The session rides in the URL, so plain <img>/<video> can use it with no cookies.
 * Status: written from Blue Iris's JSON API docs; not yet tested against a real install.
 */
(function () {
  'use strict';
  var CW = window.CW;

  function call(base, body) {
    return CW.postJson(base + '/json', body).then(function (r) {
      if (!r.ok) throw new Error('Blue Iris: HTTP ' + r.status);
      return r.json();
    });
  }

  CW.registerAdapter({
    id: 'blueiris',
    name: 'Blue Iris',
    fields: 'user + password',

    probe: function (base, root) {
      if (/Blue\s*Iris/i.test(root.html)) return true;
      return call(base, { cmd: 'login' }).then(function (j) { return !!(j && j.session); }).catch(function () { return false; });
    },

    connect: function (src) {
      var base = src.url;
      return call(base, { cmd: 'login' }).then(function (j) {
        if (!j || !j.session) throw new Error('Blue Iris did not give a session');
        var session = j.session;
        return call(base, { cmd: 'login', session: session, response: CW.md5((src.user || '') + ':' + session + ':' + (src.pass || '')) })
          .then(function (j2) {
            if (!j2 || j2.result !== 'success') throw new Error('Blue Iris: wrong user or password');
            return call(base, { cmd: 'camlist', session: session });
          })
          .then(function (list) { return { base: base, session: session, list: (list && list.data) || [] }; });
      });
    },

    cameras: function (s) {
      var q = 'session=' + encodeURIComponent(s.session);
      return s.list.filter(function (c) {
        // Skip groups ("Index", "@All cameras", entries carrying a group[] list) and disabled cameras
        return c.optionValue && !c.group && c.optionValue.charAt(0) !== '@' && c.optionValue !== 'Index' && c.isEnabled !== false;
      }).map(function (c) {
        var cam = encodeURIComponent(c.optionValue);
        return {
          id: c.optionValue,
          name: c.optionDisplay || c.optionValue,
          snapshot: { url: s.base + '/image/' + cam + '?w=640&q=60&' + q },
          streams: [{
            label: 'Main',
            modes: [
              { kind: 'hls', url: s.base + '/h264/' + cam + '/temp.m3u8?' + q },
              { kind: 'mjpeg', url: s.base + '/mjpg/' + cam + '/video.mjpg?' + q }
            ]
          }]
        };
      });
    }
  });
})();
