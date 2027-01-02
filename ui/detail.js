// Detalle (claridad, nitidez y ruido), sombras, altas luces y efectos (viñeta y grano). crates/engine/src/detail.rs hace las mismas cuentas al exportar.
// Los tamaños van en partes del lado largo de la foto entera: así la vista previa y el JPEG se parecen a cualquier tamaño.
import { clamp, smooth } from './num.js';

const FINE = 0.0004, WIDE = 0.012, GRAINS = 2000;
/** Lo que varía la luz alrededor (al cuadrado, de 0 a 255) para contar como un borde a medias. */
const EDGE = 400;
/** Los desenfoques en color: los niveles del control, cada uno el doble del anterior, y el resplandor de la neblina. */
export const LEVELS = ['soft0', 'soft1', 'soft2', 'soft3', 'soft4'], GLOW = 'glow';
const SIGMA = { fine: FINE, wide: WIDE, soft0: 0.001, soft1: 0.002, soft2: 0.004, soft3: 0.008, soft4: 0.016, glow: 0.03 };
export const inColor = (kind) => kind === GLOW || LEVELS.includes(kind);

const hasLight = (e) => !!(e.shadows || e.highlights);
export const hasDetail = (e) => !!(e.clarity || e.sharpen || e.denoise || hasLight(e));
export const hasEffects = (e) => !!(e.vignette || e.grain);

/** Luz de cada píxel, de 0 a 255. */
export function lumaOf(px, channels) {
  const out = new Float32Array(px.length / channels);
  for (let i = 0, n = 0; n < out.length; n++, i += channels) out[n] = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
  return out;
}
/** Copia `f` veces más pequeña, con la media de cada trozo. */
function reduce(src, w, h, f, sw, sh) {
  if (f === 1) return src;
  const small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const x1 = Math.min(w, (x + 1) * f), y1 = Math.min(h, (y + 1) * f);
    let sum = 0;
    for (let j = y * f; j < y1; j++) for (let i = x * f; i < x1; i++) sum += src[j * w + i];
    small[y * sw + x] = sum / ((x1 - x * f) * (y1 - y * f));
  }
  return small;
}
const sizes = (w, h, sigma) => { const f = Math.max(1, Math.floor(sigma / 3)); return { f, sw: Math.ceil(w / f), sh: Math.ceil(h / f) }; };
/** Desenfoque gaussiano. Los grandes se hacen sobre una copia reducida, que da casi lo mismo mucho antes: sale `f` veces más pequeño. */
function soften(src, w, h, sigma) {
  const { f, sw, sh } = sizes(w, h, sigma);
  return { f, sw, sh, out: gauss(reduce(src, w, h, f, sw, sh), sw, sh, sigma / f) };
}
/** El ancho, que respeta los bordes: la recta que lo da desde la luz de cada punto. Junto a un borde fuerte es casi la propia
 *  luz, así la claridad no deja halos; en lo demás, la media de alrededor. */
function within(src, w, h, sigma) {
  const { f, sw, sh } = sizes(w, h, sigma), small = reduce(src, w, h, f, sw, sh), soft = (v) => gauss(v, sw, sh, sigma / f);
  const mean = soft(small), square = soft(small.map((v) => v * v));
  const a = mean.map((m, i) => { const varied = Math.max(0, square[i] - m * m); return varied / (varied + EDGE); }), b = mean.map((m, i) => m * (1 - a[i]));
  return [a, b].map((v) => ({ f, sw, sh, out: soft(v) }));
}
function gauss(small, sw, sh, s) {
  const r = Math.max(1, Math.ceil(s * 2.5)), k = Float32Array.from({ length: r + 1 }, (_, i) => Math.exp(-i * i / (2 * s * s)));
  const total = k.reduce((a, v, i) => a + (i ? 2 * v : v), 0);
  for (let i = 0; i <= r; i++) k[i] /= total;
  const mid = new Float32Array(sw * sh), out = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0, o = y * sw; x < sw; x++) {
    let v = small[o + x] * k[0];
    for (let i = 1; i <= r; i++) v += (small[o + (x > i ? x - i : 0)] + small[o + (x + i < sw ? x + i : sw - 1)]) * k[i];
    mid[o + x] = v;
  }
  for (let y = 0; y < sh; y++) {
    const o = y * sw;
    for (let x = 0; x < sw; x++) out[o + x] = mid[o + x] * k[0];
    for (let i = 1; i <= r; i++) {
      const a = (y > i ? y - i : 0) * sw, b = (y + i < sh ? y + i : sh - 1) * sw, v = k[i];
      for (let x = 0; x < sw; x++) out[o + x] += (mid[a + x] + mid[b + x]) * v;
    }
  }
  return out;
}
/** De un desenfoque en pequeño, lo que hace falta para las filas de `from` a `to`: es lo único que se manda a cada franja. */
export function rowsFor({ out, ...s }, from, to) {
  const top = Math.max(0, Math.floor((from + 0.5) / s.f - 0.5)), end = Math.min(s.sh, Math.floor((to - 0.5) / s.f - 0.5) + 2);
  return { ...s, top, out: out.slice(top * s.sw, end * s.sw) };
}
/** Lo lleva a su tamaño: las filas de `from` a `to`. */
function enlarge({ f, sw, sh, top = 0, out }, w, from, to) {
  if (f === 1) return out.slice((from - top) * w, (to - top) * w);
  const big = new Float32Array(w * (to - from));
  for (let y = from, o = 0; y < to; y++, o += w) {
    const v = clamp((y + 0.5) / f - 0.5, 0, sh - 1), j = Math.floor(v), b = v - j, p = (j - top) * sw, q = (Math.min(j + 1, sh - 1) - top) * sw;
    for (let x = 0; x < w; x++) {
      const u = clamp((x + 0.5) / f - 0.5, 0, sw - 1), i = Math.floor(u), a = u - i, i1 = Math.min(i + 1, sw - 1);
      big[o + x] = (out[p + i] * (1 - a) + out[p + i1] * a) * (1 - b) + (out[q + i] * (1 - a) + out[q + i1] * a) * b;
    }
  }
  return big;
}
export const blur = (src, w, h, sigma) => enlarge(soften(src, w, h, sigma), w, 0, h);
/** Los desenfoques que hacen falta para un ajuste, y el de cada uno. Solo dependen de la foto. */
export const blursFor = (e, long) => [...((e.sharpen || e.denoise) && long * FINE >= 0.25 ? ['fine'] : []), ...(e.clarity || hasLight(e) ? ['wide'] : []), ...LEVELS.slice(0, Math.ceil((e.blur ?? 0) / 100 * LEVELS.length)), ...(e.mist ? [GLOW] : [])];
/** Lo que cuenta un punto de fuera de la capa: casi nada, pero donde todo es de fuera queda el desenfoque de siempre. */
const OUTSIDE = 0.002;
/** Un desenfoque aún sin llevar a su tamaño: de la luz de la foto o, los que van en color, de cada uno de sus tres colores. Con `own`, los
 *  pesos de una capa, solo mezcla lo que es de ella: el fondo no coge el color de la persona que tiene delante.
 *  `only`: cuáles de los tres colores hacer, si no es de una capa. */
export function softened(px, kind, w, h, long, channels = 4, own = null, only = [0, 1, 2]) {
  const sigma = long * SIGMA[kind];
  if (kind === 'wide') return within(lumaOf(px, channels), w, h, sigma);
  if (!inColor(kind)) return [soften(lumaOf(px, channels), w, h, sigma)];
  const one = new Float32Array(w * h);
  if (!own) return only.map((c) => {
    for (let n = 0, i = c; n < one.length; n++, i += channels) one[n] = px[i];
    return soften(one, w, h, sigma);
  });
  const part = own.map((k) => k * k + OUTSIDE);
  return [0, 1, 2, 3].map((c) => {
    if (c === 3) return soften(part, w, h, sigma);
    for (let n = 0, i = c; n < one.length; n++, i += channels) one[n] = px[i] * part[n];
    return soften(one, w, h, sigma);
  });
}
/** Las filas de `from` a `to` de un desenfoque, a su tamaño. Los de color dan tres valores por punto, divididos por el cuarto si son de una capa; el ancho necesita la foto en esas filas. */
export function rowsOf(soft, w, from, to, px, channels = 4) {
  if (soft.length === 1) return enlarge(soft[0], w, from, to);
  if (soft.length === 2) { const L = lumaOf(px, channels), [a, b] = soft.map((s) => enlarge(s, w, from, to)); return L.map((v, i) => a[i] * v + b[i]); }
  const out = new Uint8ClampedArray(w * (to - from) * 3);
  const total = soft[3] && enlarge(soft[3], w, from, to);
  soft.slice(0, 3).forEach((s, c) => { const one = enlarge(s, w, from, to); for (let n = 0, i = c; n < one.length; n++, i += 3) out[i] = total ? one[n] / total[n] : one[n]; });
  return out;
}
export const blurred = (px, kind, w, h, long, channels = 4, own = null) => rowsOf(softened(px, kind, w, h, long, channels, own), w, 0, h, px, channels);
/** Cuánto detalle hay en los ocho puntos de alrededor de cada uno, sin contar el propio: un borde sigue en los de al lado y una mota no. */
export function beside(L, A, w, h) {
  const d = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let n = 0; n < d.length; n++) { const v = L[n] - A[n]; d[n] = v * v; }
  for (let y = 0, n = 0; y < h; y++) {
    const o = y * w, a = y ? o - w : o, b = y < h - 1 ? o + w : o;
    for (let x = 0; x < w; x++, n++) { const l = x ? x - 1 : x, r = x < w - 1 ? x + 1 : x; out[n] = (d[a + l] + d[a + r] + d[b + l] + d[b + r] + 2 * (d[a + x] + d[b + x] + d[o + l] + d[o + r])) / 12; }
  }
  return out;
}
/** Lo que suman nitidez, ruido y claridad en un punto: `near` y `far`, lo que se aparta de su desenfoque fino y del ancho (`wide`); `busy`, su `beside`. */
export function delta(near, far, wide, S, N, C, T, busy) {
  const a = near < 0 ? -near : near, q = busy / (T * T), m = wide / 127.5 - 1, m2 = m * m; // lo pequeño es ruido; lo grande, un borde
  return S * near * a / (a + 2) - N * near / (1 + q * q) + C * far / (1 + (far < 0 ? -far : far) / 60) * (1 - m2 * m2);
}
/** Sombras y altas luces: por cuánto se multiplica un punto según la luz que tiene alrededor, cada cuarto de nivel. Sus tres colores
 *  cambian igual y el contraste cercano se conserva. Null si no hacen falta. */
export function lifts(e) {
  if (!hasLight(e)) return null;
  const s = (e.shadows ?? 0) / 100, h = (e.highlights ?? 0) / 100, low = s * (s > 0 ? 2.2 : 0.9), high = h * (h > 0 ? 0.9 : 2.2);
  return Float32Array.from({ length: 1021 }, (_, i) => {
    const v = i / 1020, k = 1 + low * (1 - v) ** 3, u = v * k; // las altas luces parten de las sombras ya movidas: así no se invierten tonos
    return k * (1 + high * (1 - u) * u * u);
  });
}
/** Lo que toca a un punto cuyo color más claro es `top`: al subir se para antes de quemarlo, para no cambiar de tono. */
export function lifted(table, wide, top) {
  const k = table[wide < 0 ? 0 : wide > 255 ? 1020 : wide * 4 + 0.5 | 0];
  return k > 1 && top * k > 255 ? Math.max(1, 255 / top) : k;
}
/** Aplica el detalle, en el mismo búfer. `long` es el lado largo de la foto entera a esta escala; `kept` guarda los desenfoques de estos píxeles. */
export function applyDetail(data, channels, w, h, long, e, kept = {}) {
  const px = new Uint8Array(data.buffer, data.byteOffset, data.length), S = (e.sharpen ?? 0) / 100 * 1.6, N = (e.denoise ?? 0) / 100, C = (e.clarity ?? 0) / 100 * 0.7, T = 3 + 9 * N;
  const L = kept.luma ??= lumaOf(px, channels);
  const [A, B] = ['fine', 'wide'].map((k) => (blursFor(e, long).includes(k) ? kept[k] ??= blurred(px, k, w, h, long, channels) : null));
  if (!A && !B) return data;
  const light = lifts(e), D = A && N ? kept.beside ??= beside(L, A, w, h) : null;
  for (let n = 0, i = 0; n < L.length; n++, i += channels) {
    const d = delta(A ? L[n] - A[n] : 0, B ? L[n] - B[n] : 0, B ? B[n] : 0, S, N, C, T, D ? D[n] : 0);
    const k = light ? lifted(light, B[n], Math.max(px[i], px[i + 1], px[i + 2]) + d) : 1;
    for (let c = i; c < i + 3; c++) { const v = (px[c] + d) * k + 0.5; px[c] = v < 0 ? 0 : v > 255 ? 255 : v | 0; }
  }
  return data;
}
/** Número de −1 a 1 siempre igual para el mismo punto de la rejilla del grano. */
function speck(x, y) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h & 0xffff) + (h >>> 16 & 0xffff)) / 65535 - 1;
}
/** Las dos capas del grano: coseno y seno de su giro, cuánto más finas son que la rejilla y dónde empiezan. Una sola, sin girar, dibujaba cuadros y cruces. */
const LAYERS = [[0.8253356149, 0.5646424734, 0.8, 3000, 3000], [0.9393727128, -0.3428978075, 1.35, 7000, 9000]], EACH = 0.485;
/** El grano de una parte del encuadre, de −1 a 1. Solo depende de dónde cae, así que se guarda el último: mover otro control no lo rehace. */
let last = {};
function grainOf(win, k) {
  const key = [win.x, win.y, win.w, win.h, k].join();
  if (last.key === key) return last.out;
  const out = new Float32Array(win.w * win.h);
  for (let y = 0, n = 0; y < win.h; y++) for (let x = 0; x < win.w; x++, n++) {
    const u = (x + win.x + 0.5) * k, v = (y + win.y + 0.5) * k;
    let sum = 0;
    for (const [cos, sin, fine, left, top] of LAYERS) {
      const p = (u * cos - v * sin) * fine + left, q = (u * sin + v * cos) * fine + top, i = Math.floor(p), j = Math.floor(q), a = p - i, b = q - j, c = 1 - a, d = 1 - b;
      // Entre cuatro puntos, la mezcla sale más floja en el centro que en las esquinas: se iguala.
      sum += ((speck(i, j) * c + speck(i + 1, j) * a) * d + (speck(i, j + 1) * c + speck(i + 1, j + 1) * a) * b) / Math.sqrt((a * a + c * c) * (b * b + d * d));
    }
    out[n] = sum * EACH;
  }
  last = { key, out };
  return out;
}
const RINGS = 2048;
/** Viñeta y grano, lo último de todo. `win` es la parte que se calcula y `area`, el encuadre final, ambos en píxeles del marco. */
export function applyEffects(data, channels, win, area, long, e) {
  const px = new Uint8Array(data.buffer, data.byteOffset, data.length), V = (e.vignette ?? 0) / 100, G = (e.grain ?? 0) / 100 * 34, grain = G ? grainOf(win, GRAINS / long) : null;
  // De cuánto se aleja del centro (al cuadrado, de 0 a 1) a por cuánto se multiplica y cuánto se suma.
  const ring = Float32Array.from({ length: RINGS + 2 }, (_, i) => smooth((Math.sqrt(i / RINGS) - 0.3) / 0.7) * V * (V < 0 ? 0.8 : 0.7));
  const add = V > 0 ? 255 : 0, sign = V > 0 ? -1 : 1, flat = Float32Array.from({ length: 256 }, (_, l) => G * (0.35 + 2.6 * (l / 255) * (1 - l / 255)));
  const across = Float32Array.from({ length: win.w }, (_, x) => ((x + win.x + 0.5 - area.x) / area.w * 2 - 1) ** 2 / 2 * RINGS);
  for (let y = 0, i = 0, n = 0; y < win.h; y++) {
    const down = ((y + win.y + 0.5 - area.y) / area.h * 2 - 1) ** 2 / 2 * RINGS;
    for (let x = 0; x < win.w; x++, n++, i += channels) {
      let r = px[i], g = px[i + 1], z = px[i + 2];
      if (V) { const t = ring[Math.min(RINGS, across[x] + down + 0.5 | 0)], m = 1 + sign * t, p = add * t; r = r * m + p; g = g * m + p; z = z * m + p; }
      if (G) {
        const d = grain[n] * flat[0.2126 * r + 0.7152 * g + 0.0722 * z + 0.5 | 0];
        r += d; g += d; z += d;
      }
      r += 0.5; g += 0.5; z += 0.5;
      px[i] = r < 0 ? 0 : r > 255 ? 255 : r | 0; px[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0; px[i + 2] = z < 0 ? 0 : z > 255 ? 255 : z | 0;
    }
  }
  return data;
}
