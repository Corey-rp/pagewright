// The flipbook reader: StPageFlip turns the pages. Pages come from one of two sources:
//   format 'pdf'   (samples, older local uploads): pdf.js renders each page lazily
//   format 'media' (new uploads, cloud): each page is an image or a video
// Video pages show a poster and play button, play inline with controls, pause when their page
// turns away, and keep pointer events from reaching page-flip so the controls never turn a page.
import { PageFlip } from '../vendor/page-flip/page-flip.module.js';
import { openPdf, renderPage, getOutline, canvasToBlob } from './pdf.js';
import { icon, esc, siteBase, prefersReducedMotion, $, $$ } from './ui.js';
import { isSoundOn, setSound, whoosh } from './sound.js';
import { openShareDialog } from './share.js';
import { addView, getThumbs, getPdfSource, getPages, triggerDownload, canDownload } from './data.js';
import { formatDuration } from './media.js';

const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3];
const MIN_PAGE_W = 240; // the book shows single pages when it is narrower than 2x this
const MAX_RENDER_PX = 2600; // cap per-page bitmap width to keep memory bounded
const THUMB_PX = 200;

const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
const fsEnabled = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);

export class Reader {
  constructor(host, pub, { embed = false, startPage = 0 } = {}) {
    this.host = host;
    this.pub = pub;
    this.embed = embed;
    this.startPage = startPage;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.shift = 0;
    this.current = 0;
    this.rendered = []; // rendered bitmap width per page index (0 = not rendered)
    this.jobs = new Map(); // page index -> in-flight render
    this.queue = [];
    this.thumbUrls = [];
    this.thumbQueue = [];
    this.thumbBusy = false;
    this.soundOn = isSoundOn();
    this.destroyed = false;
    this.listeners = [];
  }

  // ---------------------------------------------------------------- lifecycle
  async init() {
    this.renderShell();
    this.bindUi();
    try {
      this.status('Opening publication');
      if (this.pub.format === 'media') {
        const { pages, revoke } = await getPages(this.pub);
        this.revokeMedia = revoke;
        if (this.destroyed) { revoke(); return; }
        if (!pages.length) throw new Error('This publication has no pages.');
        this.media = pages;
        this.n = pages.length;
        const f = pages.find((p) => p.width && p.height);
        this.aspect = f ? f.width / f.height : 595 / 842;
        this.thumbUrls = pages.map((p) => p.thumb || p.poster || '');
      } else {
        const source = await getPdfSource(this.pub);
        const { pdf, task } = await openPdf(source, (p) => this.status(`Loading ${Math.round(p * 100)}%`));
        this.task = task;
        if (this.destroyed) { task.destroy(); return; }
        this.pdf = pdf;
        this.n = pdf.numPages;
        const first = await pdf.getPage(1);
        const vp = first.getViewport({ scale: 1 });
        this.aspect = vp.width / vp.height;
        const stored = await getThumbs(this.pub);
        if (stored?.length === this.n) this.thumbUrls = stored.map((b) => URL.createObjectURL(b));
        this.ownThumbUrls = true;
      }
      this.root.style.setProperty('--page-aspect', String(this.aspect));
      if (this.destroyed) return;

      // Set the slider range before createFlip(), which jumps to a deep-linked page and calls
      // onPage(); otherwise the value is clamped to the old max of 1.
      this.els.slider.max = String(this.n);
      this.els.slider.disabled = false;
      this.buildPages();
      this.layout();
      this.createFlip();
      this.status(null);
      addView(this.pub).catch(() => {});
      if (this.pdf) getOutline(this.pdf).then((items) => !this.destroyed && this.setupToc(items));
      this.root.focus({ preventScroll: true });
    } catch (err) {
      if (this.destroyed) return;
      console.error(err);
      this.status(`Sorry, this publication could not be opened. ${err?.message || ''}`);
    }
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.schedTimer);
    for (const [target, type, fn, opts] of this.listeners) target.removeEventListener(type, fn, opts);
    for (const job of this.jobs.values()) job.cancel();
    this.jobs.clear();
    this.thumbObserver?.disconnect();
    try { this.flip?.destroy(); } catch { /* already detached */ }
    if (this.ownThumbUrls) this.thumbUrls.forEach((u) => u && URL.revokeObjectURL(u));
    this.pageEls?.forEach((_, i) => this.releaseVideo(i));
    this.revokeMedia?.();
    this.pageEls?.forEach((el) => $$('canvas', el).forEach((c) => { c.width = 0; c.height = 0; }));
    this.task?.destroy();
    if (fsElement() === this.root) (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
  }

  on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this.listeners.push([target, type, fn, opts]);
  }

  // ---------------------------------------------------------------- DOM
  renderShell() {
    const p = this.pub;
    const docUrl = `${siteBase()}#/doc/${p.id}`;
    const canShare = p.allowShare !== false;
    const allowDownload = canDownload(p);
    const btn = (name, label, ico, extra = '', cls = '') => `<button class="icon-btn ${cls}" type="button" data-act="${name}" aria-label="${label}" title="${label}" ${extra}>${icon(ico)}</button>`;
    this.host.innerHTML = `
    <div class="reader ${this.embed ? 'reader--embed' : ''}" tabindex="-1" role="region" aria-label="Reader: ${esc(p.title)}">
      <header class="reader-bar reader-top">
        ${this.embed ? '' : `<a class="icon-btn" href="#/doc/${esc(p.id)}" aria-label="Back to publication details" title="Back">${icon('arrow-left')}</a>`}
        ${this.embed
          ? `<a class="reader-title" href="${esc(docUrl)}" target="_blank" rel="noopener" title="Open on Pagewright">${esc(p.title)}</a>`
          : `<h1 class="reader-title">${esc(p.title)}</h1>`}
        <div class="reader-tools">
          ${btn('toc', 'Table of contents', 'list', 'hidden aria-expanded="false"')}
          ${btn('thumbs', 'Page overview', 'grid', 'aria-expanded="false"')}
          ${canShare ? btn('share', 'Share', 'share') : ''}
          ${allowDownload ? btn('download', p.format === 'pdf' ? 'Download PDF' : 'Download original', 'download') : ''}
          ${this.embed ? '' : btn('sound', 'Page-turn sound', this.soundOn ? 'sound-on' : 'sound-off', `aria-pressed="${this.soundOn}"`, 'hide-sm')}
          ${fsEnabled() ? btn('fullscreen', 'Enter full screen', 'expand') : ''}
        </div>
      </header>
      <div class="reader-stage">
        <button class="edge" type="button" data-act="prev" aria-label="Previous page">${icon('chevron-left')}</button>
        <div class="book-viewport">
          <div class="zoom-layer"><div class="book"></div></div>
          <div class="pan-shield" hidden aria-hidden="true"></div>
        </div>
        <button class="edge" type="button" data-act="next" aria-label="Next page">${icon('chevron-right')}</button>
        <p class="reader-status" role="status" aria-live="polite"></p>
      </div>
      <footer class="reader-bar reader-bottom">
        <button class="icon-btn" type="button" data-act="first" aria-label="First page" title="First page (Home)">${icon('first')}</button>
        <button class="icon-btn" type="button" data-act="prev" aria-label="Previous page" title="Previous (Left arrow)">${icon('chevron-left')}</button>
        <label class="vh" for="pw-slider">Go to page</label>
        <input class="slider" id="pw-slider" type="range" min="1" max="1" value="1" step="1" disabled>
        <output class="counter" for="pw-slider" aria-live="polite">-</output>
        <button class="icon-btn" type="button" data-act="next" aria-label="Next page" title="Next (Right arrow)">${icon('chevron-right')}</button>
        <button class="icon-btn" type="button" data-act="last" aria-label="Last page" title="Last page (End)">${icon('last')}</button>
        <span class="sep" aria-hidden="true"></span>
        <button class="icon-btn" type="button" data-act="zoom-out" aria-label="Zoom out" title="Zoom out (-)" disabled>${icon('zoom-out')}</button>
        <span class="zoom-level" aria-live="polite">100%</span>
        <button class="icon-btn" type="button" data-act="zoom-in" aria-label="Zoom in" title="Zoom in (+)">${icon('zoom-in')}</button>
      </footer>
      <aside class="reader-panel" data-panel="thumbs" hidden aria-label="Page overview">
        <div class="reader-panel__head"><h2>Pages</h2><button class="icon-btn" type="button" data-act="close-panel" aria-label="Close page overview">${icon('close')}</button></div>
        <div class="reader-panel__body"><div class="thumbs"></div></div>
      </aside>
      <aside class="reader-panel" data-panel="toc" hidden aria-label="Table of contents">
        <div class="reader-panel__head"><h2>Contents</h2><button class="icon-btn" type="button" data-act="close-panel" aria-label="Close table of contents">${icon('close')}</button></div>
        <div class="reader-panel__body"><ul class="toc"></ul></div>
      </aside>
    </div>`;
    this.root = $('.reader', this.host);
    this.els = {
      stage: $('.reader-stage', this.root),
      viewport: $('.book-viewport', this.root),
      zoomLayer: $('.zoom-layer', this.root),
      book: $('.book', this.root),
      shield: $('.pan-shield', this.root),
      status: $('.reader-status', this.root),
      slider: $('.slider', this.root),
      counter: $('.counter', this.root),
      zoomLevel: $('.zoom-level', this.root),
      thumbsPanel: $('[data-panel="thumbs"]', this.root),
      tocPanel: $('[data-panel="toc"]', this.root),
    };
  }

  status(msg) {
    this.els.status.hidden = !msg;
    this.els.status.textContent = msg || '';
  }

  buildPages() {
    this.pageEls = [];
    for (let i = 0; i < this.n; i++) {
      const page = document.createElement('div');
      page.className = 'pw-page';
      const sheet = document.createElement('div');
      sheet.className = 'pw-sheet';
      sheet.innerHTML = `<span class="pw-num" aria-hidden="true">${i + 1}</span>`;
      const m = this.media?.[i];
      if (m?.type === 'video') {
        page.classList.add('pw-page--video');
        page.setAttribute('role', 'group');
        page.setAttribute('aria-label', `Page ${i + 1} of ${this.n}: video${m.duration ? `, ${formatDuration(m.duration)}` : ''}`);
        sheet.append(this.videoBox(i, m));
      } else {
        page.setAttribute('role', 'img');
        page.setAttribute('aria-label', `Page ${i + 1} of ${this.n}`);
      }
      if (m?.type === 'video') {
        // poster is part of the video box
      } else if (this.thumbUrls[i]) {
        const img = new Image();
        img.className = 'pw-thumb';
        img.alt = '';
        img.src = this.thumbUrls[i];
        sheet.append(img);
      }
      page.append(sheet);
      this.pageEls.push(page);
      this.rendered[i] = 0;
    }
  }

  // ---------------------------------------------------------------- video pages
  videoBox(i, m) {
    const box = document.createElement('div');
    box.className = 'pw-media';
    const ar = m.width && m.height ? m.width / m.height : 16 / 9;
    box.style.setProperty('--ar', String(ar));
    box.innerHTML = `
      ${m.poster ? `<img class="pw-poster" src="${esc(m.poster)}" alt="" draggable="false">` : ''}
      <button class="pw-play" type="button" data-page="${i}" aria-label="Play video on page ${i + 1}${m.duration ? ` (${formatDuration(m.duration)})` : ''}">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5.5v13l11-6.5z"/></svg>
      </button>
      ${m.duration ? `<span class="pw-duration" aria-hidden="true">${formatDuration(m.duration)}</span>` : ''}`;
    // Keep page-flip from seeing presses on the video, its controls or the play button, so
    // seeking, volume and play never start a page turn.
    for (const type of ['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend', 'click', 'dblclick']) {
      box.addEventListener(type, (e) => {
        e.stopPropagation();
        if (type === 'click' && e.target.closest('.pw-play')) this.playVideo(i);
      }, { passive: true });
    }
    return box;
  }

  attachVideo(i) {
    const m = this.media[i];
    const box = $('.pw-media', this.pageEls[i]);
    if (!box || $('video', box)) return $('video', box);
    const v = document.createElement('video');
    v.className = 'pw-video';
    v.playsInline = true;
    v.preload = 'metadata';
    if (m.poster) v.poster = m.poster;
    v.src = m.src;
    v.setAttribute('aria-label', `Video on page ${i + 1}`);
    v.addEventListener('play', () => box.classList.add('is-playing'));
    v.addEventListener('error', () => {
      if (!v.getAttribute('src')) return;
      box.classList.add('is-error');
      const note = document.createElement('p');
      note.className = 'pw-video-error';
      note.textContent = 'This browser cannot play this video format.';
      box.append(note);
    }, { once: true });
    box.prepend(v);
    return v;
  }

  playVideo(i) {
    const v = this.attachVideo(i);
    if (!v) return;
    v.controls = true;
    v.closest('.pw-media').classList.add('is-started');
    v.play().catch(() => { /* blocked or unsupported; controls stay visible */ });
    v.focus({ preventScroll: true });
  }

  releaseVideo(i) {
    const box = this.pageEls?.[i] && $('.pw-media', this.pageEls[i]);
    const v = box && $('video', box);
    if (!v) return;
    v.pause();
    v.removeAttribute('src');
    v.load();
    v.remove();
    box.classList.remove('is-started', 'is-playing', 'is-error');
    $('.pw-video-error', box)?.remove();
  }

  pauseHiddenVideos(a, b) {
    this.media?.forEach((m, i) => {
      if (m.type !== 'video' || i === a || i === b) return;
      const v = $('video', this.pageEls[i]);
      if (v && !v.paused) v.pause();
    });
  }

  // ---------------------------------------------------------------- page-flip
  createFlip() {
    const reduce = prefersReducedMotion();
    this.flip = new PageFlip(this.els.book, {
      width: Math.round(this.aspect * 1000),
      height: 1000,
      size: 'stretch',
      minWidth: MIN_PAGE_W,
      maxWidth: 5000,
      minHeight: 100,
      maxHeight: 8000,
      autoSize: true,
      showCover: true,
      usePortrait: true,
      mobileScrollSupport: false,
      drawShadow: true,
      maxShadowOpacity: 0.45,
      flippingTime: reduce ? 220 : 760,
      showPageCorners: !reduce,
      swipeDistance: 30,
      startPage: Math.min(Math.max(0, this.startPage), this.n - 1),
      startZIndex: 1,
    });
    this.flip.loadFromHTML(this.pageEls);
    this.applyBookWidth();
    this.flip.on('flip', (e) => this.onPage(e.data));
    this.flip.on('changeOrientation', () => this.onPage(this.flip.getCurrentPageIndex()));
    this.flip.on('changeState', (e) => {
      if (e.data === 'flipping' && this.flipState !== 'flipping' && this.soundOn) whoosh();
      if (e.data === 'flipping' || e.data === 'user_fold') this.pauseHiddenVideos(-1, -1);
      this.flipState = e.data;
    });
    this.onPage(this.flip.getCurrentPageIndex());
  }

  /** Sizes the book so a full spread (or single page) fits the stage at 100%. */
  layout() {
    const vp = this.els.viewport;
    const cs = getComputedStyle(vp);
    const availW = vp.clientWidth - 8;
    const availH = vp.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const a = this.aspect;
    let w = 0;
    if (this.n > 1 && availW >= MIN_PAGE_W * 2) {
      w = Math.min(availW, availH * a * 2);
      if (w < MIN_PAGE_W * 2) w = 0;
    }
    if (!w) w = Math.min(availW, availH * a, MIN_PAGE_W * 2 - 1);
    this.bookW = Math.max(120, Math.floor(w));
    this.applyBookWidth();
  }

  applyBookWidth() {
    const s = this.els.book.style;
    s.width = `${this.bookW}px`;
    s.maxWidth = 'none';
    s.minWidth = '0';
    s.minHeight = '0';
    this.flip?.update();
  }

  get landscape() {
    return this.flip?.getOrientation() === 'landscape';
  }

  spread(idx) {
    if (!this.landscape) return [idx, null];
    if (idx === 0) return [0, null];
    const left = idx % 2 ? idx : idx - 1;
    return [left, left + 1 < this.n ? left + 1 : null];
  }

  onPage(idx) {
    this.current = idx;
    const [a, b] = this.spread(idx);
    const label = b !== null ? `${a + 1}–${b + 1} / ${this.n}` : `${a + 1} / ${this.n}`;
    this.els.counter.textContent = label;
    this.els.slider.value = String(a + 1);
    this.els.slider.setAttribute('aria-valuetext', `Page ${label.replace(' / ', ' of ')}`);
    const atStart = a <= 0;
    const atEnd = (b ?? a) >= this.n - 1;
    $$('[data-act="prev"], [data-act="first"]', this.root).forEach((el) => { el.disabled = atStart; });
    $$('[data-act="next"], [data-act="last"]', this.root).forEach((el) => { el.disabled = atEnd; });
    // Centre a lone cover (right half) or lone back page (left half) in landscape.
    this.shift = this.landscape && b === null ? (a === 0 ? -this.bookW / 4 : this.bookW / 4) : 0;
    this.applyTransform();
    $$('.thumb', this.els.thumbsPanel).forEach((t) => {
      const i = Number(t.dataset.page);
      t.setAttribute('aria-current', String(i === a || i === b));
    });
    if (!this.embed) history.replaceState(null, '', `#/read/${this.pub.id}/${a + 1}`);
    this.pauseHiddenVideos(a, b);
    this.schedule();
  }

  // ---------------------------------------------------------------- lazy rendering
  schedule() {
    clearTimeout(this.schedTimer);
    this.schedTimer = setTimeout(() => this.renderVisible(), 40);
  }

  targetPx() {
    const pageW = this.landscape ? this.bookW / 2 : this.bookW;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    return Math.min(MAX_RENDER_PX, Math.ceil(pageW * dpr * this.zoom));
  }

  renderVisible() {
    if (this.media && !this.destroyed) { this.renderMedia(); return; }
    if (!this.pdf || this.destroyed) return;
    const [a, b] = this.spread(this.current);
    const last = b ?? a;
    const want = this.targetPx();
    const ahead = this.landscape ? 4 : 2;
    const order = [a, b];
    for (let k = 1; k <= ahead; k++) order.push(last + k);
    for (let k = 1; k <= ahead; k++) order.push(a - k);
    const valid = [...new Set(order.filter((p) => p !== null && p >= 0 && p < this.n))];
    this.queue = valid.filter((p) => this.rendered[p] < want * 0.9 && !this.jobs.has(p));
    this.wantPx = want;

    // Release bitmaps far from the current spread so long documents stay light.
    const keep = this.zoom > 1.5 ? 3 : 6;
    for (let p = 0; p < this.n; p++) {
      if (p >= a - keep && p <= last + keep) continue;
      if (this.jobs.has(p)) { this.jobs.get(p).cancel(); this.jobs.delete(p); }
      if (this.rendered[p]) this.releasePage(p);
    }
    this.pump();
  }

  pump() {
    while (this.jobs.size < 2 && this.queue.length) {
      const p = this.queue.shift();
      const want = this.wantPx;
      const job = renderPage(this.pdf, p + 1, want);
      this.jobs.set(p, job);
      job.promise.then((canvas) => {
        if (this.destroyed || this.jobs.get(p) !== job) return;
        const sheet = this.pageEls[p].firstElementChild;
        $$('canvas', sheet).forEach((c) => { c.width = 0; c.height = 0; c.remove(); });
        canvas.setAttribute('aria-hidden', 'true');
        sheet.append(canvas);
        this.rendered[p] = want;
      }).catch(() => { /* cancelled or failed; page keeps its placeholder */ })
        .finally(() => {
          if (this.jobs.get(p) === job) this.jobs.delete(p);
          if (!this.destroyed) this.pump();
        });
    }
  }

  /** Media pages: load full images and attach video sources only near the current spread. */
  renderMedia() {
    const [a, b] = this.spread(this.current);
    const last = b ?? a;
    const ahead = this.landscape ? 4 : 2;
    const videoAhead = this.landscape ? 2 : 1;
    const keep = 8;
    for (let p = 0; p < this.n; p++) {
      const m = this.media[p];
      const sheet = this.pageEls[p].firstElementChild;
      if (m.type === 'video') {
        if (p >= a - videoAhead && p <= last + videoAhead) this.attachVideo(p);
        else this.releaseVideo(p);
        continue;
      }
      const near = p >= a - ahead && p <= last + ahead;
      const full = $('img.pw-full', sheet);
      if (near && !full && m.src) {
        const img = new Image();
        img.className = 'pw-full';
        img.alt = '';
        img.decoding = 'async';
        img.draggable = false;
        img.src = m.src;
        sheet.append(img);
      } else if (!near && full && (p < a - keep || p > last + keep)) {
        full.remove();
      }
    }
  }

  releasePage(p) {
    const sheet = this.pageEls[p].firstElementChild;
    $$('canvas', sheet).forEach((c) => { c.width = 0; c.height = 0; c.remove(); });
    this.rendered[p] = 0;
  }

  // ---------------------------------------------------------------- zoom and pan
  setZoom(z) {
    this.zoom = Math.min(3, Math.max(1, z));
    if (this.zoom === 1) { this.panX = 0; this.panY = 0; }
    this.clampPan();
    this.els.shield.hidden = this.zoom === 1;
    this.els.zoomLevel.textContent = `${Math.round(this.zoom * 100)}%`;
    $('[data-act="zoom-out"]', this.root).disabled = this.zoom <= 1;
    $('[data-act="zoom-in"]', this.root).disabled = this.zoom >= 3;
    this.applyTransform();
    this.schedule();
  }

  zoomStep(dir) {
    const i = ZOOMS.findIndex((z) => z >= this.zoom - 0.001);
    const next = dir > 0 ? ZOOMS[Math.min(ZOOMS.length - 1, (ZOOMS[i] > this.zoom + 0.001 ? i : i + 1))] : ZOOMS[Math.max(0, i - 1)];
    this.setZoom(next ?? 1);
  }

  clampPan() {
    const vp = this.els.viewport;
    const bookH = this.els.book.offsetHeight || vp.clientHeight;
    const maxX = Math.max(0, (this.bookW * this.zoom - vp.clientWidth) / 2 + 48);
    const maxY = Math.max(0, (bookH * this.zoom - vp.clientHeight) / 2 + 48);
    this.panX = Math.min(maxX, Math.max(-maxX, this.panX));
    this.panY = Math.min(maxY, Math.max(-maxY, this.panY));
  }

  applyTransform() {
    this.els.zoomLayer.style.transform = `translate(${this.shift * this.zoom + this.panX}px, ${this.panY}px) scale(${this.zoom})`;
  }

  // ---------------------------------------------------------------- panels
  togglePanel(name, force) {
    const panel = name === 'toc' ? this.els.tocPanel : this.els.thumbsPanel;
    const other = name === 'toc' ? this.els.thumbsPanel : this.els.tocPanel;
    const open = force ?? panel.hidden;
    other.hidden = true;
    panel.hidden = !open;
    $$('[data-act="toc"], [data-act="thumbs"]', this.root).forEach((b) => b.setAttribute('aria-expanded', String(b.dataset.act === name && open)));
    if (open && name === 'thumbs') this.buildThumbs();
    if (open) $('.reader-panel__body button, .reader-panel__head button', panel)?.focus();
    else $(`[data-act="${name}"]`, this.root)?.focus();
  }

  closePanels() {
    const wasOpen = !this.els.thumbsPanel.hidden || !this.els.tocPanel.hidden;
    if (!this.els.thumbsPanel.hidden) this.togglePanel('thumbs', false);
    if (!this.els.tocPanel.hidden) this.togglePanel('toc', false);
    return wasOpen;
  }

  buildThumbs() {
    if (!this.n) return;
    const grid = $('.thumbs', this.els.thumbsPanel);
    if (!grid.childElementCount) {
      grid.innerHTML = Array.from({ length: this.n }, (_, i) => `
        <button class="thumb" type="button" data-page="${i}" aria-label="Go to page ${i + 1}">
          <span class="thumb__img">${this.thumbUrls[i] ? `<img src="${this.thumbUrls[i]}" alt="" loading="lazy">` : ''}</span>
          <span>${i + 1}</span>
        </button>`).join('');
      if (this.pdf && this.thumbUrls.filter(Boolean).length < this.n) {
        this.thumbObserver = new IntersectionObserver((entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            const i = Number(e.target.dataset.page);
            this.thumbObserver.unobserve(e.target);
            if (!this.thumbUrls[i]) this.thumbQueue.push(i);
          }
          this.pumpThumbs();
        }, { root: $('.reader-panel__body', this.els.thumbsPanel), rootMargin: '200px' });
        $$('.thumb', grid).forEach((t) => this.thumbObserver.observe(t));
      }
    }
    this.onPage(this.current);
    $('.thumb[aria-current="true"]', grid)?.scrollIntoView({ block: 'center' });
  }

  async pumpThumbs() {
    if (this.thumbBusy) return;
    this.thumbBusy = true;
    while (this.thumbQueue.length && !this.destroyed) {
      const i = this.thumbQueue.shift();
      try {
        const canvas = await renderPage(this.pdf, i + 1, THUMB_PX).promise;
        const blob = await canvasToBlob(canvas, 0.7);
        canvas.width = 0;
        if (this.destroyed || !blob) break;
        this.thumbUrls[i] = URL.createObjectURL(blob);
        const slot = $(`.thumb[data-page="${i}"] .thumb__img`, this.els.thumbsPanel);
        if (slot) slot.innerHTML = `<img src="${this.thumbUrls[i]}" alt="">`;
      } catch { /* skip */ }
    }
    this.thumbBusy = false;
  }

  setupToc(items) {
    if (!items.length) return;
    const li = (it) => `<li>${it.page === null
      ? `<span>${esc(it.title)}</span>`
      : `<button type="button" data-page="${it.page}"><span>${esc(it.title)}</span><span>${it.page + 1}</span></button>`}
      ${it.children.length ? `<ul>${it.children.map(li).join('')}</ul>` : ''}</li>`;
    $('.toc', this.els.tocPanel).innerHTML = items.map(li).join('');
    $('[data-act="toc"]', this.root).hidden = false;
  }

  goTo(i, animate = false) {
    if (!this.flip) return;
    const idx = Math.min(this.n - 1, Math.max(0, i));
    if (animate) this.flip.flip(idx);
    else this.flip.turnToPage(idx);
  }

  // ---------------------------------------------------------------- input
  async toggleFullscreen() {
    try {
      if (fsElement()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else await (this.root.requestFullscreen || this.root.webkitRequestFullscreen).call(this.root);
    } catch { /* denied */ }
  }

  bindUi() {
    const r = this.root;
    this.on(r, 'click', (e) => {
      const thumb = e.target.closest('.thumb, .toc button');
      if (thumb) {
        this.goTo(Number(thumb.dataset.page));
        if (window.innerWidth < 900) this.closePanels();
        return;
      }
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      switch (b.dataset.act) {
        case 'prev': this.flip?.flipPrev(); break;
        case 'next': this.flip?.flipNext(); break;
        case 'first': this.goTo(0); break;
        case 'last': this.goTo(this.n - 1); break;
        case 'zoom-in': this.zoomStep(1); break;
        case 'zoom-out': this.zoomStep(-1); break;
        case 'thumbs': this.togglePanel('thumbs'); break;
        case 'toc': this.togglePanel('toc'); break;
        case 'close-panel': this.closePanels(); break;
        case 'share': openShareDialog(this.pub, this.root); break;
        case 'download': triggerDownload(this.pub); break;
        case 'fullscreen': this.toggleFullscreen(); break;
        case 'sound':
          this.soundOn = !this.soundOn;
          setSound(this.soundOn);
          b.setAttribute('aria-pressed', String(this.soundOn));
          b.innerHTML = icon(this.soundOn ? 'sound-on' : 'sound-off');
          if (this.soundOn) whoosh();
          break;
        default:
      }
    });

    this.on(this.els.slider, 'input', () => {
      this.els.counter.textContent = `${this.els.slider.value} / ${this.n}`;
    });
    this.on(this.els.slider, 'change', () => this.goTo(Number(this.els.slider.value) - 1));

    this.on(window, 'keydown', (e) => {
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.target.closest?.('input, textarea, select, dialog, video, .pw-media, [contenteditable="true"]')) return;
      switch (e.key) {
        case 'ArrowLeft': case 'PageUp': this.flip?.flipPrev(); break;
        case 'ArrowRight': case 'PageDown': this.flip?.flipNext(); break;
        case 'Home': this.goTo(0); break;
        case 'End': this.goTo(this.n - 1); break;
        case '+': case '=': this.zoomStep(1); break;
        case '-': case '_': this.zoomStep(-1); break;
        case '0': this.setZoom(1); break;
        case 'Escape':
          if (this.closePanels()) break;
          if (this.zoom > 1) { this.setZoom(1); break; }
          if (fsElement()) break; // the browser exits full screen itself
          if (!this.embed) location.hash = `#/doc/${this.pub.id}`;
          break;
        default: return;
      }
      e.preventDefault();
    });

    // Resize before page-flip's own handler (registered later) so it measures the new width.
    let rafId;
    this.on(window, 'resize', () => {
      if (!this.flip) return;
      this.layout();
      this.clampPan();
      this.onPage(this.flip.getCurrentPageIndex());
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => this.layout());
    });
    const onFs = () => {
      const b = $('[data-act="fullscreen"]', r);
      if (!b) return;
      const on = fsElement() === r;
      b.setAttribute('aria-label', on ? 'Exit full screen' : 'Enter full screen');
      b.title = b.getAttribute('aria-label');
      b.innerHTML = icon(on ? 'shrink' : 'expand');
      setTimeout(() => window.dispatchEvent(new Event('resize')), 60);
    };
    this.on(document, 'fullscreenchange', onFs);
    this.on(document, 'webkitfullscreenchange', onFs);

    // Pan while zoomed. The shield sits over the book so page-flip ignores these gestures.
    const sh = this.els.shield;
    let drag = null;
    this.on(sh, 'pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, px: this.panX, py: this.panY };
      sh.setPointerCapture(e.pointerId);
      this.els.zoomLayer.classList.add('is-panning');
    });
    this.on(sh, 'pointermove', (e) => {
      if (!drag) return;
      this.panX = drag.px + (e.clientX - drag.x);
      this.panY = drag.py + (e.clientY - drag.y);
      this.clampPan();
      this.applyTransform();
    });
    const endDrag = () => { drag = null; this.els.zoomLayer.classList.remove('is-panning'); };
    this.on(sh, 'pointerup', endDrag);
    this.on(sh, 'pointercancel', endDrag);
    this.on(sh, 'dblclick', () => this.setZoom(1));
    this.on(this.els.viewport, 'wheel', (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        this.zoomStep(e.deltaY < 0 ? 1 : -1);
      } else if (this.zoom > 1) {
        e.preventDefault();
        this.panX -= e.deltaX;
        this.panY -= e.deltaY;
        this.clampPan();
        this.els.zoomLayer.classList.add('is-panning');
        this.applyTransform();
        clearTimeout(this.wheelT);
        this.wheelT = setTimeout(() => this.els.zoomLayer.classList.remove('is-panning'), 120);
      }
    }, { passive: false });
  }
}
