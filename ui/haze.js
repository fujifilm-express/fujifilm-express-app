// Quita la bruma de la vista previa del JPEG. crates/engine/src/haze.rs hace las mismas cuentas al exportar y, en RAW, sobre el sensor.
// Sigue el artículo de He, Sun y Tang, «Single Image Haze Removal Using Dark Channel Prior» (2011).
import { smooth } from './num.js';
import { framed } from './masks.js';

const SIDE = 320, PATCH = 2, AROUND = 16, FLAT = 1e-3, MOST = 0.65, COLOR = 0.5, NEAR = 0.7, FRONT = 10, THICK = 200, DARK = 0.1;
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Junta lo de alrededor de cada casilla, primero a lo ancho y luego a lo alto. */
function gather(src, w, h, reach, join) {
  const pass = (from, n, step, to) => {
    for (let i = 0; i < from.length; i++) {
      const at = step === 1 ? i % w : Math.floor(i / w), a = Math.max(0, at - reach), b = Math.min(n - 1, at + reach);
      to[i] = join(from, i + (a - at) * step, step, b - a + 1);
    }
    return to;
  };
  return pass(pass(src, w, 1, new Float64Array(src.length)), h, w, new Float64Array(src.length));
}
const lowest = (src, w, h) => gather(src, w, h, PATCH, (v, i, step, n) => { let m = Infinity; for (; n--; i += step) if (v[i] < m) m = v[i]; return m; });
const mean = (src, w, h) => gather(src, w, h, AROUND, (v, i, step, n) => { let s = 0; for (let k = n; k--; i += step) s += v[i]; return s / n; });

/** La bruma de una foto entera: su color y cuánta hay en cada sitio. null si no hay nada que quitar. */
export function hazeOf(px, ch, width, height) {
  const f = Math.ceil(Math.max(width, height) / SIDE), w = Math.ceil(width / f), h = Math.ceil(height / f), n = w * h;
  const cells = [0, 1, 2].map(() => new Float64Array(n));
  for (let k = 0; k < n; k++) {
    const x = (k % w) * f, y = Math.floor(k / w) * f, x1 = Math.min(width, x + f), y1 = Math.min(height, y + f), sum = [0, 0, 0];
    for (let j = y; j < y1; j++) for (let i = x, o = (j * width + x) * ch; i < x1; i++, o += ch) { sum[0] += px[o]; sum[1] += px[o + 1]; sum[2] += px[o + 2]; }
    for (let c = 0; c < 3; c++) cells[c][k] = sum[c] / ((x1 - x) * (y1 - y)) / 255;
  }
  const [R, G, B] = cells, each = (get) => Float64Array.from({ length: n }, (_, i) => get(i));
  const dark = lowest(each((i) => Math.min(R[i], G[i], B[i])), w, h);
  const top = Array.from(dark.keys()).sort((a, b) => dark[b] - dark[a] || a - b).slice(0, Math.ceil(n / THICK));
  const air = cells.map((c) => top.reduce((s, i) => s + c[i], 0) / top.length);
  if (Math.min(...air) < DARK) return null;
  // Lo cercano casi no tiene: lo que se mide ahí es su propia luz, y quitarla apagaría las caras.
  const veil = lowest(each((i) => Math.min(R[i] / air[0], G[i] / air[1], B[i] / air[2], 1)), w, h).map((v) => v * smooth(v / NEAR));
  // Va a bloques: se ajusta a los bordes con la recta que la da desde la luz de alrededor.
  const light = each((i) => luma(R[i], G[i], B[i])), ml = mean(light, w, h), mv = mean(veil, w, h);
  const ll = mean(light.map((v) => v * v), w, h), lv = mean(light.map((v, i) => v * veil[i]), w, h);
  const a = each((i) => (lv[i] - ml[i] * mv[i]) / (ll[i] - ml[i] * ml[i] + FLAT)), b = each((i) => mv[i] - a[i] * ml[i]);
  return { f, w, h, air, a: mean(a, w, h), b: mean(b, w, h) };
}
/** Lo mismo, llevado a la vista que dicen `place` y su recorte: la recta de cada punto. */
export function placeHaze({ f, w, h, air, a, b }, ...place) {
  const { w: across, h: down } = place.at(-1), at = (g) => framed(new Float32Array(across * down), { g, gw: w, gh: h, k: 1 / f }, ...place);
  return { air, a: at(a), b: at(b) };
}
/** Quita parte de la bruma, en el mismo búfer. `v` y `soft`, cuánto cuenta cada punto; sin ellos, todos igual. */
export function clearHaze(px, ch, { air, a, b }, amount, v, soft) {
  const most = amount / 100 * MOST, [ar, ag, ab] = air, bright = luma(ar, ag, ab);
  for (let n = 0, o = 0; n < a.length; n++, o += ch) {
    const part = most * (v ? v[n] : 1) * (soft ? soft[n] : 1);
    if (part <= 0) continue;
    const r = px[o] / 255, g = px[o + 1] / 255, z = px[o + 2] / 255, light = 0.2126 * r + 0.7152 * g + 0.0722 * z;
    // Nunca más de la que cabe en el punto: así nada baja de negro.
    let own = r / ar, veil = a[n] * light + b[n];
    if (g / ag < own) own = g / ag;
    if (z / ab < own) own = z / ab;
    if (own > 1) own = 1;
    veil = veil < 0 ? 0 : veil > own ? own : veil;
    // Lo que brilla más que la bruma está delante de ella. Cambia cada vez menos, sin invertir dos tonos.
    const over = light > bright ? light / bright - 1 : 0, more = 1 + (1 / (1 - part * veil) - 1) / (1 + FRONT * over), grey = (bright + (light - bright) * more) / (light > 1e-6 ? light : 1e-6);
    const R = (r * grey + (ar + (r - ar) * more - r * grey) * COLOR) * 255 + 0.5, G = (g * grey + (ag + (g - ag) * more - g * grey) * COLOR) * 255 + 0.5, B = (z * grey + (ab + (z - ab) * more - z * grey) * COLOR) * 255 + 0.5;
    px[o] = R < 0 ? 0 : R > 255 ? 255 : R | 0; px[o + 1] = G < 0 ? 0 : G > 255 ? 255 : G | 0; px[o + 2] = B < 0 ? 0 : B > 255 ? 255 : B | 0;
  }
  return px;
}
