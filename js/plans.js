// The one list of what each plan includes. The Pricing page builds both the plan cards and the
// Compare table from PLAN_FEATURES, so they cannot disagree. Add or change a feature here only.
//
// A row is { label, free, starter, pro, team } plus optional keys:
//   card  the short line for the plan cards, shown on the first plan that has the row (or whose
//         value changes). A string, or a function of the value. Rows without it show only in the table,
//         so keep a card to about six lines.
//   fresh true shows a New tag beside the feature. Take it off after a while.
//   soon  true when the feature is promised but not built yet. Every cell that differs from the
//         Free cell (the baseline that exists today) shows a "Coming soon" tag. When the feature
//         ships, delete `soon: true`: nothing else changes.
// A value is true (included), false (not included) or text ("30 days", "Priority email").
// Where a value is enforced is noted beside each row; keep it true to the database.
import { fileLimitMb, FREE_BOOKS } from './config.js';

const ALL = { free: true, starter: true, pro: true, team: true };
const mb = (plan) => `${fileLimitMb(plan)} MB`;

export const PLAN_IDS = ['free', 'starter', 'pro', 'team'];

export const PLAN_FEATURES = [
  { section: 'Publishing', rows: [
    // 0025_free_book_limit.sql; js/views.js upload() and me()
    { label: 'Publications at a time', free: String(FREE_BOOKS), starter: 'Unlimited', pro: 'Unlimited', team: 'Unlimited', card: (v) => (v === 'Unlimited' ? 'Unlimited publications' : `Up to ${v} PDF or photo books at a time`) },
    // js/media.js classify(); js/views.js upload()
    { label: 'PDF and photo books', ...ALL },
    // 0022_paid_features.sql: new videos need Starter; js/views.js addFiles()
    { label: 'Video pages and standalone video', free: false, starter: true, pro: true, team: true, card: 'Video pages and standalone video' },
    // js/embeds.js:26-33 (providers), js/reader.js embed pages
    { label: 'Link pages: YouTube, Vimeo, Instagram, TikTok, X, Spotify, SoundCloud', ...ALL },
    // js/views.js editPages(), js/sorter.js
    { label: 'Page editor: reorder, add and remove pages', ...ALL },
    // js/replacepdf.js: offered in the browser from Starter up
    { label: 'Replace the PDF, keep the link', free: false, starter: true, pro: true, team: true, card: 'Replace the PDF and keep the link', fresh: true },
    // js/config.js fileLimitMb(); 0024_bigger_files.sql
    { label: 'Largest file', free: mb('free'), starter: mb('starter'), pro: mb('pro'), team: mb('team'), card: (v) => (v === mb('free') ? '' : `Files up to ${v}`) },
  ] },
  { section: 'Reading', rows: [
    // js/reader.js (page-flip; vertical mode at :192; zoom :218; panels :222-228; sound :194; fullscreen :195)
    { label: 'Page-turn reader', ...ALL, card: 'Page-turn reader for every screen' },
    { label: 'Vertical scroll mode', ...ALL },
    { label: 'Zoom', ...ALL },
    { label: 'Full screen', ...ALL },
    { label: 'Page overview and contents', ...ALL },
    // js/booktext.js, 0019_page_text.sql (PDF pages with real text)
    { label: 'Search inside PDF books, and read them as text', ...ALL, card: 'Search inside PDF books', fresh: true },
    { label: 'Page-turn sound', ...ALL },
    // js/reader.js, localStorage pw:last
    { label: 'Continue reading where you stopped', ...ALL },
    // js/a11y.js
    { label: 'Accessibility settings: text size, contrast, less motion', ...ALL, card: 'Accessibility settings', fresh: true },
    // index.html:5 viewport; reader shows one page on phones
    { label: 'Phones and tablets', ...ALL },
  ] },
  { section: 'Sharing', rows: [
    // js/share.js:6-24
    { label: 'Share link', ...ALL, card: 'Share links, embed code and QR codes' },
    { label: 'Embed code for your own site', ...ALL },
    // js/qr.js, js/share.js:76
    { label: 'QR code', ...ALL },
    // js/share.js:14-19
    { label: 'Social share buttons', ...ALL },
    // js/gif.js gifMaker(): Pro and Team, checked in the browser, where GIFs are made
    { label: 'GIF maker', free: false, starter: false, pro: true, team: true, card: 'GIF maker and promo kit' },
    // js/views.js:1359 (Pro and Team only), js/promo.js:121
    { label: 'Promo kit: square and story images', free: false, starter: false, pro: true, team: true },
    // js/download.js; allow_download is an owner setting (js/cloud.js:425)
    { label: 'Let readers download the PDF or original', ...ALL },
  ] },
  { section: 'Visibility', rows: [
    { label: 'Public publications', ...ALL },
    // 0007_plans.sql:29-33: unlisted needs Starter, Pro or Team
    { label: 'Unlisted publications', free: false, starter: true, pro: true, team: true, card: 'Unlisted publications' },
    // 0020_book_passwords.sql: a password needs Pro or Team
    { label: 'Password-protected publications', free: false, starter: false, pro: true, team: true, card: 'Password and private publications', fresh: true },
    // 0007_plans.sql:34-37: private needs Pro or Team
    { label: 'Private publications', free: false, starter: false, pro: true, team: true },
  ] },
  { section: 'Readers and shelves', rows: [
    // 0010_page_links.sql:77: free is refused; js/dashboard.js:497
    { label: 'Clickable links and page jumps', free: false, starter: true, pro: true, team: true, card: 'Clickable links on your pages' },
    // js/leave.js, 0023_link_safety.sql
    { label: 'Notice and reports for links to other websites', ...ALL },
    // js/cloud.js:516 (allow_comments), js/pins.js, js/reader.js:188
    { label: 'Comments and pinned notes', ...ALL, card: 'Comments and pinned notes' },
    // 0009_collections.sql:122-125: free holds 3, others unlimited
    { label: 'Collections on your profile', free: '3', starter: 'Unlimited', pro: 'Unlimited', team: 'Unlimited', card: (v) => (v === 'Unlimited' ? 'Unlimited collections' : `Up to ${v} collections`) },
    // js/views.js:1407 profile(), js/socials.js
    { label: 'Public profile with social links', ...ALL },
  ] },
  { section: 'Selling', rows: [
    // js/dashboard.js sales, js/cloud.js setPrice, 0022_paid_features.sql: a new or changed price needs Pro or Team
    { label: 'Sell publications with Stripe', free: false, starter: false, pro: true, team: true, card: 'Sell publications with your own Stripe account' },
    // supabase/functions/pw-checkout/index.ts:85, js/dashboard.js sales()
    { label: 'Pagewright fee on each sale', free: false, starter: false, pro: '5% + card fee', team: '5% + card fee' },
  ] },
  { section: 'Insights', rows: [
    // js/views.js hasPro(): shown to the publisher only, limited by the site
    { label: 'View counts', free: false, starter: false, pro: true, team: true, card: 'View counts and readers on every page' },
    // 0008_stats.sql:123: free 0 days, starter 30, others 3650
    { label: 'Readers over time', free: false, starter: '30 days', pro: 'All time', team: 'All time', card: (v) => (v === '30 days' ? 'Reader statistics for 30 days' : '') },
    // 0008_stats.sql:130-131: avg pages and seconds from starter
    { label: 'Pages and time per reader', free: false, starter: true, pro: true, team: true },
    // 0008_stats.sql:124,143,147: full_stats is pro and team
    { label: 'Readers on every page', free: false, starter: false, pro: true, team: true },
    { label: 'Where readers stop', free: false, starter: false, pro: true, team: true },
    // 0021_link_clicks.sql: link_stats() refuses other plans
    { label: 'Clicks on each link', free: false, starter: false, pro: true, team: true, card: 'Clicks on each link', fresh: true },
    // js/dashboard.js stats(): the Download CSV button shows whenever getStats data does (starter and up), and exports only what the page shows
    { label: 'Download statistics as CSV', free: false, starter: true, pro: true, team: true },
  ] },
  { section: 'Branding', rows: [
    // js/dashboard.js branding(), js/reader.js (accentStyle, backPage), 0015_branding.sql: plan check in a trigger, read through owner_branding()
    { label: 'Your own back cover', free: false, starter: false, pro: true, team: true },
    { label: 'No Pagewright mark', free: false, starter: false, pro: true, team: true },
    { label: 'Your logo and colours in the reader', free: false, starter: false, pro: true, team: true, card: 'Your own logo, with no Pagewright mark' },
  ] },
  { section: 'Team', rows: [
    // js/dashboard.js team() and plan(), 0017_teams.sql, 0018_team_billing.sql: seat_limit follows what the subscription pays for (5 to 25)
    { label: 'Members', free: '1', starter: '1', pro: '1', team: '5 included, up to 25', card: (v) => (v === '1' ? '' : 'Up to 25 members, 5 included') },
    { label: 'Editor and viewer roles', free: false, starter: false, pro: false, team: true, card: 'Editor and viewer roles' },
    { label: 'Shared library and team profile', free: false, starter: false, pro: false, team: true, card: 'Shared library and team profile' },
  ] },
  { section: 'Account and support', rows: [
    // js/cloud.js (Stripe subscriptions), js/dashboard.js plan(). Team is paid by card too, once 0018 is run (otherwise the Pricing page shows Contact us).
    { label: 'Pay by card, monthly or yearly', free: false, starter: true, pro: true, team: true },
    { label: 'Manage billing and invoices', free: false, starter: true, pro: true, team: true },
    // js/account.js, supabase/migrations/0016_account_deletion.sql
    { label: 'Export your data', free: true, starter: true, pro: true, team: true },
    { label: 'Delete your account', free: true, starter: true, pro: true, team: true },
    // A policy, not code.
    { label: 'Support', free: 'Help center', starter: 'Email', pro: 'Email', team: 'Priority email', card: (v) => (v === 'Priority email' ? 'Priority email support' : v === 'Email' ? 'Email support' : '') },
  ] },
];

/**
 * What a Free account reads when it has no place left (`n` published publications), or '' while it has.
 * An account that moved to Free can hold more than the limit: those stay.
 */
export const bookLimitText = (n) => (n < FREE_BOOKS ? '' : n === FREE_BOOKS
  ? `<strong>You have ${n} publications,</strong> the most on Free. Delete one, or move to Starter for no limit.`
  : `<strong>You have ${n} publications, and Free holds ${FREE_BOOKS}.</strong> They all stay up. To add a new one, move to Starter, or delete some until you have fewer than ${FREE_BOOKS}.`);
/** The same as a box with a button. */
export const bookLimitHtml = (n) => (n < FREE_BOOKS ? '' : `<div class="upsell"><p>${bookLimitText(n)}</p><a class="btn btn--small" href="#/pricing">Compare plans</a></div>`);

/** True when every plan has the same: the Compare table folds these rows away until asked. */
export const isShared = (row) => PLAN_IDS.every((id) => row[id] === row.free);

/** True when this cell is a promise not built yet: the row is marked soon and the cell goes beyond Free. */
export const isSoon = (row, planId) => !!row.soon && !!row[planId] && row[planId] !== row.free;

/**
 * The "Everything in X, plus" list for one plan: rows with a `card` line whose value is on for
 * this plan and is new or different from the plan before it. Returns [{ text, soon, fresh }].
 */
export function planCardFeatures(planId) {
  const i = PLAN_IDS.indexOf(planId);
  const prev = PLAN_IDS[i - 1];
  const out = [];
  for (const g of PLAN_FEATURES) {
    for (const r of g.rows) {
      if (!r.card) continue;
      const v = r[planId];
      if (!v) continue;
      if (prev && r[prev] === v) continue;
      const text = typeof r.card === 'function' ? r.card(v) : r.card;
      if (text) out.push({ text, soon: isSoon(r, planId), fresh: !!r.fresh });
    }
  }
  return out;
}

// ------------------------------------------------------------------ Team pricing and the members stepper
// Cents, in US dollars. The server holds the same table (supabase/functions/pw-billing/index.ts, TEAM, and
// pw-stripe-webhook/index.ts, TEAM_PRICES); the browser only shows prices, it never sets them.
// The base price includes 5 members, each extra member is added on top, 25 members at most.
// Yearly is twelve months less 10%.
export const TEAM = {
  included: 5, max: 25,
  month: { base: 7900, extra: 1500 },
  year: { base: 85320, extra: 16200 },
};

/** Whole dollars, or dollars and cents when there are cents: 7900 -> "$79", 85320 -> "$853.20", 409320 -> "$4,093.20". */
export const dollars = (cents) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** The members a stepper may hold: a whole number from 5 to 25, otherwise the fallback. */
export const clampMembers = (v, fallback = TEAM.included) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(TEAM.max, Math.max(TEAM.included, n)) : fallback;
};

/** What a Team costs for `members` people: { total, perMonth } in cents, billed every month or every year. */
export function teamPrice(members, yearly) {
  const t = yearly ? TEAM.year : TEAM.month;
  const total = t.base + t.extra * (clampMembers(members) - TEAM.included);
  return { total, perMonth: yearly ? Math.round(total / 12) : total };
}

/** The sentence under the stepper: "$109 a month for 7 members" or "$1,177.20 a year for 7 members". */
export function teamTotalText(members, yearly) {
  const n = clampMembers(members);
  const { total, perMonth } = teamPrice(n, yearly);
  return `<strong>${dollars(total)} a ${yearly ? 'year' : 'month'}</strong> for ${n} members${yearly ? ` (${dollars(perMonth)} a month)` : ''}`;
}

/**
 * The members stepper: minus and plus buttons around a number box, with a label. Several can
 * stand on one page, so give each its own id. `min` is the lowest allowed (5 or more).
 */
export function membersStepperHtml({ id, value = TEAM.included, min = TEAM.included, label = 'Members' }) {
  const v = Math.min(TEAM.max, Math.max(min, value));
  return `<div class="members" data-members data-min="${min}">
    <label class="members__label" for="${id}">${label}</label>
    <div class="members__row">
      <button class="members__btn" type="button" data-members-step="-1" aria-label="One member fewer" ${v <= min ? 'disabled' : ''}>&minus;</button>
      <input class="members__input" id="${id}" type="number" inputmode="numeric" min="${min}" max="${TEAM.max}" step="1" value="${v}" aria-describedby="${id}-hint">
      <button class="members__btn" type="button" data-members-step="1" aria-label="One member more" ${v >= TEAM.max ? 'disabled' : ''}>&plus;</button>
    </div>
    <p class="members__hint" id="${id}-hint">${min} to ${TEAM.max} members</p>
  </div>`;
}

/**
 * Wires every stepper inside `root` once (the buttons and the box work even after the page
 * re-renders the stepper). onChange(members, stepperElement) runs on every valid change.
 */
export function bindMembersSteppers(root, onChange) {
  const read = (el) => {
    const input = el.querySelector('.members__input');
    const min = Number(el.dataset.min) || TEAM.included;
    return { input, min, value: Math.min(TEAM.max, Math.max(min, clampMembers(input.value, min))) };
  };
  const sync = (el, n) => {
    const { input, min } = read(el);
    input.value = String(n);
    el.querySelector('[data-members-step="-1"]').disabled = n <= min;
    el.querySelector('[data-members-step="1"]').disabled = n >= TEAM.max;
  };
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-members-step]');
    const el = b?.closest('[data-members]');
    if (!el) return;
    const { value, min } = read(el);
    const n = Math.min(TEAM.max, Math.max(min, value + Number(b.dataset.membersStep)));
    sync(el, n);
    onChange(n, el);
  });
  // Typing: update the total at once when the number is valid; fix an out-of-range number when the box is left.
  root.addEventListener('input', (e) => {
    const el = e.target.closest?.('.members__input')?.closest('[data-members]');
    if (!el) return;
    const n = Math.round(Number(e.target.value));
    const { min } = read(el);
    if (Number.isFinite(n) && n >= min && n <= TEAM.max) { sync(el, n); onChange(n, el); }
  });
  root.addEventListener('change', (e) => {
    const el = e.target.closest?.('.members__input')?.closest('[data-members]');
    if (!el) return;
    const { value } = read(el);
    sync(el, value);
    onChange(value, el);
  });
}
