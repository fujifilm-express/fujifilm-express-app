// Máscaras del retoque: dónde se aplica cada ajuste. crates/engine/src/masks.rs hace las mismas cuentas al exportar.
// Los puntos van de 0 a 1 sobre la foto sin girar ni recortar; los radios, en partes de su lado largo.
import { REACH, cellOf, softened } from './tone-soft.js';
import { clamp, smooth } from './num.js';
import { tr } from './i18n.js';
import { applyTone, bytes, cleanTone, hueTables, lively, steady, toneTables, vivid } from './develop.js';

export const MAX_MASKS = 12, MAX_ZONES = 8, MAX_POINTS = 8000;
const GRID = 1280; // lado largo de la rejilla en la que se pinta el pincel
const bad = () => new Error(tr('Máscara no válida'));
const num = (v, min, max) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(); return Number(clamp(v, min, max).toFixed(4)) || 0; };
/** Lo que la app encuentra sola en la foto. */
const FINDS = ['sky', 'subject'];
/** Lo señalado: `object-x-y` o `object-x0-y0-x1-y1`, en diezmilésimas de la foto derecha y sin recortar. */
export function spot(what) {
  const parts = typeof what === 'string' && what.startsWith('object-') ? what.slice(7).split('-') : [], v = parts.map(Number);
  if (!parts.every((p, n) => /^\d{1,5}$/.test(p) && String(v[n]) === p && v[n] <= 10000)) return null;
  return v.length === 2 || (v.length === 4 && v[0] < v[2] && v[1] < v[3]) ? v.map((n) => n / 10000) : null;
}
/** El nombre de lo señalado: un punto, o las dos esquinas de un recuadro. Nulo si el recuadro no tiene tamaño. */
export function spotName(points) {
  const n = points.map(([x, y]) => [x, y].map((v) => Math.round(clamp(v, 0, 1) * 10000)));
  const at = n.length === 1 ? n[0] : [Math.min(...n.map((p) => p[0])), Math.min(...n.map((p) => p[1])), Math.max(...n.map((p) => p[0])), Math.max(...n.map((p) => p[1]))];
  const what = `object-${at.join('-')}`;
  return spot(what) && what;
}
/** Una zona que vale para cualquier foto: se busca en ella o la cubre entera. Un objeto señalado es de la suya. */
export const travels = (m) => m.type === 'tones' || FINDS.includes(m.what);
/** La fuerza de un trazo, si no es toda. */
const faint = (flow) => { const v = flow == null ? 1 : num(flow, 0.01, 1); return v < 1 ? { flow: v } : {}; };
const RANGES = ['lights', 'mids', 'darks']; // como los guardaban las versiones anteriores a los cuatro puntos

/** El nombre que se le ha puesto a una capa, si tiene. */
const named = (v) => (typeof v === 'string' ? [...v.replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim() : '');
/** Valida las máscaras. Las que no cambian nada se quitan. */
export function cleanMasks(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw bad();
  let points = 0;
  const out = [];
  const shape = (m) => {
    const c = { type: m?.type };
    if (m.type === 'linear') for (const k of ['x0', 'y0', 'x1', 'y1']) c[k] = num(m[k], -1, 2);
    else if (m.type === 'radial') {
      for (const k of ['x', 'y']) c[k] = num(m[k], -1, 2);
      for (const k of ['rx', 'ry']) c[k] = num(m[k], 0.01, 2);
      c.angle = num(m.angle, -360, 360); c.feather = num(m.feather, 0, 1);
    } else if (m.type === 'brush' || m.type === 'auto') {
      if (m.type === 'auto') { if (!FINDS.includes(m.what) && !spot(m.what)) throw bad(); c.what = m.what; }
      if (!Array.isArray(m.strokes)) throw bad();
      c.strokes = m.strokes.map((s) => {
        if (!Array.isArray(s?.p) || !s.p.length || s.p.length % 2) throw bad();
        points += s.p.length / 2;
        return { r: num(s.r, 0.003, 0.5), soft: num(s.soft, 0, 1), ...(s.erase ? { erase: true } : {}), ...faint(s.flow), p: s.p.map((v) => num(v, -1, 2)) };
      });
    } else if (m.type !== 'tones') throw bad(); // la foto entera: solo elige el rango de tonos
    return c;
  };
  for (const m of list) {
    const tone = cleanTone(m?.tone), c = shape(m);
    if (m.zones != null && !Array.isArray(m.zones)) throw bad();
    const zones = (m.zones ?? []).map((z) => ({ ...shape(z), ...(z.invert && { invert: true }), ...(z.less && { less: true }) })).filter((z) => z.type !== 'brush' || z.strokes.length || z.invert);
    if (zones.length > MAX_ZONES) throw new Error(tr`Caben ${MAX_ZONES} zonas por capa`);
    if (zones.length) c.zones = zones;
    if (m.invert) c.invert = true;
    if (m.off) c.off = true;
    const name = named(m.name);
    if (name) c.name = name;
    if (m.amount != null) { const a = num(m.amount, 0, 1); if (a < 1) c.amount = a; }
    const range = tones(m.range);
    if (range) c.range = range;
    if (!Object.keys(tone).length || (c.type === 'brush' && !c.strokes.length && !c.invert && !c.zones)) continue;
    out.push({ ...c, tone });
  }
  if (out.length > MAX_MASKS) throw new Error(tr`Caben ${MAX_MASKS} máscaras por foto`);
  if (points > MAX_POINTS) throw new Error(tr('Demasiados trazos: usa un pincel más grande'));
  return out;
}

const covers = new WeakMap(); // trazo → lo que cubre y su zona, para no repetirlo mientras se sigue pintando
function cover(s, gw, gh, ax, ay, size) {
  let c = covers.get(s);
  if (!c || c.gw !== gw || c.gh !== gh) covers.set(s, c = { gw, gh, done: 0, v: new Float32Array(gw * gh), x0: gw, y0: gh, x1: -1, y1: -1 });
  const r = s.r * size, inner = r * (1 - s.soft), at = (n) => [s.p[2 * n] * ax * size, s.p[2 * n + 1] * ay * size];
  for (const count = s.p.length / 2; c.done < count; c.done++) {
    const [bx, by] = at(c.done), [x0, y0] = c.done ? at(c.done - 1) : [bx, by], dx = bx - x0, dy = by - y0, len = dx * dx + dy * dy;
    const left = Math.max(0, Math.floor(Math.min(x0, bx) - r)), right = Math.min(gw - 1, Math.ceil(Math.max(x0, bx) + r));
    const top = Math.max(0, Math.floor(Math.min(y0, by) - r)), end = Math.min(gh - 1, Math.ceil(Math.max(y0, by) + r));
    c.x0 = Math.min(c.x0, left); c.x1 = Math.max(c.x1, right); c.y0 = Math.min(c.y0, top); c.y1 = Math.max(c.y1, end);
    for (let y = top; y <= end; y++) for (let x = left; x <= right; x++) {
      const px = x + 0.5 - x0, py = y + 0.5 - y0, t = len ? clamp((px * dx + py * dy) / len, 0, 1) : 0;
      const qx = px - t * dx, qy = py - t * dy, d = Math.sqrt(qx * qx + qy * qy), w = d >= r ? 0 : d <= inner ? 1 : 1 - smooth((d - inner) / (r - inner));
      if (w > c.v[y * gw + x]) c.v[y * gw + x] = w;
    }
  }
  return c;
}
/** Añade un trazo a la rejilla, tocando solo su zona, o la parte que cae en `box`. Con menos fuerza, cada pasada suma sobre la anterior. */
function lay(g, s, c, box = c) {
  const flow = s.flow ?? 1, x0 = Math.max(c.x0, box.x0), x1 = Math.min(c.x1, box.x1);
  for (let y = Math.max(c.y0, box.y0), last = Math.min(c.y1, box.y1); y <= last; y++) for (let i = y * c.gw + x0, end = y * c.gw + x1; i <= end; i++) {
    const v = c.v[i];
    if (v) g[i] = s.erase ? g[i] * (1 - v * flow) : flow < 1 ? g[i] + (1 - g[i]) * v * flow : g[i] > v ? g[i] : v;
  }
}
const join = (a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
/** La zona de la rejilla que cubre un trazo desde su punto `from`. */
function reach(s, from, gw, gh, ax, ay, size) {
  const r = s.r * size;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let n = 2 * Math.max(0, from - 1); n < s.p.length; n += 2) { const x = s.p[n] * ax * size, y = s.p[n + 1] * ay * size; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x0: Math.max(0, Math.floor(x0 - r)), y0: Math.max(0, Math.floor(y0 - r)), x1: Math.min(gw - 1, Math.ceil(x1 + r)), y1: Math.min(gh - 1, Math.ceil(y1 + r)) };
}
const STEPS = 500; // cambios que recuerda una rejilla; después se empieza otra cuenta
const grids = new WeakMap(); // máscara → rejilla con los trazos ya terminados
/** Rejilla de una máscara de pincel o automática: lo encontrado y, encima, los trazos. Al seguir un trazo solo se rehace lo que toca: `steps` son
 *  las zonas que han cambiado desde `kept.start`, una por vez. */
function gridOf(m, w, h, map) {
  const long = Math.max(w, h), ax = w / long, ay = h / long, size = map ? Math.max(map.w, map.h) : GRID;
  const gw = map?.w ?? Math.max(1, Math.round(ax * GRID)), gh = map?.h ?? Math.max(1, Math.round(ay * GRID)), n = Math.max(0, m.strokes.length - 1);
  let k = grids.get(m);
  const last = m.strokes[n], how = last && `${last.erase} ${last.flow}`, ended = k?.last && k.last !== last && m.strokes[k.laid.length] === k.last;
  if (!k || k.map !== map || (k.last !== last && k.last && !ended) || k.gw !== gw || k.gh !== gh || k.laid.length > n || k.laid.some((s, i) => s !== m.strokes[i])) {
    k = { map, gw, gh, laid: [], done: new Float32Array(gw * gh), g: new Float32Array(gw * gh), last: null, how: '', points: 0, steps: [], start: 0 };
    if (map) for (let i = 0; i < k.done.length; i++) k.done[i] = map.v[i] / 255;
    grids.set(m, k);
  }
  const all = { x0: 0, y0: 0, x1: gw - 1, y1: gh - 1 };
  let box = k.steps.length || k.start ? null : all;
  while (k.laid.length < n) { const s = m.strokes[k.laid.length], c = cover(s, gw, gh, ax, ay, size); lay(k.done, s, c); box = box ? join(box, c) : c; covers.delete(s); k.laid.push(s); }
  if (last) {
    const same = k.last === last, count = last.p.length / 2;
    if (same && k.how !== how) box = all;
    if (!same || k.points !== count) { const own = reach(last, same ? k.points : 0, gw, gh, ax, ay, size); box = box ? join(box, own) : own; }
    Object.assign(k, { last, how, points: count });
  }
  if (box) {
    for (let y = box.y0; y <= box.y1; y++) k.g.set(k.done.subarray(y * gw + box.x0, y * gw + box.x1 + 1), y * gw + box.x0);
    if (last) lay(k.g, last, cover(last, gw, gh, ax, ay, size), box);
    if (k.steps.length === STEPS) { k.start += STEPS; k.steps = []; }
    k.steps.push(box);
  }
  return { g: k.g, gw, gh, k: size / long, kept: k };
}

/** Lo que manda el motor: ancho y alto, en dos bytes cada uno, y cuánto entra cada punto, de 0 a 255. */
export function readMap(buffer) {
  const n = new DataView(buffer);
  return { w: n.getUint16(0, true), h: n.getUint16(2, true), v: new Uint8Array(buffer, 4) };
}
/** Lo que hay que buscar en la foto para una capa y sus zonas. */
export const needs = (m) => [m, ...(m.zones ?? [])].flatMap((z) => (z.what ? [z.what] : []));
/** Las zonas de una capa que cuentan: una automática sin nada encontrado no suma ni resta. */
const zonesOf = (m, maps) => (m.zones ?? []).filter((z) => !z.what || maps[z.what]);
/** Peso de 0 a 1 de una máscara en un punto de la foto de w × h píxeles, sin contar el tono. `maps`, lo encontrado para las automáticas. */
export function weigher(m, w, h, maps = {}) {
  const own = zonesOf(m, maps).map((z) => [z.less, weigher(z, w, h, maps)]), map = maps[m.what];
  const long = Math.max(w, h);
  let f;
  if (m.type === 'tones') f = () => 1;
  else if (m.type === 'linear') {
    const x0 = m.x0 * w, y0 = m.y0 * h, dx = m.x1 * w - x0, dy = m.y1 * h - y0, len = Math.max(1e-9, dx * dx + dy * dy);
    f = (x, y) => 1 - smooth(((x - x0) * dx + (y - y0) * dy) / len);
  } else if (m.type === 'radial') {
    const a = m.angle * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), cx = m.x * w, cy = m.y * h, rx = m.rx * long, ry = m.ry * long, soft = Math.max(m.feather, 0.001);
    f = (x, y) => { const dx = x - cx, dy = y - cy; return 1 - smooth((Math.hypot((cos * dx + sin * dy) / rx, (cos * dy - sin * dx) / ry) - 1 + soft) / soft); };
  } else {
    const { g, gw, gh, k } = gridOf(m, w, h, map);
    f = (x, y) => {
      const u = clamp(x * k - 0.5, 0, gw - 1), v = clamp(y * k - 0.5, 0, gh - 1), i = Math.floor(u), j = Math.floor(v), i1 = Math.min(i + 1, gw - 1), j1 = Math.min(j + 1, gh - 1), a = u - i, b = v - j;
      return (g[j * gw + i] * (1 - a) + g[j * gw + i1] * a) * (1 - b) + (g[j1 * gw + i] * (1 - a) + g[j1 * gw + i1] * a) * b;
    };
  }
  // Cada zona se invierte por su lado, antes de sumar o restar: así restar siempre quita.
  const first = m.invert ? (x, y) => 1 - f(x, y) : f;
  return own.length ? (x, y) => own.reduce((v, [less, g]) => (less ? v * (1 - g(x, y)) : Math.max(v, g(x, y))), first(x, y)) : first;
}
/** Los tonos a los que afecta una capa: un nombre o cuatro puntos que no se cruzan. Nulo si son todos. */
function tones(range) {
  if (range == null || RANGES.includes(range)) return range;
  if (!Array.isArray(range) || range.length !== 4) throw bad();
  const r = range.map((v) => Math.round(num(v, 0, 255)));
  if (r.some((v, i) => i && v < r[i - 1])) throw bad();
  return r[1] === 0 && r[2] === 255 ? null : r;
}
/** Cuánto entra un tono (0–255) en el rango: crece del primer punto al segundo y mengua del tercero al cuarto. */
export function toneWeight(range, l) {
  if (!range) return 1;
  if (Array.isArray(range)) {
    const [a, b, c, d] = range, x = Math.min(l, 255);
    return (b > a ? smooth((x - a) / (b - a)) : x >= a ? 1 : 0) * (d > c ? 1 - smooth((x - c) / (d - c)) : x <= c ? 1 : 0);
  }
  const lights = smooth((l / 255 - 0.45) / 0.35), darks = 1 - smooth((l / 255 - 0.2) / 0.35);
  return range === 'lights' ? lights : range === 'darks' ? darks : 1 - Math.max(lights, darks);
}

/** De los píxeles que se ven a los de la foto sin girar: giro en grados, marco girado (con la perspectiva y el volteo de `frameSize`) y recorte dentro de él. */
export function placing(base, degrees, frame, crop) {
  const a = degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), { kx = 0, ky = 0 } = frame, side = frame.flip ? -1 : 1;
  return {
    bent: !!(kx || ky),
    toBase: (x, y) => {
      let dx = x + crop.x - frame.w / 2, dy = y + crop.y - frame.h / 2;
      const n = 1 / (1 + kx * dx + ky * dy);
      dx *= n; dy *= n;
      return [side * (cos * dx + sin * dy) + base.w / 2, cos * dy - sin * dx + base.h / 2];
    },
    toView: (x, y) => {
      const bx = side * (x - base.w / 2), by = y - base.h / 2, dx = cos * bx - sin * by, dy = sin * bx + cos * by;
      const n = 1 / Math.max(0.05, 1 - kx * dx - ky * dy); // muy lejos del marco, el punto no tendría sitio
      return [dx * n + frame.w / 2 - crop.x, dy * n + frame.h / 2 - crop.y];
    },
  };
}
/** Las filas de la foto sin girar que usa una parte de la vista: de la primera a la última, sin incluirla. Una recta sigue
 *  siendo recta al corregir la perspectiva, así que basta con mirar las esquinas. */
export function rowsUsed(base, degrees, frame, crop) {
  const { toBase } = placing(base, degrees, frame, crop), y = [[0, 0], [crop.w, 0], [0, crop.h], [crop.w, crop.h]].map((c) => toBase(...c)[1]);
  const from = clamp(Math.floor(Math.min(...y)) - 1, 0, base.h - 1);
  return [from, clamp(Math.ceil(Math.max(...y)) + 2, from + 1, base.h)];
}
/** Los píxeles RGBA de la vista con la perspectiva corregida, que un lienzo no sabe dibujar. `src` puede empezar en la fila `top`. */
export function warp(src, base, degrees, frame, crop, top = 0) {
  const a = degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), { kx = 0, ky = 0 } = frame, side = frame.flip ? -1 : 1;
  const px = new Uint8Array(src.buffer, src.byteOffset, src.length), out = new Uint8ClampedArray(crop.w * crop.h * 4), to = new Uint8Array(out.buffer), W = base.w, right = W - 1, end = base.h - 1;
  for (let y = 0, i = 0; y < crop.h; y++) {
    const dy = y + 0.5 + crop.y - frame.h / 2;
    for (let x = 0; x < crop.w; x++, i += 4) {
      const dx = x + 0.5 + crop.x - frame.w / 2, n = 1 / (1 + kx * dx + ky * dy);
      let u = side * (cos * dx + sin * dy) * n + W / 2 - 0.5, v = (cos * dy - sin * dx) * n + base.h / 2 - 0.5;
      u = u < 0 ? 0 : u > right ? right : u; v = v < 0 ? 0 : v > end ? end : v;
      const c = u | 0, j = v | 0, p = ((j - top) * W + c) * 4, r = c < right ? 4 : 0, d = j < end ? W * 4 : 0, fu = u - c, fv = v - j;
      const A = (1 - fu) * (1 - fv), B = fu * (1 - fv), C = (1 - fu) * fv, D = fu * fv;
      for (let q = 0; q < 3; q++) to[i + q] = px[p + q] * A + px[p + r + q] * B + px[p + d + q] * C + px[p + d + r + q] * D + 0.5;
      to[i + 3] = 255;
    }
  }
  return out;
}
const ids = new WeakMap(); // mapa → número, para distinguir los de cada foto
let maps = 0;
const idOf = (map) => { if (!map) return 0; if (!ids.has(map)) ids.set(map, ++maps); return ids.get(map); };
const signs = new WeakMap(); // trazo → resumen de sus puntos, que solo crece por el final
function sign(s) {
  let c = signs.get(s);
  if (!c || c.n > s.p.length) signs.set(s, c = { n: 0, a: 7, b: 11 });
  for (; c.n < s.p.length; c.n++) { const v = Math.round(s.p[c.n] * 10000); c.a = Math.imul(c.a ^ v, 16777619); c.b = Math.imul(c.b + v, 1597334677) ^ (c.b >>> 13); }
  return [s.r, s.soft, !!s.erase, s.flow ?? 1, c.n, c.a, c.b];
}
/** Todo lo que decide dónde actúa una máscara en la vista, sin su luz ni su color. */
export function maskKey(m, base, degrees, frame, crop, maps) {
  const area = ({ tone, range, strokes, amount, off, name, zones, ...own }) => [own, strokes?.map(sign), own.what && idOf(maps[own.what]), zones?.map(area)];
  return JSON.stringify([area(m), base, degrees, frame, crop]);
}
let room = 48e6; // puntos guardados como mucho: unos 190 MB
/** Reparte ese límite entre los que calculan a la vez. */
export const shareRoom = (n) => { room = 48e6 / n; };
const weights = new Map(); // clave → pesos en la vista, de lo más antiguo a lo más reciente
let held = 0;
const views = new WeakMap(); // máscara con trazos → sus últimos pesos, para poner al día solo lo pintado
const lent = new WeakSet(); // los que también usa otra máscara igual: no se pueden cambiar
const sight = (m, ...at) => JSON.stringify([!!m.invert, at]);
/** Los pesos de la última vez, puestos al día donde ha pasado el pincel. Nulo si hay que empezar de nuevo. */
function renewed(m, base, degrees, frame, crop, map) {
  const own = views.get(m);
  if (!own || lent.has(own.v) || frame.kx || frame.ky || own.at !== sight(m, base, degrees, frame, crop)) return null;
  const grid = gridOf(m, base.w, base.h, map), { kept, k, gw, gh } = grid;
  if (own.kept !== kept || own.turn < kept.start) return null;
  const news = kept.steps.slice(own.turn - kept.start);
  own.turn = kept.start + kept.steps.length;
  if (!news.length) return own;
  // Un punto de la vista mira las dos casillas de cada lado. Los de fuera de la foto repiten su borde.
  const b = news.reduce(join), x0 = b.x0 < 2 ? -base.w : (b.x0 - 1) / k, y0 = b.y0 < 2 ? -base.h : (b.y0 - 1) / k, x1 = b.x1 > gw - 3 ? 2 * base.w : (b.x1 + 2) / k, y1 = b.y1 > gh - 3 ? 2 * base.h : (b.y1 + 2) / k;
  const { toView } = placing(base, degrees, frame, crop), at = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map((p) => toView(...p)), xs = at.map((p) => p[0]), ys = at.map((p) => p[1]);
  framed(own.v, grid, base, degrees, frame, crop, !!m.invert, { x0: Math.max(0, Math.floor(Math.min(...xs)) - 1), y0: Math.max(0, Math.floor(Math.min(...ys)) - 1), x1: Math.min(crop.w, Math.ceil(Math.max(...xs)) + 1), y1: Math.min(crop.h, Math.ceil(Math.max(...ys)) + 1) });
  return own;
}
export function weigh(m, base, degrees, frame, crop, maps) {
  const key = maskKey(m, base, degrees, frame, crop, maps), old = weights.get(key);
  if (old) { weights.delete(key); weights.set(key, old); if (views.get(m)?.v !== old) lent.add(old); return old; }
  const more = !m.zones?.length && m.strokes && renewed(m, base, degrees, frame, crop, maps[m.what]);
  if (more) { const was = weights.get(more.key); if (was) { weights.delete(more.key); held -= was.length; } more.key = key; weights.set(key, more.v); held += more.v.length; return more.v; }
  const v = new Float32Array(crop.w * crop.h);
  if (m.zones?.length) mix(v, m, [base, degrees, frame, crop, maps]); else place(v, m, base, degrees, frame, crop, maps[m.what]);
  const own = views.get(m);
  if (own?.v === v) own.key = key;
  weights.set(key, v); held += v.length;
  for (const [old, w] of weights) { if (held <= room || old === key) break; weights.delete(old); held -= w.length; }
  return v;
}
const plain = new WeakMap(); // capa con zonas → su primera zona sola, con los mismos trazos para no rehacer su rejilla
/** Junta las zonas de una capa. Cada una se guarda por su lado: al mover una, las demás ya están hechas. */
function mix(v, m, at) {
  const { zones, tone, range, amount, off, ...rest } = m, first = plain.get(m) ?? {};
  for (const k in first) delete first[k];
  plain.set(m, Object.assign(first, rest));
  v.set(weigh(first, ...at));
  for (const z of zonesOf(m, at[4])) {
    const { less, ...own } = z, w = weigh(z.strokes ? z : own, ...at);
    if (less) for (let i = 0; i < v.length; i++) v[i] *= 1 - w[i];
    else for (let i = 0; i < v.length; i++) if (w[i] > v[i]) v[i] = w[i];
  }
}
/** Los pesos de una sola zona. */
function place(v, m, base, degrees, frame, crop, map) {
  if (m.type === 'tones') { v.fill(m.invert ? 0 : 1); return; }
  const grid = m.strokes && gridOf(m, base.w, base.h, map), inv = !!m.invert;
  if (grid) { framed(v, grid, base, degrees, frame, crop, inv); views.set(m, { v, at: sight(m, base, degrees, frame, crop), kept: grid.kept, turn: grid.kept.start + grid.kept.steps.length }); return; }
  const a = degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), { kx = 0, ky = 0 } = frame, side = frame.flip ? -1 : 1, mx = base.w / 2, my = base.h / 2;
  // Lineal: posición a lo largo del degradado. Radial: ejes de la elipse. Las dos salen de A a F.
  const round = m.type === 'radial', soft = round ? Math.max(m.feather, 0.001) : 1;
  let A = 0, B = 0, C = 0, D = 0, E = 0, F = 0;
  if (round) {
    const t = m.angle * Math.PI / 180, long = Math.max(base.w, base.h), rx = m.rx * long, ry = m.ry * long;
    A = m.x * base.w; B = m.y * base.h; C = Math.cos(t) / rx; D = Math.sin(t) / rx; E = -Math.sin(t) / ry; F = Math.cos(t) / ry;
  } else {
    A = m.x0 * base.w; B = m.y0 * base.h;
    const dx = m.x1 * base.w - A, dy = m.y1 * base.h - B, len = Math.max(1e-9, dx * dx + dy * dy);
    C = dx / len; D = dy / len;
  }
  for (let y = 0, i = 0; y < crop.h; y++) {
    const dy = y + 0.5 + crop.y - frame.h / 2, ox = sin * dy, oy = cos * dy, row = 1 + ky * dy;
    // Lo mismo que `weigher`, desplegado: se llama una vez por píxel.
    for (let x = 0; x < crop.w; x++, i++) {
      const dx = x + 0.5 + crop.x - frame.w / 2, n = side / (row + kx * dx), px = (cos * dx + ox) * n + mx - A, py = (oy - sin * dx) * n * side + my - B;
      const p = C * px + D * py, q = E * px + F * py; // en la lineal, `p` va de 0 a 1 y `q` es siempre 0
      let t = round ? (Math.sqrt(p * p + q * q) - 1 + soft) / soft : p;
      t = t <= 0 ? 1 : t >= 1 ? 0 : 1 - t * t * (3 - 2 * t);
      v[i] = inv ? 1 - t : t;
    }
  }
}
/** Una rejilla de la foto entera, de `gw` × `gh` y `k` casillas por punto, llevada a la vista, o a la parte `to` de ella. */
export function framed(v, { g, gw, gh, k }, base, degrees, frame, crop, inv = false, to = { x0: 0, y0: 0, x1: crop.w, y1: crop.h }) {
  const a = degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), { kx = 0, ky = 0 } = frame, side = frame.flip ? -1 : 1, mx = base.w / 2, my = base.h / 2;
  for (let y = to.y0; y < to.y1; y++) {
    let i = y * crop.w + to.x0;
    const dy = y + 0.5 + crop.y - frame.h / 2, ox = sin * dy, oy = cos * dy, row = 1 + ky * dy;
    for (let x = to.x0; x < to.x1; x++, i++) {
      const dx = x + 0.5 + crop.x - frame.w / 2, n = side / (row + kx * dx);
      let u = ((cos * dx + ox) * n + mx) * k - 0.5, t = ((oy - sin * dx) * n * side + my) * k - 0.5;
      u = u < 0 ? 0 : u > gw - 1 ? gw - 1 : u; t = t < 0 ? 0 : t > gh - 1 ? gh - 1 : t;
      const c = u | 0, j = t | 0, p = j * gw + c, q = j < gh - 1 ? p + gw : p, r = c < gw - 1 ? 1 : 0, fu = u - c, fv = t - j;
      const w = (g[p] * (1 - fu) + g[p + r] * fu) * (1 - fv) + (g[q] * (1 - fu) + g[q + r] * fu) * fv;
      v[i] = inv ? 1 - w : w;
    }
  }
  return v;
}
const RED = [235, 30, 45];
const FOCUS = ['blur', 'mist', 'clarity', 'sharpen', 'denoise', 'dehaze', 'shadows', 'highlights'], ALL = ['blur', 'mist', 'dehaze']; // de eso, lo que aquí también es de toda la foto
const focused = (tone) => FOCUS.some((k) => tone?.[k]);
const table = (range) => range && Float32Array.from({ length: 1021 }, (_, i) => toneWeight(range, i / 4)); // cada cuarto de tono, para no repetir la cuenta
const used = (m, maps) => !m.off && !(m.what && !maps[m.what]); // sin cielo o sujeto que ajustar, invertida cubriría toda la foto
const wholeTone = (edit) => (ALL.some((k) => edit[k]) ? [Object.fromEntries(ALL.map((k) => [k, edit[k]]))] : []);
/** Los ajustes que desenfocan, afinan o quitan bruma, de la foto y de sus capas: van antes que la luz y el color (`applyFocus`). */
export const focusTones = (edit, masks) => [...wholeTone(edit), ...masks.filter((m) => !m.off && focused(m.tone)).map((m) => m.tone)];
/** Las capas que se desenfocan sin mezclarse con lo de fuera: las de algo que la app ha encontrado, con el borde claro. Su sitio en la lista y su forma. */
const inside = (m, maps) => !!m.what && used(m, maps) && !!m.tone?.blur;
export const ownBlurs = (place, masks, maps) => masks.flatMap((m, name) => (inside(m, maps) ? [{ name, key: maskKey(m, ...place, maps), tone: { blur: m.tone.blur } }] : []));
/** Los mismos ajustes que `focusTones`, sin los desenfoques de esas capas: lo que se puede hacer una vez para toda la foto. */
export const sharedTones = (edit, masks, maps) => focusTones(edit, masks.map((m) => (inside(m, maps) ? { ...m, tone: { ...m.tone, blur: 0 } } : m)));
export function focusLayers(edit, base, degrees, frame, crop, masks, maps = {}) {
  const list = masks.filter((m) => used(m, maps) && focused(m.tone)), own = ownBlurs([base, degrees, frame, crop], masks, maps);
  return [...wholeTone(edit).map((tone) => ({ tone })), ...list.map((m) => ({ tone: m.tone, v: weigh(m, base, degrees, frame, crop, maps), part: m.amount ?? 1, range: table(m.range), own: own.find((o) => masks[o.name] === m) }))];
}
/** Lo que decide el resultado de `focusLayers`, para saber si hay que repetirlo. */
export const focusKey = (edit, place, masks, maps) => JSON.stringify([ALL.map((k) => edit[k]), masks.filter((m) => used(m, maps) && focused(m.tone)).map((m) => [maskKey(m, ...place, maps), FOCUS.map((k) => m.tone[k]), m.range, m.amount])]);
/** Filas de más que necesita cada franja a cada lado para dar lo mismo que la foto entera: cada capa con tonos elegidos y cada ajuste por color miran a su alrededor; el ruido, solo al lado. */
export const margin = (edit, masks, long) => masks.reduce((n, m) => n + (m.range ? 1 + focused(m.tone) : 0) + !!m.tone?.mix, +!!edit.mix) * REACH * cellOf(long) + ([edit, ...masks.map((m) => m.tone)].some((t) => t?.denoise) ? cellOf(long) : 0);
/** Los píxeles con la luz y los colores de una capa, en una copia. Con `kept`, solo rehace lo que cambia. */
function colored(px, tone, size, kept) {
  if (!kept) return applyTone(px.slice(), 4, tone, size);
  const { mix, ...light } = tone, mark = JSON.stringify(light);
  if (kept.light !== mark) Object.assign(kept, { light: mark, lit: applyTone(px.slice(), 4, light), mix: {} });
  return applyTone(kept.lit.slice(), 4, { mix }, size, kept.mix);
}
/** Aplica la luz y el color de las máscaras, en orden, sobre píxeles RGBA ya retocados. `tint` es la que hay que enseñar en rojo. En
 *  `kept`, con su `key`, queda lo ya mirado de la primera para mover sus colores: vale mientras lleguen los mismos píxeles. */
export function applyMasks(data, base, degrees, frame, crop, masks, tint = null, maps = {}, kept = null) {
  const px = bytes(data);
  for (const m of masks) {
    const tone = m.tone ?? {}, shown = m === tint;
    if (!used(m, maps) || (Object.keys(tone).every((k) => FOCUS.includes(k)) && !shown)) continue;
    const v = weigh(m, base, degrees, frame, crop, maps), [r, g, b] = toneTables(tone), sat = 1 + (tone.saturation ?? 0) / 100, vib = (tone.vibrance ?? 0) / 100, part = m.amount ?? 1, hue = hueTables(tone), now = new Float64Array(3);
    const range = m.range && softened(px, 4, crop.w, crop.h, Math.max(base.w, base.h), table(m.range));
    if (tone.mix) { // cada color va por su lado: se calcula la capa entera y luego se mezcla
      const full = bytes(colored(px, tone, { w: crop.w, h: crop.h, long: Math.max(base.w, base.h) }, m === masks[0] ? kept : null));
      for (let n = 0, i = 0; n < v.length; n++, i += 4) {
        let w = v[n] * part;
        if (w <= 0) continue;
        if (range) w *= range[n];
        const k = shown ? w * 0.55 : 0;
        for (let c = 0; c < 3; c++) { const a = px[i + c], z = a + (full[i + c] - a) * w; px[i + c] = z + (RED[c] - z) * k + 0.5 | 0; }
      }
      continue;
    }
    if (sat === 1 && !vib && !shown && !hue) {
      // Lo que suma cada tono con la máscara entera: así solo queda multiplicar por el peso.
      const [R, G, B] = [r, g, b].map((t) => t.map((x, i) => x - i));
      for (let n = 0, i = 0; n < v.length; n++, i += 4) {
        let w = v[n] * part;
        if (w <= 0) continue;
        const p = px[i], q = px[i + 1], s = px[i + 2];
        if (range) w *= range[n];
        px[i] = p + R[p] * w + 0.5 | 0; px[i + 1] = q + G[q] * w + 0.5 | 0; px[i + 2] = s + B[s] * w + 0.5 | 0;
      }
      continue;
    }
    for (let n = 0, i = 0; n < v.length; n++, i += 4) {
      let w = v[n] * part;
      if (w <= 0) continue;
      const p = px[i], q = px[i + 1], s = px[i + 2];
      if (range) { w *= range[n]; if (!w && !shown) continue; }
      now[0] = r[p]; now[1] = g[q]; now[2] = b[s];
      if (hue) steady(now, hue[0][p], hue[1][q], hue[2][s]);
      let R = now[0], G = now[1], B = now[2];
      if (sat !== 1 || vib) { const L = 0.2126 * R + 0.7152 * G + 0.0722 * B, k = vivid(vib ? sat * lively(vib, R, G, B) : sat, R, G, B, L); R = L + (R - L) * k; G = L + (G - L) * k; B = L + (B - L) * k; }
      R = p + ((R < 0 ? 0 : R > 255 ? 255 : R) - p) * w; G = q + ((G < 0 ? 0 : G > 255 ? 255 : G) - q) * w; B = s + ((B < 0 ? 0 : B > 255 ? 255 : B) - s) * w;
      if (shown) { const k = w * 0.55; R += (235 - R) * k; G += (30 - G) * k; B += (45 - B) * k; }
      px[i] = R + 0.5 | 0; px[i + 1] = G + 0.5 | 0; px[i + 2] = B + 0.5 | 0;
    }
  }
  return data;
}
