// Filtros puestos, a la vista sobre la galería, y lo que se pliega en la barra lateral.
import { $, button, el } from './dom.js';
import { tr } from './i18n.js';

/** `on`: lo que está puesto, como { text, clear }. */
export function drawActive(on, redraw) {
  $('active').replaceChildren(...on.map((f) => {
    const c = el('span', 'chip', f.text), x = button('', '✕', () => { f.clear(); redraw(); });
    x.setAttribute('aria-label', tr`Quitar el filtro ${f.text}`);
    c.append(x);
    return c;
  }));
  // El botón de guardar vive aquí: buscar solo por texto también tiene que enseñarlo.
  $('active-row').hidden = !on.length && $('save-rule').hidden;
}

/** Lo que se pliega se recuerda. Devuelve cómo ir al buscador, que está en la barra. */
export function setupFolding() {
  const set = (open) => { $('side').hidden = !open; $('open-side').setAttribute('aria-expanded', open); localStorage.setItem('open-side', open ? 'yes' : 'no'); };
  set(localStorage.getItem('open-side') !== 'no');
  $('open-side').onclick = () => set($('side').hidden);
  for (const d of document.querySelectorAll('#side details')) {
    d.open = (localStorage.getItem(`open-${d.id}`) ?? (d.open ? 'yes' : 'no')) === 'yes';
    d.ontoggle = () => localStorage.setItem(`open-${d.id}`, d.open ? 'yes' : 'no');
  }
  return () => { set(true); $('f-text').select(); };
}
