// Page views and events with a self-hosted Umami (cookieless). The site routes on the URL hash
// and the reader rewrites the hash on every page turn, so automatic page views are off: the
// router reports one view per screen, with page numbers and comment links stripped from the path.
const SCRIPT = 'https://umami-chi-bay.vercel.app/script.js';
const WEBSITE_ID = '4c3973f6-68d3-426b-82c7-8e4e5edee16e';
const LIVE_HOST = 'corey-rp.github.io'; // nothing is sent from localhost or other copies

const queue = [];
let lastPath = null;

/** '#/read/abc/12/c/xyz' -> '/pagewright/read/abc'. */
export function screenPath(hash) {
  const route = (hash.startsWith('#/') ? hash.slice(1) : '/')
    .replace(/^\/(read|embed)\/([\w-]+).*$/, '/$1/$2')
    .replace(/\/+$/, '');
  return `/pagewright${route || '/'}`;
}

function send(fn) {
  if (window.umami?.track) fn(window.umami);
  else queue.push(fn); // script still loading
}

export function trackView(hash) {
  const url = screenPath(hash);
  // The router re-renders the same screen after sign-in changes: count it once.
  if (url === lastPath) return;
  lastPath = url;
  const title = document.title;
  send((u) => u.track((props) => ({ ...props, url, title })));
}

/** A named event, e.g. trackEvent('download', { kind: 'pdf' }). */
export function trackEvent(name, data) {
  send((u) => u.track(name, data));
}

const s = document.createElement('script');
s.defer = true;
s.src = SCRIPT;
s.dataset.websiteId = WEBSITE_ID;
s.dataset.autoPageview = 'false';
s.dataset.domains = LIVE_HOST;
s.onload = () => { while (queue.length) queue.shift()(window.umami); };
document.head.append(s);
