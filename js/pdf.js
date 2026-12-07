// Thin wrapper around the vendored pdf.js build. Loaded lazily so the home page stays light.

const VENDOR = new URL('../vendor/pdfjs/', import.meta.url).href;
let libPromise;

export function loadPdfjs() {
  libPromise ??= import('../vendor/pdfjs/pdf.min.mjs').then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = `${VENDOR}pdf.worker.min.mjs`;
    return lib;
  });
  return libPromise;
}

/** Opens a PDF. `source` is { url } or { data }. Returns { pdf, task }. */
export async function openPdf(source, onProgress) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({
    ...source,
    cMapUrl: `${VENDOR}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${VENDOR}standard_fonts/`,
    wasmUrl: `${VENDOR}wasm/`,
    iccUrl: `${VENDOR}iccs/`,
    isEvalSupported: false,
    enableXfa: false,
  });
  if (onProgress) task.onProgress = ({ loaded, total }) => total && onProgress(loaded / total);
  const pdf = await task.promise;
  return { pdf, task };
}

/**
 * Renders page `num` (1-based) to a new canvas `widthPx` wide.
 * Returns { canvas, cancel, promise } so callers can abort stale renders.
 */
export function renderPage(pdf, num, widthPx) {
  let renderTask = null;
  let cancelled = false;
  const canvas = document.createElement('canvas');
  const promise = (async () => {
    const page = await pdf.getPage(num);
    if (cancelled) throw new Error('cancelled');
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: widthPx / base.width });
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    renderTask = page.render({ canvasContext: ctx, canvas, viewport });
    await renderTask.promise;
    page.cleanup();
    return canvas;
  })();
  return {
    canvas,
    promise,
    cancel() {
      cancelled = true;
      try { renderTask?.cancel(); } catch { /* already finished */ }
    },
  };
}

export const canvasToBlob = (canvas, quality = 0.72) =>
  new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));

/** Flattens the PDF outline into [{ title, page (0-based), depth, children }]. */
export async function getOutline(pdf) {
  const outline = await pdf.getOutline().catch(() => null);
  if (!outline?.length) return [];
  async function resolve(items, depth) {
    const out = [];
    for (const item of items) {
      let page = null;
      try {
        let dest = item.dest;
        if (typeof dest === 'string') dest = await pdf.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) {
          page = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
        }
      } catch { /* unresolved destination */ }
      out.push({ title: item.title || 'Untitled', page, depth, children: item.items?.length ? await resolve(item.items, depth + 1) : [] });
    }
    return out;
  }
  return resolve(outline, 0);
}
