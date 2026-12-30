// Corrector: tapa una mancha con un trozo vecino, llevado al color de su borde. crates/engine/src/heal.rs hace lo mismo al exportar.
import { tr } from './i18n.js';
export const MAX_SPOTS = 100, MIN_R = 0.002, MAX_R = 0.08;
const RIM = Array.from({ length: 32 }, (_, i) => [Math.cos(i * Math.PI / 16), Math.sin(i * Math.PI / 16)]);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), round = (v) => Number(v.toFixed(5));

/** Manchas validadas: centro, radio (en partes del lado largo) y centro del trozo que la tapa. */
export function cleanSpots(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > MAX_SPOTS) throw new Error(tr('Corrección no válida'));
  return input.map((s) => {
    if (['x', 'y', 'r', 'fx', 'fy'].some((k) => typeof s?.[k] !== 'number' || !Number.isFinite(s[k]))) throw new Error(tr('Corrección no válida'));
    return { ...Object.fromEntries(['x', 'y', 'fx', 'fy'].map((k) => [k, round(clamp(s[k], 0, 1))])), r: round(clamp(s.r, MIN_R, MAX_R)) };
  });
}

/** Media de un cuadrado de lado 2·half + 1. Fuera de la foto se repite el borde. */
function average(px, ch, w, h, x, y, half) {
  const sum = [0, 0, 0], n = (2 * half + 1) ** 2;
  for (let j = -half; j <= half; j++) for (let i = -half; i <= half; i++) {
    const o = (clamp(y + j, 0, h - 1) * w + clamp(x + i, 0, w - 1)) * ch;
    sum[0] += px[o]; sum[1] += px[o + 1]; sum[2] += px[o + 2];
  }
  return sum.map((v) => v / n);
}
/** Lo que hay que sumar al trozo para que su borde coincida con el de la mancha, en 32 puntos. */
function edges(px, ch, w, h, cx, cy, r, dx, dy) {
  const half = Math.min(8, Math.floor(r * 0.12 + 0.5));
  return RIM.map(([c, s]) => {
    const x = Math.floor(cx + c * r), y = Math.floor(cy + s * r), a = average(px, ch, w, h, x, y, half), b = average(px, ch, w, h, x + dx, y + dy, half);
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  });
}
/** Tapa las manchas una tras otra, en el mismo búfer. */
export function heal(px, ch, w, h, spots) {
  const long = Math.max(w, h);
  for (const s of spots ?? []) {
    const cx = s.x * w, cy = s.y * h, r = Math.max(1.5, s.r * long), dx = Math.floor((s.fx - s.x) * w + 0.5), dy = Math.floor((s.fy - s.y) * h + 0.5);
    const rim = edges(px, ch, w, h, cx, cy, r, dx, dy);
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.floor(cx + r)), y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.floor(cy + r));
    const out = []; // se calcula entero antes de escribir: el trozo puede pisar la mancha
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const ux = (x + 0.5 - cx) / r, uy = (y + 0.5 - cy) / r, d = Math.sqrt(ux * ux + uy * uy);
      if (d >= 1) continue;
      let sum = 0, a = 0, b = 0, c = 0;
      for (let i = 0; i < 32; i++) {
        const ex = ux - RIM[i][0], ey = uy - RIM[i][1], k = 1 / (ex * ex + ey * ey + 1e-4), t = rim[i];
        sum += k; a += k * t[0]; b += k * t[1]; c += k * t[2];
      }
      const o = (y * w + x) * ch, from = (clamp(y + dy, 0, h - 1) * w + clamp(x + dx, 0, w - 1)) * ch, t = Math.min(1, (1 - d) / 0.2), mix = t * t * (3 - 2 * t);
      const put = (n, add) => Math.floor(clamp(px[o + n] + (px[from + n] + add / sum - px[o + n]) * mix, 0, 255) + 0.5);
      out.push(o, put(0, a), put(1, b), put(2, c));
    }
    for (let i = 0; i < out.length; i += 4) { px[out[i]] = out[i + 1]; px[out[i] + 1] = out[i + 2]; px[out[i] + 2] = out[i + 3]; }
  }
}

/** Busca cerca el trozo que mejor tapa una mancha: el borde casa y la textura se parece. Devuelve su centro (0 a 1). */
export function findSource(px, ch, w, h, { x, y, r }, others = []) {
  const long = Math.max(w, h), cx = x * w, cy = y * h, R = Math.max(1.5, r * long), half = Math.min(8, Math.floor(R * 0.12 + 0.5));
  const luma = (X, Y) => { const o = (clamp(Math.floor(Y), 0, h - 1) * w + clamp(Math.floor(X), 0, w - 1)) * ch; return 0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]; };
  const spread = (list) => { const m = list.reduce((a, b) => a + b, 0) / list.length; return Math.sqrt(list.reduce((a, b) => a + (b - m) ** 2, 0) / list.length); };
  const around = spread(RIM.flatMap(([c, s]) => [1.05, 1.25].map((k) => luma(cx + c * R * k, cy + s * R * k))));
  let best = null;
  for (const far of [2.2, 3, 4.5]) for (let n = 0; n < 16; n++) {
    const a = (n + (far === 3 ? 0.5 : 0)) * Math.PI / 8, sx = cx + Math.cos(a) * R * far, sy = cy + Math.sin(a) * R * far;
    if (sx < R + half || sy < R + half || sx > w - R - half || sy > h - R - half) continue;
    if (others.some((o) => Math.hypot(o.x * w - sx, o.y * h - sy) < (o.r * long + R))) continue;
    const rim = edges(px, ch, w, h, cx, cy, R, Math.round(sx - cx), Math.round(sy - cy)), inside = RIM.flatMap(([c, s]) => [0.25, 0.55, 0.85].map((k) => luma(sx + c * R * k, sy + s * R * k)));
    const cost = [0, 1, 2].reduce((t, c) => t + spread(rim.map((v) => v[c])), 0) + Math.abs(spread(inside) - around) * 1.5 + far * 0.3;
    if (!best || cost < best.cost) best = { cost, fx: sx / w, fy: sy / h };
  }
  // Sin sitio alrededor, hacia el centro de la foto.
  if (!best) { const d = Math.hypot(w / 2 - cx, h / 2 - cy) || 1; best = { fx: clamp(x + (w / 2 - cx) / d * 2.2 * R / w, 0, 1), fy: clamp(y + ((h / 2 - cy) / d || 1) * 2.2 * R / h, 0, 1) }; }
  return { fx: round(best.fx), fy: round(best.fy) };
}
