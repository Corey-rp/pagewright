// What a PDF page holds besides its looks: the text, the links and the headings of the PDF's own
// contents list. Pages are published as pictures (js/media.js), so this is read while the PDF is
// open and saved next to them (0010 links, 0019 text and headings).
import { getOutline } from './pdf.js';

export const TEXT_MAX = 20000; // per page, as in 0019_page_text.sql
const LINKS_MAX = 30; // per page, as in 0010_page_links.sql
const HEADINGS_MAX = 40;
const TITLE_MAX = 120;
const SAFE_URL = /^(https?:\/\/[^\s<>"]+|mailto:[^\s<>"]+)$/i;

// Characters the database cannot store (NUL, half of a surrogate pair) or nobody can see.
const clean = (s) => String(s || '')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\ufffe\uffff]/g, '')
  .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');

// Letterspaced titles come out as "S C I E N C E": close them up so they can be found and read aloud.
// Wider gaps are the spaces between words; where there are none the words cannot be told apart.
const closeUp = (s) => (/^\s*\S(\s+\S){3,}\s*$/u.test(s) && /\p{L}\s+\p{L}\s+\p{L}/u.test(s)
  ? s.trim().split(/\s{2,}/).map((w) => w.replace(/\s/g, '')).join(' ') : s);

// The same for a line made of several runs: "W I N T E R", " ", "2 0 2 7". Each run is a word or
// more, and the runs of blanks between them are the real spaces.
const joinRuns = (runs) => {
  const spaced = runs.some((r) => /^\S(\s\S){3,}$/u.test(r) && /\p{L}\s\p{L}/u.test(r));
  // Tight pairs can stay together inside a spaced word: "OYS T E R".
  const loose = (r) => { const t = r.split(/\s/); return t.length > 1 && t.every((x) => x.length && x.length < 4) && t.filter((x) => x.length === 1).length > t.length / 2; };
  return runs.map((r) => (spaced && loose(r) ? r.replace(/\s/g, '') : r)).join('');
};

// A large first letter is stored apart from the sentence it starts ("A" ... "t dead low tide").
// Find the line that begins right beside its top and give it back.
function dropCaps(lines) {
  const words = new Set(lines.flatMap((l) => l.text.toLowerCase().match(/\p{L}{2,}/gu) || []));
  return lines.filter((cap) => {
    const letter = cap.text.trim();
    if (!/^\p{Lu}$/u.test(letter)) return true;
    const beside = lines.filter((l) => l !== cap && cap.size > l.size * 1.8 && /^\s*\p{L}/u.test(l.text)
      && l.x >= cap.end - cap.size * 0.1 && l.x <= cap.end + cap.size * 0.6
      && l.y >= cap.y - l.size * 0.5 && l.y <= cap.y + cap.size);
    if (!beside.length) return true;
    const first = beside.reduce((a, b) => (b.y > a.y ? b : a));
    const rest = first.text.trim();
    const next = rest.match(/^\p{L}+/u)[0].toLowerCase();
    // "A" and "I" can be words themselves: "A tide", "I went".
    const alone = (letter === 'A' && next.length > 1 && words.has(next) && lines.some((l) => l !== first && new RegExp(`(^|[^\\p{L}])${next}($|[^\\p{L}])`, 'iu').test(l.text)))
      || (letter === 'I' && /^([aehjkpquwxyz]|l(?!l))/.test(next));
    first.text = `${letter}${alone ? ' ' : ''}${rest}`;
    return false;
  });
}

/** The text of a page as paragraphs separated by blank lines, or '' (a scan has none). */
export async function pageText(page) {
  const { items } = await page.getTextContent();
  // Runs of text become lines; lines become paragraphs where the gap or the type size changes.
  let lines = [];
  let line = null;
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    const size = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
    if (it.str) {
      if (!line) { line = { runs: [], y: it.transform[5], x: it.transform[4], end: it.transform[4], size }; }
      line.runs.push(clean(it.str));
      if (it.str.trim()) { line.size = Math.max(line.size, size); line.end = Math.max(line.end, it.transform[4] + (it.width || 0)); }
    }
    if (it.hasEOL && line) { lines.push(line); line = null; }
  }
  if (line) lines.push(line);
  lines.forEach((l) => { l.text = closeUp(joinRuns(l.runs)); });
  lines = dropCaps(lines);
  let out = '';
  let prev = null;
  for (const l of lines) {
    const text = l.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (prev) {
      const gap = prev.y - l.y;
      const same = gap >= -prev.size * 0.5 && gap < Math.max(prev.size, l.size) * 1.75 && Math.abs(prev.size - l.size) < prev.size * 0.15;
      // A sentence that carries on in the next column is still one paragraph.
      const carriesOn = Math.abs(prev.size - l.size) < prev.size * 0.05 && /[\p{L},;-]$/u.test(out) && /^\p{Ll}/u.test(text);
      if (!same && !carriesOn) out += '\n\n';
      else if (/\p{L}-$/u.test(out) && /^\p{Ll}/u.test(text)) out = out.slice(0, -1); // a word split over two lines
      else out += ' ';
    }
    out += text;
    prev = l;
  }
  return clean(out.slice(0, TEXT_MAX)).trim();
}

/**
 * Some PDFs do not say where the words of a spaced title end, so it arrives as
 * "THETIDEWATERALMANAC". Splits those where the book itself uses every one of the words.
 * Takes and returns the texts of the pages of one PDF.
 */
export function splitRunTogether(texts) {
  const long = /(?<!\p{L})\p{Lu}{14,}(?!\p{L})/gu;
  if (!texts.some((t) => t && t.search(long) >= 0)) return texts;
  const words = new Set();
  for (const t of texts) for (const w of (t || '').match(/\p{L}+/gu) || []) if (w.length > 1 && w.length < 14) words.add(w.toUpperCase());
  const done = new Map();
  const split = (s) => {
    const best = [[]]; // best[i]: the fewest words that make up the first i letters
    for (let i = 1; i <= s.length; i++) {
      for (let k = Math.max(0, i - 13); k < i - 1; k++) {
        if (best[k] && words.has(s.slice(k, i)) && (!best[i] || best[k].length + 1 < best[i].length)) best[i] = [...best[k], s.slice(k, i)];
      }
    }
    return best[s.length]?.length > 2 ? best[s.length].join(' ') : s;
  };
  return texts.map((t) => (t || '').replace(long, (s) => {
    if (!done.has(s)) done.set(s, split(s));
    return done.get(s);
  }).slice(0, TEXT_MAX));
}

/**
 * The links on a page, as areas from 0 to 1: { x, y, w, h, url } or { x, y, w, h, to: <0-based PDF page> }.
 * `to` is a page of this PDF; placeLinks() turns it into a page of the book.
 */
async function pageLinks(pdf, page) {
  const found = await page.getAnnotations().catch(() => []);
  const vp = page.getViewport({ scale: 1 });
  const out = [];
  for (const a of found) {
    if (out.length >= LINKS_MAX) break;
    if (a.subtype !== 'Link' || !a.rect) continue;
    let target = null;
    if (a.url) {
      if (a.url.length <= 500 && SAFE_URL.test(a.url)) target = { url: a.url };
    } else if (a.dest) {
      try {
        const dest = typeof a.dest === 'string' ? await pdf.getDestination(a.dest) : a.dest;
        const to = typeof dest?.[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
        if (to >= 0 && to < pdf.numPages) target = { to };
      } catch { /* the link points nowhere */ }
    }
    if (!target) continue;
    const [x1, y1] = vp.convertToViewportPoint(a.rect[0], a.rect[1]);
    const [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[3]);
    const unit = (v, max) => Math.min(1, Math.max(0, v / max));
    const round = (v) => Math.round(v * 1e5) / 1e5;
    const x = round(unit(Math.min(x1, x2), vp.width)); const y = round(unit(Math.min(y1, y2), vp.height));
    const w = round(unit(Math.max(x1, x2), vp.width) - x); const h = round(unit(Math.max(y1, y2), vp.height) - y);
    if (w > 0.002 && h > 0.002) out.push({ x, y, w, h, ...target });
  }
  return out;
}

/** The PDF's contents list as Map(0-based page -> [{ t: title, d: depth }]). */
export async function pageHeadings(pdf) {
  const map = new Map();
  const walk = (items) => items.forEach((it) => {
    const t = clean(it.title).replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
    if (it.page !== null && t) {
      const list = map.get(it.page) || [];
      if (list.length < HEADINGS_MAX) list.push({ t: clean(t), d: Math.min(it.depth, 5) });
      map.set(it.page, list);
    }
    walk(it.children);
  });
  walk(await getOutline(pdf).catch(() => []));
  return map;
}

/** Everything page `i` (0-based) carries: { text, links, headings }. Never throws: a page without is just empty. */
export async function readPage(pdf, i, headings) {
  const page = await pdf.getPage(i + 1);
  const none = (what, empty) => (err) => { console.warn(`Could not read the ${what} of PDF page ${i + 1}`, err); return empty; };
  const [text, links] = await Promise.all([pageText(page).catch(none('text', '')), pageLinks(pdf, page).catch(none('links', []))]);
  return { text, links, headings: headings?.get(i) || [] };
}

/**
 * Final links for book page items. `pages` is [{ links, doc, docPage }] in book order, where `doc`
 * identifies the PDF a page came from. Jumps to a PDF page that is not in the book are dropped.
 */
export function placeLinks(pages) {
  return pages.map((p) => (p.links || []).flatMap(({ to, ...a }) => {
    if (to === undefined) return [a];
    const at = pages.findIndex((q) => q.doc && q.doc === p.doc && q.docPage === to);
    return at < 0 ? [] : [{ ...a, page: at + 1 }];
  }));
}
