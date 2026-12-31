// El tamaño de las miniaturas de la Biblioteca. Se recuerda aparte para las pantallas muy anchas, como el de los paneles.
import { fill } from './sliders.js';
import { slot, within } from './split.js';

const NOTCH = 50; // lo que gira la rueda en cada paso; un panel táctil lo manda a trocitos
/** Ancho de tarjeta con el que caben `n` columnas. */
export const widthFor = (n, room, gap) => Math.floor((room - gap * (n - 1)) / n);

/** `grid`: la galería. `input`: el control. `changed` se llama con cada tamaño nuevo. */
export function setupCardSize({ grid, input, changed }) {
  const min = Number(input.min), max = Number(input.max), key = () => slot('card', innerWidth);
  let waiting = 0, turn = 0, rolled = 0;
  const now = () => parseFloat(getComputedStyle(grid).getPropertyValue('--card'));
  /** Cambia el tamaño sin que se vaya de la vista lo que se estaba mirando. */
  function apply(n) {
    const top = grid.getBoundingClientRect().top, seen = grid.scrollTop && [...grid.children].find((c) => c.getBoundingClientRect().bottom > top);
    const was = seen ? seen.getBoundingClientRect().top : 0;
    grid.style.overflowAnchor = 'none'; // el navegador también lo intenta, y se sumarían
    if (n) grid.style.setProperty('--card', `${n}px`); else grid.style.removeProperty('--card');
    if (seen) grid.scrollTop += seen.getBoundingClientRect().top - was;
    grid.style.overflowAnchor = '';
    fill(input, now());
    changed();
  }
  const set = (n) => {
    turn = within(n, min, max);
    localStorage.setItem(key(), turn);
    waiting ||= requestAnimationFrame(() => { waiting = 0; apply(turn); });
  };
  /** Una columna menos, y las fotos más grandes, o una más. Así cada paso se nota. */
  function step(way) {
    if (waiting) return;
    const css = getComputedStyle(grid), room = grid.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    set(widthFor(Math.max(1, css.gridTemplateColumns.split(' ').length - way), room, parseFloat(css.columnGap)));
  }
  const restore = () => apply(Number(localStorage.getItem(key())) || 0);
  input.oninput = () => set(Number(input.value));
  input.onchange = () => input.blur(); // las teclas vuelven a ser de las fotos
  input.ondblclick = () => { localStorage.removeItem(key()); restore(); };
  grid.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    rolled += e.deltaY;
    if (Math.abs(rolled) < NOTCH) return;
    step(-Math.sign(rolled));
    rolled = 0;
  }, { passive: false });
  let at = key();
  addEventListener('resize', () => { if (at !== key()) { at = key(); restore(); } else changed(); });
  restore();
  return { step };
}
