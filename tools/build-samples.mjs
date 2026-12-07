// Builds the three original sample publications in ../samples/ from the photos in
// ../images/samples/ (see photos.json for credits). Usage: node build-samples.mjs
// Requires: pdf-lib, sharp (npm install inside tools/).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb, PDFName, PDFString } from 'pdf-lib';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const photoDir = join(root, 'images', 'samples');
const outDir = join(root, 'samples');
const credits = JSON.parse(await readFile(join(root, 'tools', 'photos.json'), 'utf8'));

const W = 595.28;
const H = 841.89;
const M = 48; // page margin

const hex = (h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);

// ---------- text helpers ----------
function wrap(text, font, size, maxWidth) {
  const lines = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(test, size) > maxWidth && line) {
        lines.push(line);
        line = w;
      } else line = test;
    }
    lines.push(line);
  }
  return lines;
}

/** Draws wrapped text top-down starting at baseline y. Returns the y below the block. */
function text(page, str, { x, y, width, font, size, color, leading = 1.45, gap = 0.6 }) {
  const paras = str.split('\n\n');
  let cy = y;
  paras.forEach((p, i) => {
    for (const line of wrap(p, font, size, width)) {
      page.drawText(line, { x, y: cy, size, font, color });
      cy -= size * leading;
    }
    if (i < paras.length - 1) cy -= size * gap;
  });
  return cy;
}

/** Splits paragraphs across N columns by line budget. */
function columns(page, str, { x, y, width, cols = 2, gutter = 18, bottom = M + 20, font, size, color, leading = 1.45 }) {
  const colW = (width - gutter * (cols - 1)) / cols;
  const lines = [];
  str.split('\n\n').forEach((p, i, arr) => {
    lines.push(...wrap(p, font, size, colW));
    if (i < arr.length - 1) lines.push('');
  });
  const budget = Math.floor((y - bottom) / (size * leading));
  const perCol = Math.min(budget, Math.ceil(lines.length / cols)); // balance columns
  let idx = 0;
  for (let c = 0; c < cols && idx < lines.length; c++) {
    let cy = y;
    for (let n = 0; n < perCol && idx < lines.length; n++, idx++) {
      if (lines[idx]) page.drawText(lines[idx], { x: x + c * (colW + gutter), y: cy, size, font, color });
      cy -= size * leading;
    }
  }
  if (idx < lines.length) console.warn(`  ! text overflow on a page (${lines.length - idx} lines cut)`);
}

// ---------- image helper (pre-cropped with sharp so pdf-lib never needs clipping) ----------
async function img(doc, cache, file, wPt, hPt) {
  const scale = Math.min(1.7, 1000 / wPt);
  const pxW = Math.round(wPt * scale);
  const pxH = Math.round(hPt * scale);
  const key = `${file}:${pxW}x${pxH}`;
  if (!cache.has(key)) {
    const buf = await sharp(join(photoDir, file)).resize(pxW, pxH, { fit: 'cover', position: 'attention' }).jpeg({ quality: 70, mozjpeg: true }).toBuffer();
    cache.set(key, await doc.embedJpg(buf));
  }
  return cache.get(key);
}

// ---------- outline (bookmarks) so the reader can show a table of contents ----------
function addOutline(doc, items) {
  const ctx = doc.context;
  const outlinesRef = ctx.nextRef();
  const refs = items.map(() => ctx.nextRef());
  items.forEach((it, i) => {
    const dict = ctx.obj({ Title: PDFString.of(it.title), Parent: outlinesRef, Dest: [doc.getPage(it.page).ref, 'Fit'] });
    if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
    if (i < items.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
    ctx.assign(refs[i], dict);
  });
  ctx.assign(outlinesRef, ctx.obj({ Type: 'Outlines', First: refs[0], Last: refs[refs.length - 1], Count: items.length }));
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
}

// ---------- generic page builders ----------
function makeKit(doc, fonts, theme) {
  const cache = new Map();
  const { serif, serifBold, serifItalic, sans, sansBold } = fonts;
  const newPage = (bg = theme.paper) => {
    const p = doc.addPage([W, H]);
    p.drawRectangle({ x: 0, y: 0, width: W, height: H, color: bg });
    return p;
  };
  const folio = (p, n, label) => {
    p.drawText(String(n), { x: n % 2 ? W - M - 10 : M, y: 26, size: 8, font: sansBold, color: theme.muted });
    const lw = sans.widthOfTextAtSize(label, 8);
    p.drawText(label, { x: n % 2 ? M : W - M - lw, y: 26, size: 8, font: sans, color: theme.muted });
  };
  const kicker = (p, str, x, y, color = theme.accent) => p.drawText(str.toUpperCase(), { x, y, size: 8.5, font: sansBold, color });

  return {
    async cover({ photo, masthead, issue, lines, tagline }) {
      const p = newPage(theme.ink);
      p.drawImage(await img(doc, cache, photo, W, H), { x: 0, y: 0, width: W, height: H });
      p.drawRectangle({ x: 0, y: H - 170, width: W, height: 170, color: theme.ink, opacity: 0.55 });
      p.drawText(masthead, { x: M - 4, y: H - 110, size: 64, font: serifBold, color: theme.paper });
      p.drawText(issue.toUpperCase(), { x: M, y: H - 140, size: 9, font: sansBold, color: theme.paper });
      p.drawRectangle({ x: 0, y: 0, width: W, height: 210, color: theme.ink, opacity: 0.6 });
      let y = 160;
      for (const l of lines) {
        p.drawText(l, { x: M, y, size: 22, font: serif, color: theme.paper });
        y -= 30;
      }
      p.drawText(tagline, { x: M, y: 40, size: 10, font: sans, color: theme.paper });
      return p;
    },
    async contents({ n, title, intro, entries, photo, label }) {
      const p = newPage();
      kicker(p, 'Inside', M, H - 70);
      p.drawText(title, { x: M, y: H - 110, size: 40, font: serifBold, color: theme.ink });
      let y = H - 160;
      for (const e of entries) {
        p.drawText(String(e.page).padStart(2, '0'), { x: M, y, size: 22, font: serifBold, color: theme.accent });
        p.drawText(e.title, { x: M + 46, y: y + 4, size: 14, font: serifBold, color: theme.ink });
        y = text(p, e.blurb, { x: M + 46, y: y - 14, width: 230, font: sans, size: 9, color: theme.muted, leading: 1.4 }) - 16;
      }
      const iw = W - M - 340;
      p.drawImage(await img(doc, cache, photo, iw, 300), { x: 340, y: H - 460, width: iw, height: 300 });
      kicker(p, 'From the editor', 340, H - 490);
      text(p, intro, { x: 340, y: H - 512, width: iw, font: serifItalic, size: 11, color: theme.ink, leading: 1.5 });
      folio(p, n, label);
      return p;
    },
    async feature({ n, label, photo, kick, title, standfirst, body, photoH = 400 }) {
      const p = newPage();
      p.drawImage(await img(doc, cache, photo, W, photoH), { x: 0, y: H - photoH, width: W, height: photoH });
      let y = H - photoH - 36;
      kicker(p, kick, M, y);
      y -= 34;
      for (const l of wrap(title, serifBold, 30, W - 2 * M)) {
        p.drawText(l, { x: M, y, size: 30, font: serifBold, color: theme.ink });
        y -= 34;
      }
      y = text(p, standfirst, { x: M, y: y - 4, width: W - 2 * M, font: serifItalic, size: 12, color: theme.muted }) - 10;
      columns(p, body, { x: M, y, width: W - 2 * M, font: serif, size: 9.6, color: theme.ink });
      folio(p, n, label);
      return p;
    },
    async textPage({ n, label, kick, title, body, quote, photo }) {
      const p = newPage();
      kicker(p, kick, M, H - 70);
      p.drawText(title, { x: M, y: H - 104, size: 26, font: serifBold, color: theme.ink });
      const photoH = photo ? 250 : 0;
      if (quote) {
        p.drawRectangle({ x: M, y: H - 230, width: 3, height: 90, color: theme.accent });
        text(p, quote, { x: M + 16, y: H - 160, width: W - 2 * M - 16, font: serifItalic, size: 18, color: theme.ink, leading: 1.3 });
      }
      const top = quote ? H - 260 : H - 140;
      columns(p, body, { x: M, y: top, width: W - 2 * M, font: serif, size: 9.6, color: theme.ink, bottom: photo ? M + photoH + 30 : M + 20 });
      if (photo) p.drawImage(await img(doc, cache, photo, W - 2 * M, photoH), { x: M, y: M + 10, width: W - 2 * M, height: photoH });
      folio(p, n, label);
      return p;
    },
    async fullBleed({ n, label, photo, caption, captionTitle }) {
      const p = newPage(theme.ink);
      p.drawImage(await img(doc, cache, photo, W, H), { x: 0, y: 0, width: W, height: H });
      const bw = 250;
      const lines = wrap(caption, sans, 9.5, bw - 32);
      const bh = 70 + lines.length * 14;
      p.drawRectangle({ x: M, y: M + 10, width: bw, height: bh, color: theme.paper });
      p.drawText(captionTitle, { x: M + 16, y: M + bh - 18, size: 15, font: serifBold, color: theme.ink });
      text(p, caption, { x: M + 16, y: M + bh - 42, width: bw - 32, font: sans, size: 9.5, color: theme.ink, leading: 1.45 });
      p.drawText(String(n), { x: W - M, y: 26, size: 8, font: sansBold, color: theme.paper });
      return p;
    },
    async recipe({ n, label, photo, title, serves, intro, ingredients, method }) {
      const p = newPage();
      const photoH = 330;
      p.drawImage(await img(doc, cache, photo, W, photoH), { x: 0, y: H - photoH, width: W, height: photoH });
      let y = H - photoH - 40;
      kicker(p, serves, M, y);
      y -= 32;
      for (const l of wrap(title, serifBold, 28, W - 2 * M)) {
        p.drawText(l, { x: M, y, size: 28, font: serifBold, color: theme.ink });
        y -= 32;
      }
      y = text(p, intro, { x: M, y: y - 2, width: W - 2 * M, font: serifItalic, size: 11.5, color: theme.muted }) - 14;
      const top = y;
      p.drawRectangle({ x: M, y: M + 20, width: 170, height: top - M - 8, color: theme.tint });
      p.drawText('You need', { x: M + 14, y: top - 18, size: 12, font: serifBold, color: theme.accent });
      let iy = top - 38;
      for (const ing of ingredients) iy = text(p, ing, { x: M + 14, y: iy, width: 142, font: sans, size: 9, color: theme.ink, leading: 1.35 }) - 4;
      let my = top - 18;
      p.drawText('Method', { x: M + 194, y: my, size: 12, font: serifBold, color: theme.accent });
      my -= 22;
      method.forEach((step, i) => {
        p.drawText(String(i + 1), { x: M + 194, y: my, size: 12, font: serifBold, color: theme.accent });
        my = text(p, step, { x: M + 212, y: my, width: W - M - (M + 212), font: serif, size: 9.6, color: theme.ink, leading: 1.45 }) - 8;
      });
      folio(p, n, label);
      return p;
    },
    async products({ n, label, kick, title, intro, items }) {
      const p = newPage();
      kicker(p, kick, M, H - 70);
      p.drawText(title, { x: M, y: H - 106, size: 30, font: serifBold, color: theme.ink });
      text(p, intro, { x: M, y: H - 132, width: W - 2 * M, font: serifItalic, size: 11, color: theme.muted });
      const cols = items.length === 4 ? 2 : items.length;
      const gutter = 18;
      const cw = (W - 2 * M - gutter * (cols - 1)) / cols;
      const ch = items.length === 4 ? 210 : 330;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const cx = M + (i % cols) * (cw + gutter);
        const rowTop = H - 180 - Math.floor(i / cols) * (ch + 110);
        p.drawImage(await img(doc, cache, it.photo, cw, ch), { x: cx, y: rowTop - ch, width: cw, height: ch });
        p.drawText(it.name, { x: cx, y: rowTop - ch - 22, size: 13, font: serifBold, color: theme.ink });
        const pw = sansBold.widthOfTextAtSize(it.price, 10);
        p.drawText(it.price, { x: cx + cw - pw, y: rowTop - ch - 21, size: 10, font: sansBold, color: theme.accent });
        text(p, it.desc, { x: cx, y: rowTop - ch - 38, width: cw, font: sans, size: 8.6, color: theme.muted, leading: 1.4 });
      }
      folio(p, n, label);
      return p;
    },
    async back({ title, body, photoCredits, footer }) {
      const p = newPage(theme.ink);
      p.drawText(title, { x: M, y: H - 110, size: 34, font: serifBold, color: theme.paper });
      let y = text(p, body, { x: M, y: H - 150, width: W - 2 * M, font: sans, size: 10, color: theme.paper, leading: 1.55 }) - 26;
      p.drawText('PHOTOGRAPHY', { x: M, y, size: 8.5, font: sansBold, color: theme.accentOnDark });
      y -= 16;
      for (const c of photoCredits) {
        p.drawText(`${c.name}  /  unsplash.com`, { x: M, y, size: 8.5, font: sans, color: theme.paper });
        y -= 13;
      }
      text(p, footer, { x: M, y: 60, width: W - 2 * M, font: sans, size: 8, color: theme.paper, leading: 1.4 });
      return p;
    },
  };
}

async function newDoc(meta) {
  const doc = await PDFDocument.create();
  doc.setTitle(meta.title);
  doc.setAuthor(meta.publisher);
  doc.setSubject(meta.description);
  doc.setCreator('Pagewright sample builder');
  doc.setProducer('pdf-lib');
  doc.setCreationDate(new Date(meta.date));
  const fonts = {
    serif: await doc.embedFont(StandardFonts.TimesRoman),
    serifBold: await doc.embedFont(StandardFonts.TimesRomanBold),
    serifItalic: await doc.embedFont(StandardFonts.TimesRomanItalic),
    sans: await doc.embedFont(StandardFonts.Helvetica),
    sansBold: await doc.embedFont(StandardFonts.HelveticaBold),
  };
  return { doc, fonts };
}

const uniqueCredits = (list) => [...new Map(list.map((c) => [c.name, c])).values()];

// =====================================================================
// Sample 1: travel magazine
// =====================================================================
async function travel() {
  const meta = {
    id: 'saltwater-towns',
    file: 'saltwater-towns.pdf',
    title: 'Saltwater Towns, Issue 7',
    publisher: 'Low Water Press',
    category: 'Travel',
    date: '2026-09-14',
    description: 'A slow travel magazine about small harbours, cliff paths and the towns that keep their lights on through the off season.',
  };
  const { doc, fonts } = await newDoc(meta);
  const theme = { paper: hex('#F4F1EA'), ink: hex('#13202B'), muted: hex('#55606A'), accent: hex('#1F5F8B'), accentOnDark: hex('#8EC3E6'), tint: hex('#E3E9EE') };
  const k = makeKit(doc, fonts, theme);
  const L = 'SALTWATER TOWNS  /  ISSUE 7';

  await k.cover({ photo: 't5.jpg', masthead: 'Saltwater', issue: 'Towns  /  Issue 7  /  Autumn', lines: ['Stone, slate and sea air:', 'six harbours worth the long way round'], tagline: 'Slow travel for people who like the weather.' });
  await k.contents({
    n: 2, label: L, title: 'This issue', photo: 't8.jpg',
    intro: 'We set out to find places that are better in October than in August. Every town in this issue has a working harbour, at least one bakery that sells out by noon, and a path you can walk without a map. Bring a jumper.',
    entries: [
      { page: 3, title: 'The harbour at first light', blurb: 'Breakfast with the boats and the people who mend them.' },
      { page: 5, title: 'Yellow season', blurb: 'A coastal village in a single photograph.' },
      { page: 6, title: 'Where the road ends', blurb: 'A lake town under the mountains, two hours from anywhere.' },
      { page: 7, title: 'Five small pleasures', blurb: 'Things to do when it rains, which it will.' },
      { page: 8, title: 'The practical page', blurb: 'Trains, beds and the best chips we found.' },
    ],
  });
  await k.feature({
    n: 3, label: L, photo: 't1.jpg', kick: 'Feature', title: 'The harbour at first light',
    standfirst: 'Before the cafes open, the quay belongs to the people who work it. We spent three mornings learning the rhythm.',
    body: 'The first boat goes out a little after five. You hear it before you see it: a diesel cough, a gull complaining, the slap of a rope thrown onto a deck. By six the harbour wall has a row of people on it, some fishing, most just watching the water change from grey to silver.\n\nMarta has run the net loft at the end of the quay for nineteen years. She learned from her uncle, who learned from his. The work has hardly changed, she says, although the nets are lighter now and the radio plays podcasts instead of the shipping forecast. She mends with a wooden needle worn smooth by three generations of thumbs.\n\nWalk inland for ten minutes and the town folds itself up the hill in terraces of painted houses. Each colour once told a returning sailor which home was his. Now it mostly tells visitors where to take a photograph, but the habit of repainting every spring has stuck.\n\nThe bakery on the square opens at seven and closes when the bread runs out. Order whatever is still warm and eat it on the harbour steps while the second wave of boats comes back in.',
  });
  await k.textPage({
    n: 4, label: L, kick: 'Feature, continued', title: 'Learning the tides',
    quote: '"You do not visit a harbour town. You fit yourself around it."',
    body: 'Everything here runs on the tide table, which is pinned up in the post office, the pub and most kitchens. Low water uncovers a causeway to the chapel on the rocks; high water floods the lower car park twice a month, and nobody seems to mind.\n\nThe best advice we were given came from a retired lifeboat volunteer sitting outside the chandlery. Walk out on the falling tide, he said, and come back before it turns. Then go and have lunch, because you will have earned it.\n\nIn the afternoons the light goes long and gold across the water and the boats sit at angles on the sand. It is the quietest hour of the day. Shops close for a while, dogs sleep in doorways and the only sound is halyards tapping against masts.',
    photo: 't3.jpg',
  });
  await k.fullBleed({ n: 5, label: L, photo: 't4.jpg', captionTitle: 'Yellow season', caption: 'Gorse flowers on the headland frame the old town and its beach. In late summer the whole slope turns this colour for about a fortnight.' });
  await k.feature({
    n: 6, label: L, photo: 't7.jpg', kick: 'Destination', title: 'Where the road ends', photoH: 360,
    standfirst: 'A string of wooden houses on a fjord, a single shop and a ferry that runs when it feels like it.',
    body: 'The road narrows to one lane about twenty minutes before the village and then simply stops at the water. There is a turning circle, a bench and a timetable that everyone treats as a suggestion.\n\nMost of the houses are painted white or the deep red that comes from mixing iron oxide into linseed oil. Grass grows on several roofs. In the evening, smoke rises straight up from the chimneys because there is almost never any wind.\n\nThere is one guesthouse, eight rooms, run by a couple who moved here from the city and never left. Dinner is whatever they caught or picked that day, served at one long table. Conversation is compulsory and usually ends with someone fetching a guitar.\n\nThe walk to the waterfall above the village takes two hours return and is steep in places. Go in the morning when the valley is still in shadow, and you will have it to yourself.',
  });
  await k.textPage({
    n: 7, label: L, kick: 'List', title: 'Five small pleasures for a wet day',
    body: '1. The maritime museum. Small, free and run by volunteers who will tell you the story behind every ship in a bottle.\n\n2. A long lunch. Fish soup, crusty bread, a window seat. Ask for the table by the stove.\n\n3. The second-hand bookshop above the chemist. Mostly sea stories and old cookery books, all priced in pencil.\n\n4. Storm watching from the end of the breakwater. Stay behind the railing and let the spray do the rest.\n\n5. An early night with the window open, listening to the rain on the harbour.',
    photo: 't6.jpg',
  });
  await k.textPage({
    n: 8, label: L, kick: 'Practical', title: 'Getting there, staying, eating',
    body: 'Getting there. The branch line runs four trains a day from the junction, and the last stop is a five-minute walk from the quay. Book the seat on the left for the sea views. If you drive, park at the top of the town and walk down; the lanes were built for carts, not cars.\n\nStaying. Small guesthouses outnumber hotels three to one, and most close for a few weeks in January. Rooms facing the harbour cost a little more and are worth it. Ask about the fisherman\'s breakfast.\n\nEating. Fish comes straight off the boats to two restaurants on the front. The chip shop behind the church fries in beef dripping and has a queue out the door on Fridays. For something sweet, the bakery\'s saffron buns are the local speciality.\n\nWalking. The coast path passes through every town in this issue. Sections between harbours take between two and five hours. Carry water, check the tide and wear proper boots, because the clifftop stretches can be muddy after rain.\n\nWhen to go. September and October bring warm water, empty beaches and lower prices. Spring is for wildflowers and nesting seabirds. Winter is wild, beautiful and very quiet.',
  });
  await k.fullBleed({ n: 9, label: L, photo: 't2.jpg', captionTitle: 'Next issue', caption: 'Lighthouses you can sleep in, from a keeper\'s cottage on a granite point to a converted fog station. Out in the new year.' });
  await k.back({
    title: 'Saltwater Towns',
    body: 'Saltwater Towns is an independent travel magazine about small coastal places. This issue is a sample publication created for the Pagewright demo. All writing is original; the people, businesses and places described are illustrative.',
    photoCredits: uniqueCredits(credits.travel),
    footer: 'Low Water Press is a fictional publisher. Photographs used under the Unsplash License.',
  });
  addOutline(doc, [
    { title: 'Cover', page: 0 }, { title: 'This issue', page: 1 }, { title: 'The harbour at first light', page: 2 },
    { title: 'Yellow season', page: 4 }, { title: 'Where the road ends', page: 5 }, { title: 'Five small pleasures', page: 6 },
    { title: 'The practical page', page: 7 }, { title: 'Next issue', page: 8 }, { title: 'Credits', page: 9 },
  ]);
  return { meta, doc, credits: credits.travel };
}

// =====================================================================
// Sample 2: recipe zine
// =====================================================================
async function recipes() {
  const meta = {
    id: 'weeknight-table',
    file: 'weeknight-table.pdf',
    title: 'Weeknight Table, Vol. 3',
    publisher: 'Small Pan Kitchen',
    category: 'Food',
    date: '2026-10-02',
    description: 'A pocket zine of six dinners that take under forty minutes, use one or two pans and taste like you tried harder than you did.',
  };
  const { doc, fonts } = await newDoc(meta);
  const theme = { paper: hex('#FBF6EC'), ink: hex('#221A14'), muted: hex('#6A5B4E'), accent: hex('#B5402A'), accentOnDark: hex('#F0A48F'), tint: hex('#F1E6D3') };
  const k = makeKit(doc, fonts, theme);
  const L = 'WEEKNIGHT TABLE  /  VOL. 3';

  await k.cover({ photo: 'r3.jpg', masthead: 'Weeknight', issue: 'Table  /  Volume 3  /  Six fast dinners', lines: ['Green things, warm rice', 'and the five-minute flatbread'], tagline: 'Cooking for people who get home hungry.' });
  await k.contents({
    n: 2, label: L, title: 'Start here', photo: 'r2.jpg',
    intro: 'Every recipe in this zine has been cooked on a Tuesday by someone tired. None of them need a special trip to the shops. Read the method once before you start, put the kettle on, and keep a clean tea towel over your shoulder.',
    entries: [
      { page: 3, title: 'Charred greens, lemon, garlic', blurb: 'The side dish that keeps stealing the show.' },
      { page: 4, title: 'One-pan tomato rice', blurb: 'Stir, cover, walk away. Come back to dinner.' },
      { page: 6, title: 'Midweek dal', blurb: 'Red lentils, a sizzling spice oil, rice or bread.' },
      { page: 7, title: 'Roast squash, yoghurt, chilli butter', blurb: 'Sweet, sharp and a little bit hot.' },
      { page: 9, title: 'Five-minute flatbreads', blurb: 'Two ingredients, one hot pan.' },
    ],
  });
  await k.recipe({
    n: 3, label: L, photo: 'r4.jpg', serves: 'Serves 2 as a side  /  15 minutes', title: 'Charred greens with lemon and garlic',
    intro: 'Any sturdy green works here: broccoli, cavolo nero, spring greens, even the outer leaves of a cabbage. The trick is a very hot pan and patience.',
    ingredients: ['300g greens, trimmed and roughly chopped', '2 tbsp olive oil', '2 garlic cloves, thinly sliced', '1 lemon, zest and juice', 'Pinch of chilli flakes', 'Flaky salt'],
    method: ['Heat a large frying pan over a high heat until it is properly hot, about three minutes.', 'Add the oil and the greens in a single layer. Leave them alone for two minutes so they blister and char underneath.', 'Toss, add the garlic and chilli and cook for one more minute, until the garlic is golden but not brown.', 'Take off the heat, add the lemon zest and a good squeeze of juice, season with salt and serve straight away.'],
  });
  await k.recipe({
    n: 4, label: L, photo: 'r1.jpg', serves: 'Serves 3  /  35 minutes', title: 'One-pan tomato rice',
    intro: 'Somewhere between a pilaf and a risotto, with none of the stirring. A tin of tomatoes does almost all the work.',
    ingredients: ['1 onion, finely chopped', '3 tbsp olive oil', '2 garlic cloves, grated', '1 tsp smoked paprika', '250g long-grain rice, rinsed', '1 x 400g tin chopped tomatoes', '450ml hot stock', 'Handful of parsley'],
    method: ['Soften the onion in the oil in a wide pan with a lid over a medium heat, about eight minutes.', 'Stir in the garlic and paprika for a minute, then the rice, until every grain is glossy.', 'Pour in the tomatoes and stock, season well and bring to a simmer.', 'Cover tightly, turn the heat right down and cook for eighteen minutes without lifting the lid.', 'Rest off the heat for five minutes, fluff with a fork and scatter with parsley.'],
  });
  await k.fullBleed({ n: 5, label: L, photo: 'r5.jpg', captionTitle: 'Let it simmer', caption: 'The best weeknight cooking happens while you are doing something else. Set a timer, lay the table, pour a drink.' });
  await k.recipe({
    n: 6, label: L, photo: 'r6.jpg', serves: 'Serves 4  /  30 minutes', title: 'Midweek dal',
    intro: 'Red lentils collapse into a soft, savoury porridge in about twenty minutes. The spiced oil poured over at the end is what makes it sing.',
    ingredients: ['250g red lentils, rinsed', '1 litre water', '1 tsp ground turmeric', '1 tsp salt', '3 tbsp oil or ghee', '1 tsp cumin seeds', '1 onion, sliced', '2 garlic cloves, sliced', 'Rice or bread to serve'],
    method: ['Simmer the lentils, water and turmeric for twenty minutes, stirring now and then, until soft. Add the salt.', 'Meanwhile heat the oil in a small pan and fry the cumin seeds until they crackle.', 'Add the onion and cook until deep golden, then the garlic for one minute more.', 'Pour the sizzling oil over the dal at the table and stir it through as you serve.'],
  });
  await k.recipe({
    n: 7, label: L, photo: 'r7.jpg', serves: 'Serves 2  /  40 minutes', title: 'Roast squash, yoghurt and chilli butter',
    intro: 'Sweet roasted squash on a bed of garlicky yoghurt, finished with butter melted with chilli. Eat it with bread and a big green salad.',
    ingredients: ['1 small squash, cut into wedges', '2 tbsp olive oil', '200g thick yoghurt', '1 small garlic clove, grated', '40g butter', '1 tsp chilli flakes', 'Mint leaves', 'Salt and pepper'],
    method: ['Heat the oven to 220C. Toss the squash with oil, salt and pepper and roast for thirty minutes, turning once.', 'Stir the garlic into the yoghurt with a pinch of salt and spread it over a serving plate.', 'Melt the butter in a small pan until it foams and smells nutty, then add the chilli flakes.', 'Pile the squash onto the yoghurt, spoon the chilli butter over and finish with mint.'],
  });
  await k.textPage({
    n: 8, label: L, kick: 'Essay', title: 'Cooking for more than one',
    quote: '"Somebody chops, somebody stirs, somebody tells a story. Dinner gets made."',
    body: 'Cooking with someone else turns a chore into the best part of the evening. Give each person one job and one pan, and do not worry if the onions are cut unevenly.\n\nThe recipes in this zine are written for two to four people, but they double easily. Use a wider pan rather than a deeper one so things still brown, and add a few minutes to the cooking times.\n\nIf you are feeding a crowd, make the dal and the tomato rice together. Both sit happily for half an hour with the lid on, which gives you time to make flatbreads while everyone arrives.',
    photo: 'r8.jpg',
  });
  await k.textPage({
    n: 9, label: L, kick: 'Recipe', title: 'Five-minute flatbreads',
    body: 'You need. 200g self-raising flour, 200g thick yoghurt and a pinch of salt. That is it.\n\nMix everything in a bowl with a spoon, then your hands, until it comes together as a soft dough. Tip it onto a floured worktop and knead for thirty seconds.\n\nDivide into four pieces and roll each one out to about the thickness of a coin. Do not worry about the shape.\n\nHeat a dry frying pan over a high heat. Cook each flatbread for about a minute on each side, until puffed and blistered in places.\n\nBrush with melted butter or olive oil while they are hot, sprinkle with salt and stack them under a tea towel to keep them soft.\n\nVariations. Knead a handful of chopped herbs into the dough, scatter with sesame seeds before cooking, or brush with garlic butter at the end.',
    quote: '"If you have flour and yoghurt, you have bread."',
  });
  await k.back({
    title: 'Weeknight Table',
    body: 'Weeknight Table is an occasional zine of fast home cooking. This volume is a sample publication created for the Pagewright demo. All recipes and writing are original.\n\nOven temperatures are for a conventional oven; reduce by 20 degrees for fan.',
    photoCredits: uniqueCredits(credits.recipe),
    footer: 'Small Pan Kitchen is a fictional publisher. Photographs used under the Unsplash License.',
  });
  addOutline(doc, [
    { title: 'Cover', page: 0 }, { title: 'Start here', page: 1 }, { title: 'Charred greens', page: 2 },
    { title: 'One-pan tomato rice', page: 3 }, { title: 'Midweek dal', page: 5 }, { title: 'Roast squash', page: 6 },
    { title: 'Cooking for more than one', page: 7 }, { title: 'Five-minute flatbreads', page: 8 }, { title: 'Credits', page: 9 },
  ]);
  return { meta, doc, credits: credits.recipe };
}

// =====================================================================
// Sample 3: product catalogue
// =====================================================================
async function catalogue() {
  const meta = {
    id: 'low-tide-pottery',
    file: 'low-tide-pottery.pdf',
    title: 'Low Tide Pottery, Autumn Catalogue',
    publisher: 'Low Tide Pottery',
    category: 'Catalogue',
    date: '2026-11-03',
    description: 'Hand-thrown mugs, cups and tableware from a two-person studio. Glazes, sizes, care notes and prices for the autumn collection.',
  };
  const { doc, fonts } = await newDoc(meta);
  const theme = { paper: hex('#F3EFE8'), ink: hex('#1E1B18'), muted: hex('#6B625A'), accent: hex('#9A5B34'), accentOnDark: hex('#E2B48F'), tint: hex('#E7DFD3') };
  const k = makeKit(doc, fonts, theme);
  const L = 'LOW TIDE POTTERY  /  AUTUMN';

  await k.cover({ photo: 'c4.jpg', masthead: 'Low Tide', issue: 'Pottery  /  Autumn collection', lines: ['Cups, mugs and small things', 'for slow mornings'], tagline: 'Hand thrown in small batches. Every piece a little different.' });
  await k.contents({
    n: 2, label: L, title: 'The studio', photo: 'c8.jpg',
    intro: 'We are two potters working from an old boat shed. Everything in this catalogue is thrown on the wheel, trimmed by hand and fired twice. Glazes pool and break differently on every piece, so no two cups are quite the same.',
    entries: [
      { page: 3, title: 'Everyday mugs', blurb: 'Three shapes for coffee, tea and everything else.' },
      { page: 5, title: 'The Harbour cup', blurb: 'Our best seller, in a new speckled glaze.' },
      { page: 6, title: 'Colour series', blurb: 'Dipped glazes in sunset shades.' },
      { page: 7, title: 'Care and glazes', blurb: 'How to look after your pots.' },
      { page: 8, title: 'Shelf pieces', blurb: 'Small batches, while they last.' },
    ],
  });
  await k.products({
    n: 3, label: L, kick: 'Everyday', title: 'Everyday mugs',
    intro: 'Straight sides, generous handles and a weight that feels right in the hand. All dishwasher safe.',
    items: [
      { photo: 'c1.jpg', name: 'Tall mug', price: '£26', desc: 'Satin white. 350ml. A clean shape for long coffees.' },
      { photo: 'c3.jpg', name: 'Low mug', price: '£24', desc: 'Gloss white. 280ml. Wide and steady for tea.' },
      { photo: 'c5.jpg', name: 'Gilt mug', price: '£34', desc: 'White with a hand-painted gold handle. Hand wash.' },
    ],
  });
  await k.fullBleed({ n: 4, label: L, photo: 'c6.jpg', captionTitle: 'Moss glaze', caption: 'Iron flecks in the clay come through the green glaze as dark speckles. New this autumn across the cup range.' });
  await k.feature({
    n: 5, label: L, photo: 'c4.jpg', kick: 'Best seller', title: 'The Harbour cup', photoH: 380,
    standfirst: 'A handleless cup with a soft, rounded foot. Made in buff stoneware and left partly unglazed so you can feel the clay.',
    body: 'Size. 9cm tall, 8cm across, holds about 240ml. Weighs roughly 280g.\n\nClay. A coarse buff stoneware with grog for strength and texture. The unglazed lower third darkens slightly with use.\n\nGlaze. Our oatmeal satin glaze breaks to a warm brown on the rim and the throwing lines. Also available in moss.\n\nUse. Food safe, microwave safe and dishwasher safe. Like all handleless cups it gets warm to hold, which is rather the point.\n\nPrice. £22 each or £80 for a set of four. Sets are matched by eye from the same firing, so they sit well together without being identical.\n\nEach cup is signed on the base with our stamp and the year it was made.',
  });
  await k.products({
    n: 6, label: L, kick: 'Colour series', title: 'Dipped in colour',
    intro: 'Each mug is dipped by hand in two glazes, so the line where they meet is never quite straight.',
    items: [
      { photo: 'c7.jpg', name: 'Sunset trio', price: '£78', desc: 'Peach, saffron and lemon with gold handles. Set of three.' },
      { photo: 'c2.jpg', name: 'Shelf set', price: '£66', desc: 'Three small cups in muted stone glazes, 180ml.' },
    ],
  });
  await k.textPage({
    n: 7, label: L, kick: 'Care', title: 'Looking after your pots',
    body: 'Washing. Everything in this catalogue is dishwasher safe except pieces with gold detail, which should be washed by hand in warm soapy water. Avoid scouring pads on gold.\n\nHeat. Stoneware handles everyday heat well, but avoid sudden shocks. Do not pour boiling water into a cup straight from the freezer, or put a cold pot onto a hot hob.\n\nCrazing. Some of our glazes develop fine crackle lines over time. This is a natural part of the glaze settling and does not affect use.\n\nGlaze notes. Satin white is a matte, chalky white. Gloss white is bright and smooth. Oatmeal is a warm off-white that breaks to brown on edges. Moss is a translucent green over speckled clay. The colour series uses commercial lead-free glazes, tested to food-safe standards.\n\nVariation. Glazes move in the kiln. Expect small differences in colour, speckling and drips from the photographs in this catalogue. We think that is what makes them yours.',
    quote: '"Use them every day. That is what they are for."',
  });
  await k.products({
    n: 8, label: L, kick: 'Shelf pieces', title: 'Small batches',
    intro: 'One-off pieces and short runs from test firings. When they are gone, they are gone.',
    items: [
      { photo: 'c8.jpg', name: 'Morning mug', price: '£28', desc: 'Satin white, 320ml, thumb rest on the handle.' },
      { photo: 'c6.jpg', name: 'Moss beaker', price: '£24', desc: 'Tall, handleless, speckled green.' },
      { photo: 'c2.jpg', name: 'Espresso trio', price: '£48', desc: 'Three 90ml cups on an oak ledge.' },
      { photo: 'c3.jpg', name: 'Seconds mug', price: '£15', desc: 'Small glaze flaws, fully usable.' },
    ],
  });
  await k.fullBleed({ n: 9, label: L, photo: 'c5.jpg', captionTitle: 'Studio open days', caption: 'Visit the boat shed on the first Saturday of each month to see the wheel in action and pick from the seconds shelf.' });
  await k.back({
    title: 'Low Tide Pottery',
    body: 'Prices include VAT. Orders ship within five working days, wrapped in recycled paper. Returns accepted within thirty days if unused.\n\nThis catalogue is a sample publication created for the Pagewright demo. The studio, products and prices are fictional; all writing is original.',
    photoCredits: uniqueCredits(credits.catalogue),
    footer: 'Low Tide Pottery is a fictional business. Photographs used under the Unsplash License.',
  });
  addOutline(doc, [
    { title: 'Cover', page: 0 }, { title: 'The studio', page: 1 }, { title: 'Everyday mugs', page: 2 },
    { title: 'The Harbour cup', page: 4 }, { title: 'Colour series', page: 5 }, { title: 'Care and glazes', page: 6 },
    { title: 'Small batches', page: 7 }, { title: 'Ordering', page: 9 },
  ]);
  return { meta, doc, credits: credits.catalogue };
}

// =====================================================================
await mkdir(outDir, { recursive: true });
const manifest = [];
for (const build of [travel, recipes, catalogue]) {
  const { meta, doc, credits: photoCredits } = await build();
  const bytes = await doc.save();
  await writeFile(join(outDir, meta.file), bytes);
  console.log(`${meta.file}: ${doc.getPageCount()} pages, ${(bytes.length / 1024 / 1024).toFixed(2)} MB`);
  manifest.push({
    ...meta,
    cover: meta.file.replace('.pdf', '-cover.jpg'),
    pages: doc.getPageCount(),
    allowDownload: true,
    allowShare: true,
    credits: uniqueCredits(photoCredits).map(({ name, profile, page }) => ({ name, profile, page })),
  });
}
await writeFile(join(outDir, 'index.json'), JSON.stringify({ publications: manifest }, null, 2) + '\n');
console.log('wrote samples/index.json (run check-samples.mjs to render covers)');
