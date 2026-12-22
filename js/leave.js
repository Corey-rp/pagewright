// The notice before a publisher's web link opens (0023_link_safety.sql). It shows where the link
// really leads, checks it, and lets readers report it. Links are buttons until then, so opening one
// in a new tab or with the middle mouse button cannot skip the notice.
//   <button data-out="https://..." data-out-owner="profile id">   opens the notice by itself
//   openLink(url, { pub, owner, onOpen })                         for links that need more than that
import { $, esc, icon } from './ui.js';
import { cloud, cloudMode } from './data.js';

export const isWebLink = (url) => /^https?:\/\//i.test(url || '');
const REASONS = [['scam', 'It looks like a scam or asks for passwords'], ['virus', 'It downloads something harmful'], ['adult', 'Adult or illegal content'], ['other', 'Something else']];
let current = null;

export function openLink(url, { pub = null, owner = null, onOpen } = {}) {
  let to;
  try { to = new URL(url); } catch { return; }
  if (!isWebLink(to.href)) return;
  current?.();
  const dlg = document.createElement('dialog');
  dlg.className = 'sheet leave';
  dlg.setAttribute('aria-labelledby', 'leave-title');
  dlg.innerHTML = `
    <div class="sheet__head">
      <h2 id="leave-title">Leave this page?</h2>
      <button class="icon-btn" type="button" data-close aria-label="Close">${icon('close')}</button>
    </div>
    <p>This link goes to another website:</p>
    <p class="leave__host" translate="no">${esc(to.host)}</p>
    ${to.pathname.length > 1 || to.search ? `<p class="meta leave__url" translate="no" title="${esc(to.href)}">${esc(to.href)}</p>` : ''}
    <p class="leave__state" role="status">${cloudMode ? 'Checking the link…' : ''}</p>
    <div class="leave__actions">
      <button class="btn" type="button" data-close autofocus>Stay here</button>
      <a class="btn btn--primary" href="${esc(to.href)}" target="_blank" rel="noopener nofollow ugc" data-go hidden>Open website</a>
    </div>
    ${cloudMode ? `<button class="text-link leave__report" type="button" data-report aria-expanded="false" aria-controls="leave-form">Report this link</button>
    <form id="leave-form" class="form leave__form" hidden>
      <fieldset class="field"><legend>What is wrong with it?</legend>
        ${REASONS.map(([v, t], i) => `<label class="radio"><input type="radio" name="why" value="${v}"${i ? '' : ' checked'}><span>${t}</span></label>`).join('')}
      </fieldset>
      <button class="btn btn--small" type="submit">Send report</button>
      <p class="form-error" role="alert" hidden></p>
    </form>` : ''}`;
  document.body.append(dlg);
  const go = $('[data-go]', dlg);
  const state = $('.leave__state', dlg);
  const close = () => {
    if (current !== close) return;
    current = null;
    window.removeEventListener('hashchange', close);
    dlg.close();
    dlg.remove();
  };
  current = close;
  window.addEventListener('hashchange', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target === dlg || e.target.closest('[data-close]')) close();
    else if (e.target.closest('[data-go]')) { onOpen?.(); setTimeout(close); }
    else if (e.target.closest('[data-report]')) {
      const form = $('form', dlg);
      form.hidden = !form.hidden;
      e.target.closest('[data-report]').setAttribute('aria-expanded', String(!form.hidden));
      if (!form.hidden) { $('input', form).focus({ preventScroll: true }); form.scrollIntoView({ block: 'nearest' }); }
    }
  });
  dlg.addEventListener('auxclick', (e) => { if (e.button === 1 && e.target.closest('[data-go]')) { onOpen?.(); setTimeout(close); } });
  dlg.showModal();

  const show = (verdict) => {
    if (verdict === 'bad' || verdict === 'blocked') {
      go.remove();
      dlg.classList.add('leave--bad');
      $('#leave-title', dlg).textContent = 'This link is blocked';
      // Google's terms ask for the credit and for saying that the list can be wrong.
      state.innerHTML = `${icon('lock')}<span>${verdict === 'blocked' ? 'We blocked this website because it may be unsafe.'
        : `This website may be unsafe. It could try to steal information or install harmful software.
          <small>Google cannot promise that its list is complete or free of mistakes: a risky site can be missing, and a safe one can be on it. <a href="https://transparencyreport.google.com/safe-browsing/search?url=${encodeURIComponent(to.host)}" target="_blank" rel="noopener">Advisory provided by Google</a></small>`}</span>`;
      return;
    }
    go.hidden = false;
    go.classList.toggle('btn--primary', verdict === 'ok');
    state.textContent = verdict === 'ok' ? 'No known problems found. Still take care with passwords and payments.'
      : cloudMode ? 'We could not check this link. Only open it if you trust it.' : '';
  };
  if (!cloudMode) { show(''); return; }
  // A slow check never keeps a reader waiting, but a warning that arrives late still counts.
  const slow = setTimeout(() => show('unknown'), 5000);
  cloud().then((c) => c.checkLinks([url], { pub, owner })).then((m) => m.get(url) || 'unknown', () => 'unknown')
    .then((v) => { clearTimeout(slow); if (dlg.isConnected) show(v); });
  $('form', dlg).addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const btn = $('[type=submit]', form);
    const err = $('.form-error', form);
    btn.disabled = true;
    err.hidden = true;
    const sent = await cloud().then((c) => c.reportLink(url, new FormData(form).get('why'), { pub, owner })).catch(() => false);
    if (!dlg.isConnected) return;
    if (!sent) { btn.disabled = false; err.textContent = 'The report could not be sent. Try again later, or write to us through Contact.'; err.hidden = false; return; }
    $('[data-report]', dlg).remove();
    form.outerHTML = '<p class="leave__thanks" role="status" tabindex="-1">Thank you. We will look at this link.</p>';
    $('.leave__thanks', dlg).focus();
  });
}

document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-out]');
  if (b) openLink(b.dataset.out, { pub: b.dataset.outPub || null, owner: b.dataset.outOwner || null });
});
