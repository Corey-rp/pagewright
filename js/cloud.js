// Cloud data layer (Supabase). Loaded only when js/config.js has a URL and anon key.
// Mirrors the shape of store.js where it can: publications come back as the same plain objects
// the views already use ({ id, title, coverUrl, pages, ... }) with source 'cloud'.
import { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SCHEMA, SUPABASE_BUCKET, STORAGE_URL, SERVER_MAX_FILE_MB, PLAN_FILE_MB } from './config.js';
import { uploadInPieces, uploadWhole, stopped, PIECE } from './bigupload.js';
import { extFor, makeCover } from './media.js';
import { openPdf } from './pdf.js';
import { readPage, pageHeadings, placeLinks, splitRunTogether } from './pdftext.js';
import { brokenPdfs, planSwap } from './bookpdf.js';
import { toast } from './ui.js';

let client = null;
let clientPromise = null;
let session = null;
let profile = null;
let rolesCache = null; // promise of the signed-in user's teams (see myTeamRoles)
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
    // Listen for a reset link now: Supabase signals it while it starts up, before getSession() returns.
    client.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') setTimeout(() => { location.hash = '#/signin/new-password'; }, 0);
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
      const changed = (s?.user?.id || null) !== (session?.user?.id || null);
      session = s;
      if (!changed) return;
      // Defer: supabase-js warns against awaiting its API inside this callback.
      setTimeout(async () => {
        profile = null;
        rolesCache = null;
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
  await applyPendingUsername();
  return profile;
}

export const HANDLE_RE = /^[a-z0-9_]{3,30}$/;
export const RANDOM_HANDLE_RE = /^reader_[0-9a-f]{8}$/;
const usernameTried = new Set();

/**
 * New accounts get a random handle from ensure_profile(). If the user chose a username at
 * sign-up (stored in user_metadata.username), claim it once the profile exists.
 */
async function applyPendingUsername() {
  const wanted = String(session?.user?.user_metadata?.username || '').toLowerCase();
  if (!profile || !RANDOM_HANDLE_RE.test(profile.handle) || !HANDLE_RE.test(wanted)) return;
  if (usernameTried.has(session.user.id)) return;
  usernameTried.add(session.user.id);
  try {
    await updateProfile({
      handle: wanted,
      display_name: !profile.display_name || profile.display_name === 'Reader' ? wanted : profile.display_name,
      bio: profile.bio || '',
    });
  } catch (err) {
    if (/taken/i.test(err?.message || '')) {
      toast('That username was taken, pick another in Settings');
      // Forget the wanted name so the toast doesn't come back on every page load.
      client.auth.updateUser({ data: { username: null } }).catch(() => {});
    } else console.warn('Could not set the chosen username', err);
  }
}

/** True when nobody has `handle` (or it is `mine`). Anyone can read profiles. */
export async function isHandleAvailable(handle, mine = '') {
  await init();
  const h = String(handle || '').toLowerCase();
  if (!HANDLE_RE.test(h)) return false;
  if (mine && h === mine) return true;
  const { data, error } = await client.from('profiles').select('id').eq('handle', h).limit(1);
  if (error) throw error;
  return !data.length;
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
export async function signUp(email, password, redirectTo, username = '') {
  await init();
  const options = { emailRedirectTo: redirectTo };
  if (username) options.data = { username: String(username).toLowerCase() };
  const { data, error } = await client.auth.signUp({ email, password, options });
  if (error) throw error;
  // For an address that already has a confirmed account, Supabase sends no email and answers
  // with a stand-in user that has no identities.
  if (!data.session && data.user?.identities?.length === 0) throw Object.assign(new Error('User already registered'), { code: 'user_already_exists' });
  if (data.session) { await loadProfile(); return { needsConfirm: false }; }
  return { needsConfirm: true };
}

/** Sends the confirmation email again. Supabase allows one a minute per address. */
export async function resendConfirmation(email, redirectTo) {
  await init();
  const { error } = await client.auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirectTo } });
  if (error) throw error;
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

/** The profile as it is now: the plan can change in another tab. Null when it cannot be read; the known one is kept. */
export async function reloadProfile() {
  await init();
  if (!session) return null;
  const known = profile;
  const fresh = await loadProfile().catch(() => null);
  if (!fresh) profile = known;
  return fresh;
}

export async function updateProfile({ handle, display_name, bio, socials }) {
  await init();
  if (socials?.website && socials.website !== profile?.socials?.website) await refuseBad(socials.website);
  const row = { handle };
  if (display_name !== undefined) row.display_name = display_name;
  if (bio !== undefined) row.bio = bio;
  if (socials !== undefined) row.socials = socials;
  const { data, error } = await profileSelect((cols) => client.from('profiles')
    .update(row)
    .eq('id', session.user.id)
    .select(cols)
    .single());
  if (error) {
    if (error.code === '23505') throw new Error('That username is taken. Try another one.');
    if (error.hint === 'pagewright_link') throw new Error(BAD_LINK);
    if (error.code === '23514' && /socials/.test(error.message || '')) throw new Error('Too many or too long social links.');
    if (error.code === '23514') throw new Error('Usernames use 3 to 30 lowercase letters, numbers or underscores.');
    if (socials !== undefined && missingColumn(error, /socials/)) throw new Error('Social links need the 0003_socials.sql database update. See SETUP-SUPABASE.md.');
    throw error;
  }
  profile = { ...profile, ...data }; // keeps plan, which only ensure_profile() returns
  authListeners.forEach((fn) => fn(getUser()));
  return profile;
}

// Profiles are read column by column: after 0006 the plan column is private to its owner.
// Without 0003, socials does not exist yet.
const PROFILE_COLS = 'id, handle, display_name, bio, created_at, socials';
async function profileSelect(build) {
  const res = await build(PROFILE_COLS);
  if (missingColumn(res.error, /socials/)) return build(PROFILE_COLS.replace(', socials', ''));
  return res;
}

export async function getProfileByHandle(handle) {
  await init();
  const { data, error } = await profileSelect((cols) => client.from('profiles').select(cols).eq('handle', String(handle).toLowerCase()).maybeSingle());
  if (error) throw error;
  return data;
}

// ------------------------------------------------------------------ publications
export const publicUrl = (path) => (path ? `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}` : '');

const PUB_BASE = 'id, owner, kind, title, description, category, page_count, cover_path, original_path, allow_download, allow_share, status, views, created_at, updated_at, profiles!publications_owner_fkey(handle, display_name)';
// visibility comes from 0006_visibility.sql; until it has run, everything is public.
let visReady = true;
// price_cents, currency and preview_pages come from 0011_sales.sql.
let salesReady = true;
const SALE_COLS = ', price_cents, currency, preview_pages';
// team_id, created_by and the team's name come from 0017_teams.sql.
let teamsReady = true;
const TEAM_COLS = ', team_id, created_by, teams(handle, name)';
const pubCols = () => (visReady ? `${PUB_BASE}, visibility` : PUB_BASE) + (salesReady ? SALE_COLS : '') + (teamsReady ? TEAM_COLS : '');
/** Whether this database has the Team tables and functions (0017_teams.sql has run). */
export const canTeams = () => teamsReady;
/** Whether this database supports selling publications (0011_sales.sql has run). */
export const canSell = () => salesReady;
/** Runs build(columns); retries without columns of migrations that have not run (0006, 0011). */
async function pubQuery(build) {
  let res = await build(pubCols());
  if (salesReady && missingColumn(res.error, /price_cents|preview_pages|currency/)) {
    salesReady = false;
    res = await build(pubCols());
  }
  if (visReady && missingColumn(res.error, /visibility/)) {
    visReady = false;
    console.warn('Unlisted and private publications are off until supabase/migrations/0006_visibility.sql is run.');
    res = await build(pubCols());
  }
  if (teamsReady && missingColumn(res.error, /team_id|created_by|teams|relationship/)) {
    teamsReady = false;
    console.warn('Teams are off until supabase/migrations/0017_teams.sql is run.');
    res = await build(pubCols());
  }
  return res;
}
/** Whether this database supports unlisted and private publications. */
export const canSetVisibility = () => visReady;

// Private publications keep their files in this locked bucket and show them through signed
// links that last a few hours (long enough to read a book or watch its videos).
const PRIVATE_BUCKET = 'pagewright-private';
const SIGN_SECONDS = 6 * 3600;
const lockedVisibility = (v) => v === 'private' || v === 'password';
const bucketFor = (visibility) => (lockedVisibility(visibility) ? PRIVATE_BUCKET : SUPABASE_BUCKET);
// Private books, books with a password and books for sale keep their files in the locked bucket.
const isLocked = (pub) => lockedVisibility(pub.visibility) || pub.price != null;
const bucketOf = (pub) => (isLocked(pub) ? PRIVATE_BUCKET : SUPABASE_BUCKET);

/**
 * Map of path -> signed URL in the private bucket, for the files the caller may open. `pubId` names
 * the book when this browser may hold its key (see 0020); supabase-js cannot add headers per call.
 */
async function signPaths(paths, pubId = '') {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return new Map();
  const key = bookKey(pubId);
  if (key) {
    const { data: { session: s } } = await client.auth.getSession();
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${PRIVATE_BUCKET}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${s?.access_token || SUPABASE_ANON_KEY}`, 'x-pw-pub': pubId, 'x-pw-key': key },
      body: JSON.stringify({ expiresIn: SIGN_SECONDS, paths: list }),
    });
    if (!res.ok) throw new Error(`The files could not be opened (${res.status}).`);
    const out = await res.json();
    return new Map(out.filter((d) => d.signedURL && !d.error).map((d) => [d.path, `${SUPABASE_URL}/storage/v1${d.signedURL}`]));
  }
  const { data, error } = await client.storage.from(PRIVATE_BUCKET).createSignedUrls(list, SIGN_SECONDS);
  if (error) throw error;
  return new Map((data || []).filter((d) => d.signedUrl && !d.error).map((d) => [d.path, d.signedUrl]));
}

/** Fills cover and download links of private publications with signed links. */
async function withPrivateUrls(pubs) {
  // Covers of books for sale are signed for everyone; files the visitor may not open are left out.
  // Lists only hold locked books of the caller's own or their team; a reader's key opens one book.
  const only = pubs.length === 1 ? pubs[0].id : '';
  const priv = pubs.filter((p) => (lockedVisibility(p.visibility) && (session || only)) || p.price != null);
  if (!priv.length) return pubs;
  try {
    const urls = await signPaths(priv.flatMap((p) => [p.coverPath, p.price == null || p.purchased || p.owner === session?.user.id ? p.originalPath : '']), only);
    priv.forEach((p) => {
      p.coverUrl = urls.get(p.coverPath) || '';
      const orig = urls.get(p.originalPath);
      p.downloadUrl = orig ? `${orig}&download=${encodeURIComponent(p.fileName)}` : '';
    });
  } catch (err) {
    console.warn('Could not sign private files', err);
  }
  return pubs;
}

// ---- password-protected books (0020_book_passwords.sql)
// Unlocking a book gives this browser its key, kept here until the publisher changes the password.
const KEYS_KEY = 'pw:keys';
const memoryKeys = {}; // when storage is blocked, a key lasts until the page is reloaded
const readKeys = () => { try { return JSON.parse(localStorage.getItem(KEYS_KEY)) || {}; } catch { return {}; } };
const bookKey = (id) => { const k = id && (memoryKeys[id] || readKeys()[id]); return /^[0-9a-f]{64}$/.test(k || '') ? k : ''; };
function keepKey(id, key) {
  if (key) memoryKeys[id] = key; else delete memoryKeys[id];
  const all = readKeys();
  if (key) all[id] = key; else delete all[id];
  try { if (Object.keys(all).length) localStorage.setItem(KEYS_KEY, JSON.stringify(all)); else localStorage.removeItem(KEYS_KEY); } catch { /* storage blocked */ }
}
const LOCK_SETUP = 'Password-protected publications need the 0020_book_passwords.sql database update. See SETUP-SUPABASE.md.';
let locksReady = null; // whether 0020 has run, once asked
/** Whether this database supports password-protected books. Asked once. */
export async function canPassword() {
  await init();
  if (locksReady === null && visReady) await lockedBook('00000000-0000-0000-0000-000000000000').catch(() => {});
  return locksReady === true;
}
/** { title, publisher } when `id` is a book waiting for its password, else null. */
export async function lockedBook(id) {
  await init();
  if (!isCloudId(id) || locksReady === false) return null;
  const { data, error } = await client.rpc('locked_book', { pub_id: id });
  if (teamRpcMissing(error)) { locksReady = false; return null; }
  if (error) throw error;
  locksReady = true;
  return data || null;
}
/** Tries a password. Resolves to { ok } or { ok: false, wait } (minutes to wait, or null). */
export async function unlockBook(id, password) {
  await init();
  const { data, error } = await client.rpc('unlock_book', { pub_id: id, password });
  if (error) throw error;
  if (data?.ok) keepKey(id, data.key);
  return { ok: !!data?.ok, wait: data?.wait ?? null };
}
async function setBookPassword(id, password) {
  const { error } = await client.rpc('set_book_password', { pub_id: id, new_password: password });
  if (teamRpcMissing(error)) throw new Error(LOCK_SETUP);
  if (error) throw new Error(error.message);
  keepKey(id, ''); // the publisher opens it by being signed in
}

/** Unlisted books only open when the request names them (0006), books with a password when it also has their key (0020). */
const forPub = (query, id) => {
  if (!isCloudId(id)) return query;
  const named = query.setHeader('x-pw-pub', id);
  return bookKey(id) ? named.setHeader('x-pw-key', bookKey(id)) : named;
};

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
    teamId: row.team_id || null,
    teamName: row.teams?.name || '',
    teamHandle: row.teams?.handle || '',
    createdBy: row.created_by || null,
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
    visibility: row.visibility || 'public',
    views: Number(row.views) || 0,
    coverPath: row.cover_path || '',
    originalPath: row.original_path || '',
    // Private files are signed later by withPrivateUrls().
    price: row.price_cents ?? null,
    currency: row.currency || 'usd',
    previewPages: row.preview_pages ?? 3,
    purchased: false,
    coverUrl: lockedVisibility(row.visibility) || row.price_cents != null ? '' : publicUrl(row.cover_path),
    fileName,
    downloadUrl: row.original_path && !lockedVisibility(row.visibility) && row.price_cents == null ? `${publicUrl(row.original_path)}?download=${encodeURIComponent(fileName)}` : '',
  };
}

/** Builds a prefix tsquery ('pott:* & mug:*') from free text, or '' if nothing usable. */
function toTsQuery(q) {
  const words = String(q || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return words.slice(0, 8).map((w) => `${w}:*`).join(' & ');
}

export async function listPubs({ q = '', category = '', owner = '', limit = 60 } = {}) {
  await init();
  const ts = toTsQuery(q);
  const { data, error } = await pubQuery((cols) => {
    let query = client.from('publications').select(cols)
      .eq('status', 'published')
      .order('created_at', { ascending: false })
      .limit(limit);
    // Only public ones are listed (the policies hide private ones; this also leaves out
    // unlisted ones the owner can see in their own listings).
    if (visReady) query = query.eq('visibility', 'public');
    if (category && category !== 'All') query = query.eq('category', category);
    // A person's profile lists their own books; the books they run for a team are on the team page.
    if (owner) { query = query.eq('owner', owner); if (teamsReady) query = query.is('team_id', null); }
    if (ts) query = query.textSearch('search', ts, { config: 'simple' });
    return query;
  });
  if (error) throw error;
  // Covers of books for sale sit in the locked bucket and are signed.
  return withPrivateUrls(data.map(normalize));
}

/** How many published publications the signed-in account owns: what the Free limit counts (0025). */
export async function myBookCount() {
  await init();
  if (!session) return 0;
  const { count, error } = await client.from('publications').select('id', { count: 'exact' })
    .eq('owner', session.user.id).eq('status', 'published').limit(1);
  if (error) throw error;
  return count || 0;
}

/** The signed-in user's books: their personal ones, or (teamId) the books of a team they belong to. */
export async function myPubs(teamId = null) {
  await init();
  if (!session) return [];
  if (!teamId) await myTeamRoles();
  const { data, error } = await pubQuery((cols) => {
    let query = client.from('publications').select(cols).order('created_at', { ascending: false });
    if (teamId && teamsReady) return query.eq('team_id', teamId);
    query = query.eq('owner', session.user.id);
    if (!teamsReady) return query;
    // Books of a paused team (the owner is off the Team plan) stay the owner's to see and edit.
    const paused = rolesData.filter((r) => !r.active && r.role === 'owner').map((r) => r.team_id).filter((id) => UUID.test(id));
    return paused.length ? query.or(`team_id.is.null,team_id.in.(${paused.join(',')})`) : query.is('team_id', null);
  });
  if (error) throw error;
  return withPrivateUrls(data.map(normalize));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCloudId = (id) => UUID.test(id);

export async function getPub(id) {
  if (!isCloudId(id)) return null;
  await init();
  const { data, error } = await pubQuery((cols) => forPub(client.from('publications').select(cols).eq('id', id), id).maybeSingle());
  if (error) throw error;
  if (!data) { if (bookKey(id)) keepKey(id, ''); return null; } // the password was changed
  const pub = normalize(data);
  if (pub.price != null) {
    const mine = session?.user.id === pub.owner;
    pub.purchased = !mine && await hasPurchased(pub.id);
    // Downloads of a book for sale are for buyers and the publisher only.
    if (!mine && !pub.purchased) { pub.allowDownload = false; pub.allowDownloadSetting = false; }
  }
  return (await withPrivateUrls([pub]))[0];
}

const PAGE_COLUMNS = 'idx, type, path, thumb_path, poster_path, width, height, duration_s';
const ORIGINAL_COLUMNS = 'original_path, original_page, original_width, original_height';
const EMBED_COLUMNS = 'embed_provider, embed_id, embed_url';
const ORIGINAL_RE = /original_(path|page|width|height)/;
const EMBED_RE = /embed_(provider|id|url)/;
// "column does not exist" (Postgres) or "not in the schema cache" (PostgREST) for a column
// matching `re`: that migration (0002 originals, 0003 embeds/socials) has not been run yet.
const missingColumn = (e, re) => !!e && re.test(e.message || '') && (e.code === '42703' || e.code === 'PGRST204' || /does not exist|schema cache/i.test(e.message || ''));

export async function getPages(pub) {
  await init();
  const run = (cols) => forPub(client.from('pages').select(cols).eq('publication_id', pub.id), pub.id).order('idx');
  let cols = [PAGE_COLUMNS, ORIGINAL_COLUMNS, EMBED_COLUMNS, 'links'];
  let { data, error } = await run(cols.join(', '));
  if (missingColumn(error, /links/)) { cols = cols.filter((c) => c !== 'links'); ({ data, error } = await run(cols.join(', '))); }
  // Older databases: drop the columns of migrations that have not been run.
  if (missingColumn(error, EMBED_RE)) { cols = cols.filter((c) => c !== EMBED_COLUMNS); ({ data, error } = await run(cols.join(', '))); }
  if (missingColumn(error, ORIGINAL_RE)) { cols = cols.filter((c) => c !== ORIGINAL_COLUMNS); ({ data, error } = await run(cols.join(', '))); }
  if (error) throw error;
  // A book for sale shows its preview pages, then a page asking to buy the rest.
  let paywall = null;
  if (pub.price != null && session?.user.id !== pub.owner && !pub.purchased) {
    // Pages are counted by position: idx is a sort key (600000, 600001, ...), not a page number.
    // At least one page stays behind the paywall, as in the database's own check.
    const preview = Math.max(0, Math.min(pub.previewPages ?? 3, data.length - 1));
    const first = data.find((p) => p.width && p.height);
    paywall = { type: 'paywall', total: data.length, preview, price: pub.price, currency: pub.currency, width: first?.width, height: first?.height, src: '', thumb: '', poster: '', original: null, links: [] };
    data = data.slice(0, preview);
  }
  // Private books and books for sale: every file is signed in one request.
  let url = publicUrl;
  if (isLocked(pub)) {
    const urls = await signPaths(data.flatMap((p) => [p.path, p.thumb_path, p.poster_path, p.original_path]), pub.id);
    url = (path) => (path ? urls.get(path) || '' : '');
  }
  const out = data.map((p) => {
    if (p.type === 'embed') {
      return { type: 'embed', embed: { provider: p.embed_provider, id: p.embed_id, url: p.embed_url }, src: '', thumb: '', poster: '', width: null, height: null, original: null };
    }
    const isPdf = !!p.original_path && (p.original_page !== null && p.original_page !== undefined || /\.pdf$/i.test(p.original_path));
    return {
      type: p.type, src: url(p.path), thumb: url(p.thumb_path), poster: url(p.poster_path),
      width: p.width, height: p.height, duration: p.duration_s,
      links: p.type === 'image' && Array.isArray(p.links) ? p.links : [],
      path: p.type === 'image' ? p.path : '',
      original: p.original_path && url(p.original_path) ? {
        src: url(p.original_path), page: isPdf ? (p.original_page ?? 0) : null,
        width: p.original_width, height: p.original_height, isPdf,
      } : null,
    };
  });
  if (paywall) out.push(paywall);
  return out;
}

export async function updatePub(id, fields) {
  await init();
  const row = {};
  if ('title' in fields) row.title = fields.title;
  if ('description' in fields) row.description = fields.description;
  if ('category' in fields) row.category = fields.category;
  if ('allowDownload' in fields) row.allow_download = fields.allowDownload;
  if ('allowShare' in fields) row.allow_share = fields.allowShare;
  const { data, error } = await pubQuery((cols) => client.from('publications').update(row).eq('id', id).select(cols).single());
  if (error) throw error;
  return (await withPrivateUrls([normalize(data)]))[0];
}

/**
 * Makes a publication public, unlisted, password-protected (with `password`) or private, then moves its files to the matching bucket
 * (private files live in the locked bucket). Safe to call again if a move was interrupted:
 * it only moves what is still in the wrong bucket.
 */
export async function setVisibility(pub, visibility, password = '') {
  await init();
  if (!['public', 'unlisted', 'password', 'private'].includes(visibility)) throw new Error('Unknown visibility.');
  if (!(await mayEdit(pub))) throw new Error('Only the publisher or a team editor can change who can see this.');
  if (!visReady) throw new Error('Unlisted and private publications need the 0006_visibility.sql database update. See SETUP-SUPABASE.md.');
  if (pub.price != null && visibility !== 'public') throw new Error('Publications for sale must be public. Make it free first under Dashboard, Sales.');
  // A team book follows the team owner's plan (the database checks it).
  const plan = pub.teamId ? 'team' : (await getMyProfile())?.plan;
  if (visibility === 'unlisted' && !['starter', 'pro', 'team'].includes(plan)) throw new Error('Unlisted publications come with the Starter plan.');
  if (visibility === 'private' && !['pro', 'team'].includes(plan)) throw new Error('Private publications come with the Pro plan.');
  if (visibility === 'password') {
    if (password) await setBookPassword(pub.id, password);
    else if (pub.visibility !== 'password') throw new Error('Choose a password first.');
    if (pub.visibility === 'password') { await moveFiles(pub.owner, pub.id, true); return pub; } // only the password changed
  }
  // Files move first, the row changes after. A book is never marked private while its files
  // are still public, and if the move stops halfway the row keeps its old value, so choosing
  // the same option again (even after a reload) finishes the move.
  try { await moveFiles(pub.owner, pub.id, lockedVisibility(visibility)); } catch (err) {
    // A locked book must not stay half open: lock what was already moved out.
    if (isLocked(pub)) await moveFiles(pub.owner, pub.id, true).catch((e) => console.warn('Could not move files back', e));
    throw err;
  }
  const { data, error } = await pubQuery((cols) => client.from('publications').update({ visibility }).eq('id', pub.id).select(cols).single());
  if (error) {
    // Put the files back where the unchanged row expects them.
    await moveFiles(pub.owner, pub.id, isLocked(pub)).catch((e) => console.warn('Could not move files back', e));
    if (/plan/i.test(error.message || '') && error.hint === 'pagewright_plan') throw new Error(error.message);
    throw error;
  }
  return (await withPrivateUrls([normalize(data)]))[0];
}

/** Finishes a file move that was interrupted: puts files where the current setting needs them. */
export async function repairFiles(pub) {
  await init();
  if (!visReady || !session || !(await mayEdit(pub))) return;
  await moveFiles(pub.owner, pub.id, isLocked(pub));
}

/** Moves every file of a publication into the locked bucket (locked) or the public one. */
async function moveFiles(owner, id, locked) {
  const to = locked ? PRIVATE_BUCKET : SUPABASE_BUCKET;
  const from = to === PRIVATE_BUCKET ? SUPABASE_BUCKET : PRIVATE_BUCKET;
  const folder = `${owner}/${id}`;
  const src = client.storage.from(from);
  for (let guard = 0; guard < 50; guard++) {
    const { data, error } = await src.list(folder, { limit: 100 });
    if (error) throw error;
    const files = (data || []).filter((f) => f.id); // entries without an id are folders
    if (!files.length) return;
    const failed = [];
    for (const f of files) {
      const path = `${folder}/${f.name}`;
      const { error: mvErr } = await src.move(path, path, { destinationBucket: to });
      if (mvErr) failed.push(mvErr.message || f.name);
    }
    if (failed.length) {
      throw new Error(`${failed.length} file${failed.length === 1 ? '' : 's'} could not be moved (${failed[0]}), so who can see it was not changed. Save again to finish.`);
    }
  }
}

// ------------------------------------------------------------------ comments (0004_comments.sql)
// "relation does not exist" / "not in the schema cache": the comments migration has not run.
const missingTable = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|schema cache/i.test(e.message || ''));
const COMMENT_BASE = 'id, body, page, created_at, author, profiles(handle, display_name)';
const PIN_COLS = /comments\.[xy]\b|column "?[xy]"?|'[xy]' column/i;
const PIN_SETUP = 'Pinned comments are not set up yet (run 0005_comment_pins.sql).';
let pinsReady = true; // false once we learn 0005_comment_pins.sql has not run
const commentColumns = () => (pinsReady ? `${COMMENT_BASE}, x, y` : COMMENT_BASE);
const normComment = (c) => ({
  id: c.id, body: c.body, page: c.page, date: c.created_at, author: c.author,
  name: c.profiles?.display_name || c.profiles?.handle || 'Reader', handle: c.profiles?.handle || '',
  x: c.x ?? null, y: c.y ?? null,
});

/** Whether comments can be pinned to a spot on a page (0005_comment_pins.sql has run). */
export const canPin = () => pinsReady;

/**
 * Comments of a publication, oldest first, plus whether new ones are allowed.
 * Resolves to null when comments are not set up in this database (migration 0004 not run).
 */
export async function getComments(pubId) {
  await init();
  const list = () => forPub(client.from('comments').select(commentColumns()).eq('publication_id', pubId), pubId).order('created_at').limit(500);
  let [{ data: rows, error }, { data: pub, error: pubErr }] = await Promise.all([
    list(),
    forPub(client.from('publications').select('allow_comments').eq('id', pubId), pubId).maybeSingle(),
  ]);
  if (pinsReady && missingColumn(error, PIN_COLS)) {
    pinsReady = false;
    console.warn('Pinned comments are off until supabase/migrations/0005_comment_pins.sql is run.');
    ({ data: rows, error } = await list());
  }
  if (missingTable(error) || missingColumn(pubErr, /allow_comments/)) return null;
  if (error) throw error;
  if (pubErr) throw pubErr;
  return { allowed: pub?.allow_comments !== false, items: rows.map(normComment) };
}

/** pin: { x, y } from 0 to 1 on the page image, or null. A pin needs a page. */
export async function addComment(pubId, body, page = null, pin = null) {
  await init();
  if (!session) throw new Error('Sign in to comment.');
  const text = String(body || '').trim();
  if (!text) throw new Error('Write something first.');
  if (text.length > 1000) throw new Error('Comments can be up to 1000 characters.');
  const row = { publication_id: pubId, body: text, page: Number.isInteger(page) && page > 0 ? page : null };
  const ok01 = (v) => Number.isFinite(v) && v >= 0 && v <= 1;
  if (pin && row.page && ok01(pin.x) && ok01(pin.y)) {
    if (!pinsReady) throw new Error(PIN_SETUP);
    row.x = Math.round(pin.x * 10000) / 10000;
    row.y = Math.round(pin.y * 10000) / 10000;
  }
  const { data, error } = await forPub(client.from('comments').insert(row).select(commentColumns()), pubId).single();
  if (error) {
    if (/row-level security/i.test(error.message || '')) throw new Error('Comments are turned off for this publication.');
    if (missingColumn(error, PIN_COLS)) { pinsReady = false; throw new Error(PIN_SETUP); }
    throw error;
  }
  return normComment(data);
}

export async function deleteComment(id) {
  await init();
  // .select() returns the deleted rows, so a delete that RLS silently blocked is reported.
  const { data, error } = await client.from('comments').delete().eq('id', id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('You can only delete your own comments, or comments on your publications.');
}

export async function setAllowComments(pubId, allowed) {
  await init();
  const { error } = await client.from('publications').update({ allow_comments: !!allowed }).eq('id', pubId);
  if (error) throw error;
}

async function removeFolder(folder, bucketName = SUPABASE_BUCKET) {
  const bucket = client.storage.from(bucketName);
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
  const folder = `${pub.owner}/${pub.id}`;
  // A team book deleted by someone other than its owner: the storage policies need the book's
  // row to exist (they look up its team), so the files go first and the row last. Team books
  // cannot be sold, so there are no buyers to protect. If the caller may not delete it, the
  // policies refuse both steps. (A database function could not delete the files at all.)
  if (pub.teamId && session?.user.id !== pub.owner) {
    await removeFolder(folder, SUPABASE_BUCKET);
    await removeFolder(folder, PRIVATE_BUCKET);
  }
  // Otherwise the row goes first: if it cannot be deleted (people bought it), the files stay untouched.
  const { data: gone, error } = await client.from('publications').delete().eq('id', pub.id).select('id');
  if (error) {
    if (error.code === '23503') throw new Error('People have bought this publication, so it cannot be deleted. You can make it free instead.');
    throw error;
  }
  // RLS hides rows it does not allow, so a delete that changed nothing is reported.
  if (!gone?.length) throw new Error('Only the team owner or the person who added this book can delete it.');
  await removeFolder(folder, bucketOf(pub));
  // Leftovers of an interrupted move can sit in the other bucket.
  await removeFolder(folder, isLocked(pub) ? SUPABASE_BUCKET : PRIVATE_BUCKET).catch(() => {});
}

/** Adds one view per browser session per publication. Returns the new count or null. */
/**
 * Sends a reading session (0008_stats.sql). Uses fetch with keepalive so it also works while
 * the page is closing. Fails quietly when the database has not had 0008 yet.
 */
let statsReady = true;
/** Sends one call that must survive the page being closed. Resolves to the HTTP status, or 0. */
async function beacon(fn, body) {
  await init();
  const token = session?.access_token || SUPABASE_ANON_KEY;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    keepalive: true,
    headers: {
      apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json', 'Content-Profile': SUPABASE_SCHEMA,
      ...(bookKey(body.pub_id) ? { 'x-pw-pub': body.pub_id, 'x-pw-key': bookKey(body.pub_id) } : {}),
    },
    body: JSON.stringify(body),
  }).catch(() => null);
  return res?.status || 0;
}
export async function recordReading(body) {
  if (statsReady && await beacon('record_reading', body) === 404) statsReady = false;
}
let clicksReady = true; // false once the database says 0021_link_clicks.sql has not run
export async function recordClick(body) {
  if (clicksReady && await beacon('record_click', body) === 404) clicksReady = false;
}
/** Link clicks of one publication: { clicked, links: [{ page, url, readers }] }, or null before 0021. */
export async function linkStats(pubId, days = 30) {
  await init();
  const { data, error } = await client.rpc('link_stats', { pub_id: pubId, days });
  if (error) {
    if (teamRpcMissing(error)) return null;
    throw error;
  }
  return data;
}

// ------------------------------------------------------------------ collections (0009)
const COLLECTION_COLS = 'id, owner, title, description, position, created_at, collection_items(publication_id, position)';
const collectionsMissing = (error) => error && (error.code === '42P01' || error.code === 'PGRST205' || /collections/.test(error.message || '') && /not find|does not exist/.test(error.message || ''));

/** A publisher's collections, each with its publication ids in order (only ones you may see). */
export async function listCollections(owner) {
  await init();
  const { data, error } = await client.from('collections').select(COLLECTION_COLS)
    .eq('owner', owner).order('position').order('created_at');
  if (collectionsMissing(error)) return null; // 0009 not run yet
  if (error) throw error;
  return data.map((c) => ({
    id: c.id, owner: c.owner, title: c.title, description: c.description || '',
    items: (c.collection_items || []).sort((a, b) => a.position - b.position).map((i) => i.publication_id),
  }));
}

const planError = (error) => (error?.hint === 'pagewright_plan' ? new Error(error.message) : error);

export async function createCollection({ title, description = '' }) {
  await init();
  const { data, error } = await client.from('collections')
    .insert({ title, description, position: Date.now() % 2147483647 }).select(COLLECTION_COLS).single();
  if (collectionsMissing(error)) throw new Error('Collections need the 0009_collections.sql database update. See SETUP-SUPABASE.md.');
  if (error) throw planError(error);
  return { id: data.id, owner: data.owner, title: data.title, description: data.description || '', items: [] };
}

export async function updateCollection(id, { title, description }) {
  await init();
  const { error } = await client.from('collections').update({ title, description }).eq('id', id);
  if (error) throw error;
}

export async function deleteCollection(id) {
  await init();
  const { error } = await client.from('collections').delete().eq('id', id);
  if (error) throw error;
}

/** Makes the collection hold exactly these publications, in this order. */
export async function setCollectionItems(id, pubIds) {
  await init();
  // One database call, so a failure never leaves the collection half saved.
  const { error } = await client.rpc('set_collection_items', { cid: id, pub_ids: [...new Set(pubIds)] });
  if (error) throw error;
}

// ------------------------------------------------------------------ link safety (0023, pw-links)
export const BAD_LINK = 'This website is blocked. It may be unsafe, according to Google or to a report we received, though such lists can be wrong. Check the address, or use another one.';
/** Whether readers are kept from a link with this verdict. */
export const isBlocked = (verdict) => verdict === 'bad' || verdict === 'blocked';
let checksReady = true; // false once we learn the pw-links function is not there
/**
 * Looks up web links. Resolves to a Map(url -> 'ok' | 'bad' (on Google's list) | 'blocked' (by us) |
 * 'unknown') and never fails: a link nobody could check is 'unknown'. `pub` or `owner` says where a reader found them.
 */
export async function checkLinks(urls, { pub = null, owner = null } = {}) {
  const web = [...new Set(urls)].filter((u) => /^https?:\/\//i.test(u || ''));
  const out = new Map(web.map((u) => [u, 'unknown']));
  await init();
  for (let i = 0; i < web.length && checksReady; i += 50) {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/pw-links`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY,
        ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
        ...(bookKey(pub) ? { 'x-pw-pub': pub, 'x-pw-key': bookKey(pub) } : {}),
      },
      body: JSON.stringify({ urls: web.slice(i, i + 50), pub, owner }),
      signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    if (res?.status === 404) checksReady = false;
    if (!res?.ok) break;
    const got = await res.json().catch(() => null);
    (got?.links || []).forEach((l) => { if (out.has(l.url) && ['ok', 'bad', 'blocked'].includes(l.state)) out.set(l.url, l.state); });
  }
  return out;
}
/** Refuses one link the publisher is about to save. */
async function refuseBad(url) {
  if (url && isBlocked((await checkLinks([url])).get(url))) throw new Error(BAD_LINK);
}
/** Takes blocked links out of the link lists of new pages, and says so. */
async function withoutBad(lists) {
  const seen = await checkLinks(lists.flat().map((a) => a.url));
  const bad = [...seen].filter(([, v]) => isBlocked(v)).length;
  if (!bad) return lists;
  toast(`${bad === 1 ? 'A link in your PDF was' : `${bad} links in your PDF were`} left out because ${bad === 1 ? 'it' : 'they'} may be unsafe.`);
  return lists.map((l) => l.filter((a) => !isBlocked(seen.get(a.url))));
}
/** A reader's report. Resolves to true when it was taken. */
export async function reportLink(url, why, { pub = null, owner = null } = {}) {
  await init();
  const { data, error } = await forPub(client.rpc('report_link', { link_url: url, why, pub_id: pub, owner_id: owner }), pub);
  return !error && data === true;
}

// ------------------------------------------------------------------ page links (0010)
/** Image pages of a publication with their link areas, for the link editor (owner only). */
export async function getLinkPages(pub) {
  await init();
  const { data, error } = await client.from('pages').select('id, idx, type, path, width, height, links')
    .eq('publication_id', pub.id).order('idx');
  if (missingColumn(error, /links/)) throw new Error('Clickable links need the 0010_page_links.sql database update. See SETUP-SUPABASE.md.');
  if (error) throw error;
  let url = publicUrl;
  if (isLocked(pub)) {
    const urls = await signPaths(data.map((p) => p.path));
    url = (path) => (path ? urls.get(path) || '' : '');
  }
  return data.map((p, i) => ({ id: p.id, page: i + 1, type: p.type, src: p.type === 'image' ? url(p.path) : '', width: p.width, height: p.height, links: Array.isArray(p.links) ? p.links : [] }));
}

export async function updatePageLinks(rowId, links) {
  await init();
  const { error } = await client.from('pages').update({ links }).eq('id', rowId);
  if (error?.hint === 'pagewright_link') throw new Error(BAD_LINK);
  if (error) throw planError(error);
}

// ------------------------------------------------------------------ page text and contents (0019)
let textReady = true; // false once we learn 0019_page_text.sql has not run
const TEXT_SETUP = 'Text and contents from PDFs need the 0019_page_text.sql database update. See SETUP-SUPABASE.md.';
const textMissing = (e) => !!e && /page_texts/.test(e.message || '') && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|schema cache/i.test(e.message || ''));

/**
 * What is stored for the pages of `pub`, as Map(image path -> { headings, hasText, body }). `body`
 * is only fetched when asked for. Pages the reader may not open are not in the map.
 */
export async function getPageTexts(pub, withBody = false) {
  await init();
  if (!textReady) return new Map();
  const { data, error } = await forPub(client.from('page_texts').select(`path, headings, has_text${withBody ? ', body' : ''}`).eq('publication_id', pub.id), pub.id);
  if (textMissing(error)) { textReady = false; return new Map(); }
  if (error) throw error;
  return new Map(data.map((r) => [r.path, { headings: Array.isArray(r.headings) ? r.headings : [], hasText: r.has_text, body: r.body || '' }]));
}

/** Saves [{ path, text, headings }] for pages that are already in the book. Empty ones are skipped. */
async function savePageTexts(pubId, list) {
  const rows = list.filter((x) => x.path && (x.text || x.headings?.length))
    .map((x) => ({ publication_id: pubId, path: x.path, body: x.text || '', headings: x.headings || [] }));
  for (let i = 0; textReady && i < rows.length; i += 25) {
    const { error } = await client.from('page_texts').upsert(rows.slice(i, i + 25), { onConflict: 'publication_id,path' });
    if (textMissing(error)) { textReady = false; console.warn(TEXT_SETUP); return; }
    if (error) throw error;
  }
}
/** For publishing and saving pages: the pages themselves are safe by now, so a failure here only warns. */
async function keepPageTexts(pubId, list) {
  try { await savePageTexts(pubId, list); } catch (err) {
    console.warn('Could not save the text of the pages', err);
    toast('The pages are saved, but their text could not be. Try "Bring in from the PDF" under Edit pages.');
  }
}

/** The plan that decides what the pages of a book may hold: its team's, or the publisher's own. */
const planFor = (teamId) => (teamId ? 'team' : profile?.plan || 'free');

/**
 * Reads the kept original PDFs of a published book again and saves their text, contents and links.
 * Links are only added to pages that have none, so links drawn by hand stay. Resolves to
 * { pages, text, headings, links, linksNeedPlan }.
 */
export async function importFromPdf(pub, onProgress) {
  await init();
  if (!session || !(await mayEdit(pub))) throw new Error('Only the publisher or a team editor can do this.');
  await getPageTexts(pub);
  if (!textReady) throw new Error(TEXT_SETUP);
  const { data: rows, error } = await client.from('pages').select('id, idx, type, path, links, original_path, original_page').eq('publication_id', pub.id).order('idx');
  if (error) throw error;
  const fromPdf = (r) => r.type === 'image' && r.original_path && Number.isInteger(r.original_page);
  const docs = [...new Set(rows.filter(fromPdf).map((r) => r.original_path))];
  if (!docs.length) throw new Error('The original PDF of this publication was not kept.');
  const urls = isLocked(pub) ? await signPaths(docs) : null;
  const read = new Map(); // row id -> { text, links, headings }
  const total = rows.filter(fromPdf).length;
  for (const path of docs) {
    const res = await fetch(urls ? urls.get(path) : publicUrl(path));
    if (!res.ok) throw new Error(`The original PDF could not be opened (${res.status}).`);
    const { pdf, task } = await openPdf({ data: new Uint8Array(await res.arrayBuffer()) });
    try {
      const headings = await pageHeadings(pdf);
      for (const r of rows.filter((x) => fromPdf(x) && x.original_path === path && x.original_page < pdf.numPages)) {
        read.set(r.id, await readPage(pdf, r.original_page, headings));
        onProgress?.(read.size, total);
      }
    } finally { task.destroy(); }
    const mine = rows.filter((x) => x.original_path === path && read.has(x.id)).map((x) => read.get(x.id));
    splitRunTogether(mine.map((x) => x.text)).forEach((t, i) => { mine[i].text = t; });
  }
  await savePageTexts(pub.id, rows.map((r) => ({ path: r.path, text: read.get(r.id)?.text, headings: read.get(r.id)?.headings })));
  const got = [...read.values()];
  const sum = { pages: read.size, text: got.filter((g) => g.text).length, headings: got.reduce((n, g) => n + g.headings.length, 0), links: 0, linksNeedPlan: false };
  let placed = placeLinks(rows.map((r) => ({ links: read.get(r.id)?.links, doc: r.original_path, docPage: r.original_page })));
  if (planFor(pub.teamId) !== 'free') placed = await withoutBad(placed.map((l, i) => (rows[i].links?.length ? [] : l)));
  for (const [i, r] of rows.entries()) {
    if (!placed[i].length || r.links?.length) continue;
    if (planFor(pub.teamId) === 'free') { sum.linksNeedPlan = true; break; }
    await updatePageLinks(r.id, placed[i]);
    sum.links += placed[i].length;
  }
  return sum;
}

/** The links in the stored PDF behind these pages: Map(row id -> links), or null when it cannot be read. */
async function storedPdfLinks(pub, rows) {
  const docs = [...new Set(rows.map((r) => r.original_path))];
  if (docs.some((d) => !d)) return null;
  try {
    const urls = isLocked(pub) ? await signPaths(docs) : null;
    const out = new Map();
    for (const path of docs) {
      const res = await fetch(urls ? urls.get(path) : publicUrl(path));
      if (!res.ok) throw new Error(`The stored PDF could not be opened (${res.status}).`);
      const { pdf, task } = await openPdf({ data: new Uint8Array(await res.arrayBuffer()) });
      try {
        for (const r of rows.filter((x) => x.original_path === path && x.original_page < pdf.numPages)) out.set(r.id, (await readPage(pdf, r.original_page)).links);
      } finally { task.destroy(); }
    }
    return out;
  } catch (err) { console.warn('Could not read the links of the old PDF', err); return null; }
}

/**
 * Plans the replacement of the pages at `at` (js/bookpdf.js pdfParts) by `fresh`, the pages of a new
 * PDF. Saves nothing. Pass the result to savePages() as `swap`, with its `items` as the pages.
 */
export async function planPdfSwap(pub, items, at, fresh) {
  await init();
  if (!session || !(await mayEdit(pub))) throw new Error('Only the publisher or a team editor can edit these pages.');
  // The links as they are now: they may have been changed in the link editor since this page was opened.
  const current = await allPageRows(pub.id, 'id, idx, links');
  const now = new Map(current.map((r) => [r.id, r.links]));
  if (now.size !== items.length || items.some((p) => !now.has(p.existing.row.id))) throw new Error('These pages were changed somewhere else. Reload this page and try again.');
  items.forEach((p) => { p.existing.row.links = now.get(p.existing.row.id) || []; });
  const rows = at.map((i) => items[i].existing.row);
  const pdfLinks = rows.some((r) => r.links?.length) ? await storedPdfLinks(pub, rows) : null;
  const texts = new Map([...await getPageTexts(pub, true)].map(([path, t]) => [path, t.body]));
  return { ...planSwap({ items, at, fresh, texts, pdfLinks }), seen: new Set(items.map((p) => p.existing.row.id)) };
}

/** Statistics for the signed-in publisher: all publications, or one (pubId). */
export async function getStats(pubId = null, days = 30) {
  await init();
  const { data, error } = await client.rpc('get_stats', { pub_id: pubId, days });
  if (error) {
    if (error.code === 'PGRST202' || /get_stats/.test(error.message || '')) {
      throw new Error('Statistics need the 0008_stats.sql database update. See SETUP-SUPABASE.md.');
    }
    throw error;
  }
  return data;
}

export async function addView(id) {
  const key = `pw:viewed:${id}`;
  try { if (sessionStorage.getItem(key)) return null; sessionStorage.setItem(key, '1'); } catch { /* storage blocked */ }
  await init();
  const { data, error } = await forPub(client.rpc('increment_views', { pub_id: id }), id);
  if (error) { console.warn('increment_views failed', error); return null; }
  return data;
}

// ------------------------------------------------------------------ editing pages after publishing
/** Every page row of `pub` for the page editor: { items, revoke }. */
export async function getEditablePages(pub) {
  await init();
  const data = await allPageRows(pub.id);
  const thumbOf = (r) => r.thumb_path || r.poster_path || (r.type === 'image' ? r.path : '');
  let url = publicUrl;
  if (isLocked(pub)) {
    const urls = await signPaths(data.map(thumbOf));
    url = (path) => (path ? urls.get(path) || '' : '');
  }
  const items = data.map((r, i) => ({
    existing: { row: r }, type: r.type, thumbUrl: url(thumbOf(r)),
    width: r.width, height: r.height, duration: r.duration_s,
    embed: r.type === 'embed' ? { provider: r.embed_provider, id: r.embed_id, url: r.embed_url } : null,
    // Labels describe the page itself, not its old position (which changes as pages move).
    label: r.type === 'embed' ? (r.embed_url || 'Link')
      : r.type === 'video' ? 'Video'
      : Number.isInteger(r.original_page) ? `PDF page ${r.original_page + 1}`
      : 'Photo',
  }));
  // Files an earlier save could not delete.
  return { items, revoke() {}, left: await clearLeftOver(pub).catch(() => 0) };
}

const FILES = ['path', 'thumb_path', 'poster_path', 'original_path'];

// Files a save may leave without a use. They are written down before the old rows go, and forgotten
// once deleted, so that a failed step or a closed tab leaves nothing behind for good: the next save,
// or opening Edit pages again, deletes them.
const leftKey = (id) => `pw:left:${id}`;
const leftHere = new Map(); // when the browser does not let us store anything
function leftOver(id) {
  try { return JSON.parse(localStorage.getItem(leftKey(id))) || leftHere.get(id) || []; } catch { return leftHere.get(id) || []; }
}
function setLeftOver(id, paths) {
  if (paths.length) leftHere.set(id, paths); else leftHere.delete(id);
  try { if (paths.length) localStorage.setItem(leftKey(id), JSON.stringify(paths)); else localStorage.removeItem(leftKey(id)); } catch { /* kept above */ }
}

/**
 * Deletes the left-over files of `pub` that nothing uses. Returns how many could not be deleted.
 * `mine`: the files of the save that just finished; the ones still in use are then forgotten too.
 * When Edit pages opens they stay on the list, since a save in another tab may still need it.
 */
async function clearLeftOver(pub, mine = null) {
  const paths = [...new Set([...leftOver(pub.id), ...(mine || [])])];
  if (!paths.length) return 0;
  const [rows, { data: book, error }] = await Promise.all([
    allPageRows(pub.id, ['idx', ...FILES].join(', ')),
    client.from('publications').select('cover_path, original_path').eq('id', pub.id).single(),
  ]).catch((err) => [null, { error: err }]);
  // Without a sure answer about what is in use, nothing is deleted.
  if (error || !rows?.length || !session) return paths.length;
  const used = new Set([book.cover_path, book.original_path, ...rows.flatMap((r) => FILES.map((f) => r[f]))]);
  let stale = paths.filter((f) => !used.has(f));
  const here = bucketOf(pub);
  let failed = 0;
  // The other bucket too: the book may have been made private or public in the meantime.
  for (const name of [here, here === PRIVATE_BUCKET ? SUPABASE_BUCKET : PRIVATE_BUCKET]) {
    const missing = [];
    failed = 0;
    for (const part of inParts(stale, 200)) {
      const gone = await removeFiles(name, part);
      if (!gone) failed += part.length;
      missing.push(...part.filter((f) => !gone?.has(f)));
    }
    stale = missing;
    if (failed || !stale.length) break;
  }
  setLeftOver(pub.id, [...(failed ? stale : []), ...(mine ? [] : paths.filter((f) => used.has(f)))]);
  return failed;
}

/** Removes files, trying three times. Returns the paths that were there and are gone, or null. */
async function removeFiles(bucketName, paths) {
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((done) => { setTimeout(done, 500 * i); });
    const { data, error } = await client.storage.from(bucketName).remove(paths);
    if (!error) return new Set((data || []).map((f) => f.name));
    console.warn('Could not delete unused files', error);
  }
  return null;
}

const inParts = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Every page row of a book, in order (`cols` must hold idx). The server sends 1000 at most, so a longer book takes more requests. */
async function allPageRows(pubId, cols = '*') {
  const rows = [];
  for (;;) {
    // From the last page on, not by position: another tab may be deleting rows meanwhile.
    let query = client.from('pages').select(cols, { count: 'exact' }).eq('publication_id', pubId);
    if (rows.length) query = query.gt('idx', rows[rows.length - 1].idx);
    const { data, count, error } = await query.order('idx').limit(1000);
    if (error) throw error;
    rows.push(...data);
    if (data.length >= (count || 0)) return rows;
    if (!data.length) throw new Error('These pages were changed somewhere else. Reload this page and try again.');
  }
}

const pageCounts = new Map(); // storage path -> number of pages; a stored file never changes
/** How many pages the stored PDFs behind these page rows really have: Map(path -> number). */
export async function storedPdfCounts(pub, rows) {
  await init();
  const docs = [...new Set(rows.filter((r) => r.type === 'image' && r.original_path && Number.isInteger(r.original_page)).map((r) => r.original_path))].filter((d) => !pageCounts.has(d));
  if (docs.length) {
    try {
      const urls = isLocked(pub) ? await signPaths(docs) : null;
      await Promise.all(docs.map(async (path) => {
        // Reads the end of the file only, where the browser and the server allow it.
        const open = openPdf({ url: urls ? urls.get(path) : publicUrl(path), disableAutoFetch: true, disableStream: true });
        open.then(({ task }) => task.destroy()).catch(() => {});
        const { pdf } = await Promise.race([open, new Promise((_, no) => { setTimeout(() => no(new Error('Took too long')), 20000); })]);
        pageCounts.set(path, pdf.numPages);
      }));
    } catch (err) { console.warn('Could not count the pages of the stored PDF', err); } // then it is judged by its rows
  }
  return new Map(pageCounts);
}

/**
 * Saves the edited page list of a published publication. New pages are uploaded first; then the
 * new page rows are inserted in a fresh idx range and only then are the old rows deleted by id,
 * so a failure never leaves the book empty; then cover_path and page_count follow the new
 * first page (its display image, or a video's poster; a link page gets a drawn cover). Storage
 * objects nothing uses any more are deleted last, and so is a PDF that lost a page (js/bookpdf.js).
 *   swap: from planPdfSwap(), when a new PDF takes the place of pages.
 * Returns how many old files could not be deleted yet. An error with `partial` came after the new
 * pages were written: the same call must be made again to finish.
 */
export async function savePages(pub, items, onProgress, swap = null) {
  await init();
  if (!session) throw new Error('Sign in to edit pages.');
  if (!(await mayEdit(pub))) throw new Error('Only the publisher or a team editor can edit these pages.');
  const bucketName = bucketOf(pub);
  const bucket = client.storage.from(bucketName);
  const folder = `${pub.owner}/${pub.id}`;
  const tag = Date.now().toString(36);
  const [oldRows, { data: pubRow, error: pubErr }] = await Promise.all([
    allPageRows(pub.id),
    client.from('publications').select('cover_path, original_path').eq('id', pub.id).single(),
  ]);
  if (pubErr) throw pubErr;
  const changed = () => new Error('These pages were changed somewhere else. Reload this page and try again.');
  // A replacement was planned for the pages as they were: never delete pages added since.
  if (swap && oldRows.some((r) => !swap.seen.has(r.id))) throw changed();
  const broken = brokenPdfs(items, oldRows, await storedPdfCounts(pub, oldRows));
  const origOf = (p) => (p.orig?.blob && !broken.has(p.orig.blob) ? p.orig : null);
  const cols = new Set(Object.keys(oldRows[0] || { publication_id: 1, idx: 1, type: 1, path: 1, thumb_path: 1, poster_path: 1, width: 1, height: 1, duration_s: 1 }));
  cols.delete('id');
  if (items.some((p) => p.type === 'embed') && !cols.has('embed_provider') && oldRows.length) {
    throw new Error('Link pages need the 0003_socials.sql database update. See SETUP-SUPABASE.md.');
  }

  // 1. Upload the files of new pages.
  const jobs = [];
  const origPath = new Map();
  let n = 0;
  const plans = items.map((p) => {
    if (p.existing || p.type === 'embed') return {};
    const k = `${tag}-${++n}`;
    const r = {};
    const add = (key, name, blob, mime) => { const path = `${folder}/${name}`; jobs.push({ path, blob, mime: mime || blob.type }); r[key] = path; };
    add('path', `p-${k}.${p.ext}`, p.blob, p.mime);
    if (p.thumb) add('thumb_path', `t-${k}.${extFor(p.thumb)}`, p.thumb);
    if (p.poster) add('poster_path', `poster-${k}.${extFor(p.poster)}`, p.poster);
    const o = origOf(p);
    if (o) {
      if (o.blob === p.blob) r.original_path = r.path;
      else if (origPath.has(o.blob)) r.original_path = origPath.get(o.blob);
      else { add('original_path', o.mime === 'application/pdf' ? `src-${k}.pdf` : `o-${k}.${o.ext}`, o.blob, o.mime); origPath.set(o.blob, r.original_path); }
    }
    return r;
  });
  const total = jobs.reduce((s, j) => s + j.blob.size, 0) || 1;
  const done = new Map();
  const uploaded = jobs.map((j) => j.path); // new names, used by nothing else: safe to remove when saving fails
  try {
    await uploadAll(jobs, bucketName, (job, loaded, waiting) => {
      done.set(job, loaded);
      onProgress?.({ overall: 0.8 * ([...done.values()].reduce((s, v) => s + v, 0) / total), text: waiting ? 'Waiting for your connection' : 'Uploading new pages' });
    });
  } catch (err) {
    if (uploaded.length) await bucket.remove(uploaded).catch(() => {});
    throw err;
  }

  // 2. Replace the page rows.
  onProgress?.({ overall: 0.85, text: 'Saving the page order' });
  const pick = (r) => Object.fromEntries([...cols].map((c) => [c, r[c] ?? (c === 'links' ? [] : null)]));
  const rows = items.map((p, i) => {
    if (p.existing) {
      const noPdf = broken.has(p.existing.row.original_path) ? { original_path: null, original_page: null, original_width: null, original_height: null } : {};
      return pick({ ...p.existing.row, ...noPdf, idx: i });
    }
    const o = origOf(p);
    return pick({
      publication_id: pub.id, idx: i, type: p.type,
      width: p.width ? Math.round(p.width) : null, height: p.height ? Math.round(p.height) : null,
      duration_s: Number.isFinite(p.duration) ? p.duration : null,
      original_page: o?.blob && Number.isInteger(o.page) ? o.page : null,
      original_width: o?.width ? Math.round(o.width) : null, original_height: o?.height ? Math.round(o.height) : null,
      embed_provider: p.type === 'embed' ? p.embed.provider : null,
      embed_id: p.type === 'embed' ? p.embed.id : null,
      embed_url: p.type === 'embed' ? p.embed.url : null,
      ...plans[i],
    });
  });
  // Insert the new set first, then delete the old one, so a failure at any point leaves the
  // book readable (old pages, or briefly both sets) and never empty. The new set starts at the
  // next multiple of RANGE above every existing idx, so it never collides with
  // unique(publication_id, idx), even on a retry after a failed delete left two sets behind.
  // Readers only use idx for ordering, so growing values are fine.
  const RANGE = 100000;
  const maxIdx = oldRows.length ? Math.max(...oldRows.map((r) => r.idx)) : -1;
  const base = Math.ceil((maxIdx + 1) / RANGE) * RANGE;
  // Jumps between pages follow the pages: a link to old page 4 goes wherever that page is now,
  // and goes away with it. Links on pages new to the book come from their PDF.
  const oldAt = new Map(oldRows.map((r) => [r.id, r]));
  const newAt = new Map(items.flatMap((p, i) => (p.existing ? [[p.existing.row.id, i]] : [])));
  let placed = placeLinks(items.map((p) => ({ links: p.pdf?.links, doc: p.pdf?.doc, docPage: p.pdf?.page })));
  if (planFor(pub.teamId) !== 'free') placed = await withoutBad(placed);
  // A page that a new version took the place of lives on in that version.
  swap?.moved.forEach((page, id) => { if (items.includes(page)) newAt.set(id, items.indexOf(page)); });
  if (items.some((p) => p.existing && !oldAt.has(p.existing.row.id))) throw changed();
  const follow = (links, order) => links.flatMap((a) => {
    if (!a.page) return [a];
    const at = newAt.get(order[a.page - 1]); // undefined when that page was removed
    return at === undefined ? [] : [{ ...a, page: at + 1 }];
  });
  const linksOf = (p, i) => {
    if (p.existing) return follow(oldAt.get(p.existing.row.id)?.links || [], oldRows.map((r) => r.id));
    if (planFor(pub.teamId) === 'free') return [];
    return [...placed[i], ...follow(swap?.carry.get(p) || [], swap?.order || [])].slice(0, 30); // 30: 0010_page_links.sql
  };
  const newRows = rows.map(({ id: _id, ...r }, i) => ({ ...r, idx: base + r.idx, ...(cols.has('links') ? { links: linksOf(items[i], i) } : {}) }));

  // The file offered as "Original file" stays while the pages that came from it do (a PDF no page
  // came from is an old version). A book that is now one new PDF offers that one, as a newly
  // published book would.
  const keptIds = new Set(items.filter((p) => p.existing).map((p) => p.existing.row.id)); // old rows still in the book
  const own = pubRow.original_path;
  const ofOwn = oldRows.filter((r) => own && (r.path === own || r.original_path === own));
  const ownStays = own && !broken.has(own) && (ofOwn.length || !/\.pdf$/i.test(own)) && (ofOwn.length ? ofOwn : oldRows).every((r) => keptIds.has(r.id));
  const onePdf = items.every((p) => !p.existing && p.pdf && p.pdf.doc === items[0].pdf.doc);
  const original = ownStays ? own : (onePdf && rows[0].original_path) || null;
  const offer = (path) => client.from('publications').update({ original_path: path }).eq('id', pub.id);
  const before = [...new Set([...leftOver(pub.id), own, pubRow.cover_path, ...oldRows.flatMap((r) => FILES.map((f) => r[f]))])].filter(Boolean);
  setLeftOver(pub.id, before);
  // Taken off the book first: whatever fails below, readers are not offered the old PDF.
  if (own && !ownStays) {
    const { error } = await offer(null);
    if (error) {
      if (uploaded.length) await bucket.remove(uploaded).catch(() => {});
      throw error;
    }
  }
  let { data: saved, error: insErr } = await client.from('pages').insert(newRows).select('*');
  if (insErr?.hint === 'pagewright_plan') {
    // A plan without links keeps the ones it has, exactly as they are, but cannot change them.
    ({ data: saved, error: insErr } = await client.from('pages').insert(newRows.map((r, i) => ({ ...r, links: oldAt.get(items[i].existing?.row.id)?.links || [] }))).select('*'));
  }
  if (insErr) {
    if (own && !ownStays) await offer(own); // nothing changed after all
    if (uploaded.length) await bucket.remove(uploaded).catch(() => {});
    throw insErr;
  }
  try {
    // Known to the plan, so that pressing the button again after a failure below still works.
    if (swap) (saved || []).forEach((r) => { swap.seen.add(r.id); const p = items[r.idx - base]; if (p && !p.existing) swap.moved.set(r.id, p); });
    // Before the old rows go, so that a failure there does not leave the new pages without text.
    await keepPageTexts(pub.id, items.map((p, i) => ({ path: rows[i].path, text: p.pdf?.text, headings: p.pdf?.headings })));
    const oldIds = oldRows.map((r) => r.id).filter(Boolean);
    for (const part of inParts(oldIds, 100)) { // the ids are in the address, which has a largest length
      let delErr = null;
      for (let i = 0; i < 3; i++) { // a short drop of the connection should not stop it halfway
        if (i) await new Promise((done) => { setTimeout(done, 500 * i); });
        ({ error: delErr } = await client.from('pages').delete().in('id', part));
        if (!delErr) break;
      }
      if (delErr) throw new Error(`The new ${swap ? 'pages were' : 'page order was'} saved, but the old pages could not be removed, so both may show. Press ${swap ? 'Replace the PDF' : 'Save pages'} again. (${delErr.message})`);
    }
    // The old rows are gone. If a later step fails, Save can be pressed again from the same editor,
    // so its pages must point at the rows that exist now.
    const savedAt = new Map((saved || []).map((r) => [r.idx, r]));
    items.forEach((p, i) => { if (p.existing && savedAt.has(newRows[i].idx)) p.existing.row = savedAt.get(newRows[i].idx); });

    // 3. Cover and page count follow the first page.
    onProgress?.({ overall: 0.92, text: 'Updating the cover' });
    const r0 = rows[0];
    let coverPath = r0.type === 'image' ? r0.path : r0.type === 'video' ? (r0.poster_path || r0.thumb_path) : null;
    if (!coverPath) {
      const blob = await makeCover(items[0].existing ? { type: r0.type, embed: items[0].embed } : items[0]);
      if (blob) { coverPath = `${folder}/cover-${tag}.${extFor(blob)}`; await uploadObject(coverPath, blob, blob.type, { bucketName }); }
    }
    const { error: upErr } = await client.from('publications').update({ page_count: rows.length, original_path: original, ...(coverPath ? { cover_path: coverPath } : {}) }).eq('id', pub.id);
    if (upErr) throw upErr;

    // 4. Delete objects that no page (and not the publication) uses any more.
    const left = await clearLeftOver(pub, before);
    onProgress?.({ overall: 1, text: 'Saved' });
    return left;
  } catch (err) { err.partial = true; throw err; }
}

// ------------------------------------------------------------------ publishing
/** What went wrong with an upload, in words for the publisher. */
function uploadProblem(err, size) {
  if (err.name === 'AbortError') return err;
  if (!err.status) return new Error('The connection was lost while uploading.');
  let msg = '';
  try { const j = JSON.parse(err.body); msg = j.message || j.error || ''; } catch { msg = /</.test(err.body) ? '' : (err.body || '').trim().slice(0, 200); }
  if (err.status === 413 || /maximum (allowed )?size|too large/i.test(msg)) return new Error(`A file is larger than the storage limit (${SERVER_MAX_FILE_MB} MB).`);
  if (size > PLAN_FILE_MB.free * 1024 * 1024 && /row-level security/i.test(msg)) return new Error('A file is larger than your plan allows.');
  return new Error(msg || `Upload failed (${err.status}).`);
}

/**
 * Uploads one new object with progress, and carries on after a dropped connection: files above 6 MB from
 * the last piece (js/bigupload.js). onWait(true) says the connection was lost, onWait(false) that it is back.
 */
async function uploadObject(path, blob, contentType, { onProgress, onWait, signal, bucketName = SUPABASE_BUCKET } = {}) {
  const type = contentType || blob.type || 'application/octet-stream';
  // Files are cached for an hour only (in both buckets, since a move keeps this header), so
  // making a book private takes effect soon.
  const cacheSeconds = 3600;
  // A long upload can outlive a sign-in token: getSession() renews it when needed.
  const headers = async () => {
    const { data } = await client.auth.getSession();
    return { Authorization: `Bearer ${(data.session || session).access_token}`, apikey: SUPABASE_ANON_KEY };
  };
  const how = { headers, blob, type, cacheSeconds, onProgress, onWait, signal };
  try {
    if (blob.size > PIECE) {
      await uploadInPieces({ ...how, endpoints: [STORAGE_URL, SUPABASE_URL].map((u) => `${u}/storage/v1/upload/resumable`), bucket: bucketName, path });
    } else {
      await uploadWhole({ ...how, url: `${SUPABASE_URL}/storage/v1/object/${bucketName}/${path.split('/').map(encodeURIComponent).join('/')}` });
    }
  } catch (err) {
    throw uploadProblem(err, blob.size);
  }
  onProgress?.(blob.size);
  return path;
}

/**
 * Uploads `jobs` ([{ path, blob, mime }]) three at a time. The first failure stops the others, and
 * this only returns once nothing is running any more, so the caller can clean up.
 * onLoaded(job, bytes, waiting): `waiting` is true while any upload waits for the connection.
 */
async function uploadAll(jobs, bucketName, onLoaded) {
  const stop = new AbortController();
  const waiting = new Set();
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      if (stop.signal.aborted) throw stopped();
      const job = jobs[next++];
      let loaded = 0;
      const tell = () => onLoaded(job, loaded, waiting.size > 0);
      await uploadObject(job.path, job.blob, job.mime, {
        bucketName, signal: stop.signal,
        onProgress: (n) => { loaded = n; tell(); },
        onWait: (on) => { if (on) waiting.add(job); else waiting.delete(job); tell(); },
      });
    }
  };
  const all = [1, 2, 3].map(() => worker().catch((err) => { stop.abort(); throw err; }));
  try { await Promise.all(all); } catch (err) { await Promise.allSettled(all); throw err; }
}

/**
 * Publishes pages to Supabase. The row is created as a draft, files are uploaded, page rows
 * are inserted, then the row is set to published. On failure everything is cleaned up.
 *   meta:  { kind, title, description, category, allowDownload, allowShare }
 *   pages: from media.js; cover: Blob; original: { blob, mime, ext } | null
 *   onProgress({ index, loaded, total, overall, waiting }) where index is the page index or 'cover'/'original'
 *     and waiting is true while the connection is lost
 */
export async function publish(meta, pages, cover, original, onProgress) {
  await init();
  if (!session) throw new Error('Sign in to publish.');
  await getMyProfile();
  let uid = session.user.id;
  let teamId = null;
  // A team book belongs to the team owner, so its files and plan rules follow the owner.
  if (meta.teamId) {
    const t = (await myTeamRoles()).find((r) => r.team_id === meta.teamId && r.active && ['owner', 'editor'].includes(r.role));
    if (!t) throw new Error('You cannot publish to that team.');
    uid = t.owner;
    teamId = t.team_id;
  }
  // A PDF that lost pages in the page list is not stored: they are still inside it (js/bookpdf.js).
  const broken = brokenPdfs(pages);
  pages = pages.map((p) => (broken.has(p.orig?.blob) ? { ...p, orig: null } : p));
  if (broken.has(original?.blob)) original = null;
  const id = crypto.randomUUID();
  const folder = `${uid}/${id}`;
  const pad = (i) => String(i + 1).padStart(4, '0');
  const visibility = ['unlisted', 'password', 'private'].includes(meta.visibility) ? meta.visibility : 'public';
  if (visibility !== 'public' && !visReady) throw new Error('Unlisted and private publications need the 0006_visibility.sql database update.');
  if (visibility === 'password' && !(await canPassword())) throw new Error(LOCK_SETUP);
  const bucketName = bucketFor(visibility);

  // Plan every object up front so the overall bar can be weighted by bytes.
  const jobs = [];
  const add = (index, path, blob, mime) => { if (blob) jobs.push({ index, path: `${folder}/${path}`, blob, mime: mime || blob.type }); };
  add('cover', `cover.${extFor(cover)}`, cover);
  // A single video is its own original, so the page's file serves as both.
  const sameAs = original ? pages.findIndex((p) => p.blob === original.blob) : -1;
  const upOriginal = original && sameAs < 0;
  if (upOriginal) add('original', `original.${original.ext}`, original.blob, original.mime);
  // Full-resolution originals: each source blob is uploaded once (a source PDF is shared by all
  // of its pages; a whole-publication original PDF is reused instead of uploaded twice).
  const origPath = new Map();
  if (upOriginal) origPath.set(original.blob, jobs[jobs.length - 1].path);
  let srcN = 0;
  pages.forEach((p, i) => {
    add(i, `p-${pad(i)}.${p.ext}`, p.blob, p.mime);
    if (p.thumb) add(i, `t-${pad(i)}.${extFor(p.thumb)}`, p.thumb);
    if (p.poster) add(i, `poster-${pad(i)}.${extFor(p.poster)}`, p.poster);
    const o = p.orig;
    if (o?.blob && !origPath.has(o.blob)) {
      if (o.blob === p.blob) { origPath.set(o.blob, jobs.find((j) => j.index === i).path); return; } // kept GIF
      const name = o.mime === 'application/pdf' ? `src-${++srcN}.pdf` : `o-${pad(i)}.${o.ext}`;
      add(o.mime === 'application/pdf' ? 'original' : i, name, o.blob, o.mime);
      origPath.set(o.blob, jobs[jobs.length - 1].path);
    }
  });
  const totalBytes = jobs.reduce((s, j) => s + j.blob.size, 0) || 1;
  const perIndex = new Map();
  jobs.forEach((j) => { const e = perIndex.get(j.index) || { loaded: 0, total: 0 }; e.total += j.blob.size; perIndex.set(j.index, e); });
  const doneBytes = new Map();
  const report = (job, loaded, waiting) => {
    doneBytes.set(job, loaded);
    let idxLoaded = 0;
    jobs.forEach((j) => { if (j.index === job.index) idxLoaded += doneBytes.get(j) || 0; });
    const overall = [...doneBytes.values()].reduce((s, v) => s + v, 0) / totalBytes;
    onProgress?.({ index: job.index, loaded: idxLoaded, total: perIndex.get(job.index).total, overall, waiting });
  };

  const pathOf = (index, prefix) => jobs.find((j) => j.index === index && j.path.split('/').pop().startsWith(prefix))?.path || null;
  let created = false;
  try {
    const { error: insErr } = await client.from('publications').insert({
      id, owner: uid, kind: meta.kind, title: meta.title, description: meta.description, category: meta.category,
      page_count: pages.length, allow_download: meta.allowDownload, allow_share: meta.allowShare, status: 'draft',
      ...(visibility !== 'public' ? { visibility } : {}),
      ...(teamId ? { team_id: teamId } : {}),
    });
    if (insErr) {
      if (insErr.hint === 'pagewright_plan') throw new Error(insErr.message);
      throw insErr;
    }
    created = true;
    if (visibility === 'password') await setBookPassword(id, meta.password);

    await uploadAll(jobs, bucketName, report);

    const hasEmbeds = pages.some((p) => p.type === 'embed');
    let placed = placeLinks(pages.map((p) => ({ links: p.pdf?.links, doc: p.pdf?.doc, docPage: p.pdf?.page })));
    if (planFor(teamId) !== 'free') placed = await withoutBad(placed);
    const withLinks = planFor(teamId) !== 'free' && placed.some((l) => l.length);
    let rows = pages.map((p, i) => ({
      publication_id: id, idx: i, type: p.type,
      ...(hasEmbeds ? {
        embed_provider: p.type === 'embed' ? p.embed.provider : null,
        embed_id: p.type === 'embed' ? p.embed.id : null,
        embed_url: p.type === 'embed' ? p.embed.url : null,
      } : {}),
      path: pathOf(i, 'p-'), thumb_path: pathOf(i, 't-'), poster_path: pathOf(i, 'poster-'),
      width: p.width ? Math.round(p.width) : null, height: p.height ? Math.round(p.height) : null,
      duration_s: Number.isFinite(p.duration) ? p.duration : null,
      original_path: (p.orig?.blob && origPath.get(p.orig.blob)) || null,
      original_page: p.orig?.blob && Number.isInteger(p.orig.page) ? p.orig.page : null,
      original_width: p.orig?.width ? Math.round(p.orig.width) : null,
      original_height: p.orig?.height ? Math.round(p.orig.height) : null,
      ...(withLinks ? { links: placed[i] } : {}),
    }));
    for (let i = 0; i < rows.length; i += 200) {
      let { error } = await client.from('pages').insert(rows.slice(i, i + 200));
      if (hasEmbeds && (missingColumn(error, EMBED_RE) || (error?.code === '23514' && /type/.test(error.message || '')))) {
        throw new Error('Link pages need the 0003_socials.sql database update. See SETUP-SUPABASE.md.');
      }
      if (missingColumn(error, ORIGINAL_RE) && i === 0) {
        // The database has not had 0002_originals.sql yet: publish without original columns.
        console.warn('Run supabase/migrations/0002_originals.sql to keep full-resolution originals.');
        rows = rows.map(({ original_path: a, original_page: b, original_width: c, original_height: d, ...r }) => r);
        ({ error } = await client.from('pages').insert(rows.slice(i, i + 200)));
      }
      if (error) throw error;
    }
    await keepPageTexts(id, pages.map((p, i) => ({ path: rows[i].path, text: p.pdf?.text, headings: p.pdf?.headings })));
    const { error: upErr } = await client.from('publications').update({
      cover_path: pathOf('cover', 'cover'), original_path: sameAs < 0 ? pathOf('original', 'original') : pathOf(sameAs, 'p-'), status: 'published',
    }).eq('id', id);
    if (upErr) throw upErr;
    return id;
  } catch (err) {
    try { await removeFolder(folder, bucketName); } catch (e) { console.warn('Cleanup of uploaded files failed', e); }
    if (created) {
      try { await client.from('publications').delete().eq('id', id); } catch (e) { console.warn('Cleanup of draft failed', e); }
    }
    throw err;
  }
}

// ------------------------------------------------------------------ teams (0017_teams.sql)
const TEAM_SETUP = 'Teams need the 0017 database update. See SETUP-SUPABASE.md, Teams.';
const teamRpcMissing = (e) => !!e && (e.code === 'PGRST202' || e.code === '42883' || /could not find the function/i.test(e.message || ''));
let rolesData = [];

/**
 * The teams the signed-in user belongs to: [{ team_id, handle, name, bio, role, owner, seat_limit,
 * seats_used, active }]. Empty when signed out or when 0017 has not run (which also switches
 * the Team parts of the site off). Cached until something changes.
 */
export function myTeamRoles(force = false) {
  if (force) rolesCache = null;
  rolesCache ??= (async () => {
    await init();
    rolesData = [];
    if (!session || !teamsReady) return rolesData;
    const { data, error } = await client.rpc('my_team_roles');
    if (error) {
      if (teamRpcMissing(error)) { teamsReady = false; console.warn('Teams are off until supabase/migrations/0017_teams.sql is run.'); }
      else console.warn('Could not load teams', error);
      return rolesData;
    }
    rolesData = Array.isArray(data) ? data : [];
    return rolesData;
  })();
  // A rejected load must not stick: the next call tries again.
  const loading = rolesCache;
  loading.catch(() => { if (rolesCache === loading) rolesCache = null; });
  return rolesCache;
}
/** The caller's role in a team ('owner', 'editor', 'viewer') while the team is active, else ''. Needs myTeamRoles() to have run. */
export const teamRole = (teamId) => rolesData.find((r) => r.team_id === teamId && r.active)?.role || '';
/** True when the caller may edit this book: its publisher, or an editor or owner of its team. */
async function mayEdit(pub) {
  if (!session) return false;
  if (session.user.id === pub.owner) return true;
  if (!pub.teamId) return false;
  await myTeamRoles();
  return ['owner', 'editor'].includes(teamRole(pub.teamId));
}

// Which library the dashboard shows: 'personal' or 'team:<id>' (kept in this browser).
const SCOPE_KEY = 'pw:scope';
export function getScope() {
  try { return localStorage.getItem(SCOPE_KEY) || 'personal'; } catch { return 'personal'; }
}
export function setScope(scope) {
  try { localStorage.setItem(SCOPE_KEY, scope); } catch { /* storage blocked */ }
  window.dispatchEvent(new CustomEvent('pw:scope'));
}
/** The team the dashboard is showing, or null for the personal library. */
export async function activeTeam() {
  const roles = await myTeamRoles();
  const m = /^team:([0-9a-f-]{36})$/i.exec(getScope());
  return (m && roles.find((r) => r.team_id === m[1] && r.active)) || null;
}

async function teamRpc(name, args) {
  await init();
  if (!session) throw new Error('Sign in first.');
  const { data, error } = await client.rpc(name, args);
  if (error) {
    if (teamRpcMissing(error)) { teamsReady = false; throw new Error(TEAM_SETUP); }
    throw new Error(error.message || 'Something went wrong.');
  }
  rolesCache = null;
  return data;
}
export const createTeam = (handle, name) => teamRpc('create_team', { p_handle: handle, p_name: name });
export const updateTeam = ({ name = null, bio = null, handle = null }) => teamRpc('update_team', { p_name: name, p_bio: bio, p_handle: handle });
export const inviteMember = (target, role) => teamRpc('invite_member', { target, member_role: role });
export const cancelInvite = (id) => teamRpc('cancel_invite', { p_id: id });
export const myInvites = async () => {
  await init();
  if (!session || !teamsReady) return [];
  const { data, error } = await client.rpc('my_invites');
  if (error) { if (teamRpcMissing(error)) teamsReady = false; else console.warn('Could not load invitations', error); return []; }
  return Array.isArray(data) ? data : [];
};
export const acceptInvite = (id) => teamRpc('accept_invite', { p_id: id });
export const declineInvite = (id) => teamRpc('decline_invite', { p_id: id });
export const setMemberRole = (teamId, userId, role) => teamRpc('set_member_role', { t: teamId, p_user: userId, member_role: role });
export const removeMember = (teamId, userId) => teamRpc('remove_member', { t: teamId, p_user: userId });
export const leaveTeam = (teamId) => teamRpc('leave_team', { t: teamId });
export const dissolveTeam = (teamId) => teamRpc('dissolve_team', { t: teamId });
export const movePubToTeam = (pubId, teamId) => teamRpc('move_pub_to_team', { pub: pubId, t: teamId });
export const movePubOutOfTeam = (pubId) => teamRpc('move_pub_out_of_team', { pub: pubId });

/** Members of a team (visible to its members): [{ userId, role, handle, name }]. */
export async function listTeamMembers(teamId) {
  await init();
  const { data, error } = await client.from('team_members').select('user_id, role, created_at, profiles(handle, display_name)')
    .eq('team_id', teamId).order('created_at');
  if (error) throw error;
  return data.map((m) => ({ userId: m.user_id, role: m.role, handle: m.profiles?.handle || '', name: m.profiles?.display_name || m.profiles?.handle || 'Member' }));
}
/** Pending invitations of the caller's own team: [{ id, role, expires, handle, name }]. */
export async function listTeamInvites(teamId) {
  await init();
  const { data, error } = await client.from('team_invites').select('id, role, expires_at, profiles!team_invites_invitee_fkey(handle, display_name)')
    .eq('team_id', teamId).gt('expires_at', new Date().toISOString()).order('created_at');
  if (error) throw error;
  return data.map((i) => ({ id: i.id, role: i.role, expires: i.expires_at, handle: i.profiles?.handle || '', name: i.profiles?.display_name || i.profiles?.handle || 'Invited' }));
}

/** The public team page: { team: { id, handle, name, bio }, pubs } or null (no such team, or not on the Team plan). */
export async function getTeamProfile(handle) {
  await init();
  if (!teamsReady) throw new Error(TEAM_SETUP);
  const { data, error } = await client.rpc('team_profile', { p_handle: String(handle || '').toLowerCase() });
  if (error) {
    if (teamRpcMissing(error)) { teamsReady = false; throw new Error(TEAM_SETUP); }
    throw error;
  }
  if (!data?.team) return null;
  let pubs = [];
  if (data.pubs?.length) {
    const res = await pubQuery((cols) => client.from('publications').select(cols).in('id', data.pubs)
      .eq('status', 'published').order('created_at', { ascending: false }));
    if (res.error) throw res.error;
    pubs = await withPrivateUrls(res.data.filter((r) => (r.visibility || 'public') === 'public').map(normalize));
  }
  return { team: data.team, pubs };
}

/** Statistics for a team (same shape as getStats). pubId limits it to one team book. */
export async function teamStats(teamId, pubId = null, days = 30) {
  await init();
  const { data, error } = await client.rpc('team_stats', { t: teamId, pub_id: pubId, days });
  if (error) {
    if (teamRpcMissing(error)) { teamsReady = false; throw new Error(TEAM_SETUP); }
    throw error;
  }
  return data;
}

// ------------------------------------------------------------------ sales (0011_sales.sql)
const SALE_SETUP = 'Selling needs the 0011_sales.sql database update and the Stripe functions. See SETUP-SUPABASE.md.';
// The site address the Stripe functions allow (a trailing index.html is dropped).
const siteBase = () => `${location.origin}${location.pathname.replace(/index\.html$/, '')}`;

/** Whether the signed-in reader has bought this publication (refunds do not count). */
export async function hasPurchased(pubId) {
  await init();
  if (!session || !salesReady) return false;
  const { data, error } = await client.from('purchases').select('id').eq('publication_id', pubId)
    .eq('buyer', session.user.id).eq('status', 'paid').limit(1);
  if (error) { if (missingTable(error)) salesReady = false; return false; }
  return !!data?.length;
}

/** Calls one of the Stripe Edge Functions as the signed-in user. */
async function callFunction(name, body, setup = SALE_SETUP) {
  await init();
  if (!session) throw new Error('Sign in first.');
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the payment service. Check your connection.');
  }
  if (res.status === 404) throw new Error(setup);
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || 'The payment service had a problem. Try again.');
  return out;
}

/** { connected, charges_enabled, details_submitted } for the signed-in publisher. */
export const sellerStatus = () => callFunction('pw-connect', { action: 'status' });
/** Opens Stripe's onboarding to connect (or finish connecting) a payout account. */
export async function startOnboarding() {
  const { url } = await callFunction('pw-connect', { action: 'onboard', site: siteBase() });
  location.assign(url);
}
/** Opens the publisher's Stripe Express dashboard (payouts, balance). */
export async function openStripeDashboard() {
  const { url } = await callFunction('pw-connect', { action: 'dashboard', site: siteBase() });
  window.open(url, '_blank', 'noopener');
}
/** Sends the reader to Stripe Checkout for a publication. Resolves { already } if it is theirs. */
export async function startCheckout(pubId) {
  const out = await callFunction('pw-checkout', { pub_id: pubId, site: siteBase() });
  if (out.already) return { already: true };
  location.assign(out.url);
  return { redirecting: true };
}

// ------------------------------------------------------------------ plan billing (0013_billing.sql)
const BILLING_SETUP = 'Plan billing is not set up yet. See SETUP-SUPABASE.md, Plan billing.';

/**
 * Sends the signed-in user to Stripe Checkout for the Starter, Pro or Team plan (interval: 'month'
 * or 'year'). A Team also needs `members`, 5 to 25 (the server checks it and works out the price).
 */
export async function startPlanCheckout(plan, interval, members = null) {
  const out = await callFunction('pw-billing', { action: 'checkout', plan, interval, members, site: siteBase() }, BILLING_SETUP);
  // Remembered so the Plan page knows which plan to wait for when Stripe sends the buyer back.
  try { sessionStorage.setItem('pw:plan-want', plan); } catch { /* storage blocked */ }
  location.assign(out.url);
  return { redirecting: true };
}

/**
 * Changes how many members a paying Team has (5 to 25). The extra members are charged pro rata at
 * once; removed ones are credited. Resolves { seats, total_cents, interval }; the database follows
 * within a few seconds (billingStatus().seats).
 */
export const changeTeamMembers = (members) => callFunction('pw-billing', { action: 'seats', members, site: siteBase() }, BILLING_SETUP);

let teamBillingOk = null;
/** Whether 0018_team_billing.sql has been run (the Pricing page shows Contact us for Team until it has). */
export function teamBillingReady() {
  teamBillingOk ||= (async () => {
    await init();
    const { data, error } = await client.rpc('billing_team_ready');
    if (error) { if (!fnMissing(error)) console.warn('Could not check Team billing', error); return false; }
    return data === true;
  })().catch(() => false);
  return teamBillingOk;
}

/** Sends the signed-in user to the Stripe billing portal (card, invoices, cancel). */
export async function openBillingPortal() {
  const out = await callFunction('pw-billing', { action: 'portal', site: siteBase() }, BILLING_SETUP);
  location.assign(out.url);
  return { redirecting: true };
}

/**
 * The signed-in user's own billing state: { plan, sub_plan, interval, status, current_period_end,
 * cancel_at_period_end, has_subscription, seats, seats_used }. Null when 0013_billing.sql has not been run.
 * seats is what a Team subscription pays for (null for other plans); seats_used is members plus pending
 * invitations. Both need 0018_team_billing.sql.
 */
export async function billingStatus() {
  await init();
  if (!session) return null;
  const { data, error } = await client.rpc('billing_status');
  if (error) { console.warn('Could not read billing status', error); return null; }
  return data;
}

/** Reloads the profile (and with it the plan) from the database, and tells the page. */
export async function refreshPlan() {
  await init();
  if (!session) return null;
  await loadProfile();
  authListeners.forEach((fn) => fn(getUser()));
  return getUser();
}

// ------------------------------------------------------------------ branding (0015_branding.sql)
const BRAND_SETUP = 'Branding needs the 0015_branding.sql database update. See SETUP-SUPABASE.md.';
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
// false once owner_branding() is known to be missing; remembered for the tab so the 404 shows once
let brandFn = (() => { try { return sessionStorage.getItem('pw-no-brandfn') !== '1'; } catch { return true; } })();

/** The signed-in publisher's saved branding, or { ready: false } until 0015 has run. */
export async function getMyBranding() {
  await init();
  if (!session) return { ready: false, signedIn: false };
  const p = await getMyProfile();
  if (!p || !('brand_color' in p)) return { ready: false, signedIn: true, plan: p?.plan || 'free' };
  return {
    ready: true,
    signedIn: true,
    plan: p.plan || 'free',
    logoPath: p.brand_logo_path || '',
    logoUrl: publicUrl(p.brand_logo_path),
    color: p.brand_color || '',
    hideMark: !!p.brand_hide_mark,
    backMode: p.brand_back_mode === 'custom' ? 'custom' : 'pagewright',
    backText: p.brand_back_text || '',
    backUrl: p.brand_back_url || '',
  };
}

/**
 * Saves branding: { color, hideMark, backMode, backText, backUrl, logo } where logo is a resized
 * { blob, ext } to upload, null to remove the logo, or undefined to keep it. The database trigger
 * refuses it unless the account is on Pro or Team.
 */
export async function saveBranding({ color = '', hideMark = false, backMode = 'pagewright', backText = '', backUrl = '', logo } = {}) {
  await init();
  if (!session) throw new Error('Sign in to save branding.');
  const cur = await getMyBranding();
  if (!cur.ready) throw new Error(BRAND_SETUP);
  if (!['pro', 'team'].includes(cur.plan)) throw new Error('Branding needs the Pro plan.');
  color = String(color || '').trim();
  if (color && !HEX_RE.test(color)) throw new Error('Use a colour like #1A5FB4.');
  backUrl = String(backUrl || '').trim();
  if (backUrl && !/^https:\/\/[^\s<>"]+$/i.test(backUrl)) throw new Error('The link must start with https://');
  if (backUrl.length > 500) throw new Error('That link is too long.');
  if (backUrl !== cur.backUrl) await refuseBad(backUrl);
  backText = String(backText || '').trim().slice(0, 120);
  const uid = session.user.id;
  const row = {
    brand_color: color || null,
    brand_hide_mark: !!hideMark,
    brand_back_mode: backMode === 'custom' ? 'custom' : 'pagewright',
    brand_back_text: backText || null,
    brand_back_url: backUrl || null,
  };
  let uploaded = '';
  if (logo?.blob) {
    uploaded = `${uid}/brand/logo-${Date.now().toString(36)}.${logo.ext}`;
    await uploadObject(uploaded, logo.blob, logo.blob.type);
    row.brand_logo_path = uploaded;
  } else if (logo === null) {
    row.brand_logo_path = null;
  }
  const { data, error } = await client.from('profiles').update(row).eq('id', uid).select('id').single();
  if (error) {
    if (uploaded) client.storage.from(SUPABASE_BUCKET).remove([uploaded]).catch(() => {});
    if (missingColumn(error, /brand_/)) throw new Error(BRAND_SETUP);
    if (error.hint === 'pagewright_link') throw new Error(BAD_LINK);
    if (error.hint === 'pagewright_plan' || /needs the Pro plan/i.test(error.message || '')) throw new Error('Branding needs the Pro plan.');
    if (error.code === '23514') throw new Error('One of the branding values is not allowed. Check the colour and the link.');
    throw error;
  }
  if (uploaded || logo === null) {
    // The old logo file is no longer used.
    if (cur.logoPath && cur.logoPath !== uploaded) client.storage.from(SUPABASE_BUCKET).remove([cur.logoPath]).catch(() => {});
  }
  await loadProfile();
  authListeners.forEach((fn) => fn(getUser()));
  return getMyBranding();
}

/**
 * What readers see for a publisher: null unless the owner is on Pro or Team today and has set
 * something. Works without signing in; null as well until 0015 has run.
 */
export async function getBranding(owner) {
  if (!owner || !brandFn) return null;
  await init();
  const { data, error } = await client.rpc('owner_branding', { p_owner: owner });
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883' || /schema cache|does not exist|Could not find the function/i.test(error.message || '')) {
      brandFn = false;
      try { sessionStorage.setItem('pw-no-brandfn', '1'); } catch { /* private mode */ }
    }
    return null;
  }
  const b = Array.isArray(data) ? data[0] : data;
  if (!b) return null;
  return {
    accent: HEX_RE.test(b.color || '') ? b.color : '',
    logoUrl: b.logo_path ? publicUrl(b.logo_path) : '',
    hideMark: !!b.hide_mark,
    back: b.back_mode === 'custom' ? { text: b.back_text || '', url: /^https:\/\//i.test(b.back_url || '') ? b.back_url : '' } : null,
  };
}

/**
 * Sets or clears the price of a publication. Going on sale moves its files to the locked bucket
 * first; going free moves them back after the row changes, so a paid book is never public.
 */
export async function setPrice(pub, { price = null, currency = 'usd', previewPages = 3 } = {}) {
  await init();
  if (!session || session.user.id !== pub.owner) throw new Error('Only the publisher can set a price.');
  if (pub.teamId) throw new Error('Team books cannot be sold yet. Move it out of the team first.');
  if (!salesReady) throw new Error(SALE_SETUP);
  if (price != null && pub.visibility !== 'public') throw new Error('Publications for sale must be public.');
  const row = { price_cents: price, currency, preview_pages: previewPages };
  const goingPaid = price != null && pub.price == null;
  const goingFree = price == null && pub.price != null;
  if (goingPaid) await moveFiles(pub.owner, pub.id, true);
  const { data, error } = await pubQuery((cols) => client.from('publications').update(row).eq('id', pub.id).select(cols).single());
  if (error) {
    if (goingPaid) await moveFiles(pub.owner, pub.id, isLocked(pub)).catch((e) => console.warn('Could not move files back', e));
    if (error.hint === 'pagewright_sale') throw new Error(error.message);
    throw error;
  }
  if (goingFree && pub.visibility !== 'private') {
    await moveFiles(pub.owner, pub.id, false).catch((e) => {
      console.warn('Could not move files back to the public bucket', e);
      throw new Error('The price is removed, but some files did not move. Open My publications, edit it and Save to finish the move.');
    });
  }
  return (await withPrivateUrls([normalize(data)]))[0];
}

/** Sales of the signed-in publisher's books, newest first. */
export async function listMySales(limit = 200) {
  await init();
  if (!session) return [];
  const { data, error } = await client.from('purchases')
    .select('id, publication_id, amount_cents, currency, fee_cents, status, created_at, publications!inner(title, owner)')
    .eq('publications.owner', session.user.id).order('created_at', { ascending: false }).limit(limit);
  if (error) { if (missingTable(error)) return null; throw error; }
  return data.map((r) => ({ id: r.id, pubId: r.publication_id, title: r.publications?.title || '', amount: r.amount_cents, fee: r.fee_cents, currency: r.currency, status: r.status, date: r.created_at }));
}

/** Publications the signed-in reader has bought, newest first. */
export async function listMyPurchases() {
  await init();
  if (!session) return [];
  const { data, error } = await client.from('purchases').select('publication_id, created_at')
    .eq('buyer', session.user.id).eq('status', 'paid').order('created_at', { ascending: false });
  if (error) { if (missingTable(error)) return null; throw error; }
  const ids = [...new Set(data.map((r) => r.publication_id))];
  if (!ids.length) return [];
  const { data: rows, error: e2 } = await pubQuery((cols) => client.from('publications').select(cols).in('id', ids));
  if (e2) throw e2;
  const pubs = rows.map((r) => Object.assign(normalize(r), { purchased: true }));
  await withPrivateUrls(pubs);
  return ids.map((id) => pubs.find((p) => p.id === id)).filter(Boolean);
}

// ------------------------------------------------------------------ export and delete my data (0016_account_deletion.sql)
const DELETE_SETUP = 'Deleting your account needs the 0016 database update. See SETUP-SUPABASE.md, Account deletion (0016).';
const RUNNING_SUB = ['active', 'trialing', 'past_due', 'unpaid'];
const fnMissing = (e) => !!e && (e.code === 'PGRST202' || e.code === '42883' || /schema cache|Could not find the function/i.test(e.message || ''));
const day = () => new Date().toISOString().slice(0, 10);

/** Runs a read for the export. A missing table or a plan limit becomes { unavailable } instead of failing the whole export. */
async function exportPart(fn) {
  try { return await fn(); } catch (err) { return { unavailable: err?.message || 'Could not be read.' }; }
}

/**
 * Everything Pagewright holds about the signed-in user, as one plain object ready for JSON.
 * Read through the same calls the site uses; file links are public, or signed for six hours for
 * private publications and books for sale.
 */
export async function exportMyData() {
  await init();
  if (!session) throw new Error('Sign in first.');
  const uid = session.user.id;
  const prof = await getMyProfile();
  const pubs = await myPubs();
  const publications = [];
  for (const p of pubs) {
    const pages = await exportPart(() => getPages(p));
    publications.push({
      id: p.id, kind: p.kind, title: p.title, description: p.description, category: p.category,
      status: p.status, visibility: p.visibility, page_count: p.pages, views: p.views,
      allow_download: p.allowDownloadSetting, allow_share: p.allowShare,
      price_cents: p.price, currency: p.currency, created_at: p.date,
      cover_url: p.coverUrl || null, original_file_url: p.downloadUrl || (p.originalPath ? publicUrl(p.originalPath) : null),
      pages: Array.isArray(pages) ? pages.map((x, i) => ({
        number: i + 1, type: x.type, file_url: x.src || null, thumbnail_url: x.thumb || null, poster_url: x.poster || null,
        width: x.width ?? null, height: x.height ?? null, duration_seconds: x.duration ?? null,
        links: x.links || [], embed: x.embed || null, original_url: x.original?.src || null,
      })) : pages,
    });
  }
  const comments = await exportPart(async () => {
    const run = (cols) => client.from('comments').select(cols).eq('author', uid).order('created_at').limit(5000);
    let { data, error } = await run('id, publication_id, body, page, x, y, created_at');
    if (missingColumn(error, PIN_COLS)) ({ data, error } = await run('id, publication_id, body, page, created_at'));
    if (missingTable(error)) return [];
    if (error) throw error;
    return data;
  });
  const collections = await exportPart(async () => {
    const list = await listCollections(uid);
    return (list || []).map((x) => ({ id: x.id, title: x.title, description: x.description, publication_ids: x.items }));
  });
  const purchases = await exportPart(async () => {
    const { data, error } = await client.from('purchases')
      .select('id, publication_id, amount_cents, currency, fee_cents, status, created_at, livemode')
      .eq('buyer', uid).order('created_at', { ascending: false }).limit(5000);
    if (missingTable(error)) return [];
    if (error) throw error;
    return data;
  });
  // Sales carry amounts and dates only; buyer details are not shown to sellers, so none are exported.
  const sales = await exportPart(async () => {
    const list = await listMySales(5000);
    return (list || []).map((s) => ({ id: s.id, publication_id: s.pubId, title: s.title, amount_cents: s.amount, fee_cents: s.fee, currency: s.currency, status: s.status, date: s.date }));
  });
  const subscription = await exportPart(async () => (await billingStatus()) || { note: 'Plan billing is not set up in this database.' });
  const stats = await exportPart(async () => getStats(null, 3650));
  return {
    exported_at: new Date().toISOString(),
    about: 'Your Pagewright data. Sign-in details (email, password) are held by your shared reupd login, not by Pagewright, and are not included. File links in private publications expire after about six hours.',
    account_id: uid,
    sign_in_email: session.user.email || null,
    profile: prof,
    publications, comments, collections, purchases, sales, subscription, stats,
  };
}

/** Starts a browser download of `data` as pretty JSON. Returns the file name. */
export function downloadJson(data, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return name;
}

export async function exportMyDataFile() {
  const data = await exportMyData();
  return downloadJson(data, `pagewright-data-${data.profile?.handle || 'account'}-${day()}.json`);
}

/**
 * What stands in the way of deleting the account, read from the database (0016) and from billing:
 * { ready, subscription (status or null), buyers (books with buyers), seller (Stripe connected) }.
 * ready is false until 0016 has run.
 */
export async function getDeletionCheck() {
  await init();
  if (!session) throw new Error('Sign in first.');
  const { data, error } = await client.rpc('my_deletion_blockers');
  if (error) {
    if (fnMissing(error)) return { ready: false, subscription: null, buyers: 0, seller: false, teamMembers: 0 };
    throw error;
  }
  const bill = await billingStatus().catch(() => null);
  const billSub = bill && RUNNING_SUB.includes(bill.status) ? bill.status : null;
  return {
    ready: true,
    subscription: data?.subscription_status || billSub,
    buyers: Number(data?.books_with_buyers) || 0,
    seller: !!data?.seller_connected,
    // Other people on a team the user owns (0017); deleting would end the team's access to its files.
    teamMembers: Number(data?.team_members_other) || 0,
  };
}

/** Deletes every file under `prefix` (a folder), including files in nested folders. */
async function removeTree(prefix, bucketName, depth = 0) {
  if (depth > 6) return;
  const bucket = client.storage.from(bucketName);
  for (let guard = 0; guard < 50; guard++) {
    const { data, error } = await bucket.list(prefix, { limit: 1000 });
    if (error) throw error;
    if (!data?.length) return;
    const files = data.filter((f) => f.id).map((f) => `${prefix}/${f.name}`);
    for (const dir of data.filter((f) => !f.id)) await removeTree(`${prefix}/${dir.name}`, bucketName, depth + 1);
    if (files.length) {
      const { error: rmErr } = await bucket.remove(files);
      if (rmErr) throw rmErr;
    }
    if (data.length < 1000) return;
  }
}

/**
 * Deletes the signed-in user's Pagewright data: publications (files, then rows), every other
 * file under their own folder in both buckets, then the remaining rows through delete_my_data().
 * The shared sign-in is not touched; this only ends this browser's session. Checks first and
 * throws before deleting anything if a subscription is running, books have buyers, or 0016 is missing.
 */
export async function deleteMyAccount(onProgress = () => {}) {
  await init();
  if (!session) throw new Error('Sign in first.');
  const uid = session.user.id;
  const check = await getDeletionCheck();
  if (!check.ready) throw new Error(DELETE_SETUP);
  if (check.subscription) throw new Error('Your plan subscription is still running. Cancel it under Manage billing first.');
  if (check.buyers) throw new Error('People have bought some of your publications, so your account cannot be deleted here. Contact reupd.business@gmail.com.');
  // Checked before any file is removed: the owner's folder holds the team's files.
  if (check.teamMembers) throw new Error('Your team still has other members. Remove your team members or dissolve the team first (Dashboard, Team).');
  // Close the window where someone accepts an invitation while the files are being deleted:
  // pending invitations of the user's own team go first, then the member count is checked again.
  if ((await myTeamRoles(true)).some((r) => r.role === 'owner')) {
    for (const inv of await listTeamInvites((await myTeamRoles()).find((r) => r.role === 'owner').team_id).catch(() => [])) await cancelInvite(inv.id).catch(() => {});
    if ((await getDeletionCheck()).teamMembers) throw new Error('Your team still has other members. Remove your team members or dissolve the team first (Dashboard, Team).');
  }
  const pubs = await myPubs();
  for (let i = 0; i < pubs.length; i++) {
    onProgress(`Deleting publication ${i + 1} of ${pubs.length}`);
    await deletePub(pubs[i]);
  }
  onProgress('Deleting your other files');
  // Only ever your own folder: the storage policies require it too.
  if (!UUID.test(uid)) throw new Error('Could not tell which folder is yours.');
  await removeTree(uid, SUPABASE_BUCKET);
  await removeTree(uid, PRIVATE_BUCKET);
  onProgress('Deleting your account data');
  const { error } = await client.rpc('delete_my_data');
  if (error) {
    if (fnMissing(error)) throw new Error(DELETE_SETUP);
    throw error;
  }
  profile = null;
  // Local only: the shared login keeps working for other reupd services and other devices.
  await client.auth.signOut({ scope: 'local' });
}
