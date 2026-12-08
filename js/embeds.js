// Social posts as flipbook pages. A pasted link is parsed against a strict allowlist of hosts and
// path shapes; the post id is checked with a tight pattern, and every player URL is built here
// from that id. The pasted text itself is never used as an iframe src.
//   parseEmbed(text) -> { provider, id, url, kind } or throws EmbedError with a readable message
//   embedFrom({ provider, id, url }) -> the same object re-parsed from stored data, or null
//   PROVIDERS[provider] -> { name, aspect(e), src(e), thumb(e), allow }
// No DOM access, so it can be unit-tested in Node.

export class EmbedError extends Error {}

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{6,12}$/;
const IG_ID = /^[A-Za-z0-9_-]{5,40}$/;
const IG_USER = /^[A-Za-z0-9._]{1,30}$/;
const TT_ID = /^\d{8,25}$/;
const TT_USER = /^[A-Za-z0-9._]{1,40}$/;
const X_ID = /^\d{1,25}$/;
const X_USER = /^[A-Za-z0-9_]{1,15}$/;
const SP_ID = /^[A-Za-z0-9]{22}$/;
const SP_TYPES = new Set(['track', 'album', 'playlist', 'episode', 'show']);
const SC_SLUG = /^[a-z0-9_-]{1,100}$/i;
const SC_RESERVED = new Set(['discover', 'search', 'stream', 'you', 'upload', 'charts', 'pages', 'settings', 'tags', 'people', 'messages', 'notifications', 'terms-of-use', 'mobile', 'popular', 'jobs', 'imprint', 'feed']);

const host = (...names) => new Set(names);
const HOSTS = {
  youtube: host('youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'),
  youtu: host('youtu.be'),
  vimeo: host('vimeo.com', 'www.vimeo.com', 'player.vimeo.com'),
  instagram: host('instagram.com', 'www.instagram.com'),
  tiktok: host('tiktok.com', 'www.tiktok.com', 'm.tiktok.com'),
  x: host('x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'),
  spotify: host('open.spotify.com'),
  soundcloud: host('soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'),
};
// Short links that redirect somewhere we cannot see from the browser.
const SHORT = {
  'vm.tiktok.com': 'TikTok', 'vt.tiktok.com': 'TikTok', 't.co': 'X', 'on.soundcloud.com': 'SoundCloud',
  'spotify.link': 'Spotify', 'spoti.fi': 'Spotify', 'instagr.am': 'Instagram', 'fb.watch': 'Facebook',
};

export const PROVIDERS = {
  youtube: {
    name: 'YouTube', video: true,
    aspect: (e) => (e.kind === 'short' ? 9 / 16 : 16 / 9),
    src: (e) => `https://www.youtube-nocookie.com/embed/${e.id}`,
    thumb: (e) => `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`,
  },
  vimeo: {
    name: 'Vimeo', video: true,
    aspect: () => 16 / 9,
    src: (e) => `https://player.vimeo.com/video/${e.id}`,
  },
  instagram: {
    name: 'Instagram',
    aspect: () => 4 / 5.6,
    src: (e) => `https://www.instagram.com/${e.kind === 'reel' ? 'reel' : 'p'}/${e.id}/embed`,
  },
  tiktok: {
    name: 'TikTok', video: true,
    aspect: () => 9 / 16.5,
    src: (e) => `https://www.tiktok.com/embed/v2/${e.id}`,
  },
  x: {
    name: 'X',
    aspect: () => 4 / 5,
    src: (e) => `https://platform.twitter.com/embed/Tweet.html?id=${e.id}`,
  },
  spotify: {
    name: 'Spotify',
    // Track and episode use Spotify's compact player. Lists need about 352px of height before
    // Spotify shows the track list, so they get a tall frame.
    aspect: (e) => (e.kind === 'track' || e.kind === 'episode' ? 2.4 : 0.72),
    src: (e) => `https://open.spotify.com/embed/${e.kind}/${e.id}`,
  },
  soundcloud: {
    name: 'SoundCloud',
    aspect: () => 1.2,
    src: (e) => `https://w.soundcloud.com/player/?url=${encodeURIComponent(e.url)}&visual=true`,
  },
};
// Permissions delegated to the iframe: media playback for players, nothing for posts.
export const allowFor = (provider) => (PROVIDERS[provider]?.video || provider === 'spotify' || provider === 'soundcloud'
  ? 'autoplay; encrypted-media; picture-in-picture; fullscreen' : 'fullscreen');
export const SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-presentation';

const fail = (msg) => { throw new EmbedError(msg); };
const SUPPORTED = 'Paste a link to a YouTube or Vimeo video, an Instagram post or reel, a TikTok video, an X post, a Spotify track, album, playlist or episode, or a SoundCloud track.';

/** Parses a pasted link. Throws EmbedError when it is not a supported post. */
export function parseEmbed(text) {
  let raw = String(text ?? '').trim();
  if (!raw) fail('Paste a link first.');
  if (raw.length > 500) fail('That link is too long.');
  if (/[\s<>"'`\\]/.test(raw) || /[\u0000-\u001f\u007f]/.test(raw)) fail('That does not look like a link. Copy the address from the post and paste it here.');
  const scheme = raw.match(/^([a-z][a-z0-9+.-]*):/i);
  if (scheme && !/^https?$/i.test(scheme[1])) fail('Only https links can be added.');
  if (!scheme) raw = `https://${raw.replace(/^\/+/, '')}`;
  let u;
  try { u = new URL(raw); } catch { fail('That does not look like a link. Copy the address from the post and paste it here.'); }
  if (u.protocol !== 'https:') fail('Only https links can be added. Use the address that starts with https://.');
  if (u.username || u.password || u.port) fail('That link has parts that are not allowed (a user name, password or port).');
  const h = u.hostname.toLowerCase();
  if (SHORT[h] || (HOSTS.tiktok.has(h) && /^\/t\//.test(u.pathname))) {
    fail(`This is a ${SHORT[h] || 'TikTok'} short link. Open the link and copy the full address from your browser, then paste that here.`);
  }
  const seg = u.pathname.split('/').filter(Boolean);
  const bad = (name) => fail(`That ${name} link is not a single post we can show. ${SUPPORTED}`);

  if (HOSTS.youtube.has(h) || HOSTS.youtu.has(h)) {
    let id = null;
    let kind = 'video';
    if (HOSTS.youtu.has(h)) id = seg[0];
    else if (seg[0] === 'watch' && seg.length === 1) id = u.searchParams.get('v');
    else if (['shorts', 'embed', 'live', 'v'].includes(seg[0]) && seg.length === 2) { id = seg[1]; if (seg[0] === 'shorts') kind = 'short'; }
    if (!id || !YT_ID.test(id)) bad('YouTube');
    return { provider: 'youtube', id, kind, url: kind === 'short' ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}` };
  }
  if (HOSTS.vimeo.has(h)) {
    let id = null;
    if (h === 'player.vimeo.com') id = seg[0] === 'video' && seg.length === 2 ? seg[1] : null;
    else if (seg.length === 1) id = seg[0];
    else if (seg[0] === 'channels' && seg.length === 3) id = seg[2];
    else if (seg[0] === 'groups' && seg[2] === 'videos' && seg.length === 4) id = seg[3];
    if (!id || !VIMEO_ID.test(id)) bad('Vimeo');
    return { provider: 'vimeo', id, kind: 'video', url: `https://vimeo.com/${id}` };
  }
  if (HOSTS.instagram.has(h)) {
    // /p/ID, /reel/ID, /reels/ID, /tv/ID, optionally after a username (/name/p/ID).
    const s = seg.length >= 3 && IG_USER.test(seg[0]) && ['p', 'reel', 'reels', 'tv'].includes(seg[1]) ? seg.slice(1) : seg;
    const type = { p: 'p', tv: 'p', reel: 'reel', reels: 'reel' }[s[0]];
    if (!type || s.length !== 2 || !IG_ID.test(s[1])) bad('Instagram');
    return { provider: 'instagram', id: s[1], kind: type, url: `https://www.instagram.com/${type}/${s[1]}/` };
  }
  if (HOSTS.tiktok.has(h)) {
    const user = seg[0]?.startsWith('@') ? seg[0].slice(1) : null;
    if (!user || !TT_USER.test(user) || seg[1] !== 'video' || seg.length !== 3 || !TT_ID.test(seg[2])) bad('TikTok');
    return { provider: 'tiktok', id: seg[2], kind: 'video', url: `https://www.tiktok.com/@${user}/video/${seg[2]}` };
  }
  if (HOSTS.x.has(h)) {
    const ok = seg.length >= 3 && X_USER.test(seg[0]) && (seg[1] === 'status' || seg[1] === 'statuses') && X_ID.test(seg[2])
      && (seg.length === 3 || (seg.length === 5 && /^(photo|video)$/.test(seg[3]) && /^\d$/.test(seg[4])));
    if (!ok) bad('X');
    return { provider: 'x', id: seg[2], kind: 'post', url: `https://x.com/${seg[0]}/status/${seg[2]}` };
  }
  if (HOSTS.spotify.has(h)) {
    const s = seg[0] && /^intl-[a-z]{2}(-[a-z]{2})?$/i.test(seg[0]) ? seg.slice(1) : seg[0] === 'embed' ? seg.slice(1) : seg;
    if (s.length !== 2 || !SP_TYPES.has(s[0]) || !SP_ID.test(s[1])) bad('Spotify');
    return { provider: 'spotify', id: s[1], kind: s[0], url: `https://open.spotify.com/${s[0]}/${s[1]}` };
  }
  if (HOSTS.soundcloud.has(h)) {
    const isSet = seg.length === 3 && seg[1] === 'sets';
    const ok = (seg.length === 2 || isSet) && SC_SLUG.test(seg[0]) && SC_SLUG.test(seg[seg.length - 1]) && !SC_RESERVED.has(seg[0].toLowerCase())
      && (isSet || !['sets', 'likes', 'tracks', 'albums', 'reposts', 'followers', 'following', 'comments', 'popular-tracks'].includes(seg[1].toLowerCase()));
    if (!ok) bad('SoundCloud');
    const id = seg.join('/').toLowerCase();
    return { provider: 'soundcloud', id, kind: isSet ? 'set' : 'track', url: `https://soundcloud.com/${id}` };
  }
  return fail(`Links from ${h} are not supported. ${SUPPORTED}`);
}

/** Re-validates stored embed data. Returns the parsed embed, or null if anything does not match. */
export function embedFrom(data) {
  if (!data?.provider || !data?.id || !data?.url || !PROVIDERS[data.provider]) return null;
  try {
    const e = parseEmbed(data.url);
    return e.provider === data.provider && e.id === data.id ? e : null;
  } catch {
    return null;
  }
}

export const providerName = (p) => PROVIDERS[p]?.name || 'External';

const KIND_WORD = {
  youtube: (k) => (k === 'short' ? 'Short' : 'video'),
  vimeo: () => 'video',
  instagram: (k) => (k === 'reel' ? 'reel' : 'post'),
  tiktok: () => 'video',
  x: () => 'post',
  spotify: (k) => (SP_TYPES.has(k) ? k : 'link'),
  soundcloud: (k) => (k === 'set' ? 'playlist' : 'track'),
};
/** What a link page holds, in words: "Spotify playlist", "Instagram reel", "YouTube video". */
export function embedLabel(data) {
  const e = data?.kind ? data : embedFrom(data);
  const p = e?.provider || data?.provider;
  return `${providerName(p)} ${KIND_WORD[p]?.(e?.kind) || 'link'}`;
}

// Simple monochrome glyphs drawn for Pagewright (not brand assets). Stroke style like ui.js icons.
export const GLYPHS = {
  youtube: '<rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10 9.2l5 2.8-5 2.8z"/>',
  vimeo: '<path d="M3 9l1.6 1.2C6 8.9 7 8.8 7.6 11l1.6 6.2c.5 1.7 1.5 1.8 2.6.4C14.6 14 17 10 18.6 7c1-2-.6-3.4-3-2.2"/>',
  instagram: '<rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/><circle cx="12" cy="12" r="3.8"/><path d="M17 7h.01"/>',
  tiktok: '<path d="M13.5 3.5v11a3.5 3.5 0 1 1-3.5-3.5"/><path d="M13.5 3.5c.4 2.6 2.4 4.6 5 4.8"/>',
  x: '<path d="M4.5 4h4l11 16h-4z"/><path d="M19.5 4l-6.6 7.4M4.5 20l6.6-7.4"/>',
  spotify: '<circle cx="12" cy="12" r="9"/><path d="M7 9.5c3.5-1 7.3-.6 10 1M7.6 12.8c2.8-.7 5.6-.4 8 .9M8.3 15.8c2-.5 4.1-.3 5.9.6"/>',
  soundcloud: '<path d="M10 17.5V9.2A5 5 0 0 1 19 12h.5a2.75 2.75 0 0 1 0 5.5z"/><path d="M7 17.5v-6M4 17.5v-4"/>',
  facebook: '<path d="M14.5 21v-7.5h2.8l.4-3.3h-3.2V8.3c0-1 .3-1.6 1.7-1.6H18V3.8a22 22 0 0 0-2.5-.1c-2.5 0-4.2 1.5-4.2 4.3v2.2H8.5v3.3h2.8V21"/>',
  linkedin: '<rect x="3.5" y="3.5" width="17" height="17"/><path d="M8 10.5V17M8 7.5v.01M11.5 17v-6.5M11.5 13.5c0-2 1.1-3 2.6-3s2.4 1 2.4 3V17"/>',
  threads: '<path d="M16.2 11.4c-.3-2.6-1.9-3.9-4.2-3.9-2.5 0-4 1.7-4 4.5s1.6 4.5 4 4.5c2 0 3.3-1.2 3.3-3s-1.4-2.6-3-2.6c-1.4 0-2.4.8-2.4 2 0 1.1.9 1.9 2.1 1.9 2.8 0 4.4-2.1 4.4-5.2 0-3.9-2.7-6.1-6.4-6.1C7.4 3.5 4 6.6 4 12s3.4 8.5 8 8.5c2.4 0 4.3-.8 5.7-2.2"/>',
  website: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5c-2.3-2.4-3.4-5.2-3.4-8.5S9.7 5.9 12 3.5z"/>',
};

export function glyph(name, cls = '') {
  return `<svg class="icon glyph ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${GLYPHS[name] || GLYPHS.website}</svg>`;
}

// Session preference: load a provider's posts without asking again.
const AUTO_KEY = (p) => `pw:embed-auto:${p}`;
export function autoLoad(provider) {
  try { return sessionStorage.getItem(AUTO_KEY(provider)) === '1'; } catch { return false; }
}
export function setAutoLoad(provider, on) {
  try { if (on) sessionStorage.setItem(AUTO_KEY(provider), '1'); else sessionStorage.removeItem(AUTO_KEY(provider)); } catch { /* storage blocked */ }
}
