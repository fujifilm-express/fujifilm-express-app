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

const NONE = [0, 0, 0];
/** Para cada tono, cuánto gira (en sextos de rueda), cuánta saturación suma y por cuánto multiplica la luz. */
function curves(mix) {
  const out = [0, 1, 2].map(() => new Float64Array(STEPS));
  const at = COLORS.map(([key, h]) => [h, mix[key] ?? NONE]);
  at.push([6, at[0][1]]);
  for (let n = 0, k = 0; n < STEPS; n++) {
    const h = (n + 0.5) / 256;
    while (h >= at[k + 1][0]) k++;
    const [h0, a] = at[k], [h1, b] = at[k + 1], t = (h - h0) / (h1 - h0), s = t * t * (3 - 2 * t);
    if (a === NONE && b === NONE) continue;
    out[0][n] = (a[0] + (b[0] - a[0]) * s) / 100 * 0.5; out[1][n] = (a[1] + (b[1] - a[1]) * s) / 100; out[2][n] = 2 ** ((a[2] + (b[2] - a[2]) * s) / 100) - 1;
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
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b, mx = T ? Math.max(r, g, b) : 0, mn = T ? Math.min(r, g, b) : 0, c = mx - mn;
  if (c >= 2) {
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
 *  toca a cada punto se suaviza con su alrededor; sin él son colores sueltos. `only` ([primera, cuántas]) deja sin tocar las demás filas.
 *  En `kept` queda lo que no depende del ajuste, por si vuelve a pedirse con los mismos píxeles. */
export function applyMix(px, channels, mix, size = null, kept = {}) {
  const on = curves(mix);
  if (size) return applySoft(px, channels, on, size, kept, mix);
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
/** Lo que se mira de la foto, que no depende del ajuste: de cada punto con color, su celda, su tono, cuánto le toca y cuánto se apartan de la
 *  luz su rojo y su azul; y por celda, cuántos puntos se miran y la media de esos dos, sus cuadrados y su producto. */
function look(px, channels, w, h, cell, gw, gh) {
  const step = stepOf(cell), sums = Array.from({ length: 5 }, () => new Float64Array(gw * gh)), [U, V, UU, UV, VV] = sums, points = new Float64Array(gw * gh);
  for (let y = 0, g = 0; y < gh; y++) for (let x = 0; x < gw; x++, g++) points[g] = Math.ceil(Math.min(cell, w - x * cell) / step) * Math.ceil(Math.min(cell, h - y * cell) / step);
  const most = points.reduce((a, b) => a + b, 0), at = new Uint32Array(most), tone = new Uint16Array(most), share = new Float64Array(most), us = new Float64Array(most), vs = new Float64Array(most);
  let count = 0;
  for (let y = 0; y < h; y += y % cell + step < cell ? step : cell - y % cell) for (let gx = 0, g = (y / cell | 0) * gw; gx < gw; gx++, g++) for (let x = gx * cell, i = (y * w + x) * channels, end = Math.min(w, x + cell); x < end; x += step, i += step * channels) {
    const r = px[i], e = px[i + 1], b = px[i + 2], L = 0.2126 * r + 0.7152 * e + 0.0722 * b, u = (r - L) / 255, v = (b - L) / 255;
    U[g] += u; V[g] += v; UU[g] += u * u; UV[g] += u * v; VV[g] += v * v;
    const mx = r > e ? (r > b ? r : b) : e > b ? e : b, c = mx - (r < e ? (r < b ? r : b) : e < b ? e : b);
    if (c < 2) continue;
    at[count] = g; tone[count] = Math.min(STEPS - 1, hueOf(r, e, b, mx, c) * 256 | 0); share[count] = shareOf(mx, c); us[count] = u; vs[count++] = v;
  }
  const guide = sums.map((s) => { for (let g = 0; g < s.length; g++) s[g] /= points[g]; return mean(s, gw, gh); });
  return { at: at.subarray(0, count), tone, share, us, vs, points, guide };
}
/** En un cielo el tono baila de un punto a otro, y con él lo que le toca: salían cuadros y escalones. Aquí sale de un filtro guiado por el
 *  color: una recta por celda desde lo que el rojo y el azul se apartan de la luz. Alisa lo liso y no se sale de los bordes. */
function applySoft(px, channels, on, { w, h, long, only = [0, h] }, kept, mix) {
  const cell = cellOf(long), gw = Math.ceil(w / cell), gh = Math.ceil(h / cell), { at, tone, share, us, vs, points, guide } = kept.seen ??= look(px, channels, w, h, cell, gw, gh);
  const X = between(w, cell, gw), Y = between(h, cell, gh), lines = kept.lines ??= [];
  // Por ajuste, su recta en cada celda y entre qué valores puede quedar. Al mover un control, las de los otros dos ya están hechas.
  on.forEach((curve, j) => {
    const mark = COLORS.map(([key]) => mix[key]?.[j] ?? 0).join();
    if (lines[j]?.mark === mark) return;
    lines[j] = { mark, line: null };
    if (!curve.some(Boolean)) return;
    const size = gw * gh, sums = [0, 1, 2].map(() => new Float64Array(size)), [S0, Su, Sv] = sums;
    for (let n = 0; n < at.length; n++) {
      const v = curve[tone[n]];
      if (!v) continue;
      const g = at[n], k = share[n];
      S0[g] += v * k; Su[g] += v * (k * us[n]); Sv[g] += v * (k * vs[n]);
    }
    const [m, mp, mq] = sums.map((s) => { for (let g = 0; g < size; g++) s[g] /= points[g]; return mean(s, gw, gh); }), [mu, mv, uu, uv, vv] = guide;
    const A = new Float64Array(size), B = new Float64Array(size), C = new Float64Array(size);
    for (let g = 0; g < size; g++) {
      const a = uu[g] - mu[g] * mu[g] + FLAT, b = uv[g] - mu[g] * mv[g], d = vv[g] - mv[g] * mv[g] + FLAT, t = m[g], p = mp[g] - t * mu[g], q = mq[g] - t * mv[g], z = a * d - b * b;
      A[g] = (p * d - q * b) / z; B[g] = (q * a - p * b) / z; C[g] = t - A[g] * mu[g] - B[g] * mv[g];
    }
    lines[j].line = { low: Math.min(0, ...curve), high: Math.max(0, ...curve), at: [A, B, C].map((s) => mean(s, gw, gh)) };
  });
  // Por celda y fila van seguidas las rectas de los tres ajustes, y entre dos celdas se va de una a otra; donde no hay nada que ajustar son cero.
  const last = only[0] + only[1], { a: left, b: right, f: part } = X, [turn, sat, light] = lines.map((l) => l.line), row = new Float64Array(gw * 9), any = new Uint8Array(gw);
  const fit = (l, o, c, d, f, u, v) => {
    const p = row[c + o], q = row[c + o + 1], m = row[c + o + 2], n = (p + (row[d + o] - p) * f) * u + (q + (row[d + o + 1] - q) * f) * v + m + (row[d + o + 2] - m) * f;
    return n < l.low ? l.low : n > l.high ? l.high : n;
  };
  for (let y = only[0]; y < last; y++) {
    const a = Y.a[y] * gw, b = Y.b[y] * gw, f = Y.f[y];
    any.fill(0);
    lines.forEach(({ line }, j) => line?.at.forEach((s, k) => {
      for (let x = 0, n = j * 3 + k; x < gw; x++, n += 9) { const v = s[a + x] + (s[b + x] - s[a + x]) * f; row[n] = v; if (v) any[x] = 1; }
    }));
    for (let x = 0, i = y * w * channels; x < w; x++, i += channels) {
      const c = left[x], d = right[x];
      if (!any[c] && !any[d]) continue;
      const r = px[i], g = px[i + 1], e = px[i + 2], L = 0.2126 * r + 0.7152 * g + 0.0722 * e, u = (r - L) / 255, v = (e - L) / 255, t = part[x];
      put(px, i, turn ? fit(turn, 0, c * 9, d * 9, t, u, v) : 0, sat ? fit(sat, 3, c * 9, d * 9, t, u, v) : 0, light ? fit(light, 6, c * 9, d * 9, t, u, v) : 0);
    }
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
