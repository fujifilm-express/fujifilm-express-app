// Llevar algo con el puntero de un sitio a otro de la pantalla.
import { make } from './dom.js';

let drop = null; // cómo cancelar el arrastre en marcha
/**
 * Lleva `image` con el puntero. Se escucha en la ventana, no en la foto: si la bandeja se rehace a medias o
 * no llega el final (una captura de pantalla, otra ventana delante), la miniatura no se queda colgada.
 * `over(m)` da el marco de debajo, `mark` lo señala y `done(u, moved)` termina; si se cancela no se llama.
 */
export function carry(e, { holder, image, slack, over, mark, done }) {
  drop?.();
  const off = new AbortController(), on = (type, f, capture = false) => addEventListener(type, f, { signal: off.signal, capture });
  let ghost = null;
  const end = drop = () => { off.abort(); drop = null; ghost?.remove(); mark(null); };
  try { holder.setPointerCapture(e.pointerId); } catch { /* ya se ha soltado */ }
  on('pointermove', (m) => {
    if (m.pointerId !== e.pointerId) return;
    if (!m.buttons) return end();
    if (!ghost) {
      if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < slack) return;
      ghost = make(image ? 'img' : 'div', { id: 'y-ghost', ...(image && { src: image }) });
      document.body.append(ghost);
    }
    Object.assign(ghost.style, { left: `${m.clientX}px`, top: `${m.clientY}px` });
    mark(over(m));
  });
  on('pointerup', (u) => { if (u.pointerId !== e.pointerId) return; const moved = !!ghost; end(); done(u, moved); });
  on('pointercancel', (u) => { if (u.pointerId === e.pointerId) end(); });
  on('blur', end);
  on('keydown', (k) => { if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); end(); } }, true);
}
