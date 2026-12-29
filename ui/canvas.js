// Cuentas de los lienzos. crates/engine/src/canvas.rs hace las mismas al guardar: si cambia una, cambia la otra.
export const FORMATS = [
  { id: 'post', label: 'Post vertical 4:5', w: 1080, h: 1350 },
  { id: 'grid', label: 'Post vertical 3:4', w: 1080, h: 1440 },
  { id: 'square', label: 'Cuadrado 1:1', w: 1080, h: 1080 },
  { id: 'wide', label: 'Horizontal 5:4', w: 1350, h: 1080 },
  { id: 'story', label: 'Historia o reel 9:16', w: 1080, h: 1920 },
];
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

// Parte de una imagen de w × h que llena por completo un hueco.
export function cover(w, h, holeW, holeH, x = 0.5, y = 0.5) {
  const s = Math.max(holeW / w, holeH / h);
  const cw = clamp(Math.round(holeW / s), 1, w), ch = clamp(Math.round(holeH / s), 1, h);
  return [Math.round((w - cw) * x), Math.round((h - ch) * y), cw, ch];
}
// Qué trozo de la foto se usa (from) y dónde va en el lienzo (to).
export function place(w, h, c) {
  const m = Math.round(Math.min(c.w, c.h) * c.margin / 100);
  const hw = c.w - 2 * m, hh = c.h - 2 * m;
  if (c.fit === 'cover') return { from: cover(w, h, hw, hh, c.x, c.y), to: [m, m, hw, hh] };
  const s = Math.min(hw / w, hh / h);
  const dw = clamp(Math.round(w * s), 1, hw), dh = clamp(Math.round(h * s), 1, hh);
  return { from: [0, 0, w, h], to: [m + Math.round((hw - dw) * c.x), m + Math.round((hh - dh) * c.y), dw, dh] };
}
// Nueva posición al arrastrar la foto dx, dy píxeles del lienzo.
export function drag(w, h, c, dx, dy) {
  const m = Math.round(Math.min(c.w, c.h) * c.margin / 100);
  const hw = c.w - 2 * m, hh = c.h - 2 * m;
  const s = Math[c.fit === 'cover' ? 'max' : 'min'](hw / w, hh / h);
  const move = (at, free, d) => (Math.abs(free) < 1 ? at : clamp(at + d / free, 0, 1));
  return { x: move(c.x, hw - w * s, dx), y: move(c.y, hh - h * s, dy) };
}
