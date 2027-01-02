// Quita la bruma de la vista previa del JPEG. crates/engine/src/haze.rs hace las mismas cuentas al exportar y, en RAW, sobre el sensor.
// Sigue el artículo de He, Sun y Tang, «Single Image Haze Removal Using Dark Channel Prior» (2011).
import { clamp, smooth } from './num.js';
import { make } from './dom.js';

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
/** Quita parte de la bruma, en el mismo búfer. */
export function clearHaze(px, ch, width, height, haze, amount) {
  const { f, w, h, air, a, b } = haze, part = amount / 100 * MOST, [ar, ag, ab] = air, bright = luma(ar, ag, ab);
  const place = (v, n) => { const p = clamp((v + 0.5) / f - 0.5, 0, n - 1), i = Math.floor(p); return [i, Math.min(i + 1, n - 1), p - i]; };
  const from = new Int32Array(width), to = new Int32Array(width), far = new Float64Array(width), slope = new Float64Array(w), base = new Float64Array(w);
  for (let x = 0; x < width; x++) [from[x], to[x], far[x]] = place(x, w);
  for (let y = 0, o = 0; y < height; y++) {
    const [j, j1, v] = place(y, h);
    for (let i = 0; i < w; i++) { slope[i] = a[j * w + i] * (1 - v) + a[j1 * w + i] * v; base[i] = b[j * w + i] * (1 - v) + b[j1 * w + i] * v; }
    for (let x = 0; x < width; x++, o += ch) {
      const i = from[x], i1 = to[x], u = far[x], r = px[o] / 255, g = px[o + 1] / 255, z = px[o + 2] / 255, light = 0.2126 * r + 0.7152 * g + 0.0722 * z;
      // Nunca más de la que cabe en el punto: así nada baja de negro.
      let own = r / ar, veil = (slope[i] * (1 - u) + slope[i1] * u) * light + base[i] * (1 - u) + base[i1] * u;
      if (g / ag < own) own = g / ag;
      if (z / ab < own) own = z / ab;
      if (own > 1) own = 1;
      veil = veil < 0 ? 0 : veil > own ? own : veil;
      // Lo que brilla más que la bruma está delante de ella. Cambia cada vez menos, sin invertir dos tonos.
      const over = light > bright ? light / bright - 1 : 0, more = 1 + (1 / (1 - part * veil) - 1) / (1 + FRONT * over), grey = (bright + (light - bright) * more) / (light > 1e-6 ? light : 1e-6);
      const R = (r * grey + (ar + (r - ar) * more - r * grey) * COLOR) * 255 + 0.5, G = (g * grey + (ag + (g - ag) * more - g * grey) * COLOR) * 255 + 0.5, B = (z * grey + (ab + (z - ab) * more - z * grey) * COLOR) * 255 + 0.5;
      px[o] = R < 0 ? 0 : R > 255 ? 255 : R | 0; px[o + 1] = G < 0 ? 0 : G > 255 ? 255 : G | 0; px[o + 2] = B < 0 ? 0 : B > 255 ? 255 : B | 0;
    }
  }
  return px;
}

/** Guarda la foto sin bruma y lo medido en cada copia: al mover el control solo se repiten los puntos. */
export function setupHaze() {
  let measured = { key: null }, done = { key: null };
  return {
    /** La foto con la bruma quitada, o la misma si no se pide. `key` cambia con la foto. */
    photo(from, key, amount) {
      if (!amount) return from;
      const own = `${key} ${amount}`;
      if (done.key === own) return done.canvas;
      const { width, height } = from;
      if (measured.key !== key) { const { data } = from.getContext('2d').getImageData(0, 0, width, height); measured = { key, data, haze: hazeOf(data, 4, width, height) }; }
      if (!measured.haze) return from;
      const canvas = make('canvas', { width, height });
      canvas.getContext('2d').putImageData(new ImageData(clearHaze(measured.data.slice(), 4, width, height, measured.haze, amount), width, height), 0, 0);
      done = { key: own, canvas };
      return canvas;
    },
    clear() { measured = done = { key: null }; },
  };
}
