// One data API for the views, whatever the mode:
//   local mode (js/config.js empty): bundled samples + this browser's IndexedDB (store.js)
//   cloud mode (config filled):      bundled samples + Supabase (cloud.js) + any older local uploads
import { SUPABASE_URL, SUPABASE_ANON_KEY, MAX_LOCAL_FILE_BYTES, fileLimitMb } from './config.js';
import * as store from './store.js';
import { makeCover } from './media.js';

export const cloudMode = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
/** Largest file, in bytes, for a book on `plan` (a team book follows the team's plan). */
export const maxFileBytes = (plan) => (cloudMode ? fileLimitMb(plan) * 1024 * 1024 : MAX_LOCAL_FILE_BYTES);
export const { CATEGORIES, getSamples } = store;

let cloudMod = null;
/** Loads cloud.js (and supabase-js) on demand. Resolves to the module, or null in local mode. */
export async function cloud() {
  if (!cloudMode) return null;
  cloudMod ??= await import('./cloud.js');
  // init() runs once; awaiting it every time means a caller that arrives mid-start never sees a half-loaded session.
  await cloudMod.init();
  return cloudMod;
}

// ------------------------------------------------------------------ auth (cloud mode only)
export async function getUser() { return (await cloud())?.getUser() || null; }

const q = (s) => String(s || '').toLowerCase();
const matches = (p, text, cat) => (!cat || cat === 'All' || p.category === cat)
  && (!text || `${p.title} ${p.description} ${p.publisher}`.toLowerCase().includes(text));

/**
 * Every publication a visitor can see, newest cloud first, then this browser's uploads, then
 * the bundled samples. `q` searches title and description, `category` filters.
 */
export async function getAllPubs({ q: text = '', category = '' } = {}) {
  const t = q(text).trim();
  const [samples, local, remote] = await Promise.all([
    store.getSamples(),
    store.getLocalPubs(),
    cloudMode ? cloud().then((c) => c.listPubs({ q: t, category })).catch((err) => { console.warn(err); return []; }) : [],
  ]);
  return [...remote, ...local.filter((p) => matches(p, t, category)), ...samples.filter((p) => matches(p, t, category))];
}

export async function getPub(id) {
  const samples = await store.getSamples();
  const s = samples.find((p) => p.id === id);
  if (s) return s;
  if (cloudMode) {
    const c = await cloud();
    if (c.isCloudId(id)) return c.getPub(id);
  }
  return store.getPub(id);
}

/** Public branding of a cloud publication's owner (Pro and Team), or null. Never throws. */
export async function getBranding(pub) {
  if (!cloudMode || pub?.source !== 'cloud') return null;
  try { return await (await cloud()).getBranding(pub.owner); } catch { return null; }
}

/** Pages for a 'media' publication: { pages: [{ type, src, thumb, poster, width, height, duration }], revoke } */
export async function getPages(pub) {
  if (pub.source === 'cloud') return { pages: await (await cloud()).getPages(pub), revoke() {} };
  return store.getLocalPages(pub);
}

/** Stored text and contents of a cloud book: Map(image path -> { headings, hasText, body }). */
export async function getPageTexts(pub, withBody = false) {
  if (pub.source !== 'cloud') return new Map();
  return (await cloud()).getPageTexts(pub, withBody);
}

/** Reads the kept original PDF again and saves its text, contents and links (cloud books). */
export async function importFromPdf(pub, onProgress) { return (await cloud()).importFromPdf(pub, onProgress); }

/** Pages of a publication for the page editor (owner only): { items, revoke }. */
export async function getEditablePages(pub) {
  if (pub.source === 'cloud') return (await cloud()).getEditablePages(pub);
  return store.getEditablePages(pub);
}

/** The real number of pages of the stored PDFs behind these page rows: Map(path -> number). */
export async function storedPdfCounts(pub, rows) { return pub.source === 'cloud' ? (await cloud()).storedPdfCounts(pub, rows) : new Map(); }

/** Plans "Replace the PDF" (cloud books): what changes, and what savePages() needs as `swap`. */
export async function planPdfSwap(pub, items, at, fresh) { return (await cloud()).planPdfSwap(pub, items, at, fresh); }

/** Saves a new page order (kept, removed and added pages) and updates the cover and page count. */
export async function savePages(pub, items, onProgress, swap) {
  if (pub.source === 'cloud') return (await cloud()).savePages(pub, items, onProgress, swap);
  onProgress?.({ overall: 0.2, text: 'Making the cover' });
  const first = items[0];
  const cover = await makeCover(first.existing ? first.existing.local : first);
  onProgress?.({ overall: 0.6, text: 'Saving to this browser' });
  await store.replaceMediaPages(pub, items, cover);
  onProgress?.({ overall: 1, text: 'Saved' });
}

/** Counts a read. Cloud: once per session per id, in the database. Others: on this device. */
export async function addView(pub) {
  if (pub.source === 'cloud') return (await cloud()).addView(pub.id);
  return store.addView(pub.id);
}

export const viewCount = (pub) => (pub.source === 'cloud' ? pub.views : store.getViews(pub.id));

export async function deletePub(pub) {
  if (pub.source === 'cloud') return (await cloud()).deletePub(pub);
  return store.deletePub(pub.id);
}

export async function updatePub(pub, fields) {
  if (pub.source === 'cloud') return (await cloud()).updatePub(pub.id, fields);
  await store.updateLocalPub(pub.id, fields);
  return store.getPub(pub.id);
}

/** True when `user` (from getUser(), or null) owns `pub`. Local uploads belong to this browser. */
export const isOwner = (pub, user) => pub.source === 'local' || (!!user && !!pub.owner && user.id === pub.owner);

/**
 * True when `user` may edit `pub`: its owner, or an editor or owner of its team. Team roles are
 * read from the cache that teamRoles() fills, so await teamRoles() once before calling this.
 */
export const canEdit = (pub, user) => isOwner(pub, user)
  || (!!user && !!pub.teamId && ['owner', 'editor'].includes(cloudMod?.teamRole?.(pub.teamId)));

/** Whether `user` may delete `pub`: its owner, or the editor who added a team book. */
export const canDelete = (pub, user) => isOwner(pub, user)
  || (!!user && !!pub.teamId && !!pub.createdBy && pub.createdBy === user.id && cloudMod?.teamRole?.(pub.teamId) === 'editor');

/** The teams the signed-in user belongs to (empty when signed out, in local mode, or before 0017). Never throws. */
export async function teamRoles() {
  if (!cloudMode) return [];
  try { return await (await cloud()).myTeamRoles(); } catch { return []; }
}

const downloadSetting = (pub) => (pub.allowDownloadSetting ?? pub.allowDownload) !== false;
const hasOriginalFile = (pub) => pub.source === 'sample' || pub.format === 'pdf' || !!pub.hasOriginal;

/** The single original file (one PDF or one video) can be downloaded. Owners always can. */
export const canDownloadOriginal = (pub, user = null) => hasOriginalFile(pub) && (downloadSetting(pub) || isOwner(pub, user));

/** The book can be downloaded as a PDF built in the browser. Owners always can. */
export const canDownloadBook = (pub, user = null) => pub.kind !== 'video' && (downloadSetting(pub) || isOwner(pub, user));

/** Anything to offer in the download dialog. */
export const canDownload = (pub, user = null) => canDownloadBook(pub, user) || canDownloadOriginal(pub, user);

export const { triggerDownload, getPdfSource, getThumbs } = store;

/** Who can see a cloud publication: 'public', 'unlisted', 'password' (0020) or 'private' (0006). */
export async function setVisibility(pub, visibility, password = '') {
  return (await cloud()).setVisibility(pub, visibility, password);
}
/** Whether books can have a password (0020_book_passwords.sql has run). */
export async function canPassword() { return cloudMode && (await cloud()).canPassword(); }
/** { title, publisher } when the book behind a link is waiting for its password, else null. Never throws. */
export async function lockedBook(id) {
  if (!cloudMode) return null;
  try { return await (await cloud()).lockedBook(id); } catch (err) { console.warn(err); return null; }
}
export async function unlockBook(id, password) { return (await cloud()).unlockBook(id, password); }
/** Unlisted needs Starter or above; a password or private needs Pro or Team (see 0007_plans.sql). */
export const canUseVisibility = (user, visibility) => visibility === 'public'
  || (visibility === 'unlisted' ? ['starter', 'pro', 'team'] : ['pro', 'team']).includes(user?.profile?.plan);

/**
 * Publishes processed pages. Local mode stores them in IndexedDB; cloud mode uploads them.
 * Returns the new publication id.
 */
export async function publish(meta, pages, cover, original, onProgress) {
  if (cloudMode) return (await cloud()).publish(meta, pages, cover, original, onProgress);
  const id = `u-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const first = pages[0] || {};
  onProgress?.({ index: 'cover', loaded: 0, total: 1, overall: 0.2 });
  await store.saveMediaPub({
    id,
    kind: meta.kind,
    title: meta.title,
    description: meta.description,
    category: meta.category,
    publisher: meta.publisher || 'Independent',
    date: new Date().toISOString(),
    pages: pages.length,
    allowDownload: meta.allowDownload,
    allowShare: meta.allowShare,
    hasOriginal: !!original,
    fileName: original?.name || '',
    fileSize: original?.blob.size || 0,
    pageWidth: first.width || 0,
    pageHeight: first.height || 0,
  }, pages, cover, original?.blob || null);
  pages.forEach((p, i) => onProgress?.({ index: i, loaded: 1, total: 1, overall: (i + 1) / pages.length }));
  return id;
}
