// Accessibility settings: one popover panel, opened from the header, the reader bar or the footer.
// Settings live in localStorage ("pw:a11y") and map to data attributes on <html>; index.html
// applies them before first paint with a tiny inline script that reads the same key.
import { icon } from './ui.js';

const KEY = 'pw:a11y';
const DEFAULTS = { text: 'normal', contrast: false, motion: false, links: false, font: false };
const SIZES = ['normal', 'lg', 'xl'];
const root = document.documentElement;

function read() {
  const s = { ...DEFAULTS };
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (v && typeof v === 'object') {
      if (SIZES.includes(v.text)) s.text = v.text;
      for (const k of ['contrast', 'motion', 'links', 'font']) if (v[k] === true) s[k] = true;
    }
  } catch { /* unreadable or blocked storage: use defaults */ }
  return s;
}

function save(s) {
  try {
    const same = JSON.stringify(s) === JSON.stringify(DEFAULTS);
    if (same) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(s));
  } catch { /* storage blocked: the setting still applies for this visit */ }
}

function apply(s) {
  const set = (name, on, value) => { if (on) root.dataset[name] = value; else delete root.dataset[name]; };
  set('text', s.text !== 'normal', s.text);
  set('contrast', s.contrast, 'more');
  set('motion', s.motion, 'reduce');
  set('links', s.links, 'underline');
  set('font', s.font, 'plain');
  window.dispatchEvent(new Event('pw:a11y'));
}

let state = read();
apply(state);

const SWITCHES = [
  ['contrast', 'Higher contrast', ''],
  ['motion', 'Reduce motion', 'Open books change the next time you open them'],
  ['links', 'Underline links', ''],
  ['font', 'Plain font', 'Swaps the serif headings for a simple sans'],
];
const SIZE_LABELS = [['normal', 'Normal'], ['lg', 'Large'], ['xl', 'Larger']];

const panel = document.createElement('div');
panel.id = 'pw-a11y';
panel.className = 'a11y-panel';
panel.setAttribute('popover', 'auto');
panel.setAttribute('role', 'dialog');
panel.setAttribute('aria-labelledby', 'pw-a11y-title');
panel.innerHTML = `
  <div class="a11y-panel__head">
    <h2 id="pw-a11y-title">Accessibility</h2>
    <button class="icon-btn a11y-panel__close" type="button" aria-label="Close accessibility settings" title="Close">${icon('close')}</button>
  </div>
  <fieldset class="a11y-panel__size">
    <legend>Text size</legend>
    <div class="gifm__seg a11y-seg">
      ${SIZE_LABELS.map(([v, l]) => `<label><input type="radio" name="pw-a11y-text" value="${v}"><span>${l}</span></label>`).join('')}
    </div>
  </fieldset>
  <div class="a11y-panel__list">
    ${SWITCHES.map(([k, l, hint]) => `<label class="toggle"><span>${l}${hint ? `<small>${hint}</small>` : ''}</span><input type="checkbox" role="switch" data-k="${k}"></label>`).join('')}
  </div>
  <div class="a11y-panel__foot">
    <button class="btn btn--small" type="button" data-reset>Reset to defaults</button>
    <p class="a11y-panel__msg" role="status" aria-live="polite"></p>
  </div>`;
// Browsers without the Popover API keep the saved settings but not the menu (its buttons are hidden in css).
const hasPopover = 'popover' in HTMLElement.prototype;
if (hasPopover) document.body.append(panel);

const msg = panel.querySelector('.a11y-panel__msg');

function sync() {
  panel.querySelectorAll('input[name="pw-a11y-text"]').forEach((i) => { i.checked = i.value === state.text; });
  panel.querySelectorAll('input[data-k]').forEach((i) => { i.checked = !!state[i.dataset.k]; });
}
sync();

function change(patch) {
  state = { ...state, ...patch };
  apply(state);
  save(state);
  msg.textContent = '';
}

panel.addEventListener('change', (e) => {
  const t = e.target;
  if (t.name === 'pw-a11y-text') change({ text: t.value });
  else if (t.dataset.k) change({ [t.dataset.k]: t.checked });
});
panel.querySelector('[data-reset]').addEventListener('click', () => {
  state = { ...DEFAULTS };
  apply(state);
  save(state);
  sync();
  msg.textContent = '';
  requestAnimationFrame(() => { msg.textContent = 'Settings reset to defaults'; });
});
panel.querySelector('.a11y-panel__close').addEventListener('click', () => panel.hidePopover());

// Keys inside the panel never reach the reader's window shortcuts (arrows, Home, End turn pages).
// Escape closes only the panel.
panel.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    if (panel.matches(':popover-open')) panel.hidePopover();
    return;
  }
  e.stopPropagation();
});

// ------------------------------------------------------------------ openers and placement
const openers = () => [...document.querySelectorAll('[popovertarget="pw-a11y"]')];
let opener = null;
let lastPointerOpener = null;
document.addEventListener('pointerdown', (e) => { lastPointerOpener = e.target.closest?.('[popovertarget="pw-a11y"]') || null; }, true);

function place(from) {
  const M = 12, GAP = 8;
  const r = from.getBoundingClientRect();
  const rem = parseFloat(getComputedStyle(root).fontSize) || 16;
  const w = Math.min(21 * rem, innerWidth - 2 * M);
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const left = Math.max(M, Math.min(cx - w / 2, innerWidth - w - M));
  const below = innerHeight - r.bottom - GAP - M;
  const above = r.top - GAP - M;
  const want = Math.min(26 * rem, 520);
  const prefUp = from.dataset.a11yDir === 'up';
  let up = prefUp ? above >= Math.min(want, below) || above >= below : !(below >= want || below >= above);
  if (prefUp && above < 200 && below > above) up = false;
  const s = panel.style;
  s.width = `${w}px`;
  s.left = `${left}px`;
  s.maxHeight = `${Math.max(160, up ? above : below)}px`;
  s.setProperty('--ox', `${cx - left}px`);
  if (up) {
    s.top = 'auto';
    s.bottom = `${innerHeight - r.top + GAP}px`;
    s.setProperty('--oy', `calc(100% + ${cy - (r.top - GAP)}px)`);
  } else {
    s.bottom = 'auto';
    s.top = `${r.bottom + GAP}px`;
    s.setProperty('--oy', `${cy - (r.bottom + GAP)}px`);
  }
}

panel.addEventListener('beforetoggle', (e) => {
  if (e.newState !== 'open') return;
  opener = e.source || lastPointerOpener || (document.activeElement?.matches?.('[popovertarget="pw-a11y"]') ? document.activeElement : null) || openers().find((b) => b.offsetParent) || null;
  if (opener) place(opener);
});

panel.addEventListener('toggle', (e) => {
  const open = e.newState === 'open';
  openers().forEach((b) => b.setAttribute('aria-expanded', String(open && b === opener)));
  if (open) {
    msg.textContent = '';
    (panel.querySelector('input[name="pw-a11y-text"]:checked') || panel.querySelector('input'))?.focus();
  } else {
    const a = document.activeElement;
    if (opener && opener.isConnected && (!a || a === document.body || panel.contains(a))) opener.focus({ preventScroll: true });
    opener = null;
  }
});

const close = () => { if (hasPopover && panel.matches(':popover-open')) panel.hidePopover(); };
window.addEventListener('hashchange', close);
// In full screen only the full-screen element takes clicks, so the panel moves inside it, and back
// to <body> afterwards (also when the reader was removed while in full screen).
const rehome = () => {
  const host = document.fullscreenElement || document.webkitFullscreenElement || document.body;
  if (!hasPopover || panel.parentNode === host) return;
  close();
  host.append(panel);
};
document.addEventListener('fullscreenchange', rehome);
document.addEventListener('webkitfullscreenchange', rehome);
let lastW = innerWidth;
window.addEventListener('resize', () => {
  if (!hasPopover) return;
  // Phone browsers resize when the address bar hides; only a real width change closes the panel.
  if (innerWidth !== lastW || !panel.matches(':popover-open')) { lastW = innerWidth; close(); }
  else if (opener?.isConnected) place(opener);
});
