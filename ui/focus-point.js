// Dónde enfocó la cámara, para ampliar justo ahí: el punto viene en los datos de la foto y se lleva a como se ve con su retoque.
// Con enfoque por zona solo apunta el centro de la zona: dentro de ella se busca lo más nítido.
import { make } from './dom.js';
import { lumaOf } from './detail.js';
import { cropPixels, frameSize } from './develop.js';
import { placing } from './masks.js';
import { clamp } from './num.js';

/** El punto de enfoque (0 a 1) en la foto retocada y la zona en la que buscar, o nulo si el recorte lo deja fuera. `at` es el de la foto de la cámara, que mide `w` × `h`; `zone`, el ancho y el alto de la zona. */
export function seenAt({ at, w, h, zone }, edit) {
  const e = edit ?? {}, frame = frameSize(w, h, e), crop = cropPixels(frame, e.crop), { toView } = placing({ w, h }, (e.turns ?? 0) * 90 + (e.angle ?? 0), frame, crop);
  const seen = (x, y) => { const [u, v] = toView(x * w, y * h); return [u / crop.w, v / crop.h]; }, point = seen(...at), inside = (v) => clamp(v, 0, 1);
  if (!zone) return point.every((v) => v >= 0 && v <= 1) ? { at: point } : null;
  const ends = [-0.5, 0.5].flatMap((a) => [-0.5, 0.5].map((b) => seen(at[0] + a * zone[0], at[1] + b * zone[1]))), [xs, ys] = [0, 1].map((i) => ends.map((p) => p[i]));
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(inside);
  return box[2] > box[0] && box[3] > box[1] ? { at: point.map(inside), box } : null;
}
const PARTS = 8;
/** Lo más nítido de una imagen en gris, de 0 a 1: donde más cambia la luz de un punto al siguiente, mirando también alrededor. Nulo si no hay nada con detalle. */
export function sharpest(luma, w, h) {
  const sum = new Float64Array(PARTS * PARTS);
  for (let y = 1; y < h - 1; y++) for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
    const d = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - w] - luma[i + w];
    sum[(y * PARTS / h | 0) * PARTS + (x * PARTS / w | 0)] += d * d;
  }
  let best = 0, at = null;
  for (let y = 0; y < PARTS; y++) for (let x = 0; x < PARTS; x++) {
    let v = 0;
    for (let b = Math.max(0, y - 1); b <= Math.min(PARTS - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(PARTS - 1, x + 1); a++) v += sum[b * PARTS + a] * (a === x && b === y ? 2 : 1);
    if (v > best) { best = v; at = [(x + 0.5) / PARTS, (y + 0.5) / PARTS]; }
  }
  return at;
}
/** El punto de una foto ya cargada. */
function pointIn(img, { at, box }) {
  if (!box) return at;
  const [W, H] = [img.naturalWidth, img.naturalHeight], [x, y] = [Math.floor(box[0] * W), Math.floor(box[1] * H)], w = Math.ceil(box[2] * W) - x, h = Math.ceil(box[3] * H) - y;
  const ctx = make('canvas', { width: w, height: h }).getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, -x, -y);
  const best = sharpest(lumaOf(ctx.getImageData(0, 0, w, h).data, 4), w, h);
  return best ? [(x + best[0] * w) / W, (y + best[1] * h) / H] : at;
}
/** El punto de una foto cargada en `img`, que lleva el retoque `edit`, y lo que mide la de la cámara. Lo pide una vez por foto. Lo que vuelve de un editor puede venir recortado: ahí el punto no vale. Si no se sabe, nulo, y se amplía el centro. */
export function setupFocusPoint(api) {
  const known = new Map();
  return async (p, img, edit = p.edit) => {
    if (p.kind === 'edited') return null;
    if (!known.has(p.id)) known.set(p.id, api(`/api/focus?photo=${encodeURIComponent(p.id)}`).catch(() => { known.delete(p.id); return null; }));
    const found = await known.get(p.id), seen = found?.at ? seenAt(found, edit) : null, at = seen && pointIn(img, seen);
    return at && { at, w: found.w, h: found.h };
  };
}
