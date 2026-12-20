// The two live parts of the home page: the stage (a book that turns its own pages) and
// "Try it with your own PDF" (the same book, made from the visitor's file, in this browser only).
import { esc, icon, $, $$, prefersReducedMotion } from './ui.js';
import { mountBook } from './livebook.js';
import { classify, MediaError } from './media.js';
import { openPdf, renderPage, canvasToBlob } from './pdf.js';
import { setFiles } from './handoff.js';

const BOOKS = [
  { id: 'night-garden', name: 'Night Garden', type: 'Field guide', pages: 8, read: '#/read/ca984a74-43df-44e0-9b6f-327fed3f29db' },
  { id: 'kiln-clay', name: 'Kiln & Clay', type: 'Catalogue', pages: 8, read: '' },
  { id: 'press', name: 'Behind the Press', type: 'Studio tour', pages: 6, read: '#/read/f0ed3aa2-d2ce-4ff9-ae33-5cdbae8defba' },
];
const src = (b, i) => `images/books/${b.id}-${i}.webp`;
const PLAY = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const PAUSE = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8.5 5.5v13M15.5 5.5v13"/></svg>';
const turnBtn = (dir, label) => `<button class="turn" type="button" data-turn="${dir}" aria-label="${label}">${icon(dir === 'prev' ? 'arrow-left' : 'arrow-right')}</button>`;
const setOff = (btn, off) => (off ? btn.setAttribute('aria-disabled', 'true') : btn.removeAttribute('aria-disabled'));

// ------------------------------------------------------------------ the stage
export const stageHtml = () => `
  <section class="stage" data-book="${BOOKS[0].id}" aria-labelledby="hero-title">
    <div class="stage__world" aria-hidden="true">${BOOKS.map((b, i) => `<div class="stage__bg" data-bg="${b.id}"><img src="${src(b, 1)}" alt="" width="900" height="1200" decoding="async"${i ? ' fetchpriority="low"' : ''}></div>`).join('')}</div>
    <div class="stage__in">
      <h1 class="stage__title" id="hero-title">Print that turns <em>its own</em> pages.</h1>
      <p class="stage__lede">Drop in a PDF, photos or a short video. <span>Pagewright sets it as a flipbook with a real page curl, ready to read, share and embed.</span></p>
      <div class="stage__actions">
        <a class="btn btn--primary" href="#/upload">Publish</a>
        <a class="text-link" href="#/explore">Browse the shelf</a>
      </div>
      <div class="stage__book">
        <div class="flipbook" role="group" aria-label="Sample book: ${BOOKS[0].name}" data-host><img class="flipbook__still" src="${src(BOOKS[0], 1)}" alt="Cover of ${BOOKS[0].name}" width="900" height="1200" fetchpriority="high"></div>
      </div>
      <div class="stage__bar">
        <p class="stage__now" data-now>Pages from ${BOOKS[0].name}</p>
        <div class="stage__turns">${turnBtn('prev', 'Previous page')}<button class="turn turn--play" type="button" data-play>${PAUSE}<span>Pause</span></button>${turnBtn('next', 'Next page')}</div>
        <p class="stage__read"><a class="text-link" data-read href="${BOOKS[0].read}">Read the whole book</a></p>
      </div>
      <div class="stage__pick" role="group" aria-label="Choose a sample book">${BOOKS.map((b, i) => `
        <button class="pick" type="button" data-pick="${b.id}" aria-pressed="${i === 0}"><img src="${src(b, 1)}" alt="" width="900" height="1200" decoding="async"><span><strong>${esc(b.name)}</strong><small>${b.type}</small></span></button>`).join('')}
      </div>
    </div>
  </section>`;

export function mountStage(root) {
  const stage = $('.stage', root);
  const host = $('[data-host]', stage);
  const playBtn = $('[data-play]', stage);
  const prevBtn = $('[data-turn="prev"]', stage);
  const nextBtn = $('[data-turn="next"]', stage);
  const read = $('[data-read]', stage);
  const now = $('[data-now]', stage);
  let book = null;
  let seq = 0;
  let keepPlaying = true;
  const warmed = new Set([BOOKS[0].id]);

  const showPlay = (playing) => { playBtn.innerHTML = playing ? `${PAUSE}<span>Pause</span>` : `${PLAY}<span>Play</span>`; };
  const open = async (b, first) => {
    const mine = ++seq;
    book?.destroy();
    let still = $('.flipbook__still', host);
    if (!first) {
      still?.remove();
      still = new Image();
      still.className = 'flipbook__still is-new';
      still.alt = `Cover of ${b.name}`;
      still.src = src(b, 1);
      host.append(still);
    }
    warmed.add(b.id);
    host.setAttribute('aria-label', `Sample book: ${b.name}`);
    now.textContent = `Pages from ${b.name}`;
    const mounted = mountBook(host, {
      pages: Array.from({ length: b.pages }, (_, i) => ({ src: src(b, i + 1), alt: i ? `${b.name}, page ${i + 1}` : `Cover of ${b.name}` })),
      autoplay: keepPlaying,
      openOnce: true,
      onChange: (s) => {
        keepPlaying = s.playing;
        showPlay(s.playing);
        playBtn.hidden = s.reduce;
        setOff(prevBtn, s.first);
        setOff(nextBtn, s.last);
      },
    });
    book = mounted;
    const ok = await mounted.ready.catch((err) => { console.error(err); return false; });
    if (ok && mine === seq) still?.remove();
  };
  const warm = (b) => {
    if (warmed.has(b.id)) return;
    warmed.add(b.id);
    for (let i = 2; i <= b.pages; i++) new Image().src = src(b, i);
  };

  prevBtn.addEventListener('click', () => book?.prev());
  nextBtn.addEventListener('click', () => book?.next());
  playBtn.addEventListener('click', () => (book?.playing ? book.pause() : book?.play()));
  $$('[data-pick]', stage).forEach((btn) => {
    const b = BOOKS.find((x) => x.id === btn.dataset.pick);
    btn.addEventListener('pointerenter', () => warm(b));
    btn.addEventListener('focus', () => warm(b));
    btn.addEventListener('click', () => {
      if (stage.dataset.book === b.id) return;
      stage.dataset.book = b.id;
      $$('[data-pick]', stage).forEach((x) => x.setAttribute('aria-pressed', String(x === btn)));
      read.hidden = !b.read;
      if (b.read) read.href = b.read;
      open(b);
    });
  });
  playBtn.hidden = prefersReducedMotion();
  open(BOOKS[0], true);
  return () => { seq++; book?.destroy(); };
}

// ------------------------------------------------------------------ try it
const MAX_PAGES = 12;
const PAGE_W = 900;
const TRY_ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.gif,.avif,application/pdf,image/jpeg,image/png,image/webp,image/gif,image/avif';

export const tryHtml = () => `
  <section class="section wrap try" aria-labelledby="try-title">
    <div class="try__head">
      <h2 class="try__title" id="try-title">Try it with your own PDF.</h2>
      <p>Drop a PDF or some photos here and turn the pages. It stays in this browser: nothing is uploaded and you do not need an account.</p>
    </div>
    <input class="vh" type="file" accept="${TRY_ACCEPT}" multiple tabindex="-1" aria-hidden="true" data-file>
    <div class="try__desk">
      <div class="flipbook flipbook--try" data-host>
        <div class="blank" data-blank>
          <div class="blank__drop">
            <p class="blank__say" data-say>Drop your PDF or photos on these pages.</p>
            <button class="btn" type="button" data-choose>Choose a file</button>
            <div class="blank__bar" data-bar hidden><span></span></div>
          </div>
        </div>
      </div>
      <p class="try__error" role="alert" data-error hidden></p>
      <p class="vh" aria-live="polite" data-live></p>
      <div class="try__done" data-done hidden>
        <div class="try__turns">${turnBtn('prev', 'Previous page')}<p data-count></p>${turnBtn('next', 'Next page')}</div>
        <p class="meta" data-note hidden></p>
        <div class="try__actions"><a class="btn btn--primary" href="#/upload" data-publish>Publish this book</a><button class="text-link" type="button" data-again>Try another file</button></div>
      </div>
    </div>
  </section>`;

const friendly = (err, file) => {
  if (err instanceof MediaError) {
    return /HEIC/.test(err.message) ? err.message : `"${file.name}" is not a file this can open. Try a PDF, or JPEG, PNG, WebP, GIF or AVIF photos.`;
  }
  if (err?.name === 'PasswordException') return `"${file.name}" is password-protected. Save a copy without the password and try that one.`;
  return `"${file.name}" could not be opened. It may be damaged: try saving it again, or use another file.`;
};

/** Draws a photo on a canvas no larger than a page needs. */
async function photoCanvas(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * s));
  c.height = Math.max(1, Math.round(bmp.height * s));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c;
}

export function mountTry(root) {
  const sec = $('.try', root);
  const host = $('[data-host]', sec);
  const blank = $('[data-blank]', sec);
  const input = $('[data-file]', sec);
  const say = $('[data-say]', sec);
  const live = $('[data-live]', sec);
  const bar = $('[data-bar]', sec);
  const errEl = $('[data-error]', sec);
  const done = $('[data-done]', sec);
  const note = $('[data-note]', sec);
  const choose = $('[data-choose]', sec);
  const prevBtn = $('[data-turn="prev"]', sec);
  const nextBtn = $('[data-turn="next"]', sec);
  const idle = say.textContent;
  let run = 0;            // every new file (and leaving the page) ends the runs before it
  let stopWork = null;    // cancels the PDF in progress
  let book = null;
  let urls = [];
  let kept = [];

  const clearBook = () => { book?.destroy(); book = null; urls.forEach((u) => URL.revokeObjectURL(u)); urls = []; };
  const showBlank = (busy) => {
    clearBook();
    done.hidden = true;
    blank.hidden = false;
    host.style.removeProperty('--r');
    host.removeAttribute('role');
    host.removeAttribute('aria-label');
    host.classList.toggle('is-busy', busy);
    choose.hidden = busy;
    bar.hidden = !busy;
    bar.firstElementChild.style.width = '0';
    say.textContent = busy ? 'Opening your file…' : idle;
  };
  const progress = (i, total) => {
    say.textContent = live.textContent = `Setting page ${i} of ${total}…`;
    bar.firstElementChild.style.width = `${Math.round((i / total) * 100)}%`;
  };

  async function start(list) {
    const files = [...list];
    if (!files.length) return;
    const mine = ++run;
    const stale = () => mine !== run;
    stopWork?.();
    errEl.hidden = true;
    errEl.textContent = '';
    const hadFocus = sec.contains(document.activeElement);
    showBlank(true);
    const pages = [];     // { url, r }
    const good = [];
    const problems = [];
    let all = 0;          // pages in the files that were opened
    let allKnown = true;

    const keep = async (canvas) => {
      const r = canvas.width / canvas.height;
      const blob = await canvasToBlob(canvas, 0.86);
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) throw new Error('This page could not be encoded');
      if (!stale()) pages.push({ url: URL.createObjectURL(blob), r });
    };
    const setPdf = async (file, left) => {
      const data = new Uint8Array(await file.arrayBuffer());
      if (stale()) return;
      const { pdf, task } = await openPdf({ data });
      let job = null;
      const end = () => { job?.cancel(); task.destroy().catch(() => {}); };
      if (!stale()) stopWork = end;
      try {
        const before = pages.length;
        const take = Math.min(pdf.numPages, MAX_PAGES - before);
        for (let i = 1; i <= take && !stale(); i++) {
          progress(before + i, Math.min(MAX_PAGES, before + take + left));
          job = renderPage(pdf, i, PAGE_W);
          await keep(await job.promise);
        }
        all += pdf.numPages;
      } finally {
        if (stopWork === end) stopWork = null;
        end();
      }
    };

    for (let f = 0; f < files.length && !stale(); f++) {
      const file = files[f];
      const left = files.length - f - 1;
      try {
        const { kind } = classify(file);
        if (kind === 'video') {
          problems.push(`"${file.name}" is a video. This preview takes PDFs and photos; add videos on the Publish page.`);
        } else if (pages.length >= MAX_PAGES) {
          good.push(file);
          if (kind === 'image') all++;
          else allKnown = false;
        } else {
          if (kind === 'image') {
            progress(pages.length + 1, Math.min(MAX_PAGES, pages.length + 1 + left));
            await keep(await photoCanvas(file));
            all++;
          } else await setPdf(file, left);
          good.push(file);
        }
      } catch (err) {
        if (stale()) break;
        if (!(err instanceof MediaError)) console.warn('Preview:', err?.name, err?.message);
        problems.push(friendly(err, file));
      }
    }
    if (stale()) { pages.forEach((p) => URL.revokeObjectURL(p.url)); return; }

    if (problems.length) { errEl.textContent = problems.slice(0, 3).join(' '); errEl.hidden = false; }
    if (!pages.length) {
      showBlank(false);
      live.textContent = '';
      if (hadFocus) choose.focus({ preventScroll: true });
      return;
    }

    // One shape for the whole book when the pages share it; otherwise each sits on 3:4 paper.
    const first = pages[0].r;
    const same = pages.every((p) => Math.abs(p.r / first - 1) < 0.03) && first > 0.45 && first < 1.9;
    const ratio = same ? first : 3 / 4;
    kept = good;
    urls = pages.map((p) => p.url);
    host.classList.remove('is-busy');
    host.style.setProperty('--r', ratio.toFixed(4));
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', 'Your file as a flipbook');
    const mounted = mountBook(host, {
      pages: pages.map((p, i) => ({ src: p.url, alt: `Page ${i + 1} of your file`, cls: same ? '' : 'leaf--photo' })),
      ratio,
      openOnce: true,
      onChange: (s) => {
        $('[data-count]', sec).textContent = s.shown.length > 1 ? `Pages ${s.shown.join(' and ')} of ${s.total}` : `Page ${s.shown[0] || s.total} of ${s.total}`;
        setOff(prevBtn, s.first);
        setOff(nextBtn, s.last);
      },
    });
    book = mounted;
    const ok = await mounted.ready.catch((err) => { console.error(err); return false; });
    if (stale()) return;
    if (!ok) {
      showBlank(false);
      errEl.textContent = 'The book could not be set up. Check your connection and try again.';
      errEl.hidden = false;
      return;
    }
    blank.hidden = true;
    done.hidden = false;
    const more = !allKnown || all > pages.length;
    note.hidden = !more;
    note.textContent = more ? `Showing the first ${pages.length} ${allKnown ? `of ${all} ` : ''}pages.` : '';
    live.textContent = `Your book is ready. ${note.textContent}`;
    if (hadFocus) (pages.length > 1 ? nextBtn : $('[data-publish]', sec)).focus({ preventScroll: true });
  }

  input.addEventListener('change', () => { const f = [...input.files]; input.value = ''; start(f); });
  blank.addEventListener('click', () => { if (!host.classList.contains('is-busy')) input.click(); });
  $('[data-again]', sec).addEventListener('click', () => input.click());
  prevBtn.addEventListener('click', () => book?.prev());
  nextBtn.addEventListener('click', () => book?.next());
  $('[data-publish]', sec).addEventListener('click', () => setFiles(kept));

  // A file dropped anywhere on this page lands in the book instead of replacing the site.
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const over = (e) => { if (!hasFiles(e)) return; e.preventDefault(); host.classList.toggle('is-over', sec.contains(e.target)); };
  const leave = (e) => { if (!e.relatedTarget) host.classList.remove('is-over'); };
  const drop = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    host.classList.remove('is-over');
    if (!sec.contains(e.target)) sec.scrollIntoView({ block: 'start' });
    start(e.dataTransfer.files);
  };
  window.addEventListener('dragover', over);
  window.addEventListener('dragleave', leave);
  window.addEventListener('drop', drop);

  return () => {
    run++;
    stopWork?.();
    clearBook();
    window.removeEventListener('dragover', over);
    window.removeEventListener('dragleave', leave);
    window.removeEventListener('drop', drop);
  };
}
