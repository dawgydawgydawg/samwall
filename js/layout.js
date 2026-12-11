/* "Big + small" grid layout: one camera large in the top-left corner, every other camera packed into the
 * column on its right and the row under it. Each camera's real picture shape is used (a portrait phone
 * camera gets a tall tile, 4:3 cameras a squarer one), and the split that shows the most picture wins.
 * Pure function, no DOM: CW.layout.feature(aspects, featured, w, h, gap[, fixed]) -> [{x, y, w, h}] per camera,
 * with .R / .B on the result = camera indexes placed in the right column / the row underneath, in order.
 * fixed = {R: [...], B: [...]} keeps a user's own arrangement (only the sizes are worked out); if it cannot
 * fit at all the automatic arrangement is used.
 */
(function (root) {
  'use strict';
  var MIN_SIDE = 120;          // a column or row narrower than this is not worth using
  var BIG_RATIO = 2.2;         // the big picture should be at least this many times the largest small one

  // Picture area shown when a picture of aspect a is fitted (object-fit: contain) into w x h.
  function shown(a, w, h) { return w / h > a ? h * h * a : w * w / a; }

  // Lay items ({i, a}) out inside region r. Tries a single column with each picture at its own height,
  // a single row at its own width, and plain c-column grids; keeps whichever shows the most picture.
  function fill(r, items, gap) {
    var k = items.length;
    if (!k) return { area: 0, min: Infinity, rects: [] };
    if (r.w < MIN_SIDE || r.h < MIN_SIDE) return null;
    var best = null;
    function keep(rects) {
      var area = 0, min = Infinity;
      rects.forEach(function (t, j) { var s = shown(items[j].a, t.w, t.h); area += s; if (s < min) min = s; });
      if (!best || area > best.area + 1e-6) best = { area: area, min: min, rects: rects };
    }
    // column: full width, natural heights, shrunk together if they overflow
    var sumH = items.reduce(function (s, it) { return s + r.w / it.a; }, 0);
    var sc = Math.min(1, (r.h - gap * (k - 1)) / sumH);
    if (sc > 0) {
      var cw = r.w * sc, used = cw * sumH / r.w + gap * (k - 1), y = r.y + (r.h - used) / 2;
      keep(items.map(function (it) { var t = { x: r.x + (r.w - cw) / 2, y: y, w: cw, h: cw / it.a }; y += t.h + gap; return t; }));
    }
    // row: full height, natural widths
    var sumW = items.reduce(function (s, it) { return s + r.h * it.a; }, 0);
    var sr = Math.min(1, (r.w - gap * (k - 1)) / sumW);
    if (sr > 0) {
      var rh = r.h * sr, usedW = rh * sumW / r.h + gap * (k - 1), x = r.x + (r.w - usedW) / 2;
      keep(items.map(function (it) { var t = { x: x, y: r.y + (r.h - rh) / 2, w: rh * it.a, h: rh }; x += t.w + gap; return t; }));
    }
    // uniform grids
    for (var c = 2; c <= k; c++) {
      var rows = Math.ceil(k / c), cwid = (r.w - gap * (c - 1)) / c, chei = (r.h - gap * (rows - 1)) / rows;
      if (cwid <= 0 || chei <= 0) continue;
      keep(items.map(function (it, j) {
        return { x: r.x + (j % c) * (cwid + gap), y: r.y + Math.floor(j / c) * (chei + gap), w: cwid, h: chei };
      }));
    }
    return best;
  }

  function feature(aspects, featured, W, H, gap, fixed) {
    var n = aspects.length;
    if (!n) return [];
    featured = featured >= 0 && featured < n ? featured : 0;
    var a0 = aspects[featured];
    var others = [];
    aspects.forEach(function (a, i) { if (i !== featured) others.push({ i: i, a: a }); });
    if (!others.length) return [{ x: 0, y: 0, w: W, h: H }];
    var m = others.length, masks = m <= 10 ? (1 << m) : 0;
    var byIdx = {};
    others.forEach(function (o) { byIdx[o.i] = o; });
    var useFixed = fixed && fixed.R && fixed.B && fixed.R.length + fixed.B.length === m &&
      fixed.R.concat(fixed.B).every(function (i) { return byIdx[i]; });
    var best = null;
    for (var step = 0; step <= 40; step++) {
      var bw = W * (0.4 + 0.6 * step / 40), bh = bw / a0;
      if (bh > H) { bh = H; bw = H * a0; }
      var right = { x: bw + gap, y: 0, w: W - bw - gap, h: H };
      var below = { x: 0, y: bh + gap, w: bw, h: H - bh - gap };
      var bigArea = bw * bh;
      // which cameras go to the right column (bit set) and which under the big one; > 10 others: split by order
      var tries = useFixed ? 1 : masks ? masks : m + 1;
      for (var t = 0; t < tries; t++) {
        var R = [], B = [];
        if (useFixed) {
          R = fixed.R.map(function (i) { return byIdx[i]; });
          B = fixed.B.map(function (i) { return byIdx[i]; });
        } else others.forEach(function (o, j) { if (masks ? (t >> j) & 1 : j < t) R.push(o); else B.push(o); });
        var fr = fill(right, R, gap), fb = fill(below, B, gap);
        if (!fr || !fb) continue;
        var maxSmall = 0;
        fr.rects.concat(fb.rects).forEach(function (q, j) {
          var it = j < R.length ? R[j] : B[j - R.length];
          maxSmall = Math.max(maxSmall, shown(it.a, q.w, q.h));
        });
        var minSmall = Math.min(fr.min, fb.min);
        // most picture on screen, nudged towards no camera being tiny, and the big one clearly the biggest
        var score = bigArea + fr.area + fb.area + 2 * m * minSmall - 4 * Math.max(0, BIG_RATIO * maxSmall - bigArea);
        if (!best || score > best.score) best = { score: score, bw: bw, bh: bh, R: R, B: B, fr: fr, fb: fb };
      }
    }
    if (!best && useFixed) return feature(aspects, featured, W, H, gap);
    var out = new Array(n);
    if (!best) {   // nothing fits the rules (e.g. very many cameras): big on top, the rest in a row
      var hb = H * 0.7, rest = fill({ x: 0, y: hb + gap, w: W, h: H - hb - gap }, others, gap);
      out[featured] = { x: 0, y: 0, w: W, h: hb };
      others.forEach(function (o, j) { out[o.i] = rest.rects[j]; });
      out = out.map(round);
      out.R = []; out.B = others.map(function (o) { return o.i; });
      return out;
    }
    // with nothing underneath, centre the big picture vertically
    var by = best.B.length ? 0 : (H - best.bh) / 2;
    out[featured] = { x: 0, y: by, w: best.bw, h: best.bh };
    best.R.forEach(function (o, j) { out[o.i] = best.fr.rects[j]; });
    best.B.forEach(function (o, j) { out[o.i] = best.fb.rects[j]; });
    out = out.map(round);
    out.R = best.R.map(function (o) { return o.i; });
    out.B = best.B.map(function (o) { return o.i; });
    return out;
  }
  function round(q) { return { x: Math.round(q.x), y: Math.round(q.y), w: Math.round(q.w), h: Math.round(q.h) }; }

  var api = { feature: feature, shown: shown };
  if (root.CW) root.CW.layout = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
