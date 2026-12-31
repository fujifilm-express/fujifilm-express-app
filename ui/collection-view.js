import { $, button, el } from './dom.js';
import { locale, photoCount, tr } from './i18n.js';
import { calendarMonths, dayLabel } from './filter.js';

/** Fila de la barra lateral: un nombre y cuántas fotos tiene. `key` la distingue para devolverle el foco. */
export function sideRow(r) {
  const b = button('recipe', '', r.onclick);
  b.setAttribute('aria-pressed', r.active);
  if (r.key) b.dataset.key = r.key;
  b.append(el('span', 'label', r.name));
  if (r.auto) b.append(el('span', 'auto', 'auto'));
  b.append(el('span', '', r.count));
  return b;
}

/** Filas de la barra lateral para álbumes, etiquetas o filtros. */
export function sideList(target, rows, empty) {
  target.replaceChildren(...rows.map(sideRow));
  if (!rows.length) target.append(el('p', 'dim', empty));
}

/** Etiquetas o álbumes de una foto, cada uno con su botón de quitar. */
export function chips(target, names, what, remove) {
  target.replaceChildren(...names.map((n) => {
    const c = el('span', 'chip', n);
    const x = button('', '✕', () => remove(n));
    x.setAttribute('aria-label', tr`Quitar ${what} ${n}`);
    c.append(x);
    return c;
  }));
}

export function openCalendar(photos, src, goTo) {
  const months = calendarMonths(photos);
  $('c-months').replaceChildren(...months.map(({ month, blanks, days }) => {
    const box = el('section', 'month');
    const title = new Date(`${month}-01T12:00`).toLocaleDateString(locale, { month: 'long', year: 'numeric' });
    box.append(el('h3', '', `${title} · ${photoCount(days.reduce((n, d) => n + d.photos.length, 0))}`));
    const grid = el('div', 'days');
    grid.append(...tr('L M X J V S D').split(' ').map((d) => el('span', 'wd', d)), ...Array.from({ length: blanks }, () => el('span')));
    for (const { day, photos: list } of days) {
      const number = String(Number(day.slice(8)));
      if (!list.length) { grid.append(el('span', 'day-cell', number)); continue; }
      const b = button('day-cell has', '', () => { $('calendar').close(); goTo(day); });
      const cover = list.reduce((best, p) => (p.rating > best.rating ? p : best));
      const img = Object.assign(el('img'), { loading: 'lazy', alt: '', src: src(cover, 'thumb') });
      b.setAttribute('aria-label', `${dayLabel(day)}, ${photoCount(list.length)}`);
      b.append(img, el('strong', '', number), el('span', '', list.length));
      grid.append(b);
    }
    box.append(grid);
    return box;
  }));
  if (!months.length) $('c-months').append(el('p', 'dim', tr('No hay fotos con fecha en la selección actual.')));
  $('calendar').showModal();
}
$('cal-close').onclick = () => $('calendar').close();
