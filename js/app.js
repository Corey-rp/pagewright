// Entry point: a tiny hash router. Routes: #/, #/explore, #/upload, #/doc/:id, #/read/:id[/page], #/embed/:id
import * as views from './views.js';

const main = document.getElementById('main');
let cleanup = null;
let lastRoute = null;

const routes = [
  [/^#?\/?$/, () => views.home(main), ''],
  [/^#\/explore\/?$/, () => views.explore(main), 'explore'],
  [/^#\/upload\/?$/, () => views.upload(main), 'upload'],
  [/^#\/doc\/([\w-]+)\/?$/, (m) => views.doc(main, m[1]), ''],
  [/^#\/read\/([\w-]+)(?:\/(\d+))?\/?$/, (m) => views.read(main, m[1], m[2]), 'reader'],
  [/^#\/embed\/([\w-]+)(?:\/(\d+))?\/?$/, (m) => views.read(main, m[1], m[2], true), 'embed'],
];

async function router() {
  const hash = location.hash;
  // In-page anchors such as the skip link (#main) are not routes.
  if (hash && !hash.startsWith('#/') && lastRoute !== null) return;
  const route = hash.startsWith('#/') ? hash : '#/';
  if (route === lastRoute) return;
  lastRoute = route;

  if (typeof cleanup === 'function') cleanup();
  cleanup = null;

  let match = null;
  let entry = null;
  for (const r of routes) {
    match = route.match(r[0]);
    if (match) { entry = r; break; }
  }
  const mode = entry?.[2] || '';
  document.body.classList.toggle('is-reader', mode === 'reader');
  document.body.classList.toggle('is-embed', mode === 'embed');
  document.querySelectorAll('[data-nav]').forEach((a) => {
    if (a.dataset.nav === mode) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);

  try {
    cleanup = entry ? await entry[1](match) : views.notFound(main);
  } catch (err) {
    console.error(err);
    main.innerHTML = '<p class="wrap notice">Something went wrong loading this page. Try reloading.</p>';
  }
  if (mode !== 'reader' && mode !== 'embed') main.focus({ preventScroll: true });
}

// replaceState (used by the reader to remember the page) does not fire hashchange, so
// lastRoute is compared on the route prefix to avoid remounting the reader.
window.addEventListener('hashchange', () => {
  const cur = lastRoute || '';
  const next = location.hash;
  const sameReader = /^#\/read\/([\w-]+)/.exec(cur)?.[1];
  if (sameReader && /^#\/read\//.test(next) && next.startsWith(`#/read/${sameReader}`)) return;
  router();
});
router();
