// Standalone video publications (kind 'video'): a clean player in the reader's chrome.
// Used for #/read/:id and #/embed/:id.
import { icon, esc, siteBase, a11yOpener, $ } from './ui.js';
import { openShareDialog } from './share.js';
import { addView, getPages, canDownload, getUser } from './data.js';
import { openDownloadDialog } from './download.js';
import { accentStyle } from './reader.js';

const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;

export class VideoPlayer {
  constructor(host, pub, { embed = false, branding = null } = {}) {
    this.host = host;
    this.branding = branding;
    this.pub = pub;
    this.embed = embed;
    this.listeners = [];
  }

  on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    this.listeners.push([target, type, fn, opts]);
  }

  async init() {
    const p = this.pub;
    if (p.source === 'cloud') this.user = await getUser().catch(() => null);
    if (this.destroyed) return;
    const docUrl = `${siteBase()}#/doc/${p.id}`;
    const btn = (name, label, ico) => `<button class="icon-btn" type="button" data-act="${name}" aria-label="${label}" title="${label}">${icon(ico)}</button>`;
    const b = this.branding;
    this.host.innerHTML = `
    <div class="reader reader--video ${this.embed ? 'reader--embed' : ''}${b ? ' reader--branded' : ''}" tabindex="-1" role="region" aria-label="Video: ${esc(p.title)}"${b?.accent ? ` style="${esc(accentStyle(b.accent))}"` : ''}>
      <header class="reader-bar reader-top">
        ${this.embed ? '' : `<a class="icon-btn" href="#/doc/${esc(p.id)}" aria-label="Back to publication details" title="Back">${icon('arrow-left')}</a>`}
        ${b?.logoUrl ? `<img class="reader-logo" src="${esc(b.logoUrl)}" alt="" decoding="async">` : ''}
        ${this.embed
          ? `<a class="reader-title" href="${esc(docUrl)}" target="_blank" rel="noopener" title="${b?.hideMark ? 'Open video' : 'Open on Pagewright'}">${esc(p.title)}</a>`
          : `<h1 class="reader-title">${esc(p.title)}</h1>`}
        <div class="reader-tools">
          ${this.embed ? '' : a11yOpener()}
          ${p.allowShare !== false && p.visibility !== 'private' ? btn('share', 'Share', 'share') : ''}
          ${canDownload(p, this.user) ? btn('download', 'Download video', 'download') : ''}
        </div>
      </header>
      <div class="player-stage">
        <p class="reader-status" role="status" aria-live="polite">Opening video</p>
      </div>
    </div>`;
    this.root = $('.reader', this.host);
    const stage = $('.player-stage', this.root);
    this.on(this.root, 'click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'share') openShareDialog(p, this.root);
      if (b.dataset.act === 'download') openDownloadDialog(p, this.root, this.user);
    });
    this.on(window, 'keydown', (e) => {
      if (e.key !== 'Escape' || this.embed || fsElement() || e.target.closest?.('dialog')) return;
      location.hash = `#/doc/${p.id}`;
    });
    try {
      const { pages, revoke } = await getPages(p);
      this.revoke = revoke;
      if (this.destroyed) { revoke(); return; }
      const m = pages.find((x) => x.type === 'video');
      if (!m) throw new Error('This publication has no video.');
      const v = document.createElement('video');
      v.className = 'player-video';
      v.controls = true;
      v.playsInline = true;
      v.preload = 'metadata';
      if (m.poster) v.poster = m.poster;
      v.src = m.src;
      v.setAttribute('aria-label', p.title);
      if (m.width && m.height) v.style.aspectRatio = `${m.width} / ${m.height}`;
      v.addEventListener('error', () => {
        if (!v.getAttribute('src')) return;
        const s = $('.reader-status', stage);
        s.hidden = false;
        s.textContent = 'This browser cannot play this video format. Try downloading it, or open it in another browser.';
      }, { once: true });
      stage.append(v);
      this.video = v;
      $('.reader-status', stage).hidden = true;
      addView(p).catch(() => {});
      if (!this.embed) v.focus({ preventScroll: true });
    } catch (err) {
      if (this.destroyed) return;
      console.error(err);
      $('.reader-status', stage).textContent = `Sorry, this video could not be opened. ${err?.message || ''}`;
    }
  }

  destroy() {
    this.destroyed = true;
    for (const [t, type, fn, opts] of this.listeners) t.removeEventListener(type, fn, opts);
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    }
    this.revoke?.();
  }
}
