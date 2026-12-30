// Corrector en la pantalla de retoque: un clic tapa una mancha; sus círculos se arrastran.
import { locale, tr } from './i18n.js';
import { MAX_R, MAX_SPOTS, findSource, heal } from './heal.js';
import { fill } from './sliders.js';

const $ = (id) => document.getElementById(id);
const svg = (tag, cls, at) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); n.setAttribute('class', cls); for (const k in at) n.setAttribute(k, at[k]); return n; };
const clamp = (v) => Math.min(1, Math.max(0, v));

/** `view` pasa de los píxeles de la pantalla a los de la foto y al revés; `sample`, la copia donde buscar con qué tapar. */
export function setupHeal({ edit, view, base, sample, refresh, sync, settle }) {
  let on = false, sel = null, pointer = null, dragging = false, cache = [];
  const list = () => edit()?.spots ?? [], box = $('r-dabs'), long = () => Math.max(base().width, base().height), radius = () => $('r-spot').value / 100;
  const at = (e) => { const b = $('r-fit').getBoundingClientRect(); return [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height]; };
  const toPhoto = ([x, y]) => { const v = view(), [bx, by] = v.toBase(x * v.w, y * v.h); return [clamp(bx / base().width), clamp(by / base().height)]; };
  const toView = (x, y) => view().toView(x * base().width, y * base().height);

  function panel() {
    const n = list().length;
    $('r-spots').hidden = !on;
    $('r-heal').setAttribute('aria-pressed', on);
    $('r-spot-count').textContent = n ? `${n} ${n === 1 ? tr('mancha') : tr('manchas')}` : tr('Haz clic en una mancha');
    $('r-spot-clear').hidden = !n;
    $('r-spot-drop').hidden = !list()[sel];
    numbers();
  }
  function numbers() { fill($('r-spot')); $('rv-spot').textContent = `${Number($('r-spot').value).toLocaleString(locale)} %`; }
  function drop() {
    if (!list()[sel]) return false;
    edit().spots.splice(sel, 1);
    if (!list().length) delete edit().spots;
    sel = null; sync(); settle();
    return true;
  }
  $('r-spot').max = MAX_R * 100;
  $('r-spot').oninput = () => { const s = list()[sel]; if (s) { s.r = radius(); refresh(); } numbers(); draw(true); };
  $('r-spot').onchange = settle;
  $('r-spot-drop').onclick = drop;
  $('r-spot-clear').onclick = () => { delete edit().spots; sel = null; sync(); settle(); };

  function draw(show) {
    box.toggleAttribute('hidden', !on || !show || !view());
    if (box.hasAttribute('hidden')) return;
    const v = view(), l = long(), least = 11 * v.w / ($('r-fit').clientWidth || 1), out = [svg('rect', 'area', { x: 0, y: 0, width: v.w, height: v.h, 'data-h': 'new' })];
    box.setAttribute('viewBox', `0 0 ${v.w} ${v.h}`);
    const ring = (x, y, r, cls, h) => { const [cx, cy] = toView(x, y); out.push(svg('circle', cls, { cx, cy, r: h ? Math.max(least, r * l) : r * l, ...(h && { 'data-h': h }) })); return [cx, cy]; };
    // La elegida, encima de las demás: si se tocan, se coge ella.
    const order = list().map((s, n) => [s, n]).sort((a, b) => (a[1] === sel) - (b[1] === sel));
    for (const [s, n] of order) {
      if (n === sel) {
        const a = toView(s.x, s.y), b = toView(s.fx, s.fy), d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, k = s.r * l / d;
        if (d > 2 * s.r * l) out.push(svg('line', 'line', { x1: a[0] + (b[0] - a[0]) * k, y1: a[1] + (b[1] - a[1]) * k, x2: b[0] - (b[0] - a[0]) * k, y2: b[1] - (b[1] - a[1]) * k }));
        ring(s.fx, s.fy, s.r, 'line soft'); ring(s.fx, s.fy, s.r, 'hit', `from-${n}`);
      }
      ring(s.x, s.y, s.r, n === sel ? 'line on' : 'line'); ring(s.x, s.y, s.r, 'hit', `spot-${n}`);
    }
    if (pointer && !dragging) out.push(svg('circle', 'line', { cx: pointer[0] * v.w, cy: pointer[1] * v.h, r: radius() * l }));
    box.replaceChildren(...out);
  }

  box.onpointerdown = (down) => {
    const id = down.target.dataset.h;
    if (!id || down.button > 0 || !view()) return;
    down.preventDefault();
    let kind = id.split('-')[0];
    const from = toPhoto(at(down));
    $('r-status').textContent = '';
    if (kind === 'new') {
      if (list().length >= MAX_SPOTS) { $('r-status').textContent = tr`Caben ${MAX_SPOTS} correcciones por foto.`; return; }
      const c = sample(), px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, s = { x: from[0], y: from[1], r: radius() };
      (edit().spots ??= []).push({ ...s, ...findSource(px, 4, c.width, c.height, s, list()) });
      sel = list().length - 1; kind = 'spot';
    } else {
      sel = Number(id.split('-')[1]);
      $('r-spot').value = list()[sel].r * 100;
    }
    const s = list()[sel], start = { ...s };
    dragging = true;
    sync();
    const move = (e) => {
      const [x, y] = toPhoto(at(e)), dx = x - from[0], dy = y - from[1];
      pointer = at(e);
      // Al mover la mancha, lo que la tapa va con ella.
      if (kind === 'spot') { s.x = clamp(start.x + dx); s.y = clamp(start.y + dy); }
      s.fx = clamp(start.fx + dx); s.fy = clamp(start.fy + dy);
      refresh();
    };
    const end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); dragging = false; refresh(); settle(); };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  };
  box.addEventListener('pointermove', (e) => { if (dragging) return; pointer = e.target.dataset.h === 'new' ? at(e) : null; draw(true); });
  box.addEventListener('pointerleave', () => { if (pointer && !dragging) { pointer = null; draw(true); } });

  return {
    active: () => on, draw, drop, sync: panel,
    open(v) { on = v; sel = pointer = null; },
    /** Tras deshacer, la elegida puede ya no estar. */
    keep() { if (!list()[sel]) sel = null; },
    /** La copia `n` de la foto con las manchas tapadas. Se guarda mientras no cambien. */
    photo(copies, n) {
      if (!list().length) return copies[n];
      const key = JSON.stringify(list()), had = cache[n];
      if (had?.from === copies[n] && had.key === key) return had.canvas;
      const { width, height } = copies[n], canvas = had?.canvas ?? document.createElement('canvas');
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(copies[n], 0, 0);
      const image = ctx.getImageData(0, 0, width, height);
      heal(image.data, 4, width, height, list());
      ctx.putImageData(image, 0, 0);
      cache[n] = { from: copies[n], key, canvas };
      return canvas;
    },
    clear() { cache = []; },
  };
}
