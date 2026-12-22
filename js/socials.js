// Publisher social links. Each network accepts a handle (@name or name) or a full URL on one of
// its own hosts, and is stored as one canonical https URL. Stored values are normalised again
// before they are shown, so only URLs that pass this allowlist are ever rendered.
//   normalizeSocial(key, text) -> '' (empty) | canonical URL; throws Error with a readable message
//   cleanSocials(obj) -> { key: url } with every invalid entry dropped
//   socialLinksHtml(socials, name) -> a list of labelled icon links, or ''
import { glyph } from './embeds.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const set = (...a) => new Set(a);

// handle: what a bare handle may look like; fromPath: canonical URL from the path parts of a URL.
export const NETWORKS = [
  {
    key: 'instagram', label: 'Instagram', placeholder: '@name or instagram.com/name',
    hosts: set('instagram.com', 'www.instagram.com'),
    handle: /^[A-Za-z0-9._]{1,30}$/,
    url: (h) => `https://www.instagram.com/${h}/`,
    fromPath: (s, n) => (s.length === 1 && n.handle.test(s[0]) && !['p', 'reel', 'reels', 'explore', 'accounts', 'stories'].includes(s[0]) ? n.url(s[0]) : null),
  },
  {
    key: 'tiktok', label: 'TikTok', placeholder: '@name or tiktok.com/@name',
    hosts: set('tiktok.com', 'www.tiktok.com', 'm.tiktok.com'),
    handle: /^[A-Za-z0-9._]{2,24}$/,
    url: (h) => `https://www.tiktok.com/@${h}`,
    fromPath: (s, n) => (s.length === 1 && s[0].startsWith('@') && n.handle.test(s[0].slice(1)) ? n.url(s[0].slice(1)) : null),
  },
  {
    key: 'youtube', label: 'YouTube', placeholder: '@channel or youtube.com/@channel',
    hosts: set('youtube.com', 'www.youtube.com', 'm.youtube.com'),
    handle: /^[A-Za-z0-9._-]{3,30}$/,
    url: (h) => `https://www.youtube.com/@${h}`,
    fromPath: (s, n) => {
      if (s.length === 1 && s[0].startsWith('@') && n.handle.test(s[0].slice(1))) return n.url(s[0].slice(1));
      if (s.length === 2 && s[0] === 'channel' && /^UC[A-Za-z0-9_-]{22}$/.test(s[1])) return `https://www.youtube.com/channel/${s[1]}`;
      if (s.length === 2 && (s[0] === 'c' || s[0] === 'user') && /^[A-Za-z0-9._-]{1,100}$/.test(s[1])) return `https://www.youtube.com/${s[0]}/${s[1]}`;
      return null;
    },
  },
  {
    key: 'x', label: 'X', placeholder: '@name or x.com/name',
    hosts: set('x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'),
    handle: /^[A-Za-z0-9_]{1,15}$/,
    url: (h) => `https://x.com/${h}`,
    fromPath: (s, n) => (s.length === 1 && n.handle.test(s[0]) && !['home', 'i', 'search', 'explore', 'settings', 'intent', 'share'].includes(s[0].toLowerCase()) ? n.url(s[0]) : null),
  },
  {
    key: 'facebook', label: 'Facebook', placeholder: 'facebook.com/yourpage',
    hosts: set('facebook.com', 'www.facebook.com', 'm.facebook.com', 'fb.com', 'www.fb.com'),
    handle: /^[A-Za-z0-9.]{5,50}$/,
    url: (h) => `https://www.facebook.com/${h}`,
    fromPath: (s, n, u) => {
      if (s.length === 1 && s[0] === 'profile.php') { const id = u.searchParams.get('id'); return id && /^\d{5,20}$/.test(id) ? `https://www.facebook.com/profile.php?id=${id}` : null; }
      return s.length === 1 && n.handle.test(s[0]) && !['sharer', 'share', 'groups', 'events', 'watch', 'login', 'home.php'].includes(s[0].toLowerCase()) ? n.url(s[0]) : null;
    },
  },
  {
    key: 'linkedin', label: 'LinkedIn', placeholder: 'linkedin.com/in/name',
    hosts: set('linkedin.com', 'www.linkedin.com'),
    handle: /^[A-Za-z0-9_-]{3,100}$/,
    url: (h) => `https://www.linkedin.com/in/${h}`,
    fromPath: (s, n) => (s.length === 2 && ['in', 'company', 'school'].includes(s[0]) && n.handle.test(s[1]) ? `https://www.linkedin.com/${s[0]}/${s[1]}` : null),
  },
  {
    key: 'threads', label: 'Threads', placeholder: '@name or threads.com/@name',
    hosts: set('threads.net', 'www.threads.net', 'threads.com', 'www.threads.com'),
    handle: /^[A-Za-z0-9._]{1,30}$/,
    url: (h) => `https://www.threads.com/@${h}`,
    fromPath: (s, n) => (s.length === 1 && s[0].startsWith('@') && n.handle.test(s[0].slice(1)) ? n.url(s[0].slice(1)) : null),
  },
  {
    key: 'website', label: 'Website', placeholder: 'https://example.com',
  },
];
export const NETWORK_KEYS = NETWORKS.map((n) => n.key);
const byKey = Object.fromEntries(NETWORKS.map((n) => [n.key, n]));

function website(raw) {
  if (!/^https:\/\//i.test(raw)) throw new Error('Use a full address that starts with https://');
  let u;
  try { u = new URL(raw); } catch { throw new Error('That is not a valid web address.'); }
  if (u.protocol !== 'https:' || u.username || u.password) throw new Error('Use a plain https:// address without a user name or password.');
  const h = u.hostname.toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) || /^\d+(\.\d+){3}$/.test(h) || h.endsWith('.local')) throw new Error('Use a public web address, such as https://example.com');
  if (u.href.length > 300) throw new Error('That address is too long.');
  return u.href;
}

/** Normalises one entry. Empty input returns ''. Throws Error with a message for the form. */
export function normalizeSocial(key, text) {
  const n = byKey[key];
  if (!n) throw new Error('Unknown network.');
  const raw = String(text ?? '').trim();
  if (!raw) return '';
  if (raw.length > 300 || /[\s<>"'`\\]/.test(raw) || /[\u0000-\u001f\u007f]/.test(raw)) throw new Error(`That is not a valid ${n.label} handle or link.`);
  if (key === 'website') return website(raw);
  // A bare handle: "@name" or "name" (no dots-as-domain, no slashes).
  const bare = raw.replace(/^@/, '');
  if (!raw.includes('/') && !/\.(com|net|be)$/i.test(bare) && n.handle.test(bare)) return n.url(bare);
  const scheme = raw.match(/^([a-z][a-z0-9+.-]*):/i);
  if (scheme && !/^https?$/i.test(scheme[1])) throw new Error(`Use your ${n.label} handle or a link to your ${n.label} profile.`);
  let u;
  try { u = new URL(scheme ? raw : `https://${raw}`); } catch { throw new Error(`That is not a valid ${n.label} handle or link.`); }
  if (u.username || u.password || u.port || !n.hosts.has(u.hostname.toLowerCase())) {
    throw new Error(`That is not a ${n.label} link. Use your handle (@name) or a link on ${[...n.hosts][0]}.`);
  }
  const out = n.fromPath(u.pathname.split('/').filter(Boolean), n, u);
  if (!out) throw new Error(`That ${n.label} link is not a profile. Use your handle (@name) or your profile link.`);
  return out;
}

/** Keeps only known keys whose value normalises to itself or to a valid URL. */
export function cleanSocials(obj) {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const key of NETWORK_KEYS) {
    const v = obj[key];
    if (typeof v !== 'string' || !v) continue;
    try { const url = normalizeSocial(key, v); if (url && /^https:\/\//.test(url)) out[key] = url; } catch { /* drop */ }
  }
  return out;
}

/** Row of labelled icon links. `name` is the publisher's display name (for accessible names). */
export function socialLinksHtml(socials, name, owner = '', cls = '') {
  const clean = cleanSocials(socials);
  // A website is only shown exactly as it was saved, or the link check could not find it again.
  if (clean.website !== socials?.website) delete clean.website;
  const keys = NETWORK_KEYS.filter((k) => clean[k]);
  if (!keys.length) return '';
  const who = String(name || 'Publisher');
  return `<ul class="socials ${esc(cls)}" aria-label="${esc(`${who} elsewhere`)}">${keys.map((k) => {
    const n = byKey[k];
    const label = k === 'website' ? `${who}'s website` : `${who} on ${n.label}`;
    // The website can be anything, so it opens through the notice in leave.js. The networks cannot.
    if (k === 'website') return `<li><button class="socials__link" type="button" data-out="${esc(clean[k])}" data-out-owner="${esc(owner)}" aria-haspopup="dialog" aria-label="${esc(label)}" title="${esc(label)}">${glyph(k)}<span>${esc(n.label)}</span></button></li>`;
    return `<li><a class="socials__link" href="${esc(clean[k])}" target="_blank" rel="me noopener noreferrer nofollow ugc" aria-label="${esc(label)}" title="${esc(label)}">${glyph(k)}<span>${esc(n.label)}</span></a></li>`;
  }).join('')}</ul>`;
}
