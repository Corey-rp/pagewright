// Turns user files into publication pages in the browser.
//   PDF    -> one WebP image per page (max 2000px long edge) + 360px thumbnail
//   Image  -> resized WebP (small GIFs kept as-is so they keep their animation) + thumbnail
//   Video  -> the file as-is + a poster frame and thumbnail captured with <video> + canvas
// Each page is { type, blob, mime, ext, thumb, poster, width, height, duration, label, source, orig }.
// `orig` records the full-resolution source kept next to the light display image:
//   image pages: { blob: <the file as uploaded>, mime, ext, width, height, page: null }
//   PDF pages:   { blob: <the source PDF, shared by all its pages>, mime, ext, page: <0-based> }
//   null when there is none (videos are their own original) or the file is above maxBytes.
// PDF pages also carry `pdf`: { doc: <the file>, page: <0-based>, text, links, headings } (js/pdftext.js).
// Link pages (social posts, js/embeds.js) are { type: 'embed', embed: { provider, id, url, kind }, label }
// with no blobs; makeCover() draws a card for them.
import { openPdf, renderPage } from './pdf.js';
import { readPage, pageHeadings, splitRunTogether } from './pdftext.js';
import { PROVIDERS, providerName } from './embeds.js';

export const MAX_EDGE = 2000;
export const THUMB_EDGE = 360;
export const COVER_EDGE = 720;
const QUALITY = 0.85;
const GIF_KEEP_BYTES = 6 * 1024 * 1024;
export const ORIGINAL_TOO_LARGE = 'Original too large to keep, a 2000px copy will be used.';

const TYPES = {
  'application/pdf': ['pdf', 'pdf'],
  'image/jpeg': ['image', 'jpg'],
  'image/png': ['image', 'png'],
  'image/webp': ['image', 'webp'],
  'image/gif': ['image', 'gif'],
  'image/avif': ['image', 'avif'],
  'video/mp4': ['video', 'mp4'],
  'video/webm': ['video', 'webm'],
  'video/quicktime': ['video', 'mov'],
};
const EXT_MIME = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
};

export const ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.gif,.avif,.mp4,.m4v,.webm,.mov,.heic,.heif,application/pdf,image/jpeg,image/png,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime';

export class MediaError extends Error {}

/** Returns { kind: 'pdf'|'image'|'video', mime, ext } or throws a friendly MediaError. */
export function classify(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (/^(heic|heif)$/.test(ext) || /image\/hei[cf]/.test(file.type)) {
    throw new MediaError(`"${file.name}" is a HEIC photo, which browsers cannot read. Convert it to JPEG first (on iPhone: Settings > Camera > Formats > Most Compatible, or export/share it as JPEG).`);
  }
  const mime = TYPES[file.type] ? file.type : EXT_MIME[ext];
  if (!mime) throw new MediaError(`"${file.name}" is not a supported file. Use PDF, JPEG, PNG, WebP, GIF, AVIF, MP4, WebM or MOV.`);
  const [kind, e] = TYPES[mime];
  return { kind, mime, ext: e };
}

function fit(w, h, edge) {
  const s = Math.min(1, edge / Math.max(w, h));
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

/** Encodes a canvas as WebP, falling back to JPEG where WebP encoding is not supported (older Safari). */
export function encode(canvas, quality = QUALITY) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b && b.type === 'image/webp') return resolve(b);
      canvas.toBlob((j) => (j ? resolve(j) : reject(new Error('Could not encode image'))), 'image/jpeg', quality);
    }, 'image/webp', quality);
  });
}
export const extFor = (blob) => (blob.type === 'image/webp' ? 'webp' : 'jpg');

function drawScaled(src, sw, sh, edge, bg = null) {
  const [w, h] = fit(sw, sh, edge);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h); }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  return c;
}

async function scaledBlob(src, sw, sh, edge, bg) {
  const c = drawScaled(src, sw, sh, edge, bg);
  const blob = await encode(c, edge <= THUMB_EDGE ? 0.78 : QUALITY);
  const out = { blob, width: c.width, height: c.height };
  c.width = 0; c.height = 0;
  return out;
}

async function loadImage(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file); } catch { /* fall back to <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export const LOGO_EDGE = 512;
export const LOGO_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Resizes a publisher logo in the browser: longest side 512px, transparency kept (WebP; the JPEG
 * fallback of older Safari gets a white background). Returns { blob, ext, width, height }.
 */
export async function makeLogo(file) {
  if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type)) throw new MediaError('Use a PNG, JPEG, WebP, GIF or AVIF image for your logo.');
  if (file.size > LOGO_MAX_BYTES) throw new MediaError('That image is over 8 MB. Pick a smaller logo.');
  let bmp;
  try { bmp = await loadImage(file); } catch { throw new MediaError('This browser could not read that image.'); }
  const sw = bmp.width || bmp.naturalWidth;
  const sh = bmp.height || bmp.naturalHeight;
  let c = drawScaled(bmp, sw, sh, LOGO_EDGE);
  let blob = await encode(c, 0.9);
  if (blob.type !== 'image/webp') { c = drawScaled(bmp, sw, sh, LOGO_EDGE, '#FFFFFF'); blob = await encode(c, 0.9); }
  const out = { blob, ext: extFor(blob), width: c.width, height: c.height };
  c.width = 0; c.height = 0;
  bmp.close?.();
  return out;
}

async function processImage(file, info, maxBytes) {
  let bmp;
  try { bmp = await loadImage(file); } catch {
    throw new MediaError(`"${file.name}" could not be read by this browser${info.ext === 'avif' ? ' (AVIF needs a recent browser)' : ''}.`);
  }
  const sw = bmp.width || bmp.naturalWidth;
  const sh = bmp.height || bmp.naturalHeight;
  const thumb = await scaledBlob(bmp, sw, sh, THUMB_EDGE);
  let page;
  if (info.mime === 'image/gif' && file.size <= GIF_KEEP_BYTES) {
    page = { blob: file, mime: 'image/gif', ext: 'gif', width: sw, height: sh };
  } else {
    const full = await scaledBlob(bmp, sw, sh, MAX_EDGE);
    page = { blob: full.blob, mime: full.blob.type, ext: extFor(full.blob), width: full.width, height: full.height };
  }
  bmp.close?.();
  const keep = !maxBytes || file.size <= maxBytes;
  const orig = keep ? { blob: file, mime: info.mime, ext: info.ext, width: sw, height: sh, page: null } : null;
  return [{
    type: 'image', ...page, thumb: thumb.blob, poster: null, duration: null, label: file.name, source: file.name,
    orig, warning: keep ? null : ORIGINAL_TOO_LARGE,
  }];
}

async function processPdf(file, onStep, maxBytes) {
  let opened;
  try {
    opened = await openPdf({ data: new Uint8Array(await file.arrayBuffer()) });
  } catch (err) {
    throw new MediaError(err?.name === 'PasswordException' ? `"${file.name}" is password-protected, which is not supported.` : `"${file.name}" could not be opened as a PDF.`);
  }
  const { pdf, task } = opened;
  const pages = [];
  const keep = !maxBytes || file.size <= maxBytes;
  try {
    const headings = await pageHeadings(pdf);
    for (let i = 1; i <= pdf.numPages; i++) {
      onStep?.(i, pdf.numPages);
      const pg = await pdf.getPage(i);
      const vp = pg.getViewport({ scale: 1 });
      // Render so the long edge is MAX_EDGE (PDF pages are vector, so scaling up stays sharp).
      const widthPx = Math.round(vp.width * (MAX_EDGE / Math.max(vp.width, vp.height)));
      const canvas = await renderPage(pdf, i, widthPx).promise;
      const blob = await encode(canvas);
      const thumb = await scaledBlob(canvas, canvas.width, canvas.height, THUMB_EDGE);
      pages.push({
        type: 'image', blob, mime: blob.type, ext: extFor(blob), width: canvas.width, height: canvas.height,
        thumb: thumb.blob, poster: null, duration: null, label: `Page ${i} · ${file.name}`, source: file.name,
        orig: keep ? { blob: file, mime: 'application/pdf', ext: 'pdf', width: Math.round(vp.width), height: Math.round(vp.height), page: i - 1 } : null,
        warning: !keep && i === 1 ? ORIGINAL_TOO_LARGE : null,
        pdf: { doc: file, page: i - 1, of: pdf.numPages, ...await readPage(pdf, i - 1, headings) },
      });
      canvas.width = 0; canvas.height = 0;
    }
  } finally {
    task.destroy();
  }
  splitRunTogether(pages.map((p) => p.pdf.text)).forEach((t, i) => { pages[i].pdf.text = t; });
  return pages;
}

/** Reads duration and dimensions and grabs a poster frame. Resolves even if the browser cannot decode. */
function probeVideo(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
      resolve(res);
    };
    const timer = setTimeout(() => finish({ ok: false }), 15000);
    v.addEventListener('error', () => finish({ ok: false }));
    v.addEventListener('loadedmetadata', () => {
      const d = Number.isFinite(v.duration) ? v.duration : 0;
      v.currentTime = d > 2 ? Math.min(1, d * 0.1) : Math.min(0.1, d / 2 || 0);
    }, { once: true });
    v.addEventListener('seeked', async () => {
      const width = v.videoWidth;
      const height = v.videoHeight;
      const duration = Number.isFinite(v.duration) ? v.duration : null;
      if (!width || !height) return finish({ ok: true, width: null, height: null, duration });
      try {
        const poster = await scaledBlob(v, width, height, 1280, '#141210');
        const thumb = await scaledBlob(v, width, height, THUMB_EDGE, '#141210');
        finish({ ok: true, width, height, duration, poster: poster.blob, thumb: thumb.blob });
      } catch {
        finish({ ok: true, width, height, duration });
      }
    }, { once: true });
    v.src = url;
  });
}

async function processVideo(file, info) {
  const p = await probeVideo(file);
  const warning = p.ok && p.width ? null
    : `This browser cannot preview "${file.name}"${info.ext === 'mov' ? ' (MOV files often use HEVC, which many browsers cannot play; MP4 with H.264 works everywhere)' : ''}. It will be published, but it may not play for every reader.`;
  return [{
    type: 'video', blob: file, mime: info.mime, ext: info.ext,
    width: p.width || null, height: p.height || null, duration: p.duration ?? null,
    thumb: p.thumb || null, poster: p.poster || null, label: file.name, source: file.name, warning, orig: null,
  }];
}

/**
 * Processes one file into pages. `maxBytes` is the per-file limit (videos and kept GIFs are
 * uploaded as-is, so they must fit). onStep(i, n) reports PDF page progress.
 */
export async function processFile(file, { maxBytes, onStep } = {}) {
  const info = classify(file);
  const mb = Math.round(maxBytes / 1024 / 1024);
  if (info.kind === 'video') {
    if (maxBytes && file.size > maxBytes) {
      throw new MediaError(`"${file.name}" is ${(file.size / 1024 / 1024).toFixed(1)} MB. Videos can be up to ${mb} MB each. Trim it or export it at a lower bitrate (for example 720p H.264 MP4) and try again.`);
    }
    return processVideo(file, info);
  }
  if (info.kind === 'image') return processImage(file, info, maxBytes);
  return processPdf(file, onStep, maxBytes);
}

/** Fetches a provider thumbnail (YouTube only) as a Blob, or null if CORS or the network says no. */
export async function embedThumb(embed, timeoutMs = 5000) {
  const url = PROVIDERS[embed?.provider]?.thumb?.(embed);
  if (!url) return null;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) return null;
    const b = await r.blob();
    return /^image\//.test(b.type) ? b : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** Cover for a link page: a paper card with the provider name, over the thumbnail when there is one. */
async function embedCover(page) {
  const W = COVER_EDGE * 0.75;
  const H = COVER_EDGE;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#F5F1E8';
  ctx.fillRect(0, 0, W, H);
  const thumb = await embedThumb(page.embed);
  if (thumb) {
    try {
      const bmp = await loadImage(thumb);
      const bw = bmp.width || bmp.naturalWidth;
      const bh = bmp.height || bmp.naturalHeight;
      const dh = (W / bw) * bh;
      ctx.drawImage(bmp, 0, H * 0.18, W, dh);
      bmp.close?.();
    } catch { /* text only */ }
  }
  ctx.fillStyle = '#C8321E';
  ctx.fillRect(40, 40, 56, 6);
  ctx.fillStyle = '#141210';
  ctx.font = '600 44px Fraunces, Georgia, serif';
  ctx.fillText(providerName(page.embed?.provider), 40, 100);
  ctx.fillStyle = '#5C564D';
  ctx.font = '500 22px Inter, system-ui, sans-serif';
  const u = String(page.embed?.url || '').replace(/^https:\/\//, '');
  ctx.fillText(u.length > 42 ? `${u.slice(0, 41)}...` : u, 40, H - 48);
  const blob = await encode(c);
  c.width = 0; c.height = 0;
  return blob;
}

/** A cover image (max 720px) made from the first page's full image or poster. */
export async function makeCover(page) {
  if (page.type === 'embed') { try { return await embedCover(page); } catch { return null; } }
  const src = page.type === 'video' ? page.poster : page.blob;
  if (!src) return page.thumb || null;
  try {
    const bmp = await loadImage(src);
    const { blob } = await scaledBlob(bmp, bmp.width || bmp.naturalWidth, bmp.height || bmp.naturalHeight, COVER_EDGE);
    bmp.close?.();
    return blob;
  } catch {
    return page.thumb || null;
  }
}

export function formatDuration(s) {
  if (!Number.isFinite(s) || s <= 0) return '';
  const m = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}
