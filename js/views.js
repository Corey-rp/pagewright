// Page views. Each view renders into `main` and may return a cleanup function.
import { esc, icon, formatDate, formatBytes, setTitle, toast, siteBase, $, $$ } from './ui.js';
import {
  cloudMode, cloud, getUser, getAllPubs, getPub, viewCount, deletePub, updatePub, publish,
  canDownload, maxFileBytes, CATEGORIES,
} from './data.js';
import { openDownloadDialog } from './download.js';
import { shareMarkup, bindShare } from './share.js';
import { ACCEPT, processFile, makeCover, classify, formatDuration, MediaError } from './media.js';
import { Reader } from './reader.js';
import { VideoPlayer } from './player.js';

const pubMeta = (p) => [p.publisher, p.kind === 'video' ? 'Video' : (p.pages ? `${p.pages} page${p.pages === 1 ? '' : 's'}` : '')].filter(Boolean).join(', ');

function coverHtml(p, { eager = false } = {}) {
  const badge = p.source === 'local' ? '<span class="badge">On this device</span>'
    : p.status === 'draft' ? '<span class="badge">Draft</span>' : '';
  return `<div class="cover ${p.kind === 'video' ? 'cover--video' : ''}">${badge}
    ${p.coverUrl ? `<img src="${esc(p.coverUrl)}" alt="" ${eager ? '' : 'loading="lazy"'} decoding="async">` : ''}
    ${p.kind === 'video' ? `<span class="cover__play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg></span>` : ''}</div>`;
}

const cardHtml = (p, tag = 'h2') => `
  <article class="card"><a href="#/doc/${esc(p.id)}">
    ${coverHtml(p)}
    <span class="kicker">${esc(p.category || 'Other')}</span>
    <${tag}>${esc(p.title)}</${tag}>
    <p class="meta">${esc(pubMeta(p))}</p>
  </a></article>`;

const RETURN_KEY = 'pw:return';
export function rememberReturn(route) {
  try { sessionStorage.setItem(RETURN_KEY, route); } catch { /* storage blocked */ }
}
export function takeReturn() {
  try { const r = sessionStorage.getItem(RETURN_KEY); sessionStorage.removeItem(RETURN_KEY); return r; } catch { return null; }
}

/** Renders a sign-in prompt unless someone is signed in. Returns the user or null. */
async function requireUser(main, { title, lede, returnTo }) {
  if (!cloudMode) { needsCloud(main, title); return null; }
  const user = await getUser();
  if (user) return user;
  rememberReturn(returnTo);
  main.innerHTML = `
  <div class="wrap gate">
    <p class="kicker">Sign in required</p>
    <h1>${esc(title)}</h1>
    <p>${esc(lede)}</p>
    <div class="gate__actions"><a class="btn btn--primary" href="#/signin">Sign in</a><a class="text-link" href="#/signin/create">Create a free account</a></div>
  </div>`;
  return null;
}

function needsCloud(main, title) {
  main.innerHTML = `
  <div class="wrap gate">
    <p class="kicker">Local-only mode</p>
    <h1>${esc(title)}</h1>
    <p>Accounts and public publishing need the Supabase backend, which this copy of Pagewright is not connected to yet. Everything else works in this browser. Site owners: see SETUP-SUPABASE.md.</p>
    <a class="btn btn--primary" href="#/upload">Publish</a>
  </div>`;
}

const localNotice = () => (cloudMode ? '' : `<p class="mode-note">${icon('book')}<span><strong>Local-only mode.</strong> This site is not connected to a cloud backend, so publications are saved in this browser and links open them on this device only.</span></p>`);

// ------------------------------------------------------------------ home
export async function home(main) {
  setTitle('');
  main.innerHTML = `
  <section class="hero" aria-labelledby="hero-title">
    <img class="hero__img" src="images/hero-magazine-coffee.jpg" alt="An open magazine beside a cup of black coffee and white tulips on a pale table" fetchpriority="high">
    <div class="hero__copy">
      <p class="kicker">PDFs, photos and video, set as flipbooks</p>
      <h1 class="hero__title" id="hero-title">Print that turns <em>its own</em> pages.</h1>
      <p class="hero__lede">Drop in a PDF, a stack of photos or a short video. Pagewright sets it as a flipbook with a real page curl, ready to read, share and embed.</p>
      <div class="hero__actions">
        <a class="btn btn--primary" href="#/upload">Publish</a>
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
      <h2 class="how__title" id="how-title">From files to page-turner.</h2>
      <ol class="steps">
        <li><h3>Drop in your files</h3><p>PDFs, JPEG, PNG, WebP, GIF or AVIF photos, and MP4, WebM or MOV video. Mix them and put the pages in any order.</p></li>
        <li><h3>Pagewright sets the pages</h3><p>${cloudMode
          ? 'Pages are prepared in your browser, then published to the shelf under your name. Videos play right on the page.'
          : 'Every page is prepared in your browser and kept there. Videos play right on the page.'}</p></li>
        <li><h3>Share it or embed it</h3><p>Copy a link, post it, or paste an embed code into any site. Readers turn pages with a drag, a tap or the arrow keys.</p></li>
      </ol>
    </div>
  </section>

  <section class="section">
    <div class="closing wrap">
      <div class="closing__copy">
        ${cloudMode
          ? `<h2>Anyone can read. Only you can edit.</h2>
             <p>Sign in with your email and password, publish, and send the link to anyone. You can retitle or delete your publications at any time.</p>`
          : `<h2>Your files stay yours.</h2>
             <p>No account and no upload server. Publications you add are kept in this browser's storage until you delete them.</p>`}
        <a class="btn btn--primary" href="#/upload">Publish</a>
      </div>
      <img src="images/open-book-chair.jpg" alt="A photo book lying open on an upholstered chair">
    </div>
  </section>`;
  const pubs = await getAllPubs();
  const shelf = $('[data-shelf]', main);
  if (!shelf) return;
  shelf.innerHTML = pubs.slice(0, 3).map((p, i) => `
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
      <p>${cloudMode ? 'Everything published on Pagewright, newest first, plus the sample publications.' : 'Sample publications anyone can open, plus anything you have published in this browser.'}</p>
    </header>
    <div class="filters">
      <div class="search">
        ${icon('search')}
        <label class="vh" for="q">Search publications</label>
        <input id="q" type="search" placeholder="Search titles and descriptions" value="${esc(exploreState.q)}" autocomplete="off">
      </div>
      <div class="chips" role="group" aria-label="Filter by category"></div>
    </div>
    <div class="grid" aria-live="polite" aria-busy="true"></div>
  </div>`;
  const chips = $('.chips', main);
  const grid = $('.grid', main);
  const all = await getAllPubs();
  const cats = ['All', ...new Set([...all.map((p) => p.category).filter(Boolean)])];
  if (!cats.includes(exploreState.cat)) exploreState.cat = 'All';
  let seq = 0;
  let timer;
  const drawChips = () => {
    chips.innerHTML = cats.map((c) => `<button class="chip" type="button" aria-pressed="${c === exploreState.cat}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
  };
  const draw = async () => {
    const my = ++seq;
    grid.setAttribute('aria-busy', 'true');
    const list = (exploreState.q || exploreState.cat !== 'All') ? await getAllPubs({ q: exploreState.q, category: exploreState.cat }) : all;
    if (my !== seq) return;
    grid.setAttribute('aria-busy', 'false');
    grid.innerHTML = list.length ? list.map((p) => cardHtml(p)).join('')
      : `<div class="empty"><h2>Nothing matches yet.</h2><p>Try another word or category, or <a href="#/upload">publish something</a> of your own.</p></div>`;
  };
  drawChips();
  draw();
  $('#q', main).addEventListener('input', (e) => {
    exploreState.q = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(draw, cloudMode ? 250 : 0);
  });
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    exploreState.cat = b.dataset.cat;
    drawChips();
    draw();
    $(`[data-cat="${CSS.escape(exploreState.cat)}"]`, chips)?.focus();
  });
  return () => clearTimeout(timer);
}

// ------------------------------------------------------------------ upload
export async function upload(main) {
  setTitle('Publish');
  const user = cloudMode ? await requireUser(main, {
    title: 'Sign in to publish.',
    lede: 'Reading is open to everyone. To publish, sign in with your email and password, or create a free account.',
    returnTo: '#/upload',
  }) : null;
  if (cloudMode && !user) return null;
  const limitMb = Math.round(maxFileBytes / 1024 / 1024);

  main.innerHTML = `
  <div class="wrap">
    <header class="page-head">
      <h1>Publish</h1>
      <p>${cloudMode
        ? `Add PDFs, photos and videos, put the pages in order, and publish as <a href="#/u/${esc(user.profile?.handle || '')}">${esc(user.profile?.display_name || user.email)}</a>. Pages are prepared in your browser before upload.`
        : 'Add PDFs, photos and videos and put the pages in order. Everything is prepared and stored in this browser.'}</p>
    </header>
    ${localNotice()}
    <form class="upload" novalidate>
      <div class="upload__files">
        <label class="dropzone" for="file">
          <input id="file" name="file" type="file" multiple accept="${ACCEPT}">
          <span class="dropzone__body">
            ${icon('upload', 'dropzone__icon')}
            <strong>Drop files here</strong>
            <span class="meta">or click to choose. PDF, JPEG, PNG, WebP, GIF, AVIF, MP4, WebM or MOV. Up to ${limitMb} MB per file.</span>
          </span>
        </label>
        <p class="prep meta" aria-live="polite" hidden></p>
        <ul class="file-errors" role="alert"></ul>
        <div class="pages-panel" hidden>
          <div class="pages-panel__head">
            <h2>Pages</h2>
            <span class="meta" data-count></span>
          </div>
          <p class="meta">Drag to reorder, or use the arrow buttons. The first page is the cover.</p>
          <ol class="page-list"></ol>
          <p class="vh" aria-live="assertive" data-announce></p>
        </div>
      </div>
      <div class="form">
        <fieldset class="field kind-choice" hidden>
          <legend>Publish as</legend>
          <label class="radio"><input type="radio" name="kind" value="video" checked><span>Standalone video<small>Its own page with a video player, share link and embed.</small></span></label>
          <label class="radio"><input type="radio" name="kind" value="book"><span>Flipbook<small>A one-page flipbook with the video on the page.</small></span></label>
        </fieldset>
        <div class="field"><label for="title">Title</label><input id="title" name="title" type="text" required maxlength="140"></div>
        <div class="field"><label for="desc">Description</label><textarea id="desc" name="description" maxlength="1200"></textarea></div>
        <div class="row">
          <div class="field"><label for="cat">Category</label>
            <select id="cat" name="category">${CATEGORIES.map((c) => `<option>${esc(c)}</option>`).join('')}</select></div>
          ${cloudMode ? '' : '<div class="field"><label for="publisher">Publisher</label><input id="publisher" name="publisher" type="text" maxlength="80"></div>'}
        </div>
        <fieldset class="field">
          <legend class="vh">Permissions</legend>
          <label class="toggle"><span>Allow download<small>Readers can save the publication as a PDF, and the original file when it is a single PDF or a video.</small></span><input type="checkbox" name="allowDownload" checked></label>
          <label class="toggle"><span>Allow sharing<small>Show share links and embed code.</small></span><input type="checkbox" name="allowShare" checked></label>
        </fieldset>
        <p class="form-error" role="alert" hidden></p>
        <div class="progress" hidden>
          <span class="meta" aria-live="polite"></span>
          <div class="progress__bar" role="progressbar" aria-label="Overall progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div>
        </div>
        <div><button class="btn btn--primary" type="submit">Publish</button></div>
      </div>
    </form>
  </div>`;

  const form = $('form', main);
  const input = $('#file', main);
  const zone = $('.dropzone', main);
  const errEl = $('.form-error', main);
  const fileErrs = $('.file-errors', main);
  const prep = $('.prep', main);
  const panel = $('.pages-panel', main);
  const list = $('.page-list', main);
  const announce = $('[data-announce]', main);
  const kindBox = $('.kind-choice', main);
  const prog = $('.progress', main);
  let pages = [];
  let busy = false;
  let preparing = Promise.resolve();
  let destroyed = false;
  const urls = new Map();
  const thumbUrl = (p) => {
    if (!urls.has(p)) urls.set(p, p.thumb ? URL.createObjectURL(p.thumb) : '');
    return urls.get(p);
  };

  const showError = (msg) => { errEl.textContent = msg; errEl.hidden = !msg; };
  const addFileError = (msg) => { const li = document.createElement('li'); li.textContent = msg; fileErrs.append(li); };

  const drawList = (focusIdx = null, focusAct = null) => {
    panel.hidden = !pages.length;
    $('[data-count]', main).textContent = `${pages.length} page${pages.length === 1 ? '' : 's'}`;
    kindBox.hidden = !(pages.length === 1 && pages[0].type === 'video');
    list.innerHTML = pages.map((p, i) => `
      <li class="page-row" draggable="true" data-i="${i}">
        <span class="page-row__grip" aria-hidden="true"></span>
        <span class="page-row__thumb ${p.type === 'video' ? 'is-video' : ''}">${thumbUrl(p) ? `<img src="${thumbUrl(p)}" alt="">` : ''}</span>
        <span class="page-row__text">
          <strong>${i + 1}. ${esc(p.label)}</strong>
          <span class="meta">${p.type === 'video' ? `Video${p.duration ? `, ${formatDuration(p.duration)}` : ''}` : 'Image'}${p.width ? `, ${p.width} x ${p.height}` : ''}, ${formatBytes(p.blob.size)}</span>
          ${p.warning ? `<span class="page-row__warn">${esc(p.warning)}</span>` : ''}
          <span class="page-row__bar" hidden><span></span></span>
        </span>
        <span class="page-row__tools">
          <button class="icon-btn" type="button" data-move="-1" aria-label="Move ${esc(p.label)} up" ${i === 0 ? 'disabled' : ''}>${icon('chevron-left', 'icon--up')}</button>
          <button class="icon-btn" type="button" data-move="1" aria-label="Move ${esc(p.label)} down" ${i === pages.length - 1 ? 'disabled' : ''}>${icon('chevron-right', 'icon--down')}</button>
          <button class="icon-btn" type="button" data-remove aria-label="Remove ${esc(p.label)}">${icon('close')}</button>
        </span>
      </li>`).join('');
    if (focusIdx !== null) {
      const row = list.children[Math.min(focusIdx, pages.length - 1)];
      const target = row && ($(`[data-move="${focusAct}"]:not([disabled])`, row) || $('[data-move]:not([disabled])', row) || $('[data-remove]', row));
      target?.focus();
    }
  };

  const move = (from, to) => {
    if (to < 0 || to >= pages.length || from === to) return;
    const [p] = pages.splice(from, 1);
    pages.splice(to, 0, p);
  };

  list.addEventListener('click', (e) => {
    if (busy) return;
    const row = e.target.closest('.page-row');
    if (!row) return;
    const i = Number(row.dataset.i);
    const mv = e.target.closest('[data-move]');
    if (mv) {
      const dir = Number(mv.dataset.move);
      move(i, i + dir);
      drawList(i + dir, mv.dataset.move);
      announce.textContent = `${pages[i + dir].label} moved to position ${i + dir + 1} of ${pages.length}.`;
    } else if (e.target.closest('[data-remove]')) {
      const [gone] = pages.splice(i, 1);
      if (urls.get(gone)) URL.revokeObjectURL(urls.get(gone));
      urls.delete(gone);
      drawList(i, '1');
      announce.textContent = `${gone.label} removed.`;
      if (!pages.length) input.focus();
    }
  });
  let dragFrom = null;
  list.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.page-row');
    if (!row || busy) { e.preventDefault(); return; }
    dragFrom = Number(row.dataset.i);
    row.classList.add('is-dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(dragFrom));
  });
  list.addEventListener('dragover', (e) => {
    if (dragFrom === null) return;
    e.preventDefault();
    $$('.page-row', list).forEach((r) => r.classList.toggle('is-target', r === e.target.closest('.page-row')));
  });
  list.addEventListener('drop', (e) => {
    if (dragFrom === null) return;
    e.preventDefault();
    const row = e.target.closest('.page-row');
    if (row) {
      const to = Number(row.dataset.i);
      move(dragFrom, to);
      announce.textContent = `Moved to position ${to + 1} of ${pages.length}.`;
    }
    dragFrom = null;
    drawList();
  });
  list.addEventListener('dragend', () => { dragFrom = null; $$('.page-row', list).forEach((r) => r.classList.remove('is-dragging', 'is-target')); });

  const addFiles = (files) => {
    showError('');
    fileErrs.innerHTML = '';
    const arr = [...files];
    preparing = preparing.then(async () => {
      for (const f of arr) {
        if (destroyed) return;
        try {
          classify(f);
          if (f.size > maxFileBytes && classify(f).kind !== 'image') {
            const kind = classify(f).kind;
            if (kind === 'video' || !cloudMode) {
              addFileError(`"${f.name}" is ${(f.size / 1024 / 1024).toFixed(1)} MB. Files can be up to ${limitMb} MB each${kind === 'video' ? '. Trim the video or export it at a lower bitrate (for example 720p H.264 MP4)' : ''}.`);
              continue;
            }
          }
          prep.hidden = false;
          prep.textContent = `Preparing ${f.name}`;
          const made = await processFile(f, {
            maxBytes: maxFileBytes,
            onStep: (i, n) => { prep.textContent = `Preparing ${f.name}: page ${i} of ${n}`; },
          });
          made.forEach((p) => { p.file = f; });
          pages.push(...made);
          drawList();
          const t = $('#title', main);
          if (!t.value) t.value = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
        } catch (err) {
          if (!(err instanceof MediaError)) console.error(err);
          addFileError(err?.message || `"${f.name}" could not be prepared.`);
        }
      }
      prep.hidden = true;
    });
  };
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach((t) => zone.addEventListener(t, () => zone.classList.remove('is-over')));
  zone.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    await preparing;
    if (!pages.length) { showError('Add at least one file first.'); input.focus(); return; }
    const data = new FormData(form);
    const title = String(data.get('title') || '').trim();
    if (!title) { showError('Give the publication a title.'); $('#title', main).focus(); return; }
    const kind = pages.length === 1 && pages[0].type === 'video' && data.get('kind') === 'video' ? 'video' : 'book';

    // The original file is offered for download when the publication is one PDF or one video.
    const sources = new Set(pages.map((p) => p.file));
    let original = null;
    const only = sources.size === 1 ? pages[0].file : null;
    if (only && only.size <= maxFileBytes) {
      const info = classify(only);
      if (info.kind === 'pdf' || (info.kind === 'video' && pages.length === 1)) {
        original = { blob: only, mime: info.mime, ext: info.ext, name: only.name };
      }
    }

    busy = true;
    showError('');
    const btn = $('button[type="submit"]', form);
    btn.disabled = true;
    form.classList.add('is-busy');
    prog.hidden = false;
    const label = $('.meta', prog);
    const bar = $('.progress__bar span', prog);
    const barEl = $('.progress__bar', prog);
    $$('.page-row__bar', list).forEach((b) => { b.hidden = false; });
    try {
      label.textContent = 'Making the cover';
      const cover = await makeCover(pages[0]);
      if (!cover) throw new Error('Could not make a cover image from the first page.');
      label.textContent = cloudMode ? 'Uploading' : 'Saving to this browser';
      const id = await publish({
        kind, title,
        description: String(data.get('description') || '').trim(),
        category: String(data.get('category') || 'Other'),
        publisher: String(data.get('publisher') || '').trim(),
        allowDownload: data.get('allowDownload') === 'on',
        allowShare: data.get('allowShare') === 'on',
      }, pages, cover, original, ({ index, loaded, total, overall }) => {
        const pct = Math.round(overall * 100);
        bar.style.width = `${pct}%`;
        barEl.setAttribute('aria-valuenow', String(pct));
        label.textContent = `${cloudMode ? 'Uploading' : 'Saving'}: ${pct}%`;
        if (typeof index === 'number') {
          const rb = $(`.page-row[data-i="${index}"] .page-row__bar span`, list);
          if (rb) rb.style.width = `${Math.round((loaded / (total || 1)) * 100)}%`;
        }
      });
      toast('Published');
      location.hash = `#/doc/${id}`;
    } catch (err) {
      console.error(err);
      showError(`Could not publish. ${err?.message || ''} Nothing was saved, so you can try again.`);
      btn.disabled = false;
      form.classList.remove('is-busy');
      prog.hidden = true;
      $$('.page-row__bar', list).forEach((b) => { b.hidden = true; });
      busy = false;
    }
  });

  return () => {
    destroyed = true;
    urls.forEach((u) => u && URL.revokeObjectURL(u));
  };
}

// ------------------------------------------------------------------ publication page
export async function doc(main, id) {
  const p = await getPub(id).catch((err) => { console.error(err); return null; });
  if (!p) return notFound(main);
  setTitle(p.title);
  const user = p.source === 'cloud' ? await getUser() : null;
  const isOwner = p.source === 'local' || (user && user.id === p.owner);
  const canShare = p.allowShare !== false && p.status !== 'draft';
  const isVideo = p.kind === 'video';
  const by = p.publisherHandle
    ? `<a href="#/u/${esc(p.publisherHandle)}">${esc(p.publisher)}</a>`
    : esc(p.publisher || 'Independent');
  const format = p.format === 'pdf' ? 'PDF' : isVideo ? 'Video' : 'Flipbook';
  main.innerHTML = `
  <article class="wrap doc">
    <div class="doc__cover"><a href="#/read/${esc(p.id)}" aria-label="${isVideo ? 'Watch' : 'Read'} ${esc(p.title)}">${coverHtml(p, { eager: true })}</a></div>
    <div>
      <p class="kicker">${esc(p.category || 'Other')}</p>
      <h1 class="doc__title">${esc(p.title)}</h1>
      <p class="doc__byline">Published by ${by}${p.date ? `, ${esc(formatDate(p.date))}` : ''}</p>
      <dl class="doc__facts">
        <div><dt>${isVideo ? 'Type' : 'Pages'}</dt><dd>${isVideo ? 'Video' : (p.pages || '-')}</dd></div>
        <div><dt>${p.source === 'cloud' ? 'Views' : 'Views here'}</dt><dd>${Number(viewCount(p) || 0).toLocaleString()}</dd></div>
        <div><dt>Format</dt><dd>${format}</dd></div>
      </dl>
      ${p.description ? `<p class="doc__desc">${esc(p.description)}</p>` : ''}
      <div class="doc__actions">
        <a class="btn btn--primary" href="#/read/${esc(p.id)}">${icon('book')}${isVideo ? 'Watch' : 'Read'}</a>
        ${canDownload(p, user) ? `<button class="btn" type="button" data-download>${icon('download')}Download</button>` : ''}
        ${p.source === 'cloud' && isOwner ? '<a class="btn" href="#/me">Edit</a>' : ''}
        ${isOwner ? `<button class="btn btn--danger" type="button" data-delete>${icon('trash')}Delete</button>` : ''}
      </div>
      ${p.source === 'local' ? '<p class="doc__note">Stored in this browser. View counts are counted on this device only.</p>'
        : p.source === 'sample' ? '<p class="doc__note">View counts are counted on this device only.</p>'
        : p.status === 'draft' ? '<p class="doc__note">This is an unfinished draft (an upload that did not complete). Only you can see it. Delete it and publish again.</p>' : ''}
      ${canShare ? shareMarkup(p) : ''}
      ${p.credits?.length ? `<div class="doc__credits"><p class="footer-heading">Photography in this publication</p><ul>
        ${p.credits.map((c) => `<li><a href="${esc(c.page)}" rel="noopener">${esc(c.name)}</a> on Unsplash</li>`).join('')}</ul></div>` : ''}
    </div>
  </article>`;
  bindShare(main);
  $('[data-download]', main)?.addEventListener('click', () => openDownloadDialog(p, document.body, user));
  $('[data-delete]', main)?.addEventListener('click', async (e) => {
    const where = p.source === 'local' ? 'from this browser' : 'for everyone';
    if (!window.confirm(`Delete "${p.title}" ${where}? This cannot be undone.`)) return;
    e.currentTarget.disabled = true;
    try {
      await deletePub(p);
      toast('Publication deleted');
      location.hash = p.source === 'cloud' ? '#/me' : '#/explore';
    } catch (err) {
      e.currentTarget.disabled = false;
      toast(`Could not delete: ${err.message}`);
    }
  });
}

// ------------------------------------------------------------------ reader / embed
export async function read(main, id, page, embed = false) {
  const p = await getPub(id).catch((err) => { console.error(err); return null; });
  if (!p) {
    if (embed) { main.innerHTML = '<p class="notice wrap">This publication is not available.</p>'; return null; }
    return notFound(main);
  }
  setTitle(p.title);
  const viewer = p.kind === 'video'
    ? new VideoPlayer(main, p, { embed })
    : new Reader(main, p, { embed, startPage: Math.max(0, (Number(page) || 1) - 1) });
  viewer.init();
  return () => viewer.destroy();
}

// ------------------------------------------------------------------ usernames
const HANDLE_RE = /^[a-z0-9_]{3,30}$/;
const RANDOM_HANDLE_RE = /^reader_[0-9a-f]{8}$/;
const HANDLE_RULE = '3 to 30 lowercase letters, numbers or underscores.';

/**
 * Live username check: lowercases as you type and, 400ms after the last key, asks whether the
 * name is free. Returns { state(): 'ok'|'taken'|'invalid'|'checking'|'error'|'empty', ready() }.
 * `mine` is the user's current handle (always counts as available).
 */
function bindUsernameCheck(input, out, { mine: mineOpt = '', onChange } = {}) {
  const mineNow = () => (typeof mineOpt === 'function' ? mineOpt() : mineOpt);
  let state = input.value ? 'checking' : 'empty';
  let seq = 0;
  let timer;
  let pending = Promise.resolve();
  const show = (st, text) => {
    state = st;
    out.textContent = text;
    out.dataset.state = st;
    input.setAttribute('aria-invalid', String(st === 'taken' || st === 'invalid'));
    onChange?.(st, input.value);
  };
  const run = () => {
    const v = input.value;
    const my = ++seq;
    if (!v) { show('empty', ''); return Promise.resolve(); }
    if (!HANDLE_RE.test(v)) { show('invalid', `Use ${HANDLE_RULE}`); return Promise.resolve(); }
    const mine = mineNow();
    if (mine && v === mine) { show('ok', 'This is your current username.'); return Promise.resolve(); }
    show('checking', 'Checking...');
    pending = cloud().then((c) => c.isHandleAvailable(v, mine)).then((free) => {
      if (my === seq) show(free ? 'ok' : 'taken', free ? 'Available' : 'Taken');
    }).catch(() => { if (my === seq) show('error', 'Could not check right now. You can still try.'); });
    return pending;
  };
  input.addEventListener('input', () => {
    const pos = input.selectionStart;
    const clean = input.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (clean !== input.value) { input.value = clean; try { input.setSelectionRange(pos, pos); } catch { /* not focusable */ } }
    clearTimeout(timer);
    seq++;
    if (!clean) { show('empty', ''); return; }
    show('checking', 'Checking...');
    timer = setTimeout(run, 400);
  });
  if (input.value) run();
  return {
    state: () => state,
    /** Runs any pending check now and resolves with the final state. */
    async ready() { if (state === 'checking') { clearTimeout(timer); await run(); } return state; },
  };
}

// ------------------------------------------------------------------ sign in
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function authMessage(ex) {
  const m = ex?.message || '';
  if (/invalid login credentials/i.test(m)) return 'That email and password do not match. Check them, or reset your password.';
  if (/email not confirmed/i.test(m)) return 'Confirm your email first: open the link we sent when you created the account.';
  if (/already registered|already exists/i.test(m)) return 'An account with this email already exists. Sign in instead.';
  if (/rate|too many|seconds/i.test(m)) return 'Too many attempts or emails in a short time. Wait a minute and try again.';
  if (/password/i.test(m) && /(short|least|weak|characters)/i.test(m)) return m;
  return m ? `Something went wrong. ${m}` : 'Something went wrong. Try again.';
}

export async function signin(main, initialMode = 'signin') {
  setTitle('Sign in');
  if (!cloudMode) { needsCloud(main, 'Sign in'); return null; }
  const user = await getUser();
  if (user) {
    main.innerHTML = `
    <div class="wrap gate">
      <p class="kicker">Signed in</p>
      <h1>You are signed in.</h1>
      <p>As ${esc(user.email)}${user.profile ? `, publishing as ${esc(user.profile.display_name || user.profile.handle)}` : ''}.</p>
      <div class="gate__actions"><a class="btn btn--primary" href="#/upload">Publish</a><a class="text-link" href="#/me">My publications</a></div>
    </div>`;
    return null;
  }

  let mode = initialMode; // 'signin' | 'signup' | 'reset' | 'link'
  const copy = {
    signin: { kicker: 'Sign in', h: 'Welcome back.', p: 'Sign in with your email and password.', btn: 'Sign in' },
    signup: { kicker: 'Create account', h: 'Start publishing.', p: 'Create an account with your email and a password of at least 8 characters.', btn: 'Create account' },
    reset: { kicker: 'Reset password', h: 'Forgot your password?', p: 'We will email you a link to set a new one. Open it in this browser.', btn: 'Email me a reset link' },
    link: { kicker: 'Email link', h: 'Sign in without a password.', p: 'We will email you a sign-in link. Open it in this browser on this device.', btn: 'Email me a link' },
  };

  const render = () => {
    const c = copy[mode];
    const needsPw = mode === 'signin' || mode === 'signup';
    main.innerHTML = `
    <div class="wrap gate">
      <p class="kicker">${c.kicker}</p>
      <h1>${c.h}</h1>
      <p>${c.p}</p>
      <form class="form gate__form" novalidate>
        <div class="field"><label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" required></div>
        ${mode === 'signup' ? `<div class="field"><label for="username">Username</label>
          <input id="username" name="username" type="text" maxlength="30" autocomplete="username" autocapitalize="none" spellcheck="false" required aria-describedby="username-hint username-status">
          <span class="hint" id="username-hint">3 to 30 lowercase letters, numbers or underscores. This is your public profile link.</span>
          <span class="username-status" id="username-status" aria-live="polite"></span></div>` : ''}
        ${needsPw ? `<div class="field"><label for="password">Password</label><input id="password" name="password" type="password" minlength="8" autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" required></div>` : ''}
        <p class="form-error" role="alert" hidden></p>
        <div><button class="btn btn--primary" type="submit">${c.btn}</button></div>
      </form>
      <div class="gate__actions">
        ${mode !== 'signin' ? '<button class="text-link" type="button" data-mode="signin">Sign in with a password</button>' : ''}
        ${mode !== 'signup' ? '<button class="text-link" type="button" data-mode="signup">Create an account</button>' : ''}
        ${mode === 'signin' ? '<button class="text-link" type="button" data-mode="reset">Forgot password?</button>' : ''}
        ${mode !== 'link' ? '<button class="text-link" type="button" data-mode="link">Email me a sign-in link instead</button>' : ''}
      </div>
    </div>`;
    main.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
      const typed = $('#email', main)?.value || '';
      mode = b.dataset.mode; render();
      $('#email', main).value = typed;
      $('#email', main).focus();
    }));
    const form = $('form', main);
    const err = $('.form-error', main);
    const fail = (msg, field = '#email') => { err.textContent = msg; err.hidden = false; $(field, main)?.focus(); };
    const uCheck = mode === 'signup' ? bindUsernameCheck($('#username', main), $('#username-status', main)) : null;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const email = String(fd.get('email') || '').trim();
      const password = String(fd.get('password') || '');
      if (!EMAIL_RE.test(email)) return fail('Enter a valid email address.');
      let username = '';
      if (uCheck) {
        username = String(fd.get('username') || '').trim();
        if (!HANDLE_RE.test(username)) return fail(`Choose a username: ${HANDLE_RULE}`, '#username');
        const st = await uCheck.ready();
        if (st === 'taken') return fail('That username is taken. Try another one.', '#username');
      }
      if (needsPw && password.length < (mode === 'signup' ? 8 : 1)) return fail(mode === 'signup' ? 'Use at least 8 characters for your password.' : 'Enter your password.', '#password');
      const btn = $('button[type=submit]', form);
      btn.disabled = true; err.hidden = true;
      try {
        const cl = await cloud();
        if (mode === 'signin') {
          await cl.signInWithPassword(email, password);
          location.hash = takeReturn() || '#/me';
          return;
        }
        if (mode === 'signup') {
          const { needsConfirm } = await cl.signUp(email, password, siteBase(), username);
          if (!needsConfirm) { location.hash = takeReturn() || '#/settings'; return; }
          sent('Confirm your email', 'One more step.', `We sent a confirmation link to <strong>${esc(email)}</strong>. Open it, then come back here and sign in with your password.`);
          return;
        }
        if (mode === 'reset') {
          await cl.sendPasswordReset(email, siteBase());
          sent('Check your email', 'A reset link is on its way.', `If <strong>${esc(email)}</strong> has an account, the link will arrive in a minute. Open it in this browser to choose a new password.`);
          return;
        }
        await cl.signIn(email, siteBase());
        sent('Check your email', 'A sign-in link is on its way.', `We sent it to <strong>${esc(email)}</strong>. Open it in this browser to finish signing in. Check spam if it does not arrive.`);
      } catch (ex) {
        btn.disabled = false;
        fail(authMessage(ex));
      }
    });
  };

  const sent = (kicker, h, p) => {
    main.querySelector('.gate').innerHTML = `
      <p class="kicker">${kicker}</p>
      <h1>${h}</h1>
      <p>${p}</p>
      <div class="gate__actions"><a class="text-link" href="#/signin">Back to sign in</a><a class="text-link" href="#/explore">Keep browsing</a></div>`;
  };

  render();
  return null;
}

/** Shown after opening a password-reset link (Supabase fires PASSWORD_RECOVERY). */
export async function newPassword(main) {
  setTitle('Choose a new password');
  if (!cloudMode) { needsCloud(main, 'Sign in'); return null; }
  const user = await getUser();
  if (!user) {
    main.innerHTML = `
    <div class="wrap gate">
      <p class="kicker">Reset password</p>
      <h1>This reset link has expired.</h1>
      <p>Reset links work once, in the browser that asked for them. Request a new one.</p>
      <div class="gate__actions"><a class="btn btn--primary" href="#/signin">Back to sign in</a></div>
    </div>`;
    return null;
  }
  main.innerHTML = `
  <div class="wrap gate">
    <p class="kicker">Reset password</p>
    <h1>Choose a new password.</h1>
    <p>For ${esc(user.email)}. Use at least 8 characters.</p>
    <form class="form gate__form" novalidate>
      <div class="field"><label for="password">New password</label><input id="password" name="password" type="password" minlength="8" autocomplete="new-password" required></div>
      <p class="form-error" role="alert" hidden></p>
      <div><button class="btn btn--primary" type="submit">Save password</button></div>
    </form>
  </div>`;
  const form = $('form', main);
  const err = $('.form-error', main);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = String(new FormData(form).get('password') || '');
    if (password.length < 8) { err.textContent = 'Use at least 8 characters.'; err.hidden = false; return; }
    const btn = $('button[type=submit]', form);
    btn.disabled = true; err.hidden = true;
    try {
      await (await cloud()).updatePassword(password);
      toast('Password saved');
      location.hash = '#/me';
    } catch (ex) {
      btn.disabled = false;
      err.textContent = authMessage(ex); err.hidden = false;
    }
  });
  return null;
}

// ------------------------------------------------------------------ my publications
export async function me(main) {
  setTitle('My publications');
  const user = await requireUser(main, { title: 'Sign in to see your publications.', lede: 'Your publications, with edit and delete, are here once you sign in.', returnTo: '#/me' });
  if (!user) return null;
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head">
      <h1>My publications</h1>
      <p>Edit titles, descriptions and permissions, or delete what you no longer want public. <a href="#/u/${esc(user.profile?.handle || '')}">View your public profile</a>.</p>
      ${RANDOM_HANDLE_RE.test(user.profile?.handle || '') ? '<p class="username-prompt">Choose a username so people can find your profile. <a class="text-link" href="#/settings">Choose a username</a></p>' : ''}
    </header>
    <div class="mine" aria-live="polite"><p class="notice">Loading</p></div>
  </div>`;
  const box = $('.mine', main);
  let pubs = [];
  try { pubs = await (await cloud()).myPubs(); } catch (err) { box.innerHTML = `<p class="notice">Could not load your publications. ${esc(err.message)}</p>`; return null; }
  const row = (p) => `
    <li class="mine__item" data-id="${esc(p.id)}">
      <a class="mine__cover" href="#/doc/${esc(p.id)}" tabindex="-1" aria-hidden="true">${coverHtml(p)}</a>
      <div class="mine__body">
        <p class="kicker">${esc(p.category)}${p.status === 'draft' ? ' / Draft' : ''}</p>
        <h2><a href="#/doc/${esc(p.id)}">${esc(p.title)}</a></h2>
        <p class="meta">${esc(p.kind === "video" ? "Video" : `${p.pages} ${p.pages === 1 ? "page" : "pages"}`)}, ${Number(p.views).toLocaleString()} ${Number(p.views) === 1 ? "view" : "views"}, ${esc(formatDate(p.date))}</p>
        <div class="mine__actions">
          <button class="btn btn--small" type="button" data-edit aria-expanded="false">Edit</button>
          <button class="btn btn--small btn--danger" type="button" data-del>${icon('trash')}Delete</button>
        </div>
        <form class="form mine__form" hidden novalidate>
          <div class="field"><label for="t-${esc(p.id)}">Title</label><input id="t-${esc(p.id)}" name="title" type="text" maxlength="140" required value="${esc(p.title)}"></div>
          <div class="field"><label for="d-${esc(p.id)}">Description</label><textarea id="d-${esc(p.id)}" name="description" maxlength="1200">${esc(p.description)}</textarea></div>
          <div class="field"><label for="c-${esc(p.id)}">Category</label>
            <select id="c-${esc(p.id)}" name="category">${[...new Set([...CATEGORIES, p.category])].map((c) => `<option ${c === p.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
          <fieldset class="field"><legend class="vh">Permissions</legend>
            <label class="toggle"><span>Allow download<small>${p.hasOriginal ? 'Readers can save it as a PDF and download the original file.' : 'Readers can save it as a PDF.'}</small></span><input type="checkbox" name="allowDownload" ${p.allowDownloadSetting ? 'checked' : ''}></label>
            <label class="toggle"><span>Allow sharing</span><input type="checkbox" name="allowShare" ${p.allowShare ? 'checked' : ''}></label>
          </fieldset>
          <p class="form-error" role="alert" hidden></p>
          <div class="mine__actions"><button class="btn btn--primary btn--small" type="submit">Save</button><button class="btn btn--small" type="button" data-cancel>Cancel</button></div>
        </form>
      </div>
    </li>`;
  const draw = () => {
    box.innerHTML = pubs.length ? `<ul class="mine__list">${pubs.map(row).join('')}</ul>`
      : '<div class="empty"><h2>Nothing published yet.</h2><p><a href="#/upload">Publish your first one</a>.</p></div>';
  };
  draw();
  box.addEventListener('click', async (e) => {
    const item = e.target.closest('.mine__item');
    if (!item) return;
    const p = pubs.find((x) => x.id === item.dataset.id);
    const form = $('.mine__form', item);
    const editBtn = $('[data-edit]', item);
    if (e.target.closest('[data-edit]') || e.target.closest('[data-cancel]')) {
      const open = form.hidden;
      form.hidden = !open;
      editBtn.setAttribute('aria-expanded', String(open));
      if (open) $('input[name="title"]', form).focus(); else editBtn.focus();
    } else if (e.target.closest('[data-del]')) {
      if (!window.confirm(`Delete "${p.title}" for everyone? This cannot be undone.`)) return;
      try {
        await deletePub(p);
        pubs = pubs.filter((x) => x !== p);
        draw();
        toast('Publication deleted');
      } catch (err) { toast(`Could not delete: ${err.message}`); }
    }
  });
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const item = form.closest('.mine__item');
    const idx = pubs.findIndex((x) => x.id === item.dataset.id);
    const fd = new FormData(form);
    const err = $('.form-error', form);
    const title = String(fd.get('title') || '').trim();
    if (!title) { err.textContent = 'The title cannot be empty.'; err.hidden = false; return; }
    try {
      pubs[idx] = await updatePub(pubs[idx], {
        title, description: String(fd.get('description') || '').trim(), category: String(fd.get('category')),
        allowDownload: fd.get('allowDownload') === 'on', allowShare: fd.get('allowShare') === 'on',
      });
      draw();
      $(`.mine__item[data-id="${CSS.escape(pubs[idx].id)}"] [data-edit]`, box)?.focus();
      toast('Saved');
    } catch (ex) { err.textContent = `Could not save. ${ex.message}`; err.hidden = false; }
  });
  return null;
}

// ------------------------------------------------------------------ publisher profile
export async function profile(main, handle) {
  if (!cloudMode) { needsCloud(main, 'Publisher profiles'); return null; }
  const c = await cloud();
  const prof = await c.getProfileByHandle(handle).catch(() => null);
  if (!prof) return notFound(main, 'No publisher by that name.');
  setTitle(prof.display_name || prof.handle);
  const user = c.getUser();
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head profile-head">
      <span class="avatar avatar--large" aria-hidden="true">${esc((prof.display_name || prof.handle).trim().charAt(0).toUpperCase())}</span>
      <div>
        <p class="kicker">Publisher</p>
        <h1>${esc(prof.display_name || prof.handle)}</h1>
        <p class="meta">@${esc(prof.handle)}</p>
        ${prof.bio ? `<p>${esc(prof.bio)}</p>` : ''}
        ${user?.id === prof.id ? '<p><a class="text-link" href="#/settings">Edit profile</a></p>' : ''}
      </div>
    </header>
    <div class="grid" aria-live="polite"></div>
  </div>`;
  const pubs = await c.listPubs({ owner: prof.id, limit: 200 }).catch(() => []);
  $('.grid', main).innerHTML = pubs.length ? pubs.map((p) => cardHtml(p)).join('')
    : '<div class="empty"><h2>Nothing published yet.</h2></div>';
  return null;
}

// ------------------------------------------------------------------ profile settings
export async function settings(main) {
  setTitle('Profile settings');
  const user = await requireUser(main, { title: 'Sign in to edit your profile.', lede: 'Your display name, username and bio appear on your publications.', returnTo: '#/settings' });
  if (!user) return null;
  const c = await cloud();
  const prof = await c.getMyProfile();
  if (!prof) { main.innerHTML = '<p class="wrap notice">Could not load your profile. Check that the database migration has been run.</p>'; return null; }
  main.innerHTML = `
  <div class="wrap">
    <header class="page-head">
      <h1>Profile</h1>
      <p>Shown on your publications and at <a href="#/u/${esc(prof.handle)}">your profile page</a>. Signed in as ${esc(user.email)}.</p>
    </header>
    <form class="form settings" novalidate>
      <div class="field"><label for="dn">Display name</label><input id="dn" name="display_name" type="text" maxlength="80" value="${esc(prof.display_name)}"></div>
      <div class="field"><label for="handle">Username</label><input id="handle" name="handle" type="text" maxlength="30" pattern="[a-z0-9_]{3,30}" value="${esc(prof.handle)}" autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="handle-hint handle-status handle-link">
        <span class="hint" id="handle-hint">3 to 30 lowercase letters, numbers or underscores. Changing it changes your profile link.</span>
        <span class="username-status" id="handle-status" aria-live="polite"></span>
        <span class="hint" id="handle-link">Your profile link: <span class="username-link">${esc(`${siteBase()}#/u/${prof.handle}`)}</span></span></div>
      <div class="field"><label for="bio">Short bio</label><textarea id="bio" name="bio" maxlength="280" aria-describedby="bio-hint">${esc(prof.bio)}</textarea><span class="hint" id="bio-hint">Up to 280 characters.</span></div>
      <p class="form-error" role="alert" hidden></p>
      <div class="gate__actions"><button class="btn btn--primary" type="submit">Save profile</button><button class="btn" type="button" data-signout>Sign out</button></div>
    </form>
  </div>`;
  const form = $('form', main);
  const err = $('.form-error', main);
  let mine = prof.handle;
  const linkEl = $('.username-link', main);
  const uCheck = bindUsernameCheck($('#handle', main), $('#handle-status', main), {
    mine: () => mine,
    onChange: (st, v) => { linkEl.textContent = `${siteBase()}#/u/${HANDLE_RE.test(v) ? v : mine}`; },
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const handle = String(fd.get('handle') || '').trim();
    if (!HANDLE_RE.test(handle)) { err.textContent = `Usernames use ${HANDLE_RULE}`; err.hidden = false; $('#handle', main).focus(); return; }
    if (handle !== mine && (await uCheck.ready()) === 'taken') { err.textContent = 'That username is taken. Try another one.'; err.hidden = false; $('#handle', main).focus(); return; }
    err.hidden = true;
    try {
      const saved = await c.updateProfile({ handle, display_name: String(fd.get('display_name') || '').trim(), bio: String(fd.get('bio') || '').trim() });
      mine = saved.handle;
      toast('Profile saved');
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  $('[data-signout]', main).addEventListener('click', async () => {
    await c.signOut();
    toast('Signed out');
    location.hash = '#/';
  });
  return null;
}

export function notFound(main, heading = 'This publication is not on the shelf.') {
  setTitle('Not found');
  main.innerHTML = `
  <div class="wrap not-found">
    <p class="kicker">Not found</p>
    <h1>${esc(heading)}</h1>
    <p>It may have been deleted${cloudMode ? '' : ', or it was published in a different browser. Uploaded publications are stored only on the device that added them'}.</p>
    <a class="btn btn--primary" href="#/explore">Explore</a>
  </div>`;
  return null;
}
