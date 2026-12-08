// Page sorter: a grid of page thumbnails (shown as the book's spreads: cover alone, then 2-3,
// 4-5 ...) or a list, remembered per browser. Pages move by:
//   drag and drop (pointer events: mouse drag, or long-press then drag on touch; auto-scroll
//   near the window edges; a red bar shows where the page will land),
//   the per-page menu (Move to page N, Move to start, Move to end, Remove) and up/down buttons,
//   multi-select (checkbox, Ctrl/Cmd-click, Shift-click for a range) to move or remove together,
//   the keyboard: focus a page, Space picks it up, arrows move it, Space drops, Esc cancels.
// Items are opaque objects; the caller supplies how to show them and gets onChange(items).
import { esc, icon, $, $$ } from './ui.js';

const VIEW_KEY = 'pw:sorterView';
const readView = () => { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'; } catch { return 'grid'; } };
const LONG_PRESS_MS = 350;
const EDGE_PX = 70;

/** Moves the items at `idx` (any order) so the block starts at final position `pos`. Pure. */
export function moveBlock(items, idx, pos) {
  const pick = new Set(idx);
  const block = items.filter((_, i) => pick.has(i));
  const rest = items.filter((_, i) => !pick.has(i));
  const at = Math.max(0, Math.min(pos, rest.length));
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

/** Moves the items at `idx` to just before original index `before` (0..n). Pure. */
export function moveBefore(items, idx, before) {
  const shift = idx.filter((i) => i < before).length;
  return moveBlock(items, idx, before - shift);
}

/** Shortens a long label in the middle so the start (page number) and the file extension both stay visible. */
function shortLabel(s, max = 34) {
  if (s.length <= max) return s;
  const ext = (s.match(/\.[a-z0-9]{2,5}$/i) || [''])[0];
  const keep = max - ext.length - 1;
  const head = Math.ceil(keep * 0.65);
  return `${s.slice(0, head)}…${s.slice(s.length - ext.length - (keep - head), s.length)}`;
}

export function createSorter(host, opts) {
  const { thumb, label, meta, warning = () => '', onChange = () => {}, disabled = () => false } = opts;
  let items = [...(opts.items || [])];
  let view = readView();
  const selected = new Set();
  let anchor = null; // last clicked item, for Shift ranges
  let held = null; // keyboard pick-up: { item, from: items snapshot }

  host.classList.add('sorter-host');
  host.innerHTML = `
    <div class="sorter-bar">
      <div class="seg" role="group" aria-label="Page view">
        <button type="button" class="seg__btn" data-view="grid" aria-pressed="false">${icon('grid')}Grid</button>
        <button type="button" class="seg__btn" data-view="list" aria-pressed="false">${icon('list')}List</button>
      </div>
      <div class="sorter-sel" hidden>
        <span class="meta" data-selcount></span>
        <label class="sorter-sel__to">Move to page <input type="number" min="1" inputmode="numeric" data-selpos></label>
        <button type="button" class="btn btn--small" data-selmove>Move</button>
        <button type="button" class="btn btn--small" data-selstart>To start</button>
        <button type="button" class="btn btn--small" data-selend>To end</button>
        <button type="button" class="btn btn--small btn--danger" data-seldel>Remove</button>
        <button type="button" class="btn btn--small" data-selclear>Clear</button>
      </div>
    </div>
    <p class="meta sorter-help">Drag pages to reorder (on touch screens, press and hold first). Or focus a page, press Space, move it with the arrow keys and press Space again. Pages are shown as they pair up in the book.</p>
    <div class="sorter" role="list" aria-label="Pages"></div>
    <p class="vh" aria-live="assertive" data-live></p>`;
  const box = $('.sorter', host);
  const live = $('[data-live]', host);
  const say = (msg) => { live.textContent = ''; requestAnimationFrame(() => { live.textContent = msg; }); };

  const indexOf = (it) => items.indexOf(it);
  const commit = (next, msg, focusItem) => {
    items = next;
    render(focusItem);
    if (msg) say(msg);
    onChange(items);
  };

  function itemHtml(it, i) {
    const n = items.length;
    const lab = label(it, i);
    const w = warning(it);
    const side = i === 0 ? 'is-cover' : i % 2 ? 'is-left' : 'is-right';
    return `<div class="sort-item ${side} ${selected.has(it) ? 'is-selected' : ''} ${held?.item === it ? 'is-held' : ''}" role="listitem" tabindex="0" data-i="${i}"
        aria-label="Page ${i + 1} of ${n}: ${esc(lab)}${selected.has(it) ? ', selected' : ''}">
      <label class="sort-item__check"><input type="checkbox" data-select ${selected.has(it) ? 'checked' : ''}><span class="vh">Select page ${i + 1}</span></label>
      <span class="sort-item__thumb">${thumb(it, i)}</span>
      <span class="sort-item__text">
        <strong><span class="sort-item__num">${i + 1}</span><span class="sort-item__label" title="${esc(lab)}">${esc(view === 'list' ? lab : shortLabel(lab, 24))}</span></strong>
        <span class="meta">${meta(it, i)}</span>
        ${w ? `<span class="page-row__warn">${esc(w)}</span>` : ''}
        <span class="page-row__bar" hidden><span></span></span>
      </span>
      <span class="sort-item__tools">
        <button class="icon-btn" type="button" data-move="-1" aria-label="Move page ${i + 1} up" ${i === 0 ? 'disabled' : ''}>${icon('chevron-left', 'icon--up')}</button>
        <button class="icon-btn" type="button" data-move="1" aria-label="Move page ${i + 1} down" ${i === n - 1 ? 'disabled' : ''}>${icon('chevron-right', 'icon--down')}</button>
        <details class="sort-menu">
          <summary class="icon-btn" aria-label="More actions for page ${i + 1}">${icon('list')}</summary>
          <div class="sort-menu__body">
            <label>Move to page <input type="number" min="1" max="${n}" value="${i + 1}" inputmode="numeric" data-topos></label>
            <button type="button" class="btn btn--small" data-goto>Move</button>
            <button type="button" class="btn btn--small" data-start ${i === 0 ? 'disabled' : ''}>Move to start</button>
            <button type="button" class="btn btn--small" data-end ${i === n - 1 ? 'disabled' : ''}>Move to end</button>
            <button type="button" class="btn btn--small btn--danger" data-remove>Remove</button>
          </div>
        </details>
      </span>
    </div>`;
  }

  function render(focusItem = null, focusSel = null) {
    host.classList.toggle('is-list', view === 'list');
    $$('[data-view]', host).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    // Spreads: [0], [1,2], [3,4] ...
    const groups = items.length ? [[0]] : [];
    for (let i = 1; i < items.length; i += 2) groups.push(i + 1 < items.length ? [i, i + 1] : [i]);
    box.innerHTML = groups.map((g) => `<div class="spread ${g[0] === 0 ? 'spread--cover' : ''}" role="presentation">${g.map((i) => itemHtml(items[i], i)).join('')}</div>`).join('');
    for (const s of [...selected]) if (!items.includes(s)) selected.delete(s);
    const sel = $('.sorter-sel', host);
    sel.hidden = selected.size === 0;
    $('[data-selcount]', host).textContent = `${selected.size} selected`;
    $('[data-selpos]', host).max = String(items.length);
    if (focusItem && items.includes(focusItem)) {
      const el = box.querySelector(`.sort-item[data-i="${indexOf(focusItem)}"]`);
      ((focusSel && el?.querySelector(`${focusSel}:not([disabled])`)) || el)?.focus();
    }
  }

  // ---- selection
  const toggleSel = (it, on = !selected.has(it)) => { if (on) selected.add(it); else selected.delete(it); };
  const selIdx = () => items.map((it, i) => (selected.has(it) ? i : -1)).filter((i) => i >= 0);
  const groupFor = (it) => (selected.has(it) && selected.size > 1 ? selIdx() : [indexOf(it)]);
  const describe = (idx) => (idx.length > 1 ? `${idx.length} pages` : `Page ${idx[0] + 1}`);

  function moveTo(idx, pos, focusItem) {
    const first = items[idx[0]];
    const next = moveBlock(items, idx, pos);
    const now = next.indexOf(first) + 1;
    commit(next, `${describe(idx)} moved to position ${now}`, focusItem || first);
  }
  function remove(idx) {
    const gone = idx.map((i) => items[i]);
    gone.forEach((g) => selected.delete(g));
    const next = items.filter((_, i) => !idx.includes(i));
    commit(next, `${describe(idx)} removed`);
    opts.onRemove?.(gone);
    (box.querySelector(`.sort-item[data-i="${Math.min(idx[0], next.length - 1)}"]`))?.focus();
  }

  host.addEventListener('click', (e) => {
    const vb = e.target.closest('[data-view]');
    if (vb) { view = vb.dataset.view; try { localStorage.setItem(VIEW_KEY, view); } catch { /* blocked */ } render(); return; }
    if (disabled()) return;
    if (e.target.closest('.sorter-sel')) {
      const idx = selIdx();
      if (!idx.length) return;
      if (e.target.closest('[data-selmove]')) {
        const v = Number($('[data-selpos]', host).value);
        if (!Number.isInteger(v) || v < 1 || v > items.length) { say(`Enter a page number from 1 to ${items.length}`); $('[data-selpos]', host).focus(); return; }
        moveTo(idx, v - 1);
      } else if (e.target.closest('[data-selstart]')) moveTo(idx, 0);
      else if (e.target.closest('[data-selend]')) moveTo(idx, items.length);
      else if (e.target.closest('[data-seldel]')) remove(idx);
      else if (e.target.closest('[data-selclear]')) { selected.clear(); render(); say('Selection cleared'); }
      return;
    }
    const el = e.target.closest('.sort-item');
    if (!el) return;
    const i = Number(el.dataset.i);
    const it = items[i];
    if (e.target.closest('[data-select]')) { toggleSel(it, e.target.checked); anchor = it; render(it, '[data-select]'); return; }
    const mv = e.target.closest('[data-move]');
    if (mv) {
      const d = Number(mv.dataset.move);
      const idx = groupFor(it);
      moveTo(idx, idx[0] + d, it);
      render(it, `[data-move="${d}"]`);
      return;
    }
    if (e.target.closest('[data-goto]')) {
      const v = Number($('[data-topos]', el).value);
      if (!Number.isInteger(v) || v < 1 || v > items.length) { say(`Enter a page number from 1 to ${items.length}`); $('[data-topos]', el).focus(); return; }
      moveTo(groupFor(it), v - 1); return;
    }
    if (e.target.closest('[data-start]')) { moveTo(groupFor(it), 0); return; }
    if (e.target.closest('[data-end]')) { moveTo(groupFor(it), items.length); return; }
    if (e.target.closest('[data-remove]')) { remove(groupFor(it)); return; }
    if (e.target.closest('button, input, summary, details, a, label')) return;
    // Ctrl/Cmd-click toggles, Shift-click selects a range.
    if (e.shiftKey && anchor && items.includes(anchor)) {
      const [a, b] = [indexOf(anchor), i].sort((x, y) => x - y);
      for (let k = a; k <= b; k++) selected.add(items[k]);
      render(it);
    } else if (e.ctrlKey || e.metaKey) {
      toggleSel(it); anchor = it; render(it);
    }
  });
  host.addEventListener('keydown', (e) => {
    if (e.target.closest('[data-topos], [data-selpos]') && e.key === 'Enter') {
      e.preventDefault();
      (e.target.closest('[data-topos]') ? e.target.closest('.sort-menu__body').querySelector('[data-goto]') : $('[data-selmove]', host)).click();
    }
  });

  // ---- keyboard pick-up / move / drop on the focused page
  box.addEventListener('keydown', (e) => {
    const el = e.target.closest('.sort-item');
    if (!el || e.target !== el || disabled()) return;
    const i = Number(el.dataset.i);
    const it = items[i];
    const k = e.key;
    if (k === ' ' || k === 'Spacebar') {
      e.preventDefault();
      if (!held) { held = { item: it, from: [...items], idx: groupFor(it).map((x) => items[x]) }; render(it); say(`${describe(groupFor(it))} picked up. Use the arrow keys to move, Space to drop, Escape to cancel.`); } else {
        const now = indexOf(held.item) + 1;
        held = null; render(it); say(`Dropped at position ${now}`); onChange(items);
      }
      return;
    }
    if (k === 'Escape' && held) {
      e.preventDefault();
      const back = held.from;
      const h = held.item;
      held = null;
      items = back; render(h); say('Move cancelled'); onChange(items);
      return;
    }
    const dir = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[k];
    if (!dir) return;
    e.preventDefault();
    if (held) {
      const idx = held.idx.map((x) => indexOf(x)).sort((a, b) => a - b);
      const pos = Math.max(0, Math.min(items.length - idx.length, idx[0] + dir));
      items = moveBlock(items, idx, pos);
      render(held.item);
      say(`${describe(idx)} moved to position ${indexOf(held.item) + 1}`);
    } else {
      box.querySelector(`.sort-item[data-i="${Math.max(0, Math.min(items.length - 1, i + dir))}"]`)?.focus();
    }
  });

  // ---- pointer drag (mouse: drag past 5px; touch/pen: long-press, then drag)
  let drag = null;
  let scrollRaf = 0;
  const clearMarks = () => $$('.drop-before, .drop-after', box).forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  const preventTouch = (e) => { if (drag?.active) e.preventDefault(); };
  document.addEventListener('touchmove', preventTouch, { passive: false });

  function targetAt(x, y) {
    const els = $$('.sort-item', box).filter((el) => !el.classList.contains('is-dragging'));
    let best = null;
    let bestD = Infinity;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = { el, r }; }
    }
    if (!best) return null;
    const after = view === 'list' ? y > best.r.top + best.r.height / 2 : x > best.r.left + best.r.width / 2;
    return { el: best.el, i: Number(best.el.dataset.i), after };
  }
  function startDrag() {
    drag.active = true;
    drag.el.classList.add('is-dragging');
    const r = drag.el.getBoundingClientRect();
    const ghost = drag.el.cloneNode(true);
    ghost.classList.add('sort-ghost');
    ghost.removeAttribute('tabindex');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.width = `${r.width}px`;
    document.body.append(ghost);
    drag.ghost = ghost;
    drag.dx = drag.x0 - r.left;
    drag.dy = drag.y0 - r.top;
    moveGhost(drag.x0, drag.y0);
    navigator.vibrate?.(15);
    const tick = () => {
      if (!drag?.active) return;
      const h = window.innerHeight;
      if (drag.y < EDGE_PX) window.scrollBy(0, -Math.ceil((EDGE_PX - drag.y) / 4));
      else if (drag.y > h - EDGE_PX) window.scrollBy(0, Math.ceil((drag.y - (h - EDGE_PX)) / 4));
      scrollRaf = requestAnimationFrame(tick);
    };
    scrollRaf = requestAnimationFrame(tick);
  }
  function moveGhost(x, y) {
    drag.ghost.style.transform = `translate(${x - drag.dx}px, ${y - drag.dy}px)`;
    clearMarks();
    const t = targetAt(x, y);
    drag.target = t;
    if (t) t.el.classList.add(t.after ? 'drop-after' : 'drop-before');
  }
  function endDrag(drop) {
    if (!drag) return;
    clearTimeout(drag.timer);
    cancelAnimationFrame(scrollRaf);
    const d = drag;
    drag = null;
    d.ghost?.remove();
    d.el.classList.remove('is-dragging', 'is-pressing');
    clearMarks();
    if (!drop || !d.active || !d.target) return;
    const idx = groupFor(d.item);
    const before = d.target.i + (d.target.after ? 1 : 0);
    if (idx.length === 1 && (before === idx[0] || before === idx[0] + 1)) return;
    const next = moveBefore(items, idx, before);
    commit(next, `${describe(idx)} moved to position ${next.indexOf(d.item) + 1}`, d.item);
  }
  box.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.sort-item');
    if (!el || disabled() || e.button > 0 || e.target.closest('button, input, summary, details, label, a')) return;
    const it = items[Number(el.dataset.i)];
    drag = { el, item: it, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, id: e.pointerId, touch: e.pointerType !== 'mouse', active: false };
    if (drag.touch) {
      el.classList.add('is-pressing');
      drag.timer = setTimeout(() => { if (drag && !drag.active) { try { el.setPointerCapture(e.pointerId); } catch { /* gone */ } startDrag(); } }, LONG_PRESS_MS);
    }
  });
  box.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.x = e.clientX; drag.y = e.clientY;
    if (!drag.active) {
      const moved = Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0);
      if (drag.touch) { if (moved > 10) endDrag(false); return; } // a scroll, not a long press
      if (moved < 5) return;
      try { drag.el.setPointerCapture(e.pointerId); } catch { /* gone */ }
      startDrag();
    }
    e.preventDefault();
    moveGhost(e.clientX, e.clientY);
  });
  box.addEventListener('pointerup', (e) => { if (drag && e.pointerId === drag.id) endDrag(true); });
  box.addEventListener('pointercancel', () => endDrag(false));
  box.addEventListener('contextmenu', (e) => { if (drag) e.preventDefault(); });
  box.addEventListener('dragstart', (e) => e.preventDefault());

  render();
  return {
    get items() { return items; },
    setItems(next) { items = [...next]; render(); },
    add(more) { items = [...items, ...more]; render(); onChange(items); },
    render,
    say,
    destroy() { document.removeEventListener('touchmove', preventTouch); endDrag(false); },
    rows: () => $$('.sort-item', box),
  };
}
