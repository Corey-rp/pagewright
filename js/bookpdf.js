// What happens to a book's PDF when its pages change. Plain functions, no network: js/cloud.js
// loads and saves, js/replacepdf.js shows "Replace the PDF".
//
// The rule: a PDF is stored only while every one of its pages is in the book. A PDF that lost a
// page still has that page inside it, and readers could download it.

const fromPdf = (row) => row?.type === 'image' && !!row.original_path && Number.isInteger(row.original_page);

/** The PDF page behind a book page: { doc, page } (doc: storage path, or the File of a new page), or null. */
const pdfPage = (p) => {
  if (p.existing) return fromPdf(p.existing.row) ? { doc: p.existing.row.original_path, page: p.existing.row.original_page } : null;
  return p.pdf?.doc ? { doc: p.pdf.doc, page: p.pdf.page } : null;
};

/**
 * PDFs that must not be stored (any more), because a page of theirs is not in the book: a Set of
 * storage paths and Files. `items` is the book as it will be, `before` its published rows, `counts`
 * the real number of pages of stored PDFs (path -> number): the rows alone cannot tell that an
 * earlier save took the last pages out.
 */
export function brokenPdfs(items, before = [], counts = new Map()) {
  const now = new Map();
  for (const p of items) {
    const at = pdfPage(p);
    if (at) now.set(at.doc, (now.get(at.doc) || new Set()).add(at.page));
  }
  const broken = new Set();
  for (const p of items) if (!p.existing && p.pdf?.of && now.get(p.pdf.doc).size < p.pdf.of) broken.add(p.pdf.doc);
  const then = new Map();
  for (const r of before) if (fromPdf(r)) then.set(r.original_path, (then.get(r.original_path) || new Set()).add(r.original_page));
  for (const [doc, pages] of then) {
    // A gap in the page numbers means an earlier save already took a page out.
    if ([...pages].some((n) => !now.get(doc)?.has(n)) || Math.max(...pages) + 1 > pages.size || pages.size < (counts.get(doc) || 0)) broken.add(doc);
  }
  return broken;
}

/**
 * The parts of a published book a new PDF can take the place of: [{ at: [index], label }], one per
 * stored PDF. Without a stored PDF, all image pages together. Empty when there are none.
 */
export function pdfParts(items) {
  const parts = new Map();
  const add = (key, i) => parts.set(key, [...(parts.get(key) || []), i]);
  items.forEach((p, i) => { const at = pdfPage(p); if (at) add(at.doc, i); });
  if (!parts.size) items.forEach((p, i) => { if (p.type === 'image') add('', i); });
  return [...parts.values()].map((at) => ({
    at,
    label: at.length === 1 ? `Page ${at[0] + 1}`
      : at[at.length - 1] - at[0] === at.length - 1 ? `Pages ${at[0] + 1} to ${at[at.length - 1] + 1}`
        : `${at.length} pages, from page ${at[0] + 1}`,
  }));
}

/**
 * The new page order. `fresh` takes the place of the pages at `at`; other pages (a video, a photo)
 * stay behind the same number of PDF pages as before, and those after the last one stay at the end.
 */
export function arrange(items, at, fresh) {
  const gone = new Set(at);
  const slots = new Map(); // number of new pages before them -> pages that stay
  let n = 0;
  items.forEach((p, i) => {
    if (gone.has(i)) { n++; return; }
    const k = n >= at.length ? fresh.length : Math.min(n, fresh.length);
    slots.set(k, [...(slots.get(k) || []), p]);
  });
  const out = [...(slots.get(0) || [])];
  fresh.forEach((p, i) => out.push(p, ...(slots.get(i + 1) || [])));
  return out;
}

const plain = (t) => (t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^\d+ | \d+$/g, '');
const TEXT_MIN = 40; // shorter texts ("Notes", a page number) say too little about a page
const words = (t) => new Set(plain(t).split(' ').filter(Boolean));
/** The same page with some words changed: at least half of the words are in both. */
const alike = (a, b) => {
  const [x, y] = [words(a), words(b)];
  return Math.min(x.size, y.size) > 0 && [...x].filter((w) => y.has(w)).length >= Math.max(x.size, y.size) / 2;
};

/**
 * Which new page each old page became: [new index or -1]. A page whose text is the same, and
 * found only once, is the same page wherever it moved. The others keep their number, but only when
 * both PDFs have as many pages, and when pages moved, only if the text is still alike. Otherwise
 * nobody knows, and a link must not end up on a wrong page.
 */
export function matchPages(oldTexts, newTexts) {
  const once = (list) => {
    const seen = new Map();
    list.map(plain).forEach((t, i) => { if (t.length >= TEXT_MIN) seen.set(t, seen.has(t) ? -1 : i); });
    return seen;
  };
  const olds = once(oldTexts);
  const news = once(newTexts);
  const out = oldTexts.map(() => -1);
  olds.forEach((i, t) => { if (i >= 0 && news.get(t) >= 0) out[i] = news.get(t); });
  if (oldTexts.length === newTexts.length) {
    const taken = new Set(out);
    const shifted = out.some((to, i) => to >= 0 && to !== i);
    out.forEach((to, i) => { if (to < 0 && !taken.has(i) && (!shifted || alike(oldTexts[i], newTexts[i]))) out[i] = i; });
  }
  return out;
}

const PAGE_LINKS = 30; // per page, supabase/migrations/0010_page_links.sql
const EDGE = 0.006; // of the page: the same area, give or take rounding
const sameArea = (a, b) => ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) < EDGE);
const sameTarget = (a, b) => (a.url ? a.url === b.url : b.url === undefined);
const covers = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 && w * h > 0.5 * Math.min(a.w * a.h, b.w * b.h);
};

/**
 * The links the publisher drew on a page, that is: not the ones that came from its PDF.
 * `pdfLinks` are the links in the old PDF page, or null when that PDF could not be read; then a
 * link that a link of the new page covers counts as the PDF's.
 */
export function drawnLinks(links, pdfLinks, newLinks) {
  return (links || []).filter((a) => {
    if ((newLinks || []).some((b) => sameArea(a, b) && sameTarget(a, b))) return false; // comes along anyway
    if (pdfLinks) return !pdfLinks.some((b) => sameArea(a, b) && sameTarget(a, b));
    return !(newLinks || []).some((b) => covers(a, b));
  });
}

/**
 * Everything about a replacement, before anything is saved.
 *   items: the published book ({ existing: { row } }), at: the indexes to replace (pdfParts()),
 *   fresh: the new pages (js/media.js), texts: Map(row path -> text),
 *   pdfLinks: Map(row id -> links in the old PDF page), or null when it could not be read
 * Returns { items, moved, carry, order, drawn, lost, unsure }: the new book, Map(old row id -> new
 * page), Map(new page -> links to put on it, still with the old page numbers), the old row ids in
 * order, how many links the publisher drew, how many of those have no place any more, and how many
 * stay on a page that only has the same number (its text is gone or very different).
 */
export function planSwap({ items, at, fresh, texts = new Map(), pdfLinks = null }) {
  const old = at.map((i) => items[i]);
  const textOf = (p) => texts.get(p.existing.row.path);
  const to = matchPages(old.map(textOf), fresh.map((p) => p.pdf?.text));
  const moved = new Map();
  const guess = new Set();
  old.forEach((p, k) => {
    if (to[k] < 0) return;
    moved.set(p.existing.row.id, fresh[to[k]]);
    if (!alike(textOf(p), fresh[to[k]].pdf?.text)) guess.add(p.existing.row.id);
  });
  const order = items.map((p) => p.existing.row.id);
  const gone = new Set(old.map((p) => p.existing.row.id));
  const reachable = (a) => a.url || !gone.has(order[a.page - 1]) || moved.has(order[a.page - 1]);
  const carry = new Map();
  let drawn = 0;
  let lost = 0;
  let unsure = 0;
  items.forEach((p) => {
    const { id, links } = p.existing.row;
    if (!gone.has(id)) { // stays; only its jumps to a page that went are lost
      const jumps = (links || []).filter((a) => !a.url && gone.has(order[a.page - 1]));
      drawn += jumps.length;
      lost += jumps.filter((a) => !reachable(a)).length;
      return;
    }
    const page = moved.get(id);
    const own = drawnLinks(links, pdfLinks && (pdfLinks.get(id) || []), page?.pdf?.links);
    const room = page ? Math.max(0, PAGE_LINKS - (page.pdf?.links?.length || 0) - (carry.get(page)?.length || 0)) : 0;
    const keep = own.filter(reachable).slice(0, room);
    drawn += own.length;
    lost += own.length - keep.length;
    if (guess.has(id)) unsure += keep.length;
    if (keep.length) carry.set(page, [...(carry.get(page) || []), ...keep]);
  });
  return { items: arrange(items, at, fresh), moved, carry, order, drawn, lost, unsure };
}
