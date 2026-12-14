// "Download" dialog: builds a PDF of the book in the browser with pdf-lib (loaded only here),
// or hands over the single original file (one PDF or one video).
//   Vertical:   one page per sheet, each sheet sized to its page's aspect.
//   Horizontal: landscape sheets with facing pages side by side, like an open magazine. The cover
//               is alone (centred) on the first sheet, then 2-3, 4-5 ..., a lone last page centred.
// Pages use the best source available: PDF-derived pages are embedded as vector pages from the
// source PDF, image pages from the full-resolution original, otherwise the display image.
// Video pages become their poster with a "Video: watch online" caption linking to the reader.
// Link pages (social posts) become a link-card sheet: provider, URL, the YouTube thumbnail when it
// can be fetched, and a clickable link to the original post.
import { esc, icon, siteBase, toast, $ } from './ui.js';
import { getPages, getPdfSource, canDownloadBook, canDownloadOriginal, triggerDownload } from './data.js';
import { embedFrom, providerName } from './embeds.js';
import { embedThumb } from './media.js';
import { trackEvent } from './analytics.js';

const PDFLIB_SRC = new URL('../vendor/pdf-lib/pdf-lib.min.js', import.meta.url).href;
const DEFAULT_H = 842; // points (A4 height) when no page has a native PDF size
const JPEG_Q = 0.92;

let libPromise;
function loadPdfLib() {
  libPromise ??= new Promise((resolve, reject) => {
    if (window.PDFLib) { resolve(window.PDFLib); return; }
    const s = document.createElement('script');
    s.src = PDFLIB_SRC;
    s.async = true;
    s.onload = () => (window.PDFLib ? resolve(window.PDFLib) : reject(new Error('pdf-lib did not load.')));
    s.onerror = () => { libPromise = null; reject(new Error('Could not load the PDF builder.')); };
    document.head.append(s);
  });
  return libPromise;
}

export const slugify = (s) => String(s || 'publication').normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'publication';

const abortError = () => new DOMException('Cancelled', 'AbortError');
const check = (signal) => { if (signal?.aborted) throw abortError(); };

async function fetchBytes(url, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`Could not fetch a page (${r.status}).`);
  return new Uint8Array(await r.arrayBuffer());
}

const sniff = (b) => (b[0] === 0xFF && b[1] === 0xD8 ? 'jpeg'
  : b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47 ? 'png' : '');

/** Decodes any browser-readable image (WebP, AVIF, GIF, oriented JPEG) and re-encodes it as JPEG. */
async function toJpegBytes(bytes) {
  const bmp = await createImageBitmap(new Blob([bytes]));
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  const blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode an image.'))), 'image/jpeg', JPEG_Q));
  c.width = 0; c.height = 0;
  return new Uint8Array(await blob.arrayBuffer());
}

/** Embeds image bytes; JPEG and PNG natively, everything else through a canvas. */
async function embedImage(out, bytes, expect) {
  const kind = sniff(bytes);
  let img = null;
  try {
    if (kind === 'jpeg') img = await out.embedJpg(bytes);
    else if (kind === 'png') img = await out.embedPng(bytes);
  } catch { img = null; }
  // A JPEG whose stored size is the recorded size swapped carries an EXIF rotation that
  // pdf-lib would ignore, so let the browser apply it.
  if (img && expect?.width && expect?.height && img.width === expect.height && img.height === expect.width && img.width !== img.height) img = null;
  if (!img) img = await out.embedJpg(await toJpegBytes(bytes));
  return img;
}

/**
 * Lists the pages of `pub` as sources: { kind: 'pdf', key, index } | { kind: 'image', ... } |
 * { kind: 'video', ... }. `pdfs` maps key -> bytes for the source PDFs.
 */
async function collectSources(pub, signal) {
  const pdfs = new Map();
  if (pub.format !== 'media') {
    const src = await getPdfSource(pub);
    const bytes = src.data ? new Uint8Array(src.data) : await fetchBytes(src.url, signal);
    pdfs.set('main', bytes);
    return { pdfs, items: null, revoke() {} }; // page list comes from the PDF itself
  }
  const { pages, revoke } = await getPages(pub);
  const items = pages.map((m, i) => {
    if (m.type === 'embed') return { kind: 'embed', embed: embedFrom(m.embed), provider: m.embed?.provider };
    if (m.type === 'video') return { kind: 'video', poster: m.poster || m.thumb, width: m.width, height: m.height, page: i };
    if (m.original?.isPdf) return { kind: 'pdf', key: m.original.src, index: m.original.page || 0, fallback: m.src, width: m.width, height: m.height };
    if (m.original?.src) return { kind: 'image', src: m.original.src, width: m.original.width, height: m.original.height, fallback: m.src };
    return { kind: 'image', src: m.src, width: m.width, height: m.height };
  });
  return { pdfs, items, revoke };
}

/**
 * Builds the PDF. Returns Uint8Array. onProgress(fraction, text). Throws AbortError on cancel.
 */
export async function buildBookPdf(pub, layout, { onProgress, signal } = {}) {
  const PDFLib = await loadPdfLib();
  check(signal);
  const { PDFDocument, StandardFonts, rgb, PDFString } = PDFLib;
  const out = await PDFDocument.create();
  out.setTitle(pub.title || 'Publication');
  out.setCreator('Pagewright');
  out.setProducer('Pagewright (pdf-lib)');

  const { pdfs, items: listed, revoke } = await collectSources(pub, signal);
  try {
    const docs = new Map(); // key -> PDFDocument | null (unreadable)
    const openDoc = async (key) => {
      if (docs.has(key)) return docs.get(key);
      let doc = null;
      try {
        const bytes = pdfs.get(key) || await fetchBytes(key, signal);
        doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        console.warn('Source PDF could not be embedded; using page images instead.', err);
      }
      docs.set(key, doc);
      return doc;
    };
    let items = listed;
    if (!items) {
      const doc = await openDoc('main');
      if (!doc) throw new Error('This PDF could not be read.');
      items = doc.getPages().map((_, i) => ({ kind: 'pdf', key: 'main', index: i }));
    }

    // 1. Embed every page as a drawable { w, h, draw(page, x, y, w, h) }.
    const n = items.length;
    const font = await out.embedFont(StandardFonts.Helvetica);
    let bold = null;
    const linkAnnot = (pg, rect, url) => {
      const ctx = out.context;
      pg.node.addAnnot(ctx.register(ctx.obj({
        Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0],
        A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
      })));
    };
    const drawables = [];
    for (let i = 0; i < n; i++) {
      check(signal);
      onProgress?.(i / (n + 1), `Adding page ${i + 1} of ${n}`);
      const it = items[i];
      let d = null;
      if (it.kind === 'pdf') {
        const doc = await openDoc(it.key);
        if (doc && it.index < doc.getPageCount()) {
          const [emb] = await out.embedPdf(doc, [it.index]);
          d = { w: emb.width, h: emb.height, native: true, draw: (pg, x, y, w, h) => pg.drawPage(emb, { x, y, width: w, height: h }) };
        } else if (it.fallback) {
          it.kind = 'image';
          it.src = it.fallback;
        }
      }
      if (it.kind === 'image') {
        let img;
        try {
          img = await embedImage(out, await fetchBytes(it.src, signal), it);
        } catch (err) {
          if (err?.name === 'AbortError' || !it.fallback) throw err;
          img = await embedImage(out, await fetchBytes(it.fallback, signal));
        }
        d = { w: img.width, h: img.height, draw: (pg, x, y, w, h) => pg.drawImage(img, { x, y, width: w, height: h }) };
      }
      if (it.kind === 'video') {
        let img = null;
        if (it.poster) { try { img = await embedImage(out, await fetchBytes(it.poster, signal)); } catch (err) { if (err?.name === 'AbortError') throw err; } }
        const w = it.width || img?.width || 1600;
        const h = it.height || img?.height || 900;
        const url = `${siteBase()}#/read/${pub.id}/${it.page + 1}`;
        d = {
          w, h,
          draw: (pg, x, y, pw, ph) => {
            pg.drawRectangle({ x, y, width: pw, height: ph, color: rgb(0.078, 0.071, 0.063) });
            if (img) {
              const s = Math.min(pw / img.width, ph / img.height);
              pg.drawImage(img, { x: x + (pw - img.width * s) / 2, y: y + (ph - img.height * s) / 2, width: img.width * s, height: img.height * s });
            }
            const text = 'Video: watch online';
            const size = Math.max(9, Math.min(22, pw * 0.04));
            const tw = font.widthOfTextAtSize(text, size);
            const bandH = size * 2.2;
            pg.drawRectangle({ x, y, width: pw, height: bandH, color: rgb(0.784, 0.196, 0.118) });
            pg.drawText(text, { x: x + (pw - tw) / 2, y: y + (bandH - size * 0.7) / 2, size, font, color: rgb(0.984, 0.973, 0.949) });
            linkAnnot(pg, [x, y, x + pw, y + ph], url);
          },
        };
      }
      if (it.kind === 'embed') {
        bold ??= await out.embedFont(StandardFonts.HelveticaBold);
        const e = it.embed; // re-validated: only allowlisted https URLs become links
        let img = null;
        if (e) {
          const blob = await embedThumb(e);
          check(signal);
          if (blob) { try { img = await embedImage(out, new Uint8Array(await blob.arrayBuffer())); } catch { img = null; } }
        }
        const name = providerName(e?.provider || it.provider);
        d = {
          w: 595, h: 842,
          draw: (pg, x, y, pw, ph) => {
            const k = pw / 595;
            const pad = 48 * k;
            pg.drawRectangle({ x, y, width: pw, height: ph, color: rgb(0.961, 0.945, 0.910) });
            pg.drawRectangle({ x: x + pad, y: y + ph - pad - 5 * k, width: 48 * k, height: 5 * k, color: rgb(0.784, 0.196, 0.118) });
            pg.drawText(name, { x: x + pad, y: y + ph - pad - 44 * k, size: 30 * k, font: bold, color: rgb(0.078, 0.071, 0.063) });
            let top = y + ph - pad - 70 * k;
            if (img) {
              const iw = pw - pad * 2;
              const ih = (iw / img.width) * img.height;
              pg.drawImage(img, { x: x + pad, y: top - ih, width: iw, height: ih });
              top -= ih + 28 * k;
            }
            const size = 12 * k;
            const text = e ? e.url : 'This link can no longer be shown.';
            const lines = [];
            let line = '';
            for (const ch of text) {
              if (font.widthOfTextAtSize(line + ch, size) > pw - pad * 2) { lines.push(line); line = ''; }
              line += ch;
            }
            if (line) lines.push(line);
            lines.slice(0, 6).forEach((l, n) => pg.drawText(l, { x: x + pad, y: top - size - n * size * 1.5, size, font, color: rgb(0.227, 0.208, 0.184) }));
            if (!e) return;
            const note = `Open this link to view the post on ${name}.`;
            const ny = top - size - Math.min(lines.length, 6) * size * 1.5 - 14 * k;
            pg.drawText(note, { x: x + pad, y: ny, size: 11 * k, font, color: rgb(0.361, 0.337, 0.302) });
            linkAnnot(pg, [x, y, x + pw, y + ph], e.url);
          },
        };
      }
      drawables.push(d);
    }

    // 2. Lay out sheets. Every page is scaled to one common height so spreads line up.
    const ref = drawables.find((d) => d.native)?.h || DEFAULT_H;
    const sized = drawables.map((d) => ({ ...d, sw: (d.w / d.h) * ref, sh: ref }));
    check(signal);
    onProgress?.(n / (n + 1), 'Laying out sheets');
    if (layout === 'horizontal') {
      // Each sheet is sized to its own spread (two facing pages butted at the spine), so one
      // wide page (a 16:9 video, a landscape photo) doesn't shrink every other spread.
      // A lone page (the cover, or an odd last page) sits centred on a sheet two pages wide.
      const sheets = [[0]];
      for (let i = 1; i < n; i += 2) sheets.push(i + 1 < n ? [i, i + 1] : [i]);
      for (const s of sheets) {
        if (s.length === 1) {
          const d = sized[s[0]];
          const pg = out.addPage([d.sw * 2, ref]);
          d.draw(pg, d.sw / 2, 0, d.sw, d.sh);
        } else {
          const [l, r] = [sized[s[0]], sized[s[1]]];
          const pg = out.addPage([l.sw + r.sw, ref]);
          l.draw(pg, 0, 0, l.sw, l.sh);
          r.draw(pg, l.sw, 0, r.sw, r.sh);
        }
      }
    } else {
      for (const d of sized) d.draw(out.addPage([d.sw, d.sh]), 0, 0, d.sw, d.sh);
    }
    check(signal);
    onProgress?.(n / (n + 1), 'Saving the PDF');
    const bytes = await out.save();
    check(signal);
    onProgress?.(1, 'Done');
    return bytes;
  } finally {
    revoke();
  }
}

function saveBytes(bytes, filename) {
  const href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10000);
}

/** Opens the download dialog for `pub`. `user` is the signed-in user (or null) for owner rights. */
export function openDownloadDialog(pub, container = document.body, user = null) {
  const book = canDownloadBook(pub, user);
  const original = canDownloadOriginal(pub, user);
  const isVideo = pub.kind === 'video';
  const origLabel = isVideo ? 'Original video' : pub.format === 'pdf' || pub.source === 'sample' ? 'Original PDF' : 'Original file';
  const dlg = document.createElement('dialog');
  dlg.className = 'sheet dl';
  dlg.setAttribute('aria-labelledby', 'dl-title');
  dlg.innerHTML = `
    <div class="sheet__head">
      <h2 id="dl-title">Download</h2>
      <button class="icon-btn" type="button" data-close aria-label="Close download panel">${icon('close')}</button>
    </div>
    ${book ? `
    <p class="dl__lede">A PDF of <em>${esc(pub.title)}</em>, made in your browser from the original files. Pages that came from a PDF stay sharp.</p>
    <fieldset class="dl__layouts">
      <legend class="vh">Layout</legend>
      <label class="dl__opt"><input type="radio" name="dl-layout" value="vertical" checked>
        <span class="dl__fig dl__fig--v" aria-hidden="true"><i></i></span>
        <span><strong>Vertical</strong><small>One page per sheet, sized to each page.</small></span></label>
      <label class="dl__opt"><input type="radio" name="dl-layout" value="horizontal">
        <span class="dl__fig dl__fig--h" aria-hidden="true"><i></i><i></i></span>
        <span><strong>Horizontal</strong><small>Facing pages side by side, like an open magazine. The cover sits alone.</small></span></label>
    </fieldset>
    <div class="progress dl__progress" hidden>
      <span class="meta" aria-live="polite"></span>
      <div class="progress__bar" role="progressbar" aria-label="Building the PDF" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div>
    </div>
    <p class="form-error" role="alert" hidden></p>` : `<p class="dl__lede">${isVideo ? 'Download the video file as it was uploaded.' : 'Download the original file.'}</p>`}
    <div class="sheet__actions">
      ${book && original ? `<button class="btn dl__orig" type="button" data-original>${icon('download')}${origLabel}</button>` : ''}
      ${book ? `<button class="btn" type="button" data-cancel>Cancel</button><button class="btn btn--primary" type="button" data-build>${icon('download')}Download PDF</button>`
        : original ? `<button class="btn btn--primary" type="button" data-original>${icon('download')}${origLabel}</button>` : ''}
    </div>`;
  container.append(dlg);
  let ctrl = null;
  const prog = $('.dl__progress', dlg);
  const err = $('.form-error', dlg);
  const setBusy = (on) => {
    ctrl = on ? new AbortController() : null;
    dlg.classList.toggle('is-busy', on);
    dlg.querySelectorAll('input, [data-build], [data-original]').forEach((el) => { el.disabled = on; });
    if (prog) prog.hidden = !on;
  };
  const progress = (f, text) => {
    const pct = Math.round(f * 100);
    $('.progress__bar span', prog).style.width = `${pct}%`;
    $('.progress__bar', prog).setAttribute('aria-valuenow', String(pct));
    $('.meta', prog).textContent = `${text} (${pct}%)`;
  };
  dlg.addEventListener('click', async (e) => {
    if (e.target.closest('[data-close]') || e.target === dlg) { dlg.close(); return; }
    if (e.target.closest('[data-cancel]')) { if (ctrl) ctrl.abort(); else dlg.close(); return; }
    if (e.target.closest('[data-original]')) {
      try { await triggerDownload(pub); trackEvent('download', { book: pub.id, kind: 'original' }); dlg.close(); } catch (ex) { toast(ex.message); }
      return;
    }
    if (e.target.closest('[data-build]')) {
      const layout = $('input[name="dl-layout"]:checked', dlg)?.value || 'vertical';
      err.hidden = true;
      setBusy(true);
      progress(0, 'Loading the PDF builder');
      const signal = ctrl.signal;
      try {
        const bytes = await buildBookPdf(pub, layout, { signal, onProgress: progress });
        saveBytes(bytes, `${slugify(pub.title)}-${layout}.pdf`);
        trackEvent('download', { book: pub.id, kind: `pdf-${layout}` });
        toast('PDF ready');
        setBusy(false);
        dlg.close();
      } catch (ex) {
        setBusy(false);
        if (ex?.name === 'AbortError') { toast('Download cancelled'); return; }
        console.error(ex);
        err.textContent = `Could not build the PDF. ${ex?.message || ''}`;
        err.hidden = false;
      }
    }
  });
  dlg.addEventListener('close', () => { ctrl?.abort(); dlg.remove(); });
  dlg.showModal();
  ($('input[name="dl-layout"]:checked', dlg) || $('[data-original]', dlg))?.focus();
  return dlg;
}
