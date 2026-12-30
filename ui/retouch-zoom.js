// Ampliación en la pantalla de retoque: solo se calcula la parte que se ve, así que ampliar no la hace más lenta.

/** Parte de `crop` que cabe en `room` a `scale` píxeles de pantalla por píxel, con `at` (0 a 1) en el centro si se puede. */
export function windowOf(crop, room, scale, at) {
  const w = Math.min(crop.w, Math.ceil(room.w / scale)), h = Math.min(crop.h, Math.ceil(room.h / scale));
  const put = (size, total, f) => Math.min(total - size, Math.max(0, Math.round(f * total - size / 2)));
  const x = put(w, crop.w, at[0]), y = put(h, crop.h, at[1]);
  return { x: crop.x + x, y: crop.y + y, w, h, at: [(x + w / 2) / crop.w, (y + h / 2) / crop.h] };
}

/** `box` es la foto dentro de `stage`; `free` dice si se puede ampliar y `picks`, si un clic en la foto debe hacerlo. */
export function setupRetouchZoom({ stage, box, button, percent, refresh, free, picks }) {
  let k = 1, at = [0.5, 0.5], last = null, space = false;
  const room = () => { const r = stage.getBoundingClientRect(); return { w: r.width, h: r.height }; };
  const fit = (crop) => { const r = room(); return Math.max(0.01, Math.min((r.w - 40) / crop.w, (r.h - 40) / crop.h)); };
  const full = () => Math.max(1.5, 1 / (devicePixelRatio * last.whole)), most = () => Math.max(full(), 2 / (devicePixelRatio * last.whole));
  function set(next, e) {
    if (!last || !free()) return;
    next = Math.min(most(), Math.max(1, next));
    if (next < 1.05) next = 1;
    if (e) {
      // El punto que hay bajo el puntero no se mueve.
      const b = box.getBoundingClientRect(), s = stage.getBoundingClientRect(), { crop, win, scale } = last, now = scale / k * next;
      const over = [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height], away = [e.clientX - s.left - s.width / 2, e.clientY - s.top - s.height / 2];
      at = [((win.x - crop.x + over[0] * win.w) - away[0] / now) / crop.w, ((win.y - crop.y + over[1] * win.h) - away[1] / now) / crop.h];
    }
    k = next;
    refresh();
  }
  const toggle = (e) => { if (last) set(k > 1 ? 1 : full(), e); }; // sin foto cargada no hay nada que ampliar
  button.onclick = () => toggle();
  stage.addEventListener('wheel', (e) => { e.preventDefault(); set(k * Math.exp(-e.deltaY * (e.deltaMode ? 0.06 : 0.0018)), e); }, { passive: false });
  // Antes que las máscaras: con espacio o el botón central se mueve la foto aunque haya un pincel.
  stage.addEventListener('pointerdown', (down) => {
    const grab = space || down.button === 1, plain = down.button === 0 && !down.target.closest('[data-h]');
    if (!last || !free() || !(grab || plain)) return;
    down.preventDefault(); down.stopPropagation();
    const start = at, { crop, scale } = last;
    let moved = false;
    const move = (e) => {
      const d = [e.clientX - down.clientX, e.clientY - down.clientY];
      if (!moved && Math.hypot(...d) <= 4) return;
      moved = true;
      if (k > 1) { at = [start[0] - d[0] / (scale * crop.w), start[1] - d[1] / (scale * crop.h)]; refresh(); }
    };
    const end = (e) => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
      if (e.type === 'pointerup' && !moved && !grab && picks() && box.contains(down.target)) toggle(e);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  }, true);
  const hold = (on) => { space = on; stage.classList.toggle('grab', on); };
  return {
    /** Qué copia usar, qué parte de ella hay que calcular y a qué escala. `crops` va de la copia mayor a la menor; `whole` es la que basta sin ampliar y `drop`, cuántas bajar. */
    place(crops, whole, drop) {
      const n = Math.min(crops.length - 1, (k * fit(crops[whole]) * devicePixelRatio > 1.1 ? 0 : whole) + drop), used = crops[n], scale = k * fit(used);
      const r = room(), win = windowOf(used, k > 1 ? r : { w: Infinity, h: Infinity }, scale, at);
      at = win.at;
      last = { crop: used, win, scale, whole: fit(crops[0]) };
      button.setAttribute('aria-pressed', k > 1);
      percent.textContent = `${Math.round(100 * k * last.whole * devicePixelRatio)} %`;
      stage.classList.toggle('zoom', k > 1);
      return { n, win, scale };
    },
    toggle, reset() { k = 1; at = [0.5, 0.5]; hold(false); },
    /** Barra espaciadora. Con el puntero sobre la foto mueve lo ampliado y no pulsa el botón que tenga el foco. */
    hold(on) {
      if (on && !stage.matches(':hover')) return false;
      const was = space;
      hold(on && k > 1);
      return on || was;
    },
  };
}
