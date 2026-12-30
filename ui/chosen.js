// Las fotos con las que se está trabajando, a la vista en los pasos de montar y exportar.
import { button, el } from './dom.js';
import { photoCount, tr } from './i18n.js';
const MAX = 40;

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
  const pick = button('', n ? tr('Cambiar') : tr('Elegir fotos'), change);
  box.className = `carry${n ? '' : ' none'}`;
  box.replaceChildren(el('strong', '', n ? photoCount(n) : tr('Ninguna foto elegida')), ...(n ? [strip] : []), pick);
}
