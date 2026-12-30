// Barra de filtros de la galería: plegada, solo enseña los que están puestos.
import { tr } from './i18n.js';
import { dayLabel } from './filter.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const SELECTS = ['f-sim', 'f-lens', 'f-rating', 'f-edited', 'f-format', 'f-out'];

/** `extra`: filtros puestos en la barra lateral, como { text, clear }. */
export function drawActive(extra, redraw) {
  const on = SELECTS.filter((id) => $(id).value).map((id) => ({ text: $(id).selectedOptions[0].text, clear: () => { $(id).value = ''; } }));
  for (const [id, word] of [['f-from', tr('Desde el')], ['f-to', tr('Hasta el')]]) if ($(id).value) on.push({ text: `${word} ${dayLabel($(id).value)}`, clear: () => { $(id).value = ''; } });
  if ($('f-warn').checked) on.push({ text: tr('Con aviso'), clear: () => { $('f-warn').checked = false; } });
  const n = on.length;
  $('open-filters').lastChild.textContent = n || '';
  $('open-filters').setAttribute('aria-label', n ? tr`Filtros, ${n} puestos` : tr('Filtros'));
  $('active').replaceChildren(...[...extra, ...on].map((f) => {
    const c = el('span', 'chip', f.text), x = Object.assign(el('button', '', '✕'), { type: 'button', onclick: () => { f.clear(); redraw(); } });
    x.setAttribute('aria-label', tr`Quitar el filtro ${f.text}`);
    c.append(x);
    return c;
  }));
  // El botón de guardar vive aquí: buscar solo por texto también tiene que enseñarlo.
  $('active-row').hidden = !(n + extra.length) && $('save-rule').hidden;
}

/** Lo que se pliega se recuerda. */
export function setupFolding() {
  const keep = (id, button, start) => {
    const set = (open) => { $(id).hidden = !open; $(button).setAttribute('aria-expanded', open); };
    set((localStorage.getItem(`open-${id}`) ?? start) === 'yes');
    $(button).onclick = () => { const open = $(id).hidden; set(open); localStorage.setItem(`open-${id}`, open ? 'yes' : 'no'); };
  };
  keep('filters', 'open-filters', 'no');
  keep('side', 'open-side', 'yes');
  for (const d of document.querySelectorAll('#side details')) {
    d.open = (localStorage.getItem(`open-${d.id}`) ?? (d.open ? 'yes' : 'no')) === 'yes';
    d.ontoggle = () => localStorage.setItem(`open-${d.id}`, d.open ? 'yes' : 'no');
  }
}
