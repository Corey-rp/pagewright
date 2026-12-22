// The publisher dashboard: a sidebar shell, statistics and the plan page.
// Publications (views.me) and Collections render inside the same shell.
import { esc, setTitle, formatDate, toast, $, $$ } from './ui.js';
import { cloud, canEdit, teamRoles } from './data.js';
import { fileLimitMb, FREE_BOOKS } from './config.js';
import { TEAM, clampMembers, dollars, teamTotalText, membersStepperHtml, bindMembersSteppers } from './plans.js';
import * as skel from './skeleton.js';
import { requireUser, planOf, planName, coverHtml, hasPro } from './views.js';
import { formatPrice, CURRENCIES } from './sales.js';
import { makeLogo, MediaError } from './media.js';
import { toCsv, downloadCsv } from './csv.js';
import { linkLabel } from './pagelinks.js';

const NAV = [
  ['publications', 'Publications', '#/dashboard'],
  ['stats', 'Statistics', '#/dashboard/stats'],
  ['collections', 'Collections', '#/dashboard/collections'],
  ['team', 'Team', '#/dashboard/team'],
  ['sales', 'Sales', '#/dashboard/sales'],
  ['purchases', 'Purchases', '#/dashboard/purchases'],
  ['branding', 'Branding', '#/dashboard/branding'],
  ['plan', 'Plan', '#/dashboard/plan'],
];

/** Draws the dashboard frame and returns the element to render the section into. */
export function dashShell(main, active, user) {
  main.innerHTML = `
  <div class="wrap dash">
    <nav class="dash__nav" aria-label="Dashboard">
      <p class="dash__who"><strong>${esc(user.profile?.display_name || user.profile?.handle || 'You')}</strong>
        <span class="plan-badge plan-badge--${planOf(user)}">${esc(planName(user))}</span></p>
      <div class="scope" data-scope hidden></div>
      <ul>${NAV.map(([id, label, href]) => `<li${id === 'team' ? ' data-team-nav hidden' : ''}><a href="${href}"${id === active ? ' aria-current="page"' : ''}>${label}</a></li>`).join('')}</ul>
      <ul class="dash__more">
        <li><a href="#/upload">Publish something new</a></li>
        ${user.profile?.handle ? `<li><a href="#/u/${esc(user.profile.handle)}">Public profile</a></li>` : ''}
        <li><a href="#/settings">Profile settings</a></li>
      </ul>
    </nav>
    <div class="dash__main"><div data-invites></div><div data-dash></div></div>
  </div>`;
  fillTeamExtras(main, active, user);
  return $('[data-dash]', main);
}

const ROLE_LABEL = { owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };

/**
 * Team parts of the frame, filled in after it is drawn: the Team link, the Personal/Team
 * switcher and the banner for pending invitations. Does nothing before 0017 has run.
 */
async function fillTeamExtras(main, active, user) {
  let c;
  try { c = await cloud(); } catch { return; }
  if (!c) return;
  const [roles, invites] = await Promise.all([c.myTeamRoles(), c.myInvites()]);
  if (!c.canTeams() || !main.isConnected) return;
  const navItem = $('[data-team-nav]', main);
  if (navItem && (planOf(user) === 'team' || roles.length || invites.length)) navItem.hidden = false;

  const live = roles.filter((r) => r.active);
  const sw = $('[data-scope]', main);
  if (sw && live.length && ['publications', 'stats'].includes(active)) {
    const now = (await c.activeTeam())?.team_id || 'personal';
    sw.hidden = false;
    sw.innerHTML = `<label class="scope__label" for="scope-select">Library</label>
      <select id="scope-select">
        <option value="personal"${now === 'personal' ? ' selected' : ''}>Personal</option>
        ${live.map((r) => `<option value="team:${esc(r.team_id)}"${now === r.team_id ? ' selected' : ''}>Team: ${esc(r.name)}</option>`).join('')}
      </select>`;
    $('select', sw).addEventListener('change', (e) => c.setScope(e.target.value));
  }

  const slot = $('[data-invites]', main);
  if (slot && invites.length) {
    slot.innerHTML = `<section class="invites" aria-label="Team invitations">
      ${invites.map((i) => `<div class="invites__row">
        <p><strong>${esc(i.invited_by || 'Someone')}</strong> invited you to join <strong>${esc(i.team_name)}</strong> as ${esc((ROLE_LABEL[i.role] || i.role).toLowerCase())}.</p>
        <span class="invites__btns"><button class="btn btn--small btn--primary" type="button" data-accept="${esc(i.id)}">Accept</button>
        <button class="btn btn--small" type="button" data-decline="${esc(i.id)}">Decline</button></span>
      </div>`).join('')}
    </section>`;
    slot.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-accept]');
      const d = e.target.closest('[data-decline]');
      const btn = a || d;
      if (!btn) return;
      btn.disabled = true;
      try {
        if (a) { await c.acceptInvite(a.dataset.accept); toast('You joined the team'); }
        else { await c.declineInvite(d.dataset.decline); toast('Invitation declined'); }
        window.dispatchEvent(new CustomEvent('pw:scope'));
      } catch (err) { toast(err.message); btn.disabled = false; }
    });
  }
}

// ------------------------------------------------------------------ charts
const fmt = (n) => Number(n || 0).toLocaleString();
const fmtTime = (s) => {
  s = Math.round(Number(s) || 0);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

/**
 * A single-series bar chart (one hue, the site red). Bars sit on the baseline with rounded
 * tops and a 2px gap; each bar has a hover/focus tooltip, and a table view follows the chart.
 * data: [{ label, tip, value }]
 */
function barChart(data, { title, unit = 'readers', axisLabel = '' }) {
  if (!data.length) return `<p class="notice">No readers in this period yet.</p>`;
  const W = 720; const H = 200; const padL = 36; const padB = 24; const padT = 8;
  const max = Math.max(1, ...data.map((d) => d.value));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const plotW = W - padL; const plotH = H - padB - padT;
  const bw = plotW / data.length;
  const gap = Math.min(2, bw * 0.3);
  const y = (v) => padT + plotH - (v / top) * plotH;
  const grid = [];
  for (let v = 0; v <= top; v += step) {
    grid.push(`<line x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="chart__grid${v === 0 ? ' chart__base' : ''}"/>
      <text x="${padL - 8}" y="${y(v) + 4}" class="chart__tick" text-anchor="end">${fmt(v)}</text>`);
  }
  const every = Math.max(1, Math.ceil(data.length / 8));
  const bars = data.map((d, i) => {
    const x = padL + i * bw + gap / 2;
    const w = Math.max(1, bw - gap);
    const h = Math.max(d.value ? 2 : 0, (d.value / top) * plotH);
    const r = Math.min(4, w / 2, h);
    const yTop = padT + plotH - h;
    // Rounded top corners only, flat on the baseline.
    const path = h ? `M${x},${padT + plotH} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${padT + plotH} Z` : '';
    const tip = `${d.tip}: ${fmt(d.value)} ${d.value === 1 ? unit.replace(/s$/, '') : unit}`;
    return `<g class="chart__bar" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip)}" role="img">
      <rect x="${padL + i * bw}" y="${padT}" width="${bw}" height="${plotH}" class="chart__hit"/>
      ${path ? `<path d="${path}" class="chart__mark"/>` : ''}
      ${(i % every === 0 && data.length - 1 - i >= every / 2) || i === data.length - 1 ? `<text x="${x + w / 2}" y="${H - 6}" class="chart__tick" text-anchor="middle">${esc(d.label)}</text>` : ''}
    </g>`;
  }).join('');
  return `<figure class="chart">
    <figcaption class="vh">${esc(title)}</figcaption>
    <div class="chart__plot">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="chart__svg" aria-label="${esc(title)}">${grid.join('')}${bars}</svg>
      <div class="chart__tip" role="status" hidden></div>
    </div>
    ${axisLabel ? `<p class="chart__axis">${esc(axisLabel)}</p>` : ''}
    <details class="chart__table"><summary>Show as a table</summary>
      <table><thead><tr><th scope="col">${esc(axisLabel || 'Item')}</th><th scope="col">${esc(unit[0].toUpperCase() + unit.slice(1))}</th></tr></thead>
      <tbody>${data.map((d) => `<tr><td>${esc(d.tip)}</td><td>${fmt(d.value)}</td></tr>`).join('')}</tbody></table>
    </details>
  </figure>`;
}

function niceStep(max) {
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / mag;
  return Math.max(1, (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag);
}

/** Hover and keyboard focus show the bar's tooltip, placed above the bar. */
function bindTips(root) {
  const show = (g) => {
    const plot = g.closest('.chart__plot');
    const tip = $('.chart__tip', plot);
    const hit = $('.chart__hit', g).getBoundingClientRect();
    const box = plot.getBoundingClientRect();
    tip.textContent = g.dataset.tip;
    tip.hidden = false;
    const left = Math.min(Math.max(hit.left - box.left + hit.width / 2, 60), box.width - 60);
    tip.style.left = `${left}px`;
    g.classList.add('is-active');
  };
  const hide = (g) => {
    g.classList.remove('is-active');
    const tip = $('.chart__tip', g.closest('.chart__plot'));
    if (tip) tip.hidden = true;
  };
  root.addEventListener('pointerover', (e) => { const g = e.target.closest('.chart__bar'); if (g) show(g); });
  root.addEventListener('pointerout', (e) => { const g = e.target.closest('.chart__bar'); if (g) hide(g); });
  root.addEventListener('focusin', (e) => { const g = e.target.closest('.chart__bar'); if (g) show(g); });
  root.addEventListener('focusout', (e) => { const g = e.target.closest('.chart__bar'); if (g) hide(g); });
}

/** The statistics on screen as CSV rows: only what this plan's page already shows. */
const pageReaders = (data, page) => Number((data.by_page || []).find((r) => r.page === page)?.readers) || 0;
/** "25%", or "-" without readers. A click always counts as a reader of its page, so this stays at or under 100. */
const shareOf = (n, all) => {
  const pct = all ? Math.min(100, (Number(n) || 0) / all * 100) : null;
  return pct === null ? '-' : pct > 0 && pct < 1 ? 'under 1%' : `${Math.round(pct)}%`;
};
/** Link clicks for one publication (0021_link_clicks.sql). */
function linkClicks(clicks, data, mayEdit) {
  const readers = Number(data.readers) || 0;
  return `
      <section class="dash__section" aria-labelledby="h-links">
        <h2 id="h-links">Link clicks</h2>
        ${clicks.links.length ? `<p class="meta">${fmt(clicks.clicked)} of ${fmt(readers)} ${readers === 1 ? 'reader' : 'readers'} (${shareOf(clicks.clicked, readers)}) opened a link. Each reader counts once per link. Share is out of the readers who saw that page.${clicks.links.length >= 200 ? ' These are the 200 most clicked links.' : ''}</p>
        <div class="cmp-scroll" tabindex="0" role="region" aria-labelledby="h-links"><table class="dash-table link-table">
          <thead><tr><th scope="col">Link</th><th scope="col">Page</th><th scope="col">Clicked</th><th scope="col">Share</th></tr></thead>
          <tbody>${clicks.links.map((l) => `<tr><th scope="row" title="${esc(l.url)}">${esc(linkLabel({ url: l.url }))}</th><td>${fmt(l.page)}</td><td>${fmt(l.readers)}</td><td>${shareOf(l.readers, pageReaders(data, l.page))}</td></tr>`).join('')}</tbody>
        </table></div>` : `<p class="meta">No clicks in this period. Clicks on web and email links show up here.${mayEdit ? ' To add links to your pages, choose Links next to the book under <a href="#/me">Publications</a>.' : ''}</p>`}
      </section>`;
}

function statsRows({ pub, pubs, data, range, clicks, pro }) {
  const rows = [
    ['Pagewright statistics'],
    ['Scope', pub ? pub.title : 'All publications'],
    ['Period', `${data.since} to ${new Date(Date.parse(`${data.since}T00:00:00Z`) + (data.days - 1) * 86400000).toISOString().slice(0, 10)} (UTC, ${range} days requested)`],
    ['Readers', Number(data.readers) || 0],
    ['Pages per reader', Number(data.avg_pages) || 0],
    ['Seconds per reader', Number(data.avg_seconds) || 0],
    [],
    ['Publication', ...(pro ? ['Views, all time'] : []), 'Readers in period', 'Pages per reader'],
    ...(pub ? [pub] : pubs).map((p) => {
      const r = (data.by_pub || []).find((x) => x.id === p.id);
      return [p.title || 'Untitled', ...(pro ? [Number(p.views) || 0] : []), Number(r?.readers) || 0, Number(r?.avg_pages) || 0];
    }),
    [],
    ['Date (UTC)', 'Readers'],
  ];
  const map = new Map((data.by_day || []).map((d) => [d.day, Number(d.readers) || 0]));
  const start = Date.parse(`${data.since}T00:00:00Z`);
  for (let i = 0; i < data.days; i++) {
    const key = new Date(start + i * 86400000).toISOString().slice(0, 10);
    rows.push([key, map.get(key) || 0]);
  }
  if (pub && data.full) {
    rows.push([], ['Page', 'Readers on page', 'Readers who stopped here']);
    for (let i = 1; i <= (pub.pages || 0); i++) {
      rows.push([i, Number((data.by_page || []).find((r) => r.page === i)?.readers) || 0, Number((data.stops || []).find((r) => r.page === i)?.readers) || 0]);
    }
    if (clicks) {
      rows.push([], ['Readers who clicked a link', Number(clicks.clicked) || 0], ['Link', 'Page', 'Readers who clicked', 'Share of readers on that page']);
      for (const l of clicks.links) rows.push([l.url, l.page, Number(l.readers) || 0, shareOf(l.readers, pageReaders(data, l.page))]);
    }
  }
  return rows;
}

/** Every day in the range, with 0 for days without readers. */
function fillDays(byDay, since, days) {
  const map = new Map(byDay.map((d) => [d.day, d.readers]));
  const out = [];
  const start = new Date(`${since}T00:00:00Z`);
  for (let i = 0; i < days; i++) {
    const d = new Date(start.getTime() + i * 86400000);
    const key = d.toISOString().slice(0, 10);
    out.push({
      label: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }),
      tip: d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      value: Number(map.get(key) || 0),
    });
  }
  return out;
}

/** Long ranges are grouped by week so the bars stay readable. */
function byWeek(days) {
  if (days.length <= 92) return days;
  const out = [];
  for (let i = 0; i < days.length; i += 7) {
    const chunk = days.slice(i, i + 7);
    out.push({ label: chunk[0].label, tip: `Week of ${chunk[0].tip}`, value: chunk.reduce((s, d) => s + d.value, 0) });
  }
  return out;
}

const RANGES = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '12 months'], [3650, 'All time']];
let statsRange = 30;

// ------------------------------------------------------------------ statistics
export async function stats(main, pubId = null) {
  setTitle('Statistics');
  const user = await requireUser(main, { title: 'Sign in to see your statistics.', lede: 'How many people read your publications, and how far they get.', returnTo: '#/dashboard/stats' });
  if (!user) return null;
  const host = dashShell(main, 'stats', user);
  const c = await cloud();
  // In the Team library the figures are the team's (everyone in the team sees them).
  const team = await c.activeTeam();
  const plan = team ? 'team' : planOf(user);
  const maxDays = plan === 'free' ? 0 : plan === 'starter' ? 30 : 3650;
  const range = Math.min(statsRange, Math.max(maxDays, 7));
  const pro = hasPro(user, team?.team_id); // view counts
  host.innerHTML = skel.dash('stats');

  let pubs = [];
  let data = null;
  let clicks = null;
  try {
    const getData = () => (team ? c.teamStats(team.team_id, pubId, range) : c.getStats(pubId, range));
    [pubs, data, clicks] = await Promise.all([c.myPubs(team?.team_id), maxDays ? getData() : null,
      pubId && maxDays > 30 ? c.linkStats(pubId, range).catch((err) => { console.warn(err); return null; }) : null]);
  } catch (err) {
    host.innerHTML = `<header class="dash__head"><h1>Statistics</h1></header><p class="notice">${esc(err.message)}</p>`;
    return null;
  }
  const pub = pubId ? pubs.find((p) => p.id === pubId) : null;
  if (pubId && !pub) { host.innerHTML = '<p class="notice">That publication is not in your account.</p>'; return null; }
  if (!main.isConnected) return null;
  const title = pub ? pub.title : team ? `${team.name}: statistics` : 'Statistics';
  setTitle(pub ? `${pub.title}: statistics` : team ? `${team.name}: statistics` : 'Statistics');
  const totalViews = (pub ? [pub] : pubs).reduce((s, p) => s + (Number(p.views) || 0), 0);
  const tiles = [
    ...(pro ? [['Views, all time', fmt(totalViews)]] : []),
    ...(data ? [
      ['Readers', fmt(data.readers)],
      ['Pages read per reader', data.avg_pages ? String(data.avg_pages) : '-'],
      ['Time per reader', data.avg_seconds ? fmtTime(data.avg_seconds) : '-'],
    ] : []),
  ];
  const rangeBar = maxDays ? `<div class="range" role="group" aria-label="Period">
    ${RANGES.map(([d, label]) => {
      const locked = d > maxDays;
      return `<button type="button" class="range__btn" data-range="${d}" aria-pressed="${d === range}" ${locked ? 'disabled' : ''}>${label}${locked ? ' <span class="tag-pro">Pro</span>' : ''}</button>`;
    }).join('')}
  </div>` : '';
  const upsell = (what, need) => `<div class="upsell"><p><strong>${what}</strong> come with ${need}.</p><a class="btn btn--small" href="#/pricing">Compare plans</a></div>`;

  const days = data ? byWeek(fillDays(data.by_day || [], data.since, data.days)) : [];
  const titleOf = new Map(pubs.map((p) => [p.id, p]));
  host.innerHTML = `
    <header class="dash__head">
      ${pub ? '<p class="kicker"><a href="#/dashboard/stats">All publications</a></p>' : team ? '<p class="kicker">Team library</p>' : ''}
      <h1>${esc(title)}</h1>
      ${data ? '<p class="dash__actions"><button class="btn btn--small" type="button" data-csv>Download CSV</button></p>' : ''}
      <p>${data ? `A reader is a visit that turned at least one page. ${team ? 'Visits by people in the team are not counted.' : 'Your own visits are not counted.'}` : 'Your publications are counted as people read them.'}</p>
    </header>
    ${rangeBar}
    ${tiles.length ? `<dl class="tiles">${tiles.map(([k, v]) => `<div class="tile"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''}
    ${data ? `
      <section class="dash__section" aria-labelledby="h-days">
        <h2 id="h-days">Readers ${days.length !== data.days ? 'per week' : 'per day'}</h2>
        ${barChart(days, { title: 'Readers over time', axisLabel: days.length !== data.days ? 'Week' : 'Day' })}
      </section>` : `${upsell('Readers over time and pages read', 'Starter')}${upsell('View counts, readers on each page, where they stop and link clicks', 'Pro')}`}
    ${pub && data ? (data.full ? `
      <section class="dash__section" aria-labelledby="h-pages">
        <h2 id="h-pages">Readers on each page</h2>
        <p class="meta">How many readers saw each page. A drop shows where people skip or leave.</p>
        ${barChart(Array.from({ length: pub.pages || 0 }, (_, i) => ({ label: String(i + 1), tip: `Page ${i + 1}`, value: Number((data.by_page || []).find((r) => r.page === i + 1)?.readers || 0) })), { title: 'Readers on each page', axisLabel: 'Page' })}
      </section>
      <section class="dash__section" aria-labelledby="h-stops">
        <h2 id="h-stops">Where readers stop</h2>
        <p class="meta">The furthest page each reader reached.</p>
        ${barChart(Array.from({ length: pub.pages || 0 }, (_, i) => ({ label: String(i + 1), tip: `Stopped at page ${i + 1}`, value: Number((data.stops || []).find((r) => r.page === i + 1)?.readers || 0) })), { title: 'Where readers stop', axisLabel: 'Page' })}
      </section>${clicks ? linkClicks(clicks, data, !team || team.role !== 'viewer') : ''}` : upsell('View counts, readers on each page, where they stop and link clicks', 'Pro')) : ''}
    ${!pub && data && !pro ? upsell('View counts, all-time figures and link clicks', 'Pro') : ''}
    ${!pub && (data || !pubs.length) ? `
      <section class="dash__section" aria-labelledby="h-pubs">
        <h2 id="h-pubs">By publication</h2>
        ${pubs.length ? `<div class="cmp-scroll"><table class="dash-table">
          <thead><tr><th scope="col">Publication</th>${pro ? '<th scope="col">Views, all time</th>' : ''}${data ? '<th scope="col">Readers</th><th scope="col">Pages per reader</th>' : ''}</tr></thead>
          <tbody>${[...pubs].sort((x, y) => {
            const rx = data ? Number((data.by_pub || []).find((r) => r.id === x.id)?.readers || 0) : 0;
            const ry = data ? Number((data.by_pub || []).find((r) => r.id === y.id)?.readers || 0) : 0;
            return ry - rx || (pro ? (Number(y.views) || 0) - (Number(x.views) || 0) : 0);
          }).map((p) => {
            const r = data ? (data.by_pub || []).find((x) => x.id === p.id) : null;
            return `<tr><th scope="row"><a href="#/dashboard/stats/${esc(p.id)}">${esc(titleOf.get(p.id)?.title || 'Untitled')}</a></th>${pro ? `<td>${fmt(p.views)}</td>` : ''}${data ? `<td>${fmt(r?.readers)}</td><td>${r?.avg_pages ?? '-'}</td>` : ''}</tr>`;
          }).join('')}</tbody></table></div>` : '<p class="notice">Nothing published yet. <a href="#/upload">Publish your first one</a>.</p>'}
      </section>` : ''}
    ${data ? `<p class="meta dash__foot">Counted from ${esc(formatDate(data.since))}. Days follow UTC.</p>` : ''}`;
  bindTips(host);
  host.addEventListener('click', (e) => {
    if (e.target.closest('[data-csv]') && data) {
      const slug = (pub ? pub.title : team ? `team-${team.handle}` : 'all').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'all';
      downloadCsv(`pagewright-stats-${slug}-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(statsRows({ pub, pubs, data, range, clicks, pro })));
      return;
    }
    const b = e.target.closest('[data-range]');
    if (!b || b.disabled) return;
    statsRange = Number(b.dataset.range);
    stats(main, pubId);
  });
  return null;
}

// ------------------------------------------------------------------ team (0017_teams.sql)
const ROLE_HELP = {
  owner: 'Everything: members, invitations, the team page and every book.',
  editor: 'Adds books to the team, edits pages and details, deletes the books they added, moderates comments.',
  viewer: 'Reads every team book (also private ones) and sees the team statistics.',
};

/** Dashboard, Team: create the team, manage members and invitations, leave or dissolve it. */
export async function team(main) {
  setTitle('Team');
  const user = await requireUser(main, { title: 'Sign in to manage your team.', lede: 'Share a library with the people you publish with.', returnTo: '#/dashboard/team' });
  if (!user) return null;
  const host = dashShell(main, 'team', user);
  const c = await cloud();
  host.innerHTML = skel.dash('list');
  const head = (lede) => `<header class="dash__head"><h1>Team</h1><p>${lede}</p></header>`;
  const roles = await c.myTeamRoles(true);
  if (!c.canTeams()) {
    host.innerHTML = `${head('A shared library, roles and a team page.')}
      <p class="notice">Teams are not set up in this database yet. The site owner needs to run the 0017 database update (see SETUP-SUPABASE.md, Teams). Nothing else on the site is affected.</p>`;
    return null;
  }

  const redraw = () => team(main);
  const bindError = (form) => {
    const out = $('.form-error', form);
    return (msg) => { out.textContent = msg || ''; out.hidden = !msg; };
  };

  if (!roles.length) {
    if (planOf(user) !== 'team') {
      host.innerHTML = `${head('Share a library with the people you publish with.')}
        <div class="upsell"><p><strong>Teams come with the Team plan.</strong> One shared library, editor and viewer roles, a team page and shared statistics. If someone invited you, accept the invitation at the top of the dashboard.</p><a class="btn btn--small" href="#/pricing">Compare plans</a></div>`;
      return null;
    }
    host.innerHTML = `${head('Create your team. Books you publish to it are shared with everyone you invite, and the team gets its own public page.')}
      <form class="form team-form" novalidate>
        <div class="field"><label for="tm-name">Team name</label><input id="tm-name" name="name" type="text" maxlength="80" required autocomplete="off"></div>
        <div class="field"><label for="tm-handle">Team address</label><input id="tm-handle" name="handle" type="text" maxlength="30" required autocomplete="off" spellcheck="false" autocapitalize="none" aria-describedby="tm-handle-hint">
          <span class="hint" id="tm-handle-hint">3 to 30 lowercase letters, numbers or underscores. Your team page will be at #/t/address.</span></div>
        <p class="form-error" role="alert" hidden></p>
        <div><button class="btn btn--primary" type="submit">Create team</button></div>
      </form>`;
    const form = $('.team-form', host);
    const fail = bindError(form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const btn = $('button[type="submit"]', form);
      btn.disabled = true; fail('');
      try {
        await c.createTeam(String(fd.get('handle') || ''), String(fd.get('name') || ''));
        toast('Team created');
        redraw();
      } catch (err) { fail(err.message); btn.disabled = false; }
    });
    return null;
  }

  const panels = await Promise.all(roles.map(async (r) => {
    const isOwner = r.role === 'owner';
    let members = [];
    let invites = [];
    if (r.active) {
      [members, invites] = await Promise.all([
        c.listTeamMembers(r.team_id).catch(() => []),
        isOwner ? c.listTeamInvites(r.team_id).catch(() => []) : [],
      ]);
    }
    return { r, members, invites };
  }));

  const panel = ({ r, members, invites }) => {
    const isOwner = r.role === 'owner';
    // Several teams can show on one page: ids carry the team id so labels and headings stay unique.
    const k = `-${String(r.team_id).replace(/[^\w-]/g, '')}`;
    const free = Math.max(0, r.seat_limit - r.seats_used);
    const paused = !r.active
      ? `<p class="mode-note" role="note"><span>${isOwner
        ? 'Your team is paused because this account is not on the Team plan. Members cannot see the team books or the team page. Your books are all still yours. Switch back to the Team plan to resume, or dissolve the team to make its books personal again.'
        : 'This team is paused, so you cannot see its books right now. It comes back if the owner returns to the Team plan.'}</span></p>` : '';
    const memberRows = members.map((m) => `<tr>
        <th scope="row">${esc(m.name)}${m.handle ? `<span class="meta"> @${esc(m.handle)}</span>` : ''}</th>
        <td>${m.role === 'owner' || !isOwner ? esc(ROLE_LABEL[m.role] || m.role)
          : `<select data-role-select data-user="${esc(m.userId)}" aria-label="Role for ${esc(m.name)}"><option value="editor"${m.role === 'editor' ? ' selected' : ''}>Editor</option><option value="viewer"${m.role === 'viewer' ? ' selected' : ''}>Viewer</option></select>`}</td>
        <td>${isOwner && m.role !== 'owner' ? `<button class="btn btn--small btn--danger" type="button" data-remove="${esc(m.userId)}" data-name="${esc(m.name)}">Remove</button>` : ''}</td>
      </tr>`).join('');
    return `<section class="team-panel" data-team="${esc(r.team_id)}">
      <header class="dash__head">
        <p class="kicker">${esc(ROLE_LABEL[r.role] || r.role)}</p>
        <h2>${esc(r.name)}</h2>
        <p>${r.active ? `<a class="text-link" href="#/t/${esc(r.handle)}">View the team page</a>, #/t/${esc(r.handle)}` : 'Paused'}</p>
      </header>
      ${paused}
      ${r.active ? `
      ${isOwner ? `
      <section class="dash__section" aria-labelledby="h-details${k}">
        <h3 id="h-details${k}">Team details</h3>
        <form class="form team-details" novalidate>
          <div class="field"><label for="td-name${k}">Team name</label><input id="td-name${k}" name="name" type="text" maxlength="80" required value="${esc(r.name)}"></div>
          <div class="field"><label for="td-handle${k}">Team address</label><input id="td-handle${k}" name="handle" type="text" maxlength="30" required value="${esc(r.handle)}" autocomplete="off" spellcheck="false" autocapitalize="none"></div>
          <div class="field"><label for="td-bio${k}">About the team</label><textarea id="td-bio${k}" name="bio" maxlength="280">${esc(r.bio || '')}</textarea><span class="hint">Up to 280 characters, shown on the team page.</span></div>
          <p class="form-error" role="alert" hidden></p>
          <div><button class="btn btn--primary btn--small" type="submit">Save details</button></div>
        </form>
      </section>` : ''}
      <section class="dash__section" aria-labelledby="h-members${k}">
        <h3 id="h-members${k}">Members</h3>
        <p class="meta">${r.seats_used} of ${r.seat_limit} seats used (members and pending invitations).${isOwner ? ' <a class="text-link" href="#/dashboard/plan">Change members</a>' : ''}</p>
        <div class="cmp-scroll"><table class="dash-table team-table">
          <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col"><span class="vh">Actions</span></th></tr></thead>
          <tbody>${memberRows || '<tr><td colspan="3">No members to show.</td></tr>'}</tbody>
        </table></div>
        <ul class="team-roles">${['owner', 'editor', 'viewer'].map((k) => `<li><strong>${ROLE_LABEL[k]}.</strong> ${esc(ROLE_HELP[k])}</li>`).join('')}</ul>
      </section>
      ${isOwner ? `
      <section class="dash__section" aria-labelledby="h-invite${k}">
        <h3 id="h-invite${k}">Invite someone</h3>
        ${free ? `<form class="form team-invite" novalidate>
          <div class="field"><label for="ti-target${k}">Pagewright username</label><input id="ti-target${k}" name="target" type="text" required autocomplete="off" spellcheck="false" autocapitalize="none" maxlength="31" placeholder="username" aria-describedby="ti-hint${k}"><span class="hint" id="ti-hint${k}">The username shown on their profile, with or without the @.</span></div>
          <div class="field"><label for="ti-role${k}">Role</label><select id="ti-role${k}" name="role"><option value="editor">Editor</option><option value="viewer">Viewer</option></select></div>
          <p class="form-error" role="alert" hidden></p>
          <p class="form-ok" role="status" hidden></p>
          <div><button class="btn btn--primary btn--small" type="submit">Send invitation</button></div>
        </form>` : '<p class="meta">All seats are used. Remove someone or cancel an invitation to invite another person.</p>'}
        ${invites.length ? `<h4 class="team-sub">Pending invitations</h4>
        <ul class="team-invites">${invites.map((i) => `<li><span><strong>${esc(i.name)}</strong>${i.handle ? ` <span class="meta">@${esc(i.handle)}</span>` : ''}, ${esc((ROLE_LABEL[i.role] || i.role).toLowerCase())}, expires ${esc(formatDate(i.expires))}</span>
          <button class="btn btn--small" type="button" data-cancel-invite="${esc(i.id)}">Cancel</button></li>`).join('')}</ul>` : ''}
      </section>` : ''}` : ''}
      <section class="dash__section" aria-labelledby="h-leave${k}">
        <h3 id="h-leave${k}">${isOwner ? 'Dissolve the team' : 'Leave the team'}</h3>
        <p class="meta">${isOwner
          ? 'The books in the team become your personal books again. Members, invitations and the team page are removed.'
          : 'You lose access to the team books. Books you added stay with the team, under the owner.'}</p>
        <button class="btn btn--danger btn--small" type="button" data-${isOwner ? 'dissolve' : 'leave'}>${isOwner ? 'Dissolve team' : 'Leave team'}</button>
      </section>
    </section>`;
  };

  host.innerHTML = `${head('Members share one library. Pick it with the Library switch on Publications and Statistics.')}${panels.map(panel).join('')}`;

  host.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fail = bindError(form);
    const btn = $('button[type="submit"]', form);
    const fd = new FormData(form);
    btn.disabled = true; fail('');
    try {
      if (form.classList.contains('team-details')) {
        await c.updateTeam({ name: String(fd.get('name') || ''), bio: String(fd.get('bio') || ''), handle: String(fd.get('handle') || '') });
        toast('Team saved');
        redraw();
      } else if (form.classList.contains('team-invite')) {
        const out = await c.inviteMember(String(fd.get('target') || ''), String(fd.get('role')));
        const ok = $('.form-ok', form);
        ok.textContent = out?.message || 'Invitation sent.'; ok.hidden = false;
        form.reset(); btn.disabled = false;
        // Seat counts and the pending list change, so redraw after a moment (the message stays readable).
        setTimeout(() => { if (host.isConnected && location.hash.startsWith('#/dashboard/team')) redraw(); }, 2500);
      }
    } catch (err) { fail(err.message); btn.disabled = false; }
  });
  host.addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-role-select]');
    if (!sel) return;
    const teamId = sel.closest('[data-team]').dataset.team;
    sel.disabled = true;
    try { await c.setMemberRole(teamId, sel.dataset.user, sel.value); toast('Role changed'); } catch (err) { toast(err.message); }
    redraw();
  });
  host.addEventListener('click', async (e) => {
    const teamId = e.target.closest('[data-team]')?.dataset.team;
    const rm = e.target.closest('[data-remove]');
    const ci = e.target.closest('[data-cancel-invite]');
    const isLeave = e.target.closest('[data-leave]');
    const isDissolve = e.target.closest('[data-dissolve]');
    try {
      if (rm) {
        if (!window.confirm(`Remove ${rm.dataset.name} from the team? They lose access to the team books.`)) return;
        await c.removeMember(teamId, rm.dataset.remove); toast('Member removed'); redraw();
      } else if (ci) {
        await c.cancelInvite(ci.dataset.cancelInvite); toast('Invitation cancelled'); redraw();
      } else if (isLeave) {
        if (!window.confirm('Leave this team? You lose access to its books.')) return;
        await c.leaveTeam(teamId); c.setScope('personal'); toast('You left the team'); redraw();
      } else if (isDissolve) {
        if (!window.confirm('Dissolve the team? Its books become your personal books and every member loses access. This cannot be undone.')) return;
        await c.dissolveTeam(teamId); c.setScope('personal'); toast('Team dissolved'); redraw();
      }
    } catch (err) { toast(err.message); }
  });
  return null;
}

// ------------------------------------------------------------------ plan
export async function plan(main, justPaid = false) {
  setTitle('Your plan');
  const user = await requireUser(main, { title: 'Sign in to see your plan.', lede: 'Your plan decides who can see your books, your statistics and file sizes.', returnTo: '#/dashboard/plan' });
  if (!user) return null;
  const host = dashShell(main, 'plan', user);
  const id = planOf(user);
  const c = await cloud();
  const [st, books] = await Promise.all([
    c.billingStatus().catch(() => null),
    id === 'free' ? c.myBookCount().catch(() => null) : null,
  ]);
  const rows = [
    ['Publications', id !== 'free' ? 'Unlimited' : `Up to ${FREE_BOOKS} at a time${books === null ? '' : `, you have ${books}`}`],
    ['Largest file', `${fileLimitMb(id)} MB`],
    ['Your own video files', id === 'free' ? 'Not included' : 'Included'],
    ['Unlisted publications', id === 'free' ? 'Not included' : 'Included'],
    ['Private publications', ['pro', 'team'].includes(id) ? 'Included' : 'Not included'],
    ['Statistics', { free: 'Not included', starter: 'Last 30 days', pro: 'All time, every page', team: 'All time, every page' }[id]],
    ['View counts, GIF maker and selling', ['pro', 'team'].includes(id) ? 'Included' : 'Not included'],
    ['Collections', id === 'free' ? 'Up to 3' : 'Unlimited'],
    ['Clickable links on pages', id === 'free' ? 'Not included' : 'Included'],
  ];
  const paid = id !== 'free';
  const subscribed = !!st?.has_subscription && ['active', 'trialing', 'past_due'].includes(st.status);
  const every = st?.interval === 'year' ? 'year' : 'month';
  let line;
  if (subscribed && st.status === 'past_due') line = 'Your last payment did not go through. Update your card under Manage billing to keep your plan.';
  else if (subscribed && st.cancel_at_period_end && st.current_period_end) line = `Cancelled. Your plan stays on until ${formatDate(st.current_period_end)}, then your account moves back to Free.`;
  else if (subscribed && st.current_period_end) line = `Renews on ${formatDate(st.current_period_end)}, billed every ${every}. Cancel any time under Manage billing. If you switch plans, the unused time on your old plan is credited to your account.`;
  else if (paid) line = 'This plan was set up for your account by Pagewright. Questions? Email reupd.business@gmail.com.';
  else line = `Free holds ${FREE_BOOKS} publications at a time. Upgrade for as many as you like, plus video, unlisted and private publications, statistics and selling.`;
  const noBilling = st === null;
  // A Team paid by card: how many members it pays for (needs 0018; st.seats is missing before that).
  const teamSub = id === 'team' && subscribed && st.sub_plan === 'team' && Number.isInteger(st.seats);
  const yearly = st?.interval === 'year';
  const usedSeats = Number(st?.seats_used) || 0;
  const seatsSection = !teamSub ? '' : `
    <section class="dash__section" aria-labelledby="h-seats">
      <h2 id="h-seats">Members</h2>
      <p class="meta" data-seats-line>Your plan includes <strong>${st.seats} members</strong> (${TEAM.included} come with the plan, extra members are ${dollars((yearly ? TEAM.year : TEAM.month).extra)} a ${yearly ? 'year' : 'month'} each, up to ${TEAM.max}). ${usedSeats} in use, counting pending invitations. <a class="text-link" href="#/dashboard/team">Open the team</a></p>
      <div class="members-form" data-seats-form>
        ${membersStepperHtml({ id: 'plan-members', value: st.seats, min: Math.max(TEAM.included, usedSeats), label: 'Change members' })}
        <p class="members__total" data-seats-total aria-live="polite">${teamTotalText(st.seats, yearly)}</p>
        <p class="meta" data-seats-diff></p>
        <p class="meta">Adding members charges your card now, pro rata for the rest of this billing period, and the new price applies from the next renewal. Removing members credits the unused time to your account. You cannot go below the people already in your team and invited.</p>
        <p class="form-error" role="alert" data-seats-error hidden></p>
        <div><button class="btn btn--primary btn--small" type="button" data-seats-save disabled>Update members</button></div>
      </div>
    </section>`;
  host.innerHTML = `
    <header class="dash__head"><h1>Your plan</h1><p>What your account includes today.</p></header>
    ${justPaid ? '<p class="notice notice--note" data-paying role="status">Payment received. Switching your plan on…</p>' : ''}
    <section class="plan-box">
      <div>
        <p class="kicker">Current plan</p>
        <p class="plan-box__name"><span class="plan-badge plan-badge--${id}">${esc(planName(user))}</span></p>
        <p class="meta" data-plan-line>${esc(line)}</p>
        <p class="form-error" role="alert" data-plan-error hidden></p>
      </div>
      <div class="mine__actions plan-box__actions">
        ${id === 'team' && !subscribed ? '' : `<a class="btn btn--primary" href="#/pricing">${paid ? 'Change plan' : 'Upgrade'}</a>`}
        ${subscribed && !noBilling ? '<button class="btn" type="button" data-portal>Manage billing</button>' : ''}
        <a class="btn" href="#/pricing">Compare plans</a>
      </div>
    </section>
    ${seatsSection}
    <dl class="plan-facts">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;

  if (teamSub) {
    const save = $('[data-seats-save]', host);
    const err = $('[data-seats-error]', host);
    let want = st.seats;
    const refresh = () => {
      $('[data-seats-total]', host).innerHTML = teamTotalText(want, yearly);
      const d = want - st.seats;
      const per = (yearly ? TEAM.year : TEAM.month).extra * Math.abs(d);
      $('[data-seats-diff]', host).textContent = d === 0 ? '' : d > 0
        ? `${d} more ${d === 1 ? 'member' : 'members'}: ${dollars(per)} a ${yearly ? 'year' : 'month'} extra, charged pro rata today.`
        : `${-d} fewer ${d === -1 ? 'member' : 'members'}: ${dollars(per)} a ${yearly ? 'year' : 'month'} less from the next renewal, with the unused time credited.`;
      save.disabled = d === 0;
    };
    bindMembersSteppers(host, (n, el) => { if (el.closest('[data-seats-form]')) { want = clampMembers(n); refresh(); } });
    save.addEventListener('click', async () => {
      err.hidden = true;
      save.disabled = true; save.textContent = 'Updating…';
      try {
        await c.changeTeamMembers(want);
      } catch (ex) {
        err.textContent = ex.message || 'Could not change the members. Try again.'; err.hidden = false;
        save.textContent = 'Update members'; refresh();
        return;
      }
      // The webhook writes the new number to the database within a few seconds.
      for (let i = 0; i < 10; i++) {
        const now = await c.billingStatus().catch(() => null);
        if (!host.isConnected) return;
        if (now?.seats === want) { toast(`Your team now includes ${want} members.`); plan(main); return; }
        await new Promise((r) => setTimeout(r, 1500));
      }
      toast('Updated. The new number can take a minute to show: reload this page.');
      save.textContent = 'Update members';
    });
  }

  $('[data-portal]', host)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const err = $('[data-plan-error]', host);
    err.hidden = true;
    btn.disabled = true; btn.textContent = 'Opening…';
    try { await c.openBillingPortal(); } catch (ex) {
      err.textContent = ex.message || 'Could not open billing. Try again.'; err.hidden = false;
      btn.disabled = false; btn.textContent = 'Manage billing';
    }
  });

  // Back from Stripe: the webhook switches the plan on within a few seconds, so wait for it.
  if (justPaid) {
    let want = '';
    try { want = sessionStorage.getItem('pw:plan-want') || ''; } catch { /* storage blocked */ }
    const note = $('[data-paying]', host);
    for (let i = 0; i < 12; i++) {
      const now = i ? await c.billingStatus().catch(() => null) : st;
      if (!host.isConnected) return null;
      if (now && ['active', 'trialing'].includes(now.status) && now.plan !== 'free' && (want ? now.plan === want : now.plan !== id)) {
        try { sessionStorage.removeItem('pw:plan-want'); } catch { /* storage blocked */ }
        await c.refreshPlan().catch(() => {});
        toast(`Thank you! You are on ${planName({ profile: { plan: now.plan } })}.`);
        location.replace('#/dashboard/plan');
        return null;
      }
      await new Promise((r) => setTimeout(r, 1500));
      if (!host.isConnected) return null;
    }
    if (note) note.textContent = 'Payment received. Your plan is taking longer than usual to switch on: reload this page in a minute.';
  }
  return null;
}

// ------------------------------------------------------------------ collections
export async function collections(main) {
  setTitle('Collections');
  const user = await requireUser(main, { title: 'Sign in to manage your collections.', lede: 'Group your publications into shelves on your profile.', returnTo: '#/dashboard/collections' });
  if (!user) return null;
  const host = dashShell(main, 'collections', user);
  const c = await cloud();
  host.innerHTML = skel.dash('list', 'Collections');
  let list; let pubs;
  try {
    [list, pubs] = await Promise.all([c.listCollections(user.id), c.myPubs()]);
  } catch (err) { host.innerHTML = `<p class="notice">Could not load collections. ${esc(err.message)}</p>`; return null; }
  if (list === null) {
    host.innerHTML = '<header class="dash__head"><h1>Collections</h1></header><p class="notice">Collections need the 0009_collections.sql database update. See SETUP-SUPABASE.md.</p>';
    return null;
  }
  const byId = new Map(pubs.map((p) => [p.id, p]));
  const limit = planOf(user) === 'free' ? 3 : Infinity;
  let open = null; // id of the collection whose publications are being chosen
  let draft = []; // its publication ids while choosing

  const visLabel = (p) => (p.visibility && p.visibility !== 'public' ? ` <span class="badge badge--small">${{ private: 'Private', password: 'Password' }[p.visibility] || 'Unlisted'}</span>` : '');
  const chooser = (col) => {
    const rest = pubs.filter((p) => !draft.includes(p.id));
    return `<div class="chooser">
      <h3 class="chooser__h">In this collection</h3>
      ${draft.length ? `<ol class="chooser__list">${draft.map((id, i) => {
        const p = byId.get(id);
        return `<li><span class="chooser__title">${esc(p?.title || 'Removed publication')}${p ? visLabel(p) : ''}</span>
          <span class="chooser__btns">
            <button class="btn btn--small" type="button" data-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move ${esc(p?.title || '')} up">Up</button>
            <button class="btn btn--small" type="button" data-down="${i}" ${i === draft.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(p?.title || '')} down">Down</button>
            <button class="btn btn--small" type="button" data-remove="${esc(id)}">Remove</button>
          </span></li>`;
      }).join('')}</ol>` : '<p class="meta">Nothing yet. Add publications from the list below.</p>'}
      <h3 class="chooser__h">Add publications</h3>
      ${rest.length ? `<ul class="chooser__list">${rest.map((p) => `<li><span class="chooser__title">${esc(p.title)}${visLabel(p)}</span>
        <span class="chooser__btns"><button class="btn btn--small" type="button" data-add="${esc(p.id)}">Add</button></span></li>`).join('')}</ul>`
        : '<p class="meta">All your publications are in this collection.</p>'}
      <p class="meta">Publications that are not public only show in a collection for you.</p>
      <p class="form-error" role="alert" hidden></p>
      <div class="mine__actions"><button class="btn btn--primary btn--small" type="button" data-save-items="${esc(col.id)}">Save collection</button><button class="btn btn--small" type="button" data-close>Cancel</button></div>
    </div>`;
  };
  const card = (col) => {
    const shown = col.items.map((id) => byId.get(id)).filter(Boolean);
    return `<li class="coll" data-id="${esc(col.id)}">
      <div class="coll__covers" aria-hidden="true">${shown.slice(0, 4).map((p) => (p.coverUrl ? `<img src="${esc(p.coverUrl)}" alt="" loading="lazy">` : '<span></span>')).join('') || '<span class="coll__empty"></span>'}</div>
      <div class="coll__body">
        <h2>${esc(col.title)}</h2>
        ${col.description ? `<p>${esc(col.description)}</p>` : ''}
        <p class="meta">${shown.length} ${shown.length === 1 ? 'publication' : 'publications'}</p>
        <div class="mine__actions">
          <button class="btn btn--small" type="button" data-choose aria-expanded="${open === col.id}">Choose publications</button>
          <button class="btn btn--small" type="button" data-rename aria-expanded="false">Rename</button>
          <button class="btn btn--small btn--danger" type="button" data-delete-coll>Delete</button>
        </div>
        <form class="form coll__rename" hidden novalidate>
          <div class="field"><label for="ct-${esc(col.id)}">Name</label><input id="ct-${esc(col.id)}" name="title" maxlength="80" required value="${esc(col.title)}"></div>
          <div class="field"><label for="cd-${esc(col.id)}">Description</label><textarea id="cd-${esc(col.id)}" name="description" maxlength="400">${esc(col.description)}</textarea></div>
          <p class="form-error" role="alert" hidden></p>
          <div class="mine__actions"><button class="btn btn--primary btn--small" type="submit">Save</button><button class="btn btn--small" type="button" data-cancel-rename>Cancel</button></div>
        </form>
        ${open === col.id ? chooser(col) : ''}
      </div>
    </li>`;
  };
  const draw = () => {
    const full = list.length >= limit;
    host.innerHTML = `
      <header class="dash__head"><h1>Collections</h1>
        <p>Group publications into shelves. Collections appear on <a href="#/u/${esc(user.profile?.handle || '')}">your profile</a>, in the order you set.${limit !== Infinity ? ` Free accounts can have up to ${limit}.` : ''}</p></header>
      <form class="form coll-new" novalidate ${full ? 'hidden' : ''}>
        <div class="row">
          <div class="field"><label for="cn-title">New collection</label><input id="cn-title" name="title" maxlength="80" placeholder="For example: Spring issues" required></div>
          <div class="field"><label for="cn-desc">Description <span class="meta">(optional)</span></label><input id="cn-desc" name="description" maxlength="400"></div>
        </div>
        <p class="form-error" role="alert" hidden></p>
        <div><button class="btn btn--primary btn--small" type="submit">Create collection</button></div>
      </form>
      ${full ? `<div class="upsell"><p><strong>You have ${limit} collections,</strong> the most on Free. Starter and above have no limit.</p><a class="btn btn--small" href="#/pricing">Compare plans</a></div>` : ''}
      ${list.length ? `<ul class="coll-list">${list.map(card).join('')}</ul>` : '<p class="notice">No collections yet.</p>'}`;
  };
  draw();

  host.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const err = $('.form-error', form);
    const fd = new FormData(form);
    const title = String(fd.get('title') || '').trim();
    const description = String(fd.get('description') || '').trim();
    if (!title) { err.textContent = 'Give the collection a name.'; err.hidden = false; return; }
    try {
      if (form.classList.contains('coll-new')) {
        list.push(await c.createCollection({ title, description }));
        toast('Collection created');
      } else {
        const col = list.find((x) => x.id === form.closest('.coll').dataset.id);
        await c.updateCollection(col.id, { title, description });
        Object.assign(col, { title, description });
        toast('Saved');
      }
      draw();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });

  host.addEventListener('click', async (e) => {
    const li = e.target.closest('.coll');
    const col = li && list.find((x) => x.id === li.dataset.id);
    const t = e.target;
    if (!col) return;
    if (t.closest('[data-rename]')) {
      const f = $('.coll__rename', li); f.hidden = !f.hidden;
      t.closest('[data-rename]').setAttribute('aria-expanded', String(!f.hidden));
      if (!f.hidden) $('input', f).focus();
    } else if (t.closest('[data-cancel-rename]')) {
      $('.coll__rename', li).hidden = true;
    } else if (t.closest('[data-choose]')) {
      open = open === col.id ? null : col.id;
      draft = [...col.items].filter((id) => byId.has(id));
      draw();
    } else if (t.closest('[data-close]')) {
      open = null; draw();
    } else if (t.closest('[data-add]')) {
      draft.push(t.closest('[data-add]').dataset.add); draw();
    } else if (t.closest('[data-remove]')) {
      draft = draft.filter((id) => id !== t.closest('[data-remove]').dataset.remove); draw();
    } else if (t.closest('[data-up]') || t.closest('[data-down]')) {
      const up = t.closest('[data-up]');
      const i = Number((up || t.closest('[data-down]')).dataset[up ? 'up' : 'down']);
      const j = up ? i - 1 : i + 1;
      [draft[i], draft[j]] = [draft[j], draft[i]];
      draw();
      $(`.coll[data-id="${CSS.escape(col.id)}"] [data-${up ? 'up' : 'down'}="${j}"]`, host)?.focus();
    } else if (t.closest('[data-save-items]')) {
      const err = $('.chooser .form-error', li);
      try {
        await c.setCollectionItems(col.id, draft);
        col.items = [...draft];
        open = null;
        draw();
        toast('Collection saved');
      } catch (ex) { err.textContent = `Could not save. ${ex.message}`; err.hidden = false; }
    } else if (t.closest('[data-delete-coll]')) {
      if (!window.confirm(`Delete the collection "${col.title}"? The publications in it are not deleted.`)) return;
      try {
        await c.deleteCollection(col.id);
        list = list.filter((x) => x !== col);
        draw();
        toast('Collection deleted');
      } catch (ex) { toast(`Could not delete: ${ex.message}`); }
    }
  });
  return null;
}

// ------------------------------------------------------------------ link editor
/** Draw boxes on image pages that open a web address or turn to another page. */
export async function links(main, pubId) {
  setTitle('Clickable links');
  const user = await requireUser(main, { title: 'Sign in to add links.', lede: 'Make areas of your pages open a website or jump to another page.', returnTo: `#/dashboard/links/${pubId}` });
  if (!user) return null;
  const host = dashShell(main, 'publications', user);
  const c = await cloud();
  host.innerHTML = skel.dash('form');
  const pub = await c.getPub(pubId).catch(() => null);
  if (pub?.teamId) await teamRoles();
  if (!pub || !canEdit(pub, user)) { host.innerHTML = '<p class="notice">That publication is not in your account or your team.</p>'; return null; }
  if (!main.isConnected) return null;
  setTitle(`Links: ${pub.title}`);
  // A team book follows the team owner's plan, which the database checks.
  const allowed = pub.teamId || planOf(user) !== 'free';
  let pages;
  try { pages = await c.getLinkPages(pub); } catch (err) {
    host.innerHTML = `<header class="dash__head"><h1>Clickable links</h1></header><p class="notice">${esc(err.message)}</p>`;
    return null;
  }
  const images = pages.filter((p) => p.type === 'image');
  if (!images.length) {
    host.innerHTML = '<header class="dash__head"><h1>Clickable links</h1></header><p class="notice">Links can go on photo and PDF pages. This publication has none.</p>';
    return null;
  }
  let cur = images[0];
  let draft = null; // { x, y, w, h } of the box being placed
  let dirty = false;
  const n = pages.length;

  const label = (a) => (a.page ? `Page ${a.page}` : a.url);
  const blocked = new Set(); // links readers cannot open, see checkLinks()
  const draw = () => {
    host.innerHTML = `
      <header class="dash__head">
        <p class="kicker"><a href="#/dashboard">Publications</a></p>
        <h1>Clickable links</h1>
        <p>${esc(pub.title)}. Drag a box over part of a page, then choose where it goes. Readers see a light tint on linked areas.</p>
      </header>
      ${allowed ? '' : '<div class="upsell"><p><strong>Clickable links</strong> come with Starter and above. You can look around, but saving is off.</p><a class="btn btn--small" href="#/pricing">Compare plans</a></div>'}
      <div class="linked">
        <ol class="linked__pages" aria-label="Pages">${images.map((p) => `<li><button type="button" data-pick="${p.page}" aria-current="${p === cur}" aria-label="Page ${p.page}${p.links.length ? `, ${p.links.length} link${p.links.length === 1 ? '' : 's'}` : ''}">
          <img src="${esc(p.src)}" alt="" loading="lazy"><span>${p.page}${p.links.length ? ` <b>${p.links.length}</b>` : ''}</span></button></li>`).join('')}</ol>
        <div class="linked__main">
          <div class="linked__canvas" data-canvas>
            <img src="${esc(cur.src)}" alt="Page ${cur.page}" draggable="false">
            ${cur.links.map((a, i) => `<span class="linked__box" style="left:${a.x * 100}%;top:${a.y * 100}%;width:${a.w * 100}%;height:${a.h * 100}%"><span>${i + 1}</span></span>`).join('')}
            ${draft ? `<span class="linked__box linked__box--draft" style="left:${draft.x * 100}%;top:${draft.y * 100}%;width:${draft.w * 100}%;height:${draft.h * 100}%"></span>` : ''}
          </div>
          ${draft ? `<form class="form linked__form" novalidate>
            <fieldset class="field"><legend>Where should this box go?</legend>
              <label class="radio"><input type="radio" name="kind" value="url" checked><span>A web address</span></label>
              <label class="radio"><input type="radio" name="kind" value="page"><span>Another page in this publication</span></label>
            </fieldset>
            <div class="field" data-for="url"><label for="ln-url">Web address</label><input id="ln-url" name="url" type="url" maxlength="500" placeholder="https://example.com/shop" autocomplete="off"></div>
            <div class="field" data-for="page" hidden><label for="ln-page">Page number</label><input id="ln-page" name="page" type="number" min="1" max="${n}" inputmode="numeric"></div>
            <p class="form-error" role="alert" hidden></p>
            <div class="mine__actions"><button class="btn btn--primary btn--small" type="submit">Add link</button><button class="btn btn--small" type="button" data-cancel-draft>Cancel</button></div>
          </form>` : ''}
          <h2 class="linked__h">Links on page ${cur.page}</h2>
          ${cur.links.length ? `<ol class="linked__list">${cur.links.map((a, i) => `<li><span><b>${i + 1}</b> ${esc(label(a))}${blocked.has(a.url) ? ' <em class="linked__bad">Blocked: this website may be unsafe. <a href="#/help/links-blocked">Why?</a></em>' : ''}</span><button class="btn btn--small" type="button" data-del-link="${i}">Remove</button></li>`).join('')}</ol>` : '<p class="meta">No links on this page yet.</p>'}
          <div class="mine__actions linked__save"><button class="btn btn--primary" type="button" data-save ${dirty && allowed ? '' : 'disabled'}>Save page ${cur.page}</button>${dirty ? '<span class="meta">Unsaved changes</span>' : ''}</div>
        </div>
      </div>`;
    $('#ln-url', host)?.focus();
  };
  draw();
  c.checkLinks(images.flatMap((p) => p.links.map((a) => a.url)), { pub: pub.id }).then((m) => {
    m.forEach((v, u) => { if (c.isBlocked(v)) blocked.add(u); });
    if (blocked.size && host.isConnected && !draft) draw();
  });

  // Drawing a box: positions are measured on the page image, from 0 to 1.
  let start = null;
  const point = (e) => {
    const r = $('[data-canvas] img', host).getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  host.addEventListener('pointerdown', (e) => {
    const canvas = e.target.closest('[data-canvas]');
    if (!canvas || e.button !== 0) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    start = point(e);
    draft = { x: start.x, y: start.y, w: 0, h: 0 };
  });
  host.addEventListener('pointermove', (e) => {
    if (!start) return;
    const p = point(e);
    draft = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
    let box = $('.linked__box--draft', host);
    if (!box) { box = document.createElement('span'); box.className = 'linked__box linked__box--draft'; $('[data-canvas]', host).append(box); }
    Object.assign(box.style, { left: `${draft.x * 100}%`, top: `${draft.y * 100}%`, width: `${draft.w * 100}%`, height: `${draft.h * 100}%` });
  });
  host.addEventListener('pointerup', () => {
    if (!start) return;
    start = null;
    if (!draft || draft.w < 0.02 || draft.h < 0.02) { draft = null; draw(); return; }
    draft = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, Math.round(v * 10000) / 10000]));
    draw();
  });
  host.addEventListener('change', (e) => {
    if (e.target.name !== 'kind') return;
    $$('[data-for]', host).forEach((f) => { f.hidden = f.dataset.for !== e.target.value; });
    $(`[data-for="${e.target.value}"] input`, host)?.focus();
  });
  host.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const box = draft;
    const page = cur;
    const err = $('.form-error', e.target);
    const fail = (m) => { err.textContent = m; err.hidden = false; };
    if (cur.links.length >= 30) return fail('A page can have up to 30 links.');
    let target;
    if (fd.get('kind') === 'page') {
      const pg = Number(fd.get('page'));
      if (!Number.isInteger(pg) || pg < 1 || pg > n) return fail(`Choose a page from 1 to ${n}.`);
      target = { page: pg };
    } else {
      let url = String(fd.get('url') || '').trim();
      if (/^[\w.-]+@[\w.-]+\.\w+$/.test(url)) url = `mailto:${url}`;
      else if (url && !/^[a-z]+:/i.test(url)) url = `https://${url}`;
      if (!/^(https?:\/\/[^\s<>"]+\.[^\s<>"]+|mailto:[^\s<>"]+)$/i.test(url) || url.length > 500) return fail('Enter a web address such as https://example.com, or an email address.');
      target = { url };
      const add = $('[type=submit]', e.target);
      add.disabled = true;
      add.textContent = 'Checking…';
      err.hidden = true;
      const verdict = (await c.checkLinks([url])).get(url);
      if (draft !== box || cur !== page) return undefined; // cancelled or moved on meanwhile
      if (c.isBlocked(verdict)) { add.disabled = false; add.textContent = 'Add link'; return fail(c.BAD_LINK); }
    }
    cur.links.push({ ...draft, ...target });
    draft = null;
    dirty = true;
    draw();
  });
  host.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('[data-pick]')) {
      if (dirty && !window.confirm('Leave this page without saving its links?')) return;
      if (dirty) { cur.links = cur.saved ? [...cur.saved] : cur.links; }
      cur = images.find((p) => p.page === Number(t.closest('[data-pick]').dataset.pick));
      cur.saved = cur.saved || [...cur.links];
      draft = null; dirty = false;
      draw();
    } else if (t.closest('[data-cancel-draft]')) {
      draft = null; draw();
    } else if (t.closest('[data-del-link]')) {
      cur.links.splice(Number(t.closest('[data-del-link]').dataset.delLink), 1);
      dirty = true; draw();
    } else if (t.closest('[data-save]')) {
      const b = t.closest('[data-save]');
      b.disabled = true;
      try {
        await c.updatePageLinks(cur.id, cur.links);
        cur.saved = [...cur.links];
        dirty = false;
        draw();
        toast(`Links on page ${cur.page} saved`);
      } catch (ex) { toast(`Could not save. ${ex.message}`); b.disabled = false; }
    }
  });
  images.forEach((p) => { p.saved = [...p.links]; });
  return null;
}

// ------------------------------------------------------------------ sales (0011_sales.sql)
const FEE_PERCENT = 5;
const sumBy = (rows) => {
  const out = {};
  rows.forEach((r) => { out[r.currency] = (out[r.currency] || 0) + r.amount - r.fee; });
  return Object.entries(out);
};

export async function sales(main) {
  setTitle('Sales');
  const user = await requireUser(main, { title: 'Sign in to sell your publications.', lede: 'Set a price, show a few pages free, and get paid through Stripe.', returnTo: '#/dashboard/sales' });
  if (!user) return null;
  const host = dashShell(main, 'sales', user);
  host.innerHTML = skel.dash('list', 'Sales');
  const c = await cloud();
  if (!c.canSell()) {
    host.innerHTML = '<div class="dash__head"><h1>Sales</h1></div><p class="notice">Selling needs the 0011_sales.sql database update and the Stripe functions. See SETUP-SUPABASE.md.</p>';
    return null;
  }
  const [status, pubs, rows] = await Promise.all([
    c.sellerStatus().catch((err) => ({ error: err.message })),
    c.myPubs().catch(() => []),
    c.listMySales().catch(() => []),
  ]);
  const ready = !!status.charges_enabled;
  // Selling comes with Pro and Team. After a move to a smaller plan, books already for sale keep
  // selling and can be made free, but prices cannot be set or changed (0022).
  const pro = hasPro(user);
  const sellable = pubs.filter((p) => p.status === 'published' && p.kind !== 'video' && (pro || p.price != null));
  const sold = pro || sellable.length > 0 || rows?.length > 0;
  const off = (p) => (!pro || !ready || p.visibility !== 'public' ? 'disabled' : '');
  const paid = (rows || []).filter((r) => r.status === 'paid');
  const totals = sumBy(paid);

  const account = status.error
    ? `<p class="notice">${esc(status.error)}</p>`
    : !status.connected
      ? `<p><strong>Get paid with Stripe.</strong> Each sale goes to your Stripe account, minus Pagewright's ${FEE_PERCENT}% and the card fee (about 2.9% + 30¢).</p>
         <button class="btn btn--primary" type="button" data-onboard>Connect Stripe</button>`
      : !ready
        ? `<p>Stripe needs a few more details before you can take payments.</p>
           <button class="btn btn--primary" type="button" data-onboard>Finish setting up Stripe</button>`
        : `<p><span class="sale-ok">${pro ? 'Ready to sell.' : 'Stripe is connected.'}</span> You keep about 92% of each sale, minus 30¢. Payouts go to your Stripe account on Stripe's schedule.</p>
           <button class="btn" type="button" data-stripe>Open Stripe dashboard</button>`;

  host.innerHTML = `
    <div class="dash__head"><h1>Sales</h1>
      <p>Sell publications with a free preview. Readers buy once and read on any device.</p></div>
    ${status.test ? '<p class="sale-test"><strong>Test mode.</strong> No real money moves. Pay with card 4242 4242 4242 4242, any future date and any CVC.</p>' : ''}
    ${pro ? '' : `<div class="upsell"><p><strong>Selling publications</strong> comes with Pro.${sellable.length ? ' Your books already for sale keep selling.' : ' Set a price, choose the free preview pages and get paid through your own Stripe account.'}</p><a class="btn btn--small" href="#/pricing">Compare plans</a></div>`}
    ${pro || status.connected ? `<section class="dash__section sale-account" aria-labelledby="h-acct"><h2 id="h-acct">Payouts</h2>${account}</section>` : ''}
    ${sold ? `<dl class="tiles">
      <div class="tile"><dt>Sales</dt><dd>${paid.length}</dd></div>
      <div class="tile"><dt>Earned after fees</dt><dd>${totals.length ? totals.map(([cur, v]) => esc(formatPrice(v, cur))).join(' + ') : formatPrice(0)}</dd></div>
    </dl>
    <section class="dash__section" aria-labelledby="h-prices"><h2 id="h-prices">Prices</h2>
      ${!ready && pro ? '<p class="meta">Connect Stripe above to set prices.</p>' : ''}
      ${sellable.length ? `<ul class="prices">${sellable.map((p) => `
        <li class="price-row" data-id="${esc(p.id)}">
          <div class="price-row__pub">${coverHtml(p)}<div><strong>${esc(p.title)}</strong>
            <span class="meta">${p.pages || 0} ${p.pages === 1 ? 'page' : 'pages'}${p.visibility !== 'public' ? `, ${p.visibility === 'password' ? 'password-protected' : esc(p.visibility)}: make it public to sell` : ''}</span>
            <span class="meta">${p.price != null ? `For sale at ${esc(formatPrice(p.price, p.currency))}` : 'Free'}</span></div></div>
          <form class="price-row__form" data-price-form>
            <label><span>Price</span><input name="price" autocomplete="off" type="number" min="1" max="500" step="0.01" inputmode="decimal" value="${p.price != null ? (p.price / 100).toFixed(2) : ''}" placeholder="Free" ${off(p)}></label>
            <label><span>Currency</span><select name="currency" ${off(p)}>${CURRENCIES.map(([v, n]) => `<option value="${v}"${v === p.currency ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
            <label><span>Free pages</span><input name="preview" autocomplete="off" type="number" min="0" max="50" value="${p.previewPages}" ${off(p)}></label>
            <div class="price-row__btns">
              <button class="btn btn--small btn--primary" type="submit" ${off(p)}>Save</button>
              ${p.price != null ? '<button class="btn btn--small" type="button" data-free>Make free</button>' : ''}
            </div>
          </form>
        </li>`).join('')}</ul>` : `<p class="meta">${pro ? 'Publish something first. Videos cannot be sold.' : 'Nothing is for sale now.'}</p>`}
    </section>
    <section class="dash__section" aria-labelledby="h-sales"><h2 id="h-sales">Recent sales</h2>
      ${rows?.length ? `<div class="cmp-scroll"><table class="dash-table">
        <thead><tr><th scope="col">Date</th><th scope="col">Publication</th><th scope="col">Price</th><th scope="col">Fee</th><th scope="col">Status</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${esc(formatDate(r.date))}</td><td><a href="#/doc/${esc(r.pubId)}">${esc(r.title)}</a></td>
          <td>${esc(formatPrice(r.amount, r.currency))}</td><td>${esc(formatPrice(r.fee, r.currency))}</td><td>${r.status === 'paid' ? 'Paid' : 'Refunded'}</td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="meta">No sales yet.</p>'}
    </section>` : ''}`;

  const busy = (btn, on, label) => { btn.disabled = on; if (label) btn.textContent = label; };
  $('[data-onboard]', host)?.addEventListener('click', async (e) => {
    busy(e.currentTarget, true, 'Opening Stripe…');
    try { await c.startOnboarding(); } catch (err) { toast(err.message); busy(e.currentTarget, false, 'Connect Stripe'); }
  });
  $('[data-stripe]', host)?.addEventListener('click', async (e) => {
    busy(e.currentTarget, true);
    try { await c.openStripeDashboard(); } catch (err) { toast(err.message); }
    busy(e.currentTarget, false);
  });
  const save = async (row, opts, btn) => {
    const p = sellable.find((x) => x.id === row.dataset.id);
    btn.disabled = true;
    try {
      await c.setPrice(p, opts);
      toast(opts.price == null ? 'Now free to read' : `Now for sale at ${formatPrice(opts.price, opts.currency)}`);
      sales(main);
    } catch (err) {
      toast(err.message || 'Could not save the price.');
      btn.disabled = false;
    }
  };
  $$('[data-price-form]', host).forEach((form) => {
    const row = form.closest('[data-id]');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = form.price.value.trim();
      const cents = raw === '' ? null : Math.round(Number(raw) * 100);
      if (cents != null && !(cents >= 100 && cents <= 50000)) { toast('Prices go from 1 to 500.'); form.price.focus(); return; }
      const preview = Math.max(0, Math.min(50, Math.floor(Number(form.preview.value) || 0)));
      save(row, { price: cents, currency: form.currency.value, previewPages: preview }, e.submitter || $('[type=submit]', form));
    });
    $('[data-free]', form)?.addEventListener('click', (e) => {
      if (!window.confirm(`Make this publication free to read for everyone?${pro ? '' : ' You will need Pro to sell it again.'}`)) return;
      save(row, { price: null, currency: form.currency.value, previewPages: Number(form.preview.value) || 3 }, e.currentTarget);
    });
  });
  return null;
}

export async function purchases(main) {
  setTitle('Purchases');
  const user = await requireUser(main, { title: 'Sign in to see your purchases.', lede: 'Publications you buy stay here, ready to read on any device.', returnTo: '#/dashboard/purchases' });
  if (!user) return null;
  const host = dashShell(main, 'purchases', user);
  host.innerHTML = skel.dash('list', 'Purchases');
  const list = await (await cloud()).listMyPurchases().catch(() => []);
  host.innerHTML = `
    <div class="dash__head"><h1>Purchases</h1><p>Publications you bought. Open them any time, on any device where you sign in.</p></div>
    ${list === null ? '<p class="notice">Purchases need the 0011_sales.sql database update.</p>'
      : list.length ? `<div class="grid">${list.map((p) => `<article class="card"><a href="#/read/${esc(p.id)}">${coverHtml(p)}<span class="kicker">${esc(p.category)}</span><h2>${esc(p.title)}</h2><p class="meta">${esc(p.publisher)}</p></a></article>`).join('')}</div>`
      : '<p class="meta">Nothing yet. Publications for sale show a price on the shelf.</p>'}`;
  return null;
}

// ------------------------------------------------------------------ branding
const HEX = /^#[0-9A-Fa-f]{6}$/;

/** Branding for Pro and Team: logo, accent colour, hiding the Pagewright mark and the back cover. */
export async function branding(main) {
  setTitle('Branding');
  const user = await requireUser(main, { title: 'Sign in to brand your publications.', lede: 'Add your logo and colours to the reader.', returnTo: '#/dashboard/branding' });
  if (!user) return null;
  const host = dashShell(main, 'branding', user);
  const c = await cloud();
  const head = '<header class="dash__head"><h1>Branding</h1><p>Your logo, colour and back cover in the reader and in embeds.</p></header>';
  const b = await c.getMyBranding().catch(() => ({ ready: false }));
  const id = planOf(user);
  if (!['pro', 'team'].includes(id)) {
    host.innerHTML = `${head}<section class="plan-box brand-lock">
      <div><p class="kicker">Pro and Team</p>
        <p class="meta">Show your own logo and accent colour in the reader, hide the Pagewright mark and finish every publication with your own back cover. You are on the ${esc(planName(user))} plan.</p></div>
      <a class="btn btn--primary" href="#/pricing">See plans</a></section>`;
    return null;
  }
  if (!b.ready) {
    host.innerHTML = `${head}<p class="notice notice--note" role="status">Branding needs the 0015 database update. Run <code>supabase/migrations/0015_branding.sql</code> in the SQL Editor, then reload this page. See SETUP-SUPABASE.md. Until then your readers see the standard Pagewright reader.</p>`;
    return null;
  }
  const custom = b.backMode === 'custom';
  host.innerHTML = `${head}
  <form class="form brand-form" novalidate>
    <fieldset>
      <legend>Logo</legend>
      <div class="brand-logo">
        <div class="brand-logo__img" data-logo-box>${b.logoUrl ? `<img src="${esc(b.logoUrl)}" alt="Your logo">` : '<span class="meta">None</span>'}</div>
        <div>
          <input id="b-logo" name="b-logo" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" class="vh">
          <label class="btn" for="b-logo">Choose image</label>
          <button class="btn" type="button" data-logo-remove ${b.logoUrl ? '' : 'hidden'}>Remove</button>
        </div>
      </div>
      <span class="hint">PNG, JPEG or WebP. A wide logo with a transparent background works best. It is resized in your browser to 512px.</span>
      <span class="field-error" data-logo-err aria-live="polite"></span>
    </fieldset>
    <fieldset>
      <legend>Accent colour</legend>
      <div class="brand-color">
        <input id="b-pick" name="b-pick" type="color" value="${HEX.test(b.color) ? b.color : '#C8321E'}" aria-label="Pick a colour">
        <label class="vh" for="b-color">Hex colour</label>
        <input id="b-color" name="b-color" type="text" maxlength="7" placeholder="#C8321E" value="${esc(b.color)}" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="b-color-err">
        <button class="btn" type="button" data-color-clear>Use Pagewright red</button>
      </div>
      <span class="hint">Used for the progress slider and active states in the reader. Pick one that reads well on a light background.</span>
      <span class="field-error" id="b-color-err" aria-live="polite"></span>
      <div class="brand-preview" aria-hidden="true"><span class="meta">Preview</span><div class="brand-preview__bar"><span data-prev></span></div></div>
    </fieldset>
    <fieldset>
      <legend>Pagewright mark</legend>
      <label class="toggle"><span>Hide the Pagewright mark<small>Removes the Pagewright name from your back cover and the link title in embeds.</small></span><input type="checkbox" id="b-hide" ${b.hideMark ? 'checked' : ''}></label>
    </fieldset>
    <fieldset class="brand-choice">
      <legend>Default back cover</legend>
      <label><input type="radio" name="back" value="pagewright" ${custom ? '' : 'checked'}><span><strong>Standard</strong><br><span class="meta">The plain Pagewright back cover.</span></span></label>
      <label><input type="radio" name="back" value="custom" ${custom ? 'checked' : ''}><span><strong>My own</strong><br><span class="meta">Your logo, a short line of text and a link.</span></span></label>
      <div class="field" data-custom ${custom ? '' : 'hidden'}>
        <label for="b-text">Short line of text (optional)</label>
        <input id="b-text" name="b-text" autocomplete="off" type="text" maxlength="120" value="${esc(b.backText)}" placeholder="Thanks for reading. Visit our shop.">
        <label for="b-url">Link (optional, https only)</label>
        <input id="b-url" name="b-url" type="url" inputmode="url" maxlength="500" value="${esc(b.backUrl)}" placeholder="https://example.com" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="b-url-err">
        <span class="field-error" id="b-url-err" aria-live="polite"></span>
        <span class="hint">Shown on the back cover of books with an odd page count of three or more, where the reader has one.</span>
      </div>
    </fieldset>
    <p class="form-error" role="alert" hidden></p>
    <div class="gate__actions"><button class="btn btn--primary" type="submit">Save branding</button></div>
  </form>`;
  const form = $('form', host);
  const err = $('.form-error', host);
  const colorEl = $('#b-color', host);
  const pick = $('#b-pick', host);
  const colorErr = $('#b-color-err', host);
  const urlEl = $('#b-url', host);
  const urlErr = $('#b-url-err', host);
  const logoErr = $('[data-logo-err]', host);
  const box = $('[data-logo-box]', host);
  const removeBtn = $('[data-logo-remove]', host);
  let logo; // undefined keep, null remove, { blob, ext } replace
  let previewUrl = '';
  const showPrev = () => { $('[data-prev]', host).style.setProperty('--brand', HEX.test(colorEl.value) ? colorEl.value : ''); $('.brand-preview__bar', host).style.setProperty('--brand', HEX.test(colorEl.value) ? colorEl.value : ''); };
  showPrev();
  const checkColor = () => {
    const v = colorEl.value.trim();
    const ok = !v || HEX.test(v);
    colorErr.textContent = ok ? '' : 'Use a colour like #1A5FB4.';
    colorEl.setAttribute('aria-invalid', String(!ok));
    return ok;
  };
  colorEl.addEventListener('input', () => { if (HEX.test(colorEl.value)) pick.value = colorEl.value.toLowerCase(); checkColor(); showPrev(); });
  pick.addEventListener('input', () => { colorEl.value = pick.value.toUpperCase(); checkColor(); showPrev(); });
  $('[data-color-clear]', host).addEventListener('click', () => { colorEl.value = ''; checkColor(); showPrev(); });
  const checkUrl = () => {
    const v = urlEl.value.trim();
    const ok = !v || /^https:\/\/[^\s<>"]+$/i.test(v);
    urlErr.textContent = ok ? '' : 'The link must start with https://';
    urlEl.setAttribute('aria-invalid', String(!ok));
    return ok;
  };
  urlEl.addEventListener('input', () => { if (urlEl.getAttribute('aria-invalid') === 'true') checkUrl(); });
  urlEl.addEventListener('change', checkUrl);
  $$('input[name="back"]', host).forEach((r) => r.addEventListener('change', () => { $('[data-custom]', host).hidden = $('input[name="back"]:checked', host).value !== 'custom'; }));
  $('#b-logo', host).addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    logoErr.textContent = '';
    try {
      const out = await makeLogo(file);
      logo = out;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(out.blob);
      box.innerHTML = `<img src="${previewUrl}" alt="Your new logo">`;
      removeBtn.hidden = false;
    } catch (ex) { logoErr.textContent = ex instanceof MediaError ? ex.message : 'Could not use that image.'; }
  });
  removeBtn.addEventListener('click', () => { logo = null; box.innerHTML = '<span class="meta">None</span>'; removeBtn.hidden = true; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const mode = $('input[name="back"]:checked', host).value;
    if (!checkColor()) { colorEl.focus(); return; }
    if (mode === 'custom' && !checkUrl()) { urlEl.focus(); return; }
    const btn = $('[type="submit"]', form);
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
      await c.saveBranding({
        color: colorEl.value.trim(),
        hideMark: $('#b-hide', host).checked,
        backMode: mode,
        backText: mode === 'custom' ? $('#b-text', host).value : '',
        backUrl: mode === 'custom' ? urlEl.value : '',
        logo,
      });
      logo = undefined;
      toast('Branding saved');
    } catch (ex) { err.textContent = ex.message || 'Could not save branding.'; err.hidden = false; }
    btn.disabled = false; btn.textContent = 'Save branding';
  });
  return () => { if (previewUrl) URL.revokeObjectURL(previewUrl); };
}
