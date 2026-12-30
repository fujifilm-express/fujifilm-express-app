// Curva de tonos en la pantalla de retoque: se arrastran sus puntos, un clic en la línea añade uno y doble clic lo quita.
// El punto se mueve más despacio que el ratón, y con Mayús aún más: un gesto corto no debe cambiar la foto entera.
import { tr } from './i18n.js';
import { MOST, cleanCurve, curveAt } from './tone-curve.js';

const $ = (id) => document.getElementById(id);
const FLAT = [[0, 0], [255, 255]], NEAR = 14, STILL = 3, PACE = 0.45, SLOW = 0.15, NS = 'http://www.w3.org/2000/svg';
const PRESETS = [[tr('Contraste'), tr('Sombras más hondas y luces más vivas'), [[0, 0], [64, 50], [192, 206], [255, 255]]], [tr('Mate'), tr('Negros levantados y blancos suaves'), [[0, 28], [64, 66], [192, 196], [255, 242]]]];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function setupCurve({ edit, refresh, settle }) {
  const box = $('r-curve'), svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
  let points = FLAT.map((p) => [...p]), chosen = -1;
  svg.setAttribute('viewBox', '0 0 255 255'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true');
  svg.append(path); box.append(svg);

  const place = (e) => { const b = box.getBoundingClientRect(); return [(e.clientX - b.left) / b.width * 255, 255 - (e.clientY - b.top) / b.height * 255, b]; };
  /** Entre sus vecinos: la curva siempre crece. */
  const move = (n, x, y) => {
    const a = points[n - 1], b = points[n + 1];
    points[n] = [Math.round(clamp(x, a ? a[0] + 4 : 0, b ? b[0] - 4 : 255)), Math.round(clamp(y, a ? a[1] : 0, b ? b[1] : 255))];
  };
  const inner = (n) => n > 0 && n < points.length - 1;
  function store() {
    const c = cleanCurve(points);
    if (c) edit().curve = c; else delete edit().curve;
    draw(); refresh();
  }
  function drop(n) {
    if (inner(n)) points.splice(n, 1); else if (n >= 0) points[n] = [...FLAT[n ? 1 : 0]];
    chosen = -1; store(); settle();
  }
  function draw() {
    const at = curveAt(points);
    path.setAttribute('d', `M${Array.from({ length: 86 }, (_, i) => `${i * 3} ${(255 - at(i * 3)).toFixed(1)}`).join('L')}`);
    while (box.querySelectorAll('i').length > points.length) box.lastElementChild.remove();
    points.forEach(([x, y], n) => {
      const dot = box.querySelectorAll('i')[n] ?? box.appendChild(Object.assign(document.createElement('i'), { tabIndex: 0 }));
      dot.setAttribute('role', 'slider'); dot.setAttribute('aria-label', tr`Punto ${n + 1} de la curva`);
      dot.setAttribute('aria-valuemin', 0); dot.setAttribute('aria-valuemax', 255); dot.setAttribute('aria-valuenow', y); dot.setAttribute('aria-valuetext', tr`Entrada ${x}, salida ${y}`);
      dot.style.left = `${x / 2.55}%`; dot.style.top = `${100 - y / 2.55}%`;
      dot.classList.toggle('on', n === chosen);
    });
    $('r-curve-value').textContent = chosen < 0 ? '' : points[chosen].join(' → ');
  }
  const nearest = (e) => {
    const [x, y, b] = place(e), far = points.map(([px, py]) => Math.hypot((px - x) / 255 * b.width, (py - y) / 255 * b.height)), least = Math.min(...far);
    return least <= NEAR ? far.indexOf(least) : -1;
  };
  box.onpointerdown = (e) => {
    if (e.button) return;
    e.preventDefault();
    const [x, y] = place(e);
    chosen = nearest(e);
    if (chosen < 0) {
      const n = points.findIndex((p) => p[0] > x);
      // Sin sitio entre dos puntos, o fuera de los extremos, no se añade nada.
      if (points.length >= MOST || n < 1 || points[n][0] - points[n - 1][0] < 8) { draw(); return; }
      const on = curveAt(points)(x);
      points.splice(n, 0, [0, 0]); chosen = n; move(n, x, on); // sobre la curva: ponerlo no cambia nada
    }
    draw();
    box.querySelectorAll('i')[chosen].focus({ preventScroll: true });
    box.setPointerCapture(e.pointerId);
    const b = box.getBoundingClientRect(), end = !inner(chosen);
    let [px, py] = points[chosen], last = null, axis = null;
    box.onpointermove = (ev) => {
      if (!last) {
        const dx = Math.abs(ev.clientX - e.clientX), dy = Math.abs(ev.clientY - e.clientY);
        if (Math.max(dx, dy) < STILL) return;
        if (end) axis = dx > dy ? 0 : 1; // los extremos van en una sola dirección: subir los negros no los recorta
        last = ev;
        return;
      }
      const k = (ev.shiftKey ? SLOW : PACE) * 255;
      if (axis !== 1) px = clamp(px + (ev.clientX - last.clientX) / b.width * k, 0, 255);
      if (axis !== 0) py = clamp(py - (ev.clientY - last.clientY) / b.height * k, 0, 255);
      last = ev;
      move(chosen, px, py); store();
    };
    box.onpointerup = box.onpointercancel = () => { box.onpointermove = box.onpointerup = box.onpointercancel = null; settle(); };
  };
  box.ondblclick = (e) => { const n = nearest(e); if (n >= 0) drop(n); };
  box.onkeydown = (e) => {
    const n = [...box.querySelectorAll('i')].indexOf(e.target), d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (n < 0 || e.ctrlKey || e.metaKey || !(d || e.key === 'Delete')) return;
    e.preventDefault(); e.stopPropagation();
    if (!d) { drop(n); return; }
    const k = e.shiftKey ? 10 : 1;
    chosen = n; move(n, points[n][0] + d[0] * k, points[n][1] + d[1] * k); store(); settle();
  };
  for (const [name, title, list] of PRESETS) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'compact', textContent: name, title });
    b.onclick = () => { points = list.map((p) => [...p]); chosen = -1; store(); settle(); };
    $('r-curve-presets').append(b);
  }
  return {
    sync() {
      const own = edit()?.curve ?? FLAT;
      if (JSON.stringify(own) !== JSON.stringify(cleanCurve(points) ?? FLAT)) { points = own.map((p) => [...p]); chosen = -1; }
      draw();
    },
    reset() { points = FLAT.map((p) => [...p]); chosen = -1; },
  };
}
