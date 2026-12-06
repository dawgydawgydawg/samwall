/* Shinobi CCTV. Default port 8080.
 *   login  POST /?json=true  (mail, pass)  -> {ok, $user: {auth_token, ke}}
 *          or paste "<API key>:<group key>" as the token (Shinobi -> API menu)
 *   list   GET  /<key>/monitor/<group>     -> [{mid, name, mode}]
 *   video  GET  /<key>/hls/<group>/<mid>/s.m3u8 (HLS), /<key>/mjpeg/<group>/<mid> (MJPEG)
 *   still  GET  /<key>/jpeg/<group>/<mid>/s.jpg
 * Monitors in mode "stop" are skipped. HLS/MJPEG need those stream types enabled on the monitor.
 * Status: written from Shinobi's API docs; not yet tested against a real install.
 */
(function () {
  'use strict';
  var CW = window.CW;

  CW.registerAdapter({
    id: 'shinobi',
    name: 'Shinobi',
    fields: 'email + password, or token "apikey:groupkey"',

    probe: function (base, root) { return /Shinobi/i.test(root.html); },

    connect: function (src) {
      var base = src.url;
      var keys;
      if (src.token && src.token.indexOf(':') > 0) {
        var p = src.token.split(':');
        keys = Promise.resolve({ key: p[0], ke: p[1] });
      } else {
        keys = CW.postForm(base + '/?json=true', { mail: src.user || '', pass: src.pass || '' })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!j || !j.ok || !j.$user) throw new Error('Shinobi: wrong email or password');
            return { key: j.$user.auth_token, ke: j.$user.ke };
          });
      }
      return keys.then(function (k) {
        return CW.json(base + '/' + k.key + '/monitor/' + k.ke).then(function (list) {
          if (!Array.isArray(list)) list = list ? [list] : [];
          return { base: base, key: k.key, ke: k.ke, list: list };
        });
      });
    },

    cameras: function (s) {
      var root = s.base + '/' + s.key;
      return s.list.filter(function (m) { return m.mode !== 'stop'; }).map(function (m) {
        var path = '/' + s.ke + '/' + m.mid;
        return {
          id: m.mid,
          name: m.name || m.mid,
          snapshot: { url: root + '/jpeg' + path + '/s.jpg' },
          streams: [{
            label: 'Main',
            modes: [
              { kind: 'hls', url: root + '/hls' + path + '/s.m3u8' },
              { kind: 'mjpeg', url: root + '/mjpeg' + path }
            ]
          }]
        };
      });
    }
  });
})();
