// Files chosen on the home page, kept in memory until the publish page is ready for them.
// They are only for the visit to Publish that follows: going anywhere else (except signing in on
// the way), or waiting too long, forgets them, so nobody finds them there later.
const KEEP_MS = 15 * 60 * 1000;
const ON_THE_WAY = /^#\/(upload|signin)\b/;
let files = null;
let until = 0;

export const setFiles = (list) => { files = list?.length ? [...list] : null; until = Date.now() + KEEP_MS; };

/** Returns the waiting files once, then forgets them. */
export const takeFiles = () => { const f = Date.now() < until ? files : null; files = null; return f || []; };

window.addEventListener('hashchange', () => { if (!ON_THE_WAY.test(location.hash)) files = null; });
