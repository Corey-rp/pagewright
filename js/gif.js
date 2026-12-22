// GIF maker: an animated GIF of a run of pages, for social posts. Everything happens in the
// browser: pages are drawn to a canvas, each frame is reduced to one shared 256-colour palette
// and encoded with gifenc (MIT, vendor/gifenc). Pixels that did not change since the previous
// frame are written as transparent, which keeps the file small.
import { esc, icon, setTitle, toast, formatBytes, prefersReducedMotion, $ } from './ui.js';
import { cloudMode, getPub, getUser, getPages, getPdfSource } from './data.js';
import { requireUser, notFound, hasPro } from './views.js';
import * as skel from './skeleton.js';
import { dashShell } from './dashboard.js';
import { openPdf, renderPage } from './pdf.js';
import { trackEvent } from './analytics.js';

const MAX_PAGES = 20;
const SIZES = [480, 720];
const SPEEDS = [0.75, 1, 1.5, 2, 3];
const STYLES = [
  ['turn', 'Page turn', 'The page folds over to show the next one'],
  ['fade', 'Crossfade', 'Each page fades into the next'],
  ['cut', 'Straight cut', 'No transition, the smallest file'],
];
// Transition frames and how long each one shows, in milliseconds (GIF delays are in 10 ms steps).
const MOTION = { turn: { frames: 7, delay: 50 }, fade: { frames: 5, delay: 70 }, cut: { frames: 0, delay: 0 } };
const PAPER = '#F5F1E8';
const TRANSPARENT = 255; // palette slot kept free for "same as before"

let gifenc = null;
const loadEncoder = () => (gifenc ||= import('../vendor/gifenc/gifenc.esm.js'));

/** Loads one image with CORS so the canvas can still be read for encoding. */
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('A page image could not be loaded.'));
    img.src = src;
  });
}

const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** Draws `img` to fit inside w x h, centred on paper. */
function fit(ctx, img, w, h) {
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  if (!img) return;
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const s = Math.min(w / iw, h / ih);
  const dw = Math.round(iw * s);
  const dh = Math.round(ih * s);
  ctx.drawImage(img, Math.round((w - dw) / 2), Math.round((h - dh) / 2), dw, dh);
}

/**
 * Draws the frame between page `a` and page `b` at progress t (0 = a, 1 = b).
 * `turn` lays b down underneath and folds a over towards the spine on the left,
 * with a soft shadow on the fold, so it reads as a page turning in a single-page book.
 */
function drawFrame(ctx, w, h, a, b, t, style) {
  if (t <= 0 || !b) { ctx.drawImage(a, 0, 0); return; }
  if (t >= 1) { ctx.drawImage(b, 0, 0); return; }
  if (style === 'fade') {
    ctx.drawImage(a, 0, 0);
    ctx.globalAlpha = ease(t);
    ctx.drawImage(b, 0, 0);
    ctx.globalAlpha = 1;
    return;
  }
  if (style === 'cut') { ctx.drawImage(t < 0.5 ? a : b, 0, 0); return; }
  const e = ease(t);
  ctx.drawImage(b, 0, 0);
  // Shadow the turning page casts on the next one.
  const edge = w * (1 - e);
  const shade = ctx.createLinearGradient(edge, 0, Math.min(w, edge + w * 0.18), 0);
  shade.addColorStop(0, `rgba(20,18,16,${0.35 * (1 - e)})`);
  shade.addColorStop(1, 'rgba(20,18,16,0)');
  ctx.fillStyle = shade;
  ctx.fillRect(edge, 0, w - edge, h);
  if (edge < 1) return;
  // The turning page, squeezed towards the spine, darker near the fold.
  ctx.drawImage(a, 0, 0, w, h, 0, 0, edge, h);
  const fold = ctx.createLinearGradient(0, 0, edge, 0);
  fold.addColorStop(0, 'rgba(20,18,16,0)');
  fold.addColorStop(0.7, `rgba(20,18,16,${0.08 * e})`);
  fold.addColorStop(1, `rgba(20,18,16,${0.3 * e})`);
  ctx.fillStyle = fold;
  ctx.fillRect(0, 0, edge, h);
}

/** The frames of the GIF in order: { from, to, t, delay }. */
function timeline(count, { speed, style, loop }) {
  const m = MOTION[style];
  const hold = Math.max(200, Math.round((speed * 1000 - m.frames * m.delay) / 10) * 10);
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push({ from: i, to: i, t: 0, delay: hold });
    const next = i + 1 < count ? i + 1 : loop && count > 1 ? 0 : -1;
    if (next < 0) break;
    for (let f = 1; f <= m.frames; f++) out.push({ from: i, to: next, t: f / (m.frames + 1), delay: m.delay });
  }
  return out;
}

/** Encodes the frames. onProgress gets 0..1. Resolves to a Blob. */
async function encode(pages, w, h, opts, onProgress, isCancelled) {
  const { GIFEncoder, quantize, applyPalette } = await loadEncoder();
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // One shared palette, from small copies of the pages. 255 colours; slot 255 is the transparent one.
  const sw = 160;
  const sh = Math.max(1, Math.round((sw * h) / w));
  const small = document.createElement('canvas');
  small.width = sw; small.height = sh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  const sample = new Uint8ClampedArray(sw * sh * 4 * pages.length);
  pages.forEach((p, i) => { sctx.drawImage(p, 0, 0, sw, sh); sample.set(sctx.getImageData(0, 0, sw, sh).data, i * sw * sh * 4); });
  const palette = quantize(sample, 255, { format: 'rgb565' });
  while (palette.length < 256) palette.push([0, 0, 0]);

  const frames = timeline(pages.length, opts);
  const gif = GIFEncoder();
  let prev = null;
  for (let i = 0; i < frames.length; i++) {
    if (isCancelled()) return null;
    const f = frames[i];
    drawFrame(ctx, w, h, pages[f.from], pages[f.to], f.t, opts.style);
    const index = applyPalette(ctx.getImageData(0, 0, w, h).data, palette.slice(0, 255), 'rgb565');
    const frameOpts = { delay: f.delay, dispose: 1 };
    if (i === 0) { frameOpts.palette = palette; frameOpts.repeat = opts.loop ? 0 : -1; }
    if (prev) {
      const out = new Uint8Array(index);
      for (let k = 0; k < out.length; k++) if (out[k] === prev[k]) out[k] = TRANSPARENT;
      gif.writeFrame(out, w, h, { ...frameOpts, transparent: true, transparentIndex: TRANSPARENT });
    } else {
      gif.writeFrame(index, w, h, frameOpts);
    }
    prev = index;
    onProgress((i + 1) / frames.length);
    await new Promise((r) => setTimeout(r, 0));
  }
  gif.finish();
  return new Blob([gif.bytesView()], { type: 'image/gif' });
}

const slug = (s) => String(s || '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'pagewright';

/** Route #/gif/:id. Owner only. */
export async function gifMaker(main, id) {
  setTitle('Make a GIF');
  let user = null;
  if (cloudMode) {
    user = await requireUser(main, { title: 'Sign in to make a GIF.', lede: 'Turn a run of your pages into an animated GIF for social posts.', returnTo: `#/gif/${id}` });
    if (!user) return null;
  }
  let host;
  if (user) host = dashShell(main, 'publications', user);
  else { main.innerHTML = '<div class="wrap gifm-wrap" data-host></div>'; host = $('[data-host]', main); }
  host.innerHTML = skel.dash('form');
  const pub = await getPub(id).catch(() => null);
  if (!pub) return notFound(main);
  const isOwner = pub.source === 'local' || (user && pub.owner === user.id);
  const head = `<header class="dash__head">
      <p class="kicker"><a href="${user ? '#/dashboard' : `#/doc/${esc(pub.id)}`}">${user ? 'Publications' : esc(pub.title)}</a></p>
      <h1>Make a GIF</h1>`;
  if (!isOwner) { host.innerHTML = `${head}</header><p class="notice">You can make GIFs of your own publications. <a href="#/doc/${esc(pub.id)}">Back to the publication</a></p>`; return null; }
  if (pub.kind === 'video') { host.innerHTML = `${head}</header><p class="notice">GIFs are made from pages, and this is a video.</p>`; return null; }
  if (user && !hasPro(user)) {
    host.innerHTML = `${head}<p>An animated GIF of your pages, ready for social posts.</p></header>
      <div class="upsell"><p><strong>The GIF maker</strong> comes with Pro.</p><a class="btn btn--small" href="#/pricing">Compare plans</a></div>`;
    return null;
  }
  if (!main.isConnected) return null;
  setTitle(`GIF: ${pub.title}`);

  // Every page in book order. Video and embedded pages are kept as gaps so page numbers still match.
  let book; // [{ n, src } | { n, render }]
  let pdfTask = null;
  let revoke = () => {};
  try {
    if (pub.format === 'media') {
      const r = await getPages(pub);
      revoke = r.revoke;
      book = r.pages.filter((p) => p.type !== 'paywall').map((p, i) => ({ n: i + 1, src: p.type === 'image' ? p.src : '' }));
    } else {
      const { pdf, task } = await openPdf(await getPdfSource(pub));
      pdfTask = task;
      book = Array.from({ length: pdf.numPages }, (_, i) => ({ n: i + 1, render: (px) => renderPage(pdf, i + 1, px).promise }));
    }
  } catch (err) {
    console.error(err);
    host.innerHTML = `${head}</header><p class="notice">The pages could not be loaded. Try again in a moment.</p>`;
    return null;
  }
  const total = book.length;
  if (!book.some((p) => p.src || p.render)) { host.innerHTML = `${head}</header><p class="notice">This publication has no picture pages to make a GIF from.</p>`; return null; }

  const state = { from: 1, to: Math.min(6, total), size: 480, speed: 1, style: 'turn', loop: true };
  let destroyed = false;
  let job = 0; // bumps to cancel a running encode
  let raf = 0;
  let resultUrl = '';
  const sources = new Map(); // page number -> Promise<HTMLImageElement | HTMLCanvasElement>
  const source = (p) => {
    if (!sources.has(p.n)) sources.set(p.n, p.src ? loadImage(p.src) : p.render(1440));
    return sources.get(p.n);
  };

  host.innerHTML = `${head}
      <p>${esc(pub.title)}. Pick a run of pages and how they move, then download the GIF for a post or a story. It is made on this device.</p>
    </header>
    <div class="gifm">
      <div class="gifm__stage">
        <div class="gifm__frame" data-frame><canvas data-preview aria-label="Preview of the GIF" role="img"></canvas><img data-result alt="" hidden></div>
        <p class="meta gifm__note" data-note aria-live="polite"></p>
      </div>
      <form class="form gifm__form" novalidate>
        <fieldset class="field">
          <legend>Pages</legend>
          <div class="gifm__range">
            <label><span>From</span><input name="from" type="number" min="1" max="${total}" value="${state.from}" inputmode="numeric"></label>
            <label><span>To</span><input name="to" type="number" min="1" max="${total}" value="${state.to}" inputmode="numeric"></label>
          </div>
          <span class="hint">This publication has ${total} ${total === 1 ? 'page' : 'pages'}. Up to ${MAX_PAGES} pages go in one GIF; video and embedded pages are left out.</span>
        </fieldset>
        <fieldset class="field">
          <legend>Width</legend>
          <div class="gifm__seg">${SIZES.map((s) => `<label><input type="radio" name="size" value="${s}"${s === state.size ? ' checked' : ''}><span>${s} px</span></label>`).join('')}</div>
          <span class="hint">480 px is plenty for most feeds and keeps the file small.</span>
        </fieldset>
        <div class="field">
          <label for="gif-speed">Time on each page</label>
          <select id="gif-speed" name="speed">${SPEEDS.map((s) => `<option value="${s}"${s === state.speed ? ' selected' : ''}>${s} ${s === 1 ? 'second' : 'seconds'}</option>`).join('')}</select>
        </div>
        <fieldset class="field">
          <legend>Between pages</legend>
          <div>${STYLES.map(([v, name, note]) => `<label class="radio"><input type="radio" name="style" value="${v}"${v === state.style ? ' checked' : ''}><span>${name}<small>${note}</small></span></label>`).join('')}</div>
        </fieldset>
        <label class="toggle"><span><strong>Loop</strong><small>Start again after the last page</small></span><input type="checkbox" name="loop" checked></label>
        <div class="progress" data-progress hidden><div class="progress__bar"><span></span></div><p class="meta" data-progress-text>Making the GIF</p></div>
        <div class="gifm__actions">
          <button class="btn btn--primary" type="submit" data-make>${icon('image')}Make GIF</button>
          <a class="btn" data-save hidden download>${icon('download')}Download GIF</a>
        </div>
      </form>
    </div>`;

  const form = $('.gifm__form', host);
  const preview = $('[data-preview]', host);
  const resultImg = $('[data-result]', host);
  const note = $('[data-note]', host);
  const save = $('[data-save]', host);
  const makeBtn = $('[data-make]', host);
  const progress = $('[data-progress]', host);

  const picked = () => book.slice(state.from - 1, state.to).filter((p) => p.src || p.render);
  const dims = async (list) => {
    const first = await source(list[0]);
    const iw = first.naturalWidth || first.width;
    const ih = first.naturalHeight || first.height;
    const w = state.size;
    return { w, h: Math.round((w * ih) / iw / 2) * 2 };
  };
  /** Each chosen page drawn once at the GIF's size. */
  const prepare = async (list, w, h) => Promise.all(list.map(async (p) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    fit(c.getContext('2d'), await source(p), w, h);
    return c;
  }));

  const clearResult = () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = '';
    resultImg.hidden = true;
    preview.hidden = false;
    save.hidden = true;
  };

  /** Plays the GIF's timeline on the preview canvas, so settings can be judged before encoding. */
  let previewToken = 0;
  async function startPreview() {
    cancelAnimationFrame(raf);
    const token = ++previewToken;
    const list = picked();
    if (!list.length) { note.textContent = 'There are no picture pages in that range.'; return; }
    note.textContent = 'Loading pages…';
    let pages; let w; let h;
    try {
      ({ w, h } = await dims(list));
      pages = await prepare(list, w, h);
    } catch (err) {
      console.error(err);
      if (token === previewToken) note.textContent = 'A page could not be loaded. Try a different range.';
      return;
    }
    if (token !== previewToken || destroyed) return;
    preview.width = w; preview.height = h;
    const ctx = preview.getContext('2d');
    const frames = timeline(pages.length, state);
    const ms = frames.reduce((s, f) => s + f.delay, 0);
    const skipped = state.to - state.from + 1 - list.length;
    note.textContent = `${list.length} ${list.length === 1 ? 'page' : 'pages'}, ${w} x ${h} px, ${state.loop ? `a ${(ms / 1000).toFixed(1)} second loop` : `plays once over ${(ms / 1000).toFixed(1)} seconds`}${skipped ? `. ${skipped} video or embedded ${skipped === 1 ? 'page is' : 'pages are'} left out` : ''}.`;
    if (prefersReducedMotion()) { drawFrame(ctx, w, h, pages[0], null, 0, state.style); return; }
    let i = 0;
    let shownAt = performance.now();
    const tick = (now) => {
      if (token !== previewToken || destroyed) return;
      if (now - shownAt >= frames[i].delay) {
        shownAt = now;
        i = i + 1 < frames.length ? i + 1 : (state.loop ? 0 : i);
      }
      const f = frames[i];
      drawFrame(ctx, w, h, pages[f.from], pages[f.to], f.t, state.style);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  const readForm = () => {
    const fd = new FormData(form);
    let from = Math.max(1, Math.min(total, Math.round(Number(fd.get('from')) || 1)));
    let to = Math.max(1, Math.min(total, Math.round(Number(fd.get('to')) || from)));
    if (to < from) [from, to] = [to, from];
    if (to - from + 1 > MAX_PAGES) to = from + MAX_PAGES - 1;
    Object.assign(state, { from, to, size: Number(fd.get('size')) || 480, speed: Number(fd.get('speed')) || 1, style: fd.get('style') || 'turn', loop: form.loop.checked });
  };

  form.addEventListener('change', (e) => {
    readForm();
    if (e.target.name === 'from' || e.target.name === 'to') { form.from.value = state.from; form.to.value = state.to; }
    job++;
    progress.hidden = true;
    makeBtn.disabled = false;
    clearResult();
    startPreview();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    readForm();
    const list = picked();
    if (!list.length) { toast('There are no picture pages in that range.'); return; }
    const my = ++job;
    clearResult();
    makeBtn.disabled = true;
    progress.hidden = false;
    const bar = $('.progress__bar span', progress);
    const text = $('[data-progress-text]', progress);
    bar.style.width = '0%';
    text.textContent = 'Preparing pages';
    try {
      const { w, h } = await dims(list);
      const pages = await prepare(list, w, h);
      text.textContent = 'Making the GIF';
      const blob = await encode(pages, w, h, { ...state }, (p) => { bar.style.width = `${Math.round(p * 100)}%`; }, () => my !== job || destroyed);
      if (!blob) return;
      cancelAnimationFrame(raf);
      previewToken++;
      resultUrl = URL.createObjectURL(blob);
      resultImg.src = resultUrl;
      resultImg.alt = `Animated GIF of ${pub.title}, pages ${state.from} to ${state.to}`;
      resultImg.hidden = false;
      preview.hidden = true;
      save.href = resultUrl;
      save.download = `${slug(pub.title)}-pages-${state.from}-${state.to}.gif`;
      save.hidden = false;
      text.textContent = `Ready: ${w} x ${h} px, ${formatBytes(blob.size)}.${blob.size > 8 * 1024 * 1024 ? ' That is large for some sites; try 480 px or fewer pages.' : ''}`;
      trackEvent('gif-made', { book: pub.id, pages: list.length, width: w, style: state.style, bytes: blob.size });
      save.focus();
    } catch (err) {
      console.error(err);
      text.textContent = 'The GIF could not be made. A page may have failed to load; try again.';
    } finally {
      if (my === job) makeBtn.disabled = false;
    }
  });

  save.addEventListener('click', () => trackEvent('gif-download', { book: pub.id }));

  startPreview();
  return () => {
    destroyed = true;
    job++;
    cancelAnimationFrame(raf);
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    revoke();
    pdfTask?.destroy?.();
  };
}
