// Entry point: a tiny hash router plus the header's account menu.
// Routes: #/, #/explore, #/upload, #/doc/:id, #/read/:id[/page], #/embed/:id,
//         #/gif/:id, #/signin, #/me, #/dashboard/team, #/settings, #/u/:handle, #/t/:handle
import * as views from './views.js';
import * as dash from './dashboard.js';
import * as content from './content.js';
import { accountDeleted } from './account.js';
import { gifMaker } from './gif.js';
import { cloudMode, cloud } from './data.js';
import { esc, toast, icon, $ } from './ui.js';
import { handoff } from './skeleton.js';
import { trackView } from './analytics.js';
import './a11y.js';
import './leave.js';

const mainEl = document.getElementById('main');
// Each navigation draws into its own element inside <main>. A slow page that finishes after the
// reader has moved on writes into its old, removed element, so it can never cover the current page.
let main = mainEl;
let cleanup = null;
let lastRoute = null;
let navSeq = 0;

const routes = [
  [/^#?\/?$/, () => views.home(main), ''],
  [/^#\/explore\/?$/, () => views.explore(main), 'explore'],
  [/^#\/upload\/?$/, () => views.upload(main), 'upload'],
  [/^#\/pricing\/?$/, () => views.pricing(main), 'pricing'],
  [/^#\/features\/?$/, () => content.features(main), 'features'],
  [/^#\/use-cases(?:\/([\w-]+))?\/?$/, (m) => content.useCases(main, m[1]), 'use-cases'],
  [/^#\/resources(?:\/([\w-]+))?\/?$/, (m) => content.resources(main, m[1]), 'resources'],
  [/^#\/(terms|privacy|refunds)\/?$/, (m) => content.legal(main, m[1]), ''],
  [/^#\/help(?:\/((?:topic\/)?[\w-]+))?\/?(?:#[\w-]+)?$/, (m) => content.help(main, m[1]), 'help'],
  [/^#\/doc\/([\w-]+)\/?$/, (m) => views.doc(main, m[1]), ''],
  [/^#\/doc\/([\w-]+)\/paid\/?$/, (m) => views.doc(main, m[1], true), ''],
  [/^#\/dashboard\/sales\/?$/, () => dash.sales(main), 'dashboard'],
  [/^#\/dashboard\/purchases\/?$/, () => dash.purchases(main), 'dashboard'],
  [/^#\/edit\/([\w-]+)\/?$/, (m) => views.editPages(main, m[1]), 'upload'],
  [/^#\/gif\/([\w-]+)\/?$/, (m) => gifMaker(main, m[1]), 'me'],
  [/^#\/read\/([\w-]+)(?:\/(\d+))?(?:\/c\/([\w-]+))?\/?$/, (m) => views.read(main, m[1], m[2], false, m[3]), 'reader'],
  [/^#\/embed\/([\w-]+)(?:\/(\d+))?\/?$/, (m) => views.read(main, m[1], m[2], true), 'embed'],
  [/^#\/signin\/new-password\/?$/, () => views.newPassword(main), 'signin'],
  [/^#\/signin\/create\/?$/, () => views.signin(main, 'signup'), 'signin'],
  [/^#\/signin\/?$/, () => views.signin(main), 'signin'],
  [/^#\/(?:me|dashboard)\/?$/, () => views.me(main), 'me'],
  [/^#\/dashboard\/team\/?$/, () => dash.team(main), 'me'],
  [/^#\/dashboard\/stats\/?$/, () => dash.stats(main), 'me'],
  [/^#\/dashboard\/stats\/([\w-]+)\/?$/, (m) => dash.stats(main, m[1]), 'me'],
  [/^#\/dashboard\/branding\/?$/, () => dash.branding(main), 'me'],
  [/^#\/dashboard\/plan\/?$/, () => dash.plan(main), 'me'],
  [/^#\/dashboard\/plan\/paid\/?$/, () => dash.plan(main, true), 'me'],
  [/^#\/dashboard\/collections\/?$/, () => dash.collections(main), 'me'],
  [/^#\/dashboard\/links\/([\w-]+)\/?$/, (m) => dash.links(main, m[1]), 'me'],
  [/^#\/settings\/?$/, () => views.settings(main), 'settings'],
  [/^#\/account-deleted\/?$/, () => accountDeleted(main), ''],
  [/^#\/u\/([\w]+)\/?$/, (m) => views.profile(main, m[1]), ''],
  [/^#\/t\/([\w]+)\/?$/, (m) => views.teamProfile(main, m[1]), ''],
];

async function router(force = false) {
  const hash = location.hash;
  // In-page anchors such as the skip link (#main) are not routes.
  if (hash && !hash.startsWith('#/') && lastRoute !== null) return;
  const route = hash.startsWith('#/') ? hash : '#/';
  if (route === lastRoute && !force) return;
  lastRoute = route;
  const nav = ++navSeq;

  const prev = cleanup;
  cleanup = null;
  if (typeof prev === 'function') {
    try { prev(); } catch (err) { console.error(err); } // one bad cleanup must not stop navigation
  }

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
    if (mode && (a.dataset.nav === mode || (a.dataset.navGroup || '').split(' ').includes(mode))) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  closeMenu();
  closeDrops();
  closeMobileNav();
  window.scrollTo(0, 0);
  main = document.createElement('div');
  mainEl.replaceChildren(main);

  try {
    const result = entry ? await entry[1](match) : views.notFound(main);
    if (nav !== navSeq) {
      // A newer navigation started while this view loaded: undo it.
      if (typeof result === 'function') { try { result(); } catch (err) { console.error(err); } }
      return;
    }
    cleanup = result;
    handoff($('[data-dash]', main)); // dashboard pages: one fade from skeleton to content
  } catch (err) {
    console.error(err);
    if (nav !== navSeq) return;
    main.innerHTML = '<p class="wrap notice">Something went wrong loading this page. Try reloading.</p>';
  }
  if (mode !== 'reader' && mode !== 'embed') mainEl.focus({ preventScroll: true });
  trackView(route);
}

// ------------------------------------------------------------------ header account area
const account = $('#account');

function closeMenu() {
  const btn = $('.account__btn', account || document);
  const menu = $('.account__menu', account || document);
  if (!btn || !menu) return;
  btn.setAttribute('aria-expanded', 'false');
  menu.hidden = true;
}

function renderAccount(user) {
  if (!account) return;
  if (!cloudMode) { account.innerHTML = ''; return; }
  if (!user) {
    account.innerHTML = '<a href="#/signin" data-nav="signin">Sign in</a>';
    return;
  }
  const name = user.profile?.display_name || user.profile?.handle || user.email || '?';
  account.innerHTML = `
    <button class="account__btn avatar" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="account-menu" title="${esc(name)}">
      <span aria-hidden="true">${esc(name.trim().charAt(0).toUpperCase())}</span><span class="vh">Account menu for ${esc(name)}</span>
    </button>
    <div class="account__menu" id="account-menu" hidden>
      <p class="account__who"><strong>${esc(name)}</strong>${user.profile?.handle ? `<span>@${esc(user.profile.handle)}</span>` : ''}<span class="plan-badge plan-badge--${views.planOf(user)}">${esc(views.planName(user))} plan</span></p>
      <a href="#/dashboard">Dashboard</a>
      <a href="#/dashboard/stats">Statistics</a>
      <a href="#/dashboard/sales">Sales</a>
      <a href="#/dashboard/purchases">Purchases</a>
      <a href="#/dashboard/branding">Branding</a>
      ${user.profile?.handle ? `<a href="#/u/${esc(user.profile.handle)}">Public profile</a>` : ''}
      <a href="#/settings">Profile settings</a>
      <a href="#/pricing">Plans and pricing</a>
      <button type="button" data-signout>Sign out</button>
    </div>`;
}

if (account) {
  account.addEventListener('click', async (e) => {
    const btn = e.target.closest('.account__btn');
    if (btn) {
      const menu = $('.account__menu', account);
      const open = menu.hidden;
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (open) $('a, button', menu)?.focus();
      return;
    }
    if (e.target.closest('[data-signout]')) {
      closeMenu();
      try {
        await (await cloud()).signOut();
      } catch (err) {
        toast(err.message || 'Could not sign out. Try again.');
        return;
      }
      toast('Signed out');
      location.hash = '#/';
    }
  });
  document.addEventListener('click', (e) => { if (!account.contains(e.target)) closeMenu(); });
  account.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeMenu(); $('.account__btn', account)?.focus(); }
  });
}

// Header menus. Each item: [icon, title, line, link, new?]. `true` last shows a New tag; take it off after a while.
const MENUS = {
  product: {
    cols: [{ title: 'What you can do', wide: true, items: [
      ['book', 'Flipbooks', 'Turn a PDF or photos into pages that turn', '#/features'],
      ['expand', 'Full screen reading', 'A clean reader with zoom and scroll mode', '#/features'],
      ['search', 'Search and read as text', 'Find a word in a PDF book, or read it plain', '#/help/pdf-text', true],
      ['lock', 'Password books', 'Share with clients or members, no account', '#/help/book-password', true],
      ['code', 'Embed', 'Put the reader on your own website', '#/help/embed'],
      ['chart', 'Statistics', 'Readers, pages read and links clicked', '#/help/link-clicks', true],
      ['link', 'Clickable links', 'To your shop, or kept from your PDF', '#/help/links'],
      ['play', 'Video and media', 'YouTube, Vimeo and your own video', '#/help/file-types'],
      ['image', 'Promo kit', 'Share images made from your cover', '#/help/promo-kit'],
      ['play', 'GIF maker', 'Animated GIFs of your pages for posts', '#/help/gif'],
      ['qr', 'QR codes', 'For posters, menus and anything printed', '#/help/share-link'],
      ['grid', 'Collections', 'Group publications into shelves', '#/help/collections'],
      ['user', 'Who can see it', 'Public, unlisted, password or private', '#/help/visibility'],
      ['text', 'Your branding', 'Your logo, colours and back cover', '#/help/branding'],
      ['accessibility', 'Accessibility settings', 'Bigger text, contrast and less motion', '#a11y', true],
      ['tag', 'Digital sales', 'Sell with a free preview, paid by Stripe', '#/help/sell'],
    ] }, { title: 'Works with', items: [
      ['code', 'WordPress', 'Embed in a post or page', '#/help/embed-wordpress'],
      ['code', 'Squarespace', 'Embed with a Code block', '#/help/embed-squarespace'],
      ['code', 'Wix', 'Embed with Embed HTML', '#/help/embed-wix'],
      ['code', 'Shopify', 'Embed on any page', '#/help/embed-shopify'],
    ] }],
    more: ['See every feature', '#/features'],
  },
  cases: {
    cols: [{ title: 'Use cases', wide: true, items: [
      ['book', 'Magazines and zines', 'A home on the web for every issue', '#/use-cases/magazines'],
      ['tag', 'Catalogues and lookbooks', 'Browse the season, buy in one click', '#/use-cases/catalogues'],
      ['fork', 'Menus and recipe books', 'Flip through on any phone', '#/use-cases/food'],
      ['image', 'Portfolios', 'Show work as a sequence', '#/use-cases/portfolios'],
      ['home', 'Property brochures', 'Open from any listing', '#/use-cases/property'],
      ['cap', 'Schools and newsletters', 'Prospectuses and yearbooks', '#/use-cases/schools'],
      ['chart', 'Reports and proposals', 'One link for every client', '#/use-cases/reports'],
      ['text', 'Ebooks and paid guides', 'Give it away or sell it', '#/use-cases/ebooks'],
      ['qr', 'Event programmes', 'A QR code at the door', '#/use-cases/events'],
      ['search', 'Handbooks and training', 'Easy to find and search', '#/use-cases/handbooks'],
      ['pin', 'Travel guides', 'Itineraries and city guides', '#/use-cases/travel'],
      ['grid', 'Weddings and albums', 'Share the day with family', '#/use-cases/weddings'],
    ] }],
    more: ['Read the guides', '#/resources'],
  },
  help: {
    cols: [{ title: 'Help', items: [
      ['search', 'Help center', 'Search every answer', '#/help'],
      ['flag', 'Getting started', 'Your first account and book', '#/help/topic/start'],
      ['share', 'Sharing and embedding', 'Links, embeds and QR codes', '#/help/topic/sharing'],
      ['help', 'Troubleshooting', 'When something will not load', '#/help/topic/trouble'],
    ] }],
    more: ['Step-by-step guides', '#/resources'],
  },
};
document.querySelectorAll('[data-menu]').forEach((panel) => {
  const m = MENUS[panel.dataset.menu];
  if (!m) return;
  panel.classList.add(`nav-menu--${panel.dataset.menu}`);
  panel.innerHTML = `<div class="nav-menu">
    ${m.cols.map((c) => `<div class="nav-menu__col${c.wide ? ' nav-menu__col--wide' : ''}">
      <p class="nav-menu__title">${c.title}</p>
      <div class="nav-menu__items">${c.items.map(([ic, t, line, href, fresh]) => `<a ${href === '#a11y' ? 'href="#/features" data-a11y-open' : `href="${href}"`}>${icon(ic)}<span><b>${t}${fresh ? ' <span class="tag-pro">New</span>' : ''}</b><span>${line}</span></span></a>`).join('')}</div>
    </div>`).join('')}
    </div>
    <a class="nav-menu__more" href="${m.more[1]}">${m.more[0]}${icon('arrow-right')}</a>`;
});

// "Accessibility settings" opens the panel on its header button; the link is the way without one.
document.querySelector('[data-a11y-open]')?.addEventListener('click', (e) => {
  const btn = document.querySelector('.site-header [popovertarget="pw-a11y"]');
  if (!btn?.offsetParent) return;
  e.preventDefault();
  btn.focus();
  btn.click();
});

// Header dropdowns (Features, Use cases, Help): open on click or hover, close on Escape, outside click or navigation.
function closeDrops(except = null) {
  document.querySelectorAll('.nav-drop.is-open').forEach((d) => {
    if (d === except) return;
    d.classList.remove('is-open');
    d.querySelector('.nav-drop__btn').setAttribute('aria-expanded', 'false');
  });
}
document.querySelectorAll('.nav-drop').forEach((drop) => {
  const btn = drop.querySelector('.nav-drop__btn');
  let hoverAt = 0;
  const set = (open) => { closeDrops(drop); drop.classList.toggle('is-open', open); btn.setAttribute('aria-expanded', String(open)); };
  // A click right after hover opened the menu keeps it open instead of closing it again.
  btn.addEventListener('click', () => set(Date.now() - hoverAt < 600 ? true : !drop.classList.contains('is-open')));
  if (matchMedia('(hover: hover)').matches) {
    let t;
    drop.addEventListener('mouseenter', () => { clearTimeout(t); if (!drop.classList.contains('is-open')) hoverAt = Date.now(); set(true); });
    drop.addEventListener('mouseleave', () => { t = setTimeout(() => set(false), 150); });
  }
  drop.addEventListener('keydown', (e) => {
    const links = [...drop.querySelectorAll('.nav-drop__panel a')];
    if (e.key === 'Escape' && drop.classList.contains('is-open')) { set(false); btn.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (!drop.classList.contains('is-open')) set(true); const i = links.indexOf(document.activeElement); links[(i + 1) % links.length].focus(); }
    else if (e.key === 'ArrowUp' && drop.classList.contains('is-open')) { e.preventDefault(); const i = links.indexOf(document.activeElement); links[(i - 1 + links.length) % links.length].focus(); }
  });
  drop.addEventListener('focusout', (e) => { if (!drop.contains(e.relatedTarget)) set(false); });
  drop.querySelectorAll('.nav-drop__panel a').forEach((a) => a.addEventListener('click', () => set(false)));
});
document.addEventListener('click', (e) => { if (!e.target.closest('.nav-drop')) closeDrops(); });

// Mobile menu (960px and below): one button shows the links the header has no room for.
const navToggle = $('#nav-toggle');
const mobileNav = $('#mobile-nav');
function closeMobileNav(refocus = false) {
  if (!navToggle || !mobileNav || mobileNav.hidden) return;
  mobileNav.hidden = true;
  navToggle.setAttribute('aria-expanded', 'false');
  if (refocus) navToggle.focus();
}
if (navToggle && mobileNav) {
  navToggle.addEventListener('click', () => {
    const open = mobileNav.hidden;
    if (!open) { closeMobileNav(); return; }
    closeMenu();
    closeDrops();
    mobileNav.hidden = false;
    navToggle.setAttribute('aria-expanded', 'true');
    $('a', mobileNav)?.focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !mobileNav.hidden) closeMobileNav(true);
  });
  document.addEventListener('click', (e) => {
    if (!mobileNav.contains(e.target) && !navToggle.contains(e.target)) closeMobileNav();
  });
  mobileNav.addEventListener('click', (e) => { if (e.target.closest('a')) closeMobileNav(); });
  // The menu button is hidden above 960px (1080px at larger text, 1200px at the largest): close the menu when it goes.
  const syncMobileNav = () => { if (getComputedStyle(navToggle).display === 'none') closeMobileNav(); };
  matchMedia('(min-width: 961px)').addEventListener('change', syncMobileNav);
  window.addEventListener('resize', syncMobileNav);
  window.addEventListener('pw:a11y', syncMobileNav);
}

// Footer copy depends on where publications are stored.
const footerNote = $('#footer-note');
if (footerNote && cloudMode) {
  footerNote.textContent = 'An open flipbook publisher. Pages are prepared in your browser and published to the shelf, where anyone can read them. Only you can edit or delete yours.';
}

// replaceState (used by the reader to remember the page) does not fire hashchange, so
// lastRoute is compared on the route prefix to avoid remounting the reader.
// The dashboard's Personal/Team switch (and invitation answers) redraw the current page.
window.addEventListener('pw:scope', () => { router(true); });

window.addEventListener('hashchange', () => {
  const cur = lastRoute || '';
  const next = location.hash;
  const sameReader = /^#\/read\/([\w-]+)/.exec(cur)?.[1];
  // A link to one pinned comment (/c/:id) does remount, so the pin opens.
  if (sameReader && /^#\/read\//.test(next) && next.startsWith(`#/read/${sameReader}`) && !/\/c\/[\w-]+\/?$/.test(next)) return;
  router();
});

async function start() {
  if (cloudMode) {
    try {
      const c = await cloud();
      const { authError } = await c.init();
      renderAccount(c.getUser());
      c.onAuthChange((user) => {
        renderAccount(user);
        // Views that depend on who is signed in are redrawn.
        if (/^#\/(upload|edit|gif|me|dashboard|settings|signin|doc|u|t)\b/.test(location.hash)) router(true);
      });
      if (authError) toast(`Sign-in failed: ${authError}`);
      if (c.getUser()) {
        const back = views.takeReturn();
        if (back && (!location.hash || location.hash === '#/' || location.hash === '#')) location.hash = back;
      }
    } catch (err) {
      console.error(err);
      toast('Could not reach the publishing service. Showing samples only.');
    }
  } else {
    renderAccount(null);
  }
  router();
}
start();
