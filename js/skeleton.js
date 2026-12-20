// Still outlines of the pages that are loading. Each function returns an HTML string: one
// aria-hidden .skel block built from the real layout classes (so grid, ratios and breakpoints
// match), plus one polite "Loading…" status for screen readers. No links or buttons in here.
// The fade-in delay and the sheen are CSS only (see "skeletons" in css/styles.css).

const bar = (w, h = '.85rem', mt = '0') => `<i class="sk" style="width:${w};height:${h};margin-top:${mt}"></i>`;
const wrap = (cls, inner) => `<div class="${cls} skel" aria-hidden="true">${inner}</div><p class="vh skel-status" role="status">Loading…</p>`;

const cardItem = () => `<div class="card"><div class="cover sk"></div>${bar('38%', '.7rem', '16px')}${bar('82%', '1.2rem', '8px')}${bar('52%', '.8rem', '8px')}</div>`;
const cardItems = (n) => Array.from({ length: n }, cardItem).join('');

export const cards = (n = 8) => wrap('grid', cardItems(n));

/** Filter chips with typical labels (transparent), so the real ones take the same rows. */
export const chips = () => ['All', 'Other', 'Art & Design', 'Magazine', 'Travel', 'Food', 'Catalogue']
  .map((t) => `<span class="chip sk" aria-hidden="true">${t.replace('&', '&amp;')}</span>`).join('');

export const shelf = () => wrap('shelf', [0, 1, 2].map(() => `<div class="shelf__item"><div class="shelf__book"><div class="cover sk"></div></div>${bar('34%', '.7rem', '18px')}${bar('80%', '1.4rem', '10px')}${bar('50%', '.8rem', '8px')}</div>`).join(''));

export const docPage = () => wrap('wrap doc', `
  <div class="doc__cover"><div class="cover sk"></div></div>
  <div>${bar('22%', '.75rem')}${bar('88%', 'clamp(2rem,4vw,3rem)', '16px')}${bar('60%', 'clamp(2rem,4vw,3rem)', '10px')}${bar('46%', '.9rem', '20px')}
    ${bar('100%', '4.5rem', '28px')}${bar('100%', '1rem', '24px')}${bar('92%', '1rem', '10px')}${bar('70%', '1rem', '10px')}${bar('11rem', '2.75rem', '28px')}</div>`);

export const profilePage = () => wrap('wrap', `
  <header class="page-head profile-head"><span class="avatar avatar--large sk"></span>
    <div>${bar('6rem', '.75rem')}${bar('16rem', '2.6rem', '12px')}${bar('7rem', '.9rem', '12px')}</div></header>
  <div class="grid">${cardItems(6)}</div>`);

export const rows = (n = 3) => wrap('', Array.from({ length: n }, () => `
  <div class="mine__item"><div class="cover sk"></div>
    <div>${bar('20%', '.7rem')}${bar('60%', '1.4rem', '10px')}${bar('40%', '.85rem', '10px')}${bar('9rem', '2.25rem', '18px')}</div></div>`).join(''));

/** Dashboard body. `title` (when the page already knows it) stays real, outside the skeleton. */
export function dash(kind = 'form', title = '') {
  const head = title ? `<header class="dash__head"><h1>${title}</h1></header>` : '';
  const headBar = title ? '' : `<div class="dash__head">${bar('14rem', 'clamp(2rem,4vw,2.8rem)')}${bar('min(30rem,90%)', '1rem', '12px')}</div>`;
  const body = kind === 'stats'
    ? `<div class="skel-tiles">${[0, 1, 2].map(() => `<div class="sk skel-tile"></div>`).join('')}</div>${bar('100%', '14rem', '24px')}`
    : kind === 'list'
      ? Array.from({ length: 5 }, () => `<div class="skel-row">${bar('2.5rem', '2.5rem')}<div>${bar('50%', '1rem')}${bar('30%', '.8rem', '8px')}</div></div>`).join('')
      : `${bar('100%', '4rem')}${bar('100%', '4rem', '14px')}${bar('100%', '4rem', '14px')}`;
  return `${head}${wrap('', headBar + body)}`;
}

export const comments = () => wrap('', `${bar('9rem', '1.4rem')}${bar('100%', '3.5rem', '18px')}${bar('100%', '3.5rem', '12px')}`);

export const readerPage = () => wrap('skel--reader', `
  <div class="skel-reader__bar">${bar('28px', '28px')}${bar('min(16rem,50%)', '1rem')}</div>
  <div class="skel-reader__stage"><div class="sk"></div></div>`);

/** Removes every skeleton (and its status) under root. Safe to call when there is none. */
export function clear(root) {
  root?.querySelectorAll?.('.skel, .skel-status').forEach((n) => n.remove());
}

/** Plays the one-time content fade on el. Only call it for the first skeleton-to-content swap. */
export function handoff(el) {
  if (!el) return;
  el.classList.remove('handoff');
  void el.offsetWidth;
  el.classList.add('handoff');
}
