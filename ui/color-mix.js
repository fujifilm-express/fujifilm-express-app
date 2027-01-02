// Ajuste por color: tono, saturación y luz de cada familia. crates/engine/src/mix.rs hace las mismas cuentas al exportar.
import { clamp } from './num.js';
import { gain, vivid } from './develop.js';
import { tr } from './i18n.js';
import { between, cellOf, mean } from './tone-soft.js';
/** Cada color, dónde está su centro en la rueda (de 0 a 6) y cómo se enseña. */
export const COLORS = [
  ['red', 0, tr('Rojos'), '#e0383e'], ['orange', 0.5, tr('Naranjas'), '#e8893a'], ['yellow', 1, tr('Amarillos'), '#e3cf3f'], ['green', 2, tr('Verdes'), '#4fae4a'],
  ['aqua', 3, tr('Turquesas'), '#3fb8b4'], ['blue', 3.9, tr('Azules'), '#3f74dd'], ['purple', 4.6, tr('Morados'), '#8a55d6'], ['magenta', 5.3, tr('Magentas'), '#d64fb0'],
];
const RAIL = [-100, -50, 0, 50, 100];
const STEPS = 1536; // tonos distintos: 256 en cada sexto de la rueda

/** Valida los ajustes: por color, [tono, saturación, luz] de −100 a 100. Null si no cambia nada. */
export function cleanMix(input) {
  if (input === undefined || input === null) return null;
  const bad = () => new Error(tr('Retoque no válido')), out = {};
  if (typeof input !== 'object' || Array.isArray(input)) throw bad();
  for (const [key] of COLORS) {
    const v = input[key];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) throw bad();
    const r = v.map((n) => Math.round(clamp(n, -100, 100)) || 0);
    if (r.some(Boolean)) out[key] = r;
  }
  return Object.keys(out).length ? out : null;
}

/** Para cada tono, cuánto gira (en sextos de rueda), cuánta saturación suma y por cuánto multiplica la luz. */
function curves(mix) {
  const out = [0, 1, 2].map(() => new Float64Array(STEPS));
  const at = COLORS.map(([key, h]) => [h, mix[key] ?? [0, 0, 0]]);
  at.push([6, at[0][1]]);
  for (let n = 0, k = 0; n < STEPS; n++) {
    const h = (n + 0.5) / 256;
    while (h >= at[k + 1][0]) k++;
    const [h0, a] = at[k], [h1, b] = at[k + 1], t = (h - h0) / (h1 - h0), s = t * t * (3 - 2 * t);
    const v = a.map((x, i) => (x + (b[i] - x) * s) / 100);
    out[0][n] = v[0] * 0.5; out[1][n] = v[1]; out[2][n] = 2 ** v[2] - 1;
  }
  return out;
}
/** El color de la lista más cercano a un rojo, verde y azul (0–255). Null si es casi gris. */
export function familyOf([r, g, b]) {
  const mx = Math.max(r, g, b), c = mx - Math.min(r, g, b);
  if (c < 8 || c / mx < 0.08) return null;
  const h = ((mx === r ? (g - b) / c : mx === g ? (b - r) / c + 2 : (r - g) / c + 4) + 6) % 6;
  const far = ([, at]) => Math.min(Math.abs(h - at), 6 - Math.abs(h - at));
  return COLORS.reduce((best, x) => (far(x) < far(best) ? x : best))[0];
}
/** Dónde cae un color en la rueda, en sextos, y cuánto le toca del ajuste: los grises, nada, y los colores apagados, poco. */
const hueOf = (r, g, b, mx, c) => { const h = mx === r ? (g - b) / c : mx === g ? (b - r) / c + 2 : (r - g) / c + 4; return h < 0 ? h + 6 : h; };
const shareOf = (mx, c) => Math.min(1, 4 * c / mx) * Math.min(1, c / 16);
/** Gira (`T`), satura (`S`) y aclara (`G`) un punto, en el mismo búfer. Lo que ya es muy vivo o muy claro cambia menos: así no se quema ni cambia de tono. */
function put(px, i, T, S, G) {
  let r = px[i], g = px[i + 1], b = px[i + 2];
  const mx = r > g ? (r > b ? r : b) : g > b ? g : b, mn = r < g ? (r < b ? r : b) : g < b ? g : b, c = mx - mn, L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (T && c >= 2) {
    let h = hueOf(r, g, b, mx, c) + T; if (h < 0) h += 6; else if (h >= 6) h -= 6;
    const j = h | 0, f = h - j, up = mn + c * f, down = mx - c * f;
    if (j === 0) { r = mx; g = up; b = mn; } else if (j === 1) { r = down; g = mx; b = mn; } else if (j === 2) { r = mn; g = mx; b = up; }
    else if (j === 3) { r = mn; g = down; b = mx; } else if (j === 4) { r = up; g = mn; b = mx; } else { r = mx; g = mn; b = down; }
    const d = L - (0.2126 * r + 0.7152 * g + 0.0722 * b); // girar el tono no debe cambiar la luz
    r += d; g += d; b += d;
  }
  const s = S > 0 ? vivid(1 + S, r, g, b, L) : 1 + S;
  let m = 1 + G;
  if (G > 0) { const top = L + (Math.max(r, g, b) - L) * s; m = top >= 255 ? 1 : 255 * gain(top / 255, m) / top; }
  r = (L + (r - L) * s) * m + 0.5; g = (L + (g - L) * s) * m + 0.5; b = (L + (b - L) * s) * m + 0.5;
  px[i] = r < 0 ? 0 : r > 255 ? 255 : r | 0; px[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0; px[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b | 0;
}
/** Aplica el ajuste a píxeles de `channels` bytes, en un Uint8Array. Con `size` (ancho, alto y lado largo de la foto entera), lo que
 *  toca a cada punto se suaviza con su alrededor; sin él son colores sueltos. `only` ([primera, cuántas]) deja sin tocar las demás filas. */
export function applyMix(px, channels, mix, size = null) {
  const on = curves(mix);
  if (size) return applySoft(px, channels, on, size);
  for (let i = 0; i < px.length; i += channels) {
    const r = px[i], g = px[i + 1], b = px[i + 2], mx = Math.max(r, g, b), c = mx - Math.min(r, g, b);
    if (c < 2) continue;
    const n = Math.min(STEPS - 1, hueOf(r, g, b, mx, c) * 256 | 0), k = shareOf(mx, c);
    if (on[0][n] || on[1][n] || on[2][n]) put(px, i, on[0][n] * k, on[1][n] * k, on[2][n] * k);
  }
}
/** Variación de color (al cuadrado, de 0 a 1) que ya cuenta como un borde. */
const FLAT = 0.0003;
/** De una celda grande basta mirar uno de cada dos puntos, a lo ancho y a lo alto. */
const stepOf = (cell) => (cell < 4 ? 1 : 2);
/** En un cielo el tono baila de un punto a otro, y con él lo que le toca: salían cuadros y escalones. Aquí sale de un filtro guiado por el
 *  color: una recta por celda desde lo que el rojo y el azul se apartan de la luz. Alisa lo liso y no se sale de los bordes. */
function applySoft(px, channels, on, { w, h, long, only = [0, h] }) {
  const cell = cellOf(long), step = stepOf(cell), gw = Math.ceil(w / cell), gh = Math.ceil(h / cell), sums = Array.from({ length: 14 }, () => new Float64Array(gw * gh));
  const [U, V, UU, UV, VV, T0, S0, G0, Tu, Su, Gu, Tv, Sv, Gv] = sums, [turn, sat, light] = on;
  for (let y = 0; y < h; y += y % cell + step < cell ? step : cell - y % cell) for (let gx = 0, g = (y / cell | 0) * gw; gx < gw; gx++, g++) for (let x = gx * cell, i = (y * w + x) * channels, end = Math.min(w, x + cell); x < end; x += step, i += step * channels) {
    const r = px[i], e = px[i + 1], b = px[i + 2], L = 0.2126 * r + 0.7152 * e + 0.0722 * b, u = (r - L) / 255, v = (b - L) / 255;
    U[g] += u; V[g] += v; UU[g] += u * u; UV[g] += u * v; VV[g] += v * v;
    const mx = r > e ? (r > b ? r : b) : e > b ? e : b, c = mx - (r < e ? (r < b ? r : b) : e < b ? e : b);
    if (c < 2) continue;
    const n = Math.min(STEPS - 1, hueOf(r, e, b, mx, c) * 256 | 0), T = turn[n], S = sat[n], G = light[n];
    if (!T && !S && !G) continue;
    const k = shareOf(mx, c), ku = k * u, kv = k * v;
    if (T) { T0[g] += T * k; Tu[g] += T * ku; Tv[g] += T * kv; }
    if (S) { S0[g] += S * k; Su[g] += S * ku; Sv[g] += S * kv; }
    if (G) { G0[g] += G * k; Gu[g] += G * ku; Gv[g] += G * kv; }
  }
  const used = [0, 1, 2].map((j) => on[j].some(Boolean)), points = new Float64Array(gw * gh);
  for (let y = 0, g = 0; y < gh; y++) for (let x = 0; x < gw; x++, g++) points[g] = Math.ceil(Math.min(cell, w - x * cell) / step) * Math.ceil(Math.min(cell, h - y * cell) / step);
  const [mu, mv, uu, uv, vv, ...rest] = sums.map((s, i) => {
    if (i >= 5 && !used[(i - 5) % 3]) return s;
    for (let g = 0; g < s.length; g++) s[g] /= points[g];
    return mean(s, gw, gh);
  }), X = between(w, cell, gw), Y = between(h, cell, gh);
  // Por ajuste, su recta en cada celda y entre qué valores puede quedar.
  const lines = [0, 1, 2].map((j) => {
    if (!used[j]) return null;
    const low = Math.min(0, ...on[j]), high = Math.max(0, ...on[j]), A = new Float64Array(gw * gh), B = new Float64Array(gw * gh), C = new Float64Array(gw * gh);
    for (let g = 0; g < A.length; g++) {
      const a = uu[g] - mu[g] * mu[g] + FLAT, b = uv[g] - mu[g] * mv[g], d = vv[g] - mv[g] * mv[g] + FLAT, t = rest[j][g], p = rest[3 + j][g] - t * mu[g], q = rest[6 + j][g] - t * mv[g], z = a * d - b * b;
      A[g] = (p * d - q * b) / z; B[g] = (q * a - p * b) / z; C[g] = t - A[g] * mu[g] - B[g] * mv[g];
    }
    return { low, high, at: [A, B, C].map((s) => mean(s, gw, gh)), row: [0, 1, 2].map(() => new Float64Array(gw)) };
  });
  // Lo que toca a cada punto de una fila, ajuste a ajuste. Entre dos celdas las rectas van de una a otra; donde no hay nada que ajustar son cero.
  const runs = [], last = only[0] + only[1];
  for (let x = 0; x < w;) { const from = x, c = X.a[x], d = X.b[x]; while (x < w && X.a[x] === c && X.b[x] === d) x++; runs.push([from, x, c, d]); }
  const any = new Uint8Array(runs.length), now = lines.map(() => new Float64Array(w)), u = new Float64Array(w), v = new Float64Array(w);
  for (let y = only[0]; y < last; y++) {
    const a = Y.a[y] * gw, b = Y.b[y] * gw, f = Y.f[y], from = y * w * channels;
    for (let x = 0, i = from; x < w; x++, i += channels) { const r = px[i], z = px[i + 2], L = 0.2126 * r + 0.7152 * px[i + 1] + 0.0722 * z; u[x] = (r - L) / 255; v[x] = (z - L) / 255; }
    any.fill(0);
    lines.forEach((l, j) => {
      if (!l) return;
      const out = now[j], { low, high, at, row: [A, B, C] } = l;
      l.row.forEach((row, k) => { const s = at[k]; for (let x = 0; x < gw; x++) row[x] = s[a + x] + (s[b + x] - s[a + x]) * f; });
      for (let i = 0; i < runs.length; i++) {
        const [from, to, c, d] = runs[i];
        if (!A[c] && !A[d] && !B[c] && !B[d] && !C[c] && !C[d]) { out.fill(0, from, to); continue; }
        any[i] = 1;
        const p = A[c], dp = A[d] - p, q = B[c], dq = B[d] - q, m = C[c], dm = C[d] - m;
        for (let x = from; x < to; x++) { const t = X.f[x], n = (p + dp * t) * u[x] + (q + dq * t) * v[x] + m + dm * t; out[x] = n < low ? low : n > high ? high : n; }
      }
    });
    for (let n = 0; n < runs.length; n++) if (any[n]) for (let [x, to] = runs[n], i = from + x * channels; x < to; x++, i += channels) put(px, i, now[0][x], now[1][x], now[2][x]);
  }
}
/** La barra de un control (0 tono, 1 saturación, 2 luz): a qué color lleva cada posición, con los otros dos como están. */
export function mixRail(key, values, control) {
  const hex = COLORS.find(([k]) => k === key)[3];
  const stops = RAIL.map((v) => {
    const px = Uint8Array.from([1, 3, 5], (i) => parseInt(hex.slice(i, i + 2), 16));
    applyMix(px, 3, { [key]: values.map((x, i) => (i === control ? v : x)) });
    return `rgb(${px.join(' ')})`;
  });
  return `linear-gradient(90deg,${stops.join(',')})`;
}
