// Pagewright: version stamps, so a push never leaves a browser with old and new files mixed.
//
// GitHub Pages lets browsers keep files for about 10 minutes. Without stamps, a visitor right
// after a push can get the new index.html with an old cached js/config.js and see a blank page.
//
// This writes an import map into index.html that sends every js/*.js import to
// js/<name>.js?v=<hash of its contents>, and stamps the stylesheet and the entry script the same
// way. A file that did not change keeps its address (and stays cached); a changed file gets a
// new address, so browsers must fetch it.
//
// Run before every commit that changes js/ or css/:   node tools/stamp.mjs
// Check without writing (exits 1 if out of date):     node tools/stamp.mjs --check

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const hash = (rel) => createHash('sha256').update(readFileSync(join(root, rel))).digest('hex').slice(0, 10);

const jsFiles = readdirSync(join(root, 'js')).filter((f) => f.endsWith('.js')).sort();
const imports = Object.fromEntries(jsFiles.map((f) => [`./js/${f}`, `./js/${f}?v=${hash(`js/${f}`)}`]));
const app = imports['./js/app.js'];
const css = `css/styles.css?v=${hash('css/styles.css')}`;

const map = `<!-- stamp:start (written by tools/stamp.mjs; do not edit by hand) -->
  <script type="importmap">
${JSON.stringify({ imports }, null, 2).split('\n').map((l) => '  ' + l).join('\n')}
  </script>
  <link rel="stylesheet" href="${css}">
  <link rel="modulepreload" href="${app.slice(2)}">
  <!-- stamp:end -->`;

const file = join(root, 'index.html');
const before = readFileSync(file, 'utf8');
let html = before;

if (html.includes('<!-- stamp:start')) {
  html = html.replace(/<!-- stamp:start[\s\S]*?<!-- stamp:end -->/, map);
} else {
  // First run: replace the plain stylesheet and modulepreload lines with the stamped block.
  const plain = /<link rel="stylesheet" href="css\/styles\.css[^"]*">\s*<link rel="modulepreload" href="js\/app\.js[^"]*">/;
  if (!plain.test(html)) throw new Error('index.html: could not find the stylesheet and modulepreload lines.');
  html = html.replace(plain, map);
}

// The entry point goes through the import map too (a script src would skip it).
const entry = `<script type="module">import './js/app.js';</script>`;
html = html.replace(/<script type="module"[^>]*src="js\/app\.js[^"]*"><\/script>/, entry);
if (!html.includes(entry)) throw new Error('index.html: could not find the app.js entry script.');

if (process.argv.includes('--check')) {
  if (html !== before) { console.error('Stamps are out of date. Run: node tools/stamp.mjs'); process.exit(1); }
  console.log('Stamps are up to date.');
} else if (html !== before) {
  writeFileSync(file, html);
  console.log(`Stamped ${jsFiles.length} scripts and the stylesheet.`);
} else {
  console.log('Stamps already up to date.');
}
