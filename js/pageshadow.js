// Shadows on a turning page. page-flip redraws a new gradient for every frame, which is slow without
// a graphics card. These are painted once; after that only their position, width and strength change.
// The places and sizes are the ones page-flip works out itself.

// The two shadows meet along the fold: each fades in over this many pixels, so no line shows between them.
const EDGE = 2;

// Black at a low strength darkens the page without shifting its colour.
const shade = (stops) => stops.map(([a, at]) => `rgb(0 0 0 / ${a}) ${typeof at === 'string' ? at : `${at}%`}`).join(', ');
// Fades that slow down towards the end, so a shadow has no visible edge. Up to nine steps each:
// graphics cards handle longer lists in a separate, slower way.
const CAST = shade([[1, `${EDGE}px`], [.7, 20], [.43, 41], [.22, 61], [.08, 80], [.02, 92], [0, 100]]);
// The curl: dark in the fold, a lighter band where the paper bends, then a soft shade.
const CURL = shade([[.95, `${EDGE}px`], [.55, 8], [.15, 15], [.55, 24], [.9, 34], [.45, 57], [.12, 81], [0, 100]]);
// The same fade the other way round, darkest at the outer edge.
const SWING = shade([[.02, 9], [.075, 20], [.19, 35], [.38, 53], [.66, 76], [1, 100]]);

const strip = (box, gradient) => {
  if (!box.firstElementChild) {
    const el = document.createElement('div');
    el.style.cssText = `position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform, opacity; background: linear-gradient(90deg, transparent, ${gradient})`;
    box.append(el);
  }
  return box.firstElementChild;
};

/** Call once after loadFromHTML(). */
export function softShadows(flip) {
  const r = flip.getRender();

  // side: 1 when the shadow runs to the right of the fold, -1 to the left. clip: the page it falls on.
  const draw = (box, gradient, clip, width, side) => {
    const { height, pageWidth } = r.getRect();
    if (!pageWidth || !height) return; // the book is hidden: there is nothing to shade, and no size to divide by
    const { pos, angle, opacity } = r.shadow;
    const at = r.convertToGlobal(pos);
    const el = strip(box, gradient);
    const full = pageWidth * .75; // the widest it gets
    box.style.cssText = `display: block; overflow: hidden; z-index: ${r.getSettings().startZIndex + 10}; width: ${pageWidth}px; height: ${height}px; transform-origin: 0 0; transform: ${clip}`;
    el.style.width = `${full}px`;
    el.style.height = `${2 * height}px`;
    el.style.opacity = opacity;
    el.style.transform = new DOMMatrix(clip).inverse()
      .multiply(new DOMMatrix().translate(at.x, at.y).rotate((angle + 1.5 * Math.PI) * 180 / Math.PI).scale(side * Math.max(.001, width / full), 1).translate(-EDGE / 2, -100));
  };

  r.drawOuterShadow = () => {
    const { left, top, pageWidth } = r.getRect();
    const back = r.getDirection() === 1;
    draw(r.outerShadow, CAST, `matrix(1, 0, 0, 1, ${left + (back ? 0 : pageWidth)}, ${top})`, r.shadow.width, back ? -1 : 1);
  };
  r.drawInnerShadow = () => {
    // Clipped to the turning page, which lies at an angle.
    const { height, pageWidth } = r.getRect();
    const [a, b, c] = [r.pageRect.topLeft, r.pageRect.topRight, r.pageRect.bottomLeft].map((p) => r.convertToGlobal(p));
    const m = [(b.x - a.x) / pageWidth, (b.y - a.y) / pageWidth, (c.x - a.x) / height, (c.y - a.y) / height, a.x, a.y];
    draw(r.innerShadow, CURL, `matrix(${m.map((v) => v.toFixed(5)).join(', ')})`, r.shadow.width * .75, r.getDirection() === 1 ? 1 : -1);
  };

  // Stiff pages (the cover) swing on the spine instead of folding.
  const swing = (box, gradient, opacity, side, z) => {
    const { left, width, height, pageWidth } = r.getRect();
    if (!pageWidth) return;
    const p = r.shadow.progress > 100 ? 200 - r.shadow.progress : r.shadow.progress;
    const w = Math.min(pageWidth, (100 - p) * 2.5 * pageWidth / 100 + 20);
    const el = strip(box, gradient);
    box.style.cssText = `display: block; z-index: ${r.getSettings().startZIndex + z}; left: ${left + width / 2}px`;
    el.style.width = `${pageWidth}px`;
    el.style.height = `${height}px`;
    el.style.opacity = opacity(p);
    el.style.transform = `scaleX(${side * w / pageWidth})`;
  };
  const turned = () => (r.getDirection() === 0) === (r.shadow.progress > 100);
  r.drawHardOuterShadow = () => swing(r.hardShadow, SWING, () => r.shadow.opacity, turned() ? -1 : 1, 4);
  r.drawHardInnerShadow = () => swing(r.hardInnerShadow, CAST, (p) => r.shadow.opacity * p / 100, turned() ? 1 : -1, 5);
}
