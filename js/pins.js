// Comments pinned to a spot on a page, shown inside the reader.
//
// A pin is an ordinary comment with x and y (0 to 1) measured on the page image, so it stays on
// the same spot at any size, zoom level or reading mode. Markers live in a .pin-layer that is
// sized to the image inside each page (images are letterboxed in the flipbook), and they move
// with the page while it turns. Only image pages take pins: video and link pages have their own
// controls under the pointer.
//
// "Pin a comment" switches the reader into placing mode: a press on a page is kept away from
// page-flip (capture phase), and the click drops a draft pin with a small form next to it.
import { esc, icon, timeAgo, toast, $, $$ } from './ui.js';
import { cloud } from './data.js';

const MAX = 1000;
const RETURN_KEY = 'pw:return'; // same key as rememberReturn() in views.js
// Presses on a marker must not reach page-flip, or a click would turn the page.
const STOP = ['pointerdown', 'mousedown', 'touchstart', 'pointerup', 'mouseup', 'touchend', 'dblclick'];

const initial = (name) => esc(String(name || '?').trim().charAt(0).toUpperCase() || '?');
const pct = (v) => `${(Math.min(1, Math.max(0, Number(v) || 0)) * 100).toFixed(3)}%`;

export class Pins {
  constructor(reader, focusId = null) {
    this.r = reader;
    this.focusId = focusId;
    this.items = [];
    this.visible = true;
    this.placing = false;
    this.ready = false;
    this.anchor = null; // the marker the popover points at
    this.draft = null; // { i, x, y, el } while writing a new pin

    const r = reader;
    this.pop = document.createElement('div');
    this.pop.className = 'pin-pop';
    this.pop.hidden = true;
    this.pop.setAttribute('role', 'dialog');
    this.pop.setAttribute('aria-label', 'Pinned comment');
    r.root.append(this.pop);

    this.hint = document.createElement('div');
    this.hint.className = 'pin-hint';
    this.hint.hidden = true;
    this.hint.innerHTML = '<span>Tap or click a spot on a page to pin your comment.</span> <button class="text-link" type="button" data-pin-cancel>Cancel</button>';
    r.els.stage.append(this.hint);

    // Placing mode: keep the press from page-flip and the pan shield, then drop the pin on click.
    const grab = (e) => {
      if (!this.placing) return;
      const pt = e.touches?.[0] || e;
      if (this.hit(pt.clientX, pt.clientY)) e.stopPropagation();
    };
    for (const t of ['pointerdown', 'mousedown', 'touchstart']) r.on(r.els.stage, t, grab, { capture: true, passive: true });
    r.on(r.els.stage, 'click', (e) => {
      if (!this.placing) return;
      const h = this.hit(e.clientX, e.clientY);
      if (!h) return;
      e.stopPropagation();
      e.preventDefault();
      this.place(h, e.clientX, e.clientY);
    }, { capture: true });

    // While zoomed, the pan shield covers the pages: a tap that did not drag opens the pin under it.
    let down = null;
    r.on(r.els.shield, 'pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    r.on(r.els.shield, 'pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) { down = null; return; }
      down = null;
      const pin = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.classList?.contains('pin') && el.dataset.pin);
      if (pin && this.visible) this.open(pin.dataset.pin, pin);
    });

    r.on(this.hint, 'click', (e) => { if (e.target.closest('[data-pin-cancel]')) this.stopPlacing(true); });
    r.on(this.pop, 'click', (e) => this.onPopClick(e));
    r.on(this.pop, 'submit', (e) => { e.preventDefault(); this.submit(); });
    r.on(this.pop, 'keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(true); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.submit(); }
    });
    r.on(this.pop, 'input', () => this.syncForm());
    let raf = 0;
    const follow = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => this.reposition()); };
    r.on(r.els.vscroll, 'scroll', follow, { passive: true });
    r.on(window, 'resize', follow);
  }

  get user() { return this.r.user; }
  get pub() { return this.r.pub; }
  get isOwner() { return !!this.user && this.user.id === this.pub.owner; }
  get vertical() { return this.r.mode === 'vertical'; }
  get btnShow() { return $('[data-act="pins"]', this.r.root); }
  get btnAdd() { return $('[data-act="pin-add"]', this.r.root); }

  async load() {
    let data;
    try {
      this.api = await cloud();
      if (!this.api) return;
      data = await this.api.getComments(this.pub.id);
    } catch (err) {
      console.warn('Pinned comments could not be loaded', err);
      return;
    }
    if (!data || this.r.destroyed) return;
    this.canPin = this.api.canPin();
    this.allowed = data.allowed;
    this.items = data.items.filter((c) => c.page && c.x !== null && c.y !== null);
    this.ready = true;
    this.updateButtons();
    this.render();
    if (this.focusId) this.focus(this.focusId);
  }

  destroy() {
    this.pop.remove();
    this.hint.remove();
  }

  hasImagePages() { return !!this.r.media?.some((m) => m.type === 'image'); }

  updateButtons() {
    const show = this.btnShow;
    const add = this.btnAdd;
    const n = this.items.length;
    if (show) {
      show.hidden = !n;
      const label = `${this.visible ? 'Hide' : 'Show'} pinned comments (${n})`;
      show.setAttribute('aria-label', label);
      show.title = label;
      show.setAttribute('aria-pressed', String(this.visible));
      show.innerHTML = `${icon('chat')}<span class="pin-count" aria-hidden="true">${n}</span>`;
    }
    if (add) add.hidden = !(this.canPin && this.allowed && this.hasImagePages());
  }

  // ------------------------------------------------------------ layers and markers
  host(i, vertical = this.vertical) {
    return vertical ? this.r.vEls?.[i] : this.r.pageEls?.[i]?.firstElementChild;
  }

  /** The layer over the page image of page i, created on first use. */
  layer(i, vertical = this.vertical) {
    const host = this.host(i, vertical);
    if (!host || this.r.media?.[i]?.type !== 'image') return null;
    let L = host.querySelector(':scope > .pin-layer');
    if (L) return L;
    L = document.createElement('div');
    L.className = 'pin-layer';
    // The flipbook letterboxes each image inside a page of the book's shape; vertical pages
    // already have the image's own shape.
    const m = this.r.media[i];
    const ma = m.width && m.height ? m.width / m.height : this.r.aspect;
    const ha = vertical ? ma : this.r.aspect;
    let w = 100;
    let h = 100;
    if (ma > ha) h = (ha / ma) * 100; else w = (ma / ha) * 100;
    Object.assign(L.style, { width: `${w}%`, height: `${h}%`, left: `${(100 - w) / 2}%`, top: `${(100 - h) / 2}%` });
    for (const t of STOP) {
      L.addEventListener(t, (e) => { if (e.target.closest('.pin')) e.stopPropagation(); }, { passive: true });
    }
    L.addEventListener('click', (e) => {
      const pin = e.target.closest('.pin[data-pin]');
      if (!pin) return;
      e.stopPropagation();
      if (this.anchor === pin && !this.pop.hidden) this.close(); else this.open(pin.dataset.pin, pin);
    });
    host.append(L);
    return L;
  }

  render() {
    if (!this.ready || !this.r.media) return;
    for (const vertical of [false, true]) {
      const els = vertical ? this.r.vEls : this.r.pageEls;
      if (!els) continue;
      els.forEach((pageEl, i) => {
        if (this.r.media[i]?.type !== 'image') return;
        const mine = this.items.filter((c) => c.page === i + 1);
        const existing = this.host(i, vertical)?.querySelector(':scope > .pin-layer');
        if (!mine.length && !existing) return;
        const L = this.layer(i, vertical);
        L.innerHTML = mine.map((c) => `<button class="pin" type="button" data-pin="${esc(c.id)}" style="left:${pct(c.x)};top:${pct(c.y)}" aria-label="Comment by ${esc(c.name)}: ${esc(c.body.slice(0, 90))}">${initial(c.name)}</button>`).join('');
        // A page with pins holds buttons, so it is a group rather than a plain image.
        pageEl.setAttribute('role', mine.length ? 'group' : 'img');
      });
    }
    if (this.draft) this.draft.el = this.drawDraft();
    if (this.anchor?.dataset.pin) {
      this.anchor = $(`.pin[data-pin="${CSS.escape(this.anchor.dataset.pin)}"]`, this.host(this.pinPage(this.anchor.dataset.pin) - 1) || this.r.root) || null;
      this.anchor?.classList.add('is-active');
    }
  }

  pinPage(id) { return this.items.find((c) => c.id === id)?.page || 0; }

  drawDraft() {
    const d = this.draft;
    const L = this.layer(d.i);
    if (!L) return null;
    let el = $('.pin--draft', L);
    if (!el) {
      el = document.createElement('span');
      el.className = 'pin pin--draft';
      el.setAttribute('aria-hidden', 'true');
      el.innerHTML = icon('pin');
      L.append(el);
    }
    el.style.left = pct(d.x);
    el.style.top = pct(d.y);
    return el;
  }

  setVisible(on) {
    this.visible = on;
    this.r.root.classList.toggle('pins-off', !on);
    if (!on) this.close();
    this.updateButtons();
  }

  // ------------------------------------------------------------ placing
  startPlacing() {
    if (!this.user) {
      this.showPop(this.btnAdd.getBoundingClientRect(), `
        <p class="pin-pop__body">Sign in to pin a comment to a spot on a page.</p>
        <p class="pin-pop__actions"><a class="btn btn--primary" href="#/signin" data-pin-signin>Sign in</a>
        <button class="text-link" type="button" data-pin-close>Not now</button></p>`, null);
      return;
    }
    this.close(true);
    if (!this.visible) this.setVisible(true);
    this.placing = true;
    this.r.root.classList.add('is-placing');
    this.hint.hidden = false;
    this.btnAdd?.setAttribute('aria-pressed', 'true');
  }

  stopPlacing(refocus = false) {
    if (!this.placing) return;
    this.placing = false;
    this.r.root.classList.remove('is-placing');
    this.hint.hidden = true;
    this.btnAdd?.setAttribute('aria-pressed', 'false');
    if (refocus) this.btnAdd?.focus({ preventScroll: true });
  }

  /** The visible image page under a screen point, with its layer box. */
  hit(x, y) {
    let pages;
    if (this.vertical) pages = [this.r.current - 1, this.r.current, this.r.current + 1];
    else pages = this.r.spread(this.r.current);
    for (const i of pages) {
      if (i === null || i < 0 || i >= this.r.n) continue;
      const L = this.layer(i);
      if (!L) continue;
      const rect = L.getBoundingClientRect();
      if (rect.width && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return { i, rect };
    }
    return null;
  }

  place({ i, rect }, cx, cy) {
    this.stopPlacing();
    this.draft = { i, x: (cx - rect.left) / rect.width, y: (cy - rect.top) / rect.height, el: null };
    this.draft.el = this.drawDraft();
    this.showPop(this.draft.el.getBoundingClientRect(), `
      <form class="pin-form" novalidate>
        <p class="pin-pop__title">Pin a comment on page ${i + 1}</p>
        <label class="vh" for="pin-body">Your comment</label>
        <textarea id="pin-body" name="body" rows="3" maxlength="${MAX}" placeholder="What stands out here?" required></textarea>
        <p class="link-error" role="alert" hidden></p>
        <div class="pin-pop__actions">
          <span class="meta" data-left aria-live="polite"></span>
          <button class="text-link" type="button" data-pin-close>Cancel</button>
          <button class="btn btn--primary" type="submit" disabled>Post</button>
        </div>
      </form>`, this.draft.el);
    $('textarea', this.pop).focus({ preventScroll: true });
  }

  syncForm() {
    const ta = $('textarea', this.pop);
    if (!ta) return;
    const n = ta.value.trim().length;
    $('button[type=submit]', this.pop).disabled = !n || n > MAX;
    $('[data-left]', this.pop).textContent = n > MAX - 150 ? `${MAX - n} left` : '';
  }

  async submit() {
    const d = this.draft;
    const ta = $('textarea', this.pop);
    const btn = $('button[type=submit]', this.pop);
    if (!d || !ta || btn.disabled) return;
    const err = $('.link-error', this.pop);
    btn.disabled = true;
    err.hidden = true;
    try {
      const c = await this.api.addComment(this.pub.id, ta.value, d.i + 1, { x: d.x, y: d.y });
      if (this.r.destroyed) return;
      this.draft?.el?.remove();
      this.draft = null;
      this.items.push(c);
      this.render();
      this.updateButtons();
      toast('Comment pinned');
      const pin = $(`.pin[data-pin="${CSS.escape(c.id)}"]`, this.host(c.page - 1));
      if (pin) this.open(c.id, pin); else this.close();
    } catch (ex) {
      err.textContent = ex.message || 'Could not post your comment.';
      err.hidden = false;
      btn.disabled = false;
    }
  }

  // ------------------------------------------------------------ popover
  open(id, pinEl) {
    const c = this.items.find((x) => x.id === id);
    if (!c) return;
    this.clearDraft();
    const mine = !!this.user && c.author === this.user.id;
    const who = c.handle ? `<a href="#/u/${esc(c.handle)}">${esc(c.name)}</a>` : esc(c.name);
    this.showPop(pinEl.getBoundingClientRect(), `
      <div class="pin-pop__head">
        <span class="avatar avatar--sm" aria-hidden="true">${initial(c.name)}</span>
        <p><strong>${who}</strong>${c.author === this.pub.owner ? ' <span class="comment__badge">Publisher</span>' : ''}
          <time datetime="${esc(c.date)}" title="${esc(new Date(c.date).toLocaleString())}">${esc(timeAgo(c.date))}</time></p>
        <button class="icon-btn pin-pop__x" type="button" data-pin-close aria-label="Close">${icon('close')}</button>
      </div>
      <p class="pin-pop__body">${esc(c.body)}</p>
      ${mine || this.isOwner ? `<p class="pin-pop__actions"><button class="text-link" type="button" data-pin-del="${esc(c.id)}">${mine ? 'Delete' : 'Remove'}</button></p>` : ''}`, pinEl);
    $('[data-pin-close]', this.pop)?.focus({ preventScroll: true });
  }

  showPop(rect, html, anchorEl) {
    $$('.pin.is-active', this.r.root).forEach((p) => p.classList.remove('is-active'));
    this.anchor = anchorEl;
    anchorEl?.classList.add('is-active');
    this.pop.innerHTML = html;
    this.pop.hidden = false;
    this.position(rect);
  }

  /** Puts the popover beside a point, kept inside the window. */
  position(rect) {
    const p = this.pop;
    const w = p.offsetWidth;
    const h = p.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.right + 12;
    if (left + w > vw - 8) left = rect.left - w - 12;
    let top = rect.top + rect.height / 2 - 28;
    if (left < 8) { // no room either side (phones): centre it below or above the point
      left = Math.min(Math.max(8, rect.left + rect.width / 2 - w / 2), vw - w - 8);
      top = rect.bottom + 12;
      if (top + h > vh - 8) top = rect.top - h - 12;
    }
    top = Math.min(Math.max(8, top), Math.max(8, vh - h - 8));
    p.style.left = `${Math.round(left)}px`;
    p.style.top = `${Math.round(top)}px`;
  }

  /** Keeps the popover next to its pin while pages scroll, pan, zoom or resize. */
  reposition() {
    if (this.pop.hidden || !this.anchor) return;
    const rect = this.anchor.getBoundingClientRect();
    const off = !rect.width || rect.bottom < 0 || rect.top > window.innerHeight;
    this.pop.style.visibility = off ? 'hidden' : '';
    if (!off) this.position(rect);
  }

  clearDraft() {
    this.draft?.el?.remove();
    this.draft = null;
  }

  close(refocus = false) {
    if (this.pop.hidden && !this.draft) {
      $$('.pin.is-active', this.r.root).forEach((p) => p.classList.remove('is-active'));
      return false;
    }
    const back = this.anchor;
    this.clearDraft();
    $$('.pin.is-active', this.r.root).forEach((p) => p.classList.remove('is-active'));
    this.pop.hidden = true;
    this.pop.style.visibility = '';
    this.pop.innerHTML = '';
    this.anchor = null;
    if (refocus) (back?.isConnected ? back : this.btnAdd)?.focus({ preventScroll: true });
    return true;
  }

  async onPopClick(e) {
    if (e.target.closest('[data-pin-close]')) { this.close(true); return; }
    if (e.target.closest('[data-pin-signin]')) {
      try { sessionStorage.setItem(RETURN_KEY, `#/read/${this.pub.id}/${this.r.current + 1}`); } catch { /* storage blocked */ }
      return;
    }
    const del = e.target.closest('[data-pin-del]');
    if (!del) return;
    if (!window.confirm('Delete this comment? This cannot be undone.')) return;
    del.disabled = true;
    try {
      await this.api.deleteComment(del.dataset.pinDel);
      this.items = this.items.filter((c) => c.id !== del.dataset.pinDel);
      this.close();
      this.render();
      this.updateButtons();
      toast('Comment deleted');
    } catch (ex) {
      del.disabled = false;
      toast(ex.message || 'Could not delete the comment.');
    }
  }

  // ------------------------------------------------------------ reader hooks
  /** Escape: leave placing mode or close the popover. Returns true when it did something. */
  escape() {
    if (this.placing) { this.stopPlacing(true); return true; }
    return this.close(true);
  }

  /** The page changed: a popover for a page that turned away closes. */
  onPage() {
    if (this.pop.hidden && !this.draft) return;
    if (this.vertical) { this.reposition(); return; }
    const page = this.draft ? this.draft.i : this.pinPage(this.anchor?.dataset.pin) - 1;
    if (page < 0) { this.reposition(); return; }
    if (!this.r.spread(this.r.current).includes(page)) this.close();
    else requestAnimationFrame(() => this.reposition());
  }

  onZoom() {
    const s = this.vertical ? 1 : 1 / this.r.zoom;
    this.r.root.style.setProperty('--pin-s', String(s));
    requestAnimationFrame(() => this.reposition());
  }

  onMode() {
    this.close();
    this.stopPlacing();
    this.render();
    this.onZoom();
  }

  /** Opens a pin from a link (#/read/:id/:page/c/:comment). */
  focus(id) {
    const c = this.items.find((x) => x.id === id);
    if (!c) return;
    this.r.goTo(c.page - 1);
    setTimeout(() => {
      if (this.r.destroyed) return;
      const pin = $(`.pin[data-pin="${CSS.escape(id)}"]`, this.host(c.page - 1));
      if (pin) this.open(id, pin);
    }, this.vertical ? 350 : 120);
  }
}
