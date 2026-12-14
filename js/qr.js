// QR codes for share links, drawn from qrcode-generator's module grid (vendor/qrcode, MIT).
// Error correction level M, a 4-module quiet zone, dark ink on white so every scanner reads it.
import { qrcode } from '../vendor/qrcode/qrcode.mjs';

const QUIET = 4;

function matrix(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return { n, dark: (r, c) => qr.isDark(r, c) };
}

/** An SVG string of the code, one path, scalable. */
export function qrSvg(text, { label = 'QR code' } = {}) {
  const { n, dark } = matrix(text);
  const size = n + QUIET * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (dark(r, c)) d += `M${c + QUIET} ${r + QUIET}h1v1h-1z`;
  }
  const safe = String(label).replace(/[<>&"]/g, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="${safe}"><rect width="${size}" height="${size}" fill="#ffffff"/><path d="${d}" fill="#141210"/></svg>`;
}

/** A PNG Blob of the code, about `px` pixels wide, with whole pixels per module. */
export function qrPng(text, px = 1024) {
  const { n, dark } = matrix(text);
  const size = n + QUIET * 2;
  const scale = Math.max(1, Math.floor(px / size));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size * scale;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#141210';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (dark(r, c)) ctx.fillRect((c + QUIET) * scale, (r + QUIET) * scale, scale, scale);
  }
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
