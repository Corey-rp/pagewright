// A small page-turning book for the home page: it can open itself, turn its own pages, and be
// dragged. Used by the stage at the top and by "Try it with your own PDF".
import { prefersReducedMotion } from './ui.js';
import { softShadows } from './pageshadow.js';

const TURN_MS = 950;      // one leaf
const REST_MS = 3500;     // between leaves
const OPEN_MS = 1000;     // before the cover opens
const SPREAD = 3;         // index shown when motion is reduced: pages 4 and 5
const MIN_PAGE = 170;     // a box narrower than two of these shows one page at a time

/**
 * Mounts a book in `host` (a .flipbook box that already has its size).
 * pages: [{ src, alt, cls }]. A blank back is added when the count is odd, so the book can close.
 * Returns { ready, next, prev, play, pause, playing, destroy }.
 */
export function mountBook(host, { pages, ratio = 3 / 4, autoplay = false, openOnce = false, onChange = () => {} }) {
  const n = pages.length;
  const shift = document.createElement('div');
  shift.className = 'flipbook__shift';
  shift.innerHTML = '<div class="flipbook__shadow"></div><div class="flipbook__edge flipbook__edge--l"></div><div class="flipbook__edge flipbook__edge--r"></div><div class="flipbook__flip"></div>';
  shift.dataset.pos = 'front';
  host.append(shift);

  const imgs = pages.map((p) => {
    const img = new Image();
    img.alt = p.alt;
    img.draggable = false;
    img.decoding = 'async';
    return img;
  });
  const leaves = pages.map((p, i) => {
    const el = document.createElement('div');
    el.className = `leaf ${p.cls || ''}`;
    el.append(imgs[i]);
    return el;
  });
  if (n > 2 && n % 2) {
    const back = document.createElement('div');
    back.className = 'leaf';
    leaves.push(back);
  }

  let flip = null;
  let render = null;
  let dead = false;
  let auto = autoplay;
  let once = !autoplay && openOnce;
  let own = false;          // true while this module, not the visitor, starts a turn
  let visible = false;      // any part on screen: frames run
  let active = false;       // enough on screen to turn pages by itself
  let reduce = prefersReducedMotion();
  let state = 'read';
  let timer = 0;
  let raf = 0;

  const spreads = () => flip.getPageCollection().getSpread();
  const at = () => flip.getPageCollection().getCurrentSpreadIndex();
  // page-flip can stay in "user_fold" after a drag where there is no page to turn
  const idle = () => state === 'read' || !flip.getFlipController().getCalculation();
  const atEnd = () => at() >= spreads().length - 1;

  const place = (s) => {
    const all = spreads();
    const single = flip.getOrientation() === 'portrait';
    const last = all.length - 1;
    shift.dataset.pos = single ? 'single' : s <= 0 ? 'front' : s >= last && all[last].length === 1 ? 'back' : 'open';
    shift.style.setProperty('--done', last > 0 ? Math.min(1, Math.max(0, s / last)) : 0);
  };
  const report = () => {
    if (dead || !flip) return;
    const shown = (spreads()[at()] || [0]).filter((i) => i < n).map((i) => i + 1);
    onChange({ shown, total: n, first: at() === 0, last: atEnd(), playing: auto, reduce });
  };

  const frame = (t) => { render.render(t); raf = requestAnimationFrame(frame); };
  const run = () => {
    const on = visible && !document.hidden && !dead && flip;
    if (on && !raf) { render.render(performance.now()); raf = requestAnimationFrame(frame); }
    if (!on && raf) { cancelAnimationFrame(raf); raf = 0; }
  };

  const schedule = (ms) => {
    clearTimeout(timer);
    if (dead || !flip || !(auto || once) || reduce || !active || document.hidden) return;
    timer = setTimeout(step, ms);
  };
  const stop = () => {
    once = false;
    clearTimeout(timer);
    shift.classList.remove('is-out');
    if (auto) { auto = false; report(); }
  };
  const turn = (dir) => {
    if (reduce || !raf) {
      render.finishAnimation();
      if (dir > 0 ? !atEnd() : at() > 0) flip[dir > 0 ? 'turnToNextPage' : 'turnToPrevPage']();
      return;
    }
    own = true;
    flip[dir > 0 ? 'flipNext' : 'flipPrev']('bottom');
    own = false;
  };
  function step() {
    if (!idle()) { schedule(800); return; }
    if (once) {
      once = false;
      if (at() === 0 && !atEnd()) turn(1);
      return;
    }
    if (atEnd()) { restart(); return; }
    const upcoming = spreads()[at() + 1] || [];
    if (upcoming.some((i) => imgs[i] && !imgs[i].complete)) { schedule(300); return; }
    turn(1);
  }
  function restart() {
    shift.classList.add('is-out');
    timer = setTimeout(() => {
      render.finishAnimation();
      flip.turnToPage(0);
      place(0);
      void shift.offsetWidth;
      shift.classList.remove('is-out');
      schedule(OPEN_MS + 400);
    }, 360);
  }

  // page-flip plays one animation step per pixel, so small books turn faster: even that out.
  const pace = () => {
    const px = Math.min(1000, Math.max(200, 2 * flip.getBoundsRect().pageWidth));
    flip.getSettings().flippingTime = reduce ? 1 : (TURN_MS * 1000) / px;
    flip.getSettings().showPageCorners = !reduce;
  };

  const io = new IntersectionObserver((entries) => {
    const e = entries[entries.length - 1];
    const was = active;
    visible = e.isIntersecting;
    active = e.intersectionRatio >= 0.35;
    run();
    if (active !== was) schedule(at() ? 1600 : OPEN_MS);
  }, { threshold: [0, 0.35] });
  const ro = new ResizeObserver(() => { if (flip && !dead) { flip.update(); pace(); } });
  const onHidden = () => { run(); schedule(1600); };
  const onMotion = () => {
    const was = reduce;
    reduce = prefersReducedMotion();
    if (was === reduce || !flip) return;
    pace();
    if (reduce) {
      clearTimeout(timer);
      shift.classList.remove('is-out');
      render.finishAnimation();
      if (at() === 0) flip.turnToPage(Math.min(SPREAD, n - 1));
      place(at());
    } else schedule(OPEN_MS);
    report();
  };
  const mq = matchMedia('(prefers-reduced-motion: reduce)');
  // Touch: a finger moving up or down scrolls the page, even while a leaf is turning. Sideways
  // turns the page the finger is moving: page-flip alone picks the direction from where the finger
  // is after a pause, so a slow swipe to the left could turn back.
  let finger = null;
  const point = (t) => {
    const r = flip.getUI().getDistElement().getBoundingClientRect();
    return { x: t.clientX - r.left, y: t.clientY - r.top };
  };
  const letGo = () => { flip.getUI().touchPoint = null; flip.userStop(null, true); };
  const onCancel = () => { finger = null; if (flip) letGo(); };
  const onTouchStart = (e) => { const t = e.changedTouches[0]; finger = { t, at: Date.now(), way: '', dir: 0 }; };
  const onTouchMove = (e) => {
    e.stopPropagation(); // page-flip listens on window
    if (!finger || !flip) return;
    const t = e.changedTouches[0];
    if (!finger.way) {
      const dx = t.clientX - finger.t.clientX;
      const dy = t.clientY - finger.t.clientY;
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= 8) return;
      letGo();
      finger.way = 'scroll';
      if (Math.abs(dx) <= Math.abs(dy)) return;
      finger.way = 'swipe';
      finger.dir = dx < 0 ? 1 : -1;
      const from = point(finger.t);
      const box = flip.getBoundsRect();
      const x = from.x - box.left;
      const back = flip.getOrientation() === 'portrait' ? x - box.pageWidth <= box.width / 5 : x < box.width / 2;
      const can = finger.dir > 0 ? !atEnd() && !back : at() > 0 && back;
      if (can && !reduce && idle()) { // the leaf follows the finger
        finger.way = 'fold';
        flip.startUserTouch(from);
        flip.userMove({ x: from.x - finger.dir * 6, y: from.y }, true);
      }
    }
    if (finger.way === 'fold') flip.userMove(point(t), true);
  };
  const onTouchEnd = (e) => {
    const f = finger;
    finger = null;
    if (!f?.dir || !flip) return;
    const far = (e.changedTouches[0].clientX - f.t.clientX) * -f.dir;
    const box = flip.getBoundsRect();
    const enough = Date.now() - f.at > 350 ? box.pageWidth * 0.3 : 30; // a slow drag has to mean it
    if (far < enough) return; // page-flip lays a held leaf back down
    letGo();
    stop();
    const ctl = flip.getFlipController();
    const calc = ctl.getCalculation();
    if (f.way === 'fold' && calc) { // finish the turn from where the leaf is
      ctl.animateFlippingTo(calc.getPosition(), { x: -box.pageWidth, y: calc.getCorner() === 'bottom' ? box.height : 0 }, true);
      return;
    }
    if (f.dir > 0 ? !atEnd() : at() > 0) turn(f.dir);
  };
  shift.addEventListener('click', stop);
  shift.addEventListener('touchcancel', onCancel);
  shift.addEventListener('touchstart', onTouchStart, { passive: true });
  shift.addEventListener('touchmove', onTouchMove, { passive: true });
  shift.addEventListener('touchend', onTouchEnd);
  document.addEventListener('visibilitychange', onHidden);
  window.addEventListener('pw:a11y', onMotion);
  mq.addEventListener('change', onMotion);

  const ready = (async () => {
    const load = (i) => { imgs[i].src = pages[i].src; return imgs[i].decode().catch(() => {}); };
    const firstFew = imgs.slice(0, reduce ? SPREAD + 2 : 3).map((_, i) => load(i));
    const [{ PageFlip }] = await Promise.all([
      import('../vendor/page-flip/page-flip.module.js'),
      Promise.race([Promise.all(firstFew), new Promise((r) => { setTimeout(r, 6000); })]),
    ]);
    if (dead) return false;
    imgs.forEach((img, i) => { if (!img.src) load(i); });
    const f = new PageFlip(shift.querySelector('.flipbook__flip'), {
      width: Math.round(ratio * 1000), height: 1000, size: 'stretch',
      minWidth: MIN_PAGE, maxWidth: 3000, minHeight: 60, maxHeight: 3000,
      autoSize: false, showCover: true, usePortrait: true, mobileScrollSupport: true,
      drawShadow: true, maxShadowOpacity: 0.4, flippingTime: TURN_MS, showPageCorners: !reduce,
      swipeDistance: 30, startZIndex: 1, startPage: reduce ? Math.min(SPREAD, n - 1) : 0,
    });
    // page-flip starts a frame loop that never ends, even after destroy(). Keep that first
    // request from being queued and draw from our own loop, which stops off screen.
    const real = window.requestAnimationFrame;
    window.requestAnimationFrame = () => 0;
    try { f.loadFromHTML(leaves); } finally { window.requestAnimationFrame = real; }
    flip = f;
    render = f.getRender();
    softShadows(f);
    pace();
    place(at());
    f.on('flip', () => { if (dead) return; place(at()); report(); });
    f.on('changeOrientation', () => { if (dead) return; place(at()); report(); });
    f.on('changeState', ({ data }) => {
      if (dead) return;
      state = data;
      if (data === 'user_fold' || (data === 'flipping' && !own)) stop();
      if (data === 'flipping') {
        const dir = f.getFlipController().getCalculation()?.getDirection();
        place(at() + (dir === 1 ? -1 : 1)); // glide while the leaf turns, not after it
      }
      if (data === 'read') schedule(atEnd() ? 2600 : REST_MS);
    });
    render.render(performance.now());
    void shift.offsetWidth; // settle the start position before its transition applies
    shift.classList.add('is-ready');
    io.observe(host);
    ro.observe(host);
    report();
    return true;
  })();

  return {
    ready,
    next() { stop(); if (flip && !atEnd()) turn(1); },
    prev() { stop(); if (flip && at() > 0) turn(-1); },
    play() { auto = true; once = false; report(); schedule(500); },
    pause: stop,
    get playing() { return auto; },
    destroy() {
      if (dead) return;
      dead = true;
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pw:a11y', onMotion);
      mq.removeEventListener('change', onMotion);
      try { flip?.destroy(); } catch { /* already detached */ }
      shift.remove();
    },
  };
}
