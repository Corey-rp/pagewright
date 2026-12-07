// Cloud data layer (Supabase). Loaded only when js/config.js has a URL and anon key.
// Mirrors the shape of store.js where it can: publications come back as the same plain objects
// the views already use ({ id, title, coverUrl, pages, ... }) with source 'cloud'.
import { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SCHEMA, SUPABASE_BUCKET } from './config.js';
import { extFor } from './media.js';

let client = null;
let clientPromise = null;
let session = null;
let profile = null;
const authListeners = new Set();

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load the Supabase client.'));
    document.head.append(s);
  });
}

/** Creates the client once, finishes a magic-link sign-in if the URL carries one, and loads the profile. */
export function init() {
  clientPromise ??= (async () => {
    if (!window.supabase?.createClient) await loadScript(new URL('../vendor/supabase/supabase.js', import.meta.url).href);
    client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      db: { schema: SUPABASE_SCHEMA },
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    const { data } = await client.auth.getSession();
    session = data.session;
    // Remove ?code=... (PKCE) or an auth error from the address bar, keeping the hash route.
    const url = new URL(location.href);
    let authError = null;
    if (url.searchParams.has('code') || url.searchParams.has('error_description') || url.searchParams.has('error')) {
      authError = url.searchParams.get('error_description');
      ['code', 'error', 'error_code', 'error_description'].forEach((k) => url.searchParams.delete(k));
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
    if (session) await loadProfile();
    client.auth.onAuthStateChange((event, s) => {
      if (event === 'PASSWORD_RECOVERY') setTimeout(() => { location.hash = '#/signin/new-password'; }, 0);
      const changed = (s?.user?.id || null) !== (session?.user?.id || null);
      session = s;
      if (!changed) return;
      // Defer: supabase-js warns against awaiting its API inside this callback.
      setTimeout(async () => {
        profile = null;
        if (session) await loadProfile();
        authListeners.forEach((fn) => fn(getUser()));
      }, 0);
    });
    return { authError };
  })();
  return clientPromise;
}

async function loadProfile() {
  const { data, error } = await client.rpc('ensure_profile');
  if (error) { console.warn('Could not load profile', error); profile = null; return null; }
  profile = Array.isArray(data) ? data[0] : data;
  return profile;
}

/** { id, email, profile } for the signed-in user, or null. */
export function getUser() {
  if (!session?.user) return null;
  return { id: session.user.id, email: session.user.email, profile };
}
export const onAuthChange = (fn) => { authListeners.add(fn); return () => authListeners.delete(fn); };

export async function signIn(email, redirectTo) {
  await init();
  const { error } = await client.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo, shouldCreateUser: true } });
  if (error) throw error;
}

/** Email + password sign-in. Accounts are shared with any other app in the same Supabase project. */
export async function signInWithPassword(email, password) {
  await init();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  await loadProfile();
}

/** Creates an account. Returns { needsConfirm } when the project requires email confirmation. */
export async function signUp(email, password, redirectTo) {
  await init();
  const { data, error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
  if (error) throw error;
  if (data.session) { await loadProfile(); return { needsConfirm: false }; }
  return { needsConfirm: true };
}

export async function sendPasswordReset(email, redirectTo) {
  await init();
  const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) throw error;
}

export async function updatePassword(password) {
  await init();
  const { error } = await client.auth.updateUser({ password });
  if (error) throw error;
}

export async function signOut() {
  await init();
  await client.auth.signOut();
}

// ------------------------------------------------------------------ profiles
export async function getMyProfile() {
  await init();
  if (!session) return null;
  return profile || loadProfile();
}

export async function updateProfile({ handle, display_name, bio }) {
  await init();
  const { data, error } = await client.from('profiles')
    .update({ handle, display_name, bio })
    .eq('id', session.user.id)
    .select()
    .single();
  if (error) {
    if (error.code === '23505') throw new Error('That handle is taken. Try another one.');
    if (error.code === '23514') throw new Error('Handles use 3 to 30 lowercase letters, numbers or underscores.');
    throw error;
  }
  profile = data;
  authListeners.forEach((fn) => fn(getUser()));
  return data;
}

export async function getProfileByHandle(handle) {
  await init();
  const { data, error } = await client.from('profiles').select('*').eq('handle', String(handle).toLowerCase()).maybeSingle();
  if (error) throw error;
  return data;
}

// ------------------------------------------------------------------ publications
export const publicUrl = (path) => (path ? `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}` : '');

const PUB_COLUMNS = 'id, owner, kind, title, description, category, page_count, cover_path, original_path, allow_download, allow_share, status, views, created_at, updated_at, profiles(handle, display_name)';

function normalize(row) {
  const prof = row.profiles || {};
  const originalName = row.original_path ? row.original_path.split('/').pop() : '';
  const safeTitle = (row.title || 'publication').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'publication';
  const fileName = originalName ? `${safeTitle}.${originalName.split('.').pop()}` : '';
  return {
    id: row.id,
    source: 'cloud',
    format: 'media',
    kind: row.kind,
    owner: row.owner,
    title: row.title,
    description: row.description || '',
    category: row.category || 'Other',
    publisher: prof.display_name || prof.handle || 'Independent',
    publisherHandle: prof.handle || '',
    date: row.created_at,
    pages: row.page_count,
    allowDownload: row.allow_download && !!row.original_path,
    allowShare: row.allow_share,
    allowDownloadSetting: row.allow_download,
    hasOriginal: !!row.original_path,
    status: row.status,
    views: Number(row.views) || 0,
    coverUrl: publicUrl(row.cover_path),
    fileName,
    downloadUrl: row.original_path ? `${publicUrl(row.original_path)}?download=${encodeURIComponent(fileName)}` : '',
  };
}

/** Builds a prefix tsquery ('pott:* & mug:*') from free text, or '' if nothing usable. */
function toTsQuery(q) {
  const words = String(q || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return words.slice(0, 8).map((w) => `${w}:*`).join(' & ');
}

export async function listPubs({ q = '', category = '', owner = '', limit = 60 } = {}) {
  await init();
  let query = client.from('publications').select(PUB_COLUMNS)
    .eq('status', 'published')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (category && category !== 'All') query = query.eq('category', category);
  if (owner) query = query.eq('owner', owner);
  const ts = toTsQuery(q);
  if (ts) query = query.textSearch('search', ts, { config: 'simple' });
  const { data, error } = await query;
  if (error) throw error;
  return data.map(normalize);
}

export async function myPubs() {
  await init();
  if (!session) return [];
  const { data, error } = await client.from('publications').select(PUB_COLUMNS)
    .eq('owner', session.user.id)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map(normalize);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCloudId = (id) => UUID.test(id);

export async function getPub(id) {
  if (!isCloudId(id)) return null;
  await init();
  const { data, error } = await client.from('publications').select(PUB_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? normalize(data) : null;
}

export async function getPages(pub) {
  await init();
  const { data, error } = await client.from('pages')
    .select('idx, type, path, thumb_path, poster_path, width, height, duration_s')
    .eq('publication_id', pub.id)
    .order('idx');
  if (error) throw error;
  return data.map((p) => ({
    type: p.type, src: publicUrl(p.path), thumb: publicUrl(p.thumb_path), poster: publicUrl(p.poster_path),
    width: p.width, height: p.height, duration: p.duration_s,
  }));
}

export async function updatePub(id, fields) {
  await init();
  const row = {};
  if ('title' in fields) row.title = fields.title;
  if ('description' in fields) row.description = fields.description;
  if ('category' in fields) row.category = fields.category;
  if ('allowDownload' in fields) row.allow_download = fields.allowDownload;
  if ('allowShare' in fields) row.allow_share = fields.allowShare;
  const { data, error } = await client.from('publications').update(row).eq('id', id).select(PUB_COLUMNS).single();
  if (error) throw error;
  return normalize(data);
}

async function removeFolder(folder) {
  const bucket = client.storage.from(SUPABASE_BUCKET);
  for (let guard = 0; guard < 20; guard++) {
    const { data, error } = await bucket.list(folder, { limit: 1000 });
    if (error || !data?.length) return;
    const { error: rmErr } = await bucket.remove(data.map((f) => `${folder}/${f.name}`));
    if (rmErr) throw rmErr;
    if (data.length < 1000) return;
  }
}

export async function deletePub(pub) {
  await init();
  await removeFolder(`${pub.owner}/${pub.id}`);
  const { error } = await client.from('publications').delete().eq('id', pub.id);
  if (error) throw error;
}

/** Adds one view per browser session per publication. Returns the new count or null. */
export async function addView(id) {
  const key = `pw:viewed:${id}`;
  try { if (sessionStorage.getItem(key)) return null; sessionStorage.setItem(key, '1'); } catch { /* storage blocked */ }
  await init();
  const { data, error } = await client.rpc('increment_views', { pub_id: id });
  if (error) { console.warn('increment_views failed', error); return null; }
  return data;
}

// ------------------------------------------------------------------ publishing
/** Uploads one object with XHR so we get upload progress. */
function uploadObject(path, blob, contentType, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const url = `${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`;
    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', `Bearer ${session.access_token}`);
    xhr.setRequestHeader('apikey', SUPABASE_ANON_KEY);
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.setRequestHeader('cache-control', 'max-age=31536000');
    xhr.setRequestHeader('Content-Type', contentType || blob.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded, e.total);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) { onProgress?.(blob.size, blob.size); resolve(path); return; }
      let msg = `Upload failed (${xhr.status})`;
      try { const j = JSON.parse(xhr.responseText); msg = j.message || j.error || msg; } catch { /* not JSON */ }
      if (xhr.status === 413 || /maximum allowed size|too large/i.test(msg)) msg = 'A file is larger than the storage limit (50 MB on the Supabase free plan).';
      reject(new Error(msg));
    };
    xhr.onerror = () => reject(new Error('Network error while uploading.'));
    xhr.send(blob);
  });
}

/**
 * Publishes pages to Supabase. The row is created as a draft, files are uploaded, page rows
 * are inserted, then the row is set to published. On failure everything is cleaned up.
 *   meta:  { kind, title, description, category, allowDownload, allowShare }
 *   pages: from media.js; cover: Blob; original: { blob, mime, ext } | null
 *   onProgress({ index, loaded, total, overall }) where index is the page index or 'cover'/'original'
 */
export async function publish(meta, pages, cover, original, onProgress) {
  await init();
  if (!session) throw new Error('Sign in to publish.');
  await getMyProfile();
  const uid = session.user.id;
  const id = crypto.randomUUID();
  const folder = `${uid}/${id}`;
  const pad = (i) => String(i + 1).padStart(4, '0');

  // Plan every object up front so the overall bar can be weighted by bytes.
  const jobs = [];
  const add = (index, path, blob, mime) => { if (blob) jobs.push({ index, path: `${folder}/${path}`, blob, mime: mime || blob.type }); };
  add('cover', `cover.${extFor(cover)}`, cover);
  if (original) add('original', `original.${original.ext}`, original.blob, original.mime);
  pages.forEach((p, i) => {
    add(i, `p-${pad(i)}.${p.ext}`, p.blob, p.mime);
    if (p.thumb) add(i, `t-${pad(i)}.${extFor(p.thumb)}`, p.thumb);
    if (p.poster) add(i, `poster-${pad(i)}.${extFor(p.poster)}`, p.poster);
  });
  const totalBytes = jobs.reduce((s, j) => s + j.blob.size, 0) || 1;
  const perIndex = new Map();
  jobs.forEach((j) => { const e = perIndex.get(j.index) || { loaded: 0, total: 0 }; e.total += j.blob.size; perIndex.set(j.index, e); });
  const doneBytes = new Map();
  const report = (job, loaded) => {
    doneBytes.set(job, loaded);
    let idxLoaded = 0;
    jobs.forEach((j) => { if (j.index === job.index) idxLoaded += doneBytes.get(j) || 0; });
    const overall = [...doneBytes.values()].reduce((s, v) => s + v, 0) / totalBytes;
    onProgress?.({ index: job.index, loaded: idxLoaded, total: perIndex.get(job.index).total, overall });
  };

  const pathOf = (index, prefix) => jobs.find((j) => j.index === index && j.path.split('/').pop().startsWith(prefix))?.path || null;
  let created = false;
  try {
    const { error: insErr } = await client.from('publications').insert({
      id, owner: uid, kind: meta.kind, title: meta.title, description: meta.description, category: meta.category,
      page_count: pages.length, allow_download: meta.allowDownload, allow_share: meta.allowShare, status: 'draft',
    });
    if (insErr) throw insErr;
    created = true;

    // Upload up to three objects at a time.
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        await uploadObject(job.path, job.blob, job.mime, (loaded) => report(job, loaded));
      }
    };
    await Promise.all([worker(), worker(), worker()]);

    const rows = pages.map((p, i) => ({
      publication_id: id, idx: i, type: p.type,
      path: pathOf(i, 'p-'), thumb_path: pathOf(i, 't-'), poster_path: pathOf(i, 'poster-'),
      width: p.width ? Math.round(p.width) : null, height: p.height ? Math.round(p.height) : null,
      duration_s: Number.isFinite(p.duration) ? p.duration : null,
    }));
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await client.from('pages').insert(rows.slice(i, i + 200));
      if (error) throw error;
    }
    const { error: upErr } = await client.from('publications').update({
      cover_path: pathOf('cover', 'cover'), original_path: pathOf('original', 'original'), status: 'published',
    }).eq('id', id);
    if (upErr) throw upErr;
    return id;
  } catch (err) {
    try { await removeFolder(folder); } catch (e) { console.warn('Cleanup of uploaded files failed', e); }
    if (created) {
      try { await client.from('publications').delete().eq('id', id); } catch (e) { console.warn('Cleanup of draft failed', e); }
    }
    throw err;
  }
}
