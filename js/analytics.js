// Page-view counting with GoatCounter (cookieless). The site routes on the URL hash and the
// reader rewrites the hash on every page turn, so automatic counting is off: the router reports
// one view per screen, with page numbers and comment links stripped from the path.
const ENDPOINT = 'https://pagewright.goatcounter.com/count';
const SCRIPT = 'https://gc.zgo.at/count.js';

let pending = null;

/** '#/read/abc/12/c/xyz' -> '/pagewright/read/abc'. */
export function screenPath(hash) {
  const route = (hash.startsWith('#/') ? hash.slice(1) : '/')
    .replace(/^\/(read|embed)\/([\w-]+).*$/, '/$1/$2')
    .replace(/\/+$/, '');
  return `/pagewright${route || '/'}`;
}

let lastPath = null;

export function trackView(hash) {
  const data = { path: screenPath(hash), title: document.title };
  // The router re-renders the same screen after sign-in changes: count it once.
  if (data.path === lastPath) return;
  lastPath = data.path;
  const gc = window.goatcounter;
  if (gc?.count) gc.count(data);
  else pending = data; // script still loading: send the latest screen once it is ready
}

// GoatCounter skips localhost and other local addresses by itself.
const s = document.createElement('script');
s.async = true;
s.src = SCRIPT;
s.dataset.goatcounter = ENDPOINT;
s.dataset.goatcounterSettings = JSON.stringify({ no_onload: true });
s.onload = () => {
  if (pending && window.goatcounter?.count) window.goatcounter.count(pending);
  pending = null;
};
document.head.append(s);
