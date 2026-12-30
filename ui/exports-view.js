// Exportadas en el móvil: los JPEG que se han guardado en el ordenador, para llevarlos a las fotos del teléfono y publicarlos.
import { locale, tr } from './i18n.js';
import { dayLabel } from './filter.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const url = (x, small) => `/export?id=${x.id}&v=${x.version}${small ? '&small=1' : ''}`;
const day = (at) => { const d = new Date(at), two = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };

export function setupExports({ api }) {
  function open(lot) {
    const many = lot.items.length > 1;
    $('s-title').textContent = many ? tr`${lot.items.length} imágenes` : lot.items[0].name;
    $('s-hint').textContent = many ? tr('Mantén pulsada cada imagen para guardarla. Súbelas en este orden.') : tr('Mantén pulsada la imagen para guardarla.');
    $('s-images').replaceChildren(...lot.items.map((x, n) => {
      const box = el('figure'), img = Object.assign(new Image(), { src: url(x), alt: x.name, loading: 'lazy' });
      img.onerror = () => box.replaceChildren(el('p', 'warn', tr`${x.name}: ya no está en su carpeta`));
      box.append(img, Object.assign(el('a', 'main', many ? tr`Descargar ${n + 1} de ${lot.items.length}` : tr('Descargar JPEG')), { href: url(x), download: x.name }));
      return box;
    }));
    $('sent').showModal();
    $('sent').scrollTop = 0;
  }
  function draw(lots) {
    const cells = [];
    let last;
    for (const lot of lots) {
      const d = day(lot.at), first = lot.items[0], b = el('button', 'cell');
      if (d !== last) { cells.push(el('h2', 'day', dayLabel(d))); last = d; }
      b.setAttribute('aria-label', `${first.name}, ${new Date(lot.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}${lot.items.length > 1 ? tr`, ${lot.items.length} imágenes` : ''}`);
      b.append(Object.assign(new Image(), { loading: 'lazy', alt: '', src: url(first, true) }));
      if (lot.items.length > 1) b.append(el('b', '', String(lot.items.length)));
      b.onclick = () => open(lot);
      cells.push(b);
    }
    $('s-grid').replaceChildren(...(cells.length ? cells : [el('p', 'empty', tr('Aquí sale lo que exportes en el ordenador, listo para publicar.'))]));
  }
  $('s-close').onclick = () => $('sent').close();
  $('sent').onclose = () => $('s-images').replaceChildren(); // a tamaño completo ocupan mucha memoria
  return { load: async () => draw(await api('/api/exports')) };
}
