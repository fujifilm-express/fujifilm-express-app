import { $, button, el } from './dom.js';
import { photoCount, tr } from './i18n.js';
import { clamp } from './num.js';
import { calendarMonths, dateTree, dayLabel, monthName } from './filter.js';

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

/** Con el ratón encima de un día se ven sus fotos, según por dónde vaya. */
function skim(cell, img, count, list, src) {
  const cover = img.src, total = count.textContent;
  cell.onpointermove = (e) => {
    if (e.pointerType !== 'mouse') return;
    const box = cell.getBoundingClientRect(), i = clamp(Math.floor((e.clientX - box.left) / box.width * list.length), 0, list.length - 1);
    img.src = src(list[i], 'thumb');
    count.textContent = `${i + 1}/${list.length}`;
  };
  cell.onpointerleave = () => { img.src = cover; count.textContent = total; };
}

/** `goTo(dia)` al elegir un día. `goMonth(mes)`, si también se puede elegir un mes entero. `at`: el día o el mes ya elegido. */
export function openCalendar(photos, src, goTo, { goMonth, at } = {}) {
  const months = calendarMonths(photos), years = dateTree(photos), parts = [], leave = (go) => () => { $('calendar').close(); go(); };
  for (const { key: year, count } of years) {
    const head = el('h2', 'year', year);
    head.append(el('span', '', photoCount(count)));
    parts.push(head);
    for (const { month, blanks, days } of months.filter((m) => m.month.startsWith(year))) {
      const box = el('section', 'month'), title = el('h3'), word = monthName(month), name = word[0].toLocaleUpperCase() + word.slice(1), n = photoCount(days.reduce((sum, d) => sum + d.photos.length, 0));
      title.append(goMonth ? button('quiet', name, leave(() => goMonth(month)), { title: tr('Ver solo este mes') }) : name, el('span', '', n));
      if (at === month) title.classList.add('at');
      const grid = el('div', 'days');
      grid.append(...tr('L M X J V S D').split(' ').map((d) => el('span', 'wd', d)), ...Array.from({ length: blanks }, () => el('span')));
      for (const { day, photos: list } of days) {
        const number = String(Number(day.slice(8)));
        if (!list.length) { grid.append(el('span', 'day-cell', number)); continue; }
        const b = button('day-cell has', '', leave(() => goTo(day))), total = el('span', '', list.length);
        const cover = list.reduce((best, p) => (p.rating > best.rating ? p : best));
        const img = Object.assign(el('img'), { loading: 'lazy', alt: '', src: src(cover, 'thumb') });
        b.setAttribute('aria-label', `${dayLabel(day)}, ${photoCount(list.length)}`);
        if (at === day) b.setAttribute('aria-current', 'date');
        b.append(img, el('strong', '', number), total);
        if (list.length > 1) skim(b, img, total, list, src);
        grid.append(b);
      }
      box.append(title, grid);
      parts.push(box);
    }
  }
  $('c-months').replaceChildren(...parts);
  if (!months.length) $('c-months').append(el('p', 'dim', tr('No hay fotos con fecha en la selección actual.')));
  $('c-years').hidden = years.length < 2;
  $('c-years').replaceChildren(...years.map(({ key }, i) => button('quiet', key, () => $('c-months').querySelectorAll('.year')[i].scrollIntoView({ block: 'start', behavior: 'smooth' }))));
  $('calendar').showModal();
  $('c-months').scrollTo(0, 0);
  $('c-months').querySelector('[aria-current],.at')?.scrollIntoView({ block: 'center' });
}
$('cal-close').onclick = () => $('calendar').close();
