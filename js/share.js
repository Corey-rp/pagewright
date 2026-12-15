// Share panel: copy link, embed snippet, social intents. Used inline on the publication
// page and inside a dialog in the reader.
import { esc, icon, siteBase, copyText, toast, $ } from './ui.js';
import { trackEvent } from './analytics.js';

export function shareLinks(pub) {
  const base = siteBase();
  // Public cloud books share a static preview page (p/<id>/, made by tools/share-pages.mjs) so
  // link previews show their cover and title; it sends people on to the book.
  const sharePage = pub.source === 'cloud' && pub.visibility === 'public' && /^[0-9a-f-]{36}$/i.test(pub.id);
  const url = sharePage ? `${base.replace(/[^/]*$/, '')}p/${pub.id}/` : `${base}#/doc/${pub.id}`;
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

export function shareMarkup(pub, { headingTag = 'h2', withHeading = true, page = null } = {}) {
  const { url, embed, social } = shareLinks(pub);
  // In the reader: a link that opens the book at the page on screen.
  const pageUrl = page > 1 ? `${siteBase()}#/read/${pub.id}/${page}` : '';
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
    ${pageUrl ? `<div class="field">
      <label for="${uid}-page">Link to page ${page}</label>
      <div class="share__row">
        <input id="${uid}-page" type="text" readonly value="${esc(pageUrl)}">
        <button class="btn btn--small" type="button" data-copy="${uid}-page">${icon('link')}Copy</button>
      </div>
    </div>` : ''}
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
    ${pub.source !== 'local' ? `<div class="field share__qr" data-qr="${esc(url)}" data-qr-name="${esc(pub.title)}">
      <span class="field__label">QR code</span>
      <div class="share__qrrow">
        <div class="share__qrimg"></div>
        <div class="share__qrtext">
          <p class="meta">For posters, menus and print. Scanning it opens this publication.</p>
          <div class="share__qrbtns"><button class="btn btn--small" type="button" data-qr-png>${icon('download')}PNG</button><button class="btn btn--small" type="button" data-qr-svg>${icon('download')}SVG</button></div>
        </div>
      </div>
    </div>` : ''}
    ${pub.source === 'local' ? `<p class="share__note">This publication lives in this browser only, so the link opens it on this device. To share it with everyone, connect the site to Supabase (see SETUP-SUPABASE.md) and publish it again, or add a PDF to the site's samples folder (see the README).</p>` : ''}
  </section>`;
}

const fileName = (title, ext) => `${String(title).replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'pagewright'}-qr.${ext}`;
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export function bindShare(root) {
  // QR codes: the encoder loads only where a share panel is shown.
  root.querySelectorAll('[data-qr]').forEach(async (box) => {
    try {
      const { qrSvg } = await import('./qr.js');
      box.querySelector('.share__qrimg').innerHTML = qrSvg(box.dataset.qr, { label: `QR code for ${box.dataset.qrName}` });
    } catch (err) { console.warn('QR code failed', err); box.hidden = true; }
  });
  root.addEventListener('click', async (ev) => {
    const qrBtn = ev.target.closest('[data-qr-png], [data-qr-svg]');
    if (qrBtn) {
      const box = qrBtn.closest('[data-qr]');
      const { qrSvg, qrPng } = await import('./qr.js');
      if (qrBtn.matches('[data-qr-png]')) saveBlob(await qrPng(box.dataset.qr), fileName(box.dataset.qrName, 'png'));
      else saveBlob(new Blob([qrSvg(box.dataset.qr, { label: `QR code for ${box.dataset.qrName}` })], { type: 'image/svg+xml' }), fileName(box.dataset.qrName, 'svg'));
      trackEvent('qr-download', { kind: qrBtn.matches('[data-qr-png]') ? 'png' : 'svg' });
      return;
    }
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
export function openShareDialog(pub, container = document.body, { page = null } = {}) {
  trackEvent('share-open', { book: pub.id });
  const dlg = document.createElement('dialog');
  dlg.className = 'sheet';
  dlg.setAttribute('aria-labelledby', 'share-dlg-title');
  dlg.innerHTML = `
    <div class="sheet__head">
      <h2 id="share-dlg-title">Share this publication</h2>
      <button class="icon-btn" type="button" data-close aria-label="Close share panel">${icon('close')}</button>
    </div>
    ${shareMarkup(pub, { withHeading: false, page })}`;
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
