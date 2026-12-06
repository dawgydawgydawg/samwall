/* Agent DVR (the current iSpy). Default port 8090.
 *   list   GET /command/getObjects    -> {cameras: [{id, name, ...}]}
 *   video  GET /video.mjpg?oids=<id>&size=1280x720   (MJPEG)
 *   still  GET /grab.jpg?oid=<id>&size=640x360
 * Local access normally needs no login; when Agent DVR's login is on, enter user + password (basic).
 * Old iSpy 7 (Windows) used a different API and is not supported.
 * Status: written from Agent DVR's API docs; not yet tested against a real install.
 */
(function () {
  'use strict';
  var CW = window.CW;

  CW.registerAdapter({
    id: 'agentdvr',
    name: 'Agent DVR / iSpy',
    fields: 'usually none; user + password if login is on',

    probe: function (base, root) {
      if (/Agent\s*DVR|ispyconnect/i.test(root.html)) return true;
      return CW.json(base + '/command/getStatus', { timeout: 4000 })
        .then(function (j) { return !!j && ('version' in j || 'name' in j); })
        .catch(function () { return false; });
    },

    connect: function (src) {
      var s = { base: src.url, headers: src.user ? CW.basicAuth(src.user, src.pass) : null };
      return CW.json(s.base + '/command/getObjects', { headers: s.headers || {} }).then(function (j) {
        s.objects = j || {};
        return s;
      }, function (e) {
        if (e.status === 401 || e.status === 403) throw new Error('Agent DVR wants a user and password');
        throw e;
      });
    },

    cameras: function (s) {
      var cams = (s.objects.cameras || []).filter(function (c) { return c.data ? c.data.enabled !== false : c.enabled !== false; });
      return cams.map(function (c) {
        var id = c.id;
        return {
          id: String(id),
          name: c.name || ('Camera ' + id),
          snapshot: { url: s.base + '/grab.jpg?oid=' + id + '&size=640x360', headers: s.headers },
          streams: [{
            label: 'Main',
            modes: [{ kind: 'mjpeg', url: s.base + '/video.mjpg?oids=' + id + '&size=1280x720', headers: s.headers }]
          }]
        };
      });
    }
  });
})();
