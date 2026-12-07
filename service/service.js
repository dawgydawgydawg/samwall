/* Samwall TV helper service (runs on the TV's Node.js web-service runtime, next to the UI).
 * Listens on 127.0.0.1:8095. Jobs a web page on the TV cannot do itself:
 *
 *   POST /login   {url, body, contentType, cookie}  -> {status, value}
 *       Performs a login and returns the named cookie's value from Set-Cookie (e.g. Frigate's HTTP-only
 *       frigate_token), so the UI can use it as a Bearer token.
 *   POST /auth    {origin, headers}
 *       Remembers headers (e.g. Authorization) to add to every relayed request for that origin, so plain
 *       <img>/<video>/WebSocket, which cannot send headers, can still reach a logged-in NVR.
 *   ANY  /p/<url-encoded origin>/<path?query>
 *       Relays a request (streams the reply, adds CORS). Accepts self-signed certificates.
 *       WebSocket upgrades on the same path are relayed too (Frigate/go2rtc MSE live video).
 *   POST /log     {lines: [...]}   keeps the UI's last 500 log lines
 *   POST /debug   {on: true}       also serves GET /log read-only on 0.0.0.0:8096 (private debug builds)
 *   GET  /ping    -> "camwall"
 *
 * Written in ES5 for older TV Node runtimes (Tizen 3-5 ship Node 4).
 */
'use strict';

var http = require('http');
var https = require('https');
var net = require('net');
var tls = require('tls');
var urlLib = require('url');
var fs = require('fs');
var pathLib = require('path');

var PORT = 8095, DEBUG_PORT = 8096;
var server = null, debugServer = null;
var PASS_HEADERS = ['authorization', 'content-type', 'x-csrf-token', 'accept', 'range'];
var authByOrigin = {};
var logLines = [];

function log(s) {
  logLines.push(new Date().toISOString().slice(11, 19) + ' [svc] ' + s);
  if (logLines.length > 500) logLines.splice(0, logLines.length - 500);
}

function cors(extra) {
  var h = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-CSRF-TOKEN, Accept, Range',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Expose-Headers': 'Content-Type'
  };
  for (var k in extra || {}) h[k] = extra[k];
  return h;
}

function readBody(req, cb) {
  var chunks = [];
  req.on('data', function (c) { chunks.push(c); });
  req.on('end', function () { cb(Buffer.concat(chunks)); });
}
function buf(s) { return Buffer.from ? Buffer.from(s, 'utf8') : new Buffer(s, 'utf8'); }
function json(res, code, obj) { res.writeHead(code, cors({ 'Content-Type': 'application/json' })); res.end(JSON.stringify(obj)); }

// "/p/<origin>/<rest>" -> { origin, target }
function relayTarget(reqUrl) {
  var m = reqUrl.match(/^\/p\/([^\/?]+)(.*)$/);
  if (!m) return null;
  var origin = decodeURIComponent(m[1]);
  var rest = m[2] || '/';
  if (rest.charAt(0) !== '/') rest = '/' + rest;
  return { origin: origin, target: origin + rest };
}

function outbound(target, method, headers, body, cb) {
  var u = urlLib.parse(target);
  var mod = u.protocol === 'https:' ? https : http;
  var r = mod.request({
    protocol: u.protocol, hostname: u.hostname, port: u.port, path: u.path, method: method,
    headers: headers, rejectUnauthorized: false
  }, function (res) { cb(null, res); });
  r.on('error', function (e) { cb(e); });
  r.setTimeout(15000, function () { r.abort(); });
  if (body && body.length) r.write(body);
  r.end();
  return r;
}

function handle(req, res) {
  var path = req.url.split('?')[0];
  if (req.method === 'OPTIONS') { res.writeHead(204, cors()); return res.end(); }
  if (path === '/ping') { res.writeHead(200, cors({ 'Content-Type': 'text/plain' })); return res.end('camwall'); }

  if (req.method === 'POST' && (path === '/login' || path === '/auth' || path === '/log' || path === '/debug')) {
    return readBody(req, function (raw) {
      var p;
      try { p = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }

      if (path === '/auth') { authByOrigin[p.origin] = p.headers || {}; log('auth set for ' + p.origin); return json(res, 200, { ok: true }); }
      if (path === '/log') { (p.lines || []).forEach(function (l) { logLines.push(String(l)); }); if (logLines.length > 500) logLines.splice(0, logLines.length - 500); return json(res, 200, { ok: true }); }
      if (path === '/debug') { if (p.on) startDebug(); return json(res, 200, { ok: true, port: DEBUG_PORT }); }

      // /login
      var body = buf(p.body || '');
      var headers = { 'Content-Type': p.contentType || 'application/json', 'Content-Length': body.length, 'X-CSRF-TOKEN': '1' };
      outbound(p.url, 'POST', headers, body, function (err, up) {
        if (err) { log('login ' + p.url + ' error ' + err.message); return json(res, 502, { error: err.message }); }
        var value = null;
        (up.headers['set-cookie'] || []).forEach(function (c) {
          var m = c.match(new RegExp('(?:^|;\\s*)' + p.cookie + '=([^;]+)'));
          if (m) value = m[1];
        });
        up.resume();
        log('login ' + p.url + ' -> ' + up.statusCode + (value ? ' (token)' : ''));
        json(res, 200, { status: up.statusCode, value: value });
      });
    });
  }

  var t = relayTarget(req.url);
  if (t) {
    return readBody(req, function (body) {
      var headers = {};
      PASS_HEADERS.forEach(function (h) { if (req.headers[h]) headers[h] = req.headers[h]; });
      var extra = authByOrigin[t.origin] || {};
      for (var k in extra) if (!headers[k.toLowerCase()]) headers[k.toLowerCase()] = extra[k];
      if (body.length) headers['content-length'] = body.length;
      var upReq = outbound(t.target, req.method, headers, body, function (err, up) {
        if (err) { log('relay ' + req.method + ' ' + t.target.split('?')[0] + ' error ' + err.message); res.writeHead(502, cors()); return res.end(err.message); }
        var h = {};
        ['content-type', 'content-length', 'cache-control'].forEach(function (k) { if (up.headers[k]) h[k] = up.headers[k]; });
        res.writeHead(up.statusCode, cors(h));
        up.pipe(res);
      });
      res.on('close', function () { try { upReq.abort(); } catch (e) {} });   // viewer closed an MJPEG stream
    });
  }

  res.writeHead(404, cors());
  res.end();
}

// WebSocket relay: replay the upgrade request to the NVR with the stored auth headers, then pipe bytes.
function upgrade(req, socket, head) {
  var t = relayTarget(req.url);
  if (!t) return socket.destroy();
  var u = urlLib.parse(t.target);
  var secure = u.protocol === 'https:' || u.protocol === 'wss:';
  var port = +u.port || (secure ? 443 : 80);
  var up = secure ? tls.connect({ host: u.hostname, port: port, servername: u.hostname, rejectUnauthorized: false })
                  : net.connect({ host: u.hostname, port: port });
  var ready = secure ? 'secureConnect' : 'connect';
  up.on(ready, function () {
    var lines = ['GET ' + u.path + ' HTTP/1.1', 'Host: ' + u.host];
    ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions']
      .forEach(function (h) { if (req.headers[h]) lines.push(h + ': ' + req.headers[h]); });
    var extra = authByOrigin[t.origin] || {};
    for (var k in extra) lines.push(k + ': ' + extra[k]);
    up.write(lines.join('\r\n') + '\r\n\r\n');
    if (head && head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
    log('ws relay open ' + u.pathname + (u.query ? '?' + u.query.replace(/token=[^&]*/, 'token=…') : ''));
  });
  var close = function (why) { return function (e) { if (e) log('ws relay ' + why + ': ' + (e.message || e)); try { up.destroy(); } catch (x) {} try { socket.destroy(); } catch (x) {} }; };
  up.on('error', close('upstream error'));
  socket.on('error', close('client error'));
  up.on('end', close());
  socket.on('end', close());
}

// The LAN log listener exists only in private builds (they carry provision.json). The store build never opens it.
var PRIVATE_BUILD = (function () {
  try { return fs.existsSync(pathLib.join(__dirname, '..', 'provision.json')); } catch (e) { return false; }
})();

function startDebug(force) {
  if (debugServer || !(PRIVATE_BUILD || force)) return;
  debugServer = http.createServer(function (req, res) {
    if (req.url.split('?')[0] !== '/log') { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(logLines.join('\n') + '\n');
  });
  debugServer.on('error', function (e) { log('debug listener: ' + e.message); });
  debugServer.listen(DEBUG_PORT, '0.0.0.0');
  log('debug log served on :' + DEBUG_PORT + '/log');
}

module.exports.onStart = function () {
  if (server) return;
  server = http.createServer(handle);
  server.on('upgrade', upgrade);
  server.on('error', function (e) { log('server: ' + e.message); });
  server.listen(PORT, '127.0.0.1');
  log('listening on 127.0.0.1:' + PORT + ' (node ' + process.version + ')');
};

module.exports.onRequest = function () { module.exports.onStart(); };

module.exports.onExit = function () {
  if (server) { server.close(); server = null; }
  if (debugServer) { debugServer.close(); debugServer = null; }
};

// Run on a computer for testing: node service/service.js [--debug]
if (require.main === module) { module.exports.onStart(); if (process.argv.indexOf('--debug') > 0) startDebug(true); }
