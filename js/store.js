// Publication storage: bundled samples (samples/index.json) + local uploads (IndexedDB).
// Used directly in local-only mode; js/data.js puts the cloud layer alongside it.
// IndexedDB layout (db "pagewright", v3):
//   pubs   { id, kind, format, title, description, category, publisher, date, pages, allowDownload,
//            allowShare, fileName, fileSize, pageWidth, pageHeight, cover: Blob, createdAt }
//          format 'pdf' (v1 uploads, read with pdf.js) or 'media' (image/video pages)
//   files  key id -> original Blob (the PDF for 'pdf'; optional original PDF or video for 'media')
//   thumbs key id -> Blob[] (one small JPEG per page, 'pdf' format only)
//   pages  key id -> [{ type, blob, mime, thumb, poster, width, height, duration, orig }] ('media' only)
//          orig = { key, page, width, height, mime } points into originals[key], or null
//          type 'embed' (a social post) has no blobs: { type: 'embed', embed: { provider, id, url } }.
//          Stored inside the same record, so no version bump was needed for it.
//   originals key id -> Blob[] (v3: full-resolution source files, each stored once; a source PDF
//          is shared by all of its pages). Publications saved before v3 have none.

const DB_NAME = 'pagewright';
const DB_VERSION = 3;
let dbPromise;

function openDb() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('IndexedDB is not available in this browser.'));
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('pubs')) db.createObjectStore('pubs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
      if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs');
      if (!db.objectStoreNames.contains('pages')) db.createObjectStore('pages');
      // v3: only adds a store, so existing publications are untouched.
      if (!db.objectStoreNames.contains('originals')) db.createObjectStore('originals');
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; }; // another tab upgraded
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('Pagewright storage upgrade is waiting for other tabs to close.');
  });
  return dbPromise;
}

function tx(stores, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage transaction aborted (the browser may be out of space).'));
  }));
}

const reqP = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

// ---------- samples ----------
let samplesPromise;
export function getSamples() {
  samplesPromise ??= fetch('samples/index.json')
    .then((r) => (r.ok ? r.json() : { publications: [] }))
    .then((json) => json.publications.map((p) => ({
      ...p,
      kind: 'book',
      format: 'pdf',
      source: 'sample',
      coverUrl: `samples/${p.cover}`,
      fileUrl: `samples/${p.file}`,
    })))
    .catch(() => []);
  return samplesPromise;
}

// ---------- local uploads ----------
const coverUrls = new Map();
function withCoverUrl(p) {
  if (!coverUrls.has(p.id) && p.cover) coverUrls.set(p.id, URL.createObjectURL(p.cover));
  return { kind: 'book', format: 'pdf', ...p, source: 'local', coverUrl: coverUrls.get(p.id) || '' };
}

export async function getLocalPubs() {
  try {
    const all = await tx(['pubs'], 'readonly', (t) => reqP(t.objectStore('pubs').getAll()));
    return all.sort((a, b) => b.createdAt - a.createdAt).map(withCoverUrl);
  } catch {
    return [];
  }
}

export async function getAllPubs() {
  const [local, samples] = await Promise.all([getLocalPubs(), getSamples()]);
  return [...local, ...samples];
}

export async function getPub(id) {
  const samples = await getSamples();
  const s = samples.find((p) => p.id === id);
  if (s) return s;
  try {
    const p = await tx(['pubs'], 'readonly', (t) => reqP(t.objectStore('pubs').get(id)));
    return p ? withCoverUrl(p) : null;
  } catch {
    return null;
  }
}

/** One page from media.js (or a link page) as stored in the pages store. */
function toStored(p, keyOf) {
  if (p.type === 'embed') return { type: 'embed', embed: { provider: p.embed.provider, id: p.embed.id, url: p.embed.url } };
  return {
    type: p.type, blob: p.blob, mime: p.mime, thumb: p.thumb, poster: p.poster,
    width: p.width, height: p.height, duration: p.duration,
    orig: p.orig?.blob ? { key: keyOf(p.orig.blob), page: p.orig.page ?? null, width: p.orig.width || null, height: p.orig.height || null, mime: p.orig.mime } : null,
  };
}

/** Pages of a local 'media' publication for the page editor: { items, revoke }. */
export async function getEditablePages(pub) {
  const [list = [], blobs = []] = await tx(['pages', 'originals'], 'readonly', (t) => Promise.all([
    reqP(t.objectStore('pages').get(pub.id)), reqP(t.objectStore('originals').get(pub.id)),
  ]).then((r) => r.map((x) => x || [])));
  const urls = [];
  const url = (b) => { if (!b) return ''; const u = URL.createObjectURL(b); urls.push(u); return u; };
  const items = list.map((e, i) => ({
    existing: { local: e, blobs }, type: e.type, embed: e.embed, thumbUrl: url(e.thumb || e.poster),
    width: e.width, height: e.height, duration: e.duration,
    label: e.type === 'embed' ? `${e.embed?.url || 'Link'}` : `Published page ${i + 1}`,
  }));
  return { items, revoke: () => urls.forEach((u) => URL.revokeObjectURL(u)) };
}

/**
 * Replaces the pages of a local publication with `items` (kept pages from getEditablePages and
 * new pages from media.js, in their new order) and sets the cover made from the first page.
 */
export async function replaceMediaPages(pub, items, coverBlob) {
  const blobs = [];
  const keyOf = (b) => { let k = blobs.indexOf(b); if (k < 0) { k = blobs.length; blobs.push(b); } return k; };
  const stored = items.map((it) => {
    if (!it.existing) return toStored(it, keyOf);
    const e = it.existing.local;
    if (e.type === 'embed' || !e.orig) return e;
    const ob = it.existing.blobs[e.orig.key];
    return { ...e, orig: ob ? { ...e.orig, key: keyOf(ob) } : null };
  });
  const first = stored[0] || {};
  await tx(['pubs', 'pages', 'originals'], 'readwrite', async (t) => {
    const ps = t.objectStore('pubs');
    const rec = await reqP(ps.get(pub.id));
    if (!rec) throw new Error('This publication is no longer in browser storage.');
    ps.put({ ...rec, pages: stored.length, cover: coverBlob || rec.cover, pageWidth: first.width || 0, pageHeight: first.height || 0 });
    t.objectStore('pages').put(stored, pub.id);
    if (blobs.length) t.objectStore('originals').put(blobs, pub.id); else t.objectStore('originals').delete(pub.id);
  });
  if (coverUrls.has(pub.id)) { URL.revokeObjectURL(coverUrls.get(pub.id)); coverUrls.delete(pub.id); }
}

/** Saves a publication made of image/video pages (see js/media.js). `original` is optional. */
export async function saveMediaPub(meta, pages, coverBlob, original) {
  const record = { ...meta, format: 'media', cover: coverBlob, createdAt: Date.now() };
  const blobs = [];
  const keyOf = (b) => { let k = blobs.indexOf(b); if (k < 0) { k = blobs.length; blobs.push(b); } return k; };
  const stored = pages.map((p) => toStored(p, keyOf));
  await tx(['pubs', 'files', 'pages', 'originals'], 'readwrite', (t) => {
    t.objectStore('pubs').put(record);
    t.objectStore('pages').put(stored, meta.id);
    if (blobs.length) t.objectStore('originals').put(blobs, meta.id);
    if (original) t.objectStore('files').put(original, meta.id);
  });
  return record;
}

/** Page list for a local 'media' publication, with object URLs. Call the returned revoke() when done. */
export async function getLocalPages(pub) {
  const [list = [], blobs = []] = await tx(['pages', 'originals'], 'readonly', (t) => Promise.all([
    reqP(t.objectStore('pages').get(pub.id)), reqP(t.objectStore('originals').get(pub.id)),
  ]).then((r) => r.map((x) => x || [])));
  const urls = [];
  const url = (b) => { if (!b) return ''; const u = URL.createObjectURL(b); urls.push(u); return u; };
  const origUrls = new Map();
  const origUrl = (k) => { if (!origUrls.has(k)) origUrls.set(k, url(blobs[k])); return origUrls.get(k); };
  const pages = list.map((p) => (p.type === 'embed' ? {
    type: 'embed', embed: { ...p.embed }, src: '', thumb: '', poster: '', width: null, height: null, original: null,
  } : {
    type: p.type, src: url(p.blob), thumb: url(p.thumb), poster: url(p.poster),
    width: p.width, height: p.height, duration: p.duration, mime: p.mime,
    original: p.orig && blobs[p.orig.key] ? {
      src: origUrl(p.orig.key), page: p.orig.page, width: p.orig.width, height: p.orig.height,
      mime: p.orig.mime || blobs[p.orig.key].type, isPdf: (p.orig.mime || blobs[p.orig.key].type) === 'application/pdf',
    } : null,
  }));
  return { pages, revoke: () => urls.forEach((u) => URL.revokeObjectURL(u)) };
}

export async function updateLocalPub(id, fields) {
  return tx(['pubs'], 'readwrite', async (t) => {
    const store = t.objectStore('pubs');
    const rec = await reqP(store.get(id));
    if (rec) store.put({ ...rec, ...fields });
  });
}

export async function savePub(meta, pdfBlob, coverBlob, thumbBlobs) {
  const record = { ...meta, cover: coverBlob, createdAt: Date.now() };
  await tx(['pubs', 'files', 'thumbs'], 'readwrite', (t) => {
    t.objectStore('pubs').put(record);
    t.objectStore('files').put(pdfBlob, meta.id);
    t.objectStore('thumbs').put(thumbBlobs, meta.id);
  });
  return record;
}

export async function deletePub(id) {
  await tx(['pubs', 'files', 'thumbs', 'pages', 'originals'], 'readwrite', (t) => {
    t.objectStore('originals').delete(id);
    t.objectStore('pubs').delete(id);
    t.objectStore('files').delete(id);
    t.objectStore('thumbs').delete(id);
    t.objectStore('pages').delete(id);
  });
  if (coverUrls.has(id)) { URL.revokeObjectURL(coverUrls.get(id)); coverUrls.delete(id); }
  const views = readViews();
  delete views[id];
  localStorage.setItem(VIEWS_KEY, JSON.stringify(views));
}

export async function getPdfBlob(id) {
  return tx(['files'], 'readonly', (t) => reqP(t.objectStore('files').get(id)));
}

export async function getThumbs(pub) {
  if (pub.source !== 'local') return null;
  try {
    return (await tx(['thumbs'], 'readonly', (t) => reqP(t.objectStore('thumbs').get(pub.id)))) || null;
  } catch {
    return null;
  }
}

/** Source object for pdf.js getDocument(). */
export async function getPdfSource(pub) {
  if (pub.source === 'sample') return { url: pub.fileUrl };
  const blob = await getPdfBlob(pub.id);
  if (!blob) throw new Error('The PDF for this publication is missing from browser storage.');
  return { data: new Uint8Array(await blob.arrayBuffer()) };
}

/** Returns { href, filename, revoke } for a download link. */
export async function getDownload(pub) {
  const filename = pub.fileName || pub.file || `${pub.id}.pdf`;
  if (pub.source === 'sample') return { href: pub.fileUrl, filename, revoke() {} };
  if (pub.source === 'cloud') return { href: pub.downloadUrl, filename, revoke() {} };
  const blob = await getPdfBlob(pub.id);
  if (!blob) throw new Error('The original file is not stored for this publication.');
  const href = URL.createObjectURL(blob);
  return { href, filename, revoke: () => URL.revokeObjectURL(href) };
}

export async function triggerDownload(pub) {
  const d = await getDownload(pub);
  const a = document.createElement('a');
  a.href = d.href;
  a.download = d.filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => d.revoke(), 4000);
}

// ---------- local view counts ----------
const VIEWS_KEY = 'pw:views';
function readViews() {
  try { return JSON.parse(localStorage.getItem(VIEWS_KEY)) || {}; } catch { return {}; }
}
export const getViews = (id) => readViews()[id] || 0;
export function addView(id) {
  const v = readViews();
  v[id] = (v[id] || 0) + 1;
  try { localStorage.setItem(VIEWS_KEY, JSON.stringify(v)); } catch { /* storage full or blocked */ }
  return v[id];
}

export const CATEGORIES = ['Magazine', 'Travel', 'Food', 'Catalogue', 'Art & Design', 'Education', 'Business', 'Other'];
