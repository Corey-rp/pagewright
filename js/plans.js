// The one list of what each plan includes. The Pricing page builds both the plan cards and the
// Compare table from PLAN_FEATURES, so they cannot disagree. Add or change a feature here only.
//
// A row is { label, free, starter, pro, team } plus optional keys:
//   card  the short line for the plan cards, shown on the first plan that has the row (or whose
//         value changes). A string, or a function of the value. Rows without it show only in the table.
//   soon  true when the feature is promised but not built yet. Every cell that differs from the
//         Free cell (the baseline that exists today) shows a "Coming soon" tag. When the feature
//         ships, delete `soon: true`: nothing else changes.
// A value is true (included), false (not included) or text ("30 days", "Priority email").
// Where a value is enforced is noted beside each row; keep it true to the database.
import { fileLimitMb } from './config.js';

const ALL = { free: true, starter: true, pro: true, team: true };
const mb = (plan) => `${fileLimitMb(plan)} MB`;

export const PLAN_IDS = ['free', 'starter', 'pro', 'team'];

export const PLAN_FEATURES = [
  { section: 'Publishing', rows: [
    // js/media.js classify(); js/views.js upload()
    { label: 'PDF and photo books', ...ALL, card: 'PDF and photo books' },
    // js/media.js processVideo(); a lone video is kind "video" (js/views.js:20)
    { label: 'Video pages and standalone video', ...ALL, card: 'Video pages and standalone video' },
    // js/embeds.js:26-33 (providers), js/reader.js embed pages
    { label: 'Link pages: YouTube, Vimeo, Instagram, TikTok, X, Spotify, SoundCloud', ...ALL, card: 'Link pages for YouTube, Vimeo, Instagram, TikTok, X, Spotify and SoundCloud' },
    // js/views.js editPages(), js/sorter.js
    { label: 'Page editor: reorder, add and remove pages', ...ALL, card: 'Reorder, add and remove pages after publishing' },
    // js/config.js fileLimitMb(); storage buckets (0001, 0006) cap every plan at 50 MB for now
    { label: 'Largest file', free: mb('free'), starter: mb('starter'), pro: mb('pro'), team: mb('team'), card: (v) => `Files up to ${v} each` },
  ] },
  { section: 'Reading', rows: [
    // js/reader.js (page-flip; vertical mode at :192; zoom :218; panels :222-228; sound :194; fullscreen :195)
    { label: 'Page-turn reader', ...ALL, card: 'Page-turn reader with scroll mode, zoom and full screen' },
    { label: 'Vertical scroll mode', ...ALL },
    { label: 'Zoom', ...ALL },
    { label: 'Full screen', ...ALL },
    { label: 'Page overview and contents', ...ALL },
    { label: 'Page-turn sound', ...ALL },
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
    // js/gif.js; route and buttons not plan-gated (js/views.js:859, :1324)
    { label: 'GIF maker', ...ALL, card: 'GIF maker for social posts' },
    // js/views.js:1359 (Pro and Team only), js/promo.js:121
    { label: 'Promo kit: square and story images', free: false, starter: false, pro: true, team: true, card: 'Promo kit: share images for social posts' },
    // js/download.js; allow_download is an owner setting (js/cloud.js:425)
    { label: 'Let readers download the PDF or original', ...ALL },
  ] },
  { section: 'Visibility', rows: [
    { label: 'Public publications', ...ALL },
    // 0007_plans.sql:29-33: unlisted needs Starter, Pro or Team
    { label: 'Unlisted publications', free: false, starter: true, pro: true, team: true, card: 'Unlisted publications' },
    // 0007_plans.sql:34-37: private needs Pro or Team
    { label: 'Private publications', free: false, starter: false, pro: true, team: true, card: 'Private publications' },
  ] },
  { section: 'Readers and shelves', rows: [
    // 0010_page_links.sql:77: free is refused; js/dashboard.js:497
    { label: 'Clickable links and page jumps', free: false, starter: true, pro: true, team: true, card: 'Clickable links and page jumps' },
    // js/cloud.js:516 (allow_comments), js/pins.js, js/reader.js:188
    { label: 'Comments and pinned notes', ...ALL, card: 'Comments and pinned notes' },
    // 0009_collections.sql:122-125: free holds 3, others unlimited
    { label: 'Collections on your profile', free: '3', starter: 'Unlimited', pro: 'Unlimited', team: 'Unlimited', card: (v) => (v === 'Unlimited' ? 'Unlimited collections' : `Up to ${v} collections`) },
    // js/views.js:1407 profile(), js/socials.js
    { label: 'Public profile with social links', ...ALL },
  ] },
  { section: 'Selling', rows: [
    // js/dashboard.js sales, js/cloud.js setPrice, 0011_sales.sql:296-312: no plan check, any plan may sell
    { label: 'Sell publications with Stripe', ...ALL, card: 'Sell publications through your own Stripe account' },
    // supabase/functions/pw-checkout/index.ts:85, js/dashboard.js:638,669: same on every plan
    { label: 'Pagewright fee on each sale', free: '5% + card fee', starter: '5% + card fee', pro: '5% + card fee', team: '5% + card fee' },
  ] },
  { section: 'Insights', rows: [
    { label: 'Total views', ...ALL, card: 'View counts' },
    // 0008_stats.sql:123: free 0 days, starter 30, others 3650
    { label: 'Readers over time', free: false, starter: '30 days', pro: 'All time', team: 'All time', card: (v) => (v === '30 days' ? 'Reader statistics for the last 30 days' : 'Reader statistics, all time') },
    // 0008_stats.sql:130-131: avg pages and seconds from starter
    { label: 'Pages and time per reader', free: false, starter: true, pro: true, team: true },
    // 0008_stats.sql:124,143,147: full_stats is pro and team
    { label: 'Readers on every page', free: false, starter: false, pro: true, team: true, card: 'Readers on every page and where they stop' },
    { label: 'Where readers stop', free: false, starter: false, pro: true, team: true },
    // js/dashboard.js stats(): the Download CSV button shows whenever getStats data does (starter and up), and exports only what the page shows
    { label: 'Download statistics as CSV', free: false, starter: true, pro: true, team: true },
  ] },
  { section: 'Branding', rows: [
    // js/dashboard.js branding(), js/reader.js (accentStyle, backPage), 0015_branding.sql: plan check in a trigger, read through owner_branding()
    { label: 'Your own back cover', free: false, starter: false, pro: true, team: true, card: 'Your own back cover' },
    { label: 'No Pagewright mark', free: false, starter: false, pro: true, team: true, card: 'No Pagewright mark' },
    { label: 'Your logo and colours in the reader', free: false, starter: false, pro: true, team: true, card: 'Your logo and colours in the reader' },
  ] },
  { section: 'Team', rows: [
    // Not built yet: one account holds one profile (0001_init.sql); no roles or shared library.
    { label: 'Seats', free: '1', starter: '1', pro: '1', team: 'Up to 5', card: (v) => (v === '1' ? '' : `${v} seats`), soon: true },
    { label: 'Editor and viewer roles', free: false, starter: false, pro: false, team: true, card: 'Editor and viewer roles', soon: true },
    { label: 'Shared library and team profile', free: false, starter: false, pro: false, team: true, card: 'Shared library and team profile', soon: true },
  ] },
  { section: 'Account and support', rows: [
    // js/cloud.js:1064-1100 (Stripe subscriptions), js/dashboard.js plan(). Team is set up by email.
    { label: 'Pay by card, monthly or yearly', free: false, starter: true, pro: true, team: 'By email', card: (v) => (v === true ? 'Pay by card, monthly or yearly, and cancel any time' : '') },
    { label: 'Manage billing and invoices', free: false, starter: true, pro: true, team: false },
    // js/account.js, supabase/migrations/0016_account_deletion.sql
    { label: 'Export your data', free: true, starter: true, pro: true, team: true },
    { label: 'Delete your account', free: true, starter: true, pro: true, team: true },
    // A policy, not code.
    { label: 'Support', free: 'Help center', starter: 'Email', pro: 'Email', team: 'Priority email', card: (v) => (v === 'Priority email' ? 'Priority email support' : v === 'Email' ? 'Email support' : '') },
  ] },
];

/** True when this cell is a promise not built yet: the row is marked soon and the cell goes beyond Free. */
export const isSoon = (row, planId) => !!row.soon && !!row[planId] && row[planId] !== row.free;

/**
 * The "Everything in X, plus" list for one plan: rows with a `card` line whose value is on for
 * this plan and is new or different from the plan before it. Returns [{ text, soon }].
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
      if (text) out.push({ text, soon: isSoon(r, planId) });
    }
  }
  return out;
}
