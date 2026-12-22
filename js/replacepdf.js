// "Replace the PDF" on the Edit pages screen: choose the new version, see what changes, replace.
// The book keeps its address, so the link, QR code, embeds, statistics and comments stay.
import { esc, toast, $ } from './ui.js';
import { planPdfSwap, savePages } from './data.js';
import { ACCEPT, classify, processFile, MediaError, ORIGINAL_TOO_LARGE } from './media.js';
import { pdfParts } from './bookpdf.js';

const count = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const PDF_ONLY = ACCEPT.split(',').filter((x) => /pdf/.test(x)).join(',');

export function replacePdfHtml(items, paid) {
  const parts = pdfParts(items);
  if (!parts.length) return '';
  return `
  <section class="swap" aria-labelledby="swap-h">
    <div class="swap__head">
      <div>
        <h2 id="swap-h">Replace the PDF</h2>
        <p>Choose the new version of your PDF. The link, QR code, embeds, statistics and comments stay the same.${paid ? '' : ' Comes with Starter and above.'}</p>
        ${paid && parts.length > 1 ? `<div class="field swap__which"><label for="swap-part">Pages to replace</label>
          <select id="swap-part">${parts.map((p, i) => `<option value="${i}">${esc(p.label)}</option>`).join('')}</select></div>` : ''}
      </div>
      ${paid ? '<button class="btn" type="button" data-swap-choose>Choose a PDF</button>' : '<a class="btn" href="#/pricing">Compare plans</a>'}
    </div>
    ${paid ? `<input type="file" accept="${PDF_ONLY}" data-swap-file hidden>
    <p class="meta" role="status" data-swap-note hidden></p>
    <p class="form-error" role="alert" data-swap-error hidden></p>
    <div class="swap__ready" data-swap-ready hidden></div>` : ''}
  </section>`;
}

/**
 * Wires the section. `items` are the published pages (getEditablePages), `edited()` says whether the
 * page list below holds unsaved changes, `busy(on?)` reads or sets the lock shared with Save pages,
 * `hold()` stops Save pages for good: it would write the pages from before the replacement.
 * Returns { destroy }.
 */
export function mountReplacePdf(root, { pub, items, maxBytes, busy, hold, edited }) {
  const choose = $('[data-swap-choose]', root);
  if (!choose) return { destroy() {} };
  const input = $('[data-swap-file]', root);
  const note = $('[data-swap-note]', root);
  const err = $('[data-swap-error]', root);
  const ready = $('[data-swap-ready]', root);
  const which = $('#swap-part', root);
  const parts = pdfParts(items);
  let gone = false; // the reader left this screen
  let url = '';
  const say = (text) => { note.textContent = text; note.hidden = !text; };
  const fail = (text) => { err.textContent = text; err.hidden = !text; };
  const clear = () => {
    ready.hidden = true; ready.innerHTML = '';
    if (url) URL.revokeObjectURL(url);
    url = '';
  };
  const lock = (on) => { busy(on); choose.disabled = on; if (which) which.disabled = on; };

  choose.addEventListener('click', () => {
    if (busy()) return;
    if (edited()) { clear(); fail('You have unsaved changes in the page list below. Save them first, or reload this page to drop them.'); return; }
    input.click();
  });
  which?.addEventListener('change', () => { clear(); say(''); fail(''); });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file || busy()) return;
    clear(); fail('');
    lock(true);
    try {
      if (classify(file).kind !== 'pdf') throw new MediaError(`"${file.name}" is not a PDF.`);
      say(`Opening ${file.name}`);
      const fresh = await processFile(file, { maxBytes, onStep: (i, n) => say(`Preparing page ${i} of ${n}`) });
      if (gone) return;
      say('Checking your links');
      const at = parts[which ? Number(which.value) : 0].at;
      const plan = await planPdfSwap(pub, items, at, fresh);
      if (gone) return;
      say('');
      show(file, fresh, at, plan);
    } catch (ex) {
      if (!(ex instanceof MediaError)) console.error(ex);
      say('');
      fail(ex?.message || 'This PDF could not be prepared.');
    } finally { lock(false); }
  });

  function show(file, fresh, at, plan) {
    const stay = items.length - at.length;
    const text = fresh.filter((p) => p.pdf?.text).length;
    const heads = fresh.reduce((s, p) => s + (p.pdf?.headings.length || 0), 0);
    const links = fresh.reduce((s, p) => s + (p.pdf?.links.length || 0), 0);
    const kept = plan.drawn - plan.lost;
    const along = [heads ? count(heads, 'contents entry', 'contents entries') : '', links ? count(links, 'link') : ''].filter(Boolean).join(' and ');
    const lines = [
      `${count(fresh.length, 'new page')} ${fresh.length === 1 ? 'takes' : 'take'} the place of ${count(at.length, 'page')}.${stay ? ` ${stay === 1 ? 'The other page stays' : `The other ${stay} pages stay`} in the book.` : ''}`,
      text ? `Readers can search the new text.${along ? ` The PDF also brings ${along}.` : ''}` : 'There is no text in this PDF, so it was probably scanned. Readers will not be able to search it.',
      plan.drawn && !plan.lost ? `${plan.drawn === 1 ? 'The link you added stays' : `The ${plan.drawn} links you added stay`} on the matching pages.` : '',
      plan.lost ? `${kept ? `${count(kept, 'link')} you added ${kept === 1 ? 'stays' : 'stay'}. ` : ''}${count(plan.lost, 'link')} you added ${plan.lost === 1 ? 'has' : 'have'} no matching page and will be removed.` : '',
      plan.unsure ? 'Some pages have no text or a very different one, so check your links there afterwards.' : '',
      fresh.some((p) => p.warning === ORIGINAL_TOO_LARGE) ? `This PDF is larger than ${Math.round(maxBytes / 1024 / 1024)} MB, so readers get sharp copies of its pages, not the PDF itself.` : '',
      'The old pages and the old PDF are deleted. This cannot be undone.',
    ].filter(Boolean);
    const now = items[at[0]].thumbUrl;
    url = fresh[0].thumb ? URL.createObjectURL(fresh[0].thumb) : '';
    const cover = (src, label) => `<figure>${src ? `<img src="${esc(src)}" alt="">` : ''}<figcaption>${label}</figcaption></figure>`;
    ready.innerHTML = `
      <div class="swap__covers">${cover(now, 'Now')}${cover(url, 'New')}</div>
      <div class="swap__what">
        <h3 tabindex="-1">Replace with ${esc(file.name)}?</h3>
        <ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
        <div class="progress" hidden>
          <span class="meta" aria-live="polite"></span>
          <div class="progress__bar" role="progressbar" aria-label="Replacing the PDF" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div>
        </div>
        <div class="gate__actions"><button class="btn btn--primary" type="button" data-swap-go>Replace the PDF</button><button class="text-link" type="button" data-swap-cancel>Cancel</button></div>
      </div>`;
    ready.hidden = false;
    $('h3', ready).focus();
    $('[data-swap-cancel]', ready).addEventListener('click', () => { if (busy()) return; clear(); choose.focus(); });
    $('[data-swap-go]', ready).addEventListener('click', async (e) => {
      if (busy()) return;
      if (edited()) { fail('You have unsaved changes in the page list below. Save them first, or reload this page to drop them.'); return; }
      const go = e.currentTarget;
      const cancel = $('[data-swap-cancel]', ready);
      const prog = $('.progress', ready);
      const barEl = $('.progress__bar', prog);
      fail('');
      lock(true);
      go.disabled = true; cancel.disabled = true; prog.hidden = false;
      try {
        const left = await savePages(pub, plan.items, ({ overall, text: step }) => {
          const pct = Math.round((overall || 0) * 100);
          $('span', barEl).style.width = `${pct}%`;
          barEl.setAttribute('aria-valuenow', pct);
          $('.meta', prog).textContent = `${step || 'Saving'}: ${pct}%`;
        }, plan);
        lock(false);
        if (left) {
          hold();
          ready.hidden = true;
          fail('The PDF is replaced, but the old file could not be deleted yet. Reload this page to try again.');
          return;
        }
        toast('PDF replaced');
        if (!gone) location.hash = `#/doc/${pub.id}`;
      } catch (ex) {
        console.error(ex);
        lock(false);
        go.disabled = false; cancel.disabled = false; prog.hidden = true;
        if (ex?.partial) { hold(); cancel.hidden = true; choose.disabled = true; }
        fail(ex?.partial ? `The PDF is only partly replaced. Press Replace the PDF again to finish. (${ex.message})` : `Could not replace the PDF. ${ex?.message || ''}`);
      }
    });
  }
  return { destroy() { gone = true; clear(); } };
}
