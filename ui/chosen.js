// Las fotos con las que se está trabajando, a la vista en los pasos de montar y exportar.
import { tr } from './i18n.js';
const MAX = 40;
const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });

/** `change` lleva a elegir otras; `seen` recibe cada foto con su proporción (ancho entre alto), ya retocada. */
export function drawChosen(box, photos, { src, change, seen }) {
  const n = photos.length, strip = el('div', 'thumbs');
  strip.append(...photos.slice(0, MAX).map((p) => {
    const img = Object.assign(new Image(), { alt: p.name, title: p.name, decoding: 'async' });
    img.onload = () => seen?.(p, img.naturalWidth / img.naturalHeight);
    img.src = src(p, 'thumb');
    return img;
  }));
  if (n > MAX) strip.append(el('span', 'dim', `+${n - MAX}`));
  const pick = Object.assign(el('button', '', n ? tr('Cambiar') : tr('Elegir fotos')), { type: 'button', onclick: change });
  box.className = `carry${n ? '' : ' none'}`;
  box.replaceChildren(el('strong', '', n ? `${n} ${n === 1 ? tr('foto') : tr('fotos')}` : tr('Ninguna foto elegida')), ...(n ? [strip] : []), pick);
}
