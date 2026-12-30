// Cuentas de los layouts: páginas seguidas con marcos de posición libre. Sin interfaz.
// crates/engine/src/layout.rs encuadra las fotos igual al exportar: si cambia `part`, cambia allí.
import { tr } from './i18n.js';
import { LAYOUTS, cover, split } from './canvas.js';

export const MAX_PAGES = 20;
export const MIN = 40; // lado mínimo de un marco
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export const frame = (x, y, w, h, photo = null) => ({ photo, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), fx: 0.5, fy: 0.5, zoom: 1 });
/** Un marco es para una foto o para un texto. */
export const isText = (i) => i.text != null;
/** Un marco que espera su foto. */
/** Escala de la miniatura: el layout entero si cabe; los muy largos se cortan antes que quedar diminutos. */
export const cardScale = (doc, width, height = 150, least = 80) => Math.min(height / doc.h, Math.max(least / doc.h, width / (doc.pages * doc.w)));
export const isHole = (i) => !i.photo && !isText(i);
export const blank = (w, h, pages = 1) => ({ w, h, pages, background: '#ffffff', items: [] });

const MIN_ZOOM = 0.1, MAX_ZOOM = 4;
/** Ampliación permitida. Cerca de 1 se queda en 1, que es cuando la foto llena justo el marco. */
export const zoomed = (z) => (Math.abs(z - 1) < 0.02 ? 1 : clamp(Math.round(z * 100) / 100, MIN_ZOOM, MAX_ZOOM));

/** Qué parte de una foto de w × h se ve (from) y en qué parte del marco (to). Con menos de 1 no lo llena y asoma el fondo. */
export function part(w, h, i) {
  const s = Math.max(i.w / w, i.h / h) * i.zoom;
  const tw = clamp(Math.round(w * s), 1, i.w), th = clamp(Math.round(h * s), 1, i.h);
  return { from: cover(w, h, i.w, i.h, i.fx, i.fy, i.zoom), to: [Math.round((i.w - tw) * i.fx), Math.round((i.h - th) * i.fy), tw, th] };
}
/** Ampliación con la que la foto se ve entera. Se redondea hacia abajo para no cortar nada. */
export const whole = (w, h, i) => clamp(Math.floor(Math.min(i.w / w, i.h / h) / Math.max(i.w / w, i.h / h) * 1000) / 1000, MIN_ZOOM, 1);
/** Nuevo encuadre al arrastrar la foto dentro de su marco. */
export function pan(w, h, i, dx, dy) {
  const s = Math.max(i.w / w, i.h / h) * i.zoom;
  const move = (at, free, d) => (Math.abs(free) < 1 ? at : clamp(at + d / free, 0, 1));
  return { fx: move(i.fx, i.w - w * s, dx), fy: move(i.fy, i.h - h * s, dy) };
}

export const pageOf = (d, i) => clamp(Math.floor((i.x + i.w / 2) / d.w), 0, d.pages - 1);

/** Collages que siguen de una página a otra: siempre hay alguna foto en la unión. */
const SPREADS = [
  { id: 'wide', label: tr('Una foto en dos páginas'), pages: 2, cols: 1, rows: 1, cells: [[0, 0, 1, 1]] },
  { id: 'columns', label: tr('Tres columnas en dos páginas'), pages: 2, cols: 3, rows: 1, cells: [[0, 0, 1, 1], [1, 0, 1, 1], [2, 0, 1, 1]] },
  { id: 'big-left', label: tr('Una grande y dos a la derecha'), pages: 2, cols: 3, rows: 2, cells: [[0, 0, 2, 2], [2, 0, 1, 1], [2, 1, 1, 1]] },
  { id: 'big-right', label: tr('Dos a la izquierda y una grande'), pages: 2, cols: 3, rows: 2, cells: [[0, 0, 1, 1], [0, 1, 1, 1], [1, 0, 2, 2]] },
  { id: 'big-middle', label: tr('Una grande en el centro y dos a cada lado'), pages: 2, cols: 4, rows: 2, cells: [[0, 0, 1, 1], [0, 1, 1, 1], [1, 0, 2, 2], [3, 0, 1, 1], [3, 1, 1, 1]] },
  { id: 'album', label: tr('Seis: dos verticales, una grande y tres debajo'), pages: 2, cols: 8, rows: 5, cells: [[0, 0, 2, 3], [2, 0, 4, 3], [6, 0, 2, 3], [0, 3, 3, 2], [3, 3, 2, 2], [5, 3, 3, 2]] },
  { id: 'wall', label: tr('Seis en dos filas desiguales'), pages: 2, cols: 12, rows: 2, cells: [[0, 0, 4, 1], [4, 0, 4, 1], [8, 0, 4, 1], [0, 1, 3, 1], [3, 1, 6, 1], [9, 1, 3, 1]] },
  { id: 'steps', label: tr('Seis en tres columnas desiguales'), pages: 2, cols: 3, rows: 5, cells: [[0, 0, 1, 3], [0, 3, 1, 2], [1, 0, 1, 2], [1, 2, 1, 3], [2, 0, 1, 3], [2, 3, 1, 2]] },
  { id: 'mosaic', label: tr('Mosaico de nueve'), pages: 2, cols: 8, rows: 3, cells: [[0, 0, 3, 1], [3, 0, 3, 1], [6, 0, 2, 1], [0, 1, 2, 1], [2, 1, 4, 1], [6, 1, 2, 1], [0, 2, 3, 1], [3, 2, 3, 1], [6, 2, 2, 1]] },
  { id: 'trio', label: tr('Dos grandes y cuatro pequeñas en tres páginas'), pages: 3, cols: 12, rows: 2, cells: [[0, 0, 2, 1], [0, 1, 2, 1], [2, 0, 4, 2], [6, 0, 4, 2], [10, 0, 2, 1], [10, 1, 2, 1]] },
  { id: 'ribbon', label: tr('Ocho en dos filas y tres páginas'), pages: 3, cols: 12, rows: 5, cells: [[0, 0, 2, 3], [2, 0, 4, 3], [6, 0, 4, 3], [10, 0, 2, 3], [0, 3, 3, 2], [3, 3, 3, 2], [6, 3, 3, 2], [9, 3, 3, 2]] },
];
export const TEMPLATES = [...LAYOUTS.map((l) => ({ ...l, pages: 1 })), ...SPREADS];
/**
 * Pone una plantilla en una página, o desde ella si ocupa varias. Las fotos que hubiera pasan a los marcos nuevos; `left` son
 * las que no caben.
 */
export function applyTemplate(doc, page, id, margin, gap) {
  const d = structuredClone(doc), t = TEMPLATES.find((x) => x.id === id);
  // Sobre un collage que ya sigue en otra página, se empieza donde empieza él.
  const list = blocks(d), first = t.pages > 1 ? list[blockAt(list, page)][0] : page;
  if (first + t.pages > MAX_PAGES) throw new Error(tr`Un layout tiene como mucho ${MAX_PAGES} páginas`);
  d.pages = Math.max(d.pages, first + t.pages);
  const from = first * d.w, to = from + t.pages * d.w, here = d.items.filter((i) => { const p = pageOf(d, i); return p >= first && p < first + t.pages; });
  const words = here.filter(isText), photos = here.filter((i) => i.photo).map((i) => i.photo);
  d.items = d.items.filter((i) => !here.includes(i));
  // Una foto de la página de al lado que asomaba aquí se queda en la suya.
  for (const i of d.items) {
    if (isText(i) || i.x + i.w <= from + 2 || i.x >= to - 2) continue;
    if (i.x < from) i.w = from - i.x; else { i.w -= to - i.x; i.x = to; }
  }
  // El margen y la separación salen del lado corto de una página, no de todas.
  const holes = split(t.pages * d.w, d.h, pixels(d, margin), pixels(d, gap), t);
  d.items.push(...holes.map(([x, y, w, h], n) => frame(from + x, y, w, h, photos[n] ?? null)), ...words); // el texto, siempre delante
  return { doc: d, left: Math.max(0, photos.length - holes.length) };
}
const PER_PAGE = 4;
export const MAX_PHOTOS = MAX_PAGES * PER_PAGE;
/** Número fijo entre 0 y 1 para cada combinación, para que un mismo reparto salga siempre igual. */
const chance = (...n) => { const x = Math.sin(n.reduce((a, b) => a * 31.7 + b + 1, 7)) * 43758.5453; return x - Math.floor(x); };
/**
 * Reparte fotos `{ id, w, h }` en páginas, en su orden: elige las plantillas que menos las recortan y evita repetir la de la
 * página anterior. Con `collage` prefiere las que siguen de una página a otra. Cada `variant` da otro reparto.
 */
export function arrange(photos, { w, h, margin, gap }, variant = 0, collage = false) {
  if (!photos.length || photos.length > MAX_PHOTOS) throw new Error(tr`Elige entre 1 y ${MAX_PHOTOS} fotos`);
  const page = { ...blank(w, h), margin, gap };
  const kinds = [...TEMPLATES.map((t) => t.id), 'whole'].map((id) => {
    const { pages, items } = applyTemplate(page, 0, id === 'whole' ? 'one' : id, margin, gap).doc;
    return { id, pages, items, n: items.length, spread: pages > 1 && items.length > 1 };
  }).filter((k) => k.items.every((i) => i.w >= MIN && i.h >= MIN));
  const cost = (k, from) => {
    // Lo que se recorta de cada foto; una entera no pierde nada, pero deja mucho fondo.
    const cut = k.id === 'whole' ? 0.3 : k.items.reduce((sum, i, n) => { const a = photos[from + n].w / photos[from + n].h, b = i.w / i.h; return sum + 1 - Math.min(a / b, b / a); }, 0);
    const size = k.spread ? 0.1 * k.pages + 0.03 * k.n : (k.id === 'wide' ? 0.35 : 0.1) + [0, 0, 0, 0.05, 0.15][k.n];
    return cut + size + (collage && !k.spread ? 0.6 : 0) + (variant ? 0.8 * chance(variant, from, kinds.indexOf(k)) : 0);
  };
  // Mejor reparto hasta cada foto, según las páginas gastadas y la última plantilla.
  const best = photos.map(() => new Map());
  best.push(new Map());
  best[0].set('0', { cost: 0, pages: 0, kind: null, prev: null });
  for (let i = 0; i < photos.length; i++) for (const k of kinds) {
    if (i + k.n > photos.length || !best[i].size) continue;
    const own = cost(k, i);
    for (const s of best[i].values()) {
      const pages = s.pages + k.pages, total = s.cost + own + (s.kind === k ? 0.25 : 0), key = `${pages} ${k.id}`;
      if (pages <= MAX_PAGES && !(best[i + k.n].get(key)?.cost <= total)) best[i + k.n].set(key, { cost: total, pages, kind: k, prev: s });
    }
  }
  const last = [...best.at(-1).values()].reduce((a, b) => (b.cost < a.cost ? b : a)), steps = [];
  for (let s = last; s.kind; s = s.prev) steps.unshift(s.kind);
  const d = { ...page, pages: last.pages };
  let at = 0, n = 0;
  for (const k of steps) {
    for (const i of k.items) {
      const p = photos[n++], f = { ...i, x: i.x + at * w, photo: p.id };
      d.items.push(k.id === 'whole' ? fitTo(f, p.w, p.h) : f);
    }
    at += k.pages;
  }
  return d;
}

const pixels = (d, pct) => Math.round(Math.min(d.w, d.h) * pct / 100);
/** Margen y separación que ya tiene un layout guardado sin ellos, en tanto por ciento del lado corto. */
export function spacing(d, margin, gap) {
  const frames = d.items.filter((i) => !isText(i)), inside = frames.flatMap((i) => [mod(i.x, d.w), mod(-i.x - i.w, d.w), i.y, d.h - i.y - i.h]).filter((v) => v >= 0);
  const between = [];
  for (const a of frames) for (const b of frames) {
    if (a === b || pageOf(d, a) !== pageOf(d, b)) continue;
    if (overlap(a, b, 'y') && b.x >= a.x + a.w) between.push(b.x - a.x - a.w);
    if (overlap(a, b, 'x') && b.y >= a.y + a.h) between.push(b.y - a.y - a.h);
  }
  const pct = (list, max, other) => (list.length ? Math.min(max, Math.min(...list) / Math.min(d.w, d.h) * 100) : other);
  return { margin: pct(inside, 20, margin), gap: pct(between, 10, gap) };
}
const mod = (a, n) => ((a % n) + n) % n;
const overlap = (a, b, axis) => (axis === 'x' ? a.x < b.x + b.w && b.x < a.x + a.w : a.y < b.y + b.h && b.y < a.y + a.h);

/** Pasa los marcos a otra medida, margen o separación. Conserva fotos y encuadres; lo que ya invade el margen sigue haciéndolo. */
function reshape(doc, to) {
  const d = Object.assign(structuredClone(doc), to), [m0, g0, m1, g1] = [pixels(doc, doc.margin), pixels(doc, doc.gap), pixels(d, d.margin), pixels(d, d.gap)];
  // Un collage que sigue de una página a otra se ajusta entero, salvo que sus páginas tengan cada una su margen.
  const list = blocks(doc), whole = list.map(([p, n]) => n > 1 && !(m0 > 2 && doc.items.some((i) => {
    if (isText(i)) return false;
    for (let s = p + 1; s < p + n; s++) if (Math.abs(i.x - s * doc.w - m0) <= 2 || Math.abs(s * doc.w - m0 - i.x - i.w) <= 2) return true;
    return false;
  })));
  // Cada borde guarda su sitio en la cuadrícula que forman el margen y la separación.
  const edge = (v, was, now, end) => {
    if (v < m0 - 2 || v > was - m0 + 2) return v * now / was;
    const cut = end ? 1 : 0, at = (v - m0 + g0 * cut) / (was - 2 * m0 + g0);
    return m1 + at * (now - 2 * m1 + g1) - g1 * cut;
  };
  const put = (i, x, y, right, bottom) => {
    x = Math.round(x); y = Math.round(y);
    Object.assign(i, { x, y, w: Math.max(8, Math.round(right) - x), h: Math.max(8, Math.round(bottom) - y) });
  };
  doc.items.forEach((o, n) => {
    if (isText(o)) { // un texto no sigue los márgenes: solo cambia con la medida de la página
      const k = Math.min(d.w / doc.w, d.h / doc.h), cx = (o.x + o.w / 2) * d.w / doc.w, cy = (o.y + o.h / 2) * d.h / doc.h;
      if (d.w !== doc.w || d.h !== doc.h) Object.assign(d.items[n], { size: o.size * k, x: Math.round(cx - o.w * k / 2), y: Math.round(cy - o.h * k / 2), w: Math.max(8, Math.round(o.w * k)), h: Math.max(8, Math.round(o.h * k)) });
      return;
    }
    const at = blockAt(list, pageOf(doc, o));
    if (whole[at]) {
      const [p, count] = list[at], x = o.x - p * doc.w, was = count * doc.w, now = count * d.w;
      return put(d.items[n], p * d.w + edge(x, was, now, false), edge(o.y, doc.h, d.h, false), p * d.w + edge(x + o.w, was, now, true), edge(o.y + o.h, doc.h, d.h, true));
    }
    const i = d.items[n], first = Math.floor(o.x / doc.w), last = Math.ceil((o.x + o.w) / doc.w) - 1;
    const x = o.x - first * doc.w, near = (a, b) => Math.abs(a - b) <= 2;
    const inside = first === last && x >= m0 - 2 && x + o.w <= doc.w - m0 + 2 && o.y >= m0 - 2 && o.y + o.h <= doc.h - m0 + 2;
    const alone = doc.items.every((b) => b === o || isText(b) || pageOf(doc, b) !== pageOf(doc, o));
    if (inside && alone && !(near(o.w, doc.w - 2 * m0) && near(o.h, doc.h - 2 * m0))) { // una foto sola conserva su forma
      const kx = (d.w - 2 * m1) / (doc.w - 2 * m0), ky = (d.h - 2 * m1) / (doc.h - 2 * m0), k = Math.min(kx, ky);
      const cx = first * d.w + d.w / 2 + (x + o.w / 2 - doc.w / 2) * kx, cy = d.h / 2 + (o.y + o.h / 2 - doc.h / 2) * ky;
      return put(i, cx - o.w * k / 2, cy - o.h * k / 2, cx + o.w * k / 2, cy + o.h * k / 2);
    }
    put(i, first * d.w + edge(x, doc.w, d.w, false), edge(o.y, doc.h, d.h, false), last * d.w + edge(o.x + o.w - last * doc.w, doc.w, d.w, true), edge(o.y + o.h, doc.h, d.h, true));
  });
  return d;
}
/** Cambia el margen y la separación de todas las páginas. */
export const space = (doc, margin, gap) => reshape(doc, { margin, gap });

/** Los marcos y textos de una página, y de las que comparten foto con ella, sin sus fotos. */
export function toTemplate(doc, page) {
  const list = blocks(doc), [first, pages] = list[blockAt(list, page)];
  const items = doc.items.filter((i) => { const p = pageOf(doc, i); return p >= first && p < first + pages; });
  if (!items.length) throw new Error(tr('Esta página no tiene marcos que guardar'));
  return { w: doc.w, h: doc.h, pages, background: doc.background, margin: doc.margin, gap: doc.gap, items: items.map((i) => (isText(i) ? { ...i, x: i.x - first * doc.w } : frame(i.x - first * doc.w, i.y, i.w, i.h))) };
}
/** Pone una plantilla propia desde una página, adaptada a la medida del layout. Si no hay nada más, trae también su margen, separación y fondo. */
export function applyOwn(doc, page, own) {
  const d = structuredClone(doc), here = d.items.filter((i) => { const p = pageOf(d, i); return p >= page && p < page + own.pages; }), words = here.filter(isText), mine = here.filter((i) => !isText(i));
  if (page + own.pages > MAX_PAGES) throw new Error(tr`Un layout tiene como mucho ${MAX_PAGES} páginas`);
  const photos = mine.filter((i) => i.photo).map((i) => i.photo);
  d.pages = Math.max(d.pages, page + own.pages);
  d.items = d.items.filter((i) => !here.includes(i));
  if (!d.items.length) for (const k of ['margin', 'gap', 'background']) d[k] = own[k] ?? d[k];
  const { items } = reshape({ ...own, margin: own.margin ?? 0, gap: own.gap ?? 0 }, { w: d.w, h: d.h, margin: d.margin, gap: d.gap });
  let n = 0;
  for (const i of items) {
    if (!isText(i)) d.items.push(frame(page * d.w + i.x, i.y, i.w, i.h, photos[n++] ?? null));
    else if (!words.length) d.items.push({ ...i, x: page * d.w + i.x }); // si la página ya tiene texto, se queda el suyo
  }
  d.items.push(...words);
  return { doc: d, left: Math.max(0, photos.length - n) };
}

/** Marcos que comparten un borde: los de este lado (`same`) y los de enfrente (`other`), a la distancia de la separación. */
export function linked(d, n, side) {
  const axis = 'ew'.includes(side) ? 'x' : 'y', size = axis === 'x' ? 'w' : 'h', cross = axis === 'x' ? 'y' : 'x';
  const from = (i) => i[axis], to = (i) => i[axis] + i[size], me = d.items[n], g = pixels(d, d.gap ?? 0);
  const ends = 'es'.includes(side), line = ends ? to(me) : from(me) - g; // donde acaban los de antes
  const list = blocks(d), block = (i) => blockAt(list, pageOf(d, i)), before = [], after = [], here = block(me);
  (ends ? before : after).push(n);
  for (let grown = true; grown;) {
    grown = false;
    d.items.forEach((i, k) => {
      if (before.includes(k) || after.includes(k) || isText(i) || block(i) !== here) return;
      const touches = (list) => list.some((j) => overlap(d.items[j], i, cross));
      if (Math.abs(to(i) - line) <= 2 && touches(after)) { before.push(k); grown = true; } else if (Math.abs(from(i) - line - g) <= 2 && touches(before)) { after.push(k); grown = true; }
    });
  }
  return { axis, size, before, after, alone: !before.length || !after.length };
}
/** Mueve un borde compartido `by` puntos sin dejar ningún marco por debajo del mínimo. */
export function slide(d, link, by) {
  const { axis, size, before, after } = link, small = (list) => Math.min(...list.map((k) => d.items[k][size])) - MIN;
  const move = Math.round(clamp(by, Math.min(0, -small(before)), Math.max(0, small(after))));
  return d.items.map((i, k) => (before.includes(k) ? { ...i, [size]: i[size] + move } : after.includes(k) ? { ...i, [axis]: i[axis] + move, [size]: i[size] - move } : i));
}
/**
 * Quita una página con sus marcos; las siguientes ocupan su sitio. Un marco que pasa a otra página se queda en ella con la parte
 * que tenía allí, salvo que ocupe más en la que se quita. Si es la única, solo se vacía.
 */
export function removePage(doc, page) {
  const d = structuredClone(doc), from = page * d.w, to = from + d.w;
  if (d.pages === 1) return { ...d, items: [] };
  const map = (x) => (x <= from ? x : x >= to ? x - d.w : from);
  d.items = d.items.filter((i) => {
    if (isText(i)) return pageOf(doc, i) !== page;
    const inside = Math.min(i.x + i.w, to) - Math.max(i.x, from);
    return inside <= i.w / 2 && (inside <= 2 || i.w - inside >= MIN);
  }).map((i) => {
    const x = map(i.x);
    return isText(i) ? { ...i, x: pageOf(doc, i) > page ? i.x - d.w : i.x } : { ...i, x, w: map(i.x + i.w) - x };
  });
  d.pages--;
  return d;
}
/** Páginas que van juntas porque una foto pasa de una a otra, como [primera, cuántas]. */
export function blocks(d) {
  const joined = new Set(); // páginas unidas a la siguiente
  for (const i of d.items) {
    const last = Math.min(d.pages, Math.ceil((i.x + i.w - 2) / d.w)) - 1;
    for (let p = Math.max(0, Math.floor((i.x + 2) / d.w)); p < last; p++) joined.add(p);
  }
  const out = [];
  for (let p = 0; p < d.pages; p++) if (joined.has(p - 1)) out.at(-1)[1]++; else out.push([p, 1]);
  return out;
}
const blockAt = (list, page) => list.findIndex(([p, n]) => page >= p && page < p + n);
/** Mueve una página un sitio (`by` es −1 o 1), con las que comparten foto con ella. Null si ya está en el extremo. */
export function movePage(doc, page, by) {
  const list = blocks(doc), at = blockAt(list, page), to = at + by;
  if (!list[to]) return null;
  const d = structuredClone(doc), [first, second] = by < 0 ? [list[to], list[at]] : [list[at], list[to]];
  doc.items.forEach((i, n) => {
    const b = list[blockAt(list, pageOf(doc, i))];
    d.items[n].x += (b === first ? second[1] : b === second ? -first[1] : 0) * d.w;
  });
  return { doc: d, page: page + by * list[to][1] };
}
/** Repite una página a continuación, con las que comparten foto con ella. */
export function copyPage(doc, page) {
  const d = structuredClone(doc), list = blocks(doc), [first, count] = list[blockAt(list, page)];
  if (d.pages + count > MAX_PAGES) throw new Error(tr`Un layout tiene como mucho ${MAX_PAGES} páginas`);
  const copies = [];
  doc.items.forEach((i, n) => {
    const p = pageOf(doc, i);
    if (p >= first && p < first + count) copies.push({ ...i, x: i.x + count * d.w });
    else if (p >= first + count) d.items[n].x += count * d.w;
  });
  d.items.push(...copies);
  d.pages += count;
  return { doc: d, page: page + count };
}
/** Cambia dos fotos de marco, cada una con su encuadre. */
export function swap(doc, a, b) {
  const d = structuredClone(doc), of = ({ photo, fx, fy, zoom }) => ({ photo, fx, fy, zoom });
  Object.assign(d.items[a], of(doc.items[b]));
  Object.assign(d.items[b], of(doc.items[a]));
  return d;
}
/** El marco más grande con la forma de la foto que cabe centrado en otro. */
export function fitTo(i, w, h) {
  const s = Math.min(i.w / w, i.h / h), nw = Math.max(8, Math.round(w * s)), nh = Math.max(8, Math.round(h * s));
  return { ...i, x: i.x + Math.round((i.w - nw) / 2), y: i.y + Math.round((i.h - nh) / 2), w: nw, h: nh, fx: 0.5, fy: 0.5, zoom: 1 };
}

/** Cambia de tamaño desde el centro, sin cambiar de forma. */
export function grow(i, k, maxW, maxH, min = MIN) {
  const by = clamp(k, min / Math.min(i.w, i.h), Math.max(1, Math.min(maxW / i.w, maxH / i.h)));
  const w = Math.round(i.w * by), h = Math.round(i.h * by);
  return { x: Math.round(i.x + (i.w - w) / 2), y: Math.round(i.y + (i.h - h) / 2), w, h };
}

/** Líneas a las que se pegan los marcos: bordes, centros y margen de cada página, y los demás marcos con su separación. */
export function guides(d, skip, margin = d.margin ?? 0) {
  const m = Math.round(Math.min(d.w, d.h) * margin / 100), x = [], y = [0, d.h / 2, d.h, m, d.h - m];
  for (let p = 0; p < d.pages; p++) x.push(p * d.w, (p + 0.5) * d.w, (p + 1) * d.w, p * d.w + m, (p + 1) * d.w - m);
  const g = pixels(d, d.gap ?? 0), around = (at, size) => [at, at + size / 2, at + size, ...(g ? [at - g, at + size + g] : [])];
  d.items.forEach((i, n) => { if (!skip.includes(n)) { x.push(...around(i.x, i.w)); y.push(...around(i.y, i.h)); } });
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
export function resize(i, side, dx, dy, { free = false, lines, tol = 0, maxW = Infinity, maxH = Infinity, min = MIN } = {}) {
  const west = side.includes('w'), north = side.includes('n'), across = west || side.includes('e'), down = north || side.includes('s');
  const keep = across && down && !free, shown = { x: null, y: null };
  const edge = (at, d, set, axis) => {
    const near = set && nearest([at + d], set, tol);
    if (near) shown[axis] = near.at;
    return at + d + (near?.by ?? 0);
  };
  let { w, h } = i;
  if (across) { const e = edge(west ? i.x : i.x + i.w, dx, lines?.x, 'x'); w = clamp(west ? i.x + i.w - e : e - i.x, min, maxW); }
  if (keep) {
    const ratio = i.w / i.h;
    w = clamp(w, Math.max(min, min * ratio), Math.min(maxW, maxH * ratio));
    h = w / ratio;
  } else if (down) { const e = edge(north ? i.y : i.y + i.h, dy, lines?.y, 'y'); h = clamp(north ? i.y + i.h - e : e - i.y, min, maxH); }
  w = Math.round(w); h = Math.round(h);
  return { x: west ? i.x + i.w - w : i.x, y: north ? i.y + i.h - h : i.y, w, h, lines: shown };
}
