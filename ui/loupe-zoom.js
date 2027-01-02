// Ampliación al 100 % en la vista grande, para comprobar el enfoque. Se mantiene al pasar de foto, en el mismo punto.

/** Dónde poner una foto de `size` en un hueco de `room` para que `at` (0 a 1) quede en el centro, sin dejar bordes vacíos. */
export const place = (room, size, at) => (size <= room ? (room - size) / 2 : Math.min(0, Math.max(room - size, room / 2 - at * size)));

/** `link` avisa a otras vistas: `toggled(ampliada, punto, cada una en su enfoque)` y `moved(cuánto, solo esta)`. `placed(sitio)`, dónde queda ampliada, o null si se ve entera. */
export function setupZoom(stage, img, link = {}) {
  let urls = null, on = false, at = [0.5, 0.5], size = null, turn = 0, auto = false; // `auto`: cada foto, en su punto de enfoque
  const room = () => [stage.clientWidth, stage.clientHeight];
  function draw() {
    stage.classList.toggle('zoom', on && !!size);
    if (!on || !size) { img.style.cssText = ''; link.placed?.(null); return; }
    const box = room(), [left, top] = box.map((r, i) => place(r, size[i], at[i]));
    at = at.map((v, i) => (size[i] <= box[i] ? 0.5 : (box[i] / 2 - [left, top][i]) / size[i]));
    Object.assign(img.style, { width: `${size[0]}px`, height: `${size[1]}px`, left: `${left}px`, top: `${top}px` });
    link.placed?.({ x: left, y: top, w: size[0], h: size[1] });
  }
  /** Trae la foto entera; mientras llega se ve la normal. `keep` es el punto que no se debe mover: [x, y] en la pantalla. Con `auto` va a donde enfocó la cámara. */
  async function enlarge(keep) {
    const mine = ++turn, full = new Image();
    full.src = urls.full;
    stage.classList.add('loading');
    try { await full.decode(); } catch { if (mine === turn) off(); return; } finally { if (mine === turn) stage.classList.remove('loading'); }
    const point = auto && await urls.focus?.(full);
    if (mine !== turn || !on) return;
    if (auto) at = point || [0.5, 0.5];
    size = [full.naturalWidth / devicePixelRatio, full.naturalHeight / devicePixelRatio];
    if (keep) at = at.map((v, i) => v + (room()[i] / 2 - keep[i]) / size[i]);
    img.src = urls.full;
    draw();
    if (keep) link.toggled?.(true, at);
  }
  function off() { on = auto = false; size = null; turn++; stage.classList.remove('loading'); if (urls && img.src !== new URL(urls.large, location).href) img.src = urls.large; draw(); }
  function toggle(e) {
    if (on) { off(); link.toggled?.(false, at); return; }
    const p = img.getBoundingClientRect(), s = stage.getBoundingClientRect();
    on = true; auto = !e;
    at = e ? [(e.clientX - p.left) / p.width, (e.clientY - p.top) / p.height] : [0.5, 0.5];
    enlarge(e && [e.clientX - s.left, e.clientY - s.top]);
    link.toggled?.(true, at, auto);
  }
  let drag = null;
  img.draggable = false;
  img.onpointerdown = (e) => { if (e.button) return; drag = { x: e.clientX, y: e.clientY, at, moved: false }; img.setPointerCapture(e.pointerId); };
  img.onpointermove = (e) => {
    if (!drag) return;
    const d = [e.clientX - drag.x, e.clientY - drag.y];
    if (Math.hypot(...d) > 4) drag.moved = true;
    if (!drag.moved || !on || !size) return;
    const was = at;
    auto = false;
    at = drag.at.map((v, i) => v - d[i] / size[i]);
    draw();
    link.moved?.(at.map((v, i) => v - was[i]), e.shiftKey);
  };
  img.onpointerup = (e) => { const was = drag; drag = null; if (was && !was.moved) toggle(e); };
  img.onpointercancel = () => { drag = null; };
  new ResizeObserver(draw).observe(stage);
  return {
    /**
     * Enseña una foto: `large` para verla entera y `full` para ampliarla. Con `small`, que ya está cargada, se ve esa
     * mientras llega la grande: nunca la foto anterior con el nombre de la nueva. `focus(imagen)` da el punto donde enfocó la cámara.
     */
    show(next) {
      if (urls?.full === next.full && urls.large === next.large) return;
      urls = next;
      const mine = ++turn, large = new Image();
      large.src = next.large;
      const wait = !!next.small && !large.complete;
      img.classList.toggle('soon', wait);
      img.src = wait ? next.small : next.large;
      if (wait) large.decode().catch(() => {}).then(() => { if (urls !== next) return; img.classList.remove('soon'); if (mine === turn && !on) img.src = next.large; });
      if (on) enlarge(); else draw();
    },
    toggle: () => toggle(),
    off,
    /** Hace lo mismo que otra vista, sin avisar. */
    follow(now, to, own = false) {
      if (!now) return on ? off() : undefined;
      at = to; auto = own;
      if (on && !own) draw(); else { on = true; enlarge(); }
    },
    nudge(by) { auto = false; at = at.map((v, i) => v + by[i]); draw(); },
    get at() { return at; },
    get on() { return on; },
  };
}
