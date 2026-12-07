// Downloads the Unsplash photos listed in photos.json and checks each is a real JPEG.
// Usage: node tools/fetch-photos.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const list = JSON.parse(await readFile(join(root, 'tools', 'photos.json'), 'utf8'));

for (const [group, photos] of Object.entries(list)) {
  const dir = group === 'site' ? join(root, 'images') : join(root, 'images', 'samples');
  await mkdir(dir, { recursive: true });
  for (const p of photos) {
    const url = `https://images.unsplash.com/photo-${p.id}?fm=jpg&q=70&w=${p.w || 1200}&fit=max`;
    const res = await fetch(url);
    const buf = Buffer.from(await res.arrayBuffer());
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (!res.ok || !isJpeg) { console.error(`FAIL ${group}/${p.file} ${res.status} ${res.headers.get('content-type')}`); continue; }
    await writeFile(join(dir, p.file), buf);
    console.log(`ok ${group}/${p.file} ${(buf.length / 1024).toFixed(0)} KB`);
  }
}
