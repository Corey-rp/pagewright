// Pagewright: share preview pages, so a shared book shows its own cover, title and description.
//
// Link previews (Facebook, X, Slack, iMessage, LinkedIn) are built by crawlers that read the
// page's <head> and never run JavaScript, so the single-page app can only ever show one generic
// card. This writes a small static page per PUBLIC book at p/<id>/index.html with that book's
// own og: tags; people who open it are sent straight on to the reader.
//
// Only public, published books are read, the same way an anonymous visitor reads them (publishable
// key, same visibility filter as the Explore page). Unlisted and private books never get a page,
// and a page whose book is no longer public is deleted.
//
// Run before every push:   node tools/share-pages.mjs

import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://corey-rp.github.io/pagewright/';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Card images are drawn with headless Chrome (CHROME env var overrides the path) and converted
// to JPG with sharp, which tools/package.json already lists (run `npm install` in tools/ once).
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
if (!existsSync(CHROME)) { console.error(`Chrome not found at ${CHROME}. Install Chrome or set the CHROME environment variable to chrome.exe.`); process.exit(1); }
let sharp;
try { sharp = (await import('sharp')).default; } catch { console.error('sharp is missing. Run `npm install` inside the tools folder first.'); process.exit(1); }
const CARD_VERSION = '1'; // bump when the card design changes, to redraw every card

// Read the public settings from js/config.js (the same values the app uses).
const cfg = readFileSync(join(root, 'js/config.js'), 'utf8');
const pick = (name) => cfg.match(new RegExp(`export const ${name}\\s*=\\s*'([^']*)'`))?.[1] || '';
const URL_BASE = pick('SUPABASE_URL');
const KEY = pick('SUPABASE_ANON_KEY');
const SCHEMA = pick('SUPABASE_SCHEMA');
const BUCKET = pick('SUPABASE_BUCKET');
if (!URL_BASE || !KEY || !SCHEMA || !BUCKET) { console.error('js/config.js is missing the Supabase settings.'); process.exit(1); }
if (/service_role/i.test(KEY)) { console.error('Refusing to run with a service_role key.'); process.exit(1); }

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const trim = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}\u2026`);
const publicUrl = (path) => `${URL_BASE}/storage/v1/object/public/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`;

// Same query as listPubs() in js/cloud.js: published and public only. price_cents is read so
// books for sale (whose covers are locked) fall back to the site card.
const BASE_COLS = 'id, kind, title, description, cover_path, status, visibility, profiles!publications_owner_fkey(handle, display_name)';
async function fetchRows(cols) {
  const q = `select=${encodeURIComponent(cols)}&status=eq.published&visibility=eq.public&order=created_at.desc&limit=1000`;
  return fetch(`${URL_BASE}/rest/v1/publications?${q}`, {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Accept-Profile': SCHEMA },
  });
}
let res = await fetchRows(`${BASE_COLS}, price_cents`);
if (!res.ok) {
  const body = await res.text();
  if (/price_cents/.test(body)) res = await fetchRows(BASE_COLS);
  else { console.error(`Supabase answered ${res.status}: ${body}`); process.exit(1); }
}
if (!res.ok) { console.error(`Supabase answered ${res.status}: ${await res.text()}`); process.exit(1); }
const rows = await res.json();

// Belt and braces: re-check every row, so nothing non-public can ever be written.
const books = rows.filter((r) => r.visibility === 'public' && r.status === 'published' && UUID.test(r.id));

function page(r) {
  const id = r.id.toLowerCase();
  const prof = (Array.isArray(r.profiles) ? r.profiles[0] : r.profiles) || {};
  const publisher = clean(prof.display_name || prof.handle || 'Independent');
  const title = clean(r.title) || 'Untitled';
  const isVideo = r.kind === 'video';
  const desc = trim(clean(r.description) || `A ${isVideo ? 'video' : 'flipbook'} by ${publisher} on Pagewright`, 200);
  const image = `${SITE}p/${id}/card.jpg`;
  const alt = `Cover of ${title}`;
  const share = `${SITE}p/${id}/`;
  const read = `${SITE}#/read/${id}`;
  const full = `${title} | Pagewright`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(full)}</title>
  <meta name="description" content="${esc(desc)}">
  <link rel="canonical" href="${read}">
  <meta property="og:type" content="${isVideo ? 'video.other' : 'book'}">
  <meta property="og:site_name" content="Pagewright">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:url" content="${share}">
  <meta property="og:image" content="${esc(image)}">
  <meta property="og:image:type" content="image/jpeg">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${esc(alt)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(desc)}">
  <meta name="twitter:image" content="${esc(image)}">
  <meta name="twitter:image:alt" content="${esc(alt)}">
  <meta http-equiv="refresh" content="0; url=../../#/read/${id}">
  <script>location.replace('../../#/read/${id}');</script>
  <style>
    body { margin: 0; padding: 12vh 1.5rem; background: #faf8f4; color: #1d1b18; font: 1rem/1.5 system-ui, sans-serif; text-align: center; }
    h1 { font: 600 2rem/1.2 Georgia, 'Times New Roman', serif; margin: 0 0 1rem; }
    a { color: #b3261e; }
  </style>
</head>
<body>
  <h1>${esc(title)}</h1>
  <p><a href="../../#/read/${id}">${isVideo ? 'Watch this video' : 'Open this book'} on Pagewright</a></p>
</body>
</html>
`;
}

const LOGO = pathToFileURL(join(root, 'images/logo/pagewright-mark-512.png')).href;
const cardInfo = (r) => {
  const prof = (Array.isArray(r.profiles) ? r.profiles[0] : r.profiles) || {};
  // Covers of books for sale sit in a locked bucket, so those cards show the title only.
  const cover = r.cover_path && r.price_cents == null ? publicUrl(r.cover_path) : '';
  return { title: clean(r.title) || 'Untitled', by: clean(prof.display_name || prof.handle || 'Independent'), cover };
};
const cardHash = (c) => createHash('sha256').update(JSON.stringify([CARD_VERSION, c.title, c.by, c.cover])).digest('hex').slice(0, 12);
function cardHtml(c) {
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600&family=Inter:wght@400;500;600&display=swap">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; background: #F5F1E8; }
  body { position: relative; font-family: 'Inter', system-ui, sans-serif; color: #1d1b18; }
  .rule { position: absolute; left: 0; right: 0; top: 0; height: 10px; background: #C8321E; }
  .brand { position: absolute; left: 64px; top: 48px; display: flex; align-items: center; gap: 12px; font-size: 26px; font-weight: 600; }
  .brand img { width: 44px; height: 44px; }
  .text { position: absolute; left: 64px; top: 140px; bottom: 64px; width: ${c.cover ? 560 : 1070}px; display: flex; flex-direction: column; justify-content: center; }
  h1 { margin: 0 0 28px; font: 600 ${c.cover ? 64 : 84}px/1.1 'Fraunces', Georgia, serif; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .by { font-size: 30px; color: #5b564e; }
  .cover { position: absolute; right: 72px; top: 77px; width: 440px; height: 520px; display: flex; align-items: center; justify-content: center; }
  .cover img { max-width: 440px; max-height: 520px; display: block; box-shadow: 0 18px 40px rgba(40,30,20,.28), 0 2px 6px rgba(40,30,20,.18); }
</style></head><body>
<div class="rule"></div>
<div class="brand"><img src="${LOGO}" alt="">Pagewright</div>
<div class="text"><h1>${esc(c.title)}</h1><div class="by">by ${esc(c.by)}</div></div>
${c.cover ? `<div class="cover"><img src="${esc(c.cover)}" alt=""></div>` : ''}
</body></html>`;
}
function renderCard(c, outJpg) {
  const tmp = join(tmpdir(), `pagewright-card-${process.pid}`);
  mkdirSync(tmp, { recursive: true });
  const html = join(tmp, 'card.html');
  const png = join(tmp, 'card.png');
  writeFileSync(html, cardHtml(c));
  const run = spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=1200,630', '--virtual-time-budget=10000', `--screenshot=${png}`, pathToFileURL(html).href], { encoding: 'utf8', timeout: 90000 });
  if (!existsSync(png)) throw new Error(`Chrome did not draw the card for "${c.title}": ${run.stderr || run.error || 'no output'}`);
  return sharp(png).resize(1200, 630).jpeg({ quality: 85 }).toFile(outJpg).finally(() => rmSync(tmp, { recursive: true, force: true }));
}

const pDir = join(root, 'p');
mkdirSync(pDir, { recursive: true });
const keep = new Set();
const written = [];
for (const r of books) {
  const id = r.id.toLowerCase();
  keep.add(id);
  mkdirSync(join(pDir, id), { recursive: true });
  const c = cardInfo(r);
  const hash = cardHash(c);
  const pagePath = join(pDir, id, 'index.html');
  const jpg = join(pDir, id, 'card.jpg');
  const old = existsSync(pagePath) ? readFileSync(pagePath, 'utf8').match(/<!-- card:(\w+) -->/)?.[1] : '';
  const drew = old !== hash || !existsSync(jpg);
  if (drew) await renderCard(c, jpg);
  writeFileSync(pagePath, page(r).replace('<head>', `<head>\n  <!-- card:${hash} -->`));
  written.push(`${id}  ${clean(r.title)}${drew ? '  (card drawn)' : '  (card kept)'}`);
}

const removed = [];
for (const name of readdirSync(pDir, { withFileTypes: true })) {
  if (name.isDirectory() && UUID.test(name.name) && !keep.has(name.name.toLowerCase())) {
    rmSync(join(pDir, name.name), { recursive: true, force: true });
    removed.push(name.name);
  }
}

writeFileSync(join(pDir, 'index.html'), `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Pagewright</title>
  <meta name="robots" content="noindex">
  <meta http-equiv="refresh" content="0; url=../#/explore">
  <script>location.replace('../#/explore');</script>
</head>
<body>
  <p><a href="../#/explore">Explore Pagewright</a></p>
</body>
</html>
`);

console.log(`Wrote ${written.length} share page${written.length === 1 ? '' : 's'}:`);
written.forEach((w) => console.log(`  p/${w}`));
console.log(removed.length ? `Removed ${removed.length} stale: ${removed.join(', ')}` : 'Removed 0 stale pages.');
console.log('Wrote p/index.html');
