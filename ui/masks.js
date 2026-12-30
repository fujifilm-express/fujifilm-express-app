// Máscaras del retoque: dónde se aplica cada ajuste. crates/engine/src/masks.rs hace las mismas cuentas al exportar.
// Los puntos van de 0 a 1 sobre la foto sin girar ni recortar; los radios, en partes de su lado largo.
import { cleanTone, toneTables } from './develop.js';

export const MAX_MASKS = 12, MAX_POINTS = 8000;
const GRID = 640; // lado largo de la rejilla en la que se pinta el pincel
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (t) => { const v = clamp(t, 0, 1); return v * v * (3 - 2 * v); };
const bad = () => new Error('Máscara no válida');
const num = (v, min, max) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(); return Number(clamp(v, min, max).toFixed(4)) || 0; };
/** Lo que la app encuentra sola en la foto. */
export const FINDS = ['sky', 'subject'];
const RANGES = ['lights', 'mids', 'darks'];

/** Valida las máscaras. Las que no cambian nada se quitan. */
export function cleanMasks(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw bad();
  let points = 0;
  const out = [];
  for (const m of list) {
    const tone = cleanTone(m?.tone), c = { type: m?.type };
    if (m.type === 'linear') for (const k of ['x0', 'y0', 'x1', 'y1']) c[k] = num(m[k], -1, 2);
    else if (m.type === 'radial') {
      for (const k of ['x', 'y']) c[k] = num(m[k], -1, 2);
      for (const k of ['rx', 'ry']) c[k] = num(m[k], 0.01, 2);
      c.angle = num(m.angle, -360, 360); c.feather = num(m.feather, 0, 1);
    } else if (m.type === 'brush' || m.type === 'auto') {
      if (m.type === 'auto') { if (!FINDS.includes(m.what)) throw bad(); c.what = m.what; }
      if (!Array.isArray(m.strokes)) throw bad();
      c.strokes = m.strokes.map((s) => {
        if (!Array.isArray(s?.p) || !s.p.length || s.p.length % 2) throw bad();
        points += s.p.length / 2;
        return { r: num(s.r, 0.003, 0.5), soft: num(s.soft, 0, 1), ...(s.erase ? { erase: true } : {}), p: s.p.map((v) => num(v, -1, 2)) };
      });
    } else throw bad();
    if (m.invert) c.invert = true;
    if (m.range != null) { if (!RANGES.includes(m.range)) throw bad(); c.range = m.range; }
    if (!Object.keys(tone).length || (c.type === 'brush' && !c.strokes.length && !c.invert)) continue;
    out.push({ ...c, tone });
  }
  if (out.length > MAX_MASKS) throw new Error(`Caben ${MAX_MASKS} máscaras por foto`);
  if (points > MAX_POINTS) throw new Error('Demasiados trazos: usa un pincel más grande');
  return out;
}

const covers = new WeakMap(); // trazo → lo que cubre, para no repetirlo mientras se sigue pintando
function cover(s, gw, gh, ax, ay, size) {
  let c = covers.get(s);
  if (!c || c.gw !== gw || c.gh !== gh) covers.set(s, c = { gw, gh, done: 0, v: new Float32Array(gw * gh) });
  const r = s.r * size, inner = r * (1 - s.soft), at = (n) => [s.p[2 * n] * ax * size, s.p[2 * n + 1] * ay * size];
  for (const count = s.p.length / 2; c.done < count; c.done++) {
    const [bx, by] = at(c.done), [x0, y0] = c.done ? at(c.done - 1) : [bx, by], dx = bx - x0, dy = by - y0, len = dx * dx + dy * dy;
    const left = Math.max(0, Math.floor(Math.min(x0, bx) - r)), right = Math.min(gw - 1, Math.ceil(Math.max(x0, bx) + r));
    for (let y = Math.max(0, Math.floor(Math.min(y0, by) - r)), end = Math.min(gh - 1, Math.ceil(Math.max(y0, by) + r)); y <= end; y++) for (let x = left; x <= right; x++) {
      const px = x + 0.5 - x0, py = y + 0.5 - y0, t = len ? clamp((px * dx + py * dy) / len, 0, 1) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy), w = d >= r ? 0 : d <= inner ? 1 : 1 - smooth((d - inner) / (r - inner));
      if (w > c.v[y * gw + x]) c.v[y * gw + x] = w;
    }
  }
  return c.v;
}

/** Lo que manda el motor: ancho y alto, en dos bytes cada uno, y cuánto entra cada punto, de 0 a 255. */
export function readMap(buffer) {
  const n = new DataView(buffer);
  return { w: n.getUint16(0, true), h: n.getUint16(2, true), v: new Uint8Array(buffer, 4) };
}
/** Peso de 0 a 1 de una máscara en un punto de la foto de w × h píxeles, sin contar el tono. `map`, lo encontrado si es automática. */
export function weigher(m, w, h, map) {
  const long = Math.max(w, h), ax = w / long, ay = h / long;
  let f;
  if (m.type === 'linear') {
    const x0 = m.x0 * w, y0 = m.y0 * h, dx = m.x1 * w - x0, dy = m.y1 * h - y0, len = Math.max(1e-9, dx * dx + dy * dy);
    f = (x, y) => 1 - smooth(((x - x0) * dx + (y - y0) * dy) / len);
  } else if (m.type === 'radial') {
    const a = m.angle * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), cx = m.x * w, cy = m.y * h, rx = m.rx * long, ry = m.ry * long, soft = Math.max(m.feather, 0.001);
    f = (x, y) => { const dx = x - cx, dy = y - cy; return 1 - smooth((Math.hypot((cos * dx + sin * dy) / rx, (cos * dy - sin * dx) / ry) - 1 + soft) / soft); };
  } else {
    const size = map ? Math.max(map.w, map.h) : GRID, gw = map?.w ?? Math.max(1, Math.round(ax * GRID)), gh = map?.h ?? Math.max(1, Math.round(ay * GRID));
    const g = map ? Float32Array.from(map.v, (v) => v / 255) : new Float32Array(gw * gh);
    for (const s of m.strokes) {
      const c = cover(s, gw, gh, ax, ay, size);
      for (let i = 0; i < g.length; i++) if (c[i]) g[i] = s.erase ? g[i] * (1 - c[i]) : Math.max(g[i], c[i]);
    }
    const k = size / long;
    f = (x, y) => {
      const u = clamp(x * k - 0.5, 0, gw - 1), v = clamp(y * k - 0.5, 0, gh - 1), i = Math.floor(u), j = Math.floor(v), i1 = Math.min(i + 1, gw - 1), j1 = Math.min(j + 1, gh - 1), a = u - i, b = v - j;
      return (g[j * gw + i] * (1 - a) + g[j * gw + i1] * a) * (1 - b) + (g[j1 * gw + i] * (1 - a) + g[j1 * gw + i1] * a) * b;
    };
  }
  return m.invert ? (x, y) => 1 - f(x, y) : f;
}
/** Cuánto entra un tono (0–255) en luces, medios o sombras. */
export function toneWeight(range, l) {
  if (!range) return 1;
  const lights = smooth((l / 255 - 0.45) / 0.35), darks = 1 - smooth((l / 255 - 0.2) / 0.35);
  return range === 'lights' ? lights : range === 'darks' ? darks : 1 - Math.max(lights, darks);
}

/** De los píxeles que se ven a los de la foto sin girar: giro en grados, marco girado y recorte dentro de él. */
export function placing(base, degrees, frame, crop) {
  const a = degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  return {
    toBase: (x, y) => { const dx = x + crop.x - frame.w / 2, dy = y + crop.y - frame.h / 2; return [cos * dx + sin * dy + base.w / 2, cos * dy - sin * dx + base.h / 2]; },
    toView: (x, y) => { const dx = x - base.w / 2, dy = y - base.h / 2; return [cos * dx - sin * dy + frame.w / 2 - crop.x, sin * dx + cos * dy + frame.h / 2 - crop.y]; },
  };
}
const weights = new WeakMap(); // máscara → sus pesos en la vista, que no cambian al mover un control de luz o color
function weigh(m, base, degrees, frame, crop, map) {
  const { tone, range, ...area } = m, key = JSON.stringify([area, base, degrees, frame, crop, !!map]), old = weights.get(m);
  if (old?.key === key) return old.v;
  const v = old?.v.length === crop.w * crop.h ? old.v : new Float32Array(crop.w * crop.h), f = weigher(m, base.w, base.h, map);
  const a = degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  for (let y = 0, i = 0; y < crop.h; y++) {
    const dy = y + 0.5 + crop.y - frame.h / 2;
    for (let x = 0; x < crop.w; x++, i++) { const dx = x + 0.5 + crop.x - frame.w / 2; v[i] = f(cos * dx + sin * dy + base.w / 2, cos * dy - sin * dx + base.h / 2); }
  }
  weights.set(m, { key, v });
  return v;
}
/** Aplica las máscaras, en orden, sobre píxeles RGBA ya retocados. `tint` es la que hay que enseñar en rojo. */
export function applyMasks(data, base, degrees, frame, crop, masks, tint = null, maps = {}) {
  for (const m of masks) {
    const tone = m.tone ?? {}, shown = m === tint;
    if (!Object.keys(tone).length && !shown) continue;
    if (m.what && !maps[m.what]) continue; // no hay cielo o sujeto: invertida cubriría toda la foto
    const v = weigh(m, base, degrees, frame, crop, maps[m.what]), [r, g, b] = toneTables(tone), sat = 1 + (tone.saturation ?? 0) / 100;
    const range = m.range && Float32Array.from({ length: 1021 }, (_, i) => toneWeight(m.range, i / 4)); // cada cuarto de tono, para no repetir la cuenta
    for (let n = 0, i = 0; n < v.length; n++, i += 4) {
      let w = v[n];
      if (w <= 0) continue;
      const p = data[i], q = data[i + 1], s = data[i + 2];
      if (range) { w *= range[(0.2126 * p + 0.7152 * q + 0.0722 * s) * 4 + 0.5 | 0]; if (!w && !shown) continue; }
      let R = r[p], G = g[q], B = b[s];
      if (sat !== 1) { const L = 0.2126 * R + 0.7152 * G + 0.0722 * B; R = L + (R - L) * sat; G = L + (G - L) * sat; B = L + (B - L) * sat; }
      R = p + ((R < 0 ? 0 : R > 255 ? 255 : R) - p) * w; G = q + ((G < 0 ? 0 : G > 255 ? 255 : G) - q) * w; B = s + ((B < 0 ? 0 : B > 255 ? 255 : B) - s) * w;
      if (shown) { const k = w * 0.55; R += (235 - R) * k; G += (30 - G) * k; B += (45 - B) * k; }
      data[i] = R + 0.5 | 0; data[i + 1] = G + 0.5 | 0; data[i + 2] = B + 0.5 | 0;
    }
  }
  return data;
}
