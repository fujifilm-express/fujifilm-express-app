// Cuentas de los lienzos. crates/engine/src/canvas.rs hace las mismas al guardar: si cambia una, cambia la otra.
import { tr } from './i18n.js';
export const FORMATS = [
  { id: 'post', label: tr('Post vertical 4:5'), w: 1080, h: 1350 },
  { id: 'grid', label: tr('Post vertical 3:4'), w: 1080, h: 1440 },
  { id: 'square', label: tr('Cuadrado 1:1'), w: 1080, h: 1080 },
  { id: 'wide', label: tr('Horizontal 5:4'), w: 1350, h: 1080 },
  { id: 'story', label: tr('Historia o reel 9:16'), w: 1080, h: 1920 },
  // En papel, a 300 puntos por pulgada.
  { id: 'p10', label: tr('Papel 10 × 15 cm'), w: 1181, h: 1772, print: true },
  { id: 'p13', label: tr('Papel 13 × 18 cm'), w: 1535, h: 2126, print: true },
  { id: 'p20', label: tr('Papel 20 × 30 cm'), w: 2362, h: 3543, print: true },
  { id: 'a4', label: tr('Papel A4'), w: 2480, h: 3508, print: true },
  { id: 'a4h', label: tr('Papel A4 apaisado'), w: 3508, h: 2480, print: true },
];
/** Los demás formatos de redes en los que se guarda lo mismo. En papel o con otra medida, ninguno. */
export const extras = (id, also) => (FORMATS.some((f) => f.id === id && !f.print) ? FORMATS.filter((f) => !f.print && f.id !== id && also.includes(f.id)) : []);
/** Al pasar a ver otro de los formatos elegidos, el que se veía sigue elegido. */
export const swapped = (from, to, also) => (also.includes(to) ? [...also, from].filter((id) => id !== to && FORMATS.some((f) => f.id === id && !f.print)) : also);
/** Las medidas para un desplegable, por destino. */
export function formatOptions() {
  const group = (label, print) => {
    const g = Object.assign(document.createElement('optgroup'), { label });
    g.append(...FORMATS.filter((f) => !!f.print === print).map((f) => new Option(print ? f.label : `${f.label} (${f.w} × ${f.h})`, f.id)));
    return g;
  };
  return [group(tr('Redes'), false), group(tr('Imprimir'), true), new Option(tr('Otra medida…'), 'own')];
}
// Disposiciones: cuadrícula y qué ocupa cada foto en ella (columna, fila, ancho y alto).
export const LAYOUTS = [
  { id: 'one', label: tr('Una foto'), cols: 1, rows: 1, cells: [[0, 0, 1, 1]] },
  { id: 'stack2', label: tr('Dos, una encima de otra'), cols: 1, rows: 2, cells: [[0, 0, 1, 1], [0, 1, 1, 1]] },
  { id: 'side2', label: tr('Dos, una al lado de otra'), cols: 2, rows: 1, cells: [[0, 0, 1, 1], [1, 0, 1, 1]] },
  { id: 'stack3', label: tr('Tres en vertical'), cols: 1, rows: 3, cells: [[0, 0, 1, 1], [0, 1, 1, 1], [0, 2, 1, 1]] },
  { id: 'side3', label: tr('Tres en horizontal'), cols: 3, rows: 1, cells: [[0, 0, 1, 1], [1, 0, 1, 1], [2, 0, 1, 1]] },
  { id: 'top3', label: tr('Tres, la primera arriba en grande'), cols: 2, rows: 2, cells: [[0, 0, 2, 1], [0, 1, 1, 1], [1, 1, 1, 1]] },
  { id: 'left3', label: tr('Tres, la primera a la izquierda en grande'), cols: 2, rows: 2, cells: [[0, 0, 1, 2], [1, 0, 1, 1], [1, 1, 1, 1]] },
  { id: 'grid4', label: tr('Cuatro en cuadrícula'), cols: 2, rows: 2, cells: [[0, 0, 1, 1], [1, 0, 1, 1], [0, 1, 1, 1], [1, 1, 1, 1]] },
  { id: 'stack4', label: tr('Cuatro en vertical'), cols: 1, rows: 4, cells: [[0, 0, 1, 1], [0, 1, 1, 1], [0, 2, 1, 1], [0, 3, 1, 1]] },
  { id: 'top4', label: tr('Cuatro, la primera arriba en grande'), cols: 3, rows: 3, cells: [[0, 0, 3, 2], [0, 2, 1, 1], [1, 2, 1, 1], [2, 2, 1, 1]] },
  { id: 'left4', label: tr('Cuatro, la primera a la izquierda en grande'), cols: 3, rows: 3, cells: [[0, 0, 2, 3], [2, 0, 1, 1], [2, 1, 1, 1], [2, 2, 1, 1]] },
];
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

// Parte de una imagen de w × h que llena por completo un hueco, ampliada `zoom` veces.
export function cover(w, h, holeW, holeH, x = 0.5, y = 0.5, zoom = 1) {
  const s = Math.max(holeW / w, holeH / h) * zoom;
  const cw = clamp(Math.round(holeW / s), 1, w), ch = clamp(Math.round(holeH / s), 1, h);
  return [Math.round((w - cw) * x), Math.round((h - ch) * y), cw, ch];
}
// El hueco de cada foto en el lienzo.
export function cells(c) {
  const short = Math.min(c.w, c.h), layout = LAYOUTS.find((l) => l.id === (c.layout ?? 'one'));
  const m = Math.round(short * c.margin / 100), gap = Math.round(short * (c.gap ?? 0) / 100);
  return split(c.w, c.h, m, gap, layout);
}
/** Reparte w × h en una cuadrícula con margen y separación, en píxeles. */
export function split(w, h, m, gap, layout) {
  const step = (side, n) => (side - 2 * m + gap) / n; // una casilla más la separación
  const span = (at, n, s) => { const from = Math.round(at * s); return [m + from, Math.round((at + n) * s - gap) - from]; };
  return layout.cells.map(([x, y, cw, ch]) => {
    const [left, width] = span(x, cw, step(w, layout.cols)), [top, height] = span(y, ch, step(h, layout.rows));
    return [left, top, width, height];
  });
}
// Qué trozo de la foto se usa (from) y dónde va en el lienzo (to).
export function place(w, h, c, [x, y, hw, hh] = cells(c)[0]) {
  if (c.fit === 'cover') return { from: cover(w, h, hw, hh, c.x, c.y), to: [x, y, hw, hh] };
  const s = Math.min(hw / w, hh / h);
  const dw = clamp(Math.round(w * s), 1, hw), dh = clamp(Math.round(h * s), 1, hh);
  return { from: [0, 0, w, h], to: [x + Math.round((hw - dw) * c.x), y + Math.round((hh - dh) * c.y), dw, dh] };
}
// Nueva posición al arrastrar la foto dx, dy píxeles del lienzo.
export function drag(w, h, c, dx, dy, [, , hw, hh] = cells(c)[0]) {
  const s = Math[c.fit === 'cover' ? 'max' : 'min'](hw / w, hh / h);
  const move = (at, free, d) => (Math.abs(free) < 1 ? at : clamp(at + d / free, 0, 1));
  return { x: move(c.x, hw - w * s, dx), y: move(c.y, hh - h * s, dy) };
}
