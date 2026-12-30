// Doble exposición: una segunda foto sobre la primera, antes de la luz, el color y el encuadre. crates/engine/src/double.rs hace lo mismo al exportar.
import { tr } from './i18n.js';
// Los modos de la exposición múltiple de la cámara y con qué mezcla del lienzo se consigue cada uno.
export const MODES = {
  additive: { label: tr('Aditiva'), blend: 'screen', most: 1 },
  bright: { label: tr('Clara'), blend: 'lighten', most: 1 },
  dark: { label: tr('Oscura'), blend: 'darken', most: 1 },
  average: { label: tr('Media'), blend: 'source-over', most: 0.5 },
};
export const MIN_SIZE = 0.2, MAX_SIZE = 5;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), round = (v, n) => Number(v.toFixed(n)) || 0;

/** Validada, o null: qué foto, modo, intensidad (0 a 100), centro respecto al de la primera, tamaño (1 la cubre), cuartos de vuelta y espejo. */
export function cleanDouble(d) {
  if (d === undefined || d === null) return null;
  if (typeof d.photo !== 'string' || !/^\w{1,64}$/.test(d.photo) || !Object.hasOwn(MODES, d.mode) || ['amount', 'x', 'y', 'size'].some((k) => typeof d[k] !== 'number' || !Number.isFinite(d[k]))) throw new Error(tr('Doble exposición no válida'));
  const turns = (((Number.isInteger(d.turns) ? d.turns : 0) % 4) + 4) % 4;
  return { photo: d.photo, mode: d.mode, amount: Math.round(clamp(d.amount, 0, 100)), x: round(clamp(d.x, -1, 1), 5), y: round(clamp(d.y, -1, 1), 5), size: round(clamp(d.size, MIN_SIZE, MAX_SIZE), 3), ...(turns && { turns }), ...(d.flip === true && { flip: true }) };
}

/** Dónde cae una segunda foto de w × h en una primera de W × H, en píxeles enteros. */
export function placeDouble(W, H, w, h, d) {
  if ((d.turns ?? 0) % 2) [w, h] = [h, w];
  const s = Math.max(W / w, H / h) * d.size, l = W / 2 + d.x * W - w * s / 2, t = H / 2 + d.y * H - h * s / 2, left = Math.round(l), top = Math.round(t);
  return { x: left, y: top, w: Math.max(1, Math.round(l + w * s) - left), h: Math.max(1, Math.round(t + h * s) - top) };
}

/** Mezcla `img`, de w × h, con lo que haya en el lienzo. */
export function drawDouble(ctx, img, w, h, d) {
  const { blend, most } = MODES[d.mode], at = placeDouble(ctx.canvas.width, ctx.canvas.height, w, h, d), turns = d.turns ?? 0;
  const [dw, dh] = turns % 2 ? [at.h, at.w] : [at.w, at.h];
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  ctx.globalCompositeOperation = blend;
  ctx.globalAlpha = d.amount / 100 * most;
  ctx.translate(at.x + at.w / 2, at.y + at.h / 2);
  ctx.rotate(turns * Math.PI / 2);
  if (d.flip) ctx.scale(-1, 1);
  ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}
