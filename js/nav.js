/* Remote-control (D-pad) navigation: arrows move a highlight to the nearest focusable element in that
 * direction inside the visible screen; OK activates it. Inputs get real focus (and the TV keyboard)
 * only when OK is pressed on them, and give it back on Done/Cancel/Back.
 */
(function () {
  'use strict';
  var CW = window.CW;
  var SEL = 'button:not([disabled]), input, select, .tile, [data-nav]';
  var current = null;

  CW.nav = {
    get: function () { return current; },
    set: function (el) {
      if (current) current.classList.remove('focus');
      current = el || null;
      if (current) {
        current.classList.add('focus');
        if (current.scrollIntoView) current.scrollIntoView({ block: 'nearest' });
      }
    },
    first: function (root) { CW.nav.set(root.querySelector(SEL)); },
    move: function (root, dir) {
      var items = Array.prototype.filter.call(root.querySelectorAll(SEL), visible);
      if (!items.length) return;
      if (!current || items.indexOf(current) < 0) return CW.nav.set(items[0]);
      var a = rect(current), best = null, bestScore = Infinity;
      items.forEach(function (el) {
        if (el === current) return;
        var b = rect(el);
        var dx = b.cx - a.cx, dy = b.cy - a.cy;
        var along = { left: -dx, right: dx, up: -dy, down: dy }[dir];
        var across = (dir === 'left' || dir === 'right') ? Math.abs(dy) : Math.abs(dx);
        if (along <= 4) return;                               // not in that direction
        var score = along + across * 2.5;                     // prefer straight lines
        if (score < bestScore) { bestScore = score; best = el; }
      });
      if (best) CW.nav.set(best);
    },
    activate: function () {
      if (!current) return;
      var tag = current.tagName;
      if (tag === 'INPUT' || tag === 'SELECT') { current.focus(); return; }
      current.click();
    }
  };

  function rect(el) { var r = el.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; }
  function visible(el) { var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }
})();
