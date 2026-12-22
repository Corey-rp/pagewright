// The flipbook reader: StPageFlip turns the pages. Pages come from one of two sources:
//   format 'pdf'   (samples, older local uploads): pdf.js renders each page lazily
//   format 'media' (new uploads, cloud): each page is an image or a video
// Video pages show a poster and play button, play inline with controls, pause when their page
// turns away, and keep pointer events from reaching page-flip so the controls never turn a page.
// Link pages (social posts) show a click-to-load card; the provider iframe is created only after
// a click (or when "load automatically this session" is ticked) and taken out again when the page
// turns away or scrolls far off. The iframe src is always rebuilt from the validated post id.
// Two reading modes (remembered in localStorage): 'horizontal' (the page-flip book) and
// 'vertical' (pages stacked in a scrolling column, lazy-loaded with IntersectionObserver).
// Deep zoom: above 150% the visible pages swap to their full-resolution originals (image file,
// or the page rendered from the source PDF) and release them when zooming out or moving away.
import { PageFlip } from '../vendor/page-flip/page-flip.module.js';
import { softShadows } from './pageshadow.js';
import { openPdf, renderPage, getOutline, canvasToBlob } from './pdf.js';
import { BookText } from './booktext.js';
import { icon, esc, siteBase, prefersReducedMotion, a11yOpener, $, $$ } from './ui.js';
import { isSoundOn, setSound, whoosh } from './sound.js';
import { openShareDialog } from './share.js';
import { addView, getThumbs, getPdfSource, getPages, canDownload, getUser } from './data.js';
import { openDownloadDialog } from './download.js';
import { formatDuration } from './media.js';
import { Pins } from './pins.js';
import { trackEvent } from './analytics.js';
import { ReadTracker } from './readstats.js';
import { PageLinks } from './pagelinks.js';
import { formatPrice, buyPublication } from './sales.js';
import { PROVIDERS, embedFrom, embedLabel, glyph, allowFor, SANDBOX, autoLoad, setAutoLoad } from './embeds.js';

const ZOOMS = [1, 1.25, 1.5, 2, 2.5, 3];
const MIN_PAGE_W = 240; // the book shows single pages when it is narrower than 2x this
const MAX_RENDER_PX = 2600; // cap per-page bitmap width to keep memory bounded
const DEEP_ZOOM = 1.5; // above this zoom, pages swap to their originals
const DEEP_MAX_EDGE = 4096; // long-edge cap for deep-zoom renders
const THUMB_PX = 200;
const MODE_KEY = 'pw:readMode';
const V_GAP = 24; // px between pages in vertical mode
// Players laid out at a width of their own and scaled to the page (see fitEmbed). Instagram's
// player is never narrower than 326px, and its height depends on the post, which it reports.
const EMBED_LAYOUT = { instagram: { min: 326, max: 500, origin: 'https://www.instagram.com' } };
let scrollbarW;
/** Width of a classic (non-overlay) scrollbar in this browser; 0 on phones. */
const scrollbarWidth = () => {
  if (scrollbarW === undefined) {
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute; top:-999px; width:100px; height:50px; overflow:scroll;';
    document.body.append(d);
    scrollbarW = d.offsetWidth - d.clientWidth;
    d.remove();
  }
  return scrollbarW;
};
const readMode = () => { try { return localStorage.getItem(MODE_KEY) === 'vertical' ? 'vertical' : 'horizontal'; } catch { return 'horizontal'; } };

const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
const fsEnabled = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);

/** The publisher's accent as CSS custom properties for the reader root: --red and a darker --red-dark. */
export function accentStyle(hex) {
  const n = parseInt(hex.slice(1), 16);
  const d = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * 0.82).toString(16).padStart(2, '0')).join('');
  return `--red: ${hex}; --red-dark: #${d};`;
}

export class Reader {
  constructor(host, pub, { embed = false, startPage = 0, pin = null, branding = null } = {}) {
    this.focusPin = pin;
    this.branding = branding;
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
    this.mode = readMode();
    this.vRendered = []; // vertical mode: rendered bitmap width per page (pdf format)
    this.vJobs = new Map();
    this.deep = new Map(); // page index -> { el, job } for deep-zoom originals
    this.origPdfs = new Map(); // original PDF url -> Promise<{ pdf, task }>
    this.destroyed = false;
    this.listeners = [];
  }

  // ---------------------------------------------------------------- lifecycle
  async init() {
    if (this.pub.source === 'cloud') this.user = await getUser().catch(() => null);
    if (this.destroyed) return;
    this.reads = new ReadTracker(this.pub, { embed: this.embed, isOwner: !!this.user && this.user.id === this.pub.owner });
    if (this.destroyed) return;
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
      this.links = new PageLinks(this);
      this.setMode(this.mode, true);
      this.status(null);
      if (this.pub.source === 'cloud' && !this.embed && this.media) {
        this.pins = new Pins(this, this.focusPin);
        this.pins.onZoom();
        this.pins.load();
      }
      addView(this.pub).catch(() => {});
      if (this.pdf) getOutline(this.pdf).then((items) => !this.destroyed && this.setupToc(items));
      this.words = new BookText(this);
      this.words.load();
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
    this.vObserver?.disconnect();
    this.vEls?.forEach((_, i) => this.unloadV(i));
    this.releaseDeep();
    this.pins?.destroy();
    this.words?.destroy();
    this.reads?.destroy();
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
    const canShare = p.allowShare !== false && p.visibility !== 'private';
    const allowDownload = canDownload(p, this.user);
    const vertical = this.mode === 'vertical';
    const btn = (name, label, ico, extra = '', cls = '') => `<button class="icon-btn ${cls}" type="button" data-act="${name}" aria-label="${label}" title="${label}" ${extra}>${icon(ico)}</button>`;
    const b = this.branding;
    const accent = b?.accent ? ` style="${esc(accentStyle(b.accent))}"` : '';
    this.host.innerHTML = `
    <div class="reader ${this.embed ? 'reader--embed' : ''}${b ? ' reader--branded' : ''}" tabindex="-1" role="region" aria-label="Reader: ${esc(p.title)}"${accent}>
      <header class="reader-bar reader-top">
        ${this.embed ? '' : `<a class="icon-btn" href="#/doc/${esc(p.id)}" aria-label="Back to publication details" title="Back">${icon('arrow-left')}</a>`}
        ${b?.logoUrl ? `<img class="reader-logo" src="${esc(b.logoUrl)}" alt="" decoding="async">` : ''}
        ${this.embed
          ? `<a class="reader-title" href="${esc(docUrl)}" target="_blank" rel="noopener" title="${b?.hideMark ? 'Open publication' : 'Open on Pagewright'}">${esc(p.title)}</a>`
          : `<h1 class="reader-title">${esc(p.title)}</h1>`}
        <div class="reader-tools">
          ${btn('toc', 'Table of contents', 'list', 'hidden aria-expanded="false"')}
          ${btn('thumbs', 'Page overview', 'grid', 'aria-expanded="false"')}
          ${p.source === 'cloud' && !this.embed ? `${btn('pins', 'Show pinned comments', 'chat', 'hidden aria-pressed="true"', 'pin-toggle')}${btn('pin-add', 'Pin a comment to a page', 'pin', 'hidden aria-pressed="false"')}` : ''}
          ${this.embed ? '' : a11yOpener()}
          ${btn('more', 'More options', 'more', 'aria-expanded="false" aria-haspopup="true"', 'reader-more__btn')}
          <div class="reader-more">
            ${btn('search', 'Search in this book', 'search', 'hidden aria-expanded="false"')}
            ${btn('text', 'Read as text', 'text', 'hidden aria-pressed="false"')}
            ${canShare ? btn('share', 'Share', 'share') : ''}
            ${btn('mode', 'Vertical scrolling', 'rows', `aria-pressed="${vertical}"`)}
            ${allowDownload ? btn('download', 'Download', 'download') : ''}
            ${this.embed ? '' : btn('sound', 'Page-turn sound', this.soundOn ? 'sound-on' : 'sound-off', `aria-pressed="${this.soundOn}"`)}
            ${fsEnabled() ? btn('fullscreen', 'Enter full screen', 'expand') : ''}
          </div>
        </div>
      </header>
      <div class="reader-stage">
        <button class="edge" type="button" data-act="prev" aria-label="Previous page">${icon('chevron-left')}</button>
        <div class="book-viewport">
          <div class="zoom-layer"><div class="book"></div></div>
          <div class="pan-shield" hidden aria-hidden="true"></div>
        </div>
        <button class="edge" type="button" data-act="next" aria-label="Next page">${icon('chevron-right')}</button>
        <div class="vscroll" hidden><div class="vcol"></div></div>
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
      <aside class="reader-panel" data-panel="search" hidden aria-label="Search in this book">
        <div class="reader-panel__head"><h2>Search</h2><button class="icon-btn" type="button" data-act="close-panel" aria-label="Close search">${icon('close')}</button></div>
        <div class="reader-panel__find"><label class="vh" for="pw-find">Search in this book</label><input id="pw-find" name="find" type="search" placeholder="A word or phrase…" autocomplete="off" spellcheck="false" enterkeyhint="search"></div>
        <p class="find-count meta" role="status"></p>
        <div class="reader-panel__body"><ol class="find"></ol></div>
      </aside>
      <section class="reader-text" hidden tabindex="0" aria-label="Text of ${esc(p.title)}"></section>
    </div>`;
    this.root = $('.reader', this.host);
    this.els = {
      stage: $('.reader-stage', this.root),
      viewport: $('.book-viewport', this.root),
      zoomLayer: $('.zoom-layer', this.root),
      book: $('.book', this.root),
      vscroll: $('.vscroll', this.root),
      vcol: $('.vcol', this.root),
      shield: $('.pan-shield', this.root),
      status: $('.reader-status', this.root),
      slider: $('.slider', this.root),
      counter: $('.counter', this.root),
      zoomLevel: $('.zoom-level', this.root),
      thumbsPanel: $('[data-panel="thumbs"]', this.root),
      tocPanel: $('[data-panel="toc"]', this.root),
      searchPanel: $('[data-panel="search"]', this.root),
      text: $('.reader-text', this.root),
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
      } else if (m?.type === 'embed') {
        page.classList.add('pw-page--embed');
        page.setAttribute('role', 'group');
        page.setAttribute('aria-label', `Page ${i + 1} of ${this.n}: ${embedLabel(m.embed)}`);
        sheet.append(this.embedBox(i, m));
      } else if (m?.type === 'paywall') {
        page.classList.add('pw-page--paywall');
        page.setAttribute('role', 'group');
        page.setAttribute('aria-label', 'The rest of this publication is for sale');
        sheet.append(this.paywallBox(m));
      } else {
        page.setAttribute('role', 'img');
        page.setAttribute('aria-label', `Page ${i + 1} of ${this.n}`);
      }
      if (m?.type === 'video' || m?.type === 'embed' || m?.type === 'paywall') {
        // poster / card is part of the box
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

  // ---------------------------------------------------------------- paywall (books for sale)
  paywallBox(m) {
    const box = document.createElement('div');
    box.className = 'pw-paywall';
    const price = formatPrice(m.price, m.currency);
    box.innerHTML = `
      <p class="pw-paywall__kicker">${m.preview} of ${m.total} pages free</p>
      <p class="pw-paywall__title">Keep reading</p>
      <p class="pw-paywall__text">Buy this publication to read all ${m.total} pages, on any device, whenever you like.</p>
      <button class="btn btn--primary pw-paywall__buy" type="button" data-buy>Buy for ${esc(price)}</button>
      <p class="pw-paywall__note">Secure payment by Stripe</p>`;
    // The page-turn library listens for presses on pages; keep the button's own.
    ['pointerdown', 'mousedown', 'touchstart'].forEach((t) => box.addEventListener(t, (e) => e.stopPropagation(), { passive: true }));
    $('[data-buy]', box).addEventListener('click', () => buyPublication(this.pub, $('[data-buy]', box), { embed: this.embed }));
    return box;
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
        if (type === 'click' && e.target.closest('.pw-play')) this.playVideo(i, box);
      }, { passive: true });
    }
    return box;
  }

  attachVideo(i, box = $('.pw-media', this.pageEls[i])) {
    const m = this.media[i];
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

  playVideo(i, box) {
    const v = this.attachVideo(i, box);
    if (!v) return;
    v.controls = true;
    v.closest('.pw-media').classList.add('is-started');
    v.play().catch(() => { /* blocked or unsupported; controls stay visible */ });
    v.focus({ preventScroll: true });
  }

  releaseVideo(i, box = this.pageEls?.[i] && $('.pw-media', this.pageEls[i])) {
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

  // ---------------------------------------------------------------- link (embed) pages
  embedBox(i, m) {
    const box = document.createElement('div');
    box.className = 'pw-embed';
    const e = embedFrom(m.embed);
    if (!e) {
      box.innerHTML = '<div class="pw-embed__card"><p class="pw-embed__note">This link can no longer be shown.</p></div>';
      return box;
    }
    const P = PROVIDERS[e.provider];
    const name = P.name;
    const thumb = P.thumb?.(e);
    box.dataset.provider = e.provider;
    box.dataset.kind = e.kind;
    box.style.setProperty('--ar', String(P.aspect(e)));
    box.innerHTML = `
      <div class="pw-embed__card">
        ${thumb ? `<img class="pw-embed__thumb" src="${esc(thumb)}" alt="" referrerpolicy="no-referrer" loading="lazy" draggable="false">` : ''}
        <p class="pw-embed__provider">${glyph(e.provider)}<span>${esc(name)}</span></p>
        <p class="pw-embed__url">${esc(e.url)}</p>
        <p class="pw-embed__note">Loads content from ${esc(name)}, which may set cookies.</p>
        <button class="btn btn--primary pw-embed__load" type="button">Load ${esc(embedLabel(e))}</button>
        <label class="pw-embed__auto"><input type="checkbox" ${autoLoad(e.provider) ? 'checked' : ''}><span>Load ${esc(name)} automatically this session</span></label>
      </div>`;
    // Like video pages: presses on the card or the player never start a page turn.
    for (const type of ['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend', 'click', 'dblclick']) {
      box.addEventListener(type, (ev) => {
        ev.stopPropagation();
        if (type === 'click' && ev.target.closest('.pw-embed__load')) this.loadEmbed(i, box, true);
      }, { passive: true });
    }
    $('.pw-embed__auto input', box).addEventListener('change', (ev) => {
      setAutoLoad(e.provider, ev.target.checked);
      $$(`.pw-embed[data-provider="${e.provider}"] .pw-embed__auto input`, this.root).forEach((c) => { c.checked = ev.target.checked; });
      if (ev.target.checked) this.schedule();
    });
    return box;
  }

  loadEmbed(i, box, focus = false) {
    if (!box || $('iframe', box)) return;
    const e = embedFrom(this.media[i]?.embed);
    if (!e) return;
    const P = PROVIDERS[e.provider];
    const wrap = document.createElement('div');
    wrap.className = 'pw-embed__frame';
    const f = document.createElement('iframe');
    f.src = P.src(e); // built from the validated id, never the stored URL text
    f.title = `${embedLabel(e)} on page ${i + 1}`;
    f.setAttribute('sandbox', SANDBOX);
    f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    f.setAttribute('allow', allowFor(e.provider));
    // No loading="lazy": the reader asked for this post, and the flip layout can make the
    // browser think the frame is off screen, which delayed it by several seconds.
    const wait = document.createElement('p');
    wait.className = 'pw-embed__wait';
    wait.setAttribute('aria-hidden', 'true');
    wait.textContent = `Loading ${embedLabel(e)}…`;
    f.addEventListener('load', () => wrap.classList.add('is-ready'), { once: true });
    wrap.append(wait, f);
    box.append(wrap);
    box.classList.add('is-loaded');
    if (EMBED_LAYOUT[e.provider]) { wrap.dataset.fit = ''; this.fitEmbed(wrap); }
    if (focus) f.focus({ preventScroll: true });
  }

  /**
   * Players listed in EMBED_LAYOUT are laid out at the page width (within their min and max),
   * in a frame tall enough that they never scroll, then scaled to fit the page and cropped to
   * the content height the player reported (data-h). The frame's own height never follows that
   * report, so the two cannot feed back into each other. The frame is also made one scrollbar
   * wider than the crop, which hides the empty scrollbar track Instagram always draws.
   * clientWidth/clientHeight are layout sizes, so reader zoom does not affect them.
   */
  fitEmbed(wrap) {
    const box = wrap.parentNode;
    const f = $('iframe', wrap);
    const L = box && EMBED_LAYOUT[box.dataset.provider];
    if (!f || !L) return;
    const cs = getComputedStyle(box);
    const availW = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const availH = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (availW <= 0 || availH <= 0) return;
    const w = Math.round(Math.min(L.max, Math.max(L.min, availW)));
    const frameH = Math.round(w * 1.25 + 320); // a 4:5 photo plus header, caption and footer
    const reported = Number(wrap.dataset.w) === w ? Number(wrap.dataset.h) : 0;
    const h = Math.min(frameH, reported || Math.round(w * 0.75 + 200));
    const s = Math.min(1, availW / w, availH / h);
    wrap.dataset.w = String(w);
    wrap.style.cssText = `aspect-ratio:auto; width:${Math.floor(w * s)}px; height:${Math.floor(h * s)}px; max-height:none; overflow:hidden;`;
    f.style.cssText = `position:absolute; left:0; top:0; width:${w + scrollbarWidth()}px; height:${frameH}px; transform:scale(${s}); transform-origin:0 0;`;
  }

  unloadEmbed(box) {
    const wrap = box && $('.pw-embed__frame', box);
    if (!wrap) return;
    const f = $('iframe', wrap);
    if (f) f.src = 'about:blank';
    wrap.parentNode.removeChild(wrap);
    box.classList.toggle('is-loaded', false);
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
      startPage: Math.min(Math.max(0, this.current), this.n - 1),
      startZIndex: 1,
    });
    // An odd page count leaves the book open on its last spread. A blank back page, which
    // exists only in the page-flip book (never in vertical mode, the counter or the slider),
    // lets it close like a printed book.
    const els = [...this.pageEls];
    this.hasBack = this.n > 2 && this.n % 2 === 1;
    if (this.hasBack) els.push(this.backPage());
    this.flip.loadFromHTML(els);
    softShadows(this.flip);
    this.applyBookWidth();
    // page-flip keeps listening to window resizes while vertical mode hides it: ignore those.
    this.flip.on('flip', (e) => { if (this.mode === 'horizontal') this.onPage(e.data); });
    this.flip.on('changeOrientation', () => { if (this.mode === 'horizontal') this.onPage(this.flip.getCurrentPageIndex()); });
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
    if (this.mode === 'vertical' || !this.landscape) return [idx, null];
    if (idx === 0) return [0, null];
    const left = idx % 2 ? idx : idx - 1;
    return [left, left + 1 < this.n ? left + 1 : null];
  }

  backPage() {
    const page = document.createElement('div');
    page.className = 'pw-page pw-page--back';
    page.setAttribute('aria-label', 'Back cover');
    const b = this.branding;
    const mark = b?.hideMark ? '' : '<span class="pw-back__mark" aria-hidden="true">Pagewright</span>';
    if (b?.back) {
      const { text, url } = b.back;
      const label = text || url.replace(/^https:\/\//i, '').replace(/\/$/, '');
      page.innerHTML = `<div class="pw-sheet pw-sheet--brand">
        ${b.logoUrl ? `<img class="pw-back__logo" src="${esc(b.logoUrl)}" alt="">` : ''}
        ${text ? `<p class="pw-back__text">${esc(text)}</p>` : ''}
        ${url ? `<button class="pw-back__link" type="button" data-out="${esc(url)}" data-out-pub="${esc(this.pub.id)}" aria-haspopup="dialog">${esc(text ? 'Visit' : label)}</button>` : ''}
        ${mark ? `<span class="pw-back__corner">${mark}</span>` : ''}
      </div>`;
    } else {
      page.innerHTML = `<div class="pw-sheet">${mark}</div>`;
    }
    return page;
  }

  onPage(idx) {
    // The blank back page only makes sense as a closed back cover in a two-page spread.
    if (idx >= this.n && this.mode === 'horizontal' && !this.landscape) {
      this.flip.turnToPage(this.n - 1);
      idx = this.n - 1;
    }
    this.current = idx;
    const back = idx >= this.n;
    const [a, b] = this.spread(idx);
    const label = back ? `${this.n} / ${this.n}` : b !== null ? `${a + 1}–${b + 1} / ${this.n}` : `${a + 1} / ${this.n}`;
    this.els.counter.textContent = back ? 'Back cover' : label;
    this.els.slider.value = String(Math.min(a + 1, this.n));
    this.els.slider.setAttribute('aria-valuetext', `Page ${label.replace(' / ', ' of ')}`);
    const atStart = a <= 0;
    const backNext = this.hasBack && this.mode === 'horizontal' && this.landscape;
    const atEnd = back || ((b ?? a) >= this.n - 1 && !backNext);
    $$('[data-act="prev"], [data-act="first"]', this.root).forEach((el) => { el.disabled = atStart; });
    $$('[data-act="next"], [data-act="last"]', this.root).forEach((el) => { el.disabled = atEnd; });
    // Centre a lone cover (right half) or lone back page (left half) in landscape.
    this.shift = this.mode === 'horizontal' && this.landscape && b === null ? (a === 0 ? -this.bookW / 4 : this.bookW / 4) : 0;
    if (this.mode === 'horizontal') this.applyTransform();
    $$('.thumb', this.els.thumbsPanel).forEach((t) => {
      const i = Number(t.dataset.page);
      t.setAttribute('aria-current', String(i === a || i === b));
    });
    if (!this.embed) {
      const page = Math.min(a + 1, this.n);
      history.replaceState(null, '', `#/read/${this.pub.id}/${page}`);
      // Continue reading: the publication page offers to reopen at the last page read (this browser only).
      try {
        // Opening the book again at page 1 keeps the saved place; only a later page replaces it.
        if (page > 1 && !back) localStorage.setItem(`pw:last:${this.pub.id}`, String(page));
      } catch { /* storage blocked */ }
    }
    if (this.mode === 'horizontal') this.pauseHiddenVideos(a, b);
    this.pins?.onPage();
    if (!back) this.reads?.seen(a + 1, b !== null ? b + 1 : null);
    // Only a reader who turned pages to get there counts, not a link straight to the last page.
    const opened = this.pageViews === undefined;
    this.pageViews = (this.pageViews || 0) + 1;
    if (atEnd && !opened && !this.reachedEnd && this.n > 1) {
      this.reachedEnd = true;
      trackEvent('read-to-end', { book: this.pub.id, embed: !!this.embed });
    }
    this.schedule();
  }

  // ---------------------------------------------------------------- lazy rendering
  schedule() {
    clearTimeout(this.schedTimer);
    this.schedTimer = setTimeout(() => this.renderVisible(), 40);
  }

  /** Widest bitmap worth rendering for a page: 2600px normally, up to a 4096px long edge when deep-zoomed. */
  capPx(aspect = this.aspect) {
    return this.zoom > DEEP_ZOOM ? Math.round(DEEP_MAX_EDGE * Math.min(1, aspect)) : MAX_RENDER_PX;
  }

  targetPx() {
    const pageW = this.landscape ? this.bookW / 2 : this.bookW;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    return Math.min(this.capPx(), Math.ceil(pageW * dpr * this.zoom));
  }

  renderVisible() {
    if (this.destroyed) return;
    if (this.mode === 'vertical') { this.updateVertical(); this.updateDeep(); return; }
    if (this.media) { this.renderMedia(); this.updateDeep(); return; }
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
      if (m.type === 'paywall') continue;
      if (m.type === 'embed') {
        // Only the open spread keeps a player; turning away goes back to the card.
        const box = $('.pw-embed', sheet);
        if (p === a || p === b) { if (box?.dataset.provider && autoLoad(box.dataset.provider)) this.loadEmbed(p, box); } else this.unloadEmbed(box);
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
    this.els.zoomLevel.textContent = `${Math.round(this.zoom * 100)}%`;
    $('[data-act="zoom-out"]', this.root).disabled = this.zoom <= 1;
    $('[data-act="zoom-in"]', this.root).disabled = this.zoom >= 3;
    if (this.mode === 'vertical') {
      this.applyColumnWidth(true);
    } else {
      if (this.zoom === 1) { this.panX = 0; this.panY = 0; }
      this.clampPan();
      this.els.shield.hidden = this.zoom === 1;
      this.applyTransform();
    }
    this.pins?.onZoom();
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
    this.pins?.reposition();
  }

  // ---------------------------------------------------------------- panels
  togglePanel(name, force) {
    const panels = { toc: this.els.tocPanel, thumbs: this.els.thumbsPanel, search: this.els.searchPanel };
    const panel = panels[name];
    const open = force ?? panel.hidden;
    Object.values(panels).forEach((p) => { p.hidden = true; });
    panel.hidden = !open;
    $$('[data-act="toc"], [data-act="thumbs"], [data-act="search"]', this.root).forEach((b) => b.setAttribute('aria-expanded', String(b.dataset.act === name && open)));
    if (open && name === 'thumbs') this.buildThumbs();
    if (open && name === 'search') { this.words?.openSearch(); return; }
    if (open) { $('.reader-panel__body button, .reader-panel__head button', panel)?.focus(); return; }
    // On phones Search sits in the closed More menu, so focus goes to the menu button.
    const opener = $(`[data-act="${name}"]`, this.root);
    (opener?.checkVisibility?.() === false ? $('[data-act="more"]', this.root) : opener)?.focus();
  }

  closePanels() {
    const wasOpen = !this.els.thumbsPanel.hidden || !this.els.tocPanel.hidden || !this.els.searchPanel.hidden;
    if (!this.els.thumbsPanel.hidden) this.togglePanel('thumbs', false);
    if (!this.els.tocPanel.hidden) this.togglePanel('toc', false);
    if (!this.els.searchPanel.hidden) this.togglePanel('search', false);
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
    // Only "last page" asks for this.n: the closed back cover, where the book has one.
    const max = this.hasBack && this.mode === 'horizontal' && this.landscape ? this.n : this.n - 1;
    const idx = Math.min(max, Math.max(0, i));
    if (this.mode === 'vertical') { this.scrollToPage(idx, animate); return; }
    if (!this.flip) return;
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
      const thumb = e.target.closest('.thumb, .toc button, .find button');
      if (thumb) {
        this.goTo(Number(thumb.dataset.page));
        this.words?.follow(Number(thumb.dataset.page));
        if (window.innerWidth < 900) this.closePanels();
        return;
      }
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      // Phones: the menu closes once one of its items is used (toggles show their state there).
      if (b.dataset.act !== 'more' && b.closest('.reader-more')) this.toggleMore(false, false);
      switch (b.dataset.act) {
        case 'more': this.toggleMore(); break;
        case 'prev': this.prev(); break;
        case 'next': this.next(); break;
        case 'mode': this.setMode(this.mode === 'vertical' ? 'horizontal' : 'vertical'); break;
        case 'first': this.goTo(0); break;
        case 'last': this.goTo(this.n); break;
        case 'zoom-in': this.zoomStep(1); break;
        case 'zoom-out': this.zoomStep(-1); break;
        case 'thumbs': this.togglePanel('thumbs'); break;
        case 'toc': this.togglePanel('toc'); break;
        case 'search': this.togglePanel('search'); break;
        case 'text': this.words?.toggleText(); break;
        case 'text-page': this.words?.toggleText(false, Number(b.dataset.page)); break;
        case 'close-panel': this.closePanels(); break;
        case 'pins': this.pins?.setVisible(!this.pins.visible); break;
        case 'pin-add': if (this.pins?.placing) this.pins.stopPlacing(); else this.pins?.startPlacing(); break;
        case 'share': openShareDialog(this.pub, this.root, { page: Number(/^#\/read\/[\w-]+\/(\d+)/.exec(location.hash)?.[1]) || null }); break;
        case 'download': openDownloadDialog(this.pub, this.root, this.user); break;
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

    this.on(document, 'pointerdown', (e) => {
      if (!e.target.closest?.('.reader-more, [data-act="more"]')) this.toggleMore(false, false);
    });

    this.on(this.els.slider, 'input', () => {
      this.els.counter.textContent = `${this.els.slider.value} / ${this.n}`;
    });
    this.on(this.els.slider, 'change', () => this.goTo(Number(this.els.slider.value) - 1));

    this.on(window, 'keydown', (e) => {
      if (document.querySelector('dialog[open]')) return; // keys belong to the dialog, even with nothing in it focused
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.target.closest?.('input, textarea, select, dialog, video, .pw-media, .pw-embed, [contenteditable="true"]')) return;
      // While reading as text the keys scroll the text, as on any page.
      if (this.words?.textOpen && !['Escape', '/'].includes(e.key)) return;
      switch (e.key) {
        case '/': if (!this.words?.ready) return; this.togglePanel('search', true); break;
        case 'ArrowLeft': case 'PageUp': this.prev(); break;
        case 'ArrowRight': case 'PageDown': this.next(); break;
        case 'ArrowUp': if (this.mode !== 'vertical') return; this.prev(); break;
        case 'ArrowDown': if (this.mode !== 'vertical') return; this.next(); break;
        case 'Home': this.goTo(0); break;
        case 'End': this.goTo(this.n); break;
        case '+': case '=': this.zoomStep(1); break;
        case '-': case '_': this.zoomStep(-1); break;
        case '0': this.setZoom(1); break;
        case 'Escape':
          if (this.toggleMore(false)) break;
          if (this.pins?.escape()) break;
          if (this.closePanels()) break;
          if (this.words?.toggleText(false)) break;
          if (this.zoom > 1) { this.setZoom(1); break; }
          if (fsElement()) break; // the browser exits full screen itself
          if (!this.embed) location.hash = `#/doc/${this.pub.id}`;
          break;
        default: return;
      }
      e.preventDefault();
    });

    // Players in EMBED_LAYOUT report their content height ({type:'MEASURE', details:{height}}).
    this.on(window, 'message', (ev) => {
      const f = $$('.pw-embed__frame[data-fit] iframe', this.root).find((x) => x.contentWindow === ev.source);
      const wrap = f?.parentNode;
      if (!wrap || ev.origin !== EMBED_LAYOUT[wrap.parentNode.dataset.provider]?.origin) return;
      let msg;
      try { msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data; } catch { return; }
      const h = Number(msg?.details?.height);
      if (msg?.type !== 'MEASURE' || !Number.isFinite(h) || h < 100 || h > 4000) return;
      if (wrap.dataset.h === String(Math.ceil(h))) return;
      wrap.dataset.h = String(Math.ceil(h));
      this.fitEmbed(wrap);
    });

    // Resize before page-flip's own handler (registered later) so it measures the new width.
    let rafId;
    this.on(window, 'resize', () => {
      cancelAnimationFrame(this.fitRaf);
      this.fitRaf = requestAnimationFrame(() => $$('.pw-embed__frame[data-fit]', this.root).forEach((w) => this.fitEmbed(w)));
      if (this.mode === 'vertical') { this.applyColumnWidth(true); return; }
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

    // Vertical mode: the counter and slider follow the scroll position; Ctrl+wheel zooms.
    let scrollRaf = 0;
    this.on(this.els.vscroll, 'scroll', () => {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = requestAnimationFrame(() => {
        if (this.mode !== 'vertical' || !this.vEls) return;
        const i = this.pageAtCentre();
        if (i !== this.current) this.onPage(i);
      });
    }, { passive: true });
    this.on(this.els.vscroll, 'wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      this.zoomStep(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });
  }

  /** Phones: the More menu holding share, reading mode, download, sound and full screen. */
  toggleMore(force, refocus = true) {
    const btn = $('[data-act="more"]', this.root);
    const menu = $('.reader-more', this.root);
    if (!btn || !menu) return false;
    const wasOpen = menu.classList.contains('is-open');
    const open = force ?? !wasOpen;
    if (open === wasOpen) return false;
    menu.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', String(open));
    if (open) $('button:not([disabled])', menu)?.focus({ preventScroll: true });
    else if (refocus) btn.focus({ preventScroll: true });
    return true;
  }

  prev() {
    if (this.mode === 'vertical') this.goTo(this.current - 1, true);
    else this.flip?.flipPrev();
  }

  next() {
    if (this.mode === 'vertical') this.goTo(this.current + 1, true);
    else this.flip?.flipNext();
  }

  // ---------------------------------------------------------------- reading mode
  setMode(mode, initial = false) {
    const cur = Math.min(initial ? Math.max(0, this.startPage) : this.current, this.n - 1);
    this.mode = mode;
    if (!initial) { try { localStorage.setItem(MODE_KEY, mode); } catch { /* storage blocked */ } }
    const vertical = mode === 'vertical';
    this.root.classList.toggle('reader--vertical', vertical);
    const b = $('[data-act="mode"]', this.root);
    b.setAttribute('aria-pressed', String(vertical));
    b.title = vertical ? 'Vertical scrolling is on: switch back to the page-flip book' : 'Switch to vertical scrolling';
    this.releaseDeep();
    this.current = cur;
    if (vertical) {
      this.pageEls.forEach((el, i) => { this.releaseVideo(i); this.unloadEmbed($('.pw-embed', el)); });
      this.els.shield.hidden = true;
      if (!this.vEls) this.buildVertical();
      this.els.vscroll.hidden = false;
      this.applyColumnWidth(false);
      this.scrollToPage(cur, false);
    } else {
      this.els.vscroll.hidden = true;
      this.vEls?.forEach((_, i) => this.unloadV(i));
      this.panX = 0; this.panY = 0;
      this.layout();
      if (!this.flip) this.createFlip();
      else { this.flip.turnToPage(cur); this.onPage(cur); }
      this.els.shield.hidden = this.zoom === 1;
      this.clampPan();
      this.applyTransform();
    }
    this.pins?.onMode();
    this.links?.render();
    if (!initial) b.focus({ preventScroll: true });
  }

  buildVertical() {
    this.vEls = [];
    const frag = document.createDocumentFragment();
    for (let i = 0; i < this.n; i++) {
      const m = this.media?.[i];
      const el = document.createElement('div');
      el.className = 'vpage';
      el.dataset.page = String(i);
      el.style.aspectRatio = String(m?.width && m?.height ? m.width / m.height : this.aspect);
      if (m?.type === 'video') {
        el.classList.add('vpage--video');
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', `Page ${i + 1} of ${this.n}: video${m.duration ? `, ${formatDuration(m.duration)}` : ''}`);
        el.append(this.videoBox(i, m));
      } else if (m?.type === 'embed') {
        el.classList.add('vpage--embed');
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', `Page ${i + 1} of ${this.n}: ${embedLabel(m.embed)}`);
        el.append(this.embedBox(i, m));
      } else if (m?.type === 'paywall') {
        el.classList.add('vpage--paywall');
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', 'The rest of this publication is for sale');
        el.append(this.paywallBox(m));
      } else {
        el.setAttribute('role', 'img');
        el.setAttribute('aria-label', `Page ${i + 1} of ${this.n}`);
        el.innerHTML = `<span class="pw-num" aria-hidden="true">${i + 1}</span>`;
        if (this.thumbUrls[i]) {
          const img = new Image();
          img.className = 'pw-thumb';
          img.alt = '';
          img.src = this.thumbUrls[i];
          el.append(img);
        }
      }
      this.vEls.push(el);
      this.vRendered[i] = 0;
      frag.append(el);
    }
    this.els.vcol.style.setProperty('--v-gap', `${V_GAP}px`);
    this.els.vcol.append(frag);
    this.vObserver = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const i = Number(e.target.dataset.page);
        if (e.isIntersecting) this.loadV(i); else this.unloadV(i);
      }
    }, { root: this.els.vscroll, rootMargin: '150% 0px' });
    this.vEls.forEach((el) => this.vObserver.observe(el));
  }

  /** Column width: fits the stage at 100%, grows with zoom. Keeps the current page in place. */
  applyColumnWidth(keepPlace) {
    const sc = this.els.vscroll;
    const el = this.vEls?.[this.current];
    const ratio = keepPlace && el && el.offsetHeight ? (sc.scrollTop - el.offsetTop) / el.offsetHeight : null;
    const base = Math.max(160, Math.min(sc.clientWidth - 32, 880));
    this.colW = Math.round(base * this.zoom);
    this.els.vcol.style.width = `${this.colW}px`;
    if (ratio !== null) sc.scrollTop = el.offsetTop + ratio * el.offsetHeight;
  }

  scrollToPage(i, smooth) {
    const el = this.vEls?.[i];
    if (!el) return;
    const behavior = smooth && !prefersReducedMotion() ? 'smooth' : 'auto';
    this.els.vscroll.scrollTo({ top: Math.max(0, el.offsetTop - V_GAP / 2), behavior });
    this.onPage(i);
  }

  pageAtCentre() {
    const sc = this.els.vscroll;
    const y = sc.scrollTop + sc.clientHeight / 2;
    let lo = 0;
    let hi = this.n - 1;
    while (lo < hi) { // last page whose top is above the centre line
      const mid = (lo + hi + 1) >> 1;
      if (this.vEls[mid].offsetTop <= y) lo = mid; else hi = mid - 1;
    }
    if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2) return this.n - 1;
    return lo;
  }

  vWantPx(i) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const m = this.media?.[i];
    return Math.min(this.capPx(m?.width && m?.height ? m.width / m.height : this.aspect), Math.ceil((this.colW || 600) * dpr));
  }

  loadV(i) {
    const el = this.vEls[i];
    el.dataset.loaded = '1';
    const m = this.media?.[i];
    if (m?.type === 'video') { this.attachVideo(i, $('.pw-media', el)); return; }
    if (m?.type === 'paywall') return;
    if (m?.type === 'embed') {
      const box = $('.pw-embed', el);
      if (box?.dataset.provider && autoLoad(box.dataset.provider)) this.loadEmbed(i, box);
      return;
    }
    if (m) {
      if (!$('img.pw-full', el) && m.src) {
        const img = new Image();
        img.className = 'pw-full';
        img.alt = '';
        img.decoding = 'async';
        img.src = m.src;
        el.append(img);
      }
      return;
    }
    this.renderV(i);
  }

  renderV(i) {
    if (!this.pdf || this.vJobs.has(i)) return;
    const want = this.vWantPx(i);
    if (this.vRendered[i] >= want * 0.9) return;
    const job = renderPage(this.pdf, i + 1, want);
    this.vJobs.set(i, job);
    job.promise.then((canvas) => {
      const el = this.vEls[i];
      if (this.destroyed || this.vJobs.get(i) !== job || !el.dataset.loaded) { canvas.width = 0; return; }
      $$('canvas.pw-canvas', el).forEach((c) => { c.width = 0; c.height = 0; c.remove(); });
      canvas.className = 'pw-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      el.append(canvas);
      this.vRendered[i] = want;
    }).catch(() => {}).finally(() => { if (this.vJobs.get(i) === job) this.vJobs.delete(i); });
  }

  unloadV(i) {
    const el = this.vEls?.[i];
    if (!el) return;
    delete el.dataset.loaded;
    const m = this.media?.[i];
    if (m?.type === 'video') { this.releaseVideo(i, $('.pw-media', el)); return; }
    if (m?.type === 'embed') { this.unloadEmbed($('.pw-embed', el)); return; }
    if (m?.type === 'paywall') return;
    $('img.pw-full', el)?.remove();
    if (this.vJobs.has(i)) { this.vJobs.get(i).cancel(); this.vJobs.delete(i); }
    $$('canvas.pw-canvas', el).forEach((c) => { c.width = 0; c.height = 0; c.remove(); });
    this.vRendered[i] = 0;
    this.releaseDeep(i);
  }

  /** Vertical mode, PDF format: re-render loaded pages when zoom changed the column width. */
  updateVertical() {
    if (!this.pdf || !this.vEls) return;
    this.vEls.forEach((el, i) => { if (el.dataset.loaded) this.renderV(i); });
  }

  // ---------------------------------------------------------------- deep zoom (media pages)
  deepHost(i) {
    return this.mode === 'vertical' ? this.vEls?.[i] : this.pageEls?.[i]?.firstElementChild;
  }

  updateDeep() {
    if (!this.media) return;
    let want = [];
    if (this.zoom > DEEP_ZOOM) {
      if (this.mode === 'vertical') want = [this.current - 1, this.current, this.current + 1].filter((i) => this.vEls?.[i]?.dataset.loaded);
      else want = this.spread(this.current).filter((i) => i !== null);
      want = want.filter((i) => i >= 0 && i < this.n && this.media[i].type === 'image' && this.media[i].original);
    }
    for (const i of [...this.deep.keys()]) if (!want.includes(i)) this.releaseDeep(i);
    want.forEach((i) => this.loadDeep(i));
    if (!want.length) this.closeOrigPdfs();
  }

  openOrigPdf(url) {
    if (!this.origPdfs.has(url)) {
      // Fetch the bytes here so blob: URLs (local mode) and public URLs behave the same.
      this.origPdfs.set(url, fetch(url).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      }).then((buf) => openPdf({ data: new Uint8Array(buf) })));
    }
    return this.origPdfs.get(url);
  }

  closeOrigPdfs() {
    for (const p of this.origPdfs.values()) p.then(({ task }) => task.destroy()).catch(() => {});
    this.origPdfs.clear();
  }

  loadDeep(i) {
    const host = this.deepHost(i);
    const m = this.media[i];
    const o = m.original;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const cssW = this.mode === 'vertical' ? (this.colW || 600) : (this.landscape ? this.bookW / 2 : this.bookW) * this.zoom;
    const aspect = m.width && m.height ? m.width / m.height : this.aspect;
    const wantW = Math.min(Math.round(DEEP_MAX_EDGE * Math.min(1, aspect)), Math.ceil(cssW * dpr));
    const cur = this.deep.get(i);
    if (!host || (cur && (!o.isPdf || cur.px >= wantW * 0.9))) return;
    if (cur) this.releaseDeep(i);
    const entry = { el: null, job: null, px: wantW };
    this.deep.set(i, entry);
    if (!o.isPdf) {
      // Full-resolution image file. Shown once decoded so the display copy never blinks out.
      const img = new Image();
      img.className = 'pw-orig';
      img.alt = '';
      img.draggable = false;
      img.src = o.src;
      entry.el = img;
      img.decode().then(() => { if (this.deep.get(i) === entry) host.append(img); }).catch(() => {});
      return;
    }
    this.openOrigPdf(o.src).then(({ pdf }) => {
      if (this.deep.get(i) !== entry) return null;
      entry.job = renderPage(pdf, (o.page || 0) + 1, wantW);
      return entry.job.promise;
    }).then((canvas) => {
      if (!canvas) return;
      if (this.deep.get(i) !== entry || this.destroyed) { canvas.width = 0; return; }
      canvas.className = 'pw-orig';
      canvas.setAttribute('aria-hidden', 'true');
      entry.el = canvas;
      host.append(canvas);
    }).catch(() => { /* keep the display image */ });
  }

  /** Releases one deep-zoom original, or all of them. */
  releaseDeep(i) {
    const keys = i === undefined ? [...this.deep.keys()] : [i];
    for (const k of keys) {
      const e = this.deep.get(k);
      if (!e) continue;
      this.deep.delete(k);
      e.job?.cancel();
      if (e.el) {
        if (e.el.tagName === 'CANVAS') { e.el.width = 0; e.el.height = 0; } else e.el.removeAttribute('src');
        e.el.remove();
      }
    }
    if (i === undefined) this.closeOrigPdfs();
  }
}
