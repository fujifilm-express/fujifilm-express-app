// Barra de un control: se rellena desde el cero, o desde el principio si no tiene, hasta el valor.
import { clamp } from './num.js';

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
