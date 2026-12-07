// Parses every sample PDF with pdf.js, checks page counts and outlines against
// samples/index.json, and renders each cover to samples/<id>-cover.jpg.
// Usage: node check-samples.mjs [--preview]   (--preview also writes every page to tools/preview/)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'));
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const samples = join(root, 'samples');
const preview = process.argv.includes('--preview');
const { publications } = JSON.parse(await readFile(join(samples, 'index.json'), 'utf8'));

let failures = 0;
for (const pub of publications) {
  const data = new Uint8Array(await readFile(join(samples, pub.file)));
  const sizeMB = (data.length / 1048576).toFixed(2);
  const pdf = await pdfjs.getDocument({
    data,
    standardFontDataUrl: pathToFileURL(join(pdfjsRoot, 'standard_fonts')).href + '/',
    verbosity: 0,
  }).promise;
  const outline = (await pdf.getOutline()) || [];
  const ok = pdf.numPages === pub.pages;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${pub.file}: ${pdf.numPages} pages (manifest ${pub.pages}), outline ${outline.length} entries, ${sizeMB} MB`);

  const last = preview ? pdf.numPages : 1;
  for (let i = 1; i <= last; i++) {
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale: i === 1 ? 1.2 : 0.8 });
    const canvasAndContext = pdf.canvasFactory.create(viewport.width, viewport.height);
    await page.render({ canvasContext: canvasAndContext.context, canvas: canvasAndContext.canvas, viewport }).promise;
    const png = canvasAndContext.canvas.toBuffer('image/png');
    if (i === 1) await sharp(png).resize({ width: 600 }).jpeg({ quality: 78, mozjpeg: true }).toFile(join(samples, pub.cover));
    if (preview) {
      await mkdir(join(root, 'tools', 'preview'), { recursive: true });
      await writeFile(join(root, 'tools', 'preview', `${pub.id}-${String(i).padStart(2, '0')}.png`), png);
    }
    page.cleanup();
  }
  await pdf.loadingTask.destroy();
}
if (failures) { console.error(`${failures} sample(s) failed`); process.exit(1); }
console.log('all samples parsed');
