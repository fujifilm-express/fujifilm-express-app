// Barra de un control: se rellena desde el cero, o desde el principio si no tiene, hasta el valor.
export function trail(min, max, value) {
  const at = (v) => 100 * (v - min) / (max - min), zero = at(Math.min(max, Math.max(min, 0))), now = at(value);
  return [Math.min(zero, now), Math.max(zero, now)];
}
/** Pone el valor en un control y pinta su barra. */
export function fill(input, value = input.value) {
  input.value = value;
  const [a, b] = trail(Number(input.min), Number(input.max), Number(input.value));
  input.style.setProperty('--a', `${a}%`); input.style.setProperty('--b', `${b}%`);
}
