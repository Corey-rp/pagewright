// Page views. Each view renders into `main` and may return a cleanup function.
import { esc, icon, formatDate, formatBytes, setTitle, toast, siteBase, timeAgo, $, $$ } from './ui.js';
import {
  cloudMode, cloud, getUser, getAllPubs, getPub, getBranding, viewCount, deletePub, updatePub, publish,
  canDownload, maxFileBytes, CATEGORIES, isOwner, getEditablePages, storedPdfCounts, importFromPdf, savePages, setVisibility, canPassword, lockedBook, unlockBook, canUseVisibility,
  canEdit, canDelete, teamRoles,
} from './data.js';
import { createSorter } from './sorter.js';
import { stageHtml, mountStage, tryHtml, mountTry } from './home.js';
import { takeFiles } from './handoff.js';
import { openDownloadDialog } from './download.js';
import { shareMarkup, bindShare } from './share.js';
import { ACCEPT, processFile, makeCover, classify, formatDuration, MediaError } from './media.js';
import { brokenPdfs } from './bookpdf.js';
import { replacePdfHtml, mountReplacePdf } from './replacepdf.js';
import { Reader } from './reader.js';
import * as skel from './skeleton.js';
import { trackEvent } from './analytics.js';
import { dashShell } from './dashboard.js';
import { openPromoDialog } from './promo.js';
import { fileLimitMb, FREE_BOOKS } from './config.js';
import { TEAM, dollars, teamTotalText, membersStepperHtml, bindMembersSteppers, clampMembers, PLAN_FEATURES, planCardFeatures, isShared, isSoon, bookLimitHtml, bookLimitText } from './plans.js';
import { formatPrice, buyPublication } from './sales.js';
import { VideoPlayer } from './player.js';
import { parseEmbed, PROVIDERS, providerName, embedLabel, glyph } from './embeds.js';
import { accountSections } from './account.js';
import { NETWORKS, normalizeSocial, cleanSocials, socialLinksHtml } from './socials.js';

const pubMeta = (p) => [p.publisher, p.kind === 'video' ? 'Video' : (p.pages ? `${p.pages} page${p.pages === 1 ? '' : 's'}` : '')].filter(Boolean).join(', ');

const VIS_LABEL = { unlisted: 'Unlisted', password: 'Password', private: 'Private' };
const VIS_CHOICES = [
  ['public', 'Public', 'On the shelf, in search and on your profile.'],
  ['unlisted', 'Unlisted', 'Not listed. Anyone with the link can read it.'],
  ['password', 'Password', 'Not listed. Readers need the link and a password.'],
  ['private', 'Private', 'Only you, signed in. Links already shared stop working.'],
];

export const BOOK_PASS_MIN = 8; // as in 0020_book_passwords.sql
let passOn = false; // whether 0020 has run; asked before a form with these choices is drawn
let passN = 0;
// The password field shows only while Password is chosen.
document.addEventListener('change', (e) => {
  if (!e.target.matches?.('.vis-choice input[name="visibility"]')) return;
  const box = $('.vis-pass', e.target.closest('.vis-choice'));
  if (box) box.hidden = e.target.value !== 'password';
});
/** The problem with the password typed in a visibility form, or ''. An existing one may stay (empty field). */
const passProblem = (fd, current) => {
  if (fd.get('visibility') !== 'password') return '';
  const pass = String(fd.get('bookPassword') || '').trim();
  if (!pass) return current === 'password' ? '' : 'Choose a password for readers.';
  if ([...pass].length < BOOK_PASS_MIN) return `The password for readers needs at least ${BOOK_PASS_MIN} characters.`;
  return new TextEncoder().encode(pass).length > 72 ? 'The password for readers is too long.' : '';
};

/** Public / Unlisted / Password / Private radios. Unlisted needs Starter, the other two need Pro. */
function visibilityField(current, user, existing = false) {
  const passId = `vis-pass-${++passN}`;
  // A book that has a password keeps it on any plan, and it can still be changed.
  const needs = (v) => (v === 'password' && current === 'password' ? '' : v === 'unlisted' && !canUseVisibility(user, 'unlisted') ? 'Starter'
    : ['private', 'password'].includes(v) && !canUseVisibility(user, v) ? 'Pro' : '');
  const choices = VIS_CHOICES.filter(([v]) => v !== 'password' || passOn || current === 'password');
  const anyLocked = choices.some(([v]) => needs(v));
  return `<fieldset class="field vis-choice"><legend>Who can see it</legend>
    ${choices.map(([v, label, help]) => {
      const tag = needs(v);
      return `<label class="radio${tag ? ' is-locked' : ''}"><input type="radio" name="visibility" value="${v}" ${v === (current || 'public') ? 'checked' : ''} ${tag ? 'disabled' : ''}><span>${label}${tag ? ` <span class="tag-pro">${tag}</span>` : ''}<small>${help}${existing && v === 'private' ? ' Copies people already saved cannot be recalled.' : ''}</small></span></label>${v === 'password' && !tag ? `
      <div class="vis-pass" ${current === 'password' ? '' : 'hidden'}>
        <label for="${passId}">${current === 'password' ? 'New password' : 'Password for readers'}</label>
        <input id="${passId}" name="bookPassword" type="text" maxlength="72" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" aria-describedby="${passId}-h">
        <span class="hint" id="${passId}-h">${current === 'password' ? 'Leave this empty to keep the current password. A new one locks out everyone who has the old one.' : `At least ${BOOK_PASS_MIN} characters. Keep a note of it and send it to your readers yourself: we store it scrambled and cannot show it again.`}</span>
      </div>` : ''}`;
    }).join('')}
    ${anyLocked ? `<p class="meta vis-choice__note">Unlisted publications come with Starter, ${passOn ? 'password-protected and private' : 'private'} ones with Pro. <a class="text-link" href="#/pricing">Compare plans</a>.</p>` : ''}
  </fieldset>`;
}

export function coverHtml(p, { eager = false } = {}) {
  const badge = p.source === 'local' ? '<span class="badge">On this device</span>'
    : p.status === 'draft' ? '<span class="badge">Draft</span>'
    : VIS_LABEL[p.visibility] ? `<span class="badge">${VIS_LABEL[p.visibility]}</span>` : '';
  return `<div class="cover ${p.kind === 'video' ? 'cover--video' : ''}">${badge}
    ${p.coverUrl ? `<img src="${esc(p.coverUrl)}" alt="" ${eager ? '' : 'loading="lazy"'} decoding="async">` : ''}
    ${p.kind === 'video' ? `<span class="cover__play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg></span>` : ''}</div>`;
}

const cardHtml = (p, tag = 'h2') => `
  <article class="card"><a href="#/doc/${esc(p.id)}">
    ${p.kind === 'video' ? coverHtml(p) : `<div class="shelf__book">${coverHtml(p)}</div>`}
    <span class="kicker">${esc(p.category || 'Other')}${p.price != null ? `<span class="price-tag">${esc(formatPrice(p.price, p.currency))}</span>` : ''}</span>
    <${tag}>${esc(p.title)}</${tag}>
    <p class="meta">${esc(pubMeta(p))}</p>
  </a></article>`;

const RETURN_KEY = 'pw:return';
export function rememberReturn(route) {
  try { sessionStorage.setItem(RETURN_KEY, route); } catch { /* storage blocked */ }
}
export function takeReturn() {
  try { const r = sessionStorage.getItem(RETURN_KEY); sessionStorage.removeItem(RETURN_KEY); return r; } catch { return null; }
}

/** Renders a sign-in prompt unless someone is signed in. Returns the user or null. */
export async function requireUser(main, { title, lede, returnTo }) {
  if (!cloudMode) { needsCloud(main, title); return null; }
  const user = await getUser();
  if (user) return user;
  rememberReturn(returnTo);
  main.innerHTML = `
  <div class="wrap gate">
    <p class="kicker">Sign in required</p>
    <h1>${esc(title)}</h1>
    <p>${esc(lede)}</p>
    <div class="gate__actions"><a class="btn btn--primary" href="#/signin">Sign in</a><a class="text-link" href="#/signin/create">Create a free account</a></div>
  </div>`;
  return null;
}

function needsCloud(main, title) {
  main.innerHTML = `
  <div class="wrap gate">
    <p class="kicker">Local-only mode</p>
    <h1>${esc(title)}</h1>
    <p>Accounts and public publishing need the Supabase backend, which this copy of Pagewright is not connected to yet. Everything else works in this browser. Site owners: see SETUP-SUPABASE.md.</p>
    <a class="btn btn--primary" href="#/upload">Publish</a>
  </div>`;
}

/** The page this browser last read in a publication (saved by the reader), or 0. */
const lastPage = (p) => {
  let n = 0;
  try { n = Number(localStorage.getItem(`pw:last:${p.id}`)) || 0; } catch { /* storage blocked */ }
  return n > 1 && (!p.pages || n <= p.pages) ? n : 0;
};

const localNotice = () => (cloudMode ? '' : `<p class="mode-note">${icon('book')}<span><strong>Local-only mode.</strong> This site is not connected to a cloud backend, so publications are saved in this browser and links open them on this device only.</span></p>`);

// ------------------------------------------------------------------ home
export async function home(main) {
  setTitle('');
  main.innerHTML = `
${stageHtml()}
${tryHtml()}

  <section class="section wrap" aria-labelledby="shelf-title">
    <div class="section__head">
      <h2 class="section__title" id="shelf-title">On the shelf</h2>
      <a class="text-link" href="#/explore">See everything</a>
    </div>
    <div class="shelf" data-shelf hidden></div>${skel.shelf()}
  </section>

  <section class="section wrap how" aria-labelledby="how-title">
    <img class="how__img" src="images/open-magazine-table.jpg" alt="A magazine lying open on a wooden table next to a potted plant" width="1400" height="2100" loading="lazy" decoding="async">
    <div>
      <p class="kicker">How it works</p>
      <h2 class="how__title" id="how-title">From files to page-turner.</h2>
      <ol class="steps">
        <li><h3>Drop in your files</h3><p>A PDF or photos, in any order.${cloudMode ? ' Add video from Starter up.' : ' Video works too.'}</p></li>
        <li><h3>Pagewright sets the pages</h3><p>${cloudMode
          ? 'Your browser prepares them, then the book goes on the shelf under your name.'
          : 'Your browser prepares them and keeps them there.'}</p></li>
        <li><h3>Share it or embed it</h3><p>Copy the link, post it, or paste the embed code into any site.</p></li>
      </ol>
    </div>
  </section>

  <section class="finale" aria-labelledby="finale-title">
    <div class="finale__copy">
      <h2 id="finale-title">Put something worth turning on the shelf.</h2>
      <div class="finale__actions">
        <a class="btn btn--primary" href="#/upload">Publish</a>
        <a class="text-link" href="#/pricing">See pricing</a>
      </div>
    </div>
    <img src="images/open-book-chair.jpg" alt="A photo book lying open on an upholstered chair" width="1400" height="2100" loading="lazy" decoding="async">
  </section>`;
  const stopStage = mountStage(main);
  const stopTry = mountTry(main);
  fillShelf(main).catch((err) => {
    console.error(err);
    skel.clear(main);
    const shelf = $('[data-shelf]', main);
    if (shelf) { shelf.hidden = false; shelf.innerHTML = '<p>The shelf could not be loaded. Try reloading the page.</p>'; }
  });
  return () => { stopStage(); stopTry(); };
}

async function fillShelf(main) {
  const pubs = await getAllPubs();
  const shelf = $('[data-shelf]', main);
  if (!shelf || !main.isConnected) return;
  skel.clear(main);
  shelf.hidden = false;
  skel.handoff(shelf);
  // Books before videos: this row is three covers of the same shape.
  const picks = [...pubs].sort((x, y) => (x.kind === 'video') - (y.kind === 'video')).slice(0, 3);
  shelf.innerHTML = picks.map((p) => `
    <a class="shelf__item" href="#/doc/${esc(p.id)}">
      <div class="shelf__book">${coverHtml(p)}</div>
      <div>
        <p class="kicker">${esc(p.category)}</p>
        <h3>${esc(p.title)}</h3>
        <p class="meta">${esc(pubMeta(p))}</p>
      </div>
    </a>`).join('');
}

// ------------------------------------------------------------------ pricing
// Plans. Prices are per month; yearly billing takes 10% off. Starter and Pro are paid by card
// through Stripe (supabase/functions/pw-billing keeps its own copy of these prices: change both).
// Team is paid by card too ($79 a month with 5 members, $15 more for each extra member, 25 at most:
// the TEAM table in plans.js, and the server's own copy). Until 0018_team_billing.sql is run, or for
// more than 25 members, the Team card says Contact us.
const TEAM_MAIL = 'mailto:reupd.business@gmail.com?subject=Pagewright%20Team';
const YEARLY_OFF = 0.10;
const PLANS = [
  {
    id: 'free', name: 'Free', monthly: 0,
    pitch: 'For personal projects and trying it out.',
  },
  {
    id: 'starter', name: 'Starter', monthly: 9,
    pitch: 'For a small shop, club or newsletter.',
    lead: 'Everything in Free, plus:',
  },
  {
    id: 'pro', name: 'Pro', monthly: 20, featured: true,
    pitch: 'For creators who sell and want full statistics.',
    lead: 'Everything in Starter, plus:',
  },
  {
    id: 'team', name: 'Team', monthly: 79,
    pitch: 'For studios and newsrooms that publish together.',
    lead: 'Everything in Pro, plus:',
  },
];

const PLAN_NAMES = { free: 'Free', starter: 'Starter', pro: 'Pro', team: 'Team' };
/** The signed-in user's plan id ('free' when unknown or signed out). */
export const planOf = (user) => (PLAN_NAMES[user?.profile?.plan] ? user.profile.plan : 'free');
export const planName = (user) => PLAN_NAMES[planOf(user)];
/** Pro features (view counts, GIFs, selling). A team book follows the team's plan; without a backend everything is on. */
export const hasPro = (user, teamId = null) => !cloudMode || !!teamId || ['pro', 'team'].includes(planOf(user));
/** The team whose plan counts for `user`: none on their own books, where their own plan decides (a paused team is not paid). */
const paidTeam = (p, user) => (p.owner === user?.id ? null : p.teamId);

const money = (n) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const round2 = (n) => Math.round(n * 100) / 100;

const PRICING_FAQ = [
  ['Does reading cost anything?', 'No. Anyone can read, share and embed a publication, without an account.'],
  ['How do I pay?', 'By card through Stripe, monthly or yearly. Team is $79 a month with 5 members, plus $15 for each extra member, up to 25. For more, contact us.'],
  ['Can I cancel or change plan?', 'Yes, any time, under Plan in your Dashboard. A cancelled plan stays on until the end of the period you paid for. If you switch, the unused time is credited to you. Added team members are charged for the rest of the period, and removed ones are credited.'],
  ['How does yearly billing work?', 'You pay for twelve months at once and get 10% off.'],
  ['Unlisted, password or private?', '<strong>Unlisted:</strong> anyone with the link can read it.<br><strong>Password:</strong> readers need the link and your password.<br><strong>Private:</strong> only you can open it, signed in.<br>None of them show on the shelf, in search or on your profile.'],
  ['What happens to my publications if I change plans?', `They stay published, just as they are. After moving to a smaller plan, new ones must fit that plan: on Free you can add one when you have fewer than ${FREE_BOOKS}.`],
];

let yearlyBilling = false;
let teamMembers = TEAM.included;
let compareAll = false; // the Compare table starts with what differs between plans
const SHARED_ROWS = PLAN_FEATURES.flatMap((g) => g.rows).filter(isShared).length;
const PENDING_PLAN = 'pw:plan';

export async function pricing(main) {
  setTitle('Pricing', 'Pagewright plans: Free, Starter at $9, Pro at $20 and Team at $79 a month. Publish flipbooks, share them, embed them and sell them.');
  const user = cloudMode ? await getUser() : null;
  // Team by card needs the 0018 database update; without it the Team card says Contact us.
  const teamReady = cloudMode ? await cloud().then((c) => c.teamBillingReady()).catch(() => false) : false;
  const current = user ? planOf(user) : null;
  const freeCta = user
    ? '<a class="btn btn--primary" href="#/upload">Publish</a>'
    : `<a class="btn btn--primary" href="${cloudMode ? '#/signin/create' : '#/upload'}">${cloudMode ? 'Create account' : 'Publish'}</a>`;
  const cta = (p) => {
    if (p.id === current && p.id === 'team' && teamReady) return '<a class="btn" href="#/dashboard/plan">Change members</a>';
    if (p.id === current) return '<button class="btn" type="button" disabled>Your plan</button>';
    if (p.id === 'free') return current ? '<button class="btn" type="button" disabled>Included</button>' : freeCta;
    if (p.id === 'team' && !teamReady) return `<a class="btn" href="${TEAM_MAIL}">Contact us</a>`;
    if (p.id === 'team') return `${membersStepperHtml({ id: 'team-members', value: teamMembers })}
      <p class="members__total" data-members-total aria-live="polite">${teamTotalText(teamMembers, yearlyBilling)}</p>
      <button class="btn" type="button" data-buy="team">${current && current !== 'free' ? 'Switch to Team' : 'Get Team'}</button>
      <p class="members__more">More than ${TEAM.max}? <a class="text-link" href="${TEAM_MAIL}">Contact us</a></p>`;
    if (current === 'team') return '<button class="btn" type="button" disabled>Included</button>';
    if (!cloudMode) return '<button class="btn" type="button" disabled>Needs an account</button>';
    return `<button class="btn${p.featured ? ' btn--primary' : ''}" type="button" data-buy="${p.id}">${current && current !== 'free' ? `Switch to ${p.name}` : `Get ${p.name}`}</button>`;
  };
  const price = (p) => {
    if (p.id === 'team' && teamReady) {
      return yearlyBilling
        ? { amount: dollars(Math.round(TEAM.year.base / 12)), per: 'a month', note: `${dollars(TEAM.year.base)} billed yearly with ${TEAM.included} members. Each extra member ${dollars(TEAM.year.extra)} a year.` }
        : { amount: dollars(TEAM.month.base), per: 'a month', note: `Includes ${TEAM.included} members. Each extra member ${dollars(TEAM.month.extra)} a month.` };
    }
    if (!p.monthly) return { amount: '$0', per: 'for good', note: 'No card needed' };
    if (!yearlyBilling) return { amount: money(p.monthly), per: 'a month', note: `or ${money(round2(p.monthly * 12 * (1 - YEARLY_OFF)))} a year, save 10%` };
    const year = round2(p.monthly * 12 * (1 - YEARLY_OFF));
    return { amount: money(round2(year / 12)), per: 'a month', note: `${money(year)} billed yearly` };
  };
  const plan = (p) => {
    const pr = price(p);
    return `
    <section class="plan plan--${p.id}${p.featured ? ' plan--featured' : ''}" aria-labelledby="plan-${p.id}">
      <h2 class="plan__name" id="plan-${p.id}">${p.name}${p.id === current ? ' <span class="plan__mine">Your plan</span>' : p.featured ? ' <span class="plan__flag">Most popular</span>' : ''}</h2>
      <p class="plan__price"><span class="plan__amount">${pr.amount}</span> <span class="plan__per">${pr.per}</span></p>
      <p class="plan__note">${pr.note}</p>
      <p class="plan__pitch">${p.pitch}</p>
      <div class="plan__cta">${cta(p)}</div>
      ${p.lead ? `<p class="plan__lead">${p.lead}</p>` : ''}
      <ul class="plan__list">${planCardFeatures(p.id).map((f) => `<li>${esc(f.text)}${f.soon ? ' <span class="soon">Coming soon</span>' : ''}${f.fresh ? ' <span class="tag-pro">New</span>' : ''}</li>`).join('')}</ul>
    </section>`;
  };
  const cell = (v, soon) => (soon ? '<span class="soon">Coming soon</span>' : v === true ? `<span class="cmp__yes" role="img" aria-label="Included"></span>`
    : v === false ? '<span class="cmp__no" role="img" aria-label="Not included"></span>' : esc(v));
  const sharedNote = () => `${SHARED_ROWS} more features are the same on every plan, Free included.`;
  const compare = () => `
    <table class="cmp">
      <caption class="vh">Features of each plan</caption>
      <thead><tr><th scope="col"><span class="vh">Feature</span></th>${PLANS.map((p) => {
        const pr = price(p);
        return `<th scope="col" class="${p.featured ? 'is-featured' : ''}${p.id === current ? ' is-mine' : ''}"><span class="cmp__plan">${p.name}</span><span class="cmp__price">${pr.amount}${p.monthly ? '<small>/mo</small>' : ''}</span></th>`;
      }).join('')}</tr></thead>
      ${PLAN_FEATURES.map((g) => ({ ...g, rows: g.rows.filter((r) => compareAll || !isShared(r)) })).filter((g) => g.rows.length).map((g) => `<tbody>
        <tr class="cmp__group"><th scope="rowgroup" colspan="${PLANS.length + 1}">${g.section}</th></tr>
        ${g.rows.map((r) => `<tr><th scope="row">${esc(r.label)}${r.fresh ? ' <span class="tag-pro">New</span>' : ''}</th>${PLANS.map((pl) => `<td class="${pl.featured ? 'is-featured' : ''}">${cell(r[pl.id], isSoon(r, pl.id))}</td>`).join('')}</tr>`).join('')}
      </tbody>`).join('')}
    </table>`;
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head page-head--pricing">
      <p class="kicker">Pricing</p>
      <h1>Reading is free. <em>Publishing</em> is too.</h1>
      <div class="page-head__row">
        <p>Free holds ${FREE_BOOKS} publications at a time. Upgrade for as many as you like, plus video, privacy, statistics and selling.${current ? ` You are on <strong>${PLAN_NAMES[current]}</strong>.` : ''}</p>
        <div class="billing">
          <label class="billing__switch"><input type="checkbox" data-yearly ${yearlyBilling ? 'checked' : ''}><span class="billing__track" aria-hidden="true"></span><span>Bill yearly <span class="billing__save">save 10%</span></span></label>
        </div>
      </div>
    </header>
    <div class="plans" data-plans>${PLANS.map(plan).join('')}</div>
    <section class="section compare" aria-labelledby="compare-title">
      <h2 class="compare__title" id="compare-title">Compare plans</h2>
      <p class="compare__lede" data-compare-note>${yearlyBilling ? 'Prices per month, billed yearly.' : 'Prices per month, billed monthly.'}</p>
      <p class="compare__hint" aria-hidden="true">Scroll sideways to compare${icon('arrow-right')}</p>
      <div class="cmp-scroll" data-compare tabindex="0" role="region" aria-labelledby="compare-title">${compare()}</div>
      <p class="compare__more"><span data-compare-count>${sharedNote()}</span> <button class="text-link" type="button" data-compare-all aria-expanded="${compareAll}">${compareAll ? 'Hide them' : 'Show them'}</button></p>
    </section>
    <section class="section pricing-faq" aria-labelledby="faq-title">
      <img class="pricing-faq__img" src="images/open-magazine-table.jpg" alt="A magazine lying open on a wooden table next to a potted plant" width="1400" height="2100" loading="lazy" decoding="async">
      <div>
        <h2 class="pricing-faq__title" id="faq-title">Questions</h2>
        ${PRICING_FAQ.map(([q, a], i) => `<details class="help-q"${i ? '' : ' open'}><summary><span>${q}</span>${icon('chevron-down')}</summary><div class="help-q__body"><p>${a}</p></div></details>`).join('')}
      </div>
    </section>
  </div>`;
  // Listeners go on the view's own element: `main` outlives the page and would stack them.
  const view = main.firstElementChild;
  $('[data-yearly]', main).addEventListener('change', (e) => {
    yearlyBilling = e.target.checked;
    $('[data-plans]', main).innerHTML = PLANS.map(plan).join('');
    $('[data-compare]', main).innerHTML = compare();
    $('[data-compare-note]', main).textContent = yearlyBilling ? 'Prices per month, billed yearly.' : 'Prices per month, billed monthly.';
    trackEvent('pricing-billing', { yearly: yearlyBilling });
  });
  $('[data-compare-all]', main).addEventListener('click', (e) => {
    compareAll = !compareAll;
    $('[data-compare]', main).innerHTML = compare();
    e.currentTarget.textContent = compareAll ? 'Hide them' : 'Show them';
    e.currentTarget.setAttribute('aria-expanded', String(compareAll));
  });
  // The members stepper on the Team card: the total follows the box and the monthly/yearly switch.
  const showTotal = () => { const t = $('[data-members-total]', main); if (t) t.innerHTML = teamTotalText(teamMembers, yearlyBilling); };
  bindMembersSteppers(view, (n) => { teamMembers = n; showTotal(); });
  let checkoutOpening = false;
  const buy = async (plan, interval, btn, members = null) => {
    if (checkoutOpening) return; // one checkout at a time, even if the yearly toggle redraws the buttons
    checkoutOpening = true;
    if (btn) { btn.disabled = true; btn.dataset.label = btn.textContent; btn.textContent = 'Opening checkout…'; }
    try {
      await (await cloud()).startPlanCheckout(plan, interval, members);
    } catch (err) {
      toast(err.message || 'Could not open checkout.');
      if (btn) { btn.disabled = false; btn.textContent = btn.dataset.label; }
      checkoutOpening = false;
    }
  };
  view.addEventListener('click', (e) => {
    if (e.target.closest('.plan--free .btn')) trackEvent('pricing-cta', { plan: 'free', signedIn: !!user });
    if (e.target.closest('.plan--team .btn')) trackEvent('pricing-cta', { plan: 'team', signedIn: !!user });
    const btn = e.target.closest('[data-buy]');
    if (!btn) return;
    const plan = btn.dataset.buy;
    const interval = yearlyBilling ? 'year' : 'month';
    const members = plan === 'team' ? teamMembers : null;
    trackEvent('pricing-cta', { plan, interval, signedIn: !!user });
    if (!user) {
      // Sign in first; this page picks the purchase up again when they are back.
      try { sessionStorage.setItem(PENDING_PLAN, JSON.stringify({ plan, interval, members, at: Date.now() })); } catch { /* storage blocked */ }
      rememberReturn('#/pricing');
      toast('Sign in or create a free account to continue');
      location.hash = '#/signin';
      return;
    }
    buy(plan, interval, btn, members);
  });
  // Back from signing in with a plan chosen: carry on to checkout.
  if (user) {
    let pending = null;
    try { pending = JSON.parse(sessionStorage.getItem(PENDING_PLAN) || 'null'); sessionStorage.removeItem(PENDING_PLAN); } catch { /* storage blocked */ }
    if (pending && Date.now() - pending.at < 30 * 60 * 1000 && (['starter', 'pro'].includes(pending.plan) || (pending.plan === 'team' && teamReady)) && pending.plan !== current
        && (pending.interval === 'month' || pending.interval === 'year')) {
      yearlyBilling = pending.interval === 'year';
      if (pending.plan === 'team') teamMembers = clampMembers(pending.members);
      buy(pending.plan, pending.interval, $(`[data-buy="${pending.plan}"]`, main), pending.plan === 'team' ? teamMembers : null);
    }
  }
}

// ------------------------------------------------------------------ explore
const exploreState = { q: '', cat: 'All' };

export async function explore(main) {
  setTitle('Explore', 'Browse flipbooks published on Pagewright: magazines, catalogues, recipe books and portfolios you can read like print.');
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head">
      <h1>Explore</h1>
      <p>${cloudMode ? 'Everything published on Pagewright, newest first, plus the sample publications.' : 'Sample publications anyone can open, plus anything you have published in this browser.'}</p>
    </header>
    <div class="filters">
      <div class="search">
        ${icon('search')}
        <label class="vh" for="q">Search publications</label>
        <input id="q" name="q" type="search" placeholder="Search titles and descriptions" value="${esc(exploreState.q)}" autocomplete="off">
      </div>
      <div class="chips" role="group" aria-label="Filter by category">${skel.chips()}</div>
    </div>
    <div class="grid" aria-live="polite" aria-busy="true" hidden></div>
    ${skel.cards(8)}
  </div>`;
  const chips = $('.chips', main);
  const grid = $('.grid', main);
  const all = await getAllPubs();
  if (!chips.isConnected) return null; // a newer page replaced this one while it loaded
  const cats = ['All', ...new Set([...all.map((p) => p.category).filter(Boolean)])];
  if (!cats.includes(exploreState.cat)) exploreState.cat = 'All';
  let seq = 0;
  let timer;
  const drawChips = () => {
    chips.innerHTML = cats.map((c) => `<button class="chip" type="button" aria-pressed="${c === exploreState.cat}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
  };
  const draw = async () => {
    const my = ++seq;
    grid.setAttribute('aria-busy', 'true');
    let list = null;
    try {
      list = (exploreState.q || exploreState.cat !== 'All') ? await getAllPubs({ q: exploreState.q, category: exploreState.cat }) : all;
    } catch (err) { console.error(err); }
    if (my !== seq) return;
    grid.setAttribute('aria-busy', 'false');
    if (grid.hidden) { skel.clear(main); grid.hidden = false; skel.handoff(grid); }
    if (!list) { grid.innerHTML = '<p class="notice">Could not search just now. Check your connection and try again.</p>'; return; }
    grid.innerHTML = list.length ? list.map((p) => cardHtml(p)).join('')
      : `<div class="empty"><h2>Nothing matches yet.</h2><p>Try another word or category, or <a href="#/upload">publish something</a> of your own.</p></div>`;
  };
  drawChips();
  draw();
  $('#q', main).addEventListener('input', (e) => {
    exploreState.q = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(draw, cloudMode ? 250 : 0);
  });
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    exploreState.cat = b.dataset.cat;
    drawChips();
    draw();
    $(`[data-cat="${CSS.escape(exploreState.cat)}"]`, chips)?.focus();
  });
  return () => clearTimeout(timer);
}

// ------------------------------------------------------------------ upload
// Shared by Publish and Edit pages: the dropzone, "Add a link" and the page sorter.
function pagesEditorHtml(limitMb, video = true) {
  return `
        <label class="dropzone" for="file">
          <input id="file" name="file" type="file" multiple accept="${ACCEPT}">
          <span class="dropzone__body">
            ${icon('upload', 'dropzone__icon')}
            <strong>Drop files here</strong>
            <span class="meta">or click to choose. PDF${video ? ', photos or video' : ' or photos'}, up to <span data-limit>${limitMb}</span> MB each.${video ? '' : ' Your own video files come with Starter.'}</span>
          </span>
        </label>
        <div class="add-link">
          <label for="link-url">Add a link</label>
          <div class="add-link__row">
            <input id="link-url" name="link-url" type="url" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://www.youtube.com/watch?v=…" aria-describedby="link-hint link-error">
            <button class="btn" type="button" data-add-link>Add</button>
          </div>
          <span class="hint" id="link-hint">YouTube, Vimeo, Instagram, TikTok, X, Spotify or SoundCloud. Each link becomes a page.</span>
          <p class="link-error" id="link-error" role="alert" hidden></p>
        </div>
        <p class="prep meta" aria-live="polite" hidden></p>
        <ul class="file-errors" role="alert"></ul>
        <div class="pages-panel" hidden>
          <div class="pages-panel__head">
            <h2>Pages</h2>
            <span class="meta" data-count></span>
          </div>
          <div data-sorter></div>
          <p class="pdf-found" role="status" hidden></p>
          <p class="pdf-found pdf-cut" role="status" hidden></p>
        </div>`;
}

/**
 * Wires the editor inside `root`. Items are new pages from media.js / links, or existing pages
 * ({ existing, type, thumbUrl, label, ... }) when editing. Returns { items, preparing, destroy }.
 * `plan` names the plan the book follows: it sets the largest file, and links need Starter.
 * `counts` promises the real number of pages of the stored PDFs (storedPdfCounts).
 */
function mountPagesEditor(root, { initial = [], isBusy = () => false, onFirstFile = () => {}, plan = () => 'free', counts: counting = null } = {}) {
  const input = $('#file', root);
  const zone = $('.dropzone', root);
  const fileErrs = $('.file-errors', root);
  const prep = $('.prep', root);
  const panel = $('.pages-panel', root);
  let preparing = Promise.resolve();
  let destroyed = false;
  const editing = initial.some((p) => p.existing); // editing a published book, not a new one
  const published = initial.filter((p) => p.existing?.row).map((p) => p.existing.row);
  let counts = new Map(); // real page numbers of the stored PDFs, once known
  const urls = new Map();
  const thumbUrl = (p) => {
    if (p.thumbUrl) return p.thumbUrl;
    if (!urls.has(p)) urls.set(p, p.thumb instanceof Blob ? URL.createObjectURL(p.thumb) : '');
    return urls.get(p);
  };
  const rowThumb = (p) => {
    if (p.type !== 'embed') return thumbUrl(p) ? `<img src="${esc(thumbUrl(p))}" alt="" draggable="false">` : '';
    const t = PROVIDERS[p.embed?.provider]?.thumb?.(p.embed);
    return t ? `<img src="${esc(t)}" alt="" referrerpolicy="no-referrer" draggable="false">` : glyph(p.embed?.provider);
  };
  const rowMeta = (p) => {
    if (p.type === 'embed') return `${!p.existing && editing ? '<span class="tag-new">New</span> ' : ''}Link`;
    const kind = p.type === 'video' ? `Video${p.duration ? ` · ${formatDuration(p.duration)}` : ''}` : ''; // the label already says what an image is
    const parts = [kind, p.width ? `${p.width}×${p.height}` : '', p.blob ? formatBytes(p.blob.size) : ''].filter(Boolean);
    // On the edit page, pages added in this session are marked so they stand out from published ones.
    const isNew = !p.existing && editing;
    return `${isNew ? '<span class="tag-new">New</span> ' : ''}${parts.join(' · ')}`;
  };
  const limitMb = () => Math.round(maxFileBytes(plan()) / 1024 / 1024);
  // What follows from the plan and the pages: the largest file, and what the added PDFs bring along
  // besides their looks (js/pdftext.js).
  const showFound = () => {
    $('[data-limit]', root).textContent = limitMb();
    const el = $('.pdf-found', root);
    const from = cloudMode ? sorter.items.filter((p) => p.pdf) : [];
    const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
    const text = from.filter((p) => p.pdf.text).length;
    const heads = from.reduce((s, p) => s + p.pdf.headings.length, 0);
    const links = from.reduce((s, p) => s + p.pdf.links.length, 0);
    const free = plan() === 'free';
    const found = [text ? `text on ${n(text, 'page', 'pages')}` : '', heads ? `a contents list with ${n(heads, 'entry', 'entries')}` : '', links && !free ? n(links, 'link', 'links') : ''].filter(Boolean);
    const list = found.length > 1 ? `${found.slice(0, -1).join(', ')} and ${found[found.length - 1]}` : found[0];
    const html = [
      list ? `Also coming along from your PDF: ${list}.` : '',
      from.length && !text ? 'There is no text in your PDF, so it was probably scanned. Readers will not be able to search it.' : '',
      links && free ? `Your PDF has ${n(links, 'link', 'links')}. Clickable links come with <a href="#/pricing">Starter and above</a>; you can bring them in later under Edit pages.` : '',
    ].filter(Boolean).join(' ');
    if (el.innerHTML !== html) el.innerHTML = html;
    el.hidden = !html;
    // A PDF that lost a page is not stored: the page is still inside it (js/bookpdf.js).
    const cut = $('.pdf-cut', root);
    const lost = cloudMode && brokenPdfs(sorter.items, published, counts).size > 0;
    const say = !lost ? '' : `${editing ? 'Some pages of the PDF are no longer in the book.' : 'You took pages out of your PDF.'} ${editing ? 'When you save, the stored PDF is deleted' : 'The PDF itself will not be stored'}, because those pages are still inside it. Readers get sharp copies of the pages you keep.${editing && plan() !== 'free' ? ' To keep a full PDF, use Replace the PDF instead.' : ''}`;
    if (cut.textContent !== say) cut.textContent = say;
    cut.hidden = !say;
  };
  const count = () => {
    const n = sorter.items.length;
    panel.hidden = !n;
    $('[data-count]', root).textContent = `${n} page${n === 1 ? '' : 's'}`;
    showFound();
    root.dispatchEvent(new CustomEvent('pages-change', { detail: sorter.items }));
  };
  counting?.then((c) => { counts = c; if (!destroyed) showFound(); }).catch(() => {});
  const sorter = createSorter($('[data-sorter]', root), {
    items: initial,
    thumb: rowThumb,
    label: (p) => (p.type === 'embed' ? embedLabel(p.embed) : p.label || 'Page'),
    meta: rowMeta,
    warning: (p) => p.warning || '',
    disabled: isBusy,
    onChange: count,
    onRemove: (gone) => gone.forEach((g) => { if (urls.get(g)) URL.revokeObjectURL(urls.get(g)); urls.delete(g); }),
  });
  count();

  const addFileError = (msg, more = '') => { const li = document.createElement('li'); li.textContent = msg; li.insertAdjacentHTML('beforeend', more); fileErrs.append(li); };
  const tooBig = (name, size, video) => {
    const more = cloudMode && ['starter', 'pro'].find((x) => fileLimitMb(x) > limitMb() && size <= maxFileBytes(x));
    return [`"${name}" is ${(size / 1024 / 1024).toFixed(1)} MB. Files can be up to ${limitMb()} MB each${cloudMode ? ` on ${PLAN_NAMES[plan()]}` : ''}.${video ? ' Trim the video, or export it as 720p H.264 MP4.' : ''}`,
      more ? ` ${PLAN_NAMES[more]} takes files up to ${fileLimitMb(more)} MB. <a href="#/pricing">Compare plans</a>` : ''];
  };
  const addFiles = (files) => {
    fileErrs.innerHTML = '';
    const arr = [...files];
    preparing = preparing.then(async () => {
      for (const f of arr) {
        if (destroyed) return;
        try {
          const kind = classify(f).kind;
          if (kind === 'video' && cloudMode && plan() === 'free') {
            addFileError(`"${f.name}" is a video. Your own video files come with Starter and above. YouTube and Vimeo links work on every plan.`, ' <a href="#/pricing">Compare plans</a>');
            continue;
          }
          if (f.size > maxFileBytes(plan()) && kind !== 'image' && (kind === 'video' || !cloudMode)) {
            addFileError(...tooBig(f.name, f.size, kind === 'video'));
            continue;
          }
          prep.hidden = false;
          prep.textContent = `Preparing ${f.name}`;
          const made = await processFile(f, {
            maxBytes: maxFileBytes(plan()),
            onStep: (i, n) => { prep.textContent = `Preparing ${f.name}: page ${i} of ${n}`; },
          });
          made.forEach((p) => { p.file = f; });
          sorter.add(made);
          onFirstFile(f);
        } catch (err) {
          if (!(err instanceof MediaError)) console.error(err);
          addFileError(err?.message || `"${f.name}" could not be prepared.`);
        }
      }
      prep.hidden = true;
    });
  };
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, () => zone.classList.remove('is-over')));
  zone.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

  // Links to social posts: parsed against the allowlist in js/embeds.js; each becomes a page.
  const linkInput = $('#link-url', root);
  const linkErr = $('#link-error', root);
  const addLink = () => {
    if (isBusy()) return;
    linkErr.hidden = true;
    linkInput.removeAttribute('aria-invalid');
    let e;
    try {
      e = parseEmbed(linkInput.value);
    } catch (err) {
      linkErr.textContent = err.message;
      linkErr.hidden = false;
      linkInput.setAttribute('aria-invalid', 'true');
      linkInput.focus();
      return;
    }
    const name = providerName(e.provider);
    sorter.add([{ type: 'embed', embed: e, label: `${name}: ${e.url.replace(/^https:\/\/(www\.)?/, '')}`, source: e.url, warning: null }]);
    linkInput.value = '';
    sorter.say(`${name} link added as page ${sorter.items.length}.`);
    onFirstFile(null, embedLabel(e));
  };
  $('[data-add-link]', root).addEventListener('click', addLink);
  linkInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addLink(); } });

  return {
    get items() { return sorter.items; },
    preparing: () => preparing,
    showFound,
    // Files too large for the plan the book follows now: it can change after they were added.
    fit() {
      fileErrs.innerHTML = '';
      const max = maxFileBytes(plan());
      const big = sorter.items.filter((p) => p.blob && p.blob.size > max);
      big.forEach((p) => addFileError(...tooBig(p.label, p.blob.size, p.type === 'video')));
      return !big.length;
    },
    add: addFiles,
    input,
    bar: (i) => $(`.sort-item[data-i="${i}"] .page-row__bar span`, root),
    bars: (show) => $$('.page-row__bar', root).forEach((b) => { b.hidden = !show; }),
    destroy() { destroyed = true; sorter.destroy(); urls.forEach((u) => u && URL.revokeObjectURL(u)); },
  };
}

const savedScope = () => { try { return localStorage.getItem('pw:scope') || ''; } catch { return ''; } };

export async function upload(main) {
  setTitle('Publish');
  const user = cloudMode ? await requireUser(main, {
    title: 'Sign in to publish.',
    lede: 'Reading is open to everyone. To publish, sign in with your email and password, or create a free account.',
    returnTo: '#/upload',
  }) : null;
  if (cloudMode && !user) return null;
  // Teams the user may add books to (editors and owners of an active team). Empty before 0017.
  const publishTeams = cloudMode ? (await teamRoles()).filter((r) => r.active && ['owner', 'editor'].includes(r.role)) : [];
  passOn = await canPassword().catch(() => false);
  const scopedTeam = publishTeams.find((r) => `team:${r.team_id}` === savedScope());
  // A Free account that is full is told before it picks files. The plan may have changed in another
  // tab, so it is read again first. When the count or the plan cannot be read, the form opens and
  // the database decides (0025).
  let books = 0;
  if (cloudMode && planOf(user) === 'free') {
    const c = await cloud();
    books = await c.myBookCount().catch(() => 0);
    if (bookLimitText(books)) {
      const now = await c.reloadProfile();
      if (now) user.profile = now;
      if (!now || planOf(user) !== 'free') books = 0;
    }
  }
  const full = bookLimitHtml(books);
  const bookPlan = () => ($('#pubto', main)?.value ? 'team' : planOf(user));
  const limitMb = Math.round(maxFileBytes(scopedTeam ? 'team' : planOf(user)) / 1024 / 1024);
  if (!main.isConnected) return null; // the publisher moved on while this loaded
  if (full && !publishTeams.length) {
    main.innerHTML = `
  <div class="wrap gate">
    <p class="kicker">Publish</p>
    <h1>Your Free plan is full.</h1>
    <p>${bookLimitText(books)}</p>
    <div class="gate__actions"><a class="btn btn--primary" href="#/pricing">Compare plans</a><a class="text-link" href="#/me">Your publications</a></div>
  </div>`;
    return null;
  }

  main.innerHTML = `
  <div class="wrap">
    <header class="page-head">
      <h1>Publish</h1>
      <p>${cloudMode
        ? `Add your files, put the pages in order, and publish as <a href="#/u/${esc(user.profile?.handle || '')}">${esc(user.profile?.display_name || user.email)}</a>.`
        : 'Add PDFs, photos, videos and links and put the pages in order. Everything is prepared and stored in this browser.'}</p>
    </header>
    ${localNotice()}
    ${full ? `<div class="book-limit" data-full${scopedTeam ? ' hidden' : ''}>${full}</div>` : ''}
    <form class="upload" novalidate>
      <div class="upload__files">${pagesEditorHtml(limitMb, !cloudMode || planOf(user) !== 'free' || publishTeams.length > 0)}</div>
      <div class="form">
        <fieldset class="field kind-choice" hidden>
          <legend>Publish as</legend>
          <label class="radio"><input type="radio" name="kind" value="video" checked><span>Standalone video<small>Its own page with a video player, share link and embed.</small></span></label>
          <label class="radio"><input type="radio" name="kind" value="book"><span>Flipbook<small>A one-page flipbook with the video on the page.</small></span></label>
        </fieldset>
        <div class="field"><label for="title">Title</label><input id="title" name="title" type="text" required maxlength="140"></div>
        <div class="field"><label for="desc">Description</label><textarea id="desc" name="description" maxlength="1200"></textarea></div>
        <div class="row">
          <div class="field"><label for="cat">Category</label>
            <select id="cat" name="category">${CATEGORIES.map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
          ${cloudMode ? '' : '<div class="field"><label for="publisher">Publisher</label><input id="publisher" name="publisher" type="text" maxlength="80"></div>'}
        </div>
        <fieldset class="field">
          <legend class="vh">Permissions</legend>
          <label class="toggle"><span>Allow download<small>Readers can save a PDF, or your original file.</small></span><input type="checkbox" name="allowDownload" checked></label>
          <label class="toggle"><span>Allow sharing<small>Show share links and embed code.</small></span><input type="checkbox" name="allowShare" checked></label>
        </fieldset>
        ${publishTeams.length ? `<div class="field"><label for="pubto">Publish to</label>
          <select id="pubto" name="team"><option value="">Personal</option>${publishTeams.map((r) => `<option value="${esc(r.team_id)}"${r === scopedTeam ? ' selected' : ''}>Team: ${esc(r.name)}</option>`).join('')}</select>
          <span class="hint">A team book is shared with the team and shown on the team page. It cannot be sold.</span></div>` : ''}
        ${cloudMode ? `<div data-vis>${visibilityField('public', scopedTeam ? { profile: { plan: 'team' } } : user)}</div>` : ''}
        <p class="form-error" role="alert" hidden></p>
        <div class="progress" hidden>
          <span class="meta" aria-live="polite"></span>
          <div class="progress__bar" role="progressbar" aria-label="Overall progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div>
        </div>
        <div><button class="btn btn--primary" type="submit">Publish</button></div>
      </div>
    </form>
  </div>`;

  const form = $('form', main);
  const errEl = $('.form-error', main);
  const kindBox = $('.kind-choice', main);
  const prog = $('.progress', main);
  let busy = false;
  const showError = (msg) => { errEl.textContent = msg; errEl.hidden = !msg; };
  const titleEl = $('#title', main);
  const ed = mountPagesEditor(main, {
    isBusy: () => busy,
    plan: bookPlan,
    onFirstFile: (f, fallback) => {
      if (titleEl.value) return;
      if (f) titleEl.value = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      else if (fallback && ed.items.length === 1) titleEl.value = fallback;
    },
  });
  // A team book follows the team's plan, so the visibility choices follow the chosen target.
  $('#pubto', main)?.addEventListener('change', (e) => {
    $('[data-vis]', main).innerHTML = visibilityField('public', e.target.value ? { profile: { plan: 'team' } } : user);
    if (full) { $('[data-full]', main).hidden = !!e.target.value; showError(''); }
    ed.showFound();
  });
  const onPagesChange = (e) => {
    const pages = e.detail;
    kindBox.hidden = !(pages.length === 1 && pages[0].type === 'video');
    showError('');
  };
  main.addEventListener('pages-change', onPagesChange);
  // Files tried out on the home page ("Publish this book"), kept through signing in.
  if (main.isConnected) {
    const waiting = takeFiles();
    if (waiting.length) ed.add(waiting);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    await ed.preparing();
    let pages = [...ed.items];
    if (!pages.length) { showError('Add at least one file or link first.'); ed.input.focus(); return; }
    const data = new FormData(form);
    const title = String(data.get('title') || '').trim();
    if (!title) { showError('Give the publication a title.'); titleEl.focus(); return; }
    if (full && !data.get('team')) {
      showError(`Free holds ${FREE_BOOKS} publications at a time, and you have no place left. Publish to your team, move to Starter, or delete some until you have fewer than ${FREE_BOOKS}.`);
      return;
    }
    if (cloudMode && !data.get('team') && planOf(user) === 'free' && pages.some((x) => x.type === 'video')) {
      showError('Your own video files come with Starter and above. Remove the video, or publish to your team.');
      return;
    }
    if (!ed.fit()) { showError('Remove or replace the files that are too large first.'); return; }
    const passBad = passProblem(data, '');
    if (passBad) { showError(passBad); $('[name="bookPassword"]', form)?.focus(); return; }
    // A full-size original that no longer fits stays behind; the pages made from it are used.
    const max = maxFileBytes(bookPlan());
    pages = pages.map((p) => (p.orig?.blob && p.orig.blob.size > max ? { ...p, orig: null } : p));
    const kind = pages.length === 1 && pages[0].type === 'video' && data.get('kind') === 'video' ? 'video' : 'book';

    // The original file is offered for download when the publication is one PDF or one video.
    const sources = new Set(pages.filter((p) => p.type !== 'embed').map((p) => p.file));
    let original = null;
    const only = sources.size === 1 ? [...sources][0] : null;
    if (only && only.size <= max) {
      const info = classify(only);
      if ((info.kind === 'pdf' && pages.every((p) => p.type !== 'embed')) || (info.kind === 'video' && pages.length === 1)) {
        original = { blob: only, mime: info.mime, ext: info.ext, name: only.name };
      }
    }

    busy = true;
    showError('');
    const btn = $('button[type="submit"]', form);
    btn.disabled = true;
    form.classList.add('is-busy');
    prog.hidden = false;
    const label = $('.meta', prog);
    const bar = $('.progress__bar span', prog);
    const barEl = $('.progress__bar', prog);
    ed.bars(true);
    try {
      label.textContent = 'Making the cover';
      const cover = await makeCover(pages[0]);
      if (!cover) throw new Error('Could not make a cover image from the first page.');
      label.textContent = cloudMode ? 'Uploading' : 'Saving to this browser';
      const id = await publish({
        kind, title,
        description: String(data.get('description') || '').trim(),
        category: String(data.get('category') || 'Other'),
        publisher: String(data.get('publisher') || '').trim(),
        allowDownload: data.get('allowDownload') === 'on',
        allowShare: data.get('allowShare') === 'on',
        visibility: String(data.get('visibility') || 'public'),
        password: String(data.get('bookPassword') || '').trim(),
        teamId: String(data.get('team') || '') || null,
      }, pages, cover, original, ({ index, loaded, total, overall, waiting }) => {
        const pct = Math.round(overall * 100);
        bar.style.width = `${pct}%`;
        barEl.setAttribute('aria-valuenow', String(pct));
        label.textContent = `${waiting ? 'Waiting for your connection' : cloudMode ? 'Uploading' : 'Saving'}: ${pct}%`;
        if (typeof index === 'number') {
          const rb = ed.bar(index);
          if (rb) rb.style.width = `${Math.round((loaded / (total || 1)) * 100)}%`;
        }
      });
      toast('Published');
      location.hash = `#/doc/${id}`;
    } catch (err) {
      console.error(err);
      showError(`Could not publish. ${err?.message || ''} Nothing was saved, so you can try again.`);
      btn.disabled = false;
      form.classList.remove('is-busy');
      prog.hidden = true;
      ed.bars(false);
      busy = false;
    }
  });

  // Warn before leaving while files are on their way.
  const guard = (e) => { if (busy) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', guard);
  return () => { window.removeEventListener('beforeunload', guard); main.removeEventListener('pages-change', onPagesChange); ed.destroy(); };
}

// ------------------------------------------------------------------ edit pages (owner, after publishing)
export async function editPages(main, id) {
  const p = await getPub(id).catch(() => null);
  if (!p) return notFound(main);
  if (!main.isConnected) return null; // the reader moved on while this loaded
  setTitle(`Edit pages: ${p.title}`);
  const user = p.source === 'cloud' ? await getUser() : null;
  if (p.teamId) await teamRoles();
  if (!canEdit(p, user) || p.source === 'sample') {
    main.innerHTML = `<div class="wrap gate"><h1>Only the publisher or a team editor can edit these pages.</h1><p><a class="text-link" href="#/doc/${esc(p.id)}">Back to the publication</a></p></div>`;
    return null;
  }
  if (p.format !== 'media' || p.kind === 'video') {
    main.innerHTML = `<div class="wrap gate"><h1>These pages cannot be edited.</h1><p>Older PDF uploads and standalone videos keep their pages as they are.</p><p><a class="text-link" href="#/doc/${esc(p.id)}">Back to the publication</a></p></div>`;
    return null;
  }
  const bookPlan = paidTeam(p, user) ? 'team' : planOf(user);
  const limitMb = Math.round(maxFileBytes(bookPlan) / 1024 / 1024);
  const { items: initial, revoke, left } = await getEditablePages(p);
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head">
      <h1>Edit pages</h1>
      <p>Reorder, remove or add pages to <a href="#/doc/${esc(p.id)}">${esc(p.title)}</a>. The first page is the cover. Nothing changes until you save.</p>
    </header>
    ${p.source === 'cloud' ? replacePdfHtml(initial, bookPlan !== 'free') : ''}
    ${p.source === 'cloud' && initial.some((x) => x.existing?.row.type === 'image' && x.existing.row.original_path && Number.isInteger(x.existing.row.original_page)) ? `<section class="pdf-import" aria-label="Bring in from the PDF">
      <p><strong>Bring in from the PDF.</strong> Reads the original PDF of this publication again and adds its text, contents list and links. Links you drew yourself stay.</p>
      <button class="btn" type="button" data-import>Bring in</button>
      <p class="meta" role="status" data-import-note hidden></p>
    </section>` : ''}
    <form class="upload upload--edit" novalidate>
      <div class="upload__files">${pagesEditorHtml(limitMb, !cloudMode || !!paidTeam(p, user) || planOf(user) !== 'free')}</div>
      <div class="form edit-bar">
        <p class="form-error" role="alert" hidden></p>
        <div class="progress" hidden>
          <span class="meta" aria-live="polite"></span>
          <div class="progress__bar" role="progressbar" aria-label="Saving progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div>
        </div>
        <div class="gate__actions"><button class="btn btn--primary" type="submit">Save pages</button><a class="btn" href="#/doc/${esc(p.id)}">Cancel</a></div>
      </div>
    </form>
  </div>`;
  const form = $('form', main);
  const errEl = $('.edit-bar .form-error', main);
  const prog = $('.edit-bar .progress', main);
  let busy = false;
  let held = false; // a replacement stopped halfway: saving this list would undo it
  const ed = mountPagesEditor(main, { initial, isBusy: () => busy, plan: () => bookPlan, counts: p.source === 'cloud' ? storedPdfCounts(p, initial.map((x) => x.existing.row)) : null });
  if (left) { errEl.textContent = 'An old file of this publication could not be deleted yet. Reload this page to try again.'; errEl.hidden = false; }
  const swap = p.source !== 'cloud' ? null : mountReplacePdf(main, {
    pub: p, items: initial, maxBytes: maxFileBytes(bookPlan),
    // One at a time: replacing, importing and saving all write the same pages.
    busy: (on) => {
      if (on === undefined) return busy;
      busy = on;
      $('.upload button[type="submit"]', main).disabled = on || held;
      const bring = $('[data-import]', main);
      if (bring) bring.disabled = on || held;
      return busy;
    },
    hold: () => {
      held = true;
      main.querySelectorAll('.upload button[type="submit"], [data-import]').forEach((b) => { b.disabled = true; });
    },
    edited: () => ed.items.length !== initial.length || ed.items.some((x, i) => x !== initial[i]),
  });
  $('[data-import]', main)?.addEventListener('click', async (e) => {
    if (busy) return;
    const btn = e.currentTarget;
    const note = $('[data-import-note]', main);
    const save = $('button[type="submit"]', main);
    busy = true;
    btn.disabled = true;
    save.disabled = true; // the two would write the same pages at once
    note.hidden = false;
    note.textContent = 'Opening the PDF';
    try {
      const got = await importFromPdf(p, (i, n) => { note.textContent = `Reading page ${i} of ${n}`; });
      const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
      note.textContent = `${got.text || got.headings || got.links ? `Added: text on ${n(got.text, 'page', 'pages')}, ${n(got.headings, 'contents entry', 'contents entries')}, ${n(got.links, 'link', 'links')}.` : 'Nothing new was found in the PDF.'}${got.linksNeedPlan ? ' The PDF also has links, which come with Starter and above.' : ''}`;
    } catch (err) {
      console.error(err);
      note.textContent = `Could not read the PDF. ${err?.message || ''}`;
    }
    btn.disabled = false;
    save.disabled = false;
    busy = false;
  });
  // Warn before leaving mid-save, so a half-finished save can be retried from this tab.
  const guard = (e) => { if (busy) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', guard);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || held) return;
    await ed.preparing();
    const items = [...ed.items];
    if (!items.length) { errEl.textContent = 'A publication needs at least one page.'; errEl.hidden = false; return; }
    busy = true;
    errEl.hidden = true;
    form.classList.add('is-busy');
    $('button[type="submit"]', form).disabled = true;
    prog.hidden = false;
    const bar = $('.progress__bar span', prog);
    try {
      const kept = await savePages(p, items, ({ overall, text }) => {
        const pct = Math.round((overall || 0) * 100);
        bar.style.width = `${pct}%`;
        $('.meta', prog).textContent = `${text || 'Saving'}: ${pct}%`;
      });
      if (kept) { // saved, but an old file is still there: say so instead of leaving
        busy = false;
        held = true;
        form.classList.remove('is-busy');
        prog.hidden = true;
        errEl.textContent = 'The pages are saved, but an old file could not be deleted yet. Reload this page to try again.';
        errEl.hidden = false;
        return;
      }
      toast('Pages saved');
      location.hash = `#/doc/${p.id}`;
    } catch (err) {
      console.error(err);
      errEl.textContent = `Could not save the pages. ${err?.message || ''}`;
      errEl.hidden = false;
      form.classList.remove('is-busy');
      $('button[type="submit"]', form).disabled = false;
      prog.hidden = true;
      busy = false;
    }
  });
  return () => { window.removeEventListener('beforeunload', guard); swap?.destroy(); ed.destroy(); revoke(); };
}

// ------------------------------------------------------------------ publication page
export async function doc(main, id, paid = false) {
  main.innerHTML = skel.docPage();
  const p = await getPub(id).catch((err) => { console.error(err); return null; });
  if (!p) {
    const waiting = await lockedBook(id);
    return waiting ? unlockScreen(main, id, waiting, () => doc(main, id, paid)) : notFound(main);
  }
  if (!main.isConnected) return null; // the reader moved on while this loaded
  setTitle(p.title, p.description);
  const user = p.source === 'cloud' ? await getUser() : null;
  if (p.teamId) await teamRoles();
  const isOwner = p.source === 'local' || (user && user.id === p.owner);
  // Owners, and editors of the book's team, manage it; deleting a team book is narrower.
  const canManage = isOwner || canEdit(p, user);
  const mayDelete = isOwner || canDelete(p, user);
  const canShare = p.allowShare !== false && p.status !== 'draft' && p.visibility !== 'private';
  const isVideo = p.kind === 'video';
  const by = p.publisherHandle
    ? `<a href="#/u/${esc(p.publisherHandle)}">${esc(p.publisher)}</a>`
    : esc(p.publisher || 'Independent');
  const format = p.format === 'pdf' ? 'PDF' : isVideo ? 'Video' : 'Flipbook';
  const forSale = p.price != null && !isOwner;
  const locked = forSale && !p.purchased;
  const priceLabel = p.price != null ? formatPrice(p.price, p.currency) : '';
  // The same cap the server applies: at least one page stays behind the paywall.
  const previewCount = Math.max(0, Math.min(p.previewPages ?? 3, (p.pages || (p.previewPages ?? 3) + 1) - 1));
  main.innerHTML = `
  <article class="wrap doc">
    <div class="doc__cover"><a href="#/read/${esc(p.id)}" aria-label="${isVideo ? 'Watch' : 'Read'} ${esc(p.title)}">${coverHtml(p, { eager: true })}</a></div>
    <div>
      <p class="kicker">${esc(p.category || 'Other')}</p>
      <h1 class="doc__title">${esc(p.title)}</h1>
      <p class="doc__byline">Published by ${by}${p.date ? `, ${esc(formatDate(p.date))}` : ''}</p>
      ${p.teamHandle ? `<p class="doc__team">From the team <a href="#/t/${esc(p.teamHandle)}">${esc(p.teamName || p.teamHandle)}</a></p>` : ''}
      <div class="doc__socials" data-socials></div>
      <dl class="doc__facts">
        <div><dt>${isVideo ? 'Type' : 'Pages'}</dt><dd>${isVideo ? 'Video' : (p.pages || '-')}</dd></div>
        ${p.source !== 'cloud' ? `<div><dt>Views here</dt><dd>${Number(viewCount(p) || 0).toLocaleString()}</dd></div>`
          : !canManage ? '' : `<div><dt>Views</dt><dd>${hasPro(user, paidTeam(p, user)) ? Number(viewCount(p) || 0).toLocaleString() : '<a href="#/pricing">With Pro</a>'}</dd></div>`}
        <div><dt>Format</dt><dd>${format}</dd></div>
        ${p.price != null ? `<div><dt>Price</dt><dd>${esc(priceLabel)}</dd></div>` : ''}
      </dl>
      ${p.description ? `<p class="doc__desc">${esc(p.description)}</p>` : ''}
      <div class="doc__actions">
        ${locked ? `<button class="btn btn--primary" type="button" data-buy>Buy for ${esc(priceLabel)}</button>
        <a class="btn" href="#/read/${esc(p.id)}">${icon('book')}Read the first ${previewCount} pages</a>`
        : `<a class="btn btn--primary" href="#/read/${esc(p.id)}">${icon('book')}${isVideo ? 'Watch' : 'Read'}</a>${!isVideo && lastPage(p) ? `<a class="btn" href="#/read/${esc(p.id)}/${lastPage(p)}">Continue from page ${lastPage(p)}</a>` : ''}`}
        ${canDownload(p, user) ? `<button class="btn" type="button" data-download>${icon('download')}Download</button>` : ''}
        ${p.source === 'cloud' && canManage ? `<a class="btn" href="#/me"${p.teamId ? ` data-scope-to="team:${esc(p.teamId)}"` : ''}>Edit</a>` : ''}
        ${canManage && p.format === 'media' && !isVideo ? `<a class="btn" href="#/edit/${esc(p.id)}" data-edit-pages>Edit pages</a>` : ''}
        ${isOwner && !isVideo && p.source !== 'sample' && p.status !== 'draft' ? `<a class="btn" href="#/gif/${esc(p.id)}">${icon('image')}Make a GIF${hasPro(user, paidTeam(p, user)) ? '' : ' <span class="tag-pro">Pro</span>'}</a>` : ''}
        ${mayDelete ? `<button class="btn btn--danger" type="button" data-delete>${icon('trash')}Delete</button>` : ''}
      </div>
      ${forSale && p.purchased ? '<p class="doc__note doc__note--owned">You own this publication. Find it any time under Purchases in your account menu.</p>' : ''}
      ${locked ? '<p class="doc__note" data-paying hidden>Payment received. Unlocking your copy…</p>' : ''}
      ${isOwner && p.price != null ? `<p class="doc__note">For sale at ${esc(priceLabel)}. Readers see the first ${p.previewPages} pages free. Change it under <a href="#/dashboard/sales">Dashboard, Sales</a>.</p>` : ''}
      ${p.source === 'local' ? '<p class="doc__note">Stored in this browser. View counts are counted on this device only.</p>'
        : p.source === 'sample' ? '<p class="doc__note">View counts are counted on this device only.</p>'
        : p.status === 'draft' ? '<p class="doc__note">This is an unfinished draft (an upload that did not complete). Only you can see it. Delete it and publish again.</p>'
        : p.visibility === 'private' ? `<p class="doc__note">Private: ${p.teamId ? 'only the team can see this publication' : 'only you can see this publication'}. Change it in your Dashboard, under Publications.</p>`
        : p.visibility === 'unlisted' ? `<p class="doc__note">Unlisted: it is not on the shelf or ${isOwner ? 'your' : 'the publisher\'s'} profile, but anyone with the link can read it.</p>`
        : p.visibility === 'password' ? `<p class="doc__note">${canManage ? 'Password-protected: readers need the link and the password you chose. Change it in your Dashboard, under Publications.' : 'Password-protected: anyone you send the link to needs the password too.'}</p>` : ''}
      ${canShare ? shareMarkup(p) : ''}
      ${p.credits?.length ? `<div class="doc__credits"><p class="footer-heading">Photography in this publication</p><ul>
        ${p.credits.map((c) => `<li><a href="${esc(c.page)}" rel="noopener">${esc(c.name)}</a> on Unsplash</li>`).join('')}</ul></div>` : ''}
    </div>
  </article>
  ${p.source === 'cloud' && p.status !== 'draft' ? '<section class="wrap comments" data-comments aria-labelledby="comments-h"></section>' : ''}`;
  const shareEl = $('.share', main);
  if (shareEl) bindShare(shareEl);
  skel.handoff(main);
  const commentsSlot = $('[data-comments]', main);
  if (commentsSlot) { commentsSlot.setAttribute('aria-busy', 'true'); commentsSlot.innerHTML = skel.comments(); }
  if (commentsSlot) mountComments(commentsSlot, p, user, canManage);
  // Editing a team book opens the team library, not the personal one.
  $('[data-scope-to]', main)?.addEventListener('click', (e) => {
    try { localStorage.setItem('pw:scope', e.currentTarget.dataset.scopeTo); } catch { /* storage blocked */ }
  });
  if (p.source === 'cloud' && p.publisherHandle) {
    // The publisher's social links (needs 0003_socials.sql; quietly absent without it).
    cloud().then((c) => c.getProfileByHandle(p.publisherHandle)).then((prof) => {
      const slot = $('[data-socials]', main);
      if (slot && prof?.socials) slot.innerHTML = socialLinksHtml(prof.socials, prof.display_name || prof.handle, prof.id);
    }).catch(() => {});
  }
  $('[data-download]', main)?.addEventListener('click', () => openDownloadDialog(p, document.body, user));
  $('[data-buy]', main)?.addEventListener('click', (e) => buyPublication(p, e.currentTarget));
  $('[data-delete]', main)?.addEventListener('click', async (e) => {
    const where = p.source === 'local' ? 'from this browser' : 'for everyone';
    if (!window.confirm(`Delete "${p.title}" ${where}? This cannot be undone.`)) return;
    e.currentTarget.disabled = true;
    try {
      await deletePub(p);
      toast('Publication deleted');
      location.hash = p.source === 'cloud' ? '#/me' : '#/explore';
    } catch (err) {
      e.currentTarget.disabled = false;
      toast(`Could not delete: ${err.message}`);
    }
  });
  // Back from Stripe: the webhook records the purchase within a few seconds.
  if (paid && locked) {
    const note = $('[data-paying]', main);
    if (note) note.hidden = false;
    const here = location.hash;
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      // Stop when the reader has moved on to another page.
      if (location.hash !== here || !note?.isConnected) return;
      if (await cloud().then((c) => c.hasPurchased(p.id)).catch(() => false)) {
        if (location.hash !== here) return;
        toast('Thank you! Your copy is unlocked.');
        location.replace(`#/doc/${p.id}`);
        return;
      }
    }
    if (note) note.textContent = 'Payment received. Your copy is taking longer than usual to unlock: reload this page in a minute.';
  }
}

// ------------------------------------------------------------------ comments
const COMMENT_MAX = 1000;

/**
 * The comment thread under a cloud publication: list, form for signed-in readers, delete for
 * authors and the publisher, and the publisher's on/off switch. Hidden entirely when the
 * database has no comments table yet (0004_comments.sql not run).
 */
async function mountComments(slot, p, user, isOwner) {
  let data;
  try {
    data = await (await cloud()).getComments(p.id);
  } catch (err) {
    console.error(err);
    slot.setAttribute('aria-busy', 'false');
    slot.innerHTML = '<p class="notice">Comments could not be loaded right now.</p>';
    return;
  }
  slot.setAttribute('aria-busy', 'false');
  if (!data) { slot.hidden = true; return; }
  let { allowed, items } = data;
  const pageMax = p.kind === 'video' ? 0 : Number(p.pages) || 0;
  const canPinHere = p.kind !== 'video' && (await cloud()).canPin?.();

  const itemHtml = (c) => {
    const mine = user && c.author === user.id;
    const who = c.handle ? `<a href="#/u/${esc(c.handle)}">${esc(c.name)}</a>` : esc(c.name);
    const pinned = c.x !== null && c.y !== null;
    const onPage = c.page && pageMax
      ? ` <a class="comment__page" href="#/read/${esc(p.id)}/${c.page}${pinned ? `/c/${esc(c.id)}` : ''}">${pinned ? `${icon('pin', 'icon--xs')} pinned on page ${c.page}` : `on page ${c.page}`}</a>` : '';
    return `<li class="comment" data-id="${esc(c.id)}">
      <span class="avatar avatar--sm" aria-hidden="true">${esc(c.name.trim().charAt(0).toUpperCase() || '?')}</span>
      <div class="comment__main">
        <p class="comment__head"><strong>${who}</strong>${p.owner === c.author ? ' <span class="comment__badge">Publisher</span>' : ''}${onPage}
          <time datetime="${esc(c.date)}" title="${esc(new Date(c.date).toLocaleString())}">${esc(timeAgo(c.date))}</time></p>
        <p class="comment__body">${esc(c.body)}</p>
        ${mine || isOwner ? `<button class="text-link comment__del" type="button" data-del>${mine ? 'Delete' : 'Remove'}</button>` : ''}
      </div>
    </li>`;
  };

  const formHtml = () => {
    if (!allowed) return `<p class="comments__off">${isOwner ? 'Comments are off. Readers cannot add new ones.' : 'The publisher has turned comments off.'}</p>`;
    if (!user) return '<p class="comments__signin"><a href="#/signin" data-signin>Sign in</a> or <a href="#/signin/create" data-signin>create a free account</a> to join the conversation.</p>';
    return `<form class="comments__form" novalidate>
      <label class="vh" for="comment-body">Your comment</label>
      <textarea id="comment-body" name="body" rows="3" maxlength="${COMMENT_MAX}" placeholder="Add a comment…" required></textarea>
      <div class="comments__row">
        ${pageMax > 1 ? `<label class="comments__pagefield">About page <input type="number" name="page" min="1" max="${pageMax}" inputmode="numeric" placeholder="any"></label>` : ''}
        <span class="meta" data-left aria-live="polite"></span>
        <button class="btn btn--primary" type="submit" disabled>Post</button>
      </div>
      <p class="link-error" role="alert" hidden></p>
      ${canPinHere ? `<p class="comments__tip">${icon('pin', 'icon--xs')} Want to point at something? <a href="#/read/${esc(p.id)}">Open the reader</a> and use <strong>Pin a comment</strong> to leave it on a spot on the page.</p>` : ''}
    </form>`;
  };

  const bindForm = () => {
    $$('[data-signin]', slot).forEach((a) => a.addEventListener('click', () => rememberReturn(`#/doc/${p.id}`)));
    const form = $('.comments__form', slot);
    if (!form) return;
    const ta = form.elements.body;
    const btn = $('button[type=submit]', form);
    const left = $('[data-left]', form);
    const err = $('.link-error', form);
    const sync = () => {
      const n = ta.value.trim().length;
      btn.disabled = !n || n > COMMENT_MAX;
      left.textContent = n > COMMENT_MAX - 150 ? `${COMMENT_MAX - n} left` : '';
    };
    ta.addEventListener('input', sync);
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (btn.disabled) return;
      const pg = form.elements.page ? parseInt(form.elements.page.value, 10) : NaN;
      btn.disabled = true;
      err.hidden = true;
      try {
        const c = await (await cloud()).addComment(p.id, ta.value, Number.isInteger(pg) && pg >= 1 && pg <= pageMax ? pg : null);
        items = [...items, c];
        render();
        toast('Comment posted');
        $(`.comment[data-id="${CSS.escape(c.id)}"]`, slot)?.scrollIntoView({ block: 'nearest' });
      } catch (ex) {
        err.textContent = ex.message || 'Could not post your comment.';
        err.hidden = false;
        btn.disabled = false;
      }
    });
  };

  const render = () => {
    slot.innerHTML = `
      <div class="comments__top">
        <h2 id="comments-h">Comments <span class="meta">${items.length || ''}</span></h2>
        ${isOwner ? `<label class="comments__toggle"><input type="checkbox" data-allow ${allowed ? 'checked' : ''}> Allow comments</label>` : ''}
      </div>
      ${formHtml()}
      ${items.length ? `<ol class="comments__list">${items.map(itemHtml).join('')}</ol>`
        : `<p class="comments__empty">${allowed ? 'No comments yet.' : ''}</p>`}`;
    bindForm();
  };

  slot.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (!del) return;
    const li = del.closest('.comment');
    if (!window.confirm('Delete this comment? This cannot be undone.')) return;
    del.disabled = true;
    try {
      await (await cloud()).deleteComment(li.dataset.id);
      items = items.filter((c) => c.id !== li.dataset.id);
      render();
      toast('Comment deleted');
    } catch (ex) {
      del.disabled = false;
      toast(ex.message || 'Could not delete the comment.');
    }
  });
  slot.addEventListener('change', async (e) => {
    const box = e.target.closest('[data-allow]');
    if (!box) return;
    box.disabled = true;
    try {
      await (await cloud()).setAllowComments(p.id, box.checked);
      allowed = box.checked;
      render();
      toast(allowed ? 'Comments are on' : 'Comments are off');
    } catch (ex) {
      box.checked = !box.checked;
      box.disabled = false;
      toast(`Could not change this: ${ex.message}`);
    }
  });
  render();
}

// ------------------------------------------------------------------ password-protected books
/** Asks for a book's password, then shows what was asked for (`open` draws it into `main`). */
function unlockScreen(main, id, book, open, embed = false) {
  if (!main.isConnected) return null;
  setTitle(book.title);
  main.innerHTML = `
  <div class="unlock${embed ? ' unlock--embed' : ''}"><div class="wrap gate">
    <p class="kicker">${icon('lock')}Password needed</p>
    <h1>${esc(book.title)}</h1>
    <p>${esc(book.publisher || 'The publisher')} has locked this publication. Enter the password they gave you to read it.</p>
    <form class="form gate__form" novalidate>
      <div class="field"><label for="book-pass">Password</label>
        <input id="book-pass" name="pass" type="password" maxlength="72" autocomplete="off" autocapitalize="none" spellcheck="false" required aria-describedby="book-pass-err">
        <label class="unlock__show"><input type="checkbox" data-show><span>Show password</span></label></div>
      <p class="form-error" id="book-pass-err" role="alert" hidden></p>
      <div><button class="btn btn--primary" type="submit">Open</button></div>
    </form>
    ${embed ? '' : '<div class="gate__actions"><a class="text-link" href="#/explore">Explore other publications</a></div>'}
  </div></div>`;
  const form = $('form', main);
  const input = $('#book-pass', main);
  const err = $('.form-error', main);
  const btn = $('button[type="submit"]', main);
  let gone = false;
  let inner = null;
  const fail = (text) => { err.textContent = text; err.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); input.select(); };
  $('[data-show]', main).addEventListener('change', (e) => { input.type = e.target.checked ? 'text' : 'password'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (btn.disabled) return;
    if (!input.value.trim()) { fail('Enter the password.'); return; }
    btn.disabled = true;
    btn.textContent = 'Opening…';
    err.hidden = true;
    input.removeAttribute('aria-invalid');
    try {
      const got = await unlockBook(id, input.value);
      if (gone) return;
      if (got.ok) {
        const done = await open();
        if (gone) { if (typeof done === 'function') done(); return; }
        inner = done;
        const h = $('.doc__title', main);
        if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
        return;
      }
      fail(got.wait ? `Too many tries. Wait ${got.wait} ${got.wait === 1 ? 'minute' : 'minutes'}, then try again.` : 'That password did not work. Check it with the publisher.');
    } catch (ex) {
      console.error(ex);
      if (gone) return;
      fail('Could not check the password. Look at your connection and try again.');
    }
    btn.disabled = false;
    btn.textContent = 'Open';
  });
  // After the router has moved focus to the page. An embed must not pull the page around it.
  if (!embed) setTimeout(() => { if (!gone && input.isConnected) input.focus({ preventScroll: true }); }, 0);
  return () => { gone = true; if (typeof inner === 'function') inner(); };
}

// ------------------------------------------------------------------ reader / embed
export async function read(main, id, page, embed = false, pin = null) {
  main.innerHTML = skel.readerPage();
  const p = await getPub(id).catch((err) => { console.error(err); return null; });
  if (!p) {
    const waiting = await lockedBook(id);
    if (waiting) return unlockScreen(main, id, waiting, () => read(main, id, page, embed, pin), embed);
    if (embed) { main.innerHTML = '<p class="notice wrap">This publication is not available.</p>'; return null; }
    return notFound(main);
  }
  if (!main.isConnected) return null; // the reader moved on while this loaded
  setTitle(p.title, p.description);
  const branding = await getBranding(p);
  if (!main.isConnected) return null;
  const viewer = p.kind === 'video'
    ? new VideoPlayer(main, p, { embed, branding })
    : new Reader(main, p, { embed, startPage: Math.max(0, (Number(page) || 1) - 1), pin, branding });
  viewer.init();
  return () => viewer.destroy();
}

// ------------------------------------------------------------------ usernames
const HANDLE_RE = /^[a-z0-9_]{3,30}$/;
const RANDOM_HANDLE_RE = /^reader_[0-9a-f]{8}$/;
const HANDLE_RULE = '3 to 30 lowercase letters, numbers or underscores.';

/**
 * Live username check: lowercases as you type and, 400ms after the last key, asks whether the
 * name is free. Returns { state(): 'ok'|'taken'|'invalid'|'checking'|'error'|'empty', ready() }.
 * `mine` is the user's current handle (always counts as available).
 */
function bindUsernameCheck(input, out, { mine: mineOpt = '', onChange } = {}) {
  const mineNow = () => (typeof mineOpt === 'function' ? mineOpt() : mineOpt);
  let state = input.value ? 'checking' : 'empty';
  let seq = 0;
  let timer;
  let pending = Promise.resolve();
  const show = (st, text) => {
    state = st;
    out.textContent = text;
    out.dataset.state = st;
    input.setAttribute('aria-invalid', String(st === 'taken' || st === 'invalid'));
    onChange?.(st, input.value);
  };
  const run = () => {
    const v = input.value;
    const my = ++seq;
    if (!v) { show('empty', ''); return Promise.resolve(); }
    if (!HANDLE_RE.test(v)) { show('invalid', `Use ${HANDLE_RULE}`); return Promise.resolve(); }
    const mine = mineNow();
    if (mine && v === mine) { show('ok', 'This is your current username.'); return Promise.resolve(); }
    show('checking', 'Checking…');
    pending = cloud().then((c) => c.isHandleAvailable(v, mine)).then((free) => {
      if (my === seq) show(free ? 'ok' : 'taken', free ? 'Available' : 'Taken');
    }).catch(() => { if (my === seq) show('error', 'Could not check right now. You can still try.'); });
    return pending;
  };
  input.addEventListener('input', () => {
    const pos = input.selectionStart;
    const clean = input.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (clean !== input.value) { input.value = clean; try { input.setSelectionRange(pos, pos); } catch { /* not focusable */ } }
    clearTimeout(timer);
    seq++;
    if (!clean) { show('empty', ''); return; }
    show('checking', 'Checking…');
    timer = setTimeout(run, 400);
  });
  if (input.value) run();
  return {
    state: () => state,
    /** Runs any pending check now and resolves with the final state. */
    async ready() { if (state === 'checking') { clearTimeout(timer); await run(); } return state; },
  };
}

// ------------------------------------------------------------------ sign in
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Same rules as Supabase Auth's "lowercase, uppercase letters, digits and symbols" setting (symbols are its exact set).
const PW_RULES = [
  { id: 'len', label: 'At least 8 characters', test: (p) => p.length >= 8 },
  { id: 'upper', label: 'An uppercase letter', test: (p) => /[A-Z]/.test(p) },
  { id: 'lower', label: 'A lowercase letter', test: (p) => /[a-z]/.test(p) },
  { id: 'digit', label: 'A number', test: (p) => /[0-9]/.test(p) },
  { id: 'symbol', label: 'A symbol, such as ! ? # or @', test: (p) => /[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/.test(p) },
];
const PW_RULE_TEXT = 'Use at least 8 characters, with an uppercase letter, a lowercase letter, a number and a symbol.';
const pwRulesMarkup = () => `<ul class="pw-rules" id="pw-rules">${PW_RULES.map((r) => `<li data-rule="${r.id}"><span class="pw-rules__label">${r.label}</span><span class="vh"> (not met)</span></li>`).join('')}</ul>`;
const pwMeetsRules = (p) => PW_RULES.every((r) => r.test(p));
/** Ticks each rule in the checklist as the person types. */
function bindPwRules(input, list) {
  const update = () => PW_RULES.forEach((r) => {
    const li = list.querySelector(`[data-rule="${r.id}"]`);
    const ok = r.test(input.value);
    li.classList.toggle('is-met', ok);
    li.querySelector('.vh').textContent = ok ? ' (met)' : ' (not met)';
  });
  input.addEventListener('input', update);
  update();
}

const isTaken = (ex) => ex?.code === 'user_already_exists' || /already registered|already exists/i.test(ex?.message || '');
const isUnconfirmed = (ex) => ex?.code === 'email_not_confirmed' || /email not confirmed/i.test(ex?.message || '');

function authMessage(ex) {
  const m = ex?.message || '';
  if (/invalid login credentials/i.test(m)) return 'That email and password do not match. Check them, or reset your password.';
  if (isUnconfirmed(ex)) return 'Confirm your email first: open the link we sent when you created the account.';
  if (isTaken(ex)) return 'An account with this email already exists. Sign in instead.';
  const wait = /after (\d+) seconds?/i.exec(m);
  if (wait) return `We just sent one. You can ask again in ${wait[1]} second${wait[1] === '1' ? '' : 's'}.`;
  if (/error sending/i.test(m)) return 'The email could not be sent. Wait a few minutes, then try again.';
  if (/rate limit|too many|seconds/i.test(m)) return 'Too many attempts or emails in a short time. Wait a minute and try again.';
  if (/password/i.test(m) && /(contain|each)/i.test(m)) return PW_RULE_TEXT;
  if (/password/i.test(m) && /(short|least|weak|characters)/i.test(m)) return m;
  return m ? `Something went wrong. ${m}` : 'Something went wrong. Try again.';
}

export async function signin(main, initialMode = 'signin') {
  setTitle('Sign in');
  if (!cloudMode) { needsCloud(main, 'Sign in'); return null; }
  const user = await getUser();
  if (user) {
    main.innerHTML = `
    <div class="wrap gate">
      <p class="kicker">Signed in</p>
      <h1>You are signed in.</h1>
      <p>As ${esc(user.email)}${user.profile ? `, publishing as ${esc(user.profile.display_name || user.profile.handle)}` : ''}.</p>
      <div class="gate__actions"><a class="btn btn--primary" href="#/upload">Publish</a><a class="text-link" href="#/me">Publications</a></div>
    </div>`;
    return null;
  }

  let mode = initialMode; // 'signin' | 'signup' | 'reset' | 'link'
  const copy = {
    signin: { kicker: 'Sign in', h: 'Welcome back.', p: 'Sign in with your email and password.', btn: 'Sign in' },
    signup: { kicker: 'Create account', h: 'Start publishing.', p: 'Create an account with your email and a password.', btn: 'Create account' },
    reset: { kicker: 'Reset password', h: 'Forgot your password?', p: 'We will email you a link to set a new one. Open it in this browser.', btn: 'Email me a reset link' },
    link: { kicker: 'Email link', h: 'Sign in without a password.', p: 'We will email you a sign-in link. Open it in this browser on this device.', btn: 'Email me a link' },
  };

  const render = () => {
    const c = copy[mode];
    const needsPw = mode === 'signin' || mode === 'signup';
    main.innerHTML = `
    <div class="wrap gate">
      <p class="kicker">${c.kicker}</p>
      <h1>${c.h}</h1>
      <p>${c.p}</p>
      <form class="form gate__form" novalidate>
        <div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" required></div>
        ${mode === 'signup' ? `<div class="field"><label for="username">Username</label>
          <input id="username" name="username" type="text" maxlength="30" autocomplete="username" autocapitalize="none" spellcheck="false" required aria-describedby="username-hint username-status">
          <span class="hint" id="username-hint">3 to 30 lowercase letters, numbers or underscores. This is your public profile link.</span>
          <span class="username-status" id="username-status" aria-live="polite"></span></div>` : ''}
        ${needsPw ? `<div class="field"><label for="password">Password</label><input id="password" name="password" type="password" minlength="8" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" required${mode === 'signup' ? ' aria-describedby="pw-rules"' : ''}>${mode === 'signup' ? pwRulesMarkup() : ''}</div>` : ''}
        <p class="form-error" role="alert" hidden></p>
        <div class="gate__fix" hidden></div>
        <div><button class="btn btn--primary" type="submit">${c.btn}</button></div>
      </form>
      <div class="gate__actions">
        ${mode !== 'signin' ? '<button class="text-link" type="button" data-mode="signin">Sign in with a password</button>' : ''}
        ${mode !== 'signup' ? '<button class="text-link" type="button" data-mode="signup">Create an account</button>' : ''}
        ${mode === 'signin' ? '<button class="text-link" type="button" data-mode="reset">Forgot password?</button>' : ''}
        ${mode !== 'link' ? '<button class="text-link" type="button" data-mode="link">Email me a sign-in link instead</button>' : ''}
      </div>
    </div>`;
    main.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => go(b.dataset.mode, $('#email', main)?.value)));
    const form = $('form', main);
    const err = $('.form-error', main);
    const fix = $('.gate__fix', main);
    // steps: [[label, what it does]], shown as links under the message
    const fail = (msg, field = '#email', steps = []) => {
      err.textContent = msg; err.hidden = false;
      fix.replaceChildren(...steps.map(([label, run]) => linkButton(label, run)));
      fix.hidden = !steps.length;
      ($('button', fix) || $(field, main))?.focus(); // the way out, so it is in view on a phone
    };
    const uCheck = mode === 'signup' ? bindUsernameCheck($('#username', main), $('#username-status', main)) : null;
    if (mode === 'signup') bindPwRules($('#password', main), $('#pw-rules', main));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const email = String(fd.get('email') || '').trim();
      const password = String(fd.get('password') || '');
      if (!EMAIL_RE.test(email)) return fail('Enter a valid email address.');
      let username = '';
      if (uCheck) {
        username = String(fd.get('username') || '').trim();
        if (!HANDLE_RE.test(username)) return fail(`Choose a username: ${HANDLE_RULE}`, '#username');
        const st = await uCheck.ready();
        if (st === 'taken') return fail('That username is taken. Try another one.', '#username');
      }
      if (mode === 'signin' && !password) return fail('Enter your password.', '#password');
      if (mode === 'signup' && !pwMeetsRules(password)) return fail(PW_RULE_TEXT, '#password');
      const btn = $('button[type=submit]', form);
      btn.disabled = true; err.hidden = true; fix.hidden = true;
      try {
        const cl = await cloud();
        if (mode === 'signin') {
          await cl.signInWithPassword(email, password);
          location.hash = takeReturn() || '#/me';
          return;
        }
        if (mode === 'signup') {
          const { needsConfirm } = await cl.signUp(email, password, siteBase(), username);
          if (!needsConfirm) { location.hash = takeReturn() || '#/settings'; return; }
          sentConfirm(email);
          return;
        }
        if (mode === 'reset') {
          await cl.sendPasswordReset(email, siteBase());
          sent('Check your email', 'A reset link is on its way.', `If <strong>${esc(email)}</strong> has an account, the link will arrive in a minute. Open it in this browser to choose a new password.`);
          return;
        }
        await cl.signIn(email, siteBase());
        sent('Check your email', 'A sign-in link is on its way.', `We sent it to <strong>${esc(email)}</strong>. Open it in this browser to finish signing in. Check spam if it does not arrive.`);
      } catch (ex) {
        btn.disabled = false;
        if (mode === 'signup' && isTaken(ex)) {
          return fail('An account with this email already exists.', '#email', [
            ['Sign in instead', () => go('signin', email)],
            ['Reset your password', () => go('reset', email)],
          ]);
        }
        if (mode === 'signin' && isUnconfirmed(ex)) {
          return fail(authMessage(ex), '#email', [['Send the link again', () => sentConfirm(email, true)]]);
        }
        fail(authMessage(ex));
      }
    });
  };

  const linkButton = (label, run) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'text-link'; b.textContent = label;
    b.addEventListener('click', run);
    return b;
  };

  // Changes the form (sign in, create account, reset, link) and keeps the email already typed.
  const go = (to, typed = '') => {
    mode = to; render();
    const box = $('#email', main);
    box.value = typed;
    ((typed && $('#username, #password', main)) || box).focus();
  };

  // The page after creating an account. again: ask for a new email straight away.
  const sentConfirm = (email, again = false) => {
    sent('Confirm your email', 'One more step.', `${again ? 'We are sending' : 'We sent'} a confirmation link to <strong>${esc(email)}</strong>. Open it, then sign in with your password.`);
    const gate = $('.gate', main);
    const note = document.createElement('p');
    note.className = 'gate__note';
    note.textContent = 'It can take a minute. If you do not see it, look in your spam or junk folder.';
    const status = document.createElement('p');
    status.className = 'gate__status'; status.setAttribute('role', 'status');
    const resend = document.createElement('button');
    resend.type = 'button'; resend.className = 'btn'; resend.textContent = 'Send it again';
    const send = async () => {
      if (resend.disabled) return;
      resend.disabled = true; status.classList.remove('is-bad'); status.textContent = 'Sending…';
      try {
        await (await cloud()).resendConfirmation(email, siteBase());
        status.textContent = 'Sent. Use the newest email: older links may stop working.';
      } catch (ex) {
        status.classList.add('is-bad'); status.textContent = authMessage(ex);
      }
      resend.disabled = false;
    };
    resend.addEventListener('click', send);
    const acts = $('.gate__actions', gate);
    acts.before(note, status);
    acts.replaceChildren(resend, linkButton('Back to sign in', () => go('signin', email)), linkButton('Use a different email', () => go('signup')));
    const h = $('h1', gate); h.tabIndex = -1; h.focus();
    if (again) send();
  };

  const sent = (kicker, h, p) => {
    main.querySelector('.gate').innerHTML = `
      <p class="kicker">${kicker}</p>
      <h1>${h}</h1>
      <p>${p}</p>
      <div class="gate__actions"><a class="text-link" href="#/signin">Back to sign in</a><a class="text-link" href="#/explore">Keep browsing</a></div>`;
  };

  render();
  return null;
}

/** Shown after opening a password-reset link (Supabase fires PASSWORD_RECOVERY). */
export async function newPassword(main) {
  setTitle('Choose a new password');
  if (!cloudMode) { needsCloud(main, 'Sign in'); return null; }
  const user = await getUser();
  if (!user) {
    main.innerHTML = `
    <div class="wrap gate">
      <p class="kicker">Reset password</p>
      <h1>This reset link has expired.</h1>
      <p>Reset links work once, in the browser that asked for them. Request a new one.</p>
      <div class="gate__actions"><a class="btn btn--primary" href="#/signin">Back to sign in</a></div>
    </div>`;
    return null;
  }
  main.innerHTML = `
  <div class="wrap gate">
    <p class="kicker">Reset password</p>
    <h1>Choose a new password.</h1>
    <p>For ${esc(user.email)}.</p>
    <form class="form gate__form" novalidate>
      <div class="field"><label for="password">New password</label><input id="password" name="password" type="password" minlength="8" autocomplete="new-password" required aria-describedby="pw-rules">${pwRulesMarkup()}</div>
      <p class="form-error" role="alert" hidden></p>
      <div><button class="btn btn--primary" type="submit">Save password</button></div>
    </form>
  </div>`;
  const form = $('form', main);
  const err = $('.form-error', main);
  bindPwRules($('#password', main), $('#pw-rules', main));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = String(new FormData(form).get('password') || '');
    if (!pwMeetsRules(password)) { err.textContent = PW_RULE_TEXT; err.hidden = false; $('#password', main).focus(); return; }
    const btn = $('button[type=submit]', form);
    btn.disabled = true; err.hidden = true;
    try {
      await (await cloud()).updatePassword(password);
      toast('Password saved');
      location.hash = '#/me';
    } catch (ex) {
      btn.disabled = false;
      err.textContent = authMessage(ex); err.hidden = false;
    }
  });
  return null;
}

// ------------------------------------------------------------------ my publications
export async function me(main) {
  setTitle('Publications');
  const user = await requireUser(main, { title: 'Sign in to see your publications.', lede: 'Your publications, with edit and delete, are here once you sign in.', returnTo: '#/dashboard' });
  if (!user) return null;
  const host = dashShell(main, 'publications', user);
  passOn = await canPassword().catch(() => false);
  const c = await cloud();
  // The Library switch: the personal library, or the books of a team the user belongs to.
  const team = await c.activeTeam();
  const ownedTeam = (await teamRoles()).find((r) => r.role === 'owner' && r.active);
  const teamRole = team?.role || '';
  const mayEdit = !team || ['owner', 'editor'].includes(teamRole);
  const formUser = team ? { ...user, profile: { ...user.profile, plan: 'team' } } : user;
  host.innerHTML = team ? `
    <header class="dash__head">
      <p class="kicker">Team library</p>
      <h1>${esc(team.name)}</h1>
      <p>${mayEdit ? 'Books shared with the team. Editors can change pages and details; only the owner, or the editor who added a book, can delete it.' : 'You are a viewer, so you can read every team book but not change them.'} <a href="#/t/${esc(team.handle)}">View the team page</a>.</p>
    </header>
    <div class="mine" aria-live="polite" aria-busy="true">${skel.rows(3)}</div>` : `
    <header class="dash__head">
      <h1>Publications</h1>
      <p>Edit titles, descriptions and permissions, or delete what you no longer want public. <a href="#/u/${esc(user.profile?.handle || '')}">View your public profile</a>.</p>
      ${RANDOM_HANDLE_RE.test(user.profile?.handle || '') ? '<p class="username-prompt">Choose a username so people can find your profile. <a class="text-link" href="#/settings">Choose a username</a></p>' : ''}
    </header>
    <div class="book-limit" data-used aria-live="polite"></div>
    <div class="mine" aria-live="polite" aria-busy="true">${skel.rows(3)}</div>`;
  const box = $('.mine', main);
  let pubs = [];
  try { pubs = await c.myPubs(team?.team_id); } catch (err) { box.setAttribute('aria-busy', 'false'); box.innerHTML = `<p class="notice">Could not load your publications. ${esc(err.message)}</p>`; return null; }
  box.setAttribute('aria-busy', 'false');
  const pro = hasPro(user, team?.team_id);
  const proTag = pro ? '' : ' <span class="tag-pro">Pro</span>';
  // The less used actions, folded into one menu. Nothing to offer (a team viewer's draft): no menu.
  const moreMenu = (p) => {
    const items = [
      p.status !== 'draft' && `<button class="btn btn--small" type="button" data-promo>Promo kit${proTag}</button>`,
      p.status !== 'draft' && p.kind !== 'video' && `<a class="btn btn--small" href="#/gif/${esc(p.id)}">Make a GIF${proTag}</a>`,
      !team && ownedTeam && p.price == null && !p.teamId && '<button class="btn btn--small" type="button" data-to-team>Move to team</button>',
      team && teamRole === 'owner' && '<button class="btn btn--small" type="button" data-out-team>Move out of team</button>',
      (!team || teamRole === 'owner' || (teamRole === 'editor' && p.createdBy === user.id)) && `<button class="btn btn--small btn--danger" type="button" data-del>${icon('trash')}Delete</button>`,
    ].filter(Boolean).join('');
    return items && `<details class="more-menu"><summary class="btn btn--small">More<span class="vh"> actions for ${esc(p.title)}</span>${icon('chevron-down')}</summary><div class="more-menu__body">${items}</div></details>`;
  };
  const row = (p) => `
    <li class="mine__item" data-id="${esc(p.id)}">
      <a class="mine__cover" href="#/doc/${esc(p.id)}" tabindex="-1" aria-hidden="true">${coverHtml(p)}</a>
      <div class="mine__body">
        <p class="kicker">${esc(p.category)}${p.status === 'draft' ? ' / Draft' : VIS_LABEL[p.visibility] ? ` / ${VIS_LABEL[p.visibility]}` : ''}</p>
        <h2><a href="#/doc/${esc(p.id)}">${esc(p.title)}</a></h2>
        <p class="meta">${esc(p.kind === "video" ? "Video" : `${p.pages} ${p.pages === 1 ? "page" : "pages"}`)}, ${pro ? `${Number(p.views).toLocaleString()} ${Number(p.views) === 1 ? "view" : "views"}, ` : ''}${esc(formatDate(p.date))}</p>
        <div class="mine__actions">
          ${mayEdit ? '<button class="btn btn--small" type="button" data-edit aria-expanded="false">Edit</button>' : ''}
          ${mayEdit && p.kind !== 'video' ? `<a class="btn btn--small" href="#/edit/${esc(p.id)}">Edit pages</a>` : ''}
          ${mayEdit && p.kind !== 'video' ? `<a class="btn btn--small" href="#/dashboard/links/${esc(p.id)}">Links</a>` : ''}
          <a class="btn btn--small" href="#/dashboard/stats/${esc(p.id)}">Statistics</a>
          ${moreMenu(p)}
        </div>
        <form class="form mine__form" hidden novalidate>
          <div class="field"><label for="t-${esc(p.id)}">Title</label><input id="t-${esc(p.id)}" name="title" type="text" maxlength="140" required value="${esc(p.title)}"></div>
          <div class="field"><label for="d-${esc(p.id)}">Description</label><textarea id="d-${esc(p.id)}" name="description" maxlength="1200">${esc(p.description)}</textarea></div>
          <div class="field"><label for="c-${esc(p.id)}">Category</label>
            <select id="c-${esc(p.id)}" name="category">${[...new Set([...CATEGORIES, p.category])].map((c) => `<option ${c === p.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
          <fieldset class="field"><legend class="vh">Permissions</legend>
            <label class="toggle"><span>Allow download<small>${p.hasOriginal ? 'Readers can save it as a PDF and download the original file.' : 'Readers can save it as a PDF.'}</small></span><input type="checkbox" name="allowDownload" ${p.allowDownloadSetting ? 'checked' : ''}></label>
            <label class="toggle"><span>Allow sharing</span><input type="checkbox" name="allowShare" ${p.allowShare ? 'checked' : ''}></label>
          </fieldset>
          ${visibilityField(p.visibility, formUser, true)}
          <p class="form-error" role="alert" hidden></p>
          <div class="mine__actions"><button class="btn btn--primary btn--small" type="submit">Save</button><button class="btn btn--small" type="button" data-cancel>Cancel</button></div>
        </form>
      </div>
    </li>`;
  // Free holds a set number of published publications: say how many are used.
  const used = $('[data-used]', main);
  const drawUsed = () => {
    if (!used || planOf(user) !== 'free') return;
    const n = pubs.filter((p) => p.status !== 'draft').length;
    used.innerHTML = bookLimitHtml(n) || (n ? `<p class="meta">${n} of ${FREE_BOOKS} publications used on Free. <a class="text-link" href="#/pricing">Compare plans</a></p>` : '');
  };
  const draw = () => {
    drawUsed();
    box.innerHTML = pubs.length ? `<ul class="mine__list">${pubs.map(row).join('')}</ul>`
      : `<div class="empty"><h2>Nothing published yet.</h2><p>${team && !mayEdit ? 'Books the team publishes appear here.' : '<a href="#/upload">Publish your first one</a>.'}</p></div>`;
  };
  draw();
  box.addEventListener('click', async (e) => {
    const item = e.target.closest('.mine__item');
    if (!item) return;
    const p = pubs.find((x) => x.id === item.dataset.id);
    const form = $('.mine__form', item);
    const editBtn = $('[data-edit]', item);
    if (e.target.closest('[data-edit]') || e.target.closest('[data-cancel]')) {
      const open = form.hidden;
      form.hidden = !open;
      editBtn.setAttribute('aria-expanded', String(open));
      if (open) $('input[name="title"]', form).focus(); else editBtn.focus();
    } else if (e.target.closest('[data-to-team]') || e.target.closest('[data-out-team]')) {
      const into = !!e.target.closest('[data-to-team]');
      if (!window.confirm(into
        ? `Move "${p.title}" into the team "${ownedTeam.name}"? Team members will be able to read it, and editors can change it. Team books cannot be sold.`
        : `Move "${p.title}" out of the team? It becomes your personal book and members lose access to it.`)) return;
      try {
        if (into) await c.movePubToTeam(p.id, ownedTeam.team_id); else await c.movePubOutOfTeam(p.id);
        pubs = pubs.filter((x) => x !== p);
        draw();
        toast(into ? 'Moved into the team' : 'Moved out of the team');
      } catch (err) { toast(err.message); }
    } else if (e.target.closest('[data-promo]')) {
      openPromoDialog(p, { allowed: ['pro', 'team'].includes(planOf(user)) });
    } else if (e.target.closest('[data-del]')) {
      if (!window.confirm(`Delete "${p.title}" for everyone? This cannot be undone.`)) return;
      try {
        await deletePub(p);
        pubs = pubs.filter((x) => x !== p);
        draw();
        toast('Publication deleted');
      } catch (err) { toast(`Could not delete: ${err.message}`); }
    }
  });
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const item = form.closest('.mine__item');
    const idx = pubs.findIndex((x) => x.id === item.dataset.id);
    const fd = new FormData(form);
    const err = $('.form-error', form);
    const title = String(fd.get('title') || '').trim();
    if (!title) { err.textContent = 'The title cannot be empty.'; err.hidden = false; return; }
    const pass = String(fd.get('bookPassword') || '').trim();
    const passBad = passProblem(fd, pubs[idx].visibility);
    if (passBad) { err.textContent = passBad; err.hidden = false; $('[name="bookPassword"]', form)?.focus(); return; }
    const btn = $('button[type="submit"]', form);
    btn.disabled = true;
    try {
      pubs[idx] = await updatePub(pubs[idx], {
        title, description: String(fd.get('description') || '').trim(), category: String(fd.get('category')),
        allowDownload: fd.get('allowDownload') === 'on', allowShare: fd.get('allowShare') === 'on',
      });
      const vis = fd.get('visibility');
      // Changing to or from private moves the files too. If that stops halfway, the setting
      // keeps its old value, so saving again finishes the move.
      if (vis && (vis !== pubs[idx].visibility || (vis === 'password' && pass))) {
        btn.textContent = ['private', 'password'].includes(vis) ? 'Locking files' : 'Saving';
        pubs[idx] = await setVisibility(pubs[idx], vis, pass);
      } else if (vis) {
        await (await cloud()).repairFiles(pubs[idx]);
      }
      draw();
      $(`.mine__item[data-id="${CSS.escape(pubs[idx].id)}"] [data-edit]`, box)?.focus();
      toast('Saved');
    } catch (ex) {
      err.textContent = `Could not save. ${ex.message}`; err.hidden = false;
      btn.disabled = false; btn.textContent = 'Save';
    }
  });
  return null;
}

// ------------------------------------------------------------------ publisher profile
export async function profile(main, handle) {
  if (!cloudMode) { needsCloud(main, 'Publisher profiles'); return null; }
  main.innerHTML = skel.profilePage();
  const c = await cloud();
  const prof = await c.getProfileByHandle(handle).catch(() => null);
  if (!prof) return notFound(main, 'No publisher by that name.');
  if (!main.isConnected) return null; // the reader moved on while this loaded
  setTitle(prof.display_name || prof.handle);
  const user = c.getUser();
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head profile-head">
      <span class="avatar avatar--large" aria-hidden="true">${esc((prof.display_name || prof.handle).trim().charAt(0).toUpperCase())}</span>
      <div>
        <p class="kicker">Publisher</p>
        <h1>${esc(prof.display_name || prof.handle)}</h1>
        <p class="meta">@${esc(prof.handle)}</p>
        ${prof.bio ? `<p>${esc(prof.bio)}</p>` : ''}
        ${socialLinksHtml(prof.socials, prof.display_name || prof.handle, prof.id)}
        ${user?.id === prof.id ? '<p><a class="text-link" href="#/settings">Edit profile</a></p>' : ''}
      </div>
    </header>
    <div class="shelf-tabs" role="tablist" aria-label="Collections" hidden></div>
    <p class="shelf-desc" hidden></p>
    <div class="grid" aria-live="polite" id="shelf-grid" hidden></div>
    ${skel.cards(6)}
  </div>`;
  const [pubs, cols] = await Promise.all([
    c.listPubs({ owner: prof.id, limit: 200 }).catch(() => []),
    c.listCollections(prof.id).catch(() => null),
  ]);
  const byId = new Map(pubs.map((p) => [p.id, p]));
  // Only collections with something this visitor can see.
  const shelves = (cols || []).map((col) => ({ ...col, pubs: col.items.map((id) => byId.get(id)).filter(Boolean) })).filter((col) => col.pubs.length);
  const grid = $('.grid', main);
  const desc = $('.shelf-desc', main);
  const show = (key) => {
    if (grid.hidden) { skel.clear(main); grid.hidden = false; skel.handoff(grid); }
    const col = shelves.find((x) => x.id === key);
    const list = col ? col.pubs : pubs;
    grid.innerHTML = list.length ? list.map((p) => cardHtml(p)).join('') : '<div class="empty"><h2>Nothing published yet.</h2></div>';
    desc.textContent = col?.description || '';
    desc.hidden = !col?.description;
    $$('.shelf-tab', main).forEach((t) => t.setAttribute('aria-selected', String(t.dataset.key === (col ? key : 'all'))));
  };
  if (shelves.length) {
    const tabs = $('.shelf-tabs', main);
    tabs.hidden = false;
    tabs.innerHTML = [['all', `All publications <span>${pubs.length}</span>`], ...shelves.map((x) => [x.id, `${esc(x.title)} <span>${x.pubs.length}</span>`])]
      .map(([key, label]) => `<button class="shelf-tab" type="button" role="tab" aria-controls="shelf-grid" data-key="${esc(key)}" aria-selected="false">${label}</button>`).join('');
    tabs.addEventListener('click', (e) => { const t = e.target.closest('.shelf-tab'); if (t) show(t.dataset.key); });
    tabs.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      const all = $$('.shelf-tab', tabs);
      const i = all.indexOf(document.activeElement);
      const next = all[(i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length];
      next.focus(); show(next.dataset.key);
    });
  }
  show('all');
  return null;
}

// ------------------------------------------------------------------ team page
/** The public page of a team: its name, bio and public books. Not found unless the team is on the Team plan. */
export async function teamProfile(main, handle) {
  if (!cloudMode) { needsCloud(main, 'Team pages'); return null; }
  main.innerHTML = skel.profilePage();
  const c = await cloud();
  let res;
  try { res = await c.getTeamProfile(handle); } catch (err) {
    // Before the 0017 database update there are no teams at all.
    console.warn(err.message);
    return notFound(main, 'No team by that name.');
  }
  if (!res) return notFound(main, 'No team by that name.');
  const { team, pubs } = res;
  if (!main.isConnected) return null; // the reader moved on while this loaded
  setTitle(team.name);
  const mine = (await c.myTeamRoles()).find((r) => r.team_id === team.id && r.active);
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head profile-head">
      <span class="avatar avatar--large" aria-hidden="true">${esc(team.name.trim().charAt(0).toUpperCase())}</span>
      <div>
        <p class="kicker">Team</p>
        <h1>${esc(team.name)}</h1>
        <p class="meta">#${esc(team.handle)}, ${pubs.length} ${pubs.length === 1 ? 'publication' : 'publications'}</p>
        ${team.bio ? `<p>${esc(team.bio)}</p>` : ''}
        ${mine ? '<p><a class="text-link" href="#/dashboard/team">Manage the team</a></p>' : ''}
      </div>
    </header>
    <div class="grid" id="shelf-grid">${pubs.length ? pubs.map((p) => cardHtml(p)).join('') : '<div class="empty"><h2>Nothing published yet.</h2></div>'}</div>
  </div>`;
  return null;
}

// ------------------------------------------------------------------ profile settings
export async function settings(main) {
  setTitle('Profile settings');
  const user = await requireUser(main, { title: 'Sign in to edit your profile.', lede: 'Your display name, username and bio appear on your publications.', returnTo: '#/settings' });
  if (!user) return null;
  const c = await cloud();
  const prof = await c.getMyProfile();
  if (!prof) { main.innerHTML = '<p class="wrap notice">Could not load your profile. Check that the database migration has been run.</p>'; return null; }
  const socialsNow = cleanSocials(prof.socials);
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head">
      <h1>Profile</h1>
      <p>Shown on your publications and at <a href="#/u/${esc(prof.handle)}">your profile page</a>. Signed in as ${esc(user.email)}.</p>
    </header>
    <section class="plan-box" aria-labelledby="plan-box-h">
      <div>
        <p class="kicker" id="plan-box-h">Your plan</p>
        <p class="plan-box__name"><span class="plan-badge plan-badge--${planOf({ profile: prof })}">${esc(planName({ profile: prof }))}</span></p>
        <p class="meta">${{
          free: `Up to ${FREE_BOOKS} publications at a time. Starter has no limit and adds video files, unlisted books and reader statistics; view counts, GIFs and selling come with Pro.`,
          starter: `Unlimited publications, video files, unlisted publications, clickable links, 30 days of statistics and files up to ${fileLimitMb('starter')} MB.`,
          pro: `Private and unlisted publications, selling, full statistics, GIFs, the promo kit and files up to ${fileLimitMb('pro')} MB.`,
          team: 'Everything in Pro, with a shared library and roles for up to 25 members.',
        }[planOf({ profile: prof })]}</p>
      </div>
      <a class="btn" href="#/pricing">Compare plans</a>
    </section>
    <form class="form settings" novalidate>
      <div class="field"><label for="dn">Display name</label><input id="dn" name="display_name" type="text" maxlength="80" value="${esc(prof.display_name)}"></div>
      <div class="field"><label for="handle">Username</label><input id="handle" name="handle" type="text" maxlength="30" pattern="[a-z0-9_]{3,30}" value="${esc(prof.handle)}" autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="handle-hint handle-status handle-link">
        <span class="hint" id="handle-hint">3 to 30 lowercase letters, numbers or underscores. Changing it changes your profile link.</span>
        <span class="username-status" id="handle-status" aria-live="polite"></span>
        <span class="hint" id="handle-link">Your profile link: <span class="username-link">${esc(`${siteBase()}#/u/${prof.handle}`)}</span></span></div>
      <div class="field"><label for="bio">Short bio</label><textarea id="bio" name="bio" maxlength="280" aria-describedby="bio-hint">${esc(prof.bio)}</textarea><span class="hint" id="bio-hint">Up to 280 characters.</span></div>
      <fieldset class="field socials-fields">
        <legend>Social links</legend>
        <p class="hint">Your handle (@name) or a link to your profile. Shown on your profile page and your publications. Website must start with https://.</p>
        ${NETWORKS.map((n) => `<div class="social-field">
          <label for="s-${n.key}">${glyph(n.key)}${esc(n.label)}</label>
          <input id="s-${n.key}" name="s-${n.key}" type="text" inputmode="url" maxlength="300" value="${esc(socialsNow[n.key] || '')}" placeholder="${esc(n.placeholder)}" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="s-${n.key}-err">
          <span class="field-error" id="s-${n.key}-err" aria-live="polite"></span>
        </div>`).join('')}
      </fieldset>
      <p class="form-error" role="alert" hidden></p>
      <div class="gate__actions"><button class="btn btn--primary" type="submit">Save profile</button><button class="btn" type="button" data-signout>Sign out</button></div>
    </form>
  </div>`;
  const form = $('form', main);
  const err = $('.form-error', main);
  let mine = prof.handle;
  const linkEl = $('.username-link', main);
  const uCheck = bindUsernameCheck($('#handle', main), $('#handle-status', main), {
    mine: () => mine,
    onChange: (st, v) => { linkEl.textContent = `${siteBase()}#/u/${HANDLE_RE.test(v) ? v : mine}`; },
  });
  // Social links: validated inline, rewritten to their canonical URL when the field is left.
  const checkSocial = (n, rewrite) => {
    const el = $(`#s-${n.key}`, main);
    const out = $(`#s-${n.key}-err`, main);
    try {
      const url = normalizeSocial(n.key, el.value);
      if (rewrite) el.value = url;
      out.textContent = '';
      el.removeAttribute('aria-invalid');
      return { ok: true, url };
    } catch (ex) {
      out.textContent = ex.message;
      el.setAttribute('aria-invalid', 'true');
      return { ok: false };
    }
  };
  NETWORKS.forEach((n) => {
    const el = $(`#s-${n.key}`, main);
    el.addEventListener('change', () => checkSocial(n, true));
    el.addEventListener('input', () => { if (el.getAttribute('aria-invalid')) checkSocial(n, false); });
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const socials = {};
    let badSocial = null;
    NETWORKS.forEach((n) => {
      const r = checkSocial(n, true);
      if (!r.ok) badSocial ??= n;
      else if (r.url) socials[n.key] = r.url;
    });
    if (badSocial) { err.textContent = `Check your ${badSocial.label} link.`; err.hidden = false; $(`#s-${badSocial.key}`, main).focus(); return; }
    const handle = String(fd.get('handle') || '').trim();
    if (!HANDLE_RE.test(handle)) { err.textContent = `Usernames use ${HANDLE_RULE}`; err.hidden = false; $('#handle', main).focus(); return; }
    if (handle !== mine && (await uCheck.ready()) === 'taken') { err.textContent = 'That username is taken. Try another one.'; err.hidden = false; $('#handle', main).focus(); return; }
    err.hidden = true;
    try {
      const changed = JSON.stringify(socials) !== JSON.stringify(cleanSocials(prof.socials));
      const saved = await c.updateProfile({
        handle, display_name: String(fd.get('display_name') || '').trim(), bio: String(fd.get('bio') || '').trim(),
        ...(changed || 'socials' in prof ? { socials } : {}),
      });
      prof.socials = saved.socials ?? prof.socials;
      mine = saved.handle;
      toast('Profile saved');
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  $('[data-signout]', main).addEventListener('click', async () => {
    try {
      await c.signOut();
    } catch (err) {
      toast(err.message || 'Could not sign out. Try again.');
      return;
    }
    toast('Signed out');
    location.hash = '#/';
  });
  accountSections(main, c, prof);
  return null;
}

export function notFound(main, heading = 'This publication is not on the shelf.') {
  if (!main.isConnected) return null;
  setTitle('Not found');
  main.innerHTML = `
  <div class="wrap not-found">
    <p class="kicker">Not found</p>
    <h1>${esc(heading)}</h1>
    <p>It may have been deleted${cloudMode ? '' : ', or it was published in a different browser. Uploaded publications are stored only on the device that added them'}.</p>
    <a class="btn btn--primary" href="#/explore">Explore</a>
  </div>`;
  return null;
}
