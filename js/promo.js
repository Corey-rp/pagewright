// Promo kit: ready-made share images of a publication (Pro). Drawn on a canvas in the browser
// from the cover, title and publisher, in two sizes: a square post and a tall story.
import { esc, icon, siteBase, toast, $ } from './ui.js';
import { trackEvent } from './analytics.js';

const FORMATS = [
  { id: 'square', name: 'Square post', note: '1080 x 1080, for feeds', w: 1080, h: 1080 },
  { id: 'story', name: 'Story', note: '1080 x 1920, for stories and reels', w: 1080, h: 1920 },
];
const PAPER = '#F5F1E8';
const INK = '#141210';
const MUTED = '#5C564D';
const RED = '#C8321E';
const SERIF = '"Fraunces", Georgia, serif';
const SANS = '"Inter", system-ui, sans-serif';

/** Loads the cover through fetch so the canvas can be exported (the storage sends CORS headers). */
async function loadCover(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { mode: 'cors', cache: 'no-store' });
    if (!res.ok) return null;
    return await createImageBitmap(await res.blob());
  } catch { return null; }
}

/** Splits text into at most maxLines lines that fit maxWidth, ending with an ellipsis if cut. */
function wrap(ctx, text, maxWidth, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width <= maxWidth || !line) line = test;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last && ctx.measureText(`${last}...`).width > maxWidth) last = last.replace(/\s*\S+$/, '');
    kept[maxLines - 1] = `${last}...`;
    return kept;
  }
  return lines;
}

function drawCover(ctx, img, x, y, maxW, maxH) {
  const ratio = img ? img.width / img.height : 3 / 4;
  let w = maxW; let h = w / ratio;
  if (h > maxH) { h = maxH; w = h * ratio; }
  const left = x + (maxW - w) / 2;
  const top = y + (maxH - h) / 2;
  ctx.save();
  ctx.shadowColor = 'rgba(20, 18, 16, .35)';
  ctx.shadowBlur = 48;
  ctx.shadowOffsetY = 24;
  ctx.fillStyle = '#E2DACA';
  ctx.fillRect(left, top, w, h);
  ctx.restore();
  if (img) ctx.drawImage(img, left, top, w, h);
  return { left, top, w, h };
}

export async function makePromo(pub, format, cover) {
  const f = FORMATS.find((x) => x.id === format);
  const canvas = document.createElement('canvas');
  canvas.width = f.w; canvas.height = f.h;
  const ctx = canvas.getContext('2d');
  await Promise.all([`500 72px ${SERIF}`, `600 28px ${SANS}`].map((font) => document.fonts?.load(font).catch(() => {})));
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, f.w, f.h);
  const pad = 88;
  const link = `${siteBase().replace(/^https?:\/\//, '').replace(/\/$/, '')}`;
  const by = pub.publisher ? `by ${pub.publisher}` : '';

  const text = (x, y, maxW, maxTitleLines, align = 'left') => {
    ctx.textAlign = align;
    ctx.fillStyle = RED;
    ctx.font = `600 26px ${SANS}`;
    ctx.fillText((pub.kind === 'video' ? 'New video' : 'New publication').toUpperCase().split('').join(String.fromCharCode(8202)), x, y);
    ctx.fillStyle = INK;
    ctx.font = `500 76px ${SERIF}`;
    const lines = wrap(ctx, pub.title, maxW, maxTitleLines);
    lines.forEach((l, i) => ctx.fillText(l, x, y + 96 + i * 86));
    let yy = y + 96 + lines.length * 86 + 8;
    if (by) {
      ctx.fillStyle = MUTED;
      ctx.font = `400 32px ${SANS}`;
      ctx.fillText(wrap(ctx, by, maxW, 1)[0], x, yy);
      yy += 48;
    }
    return yy;
  };
  const footer = (y, align = 'left', x = pad) => {
    ctx.textAlign = align;
    ctx.fillStyle = INK;
    ctx.fillRect(align === 'center' ? f.w / 2 - 40 : x, y - 52, 80, 4);
    ctx.font = `600 30px ${SANS}`;
    ctx.fillText('Read it free on Pagewright', x, y);
    ctx.fillStyle = MUTED;
    ctx.font = `400 26px ${SANS}`;
    ctx.fillText(link, x, y + 40);
  };

  if (format === 'square') {
    drawCover(ctx, cover, pad, pad, 430, f.h - pad * 2);
    const tx = pad + 430 + 72;
    const maxW = f.w - tx - pad;
    text(tx, 300, maxW, 4);
    footer(f.h - pad - 40, 'left', tx);
  } else {
    drawCover(ctx, cover, pad + 80, 200, f.w - (pad + 80) * 2, 980);
    text(f.w / 2, 1320, f.w - pad * 2, 3, 'center');
    footer(f.h - 170, 'center', f.w / 2);
  }
  return canvas;
}

/** Opens the promo kit dialog. Pro and Team only; others see what it is and a link to plans. */
export function openPromoDialog(pub, { allowed }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'sheet promo';
  dlg.setAttribute('aria-labelledby', 'promo-title');
  dlg.innerHTML = `
    <div class="sheet__head">
      <h2 id="promo-title">Promo kit</h2>
      <button class="icon-btn" type="button" data-close aria-label="Close promo kit">${icon('close')}</button>
    </div>
    <p class="dl__lede">Share images of <em>${esc(pub.title)}</em> for social posts, made from its cover. Add the link to the publication in your post.</p>
    ${allowed ? `<div class="promo__grid">${FORMATS.map((f) => `
      <figure class="promo__item" data-format="${f.id}">
        <div class="promo__preview promo__preview--${f.id}"><span class="meta">Drawing</span></div>
        <figcaption><strong>${f.name}</strong><small>${f.note}</small></figcaption>
        <button class="btn btn--small" type="button" data-save-promo="${f.id}" disabled>${icon('download')}Download PNG</button>
      </figure>`).join('')}</div>`
      : '<div class="upsell"><p><strong>The promo kit</strong> comes with Pro.</p><a class="btn btn--small" href="#/pricing">Compare plans</a></div>'}`;
  document.body.append(dlg);
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]') || e.target.closest('a[href]')) close(); });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.showModal();
  if (!allowed) return;
  const canvases = {};
  loadCover(pub.coverUrl).then(async (cover) => {
    for (const f of FORMATS) {
      const canvas = await makePromo(pub, f.id, cover);
      canvases[f.id] = canvas;
      const box = $(`[data-format="${f.id}"] .promo__preview`, dlg);
      if (!box) return;
      const img = new Image();
      img.alt = `${f.name} image for ${pub.title}`;
      img.src = canvas.toDataURL('image/png');
      box.replaceChildren(img);
      $(`[data-save-promo="${f.id}"]`, dlg).disabled = false;
    }
  });
  dlg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-save-promo]');
    if (!b) return;
    const id = b.dataset.savePromo;
    canvases[id]?.toBlob((blob) => {
      if (!blob) { toast('Could not make the image.'); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${pub.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'pagewright'}-${id}.png`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      trackEvent('promo-download', { book: pub.id, format: id });
    }, 'image/png');
  });
}
