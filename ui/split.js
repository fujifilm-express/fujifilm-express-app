// Bordes que se arrastran para dar más o menos sitio a un panel. Cada tamaño se recuerda aparte para las pantallas muy anchas,
// así un portátil conectado a una de ellas no pierde el suyo.
import { make } from './dom.js';
import { clamp } from './num.js';
import { tr } from './i18n.js';

const WIDE = 2200; // px: de aquí en adelante, pantalla muy ancha
export const slot = (name, width) => `size-${name}${width >= WIDE ? '-wide' : ''}`;
export const within = (n, min, max) => Math.round(clamp(n, min, max));

/**
 * `edge`: el lado de `box` por el que se arrastra. El tamaño va en la variable `css` de `owner`; sin ella, el CSS pone el suyo.
 * `name` y `css` pueden ser funciones cuando el panel tiene dos formas. `measure`: qué se mide, si no es el panel entero.
 */
export function split(box, { name, css, owner = document.documentElement, edge, min, max, measure = () => box }) {
  const flat = edge === 'top', read = (v) => (typeof v === 'function' ? v() : v);
  const bar = make('div', { className: `split ${flat ? 'y' : 'x'}`, tabIndex: 0, title: tr('Arrastra para cambiar el tamaño. Doble clic: el de siempre') });
  bar.dataset.edge = edge;
  bar.setAttribute('role', 'separator');
  bar.setAttribute('aria-orientation', flat ? 'horizontal' : 'vertical');
  bar.setAttribute('aria-label', flat ? tr('Alto del panel') : tr('Ancho del panel'));
  if (edge === 'right') box.after(bar); else box.before(bar);
  const size = () => measure()?.[flat ? 'offsetHeight' : 'offsetWidth'];
  const most = () => (flat ? innerHeight : innerWidth) * max;
  let waiting = 0;
  const set = (n) => {
    if (n) owner.style.setProperty(read(css), `${n}px`); else owner.style.removeProperty(read(css));
    // Las pantallas que encajan la foto a mano ya escuchan este aviso.
    if (!waiting) waiting = requestAnimationFrame(() => { waiting = 0; dispatchEvent(new CustomEvent('resize')); });
  };
  const keep = (n) => { const k = slot(read(name), innerWidth); if (n) localStorage.setItem(k, n); else localStorage.removeItem(k); set(n); };
  const restore = () => { const n = Number(localStorage.getItem(slot(read(name), innerWidth))); if (n) owner.style.setProperty(read(css), `${n}px`); else owner.style.removeProperty(read(css)); };
  bar.onpointerdown = (e) => {
    const from = flat ? e.clientY : e.clientX, start = size();
    if (e.button || !start) return;
    let now = 0;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('on');
    bar.onpointermove = (m) => {
      const d = (flat ? m.clientY : m.clientX) - from;
      now = within(start + (edge === 'right' ? d : -d), min, most());
      set(now);
    };
    bar.onpointerup = bar.onpointercancel = () => {
      bar.onpointermove = bar.onpointerup = bar.onpointercancel = null;
      bar.classList.remove('on');
      if (now) keep(now);
    };
  };
  bar.ondblclick = () => keep(0);
  bar.onkeydown = (e) => {
    const step = { ArrowLeft: flat ? 0 : -16, ArrowRight: flat ? 0 : 16, ArrowUp: flat ? -16 : 0, ArrowDown: flat ? 16 : 0 }[e.key];
    if (e.key === 'Home') keep(0);
    else if (step && size()) keep(within(size() + (edge === 'right' ? step : -step), min, most()));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  let wide = innerWidth >= WIDE;
  addEventListener('resize', () => { if (wide !== innerWidth >= WIDE) { wide = !wide; restore(); } });
  restore();
  return { restore };
}
