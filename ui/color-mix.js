// Ajuste por color: tono, saturación y luz de cada familia. crates/engine/src/mix.rs hace las mismas cuentas al exportar.
import { clamp } from './num.js';
import { tr } from './i18n.js';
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
/** Aplica el ajuste a píxeles de `channels` bytes, en un Uint8Array. Los grises no cambian y los colores apagados, poco. */
export function applyMix(px, channels, mix) {
  const [turn, sat, light] = curves(mix);
  for (let i = 0; i < px.length; i += channels) {
    let r = px[i], g = px[i + 1], b = px[i + 2];
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b, mn = r < g ? (r < b ? r : b) : g < b ? g : b, c = mx - mn;
    if (c < 2) continue;
    let h = mx === r ? (g - b) / c : mx === g ? (b - r) / c + 2 : (r - g) / c + 4;
    if (h < 0) h += 6;
    const n = Math.min(STEPS - 1, h * 256 | 0), T = turn[n], S = sat[n], G = light[n];
    if (!T && !S && !G) continue;
    const k = Math.min(1, 4 * c / mx) * Math.min(1, c / 16);
    const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (T) {
      h += T * k; if (h < 0) h += 6; else if (h >= 6) h -= 6;
      const j = h | 0, f = h - j, up = mn + c * f, down = mx - c * f;
      if (j === 0) { r = mx; g = up; b = mn; } else if (j === 1) { r = down; g = mx; b = mn; } else if (j === 2) { r = mn; g = mx; b = up; }
      else if (j === 3) { r = mn; g = down; b = mx; } else if (j === 4) { r = up; g = mn; b = mx; } else { r = mx; g = mn; b = down; }
      const d = L - (0.2126 * r + 0.7152 * g + 0.0722 * b); // girar el tono no debe cambiar la luz
      r += d; g += d; b += d;
    }
    const s = 1 + S * k, m = 1 + G * k;
    r = (L + (r - L) * s) * m + 0.5; g = (L + (g - L) * s) * m + 0.5; b = (L + (b - L) * s) * m + 0.5;
    px[i] = r < 0 ? 0 : r > 255 ? 255 : r | 0; px[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0; px[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b | 0;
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
