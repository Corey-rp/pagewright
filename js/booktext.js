// The words of a book in the reader: its contents list, search, and reading as plain text.
// Cloud books keep their text in the database (0019_page_text.sql, read from the PDF when it was
// published); the bundled samples are PDFs, so theirs is read from the open file.
import { esc, $, $$ } from './ui.js';
import { getPageTexts } from './data.js';
import { pageText, splitRunTogether } from './pdftext.js';

const MAX_RESULTS = 200;
const AROUND = 60; // characters shown on each side of a match

/** Lower case without accents, plus where each character came from, so a match can be shown as written. */
function fold(s) {
  let out = '';
  const at = [];
  let i = 0;
  for (const ch of s) {
    const f = ch.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
    for (let k = 0; k < f.length; k++) at.push(i);
    out += f;
    i += ch.length;
  }
  at.push(s.length);
  return { out, at };
}

export class BookText {
  constructor(reader) {
    this.r = reader;
    this.ready = false; // true once we know the book has text
    this.textOpen = false;
  }

  async load() {
    const { r } = this;
    if (r.pdf) { this.show(); return; } // a sample
    if (!r.media?.some((m) => m.path)) return;
    try {
      const map = await getPageTexts(r.pub);
      if (r.destroyed) return;
      const flat = r.media.flatMap((m, page) => (map.get(m.path)?.headings || []).map((h) => ({ title: String(h.t || ''), depth: Number(h.d) || 0, page, children: [] })));
      // Nest by depth again; pages may have been moved or removed since the PDF was read.
      const root = [];
      const open = [];
      for (const h of flat) {
        while (open.length && open[open.length - 1].depth >= h.depth) open.pop();
        (open.length ? open[open.length - 1].children : root).push(h);
        open.push(h);
      }
      r.setupToc(root);
      if ([...map.values()].some((t) => t.hasText)) this.show();
    } catch (err) { console.warn('Could not load the text of this book', err); }
  }

  show() {
    this.ready = true;
    for (const act of ['search', 'text']) $(`[data-act="${act}"]`, this.r.root).hidden = false;
    const input = $('#pw-find', this.r.root);
    let timer;
    this.r.on(input, 'input', () => { clearTimeout(timer); timer = setTimeout(() => this.search(input.value), 160); });
    this.r.on(input, 'keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); this.search(input.value).then(() => $('.find button', this.r.root)?.focus()); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.r.closePanels(); }
    });
  }

  /** The text of every page, in order. Fetched the first time it is needed; a failed load can be tried again. */
  pages() {
    this.loading ??= (async () => {
      const { r } = this;
      if (!r.pdf) {
        const map = await getPageTexts(r.pub, true);
        return r.media.map((m) => map.get(m.path)?.body || '');
      }
      const out = [];
      for (let i = 1; i <= r.n && !r.destroyed; i++) out.push(await pageText(await r.pdf.getPage(i)).catch(() => ''));
      return splitRunTogether(out);
    })().catch((err) => { this.loading = null; throw err; });
    return this.loading;
  }

  // ---------------------------------------------------------------- search
  openSearch() {
    const input = $('#pw-find', this.r.root);
    input.focus();
    input.select();
    this.pages().catch(() => {}); // ready by the time the first word is typed
  }

  async search(text) {
    const count = $('.find-count', this.r.root);
    const list = $('.find', this.r.root);
    const run = (this.run = (this.run || 0) + 1);
    const words = fold(text).out.trim();
    if (words.length < 2) { count.textContent = words ? 'Type at least two letters.' : ''; list.innerHTML = ''; return; }
    let pages;
    try { pages = await this.pages(); } catch { if (run === this.run) { count.textContent = 'The text could not be loaded. Check your connection and try again.'; list.innerHTML = ''; } return; }
    if (this.r.destroyed || run !== this.run) return; // a newer search has started
    this.folded ??= pages.map(fold);
    const re = new RegExp(words.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'g');
    let total = 0;
    let onPages = 0;
    const items = [];
    this.folded.forEach(({ out, at }, page) => {
      const hits = [...out.matchAll(re)];
      if (!hits.length) return;
      total += hits.length;
      onPages += 1;
      if (items.length >= MAX_RESULTS) return;
      const src = pages[page];
      const a = at[hits[0].index];
      const b = Math.max(a + 1, at[hits[0].index + hits[0][0].length]);
      let from = Math.max(0, a - AROUND);
      let to = Math.min(src.length, b + AROUND);
      if (from) from = Math.min(a, src.indexOf(' ', from) + 1 || from);
      if (to < src.length) to = Math.max(b, src.lastIndexOf(' ', to));
      items.push(`<li><button type="button" data-page="${page}">
        <span class="find__page">Page ${page + 1}${hits.length > 1 ? `<span>${hits.length} matches</span>` : ''}</span>
        <span class="find__line">${from ? '…' : ''}${esc(src.slice(from, a))}<mark>${esc(src.slice(a, b))}</mark>${esc(src.slice(b, to))}${to < src.length ? '…' : ''}</span></button></li>`);
    });
    list.innerHTML = items.join('');
    const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
    count.textContent = total ? `${n(total, 'match', 'matches')} on ${n(onPages, 'page', 'pages')}` : 'No matches. Words inside pictures cannot be found.';
  }

  // ---------------------------------------------------------------- reading as text
  /** Opens or closes the text view. Returns true when that changed anything. `page` is where to go when closing. */
  toggleText(force, page = null) {
    const open = force ?? !this.textOpen;
    if (open === this.textOpen) return false;
    const { r } = this;
    const el = r.els.text;
    const btn = $('[data-act="text"]', r.root);
    const at = page ?? this.topPage();
    this.textOpen = open;
    btn.setAttribute('aria-pressed', String(open));
    el.hidden = !open;
    // What the text covers must not be reachable with the Tab key behind it.
    $$('.reader-stage, .reader-bottom', r.root).forEach((x) => { x.inert = open; });
    if (open) r.pins?.stopPlacing();
    // These act on the pages, which are hidden now.
    $$('[data-act="pins"], [data-act="pin-add"], [data-act="mode"]', r.root).forEach((x) => { x.disabled = open; });
    if (open) { el.focus({ preventScroll: true }); this.draw(); return true; }
    if (at !== null) r.goTo(at);
    (btn.checkVisibility?.() === false ? $('[data-act="more"]', r.root) : btn).focus();
    return true;
  }

  async draw() {
    const { r } = this;
    const el = r.els.text;
    if (el.childElementCount && !el.querySelector('[data-failed]')) { this.follow(r.current); return; }
    el.innerHTML = '<p class="reader-text__note" role="status">Loading the text…</p>';
    let pages;
    try { pages = await this.pages(); } catch {
      if (!r.destroyed) el.innerHTML = '<p class="reader-text__note" role="status" data-failed>The text could not be loaded. Check your connection, close this view and open it again.</p>';
      return;
    }
    if (r.destroyed) return;
    const other = { video: 'This page is a video.', embed: 'This page is a post or player from another site.', paywall: 'The rest of this publication is for sale.' };
    const see = (i, label) => `<button class="text-link" type="button" data-act="text-page" data-page="${i}">${label}</button>`;
    el.innerHTML = `<div class="reader-text__col">
      <p class="reader-text__note">The words of this book, without its pictures and layout. <button class="text-link" type="button" data-act="text">Back to the pages</button></p>
      ${pages.map((t, i) => {
        const kind = r.media?.[i]?.type;
        return `<section data-text-page="${i}"><h2>${kind === 'paywall' ? 'Keep reading' : `Page ${i + 1}`}</h2>
        ${t ? t.split(/\n{2,}/).map((p) => `<p>${esc(p)}</p>`).join('') : `<p class="reader-text__none">${other[kind] || 'There is no text on this page.'} ${see(i, 'See the page')}</p>`}</section>`;
      }).join('')}</div>`;
    this.follow(r.current);
  }

  /** Brings a page into view in the text, when the text is open. */
  follow(page) {
    if (!this.textOpen) return;
    const s = $(`[data-text-page="${page}"]`, this.r.els.text);
    if (s) this.r.els.text.scrollTop = page ? s.offsetTop - 16 : 0;
  }

  topPage() {
    const el = this.r.els.text;
    if (!this.textOpen || !$('[data-text-page]', el)) return null;
    const list = $$('[data-text-page]', el);
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2 && el.scrollTop > 0) return list.length - 1;
    const s = list.filter((x) => x.offsetTop <= el.scrollTop + el.clientHeight / 3).pop() || list[0];
    return Number(s.dataset.textPage);
  }

  destroy() { this.run = Infinity; }
}
