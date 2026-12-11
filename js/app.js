/* Samwall app: sources -> cameras -> grid -> fullscreen, driven by a TV remote. */
(function () {
  'use strict';
  var CW = window.CW;
  var $ = function (id) { return document.getElementById(id); };

  var state = CW.load();             // { sources: [{id,type,url,user,pass,token,name}], last }
  var live = {};                     // source id -> { adapter, session, cams, error }
  var cams = [];                     // flat [{ src, cam }]
  var screen = null, prevScreen = null;
  var snapTimer = null, refreshTimers = [];
  var full = { idx: 0, stream: 0, mode: 0, handle: null, token: 0, osdTimer: null, watchdog: null, zoom: null };

  // Screen care for OLED TVs: after IDLE_MS without a remote press on the grid or a camera, go fullscreen
  // and move to the next camera every state.careSec seconds, so nothing stays on screen for long.
  var IDLE_MS = 60000;
  var CARE_DEFAULT = 30;              // seconds per camera; 0 = off
  var care = { idle: null, cycle: null, cycling: false, saver: null };
  // The TV turns its own screen saver back on by itself (seen on a 2023 S90C: once after every stream change),
  // so while cycling Samwall says "off" again after every camera change and every SAVER_MS.
  var SAVER_MS = 20000;
  // Zoomed in, someone is studying the picture: wait longer before screen care takes over again.
  var IDLE_ZOOM_MS = 5 * 60 * 1000;
  var ZOOM_STEPS = [1, 1.5, 2, 3, 4];
  // While cycling, the TV's own screen saver is held off (the picture changes anyway), and every screen
  // drifts a few pixels around a small orbit so static text (names, buttons) never sits on the same pixels.
  var SHIFT_MS = 2 * 60 * 1000;
  var SHIFT_ORBIT = [[0, 0], [4, 0], [4, 4], [0, 4], [-4, 4], [-4, 0], [-4, -4], [0, -4], [4, -4]];
  // Every NVR is asked for its camera list this often, so cameras added or removed there show up by themselves.
  // Adapters with short-lived logins (Home Assistant, ZoneMinder) ask sooner via their own refreshMs.
  var CAM_POLL_MS = 5 * 60 * 1000;

  // ---------- startup ----------
  function init() {
    registerKeys();
    CW.service.start();
    startPixelShift();
    var sel = $('type-select');
    CW.adapters.forEach(function (a) {
      var o = document.createElement('option'); o.value = a.id; o.textContent = a.name; sel.appendChild(o);
    });
    $('setup-form').addEventListener('submit', onAddSource);
    $('setup-cancel').addEventListener('click', function () { cams.length ? showGrid() : null; });
    $('diag-run').addEventListener('click', runDiagnostics);
    $('diag-back').addEventListener('click', function () { show(prevScreen && prevScreen !== 'diag' ? prevScreen : 'grid'); });
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('click', function () { userActive(); if (screen === 'grid') showChrome(); }, true);   // pointer/mouse counts too
    document.addEventListener('visibilitychange', onVisibility);   // TV multitasking: pause when hidden
    window.addEventListener('offline', onNetwork);
    window.addEventListener('online', onNetwork);
    $('build-info').textContent = buildLabel();
    CW.log('Samwall ' + buildLabel() + ' start · ' + navigator.userAgent);
    provision().then(function () {
      if (state.debug) {
        // Private debug build: log readable on the LAN at http://<tv>:8096/log, self-test once connected
        CW.service.enableDebug();
        if (state.selftest) setTimeout(function () { if (screen === 'grid') showDiag(); }, 8000);
      }
      if (!state.sources.length) return showSetup();
      connectAll().then(showGrid);
    });
  }

  // Optional provision.json packed into a private build: seeds sources on first run so nobody has to
  // type long passwords with a remote. Never part of the public package.
  function provision() {
    return fetch('provision.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (p) {
        if (!p) return;
        state.debug = !!p.debug;               // follows the installed build every launch
        state.selftest = !!p.selftest;         // debug builds: run Diagnostics + one fullscreen on launch
        if (p.layout && !state.layout) state.layout = p.layout;     // optional seeds: 'feature' or 'grid'
        if (p.feature && !state.feature) state.feature = p.feature; // camera id (or source:camera key) shown big
        if (state.sources.length || !p.sources) { CW.save(state); return; }
        p.sources.forEach(function (s, i) {
          s.id = s.id || ('p' + i);
          s.url = CW.trimBase(s.url);
          s.type = s.type || 'auto';
          state.sources.push(s);
        });
        CW.save(state);
        CW.log('provisioned ' + p.sources.length + ' source(s)');
      }).catch(function () { /* no provision file */ });
  }

  function registerKeys() {
    try {
      // Only the keys Samwall uses: A (red) Sources, B (green) make the highlighted camera big, C (yellow) Diagnostics,
      // D (blue) move a camera, CH +/- camera in fullscreen / zoom
      tizen.tvinputdevice.registerKeyBatch(['ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue', 'ChannelUp', 'ChannelDown']);
    } catch (e) { /* not on a TV */ }
  }

  // ---------- sources ----------
  function connectAll() {
    toast('Connecting…');
    refreshTimers.forEach(clearInterval); refreshTimers = [];
    return Promise.all(state.sources.map(function (src) {
      return connectSource(src).then(function (r) { live[src.id] = r; }, function (e) {
        live[src.id] = { error: e.message, cams: [] };
        CW.log('source ' + src.url + ' failed: ' + e.message);
      });
    })).then(function () {
      rebuildCams();
      state.sources.forEach(function (src) { pollSource(src); });
      hideToast();
    });
  }

  // Re-read a source's camera list every CAM_POLL_MS (sooner if its login expires sooner). A source that
  // failed keeps being retried the same way, so an NVR that was down at start joins once it is back.
  function pollSource(src) {
    var l = live[src.id];
    var every = Math.min(CAM_POLL_MS, (l && l.adapter && l.adapter.refreshMs) || CAM_POLL_MS);
    refreshTimers.push(setInterval(function () { if (!paused) relist(src); }, every));
  }

  // Direct first; if the NVR can't be reached from the page (self-signed TLS, no CORS) and the on-TV
  // helper is running, go through its relay instead.
  function connectSource(src) {
    return connectDirect(src).catch(function (e) {
      if (!/network error|timed out/.test(e.message)) throw e;
      return CW.service.start().then(function (up) {
        if (!up) throw e;
        CW.log(src.url + ': direct failed (' + e.message + '), retrying through the helper relay');
        var viaSrc = Object.assign({}, src, { url: CW.service.via(src.url), realUrl: src.url });
        return connectDirect(viaSrc);
      });
    });
  }

  function connectDirect(src) {
    var pick = src.type && src.type !== 'auto' ? Promise.resolve(CW.adapterById(src.type)) : detect(src.url);
    return pick.then(function (adapter) {
      if (!adapter) throw new Error('Could not tell what kind of NVR this is; pick the type by hand');
      CW.log(src.url + ' → ' + adapter.name);
      return Promise.resolve(adapter.connect(src)).then(function (session) {
        return Promise.resolve(adapter.cameras(session)).then(function (list) {
          CW.log(adapter.name + ': ' + list.length + ' camera(s)');
          return { adapter: adapter, session: session, cams: list };
        });
      });
    });
  }

  function relist(src) {
    return connectSource(src).then(function (r) {
      if (state.sources.indexOf(src) < 0) return;          // removed meanwhile
      var before = cams.map(function (c) { return c.key; });
      var wasBad = !!(live[src.id] && live[src.id].error);
      var onScreen = cams[full.idx] && cams[full.idx].key;
      live[src.id] = r;
      rebuildCams();
      var after = cams.map(function (c) { return c.key; });
      // Fullscreen (and cycling) stays on the same camera even if others were added or removed before it
      var i = after.indexOf(onScreen);
      full.idx = i >= 0 ? i : Math.min(full.idx, Math.max(0, cams.length - 1));
      var added = cams.filter(function (c) { return before.indexOf(c.key) < 0; });
      var gone = before.filter(function (k) { return after.indexOf(k) < 0; });
      if (!added.length && !gone.length && !wasBad) return;
      CW.log((src.name || src.url) + ': camera list changed, +' + added.length + ' -' + gone.length);
      if (added.length || gone.length) {
        toast(added.length ? 'New camera' + (added.length > 1 ? 's' : '') + ': ' + added.map(function (c) { return c.cam.name; }).join(', ')
                           : gone.length + ' camera' + (gone.length > 1 ? 's' : '') + ' removed on ' + (src.name || src.url));
        toastTimer = setTimeout(function () { $('toast').hidden = true; }, 6000);
      }
      if (screen === 'grid') renderGrid();
    }).catch(function (e) {
      CW.log('refresh ' + src.url + ': ' + e.message);
      if (live[src.id] && !live[src.id].adapter) live[src.id].error = e.message;
    });
  }

  // Fetch the front page once, then ask each adapter whether it recognises it.
  function detect(url) {
    return CW.http(url + '/', { timeout: 6000 }).then(function (r) {
      return r.text().then(function (t) { return { status: r.status, html: t || '' }; });
    }, function (e) {
      CW.log('detect: ' + url + ' unreachable: ' + e.message);
      throw new Error('Cannot reach ' + url + ' (' + e.message + ')');
    }).then(function (root) {
      var list = CW.adapters.slice();
      return (function next() {
        if (!list.length) return null;
        var a = list.shift();
        return Promise.resolve(a.probe(url, root)).catch(function () { return false; })
          .then(function (yes) { return yes ? a : next(); });
      })();
    });
  }

  function rebuildCams() {
    var failed = {}, aspect = {};
    cams.forEach(function (c) { if (c.liveFailed) failed[c.key] = true; if (c.aspect) aspect[c.key] = c.aspect; });
    cams = [];
    state.sources.forEach(function (src) {
      var l = live[src.id];
      (l && l.cams || []).forEach(function (cam) {
        var key = src.id + ':' + cam.id;
        cams.push({ src: src, cam: cam, key: key, liveFailed: !!failed[key], aspect: aspect[key] || cam.aspect || 0 });
      });
    });
    // the user's own order (moved with D in the even grid); cameras it does not know keep the NVR's order, at the end
    if (state.order && state.order.length) {
      var pos = {};
      state.order.forEach(function (k, i) { pos[k] = i; });
      cams = cams.map(function (c, i) { return { c: c, i: i }; }).sort(function (a, b) {
        var pa = a.c.key in pos ? pos[a.c.key] : 1e6 + a.i, pb = b.c.key in pos ? pos[b.c.key] : 1e6 + b.i;
        return pa - pb;
      }).map(function (x) { return x.c; });
    }
  }

  function onAddSource(ev) {
    ev.preventDefault();
    var f = ev.target;
    var src = {
      id: 's' + Date.now().toString(36),
      type: f.type.value,
      url: CW.trimBase(f.url.value),
      user: f.user.value.trim(),
      pass: f.pass.value,
      token: f.token.value.trim()
    };
    var msg = $('setup-msg');
    msg.className = 'msg'; msg.textContent = 'Connecting to ' + src.url + '…';
    connectSource(src).then(function (r) {
      src.type = r.adapter.id;                    // remember what auto-detect found
      src.name = r.adapter.name;
      state.sources.push(src);
      CW.save(state);
      live[src.id] = r;
      pollSource(src);
      rebuildCams();
      msg.className = 'msg good';
      msg.textContent = r.adapter.name + ': found ' + r.cams.length + ' camera(s).';
      f.reset();
      renderSources();
      setTimeout(showGrid, 1200);
    }, function (e) {
      msg.className = 'msg bad';
      msg.textContent = e.message;
    });
  }

  function removeSource(id) {
    state.sources = state.sources.filter(function (s) { return s.id !== id; });
    delete live[id];
    CW.save(state);
    rebuildCams();
    renderSources();
  }

  // ---------- screens ----------
  function show(name) {
    if (screen === 'grid' && name !== 'grid') { stopSnapshots(); if (moving) endMove(); }
    if (screen === 'full' && name !== 'full') stopFull();
    prevScreen = screen;
    screen = name;
    ['grid', 'full', 'setup', 'diag'].forEach(function (s) { $(s + '-screen').hidden = s !== name; });
    armIdle();
  }

  // ---------- version ----------
  // js/version.js is written by tools/build.sh (version from config.xml + git commit); the installed app's own
  // version is the fallback.
  function buildLabel() {
    var b = window.CW_BUILD;
    if (b) return 'v' + b.version + (b.commit ? ' · build ' + b.commit : '');
    try { return 'v' + tizen.application.getCurrentApplication().appInfo.version; } catch (e) { return 'dev'; }
  }

  // ---------- grid chrome ----------
  // The grid opens clean: just the cameras. Any key shows the bar and the camera names (that first press does
  // nothing else), and they hide again after CHROME_MS without a key.
  var CHROME_MS = 10000, chromeTimer = null;
  function chromeShown() { return !$('grid-screen').classList.contains('chrome-hidden'); }
  function showChrome() {
    $('grid-screen').classList.remove('chrome-hidden');
    clearTimeout(chromeTimer);
    chromeTimer = setTimeout(hideChrome, CHROME_MS);
  }
  function hideChrome() {
    clearTimeout(chromeTimer);
    if (moving) { chromeTimer = setTimeout(hideChrome, CHROME_MS); return; }
    var a = document.activeElement;
    if (a && a.closest && a.closest('#grid-screen .bar')) a.blur();
    $('grid-screen').classList.add('chrome-hidden');
    // Back on a tile, so the next reveal does not land on a bar button nobody saw
    if (screen === 'grid' && CW.nav.get() && CW.nav.get().tagName === 'BUTTON') {
      var i = cams.findIndex(function (c) { return c.key === state.last; });
      CW.nav.set($('grid').children[i >= 0 ? i : 0] || CW.nav.get());
    }
  }

  // ---------- screen care (OLED) ----------
  function careSec() { return typeof state.careSec === 'number' ? state.careSec : CARE_DEFAULT; }

  var CARE_STEPS = [30, 60, 15, 0];
  function careLabel() { return 'Screen care ' + (careSec() ? careSec() + ' s' : 'off'); }
  function namesLabel() { return 'Names ' + (state.careNames ? 'on' : 'off'); }

  // Grid button: show the camera name bar on each change while cycling (off by default: just the picture)
  function toggleNames() {
    state.careNames = !state.careNames;
    CW.save(state);
    $('names-btn').textContent = namesLabel();
    toast(state.careNames ? 'While cycling, each camera shows its name for a few seconds' : 'While cycling, just the picture: no camera names');
    toastTimer = setTimeout(function () { $('toast').hidden = true; }, 4000);
  }

  // Grid button: each OK steps 30 s -> 60 s -> 15 s -> off -> 30 s ...
  function stepCare() {
    var i = CARE_STEPS.indexOf(careSec());
    state.careSec = CARE_STEPS[(i + 1) % CARE_STEPS.length];
    CW.save(state);
    $('care-btn').textContent = careLabel();
    toast(careSec() ? 'After a minute without a button press, cameras go fullscreen and change every ' + careSec() + ' s'
                    : 'Screen care off: the grid stays as it is');
    toastTimer = setTimeout(function () { $('toast').hidden = true; }, 4000);
  }

  function armIdle() {
    clearTimeout(care.idle);
    if (care.cycling || !careSec() || (screen !== 'grid' && screen !== 'full')) return;
    care.idle = setTimeout(startCycle, full.zoom && screen === 'full' ? IDLE_ZOOM_MS : IDLE_MS);
  }

  function startCycle() {
    if (!cams.length || (screen !== 'grid' && screen !== 'full')) return;
    care.cycling = true;
    setZoom(null);
    CW.screenSaver(false);
    clearInterval(care.saver);
    care.saver = setInterval(function () { CW.screenSaver(false); }, SAVER_MS);
    CW.log('screen care: cycling cameras every ' + careSec() + ' s');
    var next = nextCam;
    if (screen !== 'full') {
      var i = cams.findIndex(function (c) { return c.key === state.last; });
      openFull(i >= 0 ? i : 0);
    } else if (cams.length > 1) next();      // this camera has already been up for the idle minute
    if (cams.length > 1) care.cycle = setInterval(next, careSec() * 1000);
  }

  function nextCam() { full.idx = (full.idx + 1) % cams.length; full.stream = 0; full.mode = 0; startFull(); }

  function stopCycle() {
    if (!care.cycling) return;
    care.cycling = false;
    clearInterval(care.cycle);
    clearInterval(care.saver);
    CW.screenSaver(true);     // someone is using the remote; the TV's normal rules apply again
  }

  // Walk every screen around SHIFT_ORBIT, one step every SHIFT_MS, slowly (3 s transition) so nobody notices.
  function startPixelShift() {
    var step = 0;
    setInterval(function () {
      step = (step + 1) % SHIFT_ORBIT.length;
      document.body.style.setProperty('--shift-x', SHIFT_ORBIT[step][0] + 'px');
      document.body.style.setProperty('--shift-y', SHIFT_ORBIT[step][1] + 'px');
    }, SHIFT_MS);
  }

  // Any remote press or click ends cycling (the key still does its normal job) and restarts the idle wait.
  function userActive() {
    stopCycle();
    setTimeout(armIdle, 0);   // after the key has changed screens, if it did
  }

  function showSetup() {
    show('setup');
    renderSources();
    CW.nav.first($('setup-screen'));
  }

  function showGrid() {
    if (!cams.length && !state.sources.length) return showSetup();
    var fromScreen = screen;
    show('grid');
    renderGrid();
    if (fromScreen && fromScreen !== 'grid') showChrome(); else if (!fromScreen) hideChrome();
  }

  function showDiag() {
    show('diag');
    CW.nav.set($('diag-run'));
    runDiagnostics();
  }

  // ---------- grid ----------
  function renderGrid() {
    var grid = $('grid');
    grid.innerHTML = '';
    var bar = document.querySelector('#grid-screen .bar');
    if (!bar.querySelector('button')) {
      [['Sources', showSetup], ['Diagnostics', showDiag], ['Reconnect', function () { connectAll().then(renderGrid); }],
       [layoutLabel(), toggleLayout, 'layout-btn'], ['Auto arrange', resetArrange, 'arrange-btn'],
       [careLabel(), stepCare, 'care-btn'], [namesLabel(), toggleNames, 'names-btn']]
        .forEach(function (b) {
          var el = document.createElement('button'); el.textContent = b[0]; el.addEventListener('click', b[1]);
          if (b[2]) el.id = b[2];
          bar.appendChild(el);
        });
    }
    var bad = state.sources.filter(function (s) { return live[s.id] && live[s.id].error; });
    $('grid-status').textContent = cams.length + ' camera' + (cams.length === 1 ? '' : 's') +
      (bad.length ? ' · ' + bad.length + ' source(s) failed: ' + bad.map(function (s) { return live[s.id].error; }).join('; ') : '');
    cams.forEach(function (c, i) {
      var t = document.createElement('div');
      t.className = 'tile';
      t.dataset.idx = i;
      t.innerHTML = '<img alt=""><div class="label"></div>';
      t.querySelector('.label').textContent = c.cam.name;
      if (state.sources.length > 1) {
        var s = document.createElement('span'); s.className = 'src'; s.textContent = c.src.name || c.src.url; t.querySelector('.label').appendChild(s);
      }
      t.addEventListener('click', function () { openFull(i); });
      grid.appendChild(t);
    });
    placeTiles();
    var lastIdx = cams.findIndex(function (c) { return c.key === state.last; });
    CW.nav.set(grid.children[lastIdx >= 0 ? lastIdx : 0] || bar.querySelector('button'));
    startSnapshots();
  }

  // ---------- layout ----------
  // 'feature' (default from 3 cameras): one camera big, the others packed around it by their real picture shape.
  // 'grid': every camera the same size. Green (B) on a tile makes that camera the big one.
  function layoutMode() { return state.layout || (cams.length >= 3 ? 'feature' : 'grid'); }
  function layoutLabel() { return 'Layout: ' + (layoutMode() === 'feature' ? 'big + small' : 'even grid'); }
  function featuredIdx() {
    var f = state.feature;
    var i = f ? cams.findIndex(function (c) { return c.key === f || c.cam.id === f; }) : -1;
    return i >= 0 ? i : 0;
  }
  function toggleLayout() {
    state.layout = layoutMode() === 'feature' ? 'grid' : 'feature';
    CW.save(state);
    $('layout-btn').textContent = layoutLabel();
    placeTiles();
    toast(state.layout === 'feature' ? 'One camera big. Highlight another camera and press B (green) to make it the big one'
                                     : 'All cameras the same size');
    toastTimer = setTimeout(function () { $('toast').hidden = true; }, 5000);
  }
  function makeBig(tile) {
    var i = tile && tile.dataset ? +tile.dataset.idx : -1;
    if (!(i >= 0) || !cams[i]) return;
    var wasFeature = layoutMode() === 'feature';
    state.layout = 'feature';
    if (wasFeature && state.slots && lastAssign) swapCams(cams[i].key, lastAssign.big);
    else { state.feature = cams[i].key; CW.save(state); }
    var btn = $('layout-btn'); if (btn) btn.textContent = layoutLabel();
    placeTiles();
  }

  // ---------- moving cameras (D / blue) ----------
  // D on a camera picks it up; the arrows choose where it goes; OK swaps the two; Back or D again cancels.
  // Big + small: the two cameras trade places and the sizes are worked out again for their shapes.
  // Even grid: the two trade places in the order (also the order of ◀ ▶ in fullscreen).
  var moving = null;
  function startMove(tile) {
    var i = tile && tile.dataset ? +tile.dataset.idx : -1;
    if (!(i >= 0) || !cams[i]) return;
    moving = cams[i].key;
    tile.classList.add('moving');
    toast('Moving ' + cams[i].cam.name + ': pick a spot with the arrows, OK to swap, Back to cancel');
  }
  function endMove() {
    moving = null;
    Array.prototype.forEach.call(document.querySelectorAll('.tile.moving'), function (t) { t.classList.remove('moving'); });
    hideToast();
  }
  function dropMove(tile) {
    var from = moving;
    endMove();
    var i = tile && tile.dataset ? +tile.dataset.idx : -1;
    if (!(i >= 0) || !cams[i] || cams[i].key === from) return;
    if (layoutMode() === 'feature' && cams.length >= 2) { swapCams(from, cams[i].key); placeTiles(); return; }
    var keys = cams.map(function (c) { return c.key; });
    var a = keys.indexOf(from), b = keys.indexOf(cams[i].key);
    keys[a] = cams[i].key; keys[b] = from;
    state.order = keys;
    CW.save(state);
    rebuildCams();
    renderGrid();
    var j = cams.findIndex(function (c) { return c.key === from; });
    CW.nav.set($('grid').children[j] || null);
  }
  // Swap two cameras in the big + small arrangement (starting from what is on screen) and keep it.
  function swapCams(ka, kb) {
    var cur = lastAssign;
    if (!cur) return;
    var sw = function (k) { return k === ka ? kb : k === kb ? ka : k; };
    state.slots = { big: sw(cur.big), right: cur.right.map(sw), below: cur.below.map(sw) };
    state.feature = state.slots.big;
    CW.save(state);
  }
  function resetArrange() {
    delete state.slots; delete state.order;
    CW.save(state);
    rebuildCams();
    renderGrid();
    toast('Cameras arranged automatically again');
    toastTimer = setTimeout(function () { $('toast').hidden = true; }, 4000);
  }
  // The user's arrangement still fits the cameras there are now (same set), or null.
  function userSlots() {
    var sl = state.slots;
    if (!sl || !sl.big) return null;
    var keys = [sl.big].concat(sl.right || [], sl.below || []);
    if (keys.length !== cams.length) return null;
    var idx = {};
    cams.forEach(function (c, i) { idx[c.key] = i; });
    if (!keys.every(function (k) { return k in idx; })) return null;
    return { big: idx[sl.big], R: sl.right.map(function (k) { return idx[k]; }), B: sl.below.map(function (k) { return idx[k]; }) };
  }

  // Position the existing tiles for the current layout (no reload of pictures).
  var GAP = 8, PAD = 8, lastAssign = null;
  function placeTiles() {
    var grid = $('grid'), tiles = grid.children;
    var ab = $('arrange-btn');
    if (ab) ab.disabled = !(state.slots || (state.order && state.order.length));
    if (layoutMode() === 'feature' && cams.length >= 2 && CW.layout) {
      var us = userSlots(), big = us ? us.big : featuredIdx();
      var rects = CW.layout.feature(cams.map(function (c) { return c.aspect || 16 / 9; }), big,
                                    1920 - 2 * PAD, 1080 - 2 * PAD, GAP, us ? { R: us.R, B: us.B } : null);
      var key = function (i) { return cams[i].key; };
      lastAssign = { big: cams[big].key, right: (rects.R || []).map(key), below: (rects.B || []).map(key) };
      grid.classList.add('free');
      grid.style.gridTemplateColumns = grid.style.gridTemplateRows = '';
      Array.prototype.forEach.call(tiles, function (t, i) {
        var r = rects[i]; if (!r) return;
        t.style.left = (PAD + r.x) + 'px'; t.style.top = (PAD + r.y) + 'px';
        t.style.width = r.w + 'px'; t.style.height = r.h + 'px';
      });
      return;
    }
    grid.classList.remove('free');
    Array.prototype.forEach.call(tiles, function (t) { t.style.left = t.style.top = t.style.width = t.style.height = ''; });
    var fit = fitGrid(cams.length, 1920 - 2 * PAD, 1080 - 2 * PAD, GAP);
    grid.style.gridTemplateColumns = 'repeat(' + fit.cols + ', 1fr)';
    grid.style.gridTemplateRows = 'repeat(' + fit.rows + ', 1fr)';
  }

  // A camera's real picture shape, learnt from its first picture; a clear change re-lays the grid once.
  var relayoutTimer = null;
  function learnAspect(i, img) {
    var c = cams[i];
    if (!c || !img.naturalWidth || !img.naturalHeight) return;
    var a = img.naturalWidth / img.naturalHeight;
    if (c.aspect && Math.abs(a / c.aspect - 1) < 0.04) return;
    c.aspect = a;
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(function () { if (screen === 'grid') placeTiles(); }, 300);
  }

  // Columns x rows that make n 16:9 pictures as large as possible in w x h (every camera on screen, no scrolling).
  function fitGrid(n, w, h, gap) {
    var best = { cols: 1, rows: 1, size: 0 };
    for (var c = 1; c <= Math.max(1, n); c++) {
      var r = Math.ceil(Math.max(1, n) / c);
      var tw = (w - (c - 1) * gap) / c, th = (h - (r - 1) * gap) / r;
      var size = Math.min(tw / 16, th / 9);              // picture scale that fits the tile
      if (size > best.size + 1e-9) best = { cols: c, rows: r, size: size };
    }
    return best;
  }

  // One snapshot request at a time per source, round-robin over its tiles.
  function startSnapshots() {
    stopSnapshots();
    var bySource = {};
    cams.forEach(function (c, i) { (bySource[c.src.id] = bySource[c.src.id] || []).push(i); });
    var gen = snapTimer = {};
    // Tiles with a live feed play it directly; the rest (and any live feed that errors) poll snapshots
    cams.forEach(function (c, i) {
      var tile = $('grid').children[i];
      if (!c.cam.gridLive || !tile) return;
      var img = tile.querySelector('img');
      img.onerror = function () {
        if (snapTimer !== gen) return;
        CW.log('grid live ' + c.cam.name + ' failed, using snapshots');
        c.liveFailed = true; img.onerror = null; startSnapshots();
      };
      if (!c.liveFailed) {
        img.src = c.cam.gridLive;
        // a multipart MJPEG <img> may never fire load: read its size once the first frames are in
        setTimeout(function () { if (snapTimer === gen) learnAspect(i, img); }, 4000);
      }
    });
    Object.keys(bySource).forEach(function (sid) {
      var list = bySource[sid].filter(function (i) { return !cams[i].cam.gridLive || cams[i].liveFailed; }), pos = 0;
      if (!list.length) return;
      (function tick() {
        if (snapTimer !== gen) return;
        var i = list[pos++ % list.length];
        var tile = $('grid').children[i];
        if (!tile) return;
        CW.fetchSnapshot(cams[i].cam.snapshot).then(function (url) {
          var img = tile.querySelector('img');
          var old = img.src;
          img.onload = function () { learnAspect(i, img); };
          img.src = url;
          if (old && old.indexOf('blob:') === 0) URL.revokeObjectURL(old);
          tile.classList.remove('offline');
        }, function (e) {
          if (!tile.classList.contains('offline')) CW.log('snapshot ' + cams[i].cam.name + ': ' + e.message);
          tile.classList.add('offline');
        }).then(function () {
          // ~1 s per tile for small walls, never faster than 250 ms per request
          setTimeout(tick, Math.max(250, 1000 / list.length));
        });
      })();
    });
  }
  function stopSnapshots() {
    snapTimer = null;
    // Close live tile streams so they don't keep downloading behind fullscreen
    Array.prototype.forEach.call(document.querySelectorAll('#grid img'), function (img) {
      if (img.src && img.src.indexOf('blob:') !== 0) { img.onerror = null; img.removeAttribute('src'); }
    });
  }

  // ---------- fullscreen ----------
  function openFull(i) {
    full.idx = i; full.stream = 0; full.mode = 0;
    state.last = cams[i].key; CW.save(state);
    show('full');
    CW.nav.set(null);
    startFull();
  }

  function startFull() {
    stopFull(true);
    var c = cams[full.idx];
    if (!c) return showGrid();
    var stream = c.cam.streams[full.stream] || c.cam.streams[0];
    var token = ++full.token;
    $('full-name').textContent = c.cam.name + (c.cam.streams.length > 1 ? ' · ' + stream.label : '');
    $('full-mode').textContent = 'connecting…';
    setZoom(null);
    if (!care.cycling || state.careNames) showOsd(); else hideOsd();
    var modes = stream.modes.slice(full.mode).concat(stream.modes.slice(0, full.mode));
    var errors = [];
    (function attempt(k) {
      if (token !== full.token) return;
      if (k >= modes.length) {
        $('full-mode').textContent = 'could not play: ' + errors.join(' · ');
        $('player').innerHTML = '';
        if (care.cycling && cams.length > 1) setTimeout(function () { if (token === full.token && care.cycling) nextCam(); }, 3000);
        return;
      }
      var m = modes[k];
      $('full-mode').textContent = 'connecting (' + label(m) + ')…';
      CW.play($('player'), m).then(function (h) {
        if (token !== full.token) { h.stop(); return; }
        full.handle = h;
        full.mode = stream.modes.indexOf(m);
        $('full-mode').textContent = label(m);
        if (care.cycling) CW.screenSaver(false);   // the TV re-enables its screen saver when a stream stops
        CW.log('playing ' + c.cam.name + ' via ' + m.kind);
        watch(token);
      }, function (e) {
        CW.log(c.cam.name + ' ' + m.kind + ' failed: ' + e.message);
        errors.push(m.kind + ': ' + e.message);
        attempt(k + 1);
      });
    })(0);
  }

  // Restart the stream if a <video> stops advancing for 10 s (Wi-Fi blips, NVR restarts).
  function watch(token) {
    clearInterval(full.watchdog);
    var lastT = -1, still = 0;
    full.watchdog = setInterval(function () {
      if (token !== full.token) return clearInterval(full.watchdog);
      var v = $('player').querySelector('video');
      if (!v) return;
      if (v.currentTime === lastT) still += 2; else still = 0;
      lastT = v.currentTime;
      if (still >= 10) { CW.log('stream stalled, restarting'); startFull(); }
    }, 2000);
  }

  function stopFull(keepScreen) {
    full.token++;
    clearInterval(full.watchdog);
    if (full.handle) { try { full.handle.stop(); } catch (e) {} full.handle = null; }
    if (!keepScreen) $('player').innerHTML = '';
  }

  function label(m) { return { mse: 'MSE', webrtc: 'WebRTC', mjpeg: 'MJPEG', hls: 'HLS' }[m.kind] || m.kind; }

  function hideOsd() { clearTimeout(full.osdTimer); $('full-osd').classList.add('faded'); }

  // ---------- zoom (fullscreen) ----------
  // ▲ starts zoom; then ◀ ▲ ▼ ▶ move around the picture, CH+ zooms in, CH- or OK zooms out a step, Back leaves zoom.
  function setZoom(z) {
    full.zoom = z && z.level > 1 ? z : (z ? { level: 1, x: 0, y: 0 } : null);
    var p = $('player');
    if (!full.zoom || full.zoom.level === 1) p.style.transform = '';
    else {
      var lim = (1 - 1 / full.zoom.level) * 50;          // % of the picture that can move off screen each way
      full.zoom.x = Math.max(-lim, Math.min(lim, full.zoom.x));
      full.zoom.y = Math.max(-lim, Math.min(lim, full.zoom.y));
      p.style.transform = 'scale(' + full.zoom.level + ') translate(' + full.zoom.x + '%,' + full.zoom.y + '%)';
    }
    if (full.zoom) {
      $('full-zoom').hidden = false;
      $('full-zoom').textContent = 'Zoom ' + full.zoom.level + '×';
      $('full-hint').textContent = '◀ ▲ ▼ ▶ move · CH+ zoom in · OK or CH− zoom out · Back: done';
    } else {
      $('full-zoom').hidden = true;
      $('full-hint').textContent = '◀ ▶ camera · ▲ zoom · ▼ stream · Back: grid';
    }
  }

  function zoomKey(k) {
    var z = full.zoom, i = ZOOM_STEPS.indexOf(z.level), step = 25 / z.level;
    if (k === 427) z.level = ZOOM_STEPS[Math.min(i + 1, ZOOM_STEPS.length - 1)];       // CH+: zoom in
    else if (k === 428 || k === 13) z.level = ZOOM_STEPS[Math.max(i - 1, 0)];          // CH- or OK: zoom out a step
    else if (k === 37) z.x += step;         // ◀ look further left
    else if (k === 39) z.x -= step;
    else if (k === 38) z.y += step;         // ▲ look further up
    else if (k === 40) z.y -= step;
    else if (k === 10009 || k === 27 || k === 8) { setZoom(null); return true; }
    else return false;
    setZoom(z.level > 1 ? z : null);         // zoomed all the way out = back to the normal camera keys
    return true;
  }

  function showOsd() {
    var o = $('full-osd');
    o.style.transform = 'translate(' + Math.round(Math.random() * 24 - 12) + 'px,' + Math.round(Math.random() * 16) + 'px)';
    o.classList.remove('faded');
    clearTimeout(full.osdTimer);
    full.osdTimer = setTimeout(function () { o.classList.add('faded'); }, 4000);
  }

  // ---------- setup list ----------
  function renderSources() {
    var ul = $('source-list');
    ul.innerHTML = '';
    if (!state.sources.length) { ul.innerHTML = '<li class="muted">None yet.</li>'; return; }
    state.sources.forEach(function (s) {
      var l = live[s.id];
      var li = document.createElement('li');
      var info = document.createElement('span'); info.className = 'grow';
      info.textContent = (s.name || s.type) + ' · ' + s.url + ' · ' +
        (l ? (l.error ? 'error: ' + l.error : l.cams.length + ' camera(s)') : 'not connected');
      var rm = document.createElement('button'); rm.textContent = 'Remove';
      rm.addEventListener('click', function () { removeSource(s.id); });
      li.appendChild(info); li.appendChild(rm);
      ul.appendChild(li);
    });
  }

  // ---------- diagnostics ----------
  function runDiagnostics() {
    var out = $('diag-log');
    var lines = [];
    var put = function (s) { lines.push(s); out.textContent = lines.join('\n'); if (s && s.indexOf('  ') === 0) CW.log('diag:' + s); };
    put('Device: ' + navigator.userAgent);
    put('WebRTC: ' + (typeof RTCPeerConnection !== 'undefined') + ' · MediaSource: ' + (typeof MediaSource !== 'undefined') +
        ' · streaming fetch: ' + !!(window.ReadableStream && window.Response && 'body' in Response.prototype));
    put('');
    // Visible test player (TVs may refuse to decode into an off-screen element)
    var box = document.createElement('div');
    box.className = 'player';
    box.style.cssText = 'position:absolute;right:40px;bottom:40px;left:auto;top:auto;width:640px;height:360px;z-index:5';
    document.body.appendChild(box);
    var chain = Promise.resolve();
    state.sources.forEach(function (src) {
      chain = chain.then(function () {
        put('== ' + src.url + ' (' + (src.name || src.type) + ')');
        var t0 = Date.now();
        return connectSource(src).then(function (r) {
          live[src.id] = r;
          put('  connect + list: OK, ' + r.cams.length + ' camera(s) in ' + (Date.now() - t0) + ' ms');
          if (r.session && r.session.cookie) put('  login kept by session cookie: yes');
          var cam = r.cams[0];
          if (!cam) return;
          return CW.fetchSnapshot(cam.snapshot).then(function () { put('  snapshot (' + cam.name + '): OK'); },
            function (e) { put('  snapshot (' + cam.name + '): FAIL ' + e.message); })
            .then(function () {
              var modes = cam.streams[0].modes, p = Promise.resolve();
              modes.forEach(function (m) {
                p = p.then(function () {
                  var t1 = Date.now();
                  return CW.play(box, m).then(function (h) {
                    put('  ' + label(m) + ': OK, first frame in ' + (Date.now() - t1) + ' ms'); h.stop();
                  }, function (e) { put('  ' + label(m) + ': FAIL ' + e.message); });
                });
              });
              return p;
            });
        }, function (e) {
          live[src.id] = { error: e.message, cams: [] };
          put('  FAIL: ' + e.message);
          if (/cookie/.test(e.message)) {
            put('  Workaround: on a computer, log in to Frigate in a browser, copy the frigate_token cookie,');
            put('  and paste it into this source\'s Token field (it lasts Frigate\'s auth.session_length).');
          }
        }).then(function () { put(''); });
      });
    });
    chain.then(function () {
      box.remove();
      rebuildCams();
      // Debug builds: then exercise the real fullscreen path once, as a person would
      if (state.selftest && !CW.debugFullDone && cams.length) {
        CW.debugFullDone = true;
        setTimeout(function () { CW.log('debug: opening fullscreen ' + cams[0].cam.name); openFull(0); }, 1500);
        setTimeout(function () { CW.log('debug: fullscreen shows "' + $('full-mode').textContent + '"'); }, 25000);
      }
      put('Recent log:');
      CW.diag.slice(-40).forEach(put);
    });
  }

  // ---------- keys ----------
  function onKey(e) {
    userActive();
    var k = e.keyCode;
    var active = document.activeElement;
    var typing = active && (active.tagName === 'INPUT' || active.tagName === 'SELECT');
    if (typing) {
      // TV keyboard Done (65376) / Cancel (65385); Enter/Escape on a computer
      if (k === 65376 || k === 65385 || k === 13 || k === 27 || k === 10009) {
        active.blur();
        e.preventDefault();
      }
      return;
    }
    if (screen === 'grid') {
      var hidden = !chromeShown();
      showChrome();
      // First press only shows the menu and names. Return/Back keeps its normal job (closes Samwall on the grid),
      // as Samsung requires for the top screen.
      if (hidden && k !== 10009 && k !== 27 && k !== 8) { e.preventDefault(); return; }
    }
    var root = $(screen + '-screen');
    var dir = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' }[k];

    if (screen === 'full') {
      showOsd();
      var c = cams[full.idx];
      if (full.zoom) { if (zoomKey(k)) e.preventDefault(); return; }
      if (k === 37 || k === 428) { full.idx = (full.idx - 1 + cams.length) % cams.length; full.stream = 0; full.mode = 0; startFull(); }
      else if (k === 39 || k === 427) { full.idx = (full.idx + 1) % cams.length; full.stream = 0; full.mode = 0; startFull(); }
      else if (k === 38) { setZoom({ level: 1, x: 0, y: 0 }); zoomKey(427); }
      else if (k === 40) {
        if (c && c.cam.streams.length > 1) { full.stream = (full.stream + 1) % c.cam.streams.length; full.mode = 0; startFull(); }
      }
      else if (k === 13) {   // OK: try the next playback mode
        var st = c && (c.cam.streams[full.stream] || c.cam.streams[0]);
        if (st && st.modes.length > 1) { full.mode = (full.mode + 1) % st.modes.length; startFull(); }
      }
      else if (k === 10009 || k === 27 || k === 8) { state.last = c && c.key; showGrid(); }
      else return;
      e.preventDefault();
      return;
    }

    if (dir) { CW.nav.move(root, dir); e.preventDefault(); return; }
    if (moving && screen === 'grid') {
      var on = CW.nav.get();
      if (k === 13) { if (on && on.classList.contains('tile')) dropMove(on); else endMove(); }
      else if (k === 406 || k === 10009 || k === 27 || k === 8) endMove();
      e.preventDefault();
      return;
    }
    if (k === 406 && screen === 'grid') { startMove(CW.nav.get()); e.preventDefault(); return; }   // blue (D)
    if (k === 13) { CW.nav.activate(); e.preventDefault(); return; }
    if (k === 403) { showSetup(); e.preventDefault(); return; }          // red (A)
    if (k === 405) { showDiag(); e.preventDefault(); return; }           // yellow (C)
    if (k === 404 && screen === 'grid') { makeBig(CW.nav.get()); e.preventDefault(); return; }   // green (B)
    if (k === 10009 || k === 27 || k === 8) {
      e.preventDefault();
      if (screen === 'setup' || screen === 'diag') { if (cams.length || state.sources.length) showGrid(); return; }
      try { tizen.application.getCurrentApplication().exit(); } catch (x) { /* desktop */ }
    }
  }

  // ---------- lifecycle ----------
  // Samsung TV multitasking: when the app goes to the background (Home, another app, source change) stop every
  // stream and timer; when it comes back, pick up on the same screen with fresh pictures.
  var paused = null;
  function onVisibility() {
    if (document.hidden) {
      if (paused) return;
      paused = screen || 'none';
      stopCycle(); clearTimeout(care.idle);
      if (screen === 'grid') stopSnapshots();
      if (screen === 'full') stopFull();
      CW.log('app hidden: streams paused');
    } else if (paused) {
      var was = paused; paused = null;
      CW.log('app visible again: resuming ' + was);
      if (was === 'grid') showGrid();
      else if (was === 'full') startFull();
      armIdle();
      state.sources.forEach(function (src) { relist(src); });   // polls were skipped while hidden
    }
  }

  // Network lost / back: say so plainly, and reconnect everything when it returns.
  var netDown = false;
  function onNetwork() {
    if (navigator.onLine === false) {
      if (netDown) return;
      netDown = true;
      CW.log('network disconnected');
      toast('Network disconnected. Check the TV\'s network connection; Samwall reconnects by itself.');
    } else if (netDown) {
      netDown = false;
      CW.log('network back: reconnecting');
      if (!state.sources.length) { hideToast(); return; }
      connectAll().then(function () {
        hideToast();
        if (screen === 'grid') showGrid(); else if (screen === 'full') startFull();
      });
    }
  }

  // ---------- toast ----------
  var toastTimer;
  function toast(msg) { var t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); }
  function hideToast() { toastTimer = setTimeout(function () { $('toast').hidden = true; }, 300); }

  // Exposed for the desktop test harness
  CW.app = { state: function () { return state; }, cams: function () { return cams; }, openFull: openFull, showGrid: showGrid };

  document.addEventListener('DOMContentLoaded', init);
})();
