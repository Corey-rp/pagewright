// Clickable areas on image pages (0010_page_links.sql). Each area is a box measured on the page
// image (x, y, w, h from 0 to 1), like pinned comments, so it stays in place at any size, zoom or
// reading mode. An area opens a web address (after the notice in leave.js), an email, or another page.
import { esc } from './ui.js';
import { openLink, isWebLink } from './leave.js';

// Presses on a link must not reach page-flip, or a click would also turn the page.
const STOP = ['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend', 'dblclick'];
const pct = (v) => `${(Math.min(1, Math.max(0, Number(v) || 0)) * 100).toFixed(3)}%`;
const SAFE_URL = /^(https?:\/\/|mailto:)/i;

export const linkLabel = (a) => (a.page ? `Go to page ${a.page}` : String(a.url || '').replace(/^mailto:/i, 'Email ').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''));

export class PageLinks {
  constructor(reader) {
    this.r = reader;
  }

  get any() { return !!this.r.media?.some((m) => m.links?.length); }

  /** Draws the link layers for both reading modes. Safe to call again after a mode change. */
  render() {
    if (!this.any) return;
    for (const vertical of [false, true]) {
      const els = vertical ? this.r.vEls : this.r.pageEls;
      if (!els) continue;
      els.forEach((pageEl, i) => {
        const m = this.r.media[i];
        if (m?.type !== 'image' || !m.links?.length) return;
        const host = vertical ? pageEl : pageEl.firstElementChild;
        if (!host || host.querySelector(':scope > .link-layer')) return;
        const L = document.createElement('div');
        L.className = 'link-layer';
        // Same letterboxing as the pin layer: the image sits inside a page of the book's shape.
        const ma = m.width && m.height ? m.width / m.height : this.r.aspect;
        const ha = vertical ? ma : this.r.aspect;
        let w = 100; let h = 100;
        if (ma > ha) h = (ha / ma) * 100; else w = (ma / ha) * 100;
        Object.assign(L.style, { width: `${w}%`, height: `${h}%`, left: `${(100 - w) / 2}%`, top: `${(100 - h) / 2}%` });
        L.innerHTML = m.links.map((a, k) => {
          const style = `left:${pct(a.x)};top:${pct(a.y)};width:${pct(a.w)};height:${pct(a.h)}`;
          const label = esc(linkLabel(a));
          if (a.page) return `<button class="page-link" type="button" data-goto="${Number(a.page)}" style="${style}" aria-label="${label}" title="${label}"></button>`;
          if (!SAFE_URL.test(a.url || '')) return '';
          if (isWebLink(a.url)) return `<button class="page-link" type="button" data-web data-k="${k}" style="${style}" aria-haspopup="dialog" aria-label="${label} (another website)" title="${label}"></button>`;
          return `<a class="page-link" href="${esc(a.url)}" target="_blank" rel="noopener nofollow ugc" data-k="${k}" style="${style}" aria-label="${label}" title="${label}"></a>`;
        }).join('');
        for (const t of STOP) L.addEventListener(t, (e) => { if (e.target.closest('.page-link')) e.stopPropagation(); }, { passive: true });
        L.addEventListener('click', (e) => {
          const link = e.target.closest('.page-link');
          if (!link) return;
          e.stopPropagation();
          if ('web' in link.dataset) {
            const { url } = m.links[Number(link.dataset.k)];
            openLink(url, { pub: this.r.pub.id, onOpen: () => this.r.reads?.clicked(i + 1, url) });
          }
          if (link.dataset.goto) { e.preventDefault(); this.r.goTo(Math.min(this.r.n, Math.max(1, Number(link.dataset.goto))) - 1, true); }
        });
        // Opened links are counted for the publisher (0021): email links here, web links when the
        // reader goes on from the notice in leave.js.
        const count = (e) => { const a = e.target.closest('a.page-link'); if (a) this.r.reads?.clicked(i + 1, m.links[Number(a.dataset.k)]?.url); };
        L.addEventListener('click', count);
        L.addEventListener('auxclick', (e) => { if (e.button === 1) count(e); });
        host.append(L);
        pageEl.setAttribute('role', 'group');
      });
    }
  }
}
