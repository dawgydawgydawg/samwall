/* ZoneMinder 1.34+. Address may be the server or its /zm path; both are tried.
 *   login  POST <zm>/api/host/login.json (user, pass) -> {access_token}
 *   list   GET  <zm>/api/monitors.json?token=..    -> {monitors: [{Monitor: {Id, Name, Enabled, Function|Capturing}}]}
 *   video  GET  <zm>/cgi-bin/nph-zms?mode=jpeg&monitor=<id>&maxfps=10&token=..   (MJPEG)
 *   still  GET  <zm>/cgi-bin/nph-zms?mode=single&monitor=<id>&scale=50&token=..
 * With ZoneMinder auth off, user/password can stay empty.
 * Status: written from ZoneMinder's API docs; not yet tested against a real install.
 */
(function () {
  'use strict';
  var CW = window.CW;

  function login(zm, src) {
    if (!src.user) return Promise.resolve({ zm: zm, token: null });
    return CW.postForm(zm + '/api/host/login.json', { user: src.user, pass: src.pass || '' }).then(function (r) {
      if (r.status === 401) throw new Error('ZoneMinder: wrong user or password');
      if (!r.ok) { var e = new Error('ZoneMinder login: HTTP ' + r.status); e.status = r.status; throw e; }
      return r.json();
    }).then(function (j) { return { zm: zm, token: j.access_token || null }; });
  }

  CW.registerAdapter({
    id: 'zoneminder',
    name: 'ZoneMinder',
    fields: 'user + password (if ZoneMinder auth is on)',

    probe: function (base, root) {
      if (/ZoneMinder/i.test(root.html)) return true;
      return CW.http(base + '/zm/api/host/getVersion.json', { timeout: 4000 })
        .then(function (r) { return r.status === 200 || r.status === 401; }).catch(function () { return false; });
    },

    connect: function (src) {
      var base = src.url;
      var first = /\/zm$/.test(base) ? base : base + '/zm';
      var second = first === base ? base.replace(/\/zm$/, '') : base;
      return login(first, src).catch(function (e) {
        if (e.status === 404 || /network/.test(e.message)) return login(second, src);
        throw e;
      }).then(function (s) {
        var tok = s.token ? '?token=' + encodeURIComponent(s.token) : '';
        return CW.json(s.zm + '/api/monitors.json' + tok).then(function (j) { s.list = j.monitors || []; return s; });
      });
    },

    cameras: function (s) {
      var tok = s.token ? '&token=' + encodeURIComponent(s.token) : '';
      return s.list.map(function (x) { return x.Monitor || x; }).filter(function (m) {
        var fn = m.Capturing || m.Function;
        return String(m.Enabled) !== '0' && fn !== 'None';
      }).map(function (m) {
        var zms = s.zm + '/cgi-bin/nph-zms?monitor=' + m.Id;
        return {
          id: String(m.Id),
          name: m.Name || ('Monitor ' + m.Id),
          snapshot: { url: zms + '&mode=single&scale=50' + tok },
          streams: [{ label: 'Main', modes: [{ kind: 'mjpeg', url: zms + '&mode=jpeg&scale=100&maxfps=10' + tok }] }]
        };
      });
    },
    refreshMs: 50 * 60 * 1000   // ZoneMinder access tokens last about an hour
  });
})();
