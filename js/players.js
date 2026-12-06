/* Samwall players. Every NVR adapter describes video as "modes"; these turn a mode into pixels.
 *
 *   { kind: 'webrtc', url, headers }   go2rtc-style HTTP offer/answer (Frigate, go2rtc)
 *   { kind: 'mjpeg',  url, headers }   multipart JPEG stream; read via fetch when headers or cookies matter
 *   { kind: 'hls',    url }            native <video> HLS (Tizen plays it; desktop Chrome does not)
 *   snapshot: { url, headers }         single JPEG, polled for the grid
 *
 * play() resolves once the first frame is on screen and rejects otherwise, so the caller can fall
 * back to the next mode.
 */
(function () {
  'use strict';
  var CW = window.CW;

  CW.play = function (container, mode) {
    var fn = { mse: playMse, webrtc: playWebRTC, mjpeg: playMjpeg, hls: playHls }[mode.kind];
    if (!fn) return Promise.reject(new Error('unknown mode ' + mode.kind));
    container.innerHTML = '';
    return fn(container, mode);
  };

  // ---------- MSE over WebSocket (go2rtc protocol, what Frigate's own UI uses) ----------
  // Client sends {type:"mse", value:"<codecs it can play>"}; server answers {type:"mse", value:"<mime>"}
  // and then streams fragmented MP4 as binary messages. Decoded by the TV's hardware video decoder.
  var MSE_CODECS = ['avc1.640029', 'avc1.64002A', 'avc1.640033', 'hvc1.1.6.L153.B0', 'mp4a.40.2', 'mp4a.40.5', 'flac', 'opus'];
  function playMse(container, mode) {
    if (typeof MediaSource === 'undefined') return Promise.reject(new Error('MediaSource not supported here'));
    if (CW.mseBroken) return Promise.reject(new Error('MediaSource did not open earlier on this device'));
    var codecs = MSE_CODECS.filter(function (c) { return MediaSource.isTypeSupported('video/mp4; codecs="' + c + '"'); });
    CW.log('mse: device codecs ' + codecs.join(','));
    var video = makeVideo(container);
    var ms = new MediaSource();
    var ws = null, sb = null, queue = [], stopped = false, bytes = 0;
    var handle = { stop: function () {
      stopped = true;
      try { ws && ws.close(); } catch (e) {}
      try { if (ms.readyState === 'open') ms.endOfStream(); } catch (e) {}
      video.removeAttribute('src'); try { video.load(); } catch (e) {} video.remove();
    } };
    video.src = URL.createObjectURL(ms);

    var opened = new Promise(function (resolve, reject) {
      var t = setTimeout(function () {
        if (!ws) CW.mseBroken = true;
        reject(new Error('MSE: ' + (ws ? 'no stream header from server' : 'MediaSource never opened') + ' in 8 s'));
      }, 8000);
      var ok = resolve; resolve = function () { clearTimeout(t); ok(); };
      ms.addEventListener('sourceopen', function () {
        CW.log('mse: sourceopen, connecting socket');
        ws = new WebSocket(mode.url);
        ws.binaryType = 'arraybuffer';
        ws.onopen = function () { CW.log('mse: socket open'); ws.send(JSON.stringify({ type: 'mse', value: codecs.join(',') })); };
        ws.onerror = function () { reject(new Error('WebSocket error')); };
        ws.onclose = function (ev) { if (!stopped) { CW.log('mse: socket closed code ' + ev.code + ' after ' + bytes + ' bytes'); reject(new Error('socket closed (' + ev.code + ')')); } };
        ws.onmessage = function (ev) {
          if (typeof ev.data === 'string') {
            var msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
            if (msg.type === 'mse') {
              CW.log('mse: server mime ' + msg.value);
              try { sb = ms.addSourceBuffer(msg.value); } catch (e) { return reject(new Error('cannot play ' + msg.value + ': ' + e.message)); }
              sb.mode = 'segments';
              sb.addEventListener('updateend', pump);
              resolve();
            } else if (msg.type === 'error') {
              reject(new Error('server: ' + msg.value));
            }
            return;
          }
          bytes += ev.data.byteLength;
          queue.push(ev.data);
          pump();
        };
      }, { once: true });
    });

    function pump() {
      if (!sb || sb.updating || stopped) return;
      if (queue.length) {
        try { sb.appendBuffer(queue.shift()); } catch (e) { CW.log('mse: append failed ' + e.name + ' ' + e.message); queue = []; }
        return;
      }
      // Stay at the live edge and keep the buffer short (TV memory)
      var b = sb.buffered;
      if (b.length) {
        var end = b.end(b.length - 1);
        if (video.currentTime < end - 2) video.currentTime = end - 0.5;
        if (end - b.start(0) > 20) { try { sb.remove(b.start(0), end - 10); } catch (e) {} }
      }
    }

    return opened.then(function () { return firstFrame(video, 10000, function () { return stopped; }); })
      .then(function () { CW.log('mse: playing ' + video.videoWidth + 'x' + video.videoHeight); })
      .then(function () { return handle; }, function (e) { handle.stop(); throw e; });
  }

  // ---------- WebRTC (non-trickle: gather ICE, POST the offer SDP, apply the answer) ----------
  function playWebRTC(container, mode) {
    if (typeof RTCPeerConnection === 'undefined') return Promise.reject(new Error('WebRTC not supported here'));
    var video = makeVideo(container);
    var pc = new RTCPeerConnection({ iceServers: [] });   // LAN: host candidates are enough
    var stopped = false;
    var handle = { stop: function () { stopped = true; try { pc.close(); } catch (e) {} video.srcObject = null; } };
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });
    var stream = new MediaStream();
    pc.ontrack = function (ev) { stream.addTrack(ev.track); video.srcObject = stream; };

    return pc.createOffer().then(function (offer) { return pc.setLocalDescription(offer); })
      .then(function () { return waitIce(pc, 2500); })
      .then(function () {
        CW.log('webrtc: offer video codecs ' + sdpCodecs(pc.localDescription.sdp) + ', candidates ' + (pc.localDescription.sdp.match(/a=candidate/g) || []).length);
        pc.onconnectionstatechange = function () { CW.log('webrtc: connection ' + pc.connectionState); };
        pc.oniceconnectionstatechange = function () { CW.log('webrtc: ice ' + pc.iceConnectionState); };
        return CW.http(mode.url, {
          method: 'POST', body: pc.localDescription.sdp, timeout: 10000,
          headers: Object.assign({ 'Content-Type': 'application/sdp' }, mode.headers || {})
        });
      })
      .then(function (r) {
        if (!r.ok) throw new Error('offer rejected: HTTP ' + r.status);
        return r.text();
      })
      .then(function (sdp) {
        // go2rtc answers with raw SDP; some proxies wrap it in JSON
        if (sdp.charAt(0) === '{') { try { sdp = JSON.parse(sdp).sdp; } catch (e) {} }
        CW.log('webrtc: answer video codecs ' + sdpCodecs(sdp) + ', candidates ' +
          (sdp.match(/a=candidate:[^\r\n]*/g) || []).map(function (c) { return c.split(' ').slice(2, 6).join(' '); }).join(' | '));
        return pc.setRemoteDescription({ type: 'answer', sdp: sdp });
      })
      .then(function () { return firstFrame(video, 9000, function () { return stopped || pc.connectionState === 'failed'; }); })
      .then(function () { CW.log('webrtc: playing ' + video.videoWidth + 'x' + video.videoHeight); },
            function (e) { CW.log('webrtc: no picture: readyState ' + video.readyState + ', tracks ' + (video.srcObject ? video.srcObject.getTracks().map(function (t) { return t.kind + ':' + t.readyState + (t.muted ? '(muted)' : ''); }).join(',') : 'none')); throw e; })
      .then(function () { return handle; }, function (e) { handle.stop(); throw e; });
  }

  // "H264,VP8" from the video m-section of an SDP
  function sdpCodecs(sdp) {
    var sec = (sdp.split(/\r?\nm=/).filter(function (s) { return /^video/.test(s); })[0]) || '';
    var names = (sec.match(/a=rtpmap:\d+ ([A-Za-z0-9-]+)\//g) || []).map(function (l) { return l.replace(/.* /, '').replace('/', ''); });
    return names.filter(function (n, i) { return names.indexOf(n) === i; }).join(',') || 'none';
  }

  function waitIce(pc, ms) {
    return new Promise(function (resolve) {
      if (pc.iceGatheringState === 'complete') return resolve();
      var t = setTimeout(resolve, ms);
      pc.addEventListener('icegatheringstatechange', function () {
        if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
      });
    });
  }

  // ---------- MJPEG ----------
  function playMjpeg(container, mode) {
    // No custom headers: let <img> do it natively (cheapest on a TV CPU). Auth in the URL works here.
    if (!mode.headers && !mode.cookie) {
      var img = document.createElement('img');
      container.appendChild(img);
      return new Promise(function (resolve, reject) {
        var t = setTimeout(function () { reject(new Error('no MJPEG frame in 8 s')); }, 8000);
        img.onload = function () { clearTimeout(t); resolve({ stop: function () { img.src = ''; img.remove(); } }); };
        img.onerror = function () { clearTimeout(t); reject(new Error('MJPEG stream failed')); };
        img.src = mode.url;
      });
    }
    return playMjpegFetch(container, mode);
  }

  // Reads the multipart stream with fetch (so the login header/cookie goes along) and cuts out each
  // JPEG by its start (FFD8) and end (FFD9) markers.
  function playMjpegFetch(container, mode) {
    var img = document.createElement('img');
    container.appendChild(img);
    var ctrl = new AbortController();
    var lastUrl = null, stopped = false;
    var handle = {
      stop: function () { stopped = true; ctrl.abort(); if (lastUrl) URL.revokeObjectURL(lastUrl); img.remove(); }
    };
    return fetch(mode.url, { headers: mode.headers || {}, credentials: 'include', cache: 'no-store', signal: ctrl.signal })
      .then(function (r) {
        if (!r.ok) throw new Error('MJPEG: HTTP ' + r.status);
        if (!r.body || !r.body.getReader) throw new Error('streaming fetch not supported');
        var reader = r.body.getReader();
        var buf = new Uint8Array(0);
        return new Promise(function (resolve, reject) {
          var first = true, got = 0, t0 = Date.now();
          var t = setTimeout(function () { reject(new Error('no MJPEG frame in 8 s (' + got + ' bytes read)')); }, 8000);
          function pump() {
            reader.read().then(function (res) {
              if (res.done || stopped) { if (first) reject(new Error('MJPEG stream ended after ' + got + ' bytes')); return; }
              if (!got) CW.log('mjpeg: first bytes after ' + (Date.now() - t0) + ' ms');
              got += res.value.length;
              buf = concat(buf, res.value);
              var frame;
              while ((frame = cutJpeg()) !== null) {
                var url = URL.createObjectURL(new Blob([frame], { type: 'image/jpeg' }));
                img.src = url;
                if (lastUrl) URL.revokeObjectURL(lastUrl);
                lastUrl = url;
                if (first) { first = false; clearTimeout(t); resolve(handle); }
              }
              if (buf.length > 8e6) buf = new Uint8Array(0);   // garbage guard
              pump();
            }, function (e) { if (first) reject(e); });
          }
          function cutJpeg() {
            var s = -1, i;
            for (i = 0; i < buf.length - 1; i++) if (buf[i] === 0xff && buf[i + 1] === 0xd8) { s = i; break; }
            if (s < 0) return null;
            for (i = s + 2; i < buf.length - 1; i++) {
              if (buf[i] === 0xff && buf[i + 1] === 0xd9) {
                var f = buf.slice(s, i + 2);
                buf = buf.slice(i + 2);
                return f;
              }
            }
            if (s > 0) buf = buf.slice(s);
            return null;
          }
          pump();
        });
      })
      .catch(function (e) { handle.stop(); throw e; });
  }
  function concat(a, b) { var c = new Uint8Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; }

  // ---------- HLS ----------
  function playHls(container, mode) {
    var video = makeVideo(container);
    video.src = mode.url;
    var handle = { stop: function () { video.removeAttribute('src'); video.load(); video.remove(); } };
    return firstFrame(video, 12000).then(function () { return handle; }, function (e) { handle.stop(); throw e; });
  }

  // ---------- helpers ----------
  function makeVideo(container) {
    var v = document.createElement('video');
    v.autoplay = true; v.muted = true; v.playsInline = true;
    container.appendChild(v);
    return v;
  }
  function firstFrame(video, ms, abort) {
    return new Promise(function (resolve, reject) {
      var start = Date.now();
      video.play && video.play().catch(function () {});
      (function check() {
        if (video.videoWidth > 0 && video.readyState >= 2) return resolve();
        if (video.error) return reject(new Error('video error ' + video.error.code));
        if (abort && abort()) return reject(new Error('connection failed'));
        if (Date.now() - start > ms) return reject(new Error('no video in ' + Math.round(ms / 1000) + ' s'));
        setTimeout(check, 200);
      })();
    });
  }

  // ---------- grid snapshots ----------
  // Fetches each visible tile's JPEG in turn (one request at a time per source keeps a TV happy).
  CW.fetchSnapshot = function (snap) {
    var url = snap.url + (snap.url.indexOf('?') < 0 ? '?' : '&') + '_=' + Date.now();
    return CW.httpOk(url, { headers: snap.headers || {}, timeout: 8000 })
      .then(function (r) { return r.blob(); })
      .then(function (b) {
        if (b.type && b.type.indexOf('image') < 0 && b.size < 2000) throw new Error('not an image (' + b.type + ')');
        return URL.createObjectURL(b);
      });
  };
})();
