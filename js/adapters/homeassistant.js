/* Home Assistant camera entities (any integration: Frigate, UniFi, Reolink, generic RTSP, ...).
 *   auth   long-lived access token (Profile -> Security -> Long-lived access tokens), Bearer header
 *   list   GET /api/states -> entities "camera.*" with attributes.access_token + friendly_name
 *   video  GET /api/camera_proxy_stream/<entity>?token=<entity access_token>  (MJPEG)
 *   still  GET /api/camera_proxy/<entity>?token=<entity access_token>
 * The per-entity access_token rotates every ~5 minutes, so the camera list is re-read every 4.
 * Status: written from Home Assistant's REST API docs; not yet tested against a real install.
 */
(function () {
  'use strict';
  var CW = window.CW;

  CW.registerAdapter({
    id: 'homeassistant',
    name: 'Home Assistant',
    fields: 'long-lived token',

    probe: function (base, root) {
      if (/Home Assistant/i.test(root.html)) return true;
      return CW.http(base + '/api/', { timeout: 4000 }).then(function (r) {
        return r.status === 401 && /home-assistant|hass/i.test(root.html);
      }).catch(function () { return false; });
    },

    connect: function (src) {
      if (!src.token) return Promise.reject(new Error('Home Assistant needs a long-lived token (Profile → Security)'));
      var s = { base: src.url, headers: { Authorization: 'Bearer ' + src.token } };
      return CW.json(s.base + '/api/states', { headers: s.headers }).then(function (states) {
        s.states = states || [];
        return s;
      }, function (e) {
        if (e.status === 401) throw new Error('Home Assistant rejected the token');
        throw e;
      });
    },

    cameras: function (s) {
      return s.states.filter(function (e) {
        return e.entity_id.indexOf('camera.') === 0 && e.state !== 'unavailable' && e.attributes && e.attributes.access_token;
      }).map(function (e) {
        var t = '?token=' + encodeURIComponent(e.attributes.access_token);
        return {
          id: e.entity_id,
          name: e.attributes.friendly_name || e.entity_id,
          snapshot: { url: s.base + '/api/camera_proxy/' + e.entity_id + t },
          streams: [{ label: 'Main', modes: [{ kind: 'mjpeg', url: s.base + '/api/camera_proxy_stream/' + e.entity_id + t }] }]
        };
      });
    },
    refreshMs: 4 * 60 * 1000
  });
})();
