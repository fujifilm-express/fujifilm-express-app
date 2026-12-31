// A qué tonos afecta una capa: una barra de sombras a luces con cuatro puntos. Entre los dos de arriba el efecto es entero;
// los de abajo dicen dónde se acaba del todo.
import { clamp } from './num.js';
import { $, button, follow, make, svg } from './dom.js';
import { tr } from './i18n.js';
export const WHOLE = [0, 0, 255, 255];
const SOFT = 50; // lo que tarda en apagarse un lado que estaba abierto del todo
/** Los tres de siempre. Las capas de versiones anteriores los guardan por su nombre. */
export const RANGES = { darks: [0, 0, 51, 140], mids: [51, 110, 145, 204], lights: [115, 204, 255, 255] };
const NAMES = { darks: tr('Sombras'), mids: tr('Medios'), lights: tr('Luces') };
const NEAR = 18; // lo que se abre a cada lado de un tono tomado de la foto
const same = (a, b) => a.every((v, i) => v === b[i]);
export const pointsOf = (range) => (Array.isArray(range) ? range : RANGES[range] ?? WHOLE);

/** Mueve un punto (0 a 3, de izquierda a derecha) o el rango entero (null) `by` tonos. Los de arriba se llevan al suyo de abajo. */
export function slide(r, n, by) {
  if (n === 0) return [clamp(r[0] + by, 0, r[1]), r[1], r[2], r[3]];
  if (n === 3) return [r[0], r[1], r[2], clamp(r[3] + by, r[2], 255)];
  const d = n === null ? clamp(by, -r[1], 255 - r[2]) : by;
  const low = n === 2 ? r[1] : clamp(r[1] + d, 0, n === 1 ? r[2] : 255), high = n === 1 ? r[2] : clamp(r[2] + d, n === 2 ? r[1] : 0, 255);
  const left = r[1] === 0 ? SOFT : r[1] - r[0], right = r[2] === 255 ? SOFT : r[3] - r[2];
  return [n === 2 ? r[0] : Math.max(0, low - left), low, high, n === 1 ? r[3] : Math.min(255, high + right)];
}

/** El rango que abarca unos tonos tomados de la foto, del más oscuro al más claro. Cerca de un extremo, llega hasta él. */
export function around(dark, light) {
  const low = dark - NEAR <= NEAR ? 0 : dark - NEAR, high = light + NEAR >= 255 - NEAR ? 255 : light + NEAR;
  return [low ? Math.max(0, low - SOFT) : 0, low, high, high < 255 ? Math.min(255, high + SOFT) : 255].map(Math.round);
}

/** `layer` es la capa elegida; `change` la repinta y la enseña en rojo; `settle` apunta el cambio para deshacer. */
export function setupToneRange({ layer, change, settle }) {
  const box = $('r-tones'), shape = svg('path', ''), drawing = svg('svg', '', { viewBox: '0 0 255 1', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  drawing.append(shape); box.append(drawing);
  const LABELS = [tr('Donde empieza'), tr('Donde es entero, por abajo'), tr('Donde es entero, por arriba'), tr('Donde acaba')];
  const knobs = LABELS.map((label, n) => {
    const i = make('i', { className: n % 3 ? 'top' : '', tabIndex: 0, role: 'slider', ariaLabel: label, ariaValueMin: '0', ariaValueMax: '100' });
    i.dataset.n = n;
    i.onkeydown = (e) => {
      const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (!d) return;
      e.preventDefault(); e.stopPropagation();
      put(slide(pointsOf(layer().range), n, d * (e.shiftKey ? 10 : 2))); settle();
    };
    return i;
  });
  box.append(...knobs);
  const picks = Object.entries(RANGES).map(([k, r]) => button('', NAMES[k], () => { put(same(pointsOf(layer().range), r) ? WHOLE : r); settle(); }));
  $('r-tone-picks').append(...picks);

  function put(r) {
    const m = layer();
    if (!m) return;
    if (same(r, WHOLE)) delete m.range; else m.range = r.map(Math.round);
    sync(); change();
  }
  function sync() {
    const m = layer();
    if (!m) return;
    const r = pointsOf(m.range), part = (v) => Math.round(v / 2.55);
    shape.setAttribute('d', `M${r[0]},1 L${r[1]},0 L${r[2]},0 L${r[3]},1 Z`);
    knobs.forEach((k, n) => { k.style.left = `${r[n] / 2.55}%`; k.ariaValueNow = String(part(r[n])); });
    $('rv-tones').textContent = same(r, WHOLE) ? tr('Todos') : part(r[1]) === part(r[2]) ? `${part(r[1])} %` : `${part(r[1])}–${part(r[2])} %`;
    Object.values(RANGES).forEach((x, n) => picks[n].setAttribute('aria-pressed', same(r, x)));
  }
  box.onpointerdown = (down) => {
    if (down.button > 0) return;
    down.preventDefault();
    const b = box.getBoundingClientRect(), start = pointsOf(layer().range), on = down.target.closest('[data-n]'), v = (down.clientX - b.left) / b.width * 255;
    // Con el rango cerrado del todo los dos de arriba coinciden: se mueve el del lado hacia el que se tira.
    let n = on ? Number(on.dataset.n) : v > start[0] && v < start[3] && !same(start, WHOLE) ? null : Math.abs(v - start[1]) < Math.abs(v - start[2]) ? 1 : 2;
    const free = (n === 1 || n === 2) && start[1] === start[2], jump = !on && n !== null ? v - start[n] : 0;
    on?.focus();
    if (jump) put(slide(start, n, jump));
    follow((e) => {
      const by = (e.clientX - down.clientX) / b.width * 255;
      if (free && by) n = by < 0 ? 1 : 2;
      put(slide(start, n, by + jump));
    }, settle);
  };
  box.ondblclick = () => { put(WHOLE); settle(); };
  return { sync, put };
}
