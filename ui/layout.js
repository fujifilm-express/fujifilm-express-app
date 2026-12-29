// Cuentas de los layouts: páginas seguidas con marcos de posición libre. Sin interfaz.
// crates/engine/src/layout.rs encuadra las fotos igual al exportar: si cambia `part`, cambia allí.
import { LAYOUTS, cells, cover } from './canvas.js';

export const MAX_PAGES = 20;
export const MIN = 40; // lado mínimo de un marco
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export const frame = (x, y, w, h, photo = null) => ({ photo, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), fx: 0.5, fy: 0.5, zoom: 1 });
export const blank = (w, h, pages = 1) => ({ w, h, pages, background: '#ffffff', items: [] });

/** Parte de una foto de w × h que se ve en el marco. */
export const part = (w, h, i) => cover(w, h, i.w, i.h, i.fx, i.fy, i.zoom);
/** Nuevo encuadre al arrastrar la foto dentro de su marco. */
export function pan(w, h, i, dx, dy) {
  const s = Math.max(i.w / w, i.h / h) * i.zoom;
  const move = (at, free, d) => (Math.abs(free) < 1 ? at : clamp(at + d / free, 0, 1));
  return { fx: move(i.fx, i.w - w * s, dx), fy: move(i.fy, i.h - h * s, dy) };
}

export const pageOf = (d, i) => clamp(Math.floor((i.x + i.w / 2) / d.w), 0, d.pages - 1);

/** Plantillas de una página, más la foto que ocupa dos. */
export const TEMPLATES = [...LAYOUTS.map((l) => ({ id: l.id, label: l.label })), { id: 'wide', label: 'Una foto en dos páginas' }];
/** Pone una plantilla en una página. Las fotos que hubiera pasan a los marcos nuevos; `left` son las que no caben. */
export function applyTemplate(doc, page, id, margin, gap) {
  const d = structuredClone(doc), wide = id === 'wide';
  if (wide && page + 1 >= d.pages) {
    if (d.pages >= MAX_PAGES) throw new Error(`Un layout tiene como mucho ${MAX_PAGES} páginas`);
    d.pages++;
  }
  const holes = cells({ w: wide ? d.w * 2 : d.w, h: d.h, margin, gap, layout: wide ? 'one' : id });
  if (wide) { // el margen sale del lado corto de una página, no de las dos
    const m = Math.round(Math.min(d.w, d.h) * margin / 100);
    holes[0] = [m, m, d.w * 2 - 2 * m, d.h - 2 * m];
  }
  const mine = d.items.filter((i) => pageOf(d, i) === page), photos = mine.filter((i) => i.photo).map((i) => i.photo);
  d.items = d.items.filter((i) => !mine.includes(i));
  d.items.push(...holes.map(([x, y, w, h], n) => frame(page * d.w + x, y, w, h, photos[n] ?? null)));
  return { doc: d, left: Math.max(0, photos.length - holes.length) };
}
/** Quita una página con sus marcos; las siguientes ocupan su sitio. */
export function removePage(doc, page) {
  const d = structuredClone(doc), before = doc.items.map((i) => pageOf(doc, i));
  d.items = d.items.filter((_, n) => before[n] !== page);
  before.filter((p) => p !== page).forEach((p, n) => { if (p > page) d.items[n].x -= d.w; });
  d.pages--;
  return d;
}
/** El marco más grande con la forma de la foto que cabe centrado en otro. */
export function fitTo(i, w, h) {
  const s = Math.min(i.w / w, i.h / h), nw = Math.max(8, Math.round(w * s)), nh = Math.max(8, Math.round(h * s));
  return { ...i, x: i.x + Math.round((i.w - nw) / 2), y: i.y + Math.round((i.h - nh) / 2), w: nw, h: nh, fx: 0.5, fy: 0.5, zoom: 1 };
}

/** Cambia de tamaño desde el centro, sin cambiar de forma. */
export function grow(i, k, maxW, maxH) {
  const by = clamp(k, MIN / Math.min(i.w, i.h), Math.max(1, Math.min(maxW / i.w, maxH / i.h)));
  const w = Math.round(i.w * by), h = Math.round(i.h * by);
  return { x: Math.round(i.x + (i.w - w) / 2), y: Math.round(i.y + (i.h - h) / 2), w, h };
}

/** Líneas a las que se pegan los marcos: bordes, centros y margen de cada página, y los demás marcos. */
export function guides(d, skip, margin = 0) {
  const m = Math.round(Math.min(d.w, d.h) * margin / 100), x = [], y = [0, d.h / 2, d.h, m, d.h - m];
  for (let p = 0; p < d.pages; p++) x.push(p * d.w, (p + 0.5) * d.w, (p + 1) * d.w, p * d.w + m, (p + 1) * d.w - m);
  d.items.forEach((i, n) => { if (n !== skip) { x.push(i.x, i.x + i.w / 2, i.x + i.w); y.push(i.y, i.y + i.h / 2, i.y + i.h); } });
  return { x, y };
}
/** La línea más cercana a alguno de los puntos, si está a menos de `tol`: cuánto hay que mover y dónde está. */
export function nearest(points, lines, tol) {
  let best = null;
  for (const p of points) for (const l of lines) if (Math.abs(l - p) <= (best ? Math.abs(best.by) - 1e-6 : tol)) best = { by: l - p, at: l };
  return best;
}
export function moveTo(i, x, y, lines, tol) {
  const sx = nearest([x, x + i.w / 2, x + i.w], lines.x, tol), sy = nearest([y, y + i.h / 2, y + i.h], lines.y, tol);
  return { x: Math.round(x + (sx?.by ?? 0)), y: Math.round(y + (sy?.by ?? 0)), lines: { x: sx?.at ?? null, y: sy?.at ?? null } };
}
/** Cambia el tamaño desde un lado o una esquina (n, s, e, w, ne…). Las esquinas mantienen la forma, salvo con `free`. */
export function resize(i, side, dx, dy, { free = false, lines, tol = 0, maxW = Infinity, maxH = Infinity } = {}) {
  const west = side.includes('w'), north = side.includes('n'), across = west || side.includes('e'), down = north || side.includes('s');
  const keep = across && down && !free, shown = { x: null, y: null };
  const edge = (at, d, set, axis) => {
    const near = set && nearest([at + d], set, tol);
    if (near) shown[axis] = near.at;
    return at + d + (near?.by ?? 0);
  };
  let { w, h } = i;
  if (across) { const e = edge(west ? i.x : i.x + i.w, dx, lines?.x, 'x'); w = clamp(west ? i.x + i.w - e : e - i.x, MIN, maxW); }
  if (keep) {
    const ratio = i.w / i.h;
    w = clamp(w, Math.max(MIN, MIN * ratio), Math.min(maxW, maxH * ratio));
    h = w / ratio;
  } else if (down) { const e = edge(north ? i.y : i.y + i.h, dy, lines?.y, 'y'); h = clamp(north ? i.y + i.h - e : e - i.y, MIN, maxH); }
  w = Math.round(w); h = Math.round(h);
  return { x: west ? i.x + i.w - w : i.x, y: north ? i.y + i.h - h : i.y, w, h, lines: shown };
}
