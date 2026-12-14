// Share panel: copy link, embed snippet, social intents. Used inline on the publication
// page and inside a dialog in the reader.
import { esc, icon, siteBase, copyText, toast, $ } from './ui.js';
import { trackEvent } from './analytics.js';

export function shareLinks(pub) {
  const base = siteBase();
  const url = `${base}#/doc/${pub.id}`;
  const embedSrc = `${base}#/embed/${pub.id}`;
  const embed = `<iframe src="${embedSrc}" title="${esc(pub.title)}" width="100%" height="560" style="border:0;max-width:100%" allow="fullscreen" allowfullscreen loading="lazy"></iframe>`;
  const text = `${pub.title} on Pagewright`;
  const e = encodeURIComponent;
  return {
    url,
    embed,
    social: [
      { name: 'X', href: `https://x.com/intent/tweet?url=${e(url)}&text=${e(text)}` },
      { name: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${e(url)}` },
      { name: 'LinkedIn', href: `https://www.linkedin.com/sharing/share-offsite/?url=${e(url)}` },
      { name: 'Email', href: `mailto:?subject=${e(text)}&body=${e(`${pub.title}\n\n${url}`)}` },
    ],
  };
}

export function shareMarkup(pub, { headingTag = 'h2', withHeading = true } = {}) {
  const { url, embed, social } = shareLinks(pub);
  const uid = `s-${pub.id}-${Math.random().toString(36).slice(2, 7)}`;
  return `
  <section class="share" aria-labelledby="${uid}-h">
    ${withHeading ? `<${headingTag} id="${uid}-h">Share</${headingTag}>` : `<span id="${uid}-h" class="vh">Share</span>`}
    <div class="field">
      <label for="${uid}-link">Link</label>
      <div class="share__row">
        <input id="${uid}-link" type="text" readonly value="${esc(url)}">
        <button class="btn btn--small" type="button" data-copy="${uid}-link">${icon('link')}Copy</button>
      </div>
    </div>
    <div class="field">
      <label for="${uid}-embed">Embed code</label>
      <textarea id="${uid}-embed" readonly rows="3">${esc(embed)}</textarea>
      <div><button class="btn btn--small" type="button" data-copy="${uid}-embed">Copy code</button></div>
    </div>
    <div class="field">
      <span class="field__label">Post it</span>
      <div class="share__social">
        ${social.map((s) => `<a class="btn btn--small" href="${esc(s.href)}" target="_blank" rel="noopener">${s.name}</a>`).join('')}
      </div>
    </div>
    ${pub.source === 'local' ? `<p class="share__note">This publication lives in this browser only, so the link opens it on this device. To share it with everyone, connect the site to Supabase (see SETUP-SUPABASE.md) and publish it again, or add a PDF to the site's samples folder (see the README).</p>` : ''}
  </section>`;
}

export function bindShare(root) {
  root.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-copy]');
    if (!btn) return;
    const field = root.querySelector(`#${CSS.escape(btn.dataset.copy)}`);
    if (!field) return;
    field.select();
    const ok = await copyText(field.value);
    toast(ok ? 'Copied to clipboard' : 'Press Ctrl+C to copy');
  });
}

/** Opens a modal share dialog (used by the reader). Returns the dialog element. */
export function openShareDialog(pub, container = document.body) {
  trackEvent('share-open', { book: pub.id });
  const dlg = document.createElement('dialog');
  dlg.className = 'sheet';
  dlg.setAttribute('aria-labelledby', 'share-dlg-title');
  dlg.innerHTML = `
    <div class="sheet__head">
      <h2 id="share-dlg-title">Share this publication</h2>
      <button class="icon-btn" type="button" data-close aria-label="Close share panel">${icon('close')}</button>
    </div>
    ${shareMarkup(pub, { withHeading: false })}`;
  container.append(dlg);
  bindShare(dlg);
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]') || e.target === dlg) dlg.close();
  });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
  $('[data-copy]', dlg)?.focus();
  return dlg;
}
