// Los controles deslizantes: su barra y escribir el valor a mano.
// La barra se rellena desde el cero, o desde el principio si no tiene, hasta el valor.
import { clamp } from './num.js';
import { make } from './dom.js';

export function trail(min, max, value) {
  const at = (v) => 100 * (v - min) / (max - min), zero = at(clamp(0, min, max)), now = at(value);
  return [Math.min(zero, now), Math.max(zero, now)];
}
/** Pone el valor en un control y pinta su barra. */
export function fill(input, value = input.value) {
  input.value = value;
  const [a, b] = trail(Number(input.min), Number(input.max), Number(input.value));
  input.style.setProperty('--a', `${a}%`); input.style.setProperty('--b', `${b}%`);
}

/** Lo escrito a mano, dentro de los límites del control. Nulo si no es un número. */
export function typed(text, min, max) {
  const v = text.trim().replace(',', '.').replace('−', '-').replace(/\s*%$/, '');
  return v !== '' && Number.isFinite(Number(v)) ? clamp(Number(v), min, max) : null;
}
/** En `root`, al pulsar el valor de un control se puede escribir otro. Intro lo pone y Escape lo deja. */
export function setupTyping(root) {
  // Al pulsar el nombre, el navegador también manda un clic al valor: solo vale si el puntero estaba en él.
  let pressed = null;
  root.addEventListener('pointerdown', (e) => { pressed = e.target; }, true);
  root.addEventListener('click', (e) => {
    const out = e.target.closest('.slider output'), range = out?.parentElement.querySelector('input[type=range]');
    if (!range || range.disabled || !out.contains(pressed)) return;
    e.preventDefault();
    const field = make('input', { className: 'typed', type: 'text', inputMode: 'decimal', value: range.value.replace('.', ','), ariaLabel: out.parentElement.querySelector('span')?.textContent ?? '' });
    let done = false;
    const close = (keep) => {
      if (done) return;
      done = true;
      const v = keep ? typed(field.value, Number(range.min), Number(range.max)) : null;
      field.remove(); out.hidden = false;
      if (v === null || v === Number(range.value)) return;
      range.value = v;
      for (const type of ['input', 'change']) range.dispatchEvent(new Event(type));
    };
    field.onblur = () => close(true);
    // Los atajos de la pantalla no son para lo que se escribe.
    field.onkeydown = (k) => { k.stopPropagation(); if (k.key === 'Enter' || k.key === 'Escape') { k.preventDefault(); close(k.key === 'Enter'); } };
    out.hidden = true;
    out.after(field);
    field.select();
  });
  // Dos clics en el valor son para escribir, no para volver a cero.
  root.addEventListener('dblclick', (e) => { if (e.target.closest('.slider')?.querySelector('.typed')) e.stopPropagation(); }, true);
}
