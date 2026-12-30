// Curva de tonos: entre 2 y 8 puntos [entrada, salida] de 0 a 255. crates/engine/src/tone_curve.rs hace lo mismo al exportar.
import { clamp } from './num.js';
import { tr } from './i18n.js';
export const MOST = 8;
const level = (v) => clamp(Math.round(v), 0, 255);

/** Valida una curva: ordenada y siempre creciente, para que no pueda invertir tonos. Null si no cambia nada. */
export function cleanCurve(input) {
  if (input === undefined || input === null) return null;
  if (!Array.isArray(input) || input.length > MOST || input.some((p) => !Array.isArray(p) || p.length !== 2 || p.some((v) => typeof v !== 'number' || !Number.isFinite(v)))) throw new Error(tr('Curva no válida'));
  const out = [];
  for (const [x, y] of input.map((p) => p.map(level)).sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (!last || x > last[0]) out.push([x, Math.max(y, last?.[1] ?? 0)]);
  }
  return out.length < 2 || (out[0][0] === 0 && out.at(-1)[0] === 255 && out.every(([x, y]) => x === y)) ? null : out;
}

/** La curva como función: pasa por los puntos sin pasarse de ellos, y es plana antes del primero y después del último. */
export function curveAt(points) {
  const n = points.length, slope = Array.from({ length: n - 1 }, (_, i) => (points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]));
  const lean = points.map((_, i) => {
    if (!i || i === n - 1) return slope[i ? n - 2 : 0];
    const a = slope[i - 1], b = slope[i];
    return a > 0 && b > 0 ? (2 * a * b) / (a + b) : 0;
  });
  return (v) => {
    if (v <= points[0][0]) return points[0][1];
    if (v >= points[n - 1][0]) return points[n - 1][1];
    let i = 0;
    while (v > points[i + 1][0]) i++;
    const [x, y] = points[i], w = points[i + 1][0] - x, t = (v - x) / w, u = 1 - t;
    return y * (1 + 2 * t) * u * u + points[i + 1][1] * t * t * (3 - 2 * t) + w * t * u * (lean[i] * u - lean[i + 1] * t);
  };
}
