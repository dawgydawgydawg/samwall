/* go2rtc on its own (also what Scrypted and many HA installs run). Default port 1984.
 *   list   GET  /api/streams           -> {name: {...}}
 *   video  POST /api/webrtc?src=<name> (SDP offer/answer), GET /api/stream.mjpeg?src=<name>
 *   still  GET  /api/frame.jpeg?src=<name>
 * Optional basic auth (go2rtc api.username/password). Streams named "<cam>_sub" become that camera's
 * second stream instead of a separate tile.
 * Status: written from go2rtc's API docs; not yet tested against a real install.
 */
(function () {
  'use strict';
  var CW = window.CW;

  CW.registerAdapter({
    id: 'go2rtc',
    name: 'go2rtc',
    fields: 'optional user + password',

    probe: function (base, root) {
      if (/go2rtc/i.test(root.html)) return true;
      return CW.json(base + '/api', { timeout: 4000 })
        .then(function (j) { return !!(j && (j.version || j.config_path)); })
        .catch(function () { return false; });
    },

    connect: function (src) {
      var s = { base: src.url, headers: src.user ? CW.basicAuth(src.user, src.pass) : null };
      return CW.json(s.base + '/api/streams', { headers: s.headers || {} }).then(function (streams) {
        s.streams = streams || {};
        return s;
      }, function (e) {
        if (e.status === 401) throw new Error('go2rtc wants a user and password');
        throw e;
      });
    },

    cameras: function (s) {
      var names = Object.keys(s.streams).sort();
      var main = names.filter(function (n) { return !/_sub$/.test(n); });
      return main.map(function (n) {
        var list = [n];
        if (names.indexOf(n + '_sub') >= 0) list.push(n + '_sub');
        return {
          id: n,
          name: n.replace(/_/g, ' '),
          snapshot: { url: s.base + '/api/frame.jpeg?src=' + encodeURIComponent(list[list.length - 1]), headers: s.headers },
          streams: list.map(function (st, i) {
            return {
              label: i ? 'Sub' : 'Main',
              modes: [
                { kind: 'webrtc', url: s.base + '/api/webrtc?src=' + encodeURIComponent(st), headers: s.headers },
                { kind: 'mjpeg', url: s.base + '/api/stream.mjpeg?src=' + encodeURIComponent(st), headers: s.headers }
              ]
            };
          })
        };
      });
    }
  });
})();
