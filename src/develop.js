import sharp from 'sharp';
import { applyTone, cropPixels, frameSize } from '../public/develop.js';

/** Aplica un retoque a un JPEG y devuelve una imagen sharp lista para codificar. maxSize limita el lado largo del resultado. */
export async function develop(input, edit, maxSize = Infinity) {
  const meta = await sharp(input).metadata();
  const [W, H] = (meta.orientation ?? 1) >= 5 ? [meta.height, meta.width] : [meta.width, meta.height];
  const full = cropPixels(frameSize(W, H, edit), edit?.crop);
  const scale = Math.min(1, maxSize / Math.max(full.w, full.h));
  const w = Math.max(1, Math.round(W * scale)), h = Math.max(1, Math.round(H * scale));
  const raw = (pipeline) => pipeline.toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const from = ({ data, info }) => sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });

  let image = await raw(sharp(input).rotate().resize(w, h, { fit: 'fill' }));
  if (edit?.turns) image = await raw(from(image).rotate(90 * edit.turns));
  const frame = frameSize(w, h, edit);
  if (edit?.angle) image = await raw(from(image).rotate(edit.angle, { background: '#000' }));
  const crop = cropPixels(frame, edit?.crop);
  if (edit?.angle || edit?.crop) {
    image = await raw(from(image).extract({
      left: Math.floor((image.info.width - frame.w) / 2) + crop.x, top: Math.floor((image.info.height - frame.h) / 2) + crop.y, width: crop.w, height: crop.h,
    }));
  }
  applyTone(image.data, image.info.channels, edit);
  return from(image);
}
