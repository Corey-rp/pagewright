// Page views. Each view renders into `main` and may return a cleanup function.
import { esc, icon, formatDate, formatBytes, setTitle, toast, $ } from './ui.js';
import { getAllPubs, getSamples, getPub, getViews, savePub, deletePub, triggerDownload, CATEGORIES } from './store.js';
import { shareMarkup, bindShare } from './share.js';
import { openPdf, renderPage, canvasToBlob } from './pdf.js';
import { Reader } from './reader.js';

const pubMeta = (p) => [p.publisher, p.pages ? `${p.pages} pages` : ''].filter(Boolean).join(', ');

function coverHtml(p, { eager = false } = {}) {
  return `<div class="cover">${p.source === 'local' ? '<span class="badge">On this device</span>' : ''}
    ${p.coverUrl ? `<img src="${esc(p.coverUrl)}" alt="" ${eager ? '' : 'loading="lazy"'} decoding="async">` : ''}</div>`;
}

// ------------------------------------------------------------------ home
export async function home(main) {
  setTitle('');
  main.innerHTML = `
  <section class="hero" aria-labelledby="hero-title">
    <img class="hero__img" src="images/hero-magazine-coffee.jpg" alt="An open magazine beside a cup of black coffee and white tulips on a pale table" fetchpriority="high">
    <div class="hero__copy">
      <p class="kicker">PDF to flipbook, in your browser</p>
      <h1 class="hero__title" id="hero-title">Print that turns <em>its own</em> pages.</h1>
      <p class="hero__lede">Drop in a PDF and Pagewright sets it as a flipbook with a real page curl, ready to read, share and embed.</p>
      <div class="hero__actions">
        <a class="btn btn--primary" href="#/upload">Publish a PDF</a>
        <a class="text-link" href="#/explore">Browse the shelf</a>
      </div>
    </div>
    <p class="hero__credit">Photo: <a href="https://unsplash.com/photos/top-view-of-opened-magazine-near-up-of-coffee-VFs2fZEVkXo" rel="noopener">freestocks</a> on Unsplash</p>
  </section>

  <section class="section wrap" aria-labelledby="shelf-title">
    <div class="section__head">
      <h2 class="section__title" id="shelf-title">On the shelf</h2>
      <a class="text-link" href="#/explore">See everything</a>
    </div>
    <div class="shelf" data-shelf></div>
  </section>

  <section class="section wrap how" aria-labelledby="how-title">
    <img class="how__img" src="images/open-magazine-table.jpg" alt="A magazine lying open on a wooden table next to a potted plant" loading="lazy">
    <div>
      <p class="kicker">How it works</p>
      <h2 class="how__title" id="how-title">From PDF to page-turner.</h2>
      <ol class="steps">
        <li><h3>Drop in a PDF</h3><p>Magazines, zines, catalogues, menus, portfolios. Anything you can export as a PDF.</p></li>
        <li><h3>Pagewright sets the pages</h3><p>Every page is rendered in your browser with PDF.js. The file never leaves your device.</p></li>
        <li><h3>Share it or embed it</h3><p>Copy a link, post it, or paste an embed code into any site. Readers turn pages with a drag, a tap or the arrow keys.</p></li>
      </ol>
    </div>
  </section>

  <section class="section">
    <div class="closing wrap">
      <div class="closing__copy">
        <h2>Your files stay yours.</h2>
        <p>No account and no upload server. Publications you add are kept in this browser's storage until you delete them.</p>
        <a class="btn btn--primary" href="#/upload">Publish a PDF</a>
      </div>
      <img src="images/open-book-chair.jpg" alt="A photo book lying open on an upholstered chair">
    </div>
  </section>`;
  const samples = await getSamples();
  const shelf = $('[data-shelf]', main);
  if (!shelf) return;
  shelf.innerHTML = samples.slice(0, 3).map((p, i) => `
    <a class="shelf__item" href="#/doc/${esc(p.id)}">
      ${coverHtml(p, { eager: i === 0 })}
      <div>
        <p class="kicker">${esc(p.category)}</p>
        <h3>${esc(p.title)}</h3>
        <p class="meta">${esc(pubMeta(p))}</p>
      </div>
    </a>`).join('');
}

// ------------------------------------------------------------------ explore
const exploreState = { q: '', cat: 'All' };

export async function explore(main) {
  setTitle('Explore');
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head">
      <h1>Explore</h1>
      <p>Sample publications anyone can open, plus anything you have published in this browser.</p>
    </header>
    <div class="filters">
      <div class="search">
        ${icon('search')}
        <label class="vh" for="q">Search publications</label>
        <input id="q" type="search" placeholder="Search titles and descriptions" value="${esc(exploreState.q)}" autocomplete="off">
      </div>
      <div class="chips" role="group" aria-label="Filter by category"></div>
    </div>
    <div class="grid" aria-live="polite"></div>
  </div>`;
  const pubs = await getAllPubs();
  const cats = ['All', ...new Set(pubs.map((p) => p.category).filter(Boolean))];
  if (!cats.includes(exploreState.cat)) exploreState.cat = 'All';
  const chips = $('.chips', main);
  const grid = $('.grid', main);
  const draw = () => {
    chips.innerHTML = cats.map((c) => `<button class="chip" type="button" aria-pressed="${c === exploreState.cat}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
    const q = exploreState.q.trim().toLowerCase();
    const list = pubs.filter((p) => (exploreState.cat === 'All' || p.category === exploreState.cat)
      && (!q || `${p.title} ${p.description} ${p.publisher}`.toLowerCase().includes(q)));
    grid.innerHTML = list.length ? list.map((p) => `
      <article class="card"><a href="#/doc/${esc(p.id)}">
        ${coverHtml(p)}
        <span class="kicker">${esc(p.category || 'Other')}</span>
        <h2>${esc(p.title)}</h2>
        <p class="meta">${esc(pubMeta(p))}</p>
      </a></article>`).join('')
      : `<div class="empty"><h2>Nothing matches yet.</h2><p>Try another word or category, or <a href="#/upload">publish a PDF</a> of your own.</p></div>`;
  };
  draw();
  $('#q', main).addEventListener('input', (e) => { exploreState.q = e.target.value; draw(); });
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    exploreState.cat = b.dataset.cat;
    draw();
    $(`[data-cat="${CSS.escape(exploreState.cat)}"]`, chips)?.focus();
  });
}

// ------------------------------------------------------------------ upload
export function upload(main) {
  setTitle('Publish a PDF');
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head">
      <h1>Publish a PDF</h1>
      <p>Your file is rendered and stored in this browser. Nothing is uploaded to a server.</p>
    </header>
    <form class="upload" novalidate>
      <div>
        <label class="dropzone" for="file">
          <input id="file" name="file" type="file" accept="application/pdf,.pdf">
          <span class="dropzone__body">
            ${icon('upload', 'dropzone__icon')}
            <strong>Drop a PDF here</strong>
            <span class="meta">or click to choose a file. Pages should share one size; up to 150 MB.</span>
          </span>
        </label>
      </div>
      <div class="form">
        <div class="field"><label for="title">Title</label><input id="title" name="title" type="text" required maxlength="140"></div>
        <div class="field"><label for="desc">Description</label><textarea id="desc" name="description" maxlength="1200"></textarea></div>
        <div class="row">
          <div class="field"><label for="cat">Category</label>
            <select id="cat" name="category">${CATEGORIES.map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
          <div class="field"><label for="publisher">Publisher</label><input id="publisher" name="publisher" type="text" maxlength="80"></div>
        </div>
        <fieldset class="field">
          <legend class="vh">Permissions</legend>
          <label class="toggle"><span>Allow download<small>Readers can save the original PDF.</small></span><input type="checkbox" name="allowDownload" checked></label>
          <label class="toggle"><span>Allow sharing<small>Show share links and embed code.</small></span><input type="checkbox" name="allowShare" checked></label>
        </fieldset>
        <p class="form-error" role="alert" hidden></p>
        <div class="progress" hidden>
          <span class="meta" aria-live="polite"></span>
          <div class="progress__bar"><span></span></div>
        </div>
        <div><button class="btn btn--primary" type="submit">Publish</button></div>
      </div>
    </form>
  </div>`;

  const form = $('form', main);
  const input = $('#file', main);
  const zone = $('.dropzone', main);
  const errEl = $('.form-error', main);
  const prog = $('.progress', main);
  let file = null;
  let busy = false;

  const showError = (msg) => { errEl.textContent = msg; errEl.hidden = !msg; };
  const setFile = (f) => {
    showError('');
    if (!f) return;
    if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name)) { showError('That file is not a PDF.'); return; }
    if (f.size > 150 * 1024 * 1024) { showError('That PDF is larger than 150 MB.'); return; }
    file = f;
    $('.dropzone__body', zone).innerHTML = `${icon('book', 'dropzone__icon')}<strong>Ready to publish</strong>
      <span class="dropzone__file">${esc(f.name)}</span><span class="meta">${formatBytes(f.size)}. Choose another file to replace it.</span>`;
    const t = $('#title', main);
    if (!t.value) t.value = f.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
  };
  input.addEventListener('change', () => setFile(input.files[0]));
  ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, () => zone.classList.remove('is-over')));
  zone.addEventListener('drop', (e) => { e.preventDefault(); setFile(e.dataTransfer.files[0]); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!file) { showError('Choose a PDF first.'); input.focus(); return; }
    const data = new FormData(form);
    const title = String(data.get('title') || '').trim();
    if (!title) { showError('Give the publication a title.'); $('#title', main).focus(); return; }
    busy = true;
    showError('');
    const btn = $('button[type="submit"]', form);
    btn.disabled = true;
    prog.hidden = false;
    const label = $('.meta', prog);
    const bar = $('.progress__bar span', prog);
    let task;
    try {
      label.textContent = 'Reading PDF';
      const opened = await openPdf({ data: new Uint8Array(await file.arrayBuffer()) });
      task = opened.task;
      const { pdf } = opened;
      const n = pdf.numPages;
      const first = await pdf.getPage(1);
      const vp = first.getViewport({ scale: 1 });
      const coverCanvas = await renderPage(pdf, 1, 600).promise;
      const cover = await canvasToBlob(coverCanvas, 0.8);
      const thumbs = [];
      for (let i = 1; i <= n; i++) {
        label.textContent = `Rendering page ${i} of ${n}`;
        bar.style.width = `${(i / n) * 100}%`;
        const c = await renderPage(pdf, i, 200).promise;
        thumbs.push(await canvasToBlob(c, 0.7));
        c.width = 0;
      }
      label.textContent = 'Saving to this browser';
      const id = `u-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      await savePub({
        id, title,
        description: String(data.get('description') || '').trim(),
        category: String(data.get('category') || 'Other'),
        publisher: String(data.get('publisher') || '').trim() || 'Independent',
        date: new Date().toISOString(),
        pages: n,
        allowDownload: data.get('allowDownload') === 'on',
        allowShare: data.get('allowShare') === 'on',
        fileName: file.name,
        fileSize: file.size,
        pageWidth: vp.width,
        pageHeight: vp.height,
      }, file, cover, thumbs);
      toast('Published');
      location.hash = `#/doc/${id}`;
    } catch (err) {
      console.error(err);
      showError(err?.name === 'PasswordException' ? 'Password-protected PDFs are not supported.' : `Could not publish this PDF. ${err?.message || ''}`);
      btn.disabled = false;
      prog.hidden = true;
      busy = false;
    } finally {
      task?.destroy();
    }
  });
}

// ------------------------------------------------------------------ publication page
export async function doc(main, id) {
  const p = await getPub(id);
  if (!p) return notFound(main);
  setTitle(p.title);
  const canShare = p.allowShare !== false;
  const canDownload = p.allowDownload !== false;
  main.innerHTML = `
  <article class="wrap doc">
    <div class="doc__cover"><a href="#/read/${esc(p.id)}" aria-label="Read ${esc(p.title)}">${coverHtml(p, { eager: true })}</a></div>
    <div>
      <p class="kicker">${esc(p.category || 'Other')}</p>
      <h1 class="doc__title">${esc(p.title)}</h1>
      <p class="doc__byline">Published by ${esc(p.publisher || 'Independent')}${p.date ? `, ${esc(formatDate(p.date))}` : ''}</p>
      <dl class="doc__facts">
        <div><dt>Pages</dt><dd>${p.pages || '-'}</dd></div>
        <div><dt>Views here</dt><dd>${getViews(p.id)}</dd></div>
        <div><dt>Format</dt><dd>PDF</dd></div>
      </dl>
      ${p.description ? `<p class="doc__desc">${esc(p.description)}</p>` : ''}
      <div class="doc__actions">
        <a class="btn btn--primary" href="#/read/${esc(p.id)}">${icon('book')}Read</a>
        ${canDownload ? `<button class="btn" type="button" data-download>${icon('download')}Download</button>` : ''}
        ${p.source === 'local' ? `<button class="btn btn--danger" type="button" data-delete>${icon('trash')}Delete</button>` : ''}
      </div>
      ${p.source === 'local' ? '<p class="doc__note">Stored in this browser. View counts are counted on this device only.</p>' : '<p class="doc__note">View counts are counted on this device only.</p>'}
      ${canShare ? shareMarkup(p) : ''}
      ${p.credits?.length ? `<div class="doc__credits"><p class="footer-heading">Photography in this publication</p><ul>
        ${p.credits.map((c) => `<li><a href="${esc(c.page)}" rel="noopener">${esc(c.name)}</a> on Unsplash</li>`).join('')}</ul></div>` : ''}
    </div>
  </article>`;
  bindShare(main);
  $('[data-download]', main)?.addEventListener('click', () => triggerDownload(p));
  $('[data-delete]', main)?.addEventListener('click', async () => {
    if (!window.confirm(`Delete "${p.title}" from this browser? This cannot be undone.`)) return;
    await deletePub(p.id);
    toast('Publication deleted');
    location.hash = '#/explore';
  });
}

// ------------------------------------------------------------------ reader / embed
export async function read(main, id, page, embed = false) {
  const p = await getPub(id);
  if (!p) {
    if (embed) { main.innerHTML = '<p class="notice wrap">This publication is not available.</p>'; return null; }
    return notFound(main);
  }
  setTitle(p.title);
  const reader = new Reader(main, p, { embed, startPage: Math.max(0, (Number(page) || 1) - 1) });
  reader.init();
  return () => reader.destroy();
}

export function notFound(main) {
  setTitle('Not found');
  main.innerHTML = `
  <div class="wrap not-found">
    <p class="kicker">Not found</p>
    <h1>This publication is not on the shelf.</h1>
    <p>It may have been deleted, or it was published in a different browser. Uploaded publications are stored only on the device that added them.</p>
    <a class="btn btn--primary" href="#/explore">Explore</a>
  </div>`;
  return null;
}

