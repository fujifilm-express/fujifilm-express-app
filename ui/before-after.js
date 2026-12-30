// Línea de antes y después: a la izquierda la foto sin retocar y a la derecha el resultado.
// La original va encima, recortada por la línea, así que moverla no recalcula nada.
import { tr } from './i18n.js';

const HOLD = 220; // ms: menos es un clic, que pone o quita la línea; más enseña la original entera mientras dura

/** Dónde queda la línea, de 0 a 1, con el puntero en `x`. */
export const along = (x, left, width) => (width > 0 ? Math.min(1, Math.max(0, (x - left) / width)) : 0.5);

/** Lo que se ve de una foto de `ratio` en un hueco de `room` y dónde empieza la foto dentro de eso. `at`: dónde está ampliada, o null si cabe entera con `pad` alrededor. */
export function visible(room, ratio, pad, at = null) {
  const fit = Math.min(room.w - 2 * pad, (room.h - 2 * pad) * ratio);
  const p = at ?? { w: fit, h: fit / ratio, x: (room.w - fit) / 2, y: (room.h - fit / ratio) / 2 };
  const x = Math.max(0, p.x), y = Math.max(0, p.y);
  return { x, y, w: Math.min(room.w, p.x + p.w) - x, h: Math.min(room.h, p.y + p.h) - y, photo: { x: p.x - x, y: p.y - y, w: p.w, h: p.h } };
}

/** `box`: lo que ocupa la foto. `free`: si ahora se puede comparar. `whole(sí)`: enseñar la original entera. `old`: dónde va la original, si no basta un lienzo. */
export function setupBeforeAfter({ box, button, free, whole, refresh, old = document.createElement('canvas') }) {
  Object.assign(old, { className: 'old', hidden: true });
  const line = Object.assign(document.createElement('div'), { className: 'line-split', tabIndex: 0, hidden: true });
  const tags = [['antes', tr('Antes')], ['despues', tr('Después')]].map(([side, text]) => Object.assign(document.createElement('span'), { className: `side ${side}`, textContent: text, hidden: true }));
  let on = false, at = 0.5, drawn = null, holding = false, timer = 0, held = false;
  line.dataset.h = 'split';
  for (const [k, v] of Object.entries({ role: 'slider', 'aria-label': tr('Antes y después'), 'aria-valuemin': 0, 'aria-valuemax': 100 })) line.setAttribute(k, v);
  if (!old.parentNode) box.querySelector('canvas').after(old);
  box.append(...tags, line);

  function put(v) {
    at = v;
    box.style.setProperty('--at', `${at * 100}%`);
    line.setAttribute('aria-valuenow', Math.round(at * 100));
    // Cada letrero se va cuando la línea lo alcanza.
    tags[0].style.opacity = Number(at > 0.12); tags[1].style.opacity = Number(at < 0.88);
  }
  const seen = () => on && !holding && free();
  function show() {
    const yes = seen() && !!drawn;
    for (const n of [old, line, ...tags]) n.hidden = !yes;
    button.setAttribute('aria-pressed', String(on));
  }
  const toggle = (now = !on) => { on = now; if (!on) drawn = null; show(); refresh(); };
  const hold = (now) => { if (holding === now) return; holding = now; whole(now); show(); };

  line.onpointerdown = (down) => {
    if (down.button) return;
    down.preventDefault(); down.stopPropagation();
    line.focus({ preventScroll: true });
    line.setPointerCapture(down.pointerId);
    // Se coge por cualquier punto de su ancho, sin dar un salto.
    const start = box.getBoundingClientRect(), off = down.clientX - (start.left + at * start.width);
    line.onpointermove = (e) => { const b = box.getBoundingClientRect(); put(along(e.clientX - off, b.left, b.width)); };
    line.onpointerup = line.onpointercancel = () => { line.onpointermove = null; };
  };
  line.onclick = (e) => e.stopPropagation();
  line.ondblclick = (e) => { e.stopPropagation(); put(0.5); };
  line.onkeydown = (e) => {
    const d = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key];
    if (!d || e.ctrlKey || e.metaKey) return;
    e.preventDefault(); e.stopPropagation();
    put(along(at + d, 0, 1));
  };

  button.onpointerdown = (e) => { if (e.button) return; held = false; clearTimeout(timer); timer = setTimeout(() => { held = true; hold(true); }, HOLD); };
  button.onpointerup = button.onpointerleave = button.onpointercancel = button.onblur = () => { clearTimeout(timer); hold(false); };
  button.onclick = () => { if (!held) toggle(); held = false; };
  put(0.5);

  return {
    toggle: () => toggle(),
    get on() { return seen(); },
    show,
    /** Pinta la original con el encuadre que `key` identifica: solo se rehace si cambia. */
    draw(key, paint) {
      if (!seen()) return show();
      if (drawn !== key) { paint(old); drawn = key; }
      show();
    },
    clear() { on = false; drawn = null; clearTimeout(timer); holding = held = false; put(0.5); show(); },
  };
}
