// Texto de los layouts: fuentes, medidas y sus controles. crates/engine/src/text.rs lo dibuja igual al exportar.
import { tr } from './i18n.js';
import { frame } from './layout.js';
import { iconButton } from './icons.js';

export const LINE = 1.15; // alto de línea, en partes del tamaño de letra; también en text.rs y layout.css
export const FONTS = [['modern', tr('Moderna')], ['heavy', tr('Gruesa')], ['poster', tr('Cartel')], ['serif', tr('Elegante')], ['typewriter', tr('Máquina de escribir')], ['hand', tr('A mano')]];
const SMALL = 12, WORD = tr('Texto');
// Lo que tienen todas las fuentes. Con otra cosa, como un emoji, el JPEG no saldría como la vista previa.
const OTHER = /[^\n\u0020-\u007e\u00a0-\u00ac\u00ae-\u0107\u010a-\u011b\u011e-\u0123\u0128-\u0131\u0136-\u0137\u0139-\u0148\u014c-\u015b\u015e-\u0165\u0168-\u017e–—‘’‚“”„•…€™]/gu;

/** El texto que se puede dibujar y si se ha quitado algo. */
export function clean(s) {
  const all = s.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' '), text = all.replace(OTHER, '');
  return { text, lost: text !== all };
}
export const family = (font) => `"Layout ${font}"`;
let ready = null, pen = null;
/** Las fuentes tienen que estar cargadas antes de medir. */
export const loadFonts = () => (ready ??= Promise.all(FONTS.map(async ([f]) => {
  if (!(await document.fonts.load(`20px ${family(f)}`)).length) throw new Error(tr('No puedo cargar las fuentes'));
})).catch((e) => { ready = null; throw e; }));

/** Ajusta la caja a su texto. Crece desde el lado al que está alineado y, con `middle`, también desde el centro en vertical. */
export function fitText(i, middle = false) {
  pen ??= document.createElement('canvas').getContext('2d');
  pen.font = `1000px ${family(i.font)}`;
  const lines = i.text.split('\n'), w = Math.max(8, Math.ceil(Math.max(i.size * 0.5, ...lines.map((l) => pen.measureText(l).width * i.size / 1000)))), h = Math.max(8, Math.ceil(lines.length * LINE * i.size));
  const at = { left: 0, center: 0.5, right: 1 }[i.align];
  return Object.assign(i, { x: Math.round(i.x + (i.w - w) * at), y: Math.round(i.y + (middle ? (i.h - h) / 2 : 0)), w, h });
}
const light = (hex) => { const [r, g, b] = [1, 3, 5].map((n) => parseInt(hex.slice(n, n + 2), 16)); return r * 0.3 + g * 0.59 + b * 0.11 > 140; };
/** Sombra como la de text.rs: 0,04 hacia abajo y sigma 0,12, que en CSS es la mitad del difuminado. */
export const shadow = (i, scale = 1) => (i.shadow ? `0 ${0.04 * i.size * scale}px ${0.24 * i.size * scale}px rgba(${light(i.color) ? '0,0,0' : '255,255,255'},.6)` : 'none');
/** Un texto nuevo en el centro de la página. Sigue el estilo del último que haya. */
export function newText(doc, page) {
  const x = (page + 0.5) * doc.w, y = doc.h / 2, like = doc.items.findLast((i) => i.text != null);
  const photo = doc.items.some((i) => i.photo && x >= i.x && x < i.x + i.w && y >= i.y && y < i.y + i.h);
  const { font, align } = like ?? { font: 'modern', align: 'center' };
  const i = { ...frame(x, y, 0, 0), text: WORD, font, size: Math.round(doc.w * 0.09), align: 'center', color: photo || !light(doc.background) ? '#ffffff' : '#000000', ...(photo && { shadow: true }) };
  return Object.assign(fitText(i, true), { align });
}

/** Controles del texto elegido. `edit(fn, done)` cambia el texto y redibuja; con `done`, además se guarda. */
export function setupText(box, { item, edit, say }) {
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
  const words = Object.assign(el('textarea'), { id: 't-words', rows: 3, maxLength: 500, spellcheck: false });
  words.setAttribute('aria-label', tr('Texto'));
  const fonts = el('div', 'fonts');
  for (const [id, name] of FONTS) {
    const b = Object.assign(el('button', '', 'Aa'), { type: 'button', title: name, onclick: () => edit((i) => fitText(Object.assign(i, { font: id })), true) });
    b.dataset.font = id;
    b.style.fontFamily = family(id);
    b.setAttribute('aria-label', name);
    fonts.append(b);
  }
  const size = Object.assign(el('input'), { id: 't-size', type: 'range', min: 1.5, max: 45, step: 0.1 }), shown = el('output'), label = el('label', 'slider', tr('Tamaño '));
  label.append(shown, size);
  const row = el('div', 'row keys'), color = Object.assign(el('input'), { id: 't-color', type: 'color' });
  color.setAttribute('aria-label', tr('Color del texto'));
  const plain = [['#ffffff', tr('Texto blanco')], ['#000000', tr('Texto negro')]].map(([c, name]) => {
    const b = Object.assign(el('button', 'swatch'), { type: 'button', title: name, onclick: () => edit((i) => { i.color = c; }, true) });
    b.style.background = c;
    b.setAttribute('aria-label', name);
    return b;
  });
  const sides = [['left', tr('A la izquierda')], ['center', tr('Centrado')], ['right', tr('A la derecha')]].map(([a, name]) => iconButton(`align-${a}`, name, () => edit((i) => { i.align = a; }, true)));
  row.append(...sides, ...plain, color);
  const under = Object.assign(el('input'), { id: 't-shadow', type: 'checkbox', onchange: () => edit((i) => { if (under.checked) i.shadow = true; else delete i.shadow; }, true) }), check = el('label', 'check');
  check.append(under, tr(' Sombra'));
  box.append(words, fonts, label, row, check);

  let typing, unit = 1080;
  words.oninput = (e) => {
    if (e.isComposing) return;
    const { text, lost } = clean(words.value);
    if (lost) { const at = words.selectionStart - (words.value.length - text.length); words.value = text; words.setSelectionRange(at, at); say(tr('Las fuentes no tienen ese carácter.')); }
    edit((i) => fitText(Object.assign(i, { text })));
    clearTimeout(typing);
    typing = setTimeout(() => edit(() => {}, true), 700);
  };
  words.addEventListener('compositionend', () => words.dispatchEvent(new InputEvent('input')));
  words.onchange = () => edit(() => {}, true);
  size.oninput = () => edit((i) => fitText(Object.assign(i, { size: Math.max(SMALL, Math.round(unit * Number(size.value) / 10) / 10) }), true));
  color.oninput = () => edit((i) => { i.color = color.value; });
  size.onchange = color.onchange = () => edit(() => {}, true);
  return {
    draw(doc) {
      const i = item();
      box.hidden = i?.text == null;
      if (box.hidden) return;
      unit = doc.w;
      if (words.value !== i.text) words.value = i.text;
      size.value = i.size / doc.w * 100;
      shown.textContent = Math.round(i.size);
      color.value = i.color;
      under.checked = !!i.shadow;
      for (const b of fonts.children) b.setAttribute('aria-pressed', b.dataset.font === i.font);
      sides.forEach((b, n) => b.setAttribute('aria-pressed', ['left', 'center', 'right'][n] === i.align));
    },
    focus() { words.focus(); words.select(); },
  };
}
