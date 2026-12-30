// Máscaras en la pantalla de retoque: elegirlas, moverlas sobre la foto y pintar.
import { askText } from './ask.js';
import { locale, tr } from './i18n.js';
import { icon, iconButton } from './icons.js';
import { MAX_MASKS, MAX_ZONES, spotName } from './masks.js';
import { fill } from './sliders.js';

const $ = (id) => document.getElementById(id);
const NAMES = { linear: tr('Lineal'), radial: tr('Radial'), brush: tr('Pincel'), sky: tr('Cielo'), subject: tr('Sujeto'), object: tr('Objeto') };
const kindOf = (m) => (m.what?.startsWith('object-') ? 'object' : m.what ?? m.type);
const svg = (tag, cls, at) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); n.setAttribute('class', cls); for (const k in at) n.setAttribute(k, at[k]); return n; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** `find` busca el cielo o el sujeto. `view` pasa de los píxeles de la pantalla a los de la foto y al revés; `settle` apunta el cambio para deshacer. */
export function setupMasks({ edit, view, base, photoNow, refresh, sync, settle, find, leaveCrop }) {
  let sel = null, zone = null, fresh = false, erase = false, pointer = null, drawing = false, aim = null;
  const list = () => edit()?.masks ?? [], current = () => (sel === null ? null : list()[sel] ?? null);
  /** La zona que se está moviendo o pintando: la primera de la capa, que es la capa misma, u otra de las suyas. */
  const part = () => { const m = current(); return zone === null ? m : m?.zones?.[zone] ?? null; };
  const long = () => Math.max(base().width, base().height);
  /** Punto de la foto (0–1) desde uno de la vista (0–1). */
  const toPhoto = (x, y) => { const v = view(), [bx, by] = v.toBase(x * v.w, y * v.h); return [bx / base().width, by / base().height]; };
  const toView = (x, y) => view().toView(x * base().width, y * base().height);
  const at = (e) => { const b = $('r-fit').getBoundingClientRect(); return [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height]; };

  function select(n, z = null) {
    rest();
    sel = n; zone = z; fresh = false; erase = false; pointer = null;
    $('r-show').setAttribute('aria-pressed', false);
  }
  /** Deja de señalar. Falso si no se estaba señalando. */
  function rest() {
    if (!aim) return false;
    aim = null;
    $('r-status').textContent = '';
    aiming();
    return true;
  }
  function aiming() {
    $('r-add').querySelector('[data-what=object]').setAttribute('aria-pressed', !!aim);
    draw(true);
  }
  const paints = (m) => m?.type === 'brush' || m?.type === 'auto';
  const make = {
    linear: () => { const [x0, y0] = toPhoto(0.5, 0.15), [x1, y1] = toPhoto(0.5, 0.55); return { x0, y0, x1, y1 }; },
    radial: () => { const [x, y] = toPhoto(0.5, 0.5), r = Math.min(view().w, view().h) * 0.3 / long(); return { x, y, rx: r, ry: r, angle: 0, feather: 0.5 }; },
    brush: () => ({ strokes: [] }),
    auto: () => ({ strokes: [] }),
  };
  /** Pone una capa nueva o, con `how`, suma (`more`) o resta (`less`) una zona a la elegida. */
  async function add(b, how) {
    if (!view() || !base()) return;
    const layer = how && current();
    if (how && !layer) return;
    if (how && (layer.zones?.length ?? 0) >= MAX_ZONES) { $('r-status').textContent = tr`Caben ${MAX_ZONES} zonas por capa`; return; }
    if (!how && list().length >= MAX_MASKS) { $('r-status').textContent = tr`Caben ${MAX_MASKS} capas por foto.`; return; }
    leaveCrop();
    if (b.dataset.what === 'object') {
      if (aim && !how) { rest(); return; }
      aim = { how, layer, photo: photoNow() };
      $('r-status').textContent = tr('Pulsa un objeto o rodéalo con un recuadro');
      aiming();
      find('object').catch(() => {}); // va mirando la foto; si falla, se dirá al señalar
      return;
    }
    rest();
    const auto = b.dataset.mask === 'auto', photo = photoNow();
    $('r-status').textContent = '';
    if (auto) {
      b.disabled = true;
      $('r-status').textContent = tr`Buscando ${b.dataset.what === 'sky' ? tr('el cielo') : tr('el sujeto')}…`;
      let failed = '';
      try { await find(b.dataset.what); } catch (e) { failed = e.message; }
      b.disabled = false;
      if (photoNow() !== photo) return; // ya es otra foto
      $('r-status').textContent = failed;
      if (failed) return;
    }
    put({ type: b.dataset.mask, ...(auto && { what: b.dataset.what }), ...make[b.dataset.mask]() }, how, layer);
  }
  function put(own, how, layer) {
    const e = edit();
    if (how) {
      if (!list().includes(layer)) return; // se ha borrado mientras se buscaba
      (layer.zones ??= []).push({ ...own, ...(how === 'less' && { less: true }) });
      select(list().indexOf(layer), layer.zones.length - 1);
    } else { (e.masks ??= []).push({ ...own, tone: {} }); select(e.masks.length - 1); }
    fresh = true;
    sync(); settle();
  }
  /** Busca el objeto que hay en un punto o dentro de un recuadro. Si no hay ninguno, se puede seguir señalando. */
  async function point(points) {
    const mine = aim, what = spotName(points);
    if (!what || mine.busy) return;
    mine.busy = true;
    $('r-status').textContent = tr`Buscando ${tr('el objeto')}…`;
    let failed = '';
    try { await find(what); } catch (e) { failed = e.message; }
    mine.busy = false; mine.box = null;
    if (aim !== mine || photoNow() !== mine.photo) return; // se ha dejado, o ya es otra foto
    if (failed) { $('r-status').textContent = failed; draw(true); return; }
    rest();
    put({ type: 'auto', what, strokes: [] }, mine.how, mine.layer);
  }
  for (const b of $('r-add').children) {
    b.onclick = () => add(b);
    for (const how of ['more', 'less']) {
      const c = Object.assign(document.createElement('button'), { type: 'button', textContent: b.textContent, onclick: () => add(c, how) });
      Object.assign(c.dataset, { mask: b.dataset.mask, ...(b.dataset.what && { what: b.dataset.what }) });
      c.prepend(icon(b.dataset.what ?? b.dataset.mask));
      $(`menu-${how}`).append(c);
    }
  }

  let last = {}; // el último clic en la lista: al redibujarse, el navegador no ve el doble clic
  function panel() {
    const m = current(), names = {};
    const row = (kind, text, n, layer) => {
      const box = Object.assign(document.createElement('div'), { className: `layer${n === sel ? ' on' : ''}${layer?.off ? ' off' : ''}` });
      const pick = Object.assign(document.createElement('button'), { type: 'button', className: 'pick', onclick: () => { const again = layer && last.n === n && performance.now() - last.at < 450; last = { n, at: performance.now() }; if (again) { rename(n, text); return; } leaveCrop(); select(n); sync(); } });
      pick.setAttribute('aria-pressed', n === sel);
      if (layer) {
        box.dataset.n = n;
        pick.title = tr`${text}. Doble clic para cambiarle el nombre, arrastra para cambiar el orden`;
        pick.onkeydown = (e) => { if (!e.altKey || !/^Arrow(Up|Down)$/.test(e.key)) return; e.preventDefault(); if (!shift(n, n + (e.key === 'ArrowUp' ? 1 : -1))) return; settle(); $('r-masks').querySelector(`[data-n="${n + (e.key === 'ArrowUp' ? 1 : -1)}"] .pick`)?.focus(); };
      }
      pick.append(icon(kind), Object.assign(document.createElement('span'), { textContent: text }));
      box.append(pick);
      if (!layer) return box;
      const tool = (name, label, fn) => { const b = iconButton(name, label, fn); b.classList.add('tool'); return b; };
      const eye = iconButton(layer.off ? 'eye-off' : 'eye', `${layer.off ? tr('Mostrar') : tr('Ocultar')} ${text}`, () => { if (layer.off) delete layer.off; else layer.off = true; sync(); settle(); });
      eye.classList.add('eye');
      box.append(tool('copy', tr`Duplicar ${text}`, () => copy(n)), tool('trash', tr`Borrar ${text}`, () => { if (n === sel) zone = null; drop(n); }), eye);
      return box;
    };
    // La última capa se aplica encima de las demás: va arriba, y la foto, abajo del todo.
    const rows = list().map((x, n) => { const k = kindOf(x), i = names[k] = (names[k] ?? 0) + 1, text = x.name ?? (x.what && k !== 'object' && i === 1 ? NAMES[k] : `${NAMES[k]} ${i}`); if (n === sel) names.on = text; return row(k, text, n, x); });
    const kept = $('r-masks').contains(document.activeElement) && document.activeElement.className.includes('eye') ? [...$('r-masks').querySelectorAll('.eye')].indexOf(document.activeElement) : -1;
    $('r-masks').replaceChildren(...rows.reverse(), row('photo', tr('Toda la foto'), null));
    $('r-masks').querySelectorAll('.eye')[kept]?.focus();
    $('r-layer').textContent = names.on ?? tr('Toda la foto');
    $('r-mask').hidden = $('r-name').hidden = !m;
    if (!m) return;
    const p = part();
    zones(m);
    $('r-size-row').hidden = $('r-strokes').hidden = !paints(p);
    $('r-feather-row').hidden = p.type === 'linear';
    if (p.type === 'radial') $('r-feather').value = Math.round(p.feather * 100);
    $('r-range').value = m.range ?? '';
    $('r-invert').setAttribute('aria-pressed', !!p.invert);
    $('r-erase').setAttribute('aria-pressed', erase); $('r-draw').setAttribute('aria-pressed', !erase);
    $('r-amount').value = Math.round((m.amount ?? 1) * 100);
    numbers();
  }
  /** Pone nombre a una capa. */
  async function rename(n, text) {
    const m = list()[n], name = m && await askText(tr('Nombre de la capa'), { value: text });
    if (!name || name === text || !list().includes(m)) return;
    m.name = [...name].slice(0, 40).join('');
    sync(); settle();
  }
  $('r-name').onclick = () => rename(sel, $('r-layer').textContent);
  /** Las zonas de la capa, si tiene más de una. */
  function zones(m) {
    const row = (z, n) => {
      const text = NAMES[kindOf(z)], box = Object.assign(document.createElement('div'), { className: `layer zone${n === zone ? ' on' : ''}` });
      const pick = Object.assign(document.createElement('button'), { type: 'button', className: 'pick', onclick: () => { leaveCrop(); select(sel, n); sync(); } });
      pick.setAttribute('aria-pressed', n === zone);
      pick.setAttribute('aria-label', n === null ? text : z.less ? tr`Restar ${text}` : tr`Sumar ${text}`);
      pick.append(icon(z.less ? 'minus' : 'plus'), icon(kindOf(z)), Object.assign(document.createElement('span'), { textContent: text }));
      box.append(pick);
      if (n !== null) { const b = iconButton('trash', tr`Borrar ${text}`, () => { select(sel, n); drop(); }); b.classList.add('tool'); box.append(b); }
      return box;
    };
    $('r-zones').replaceChildren(...(m.zones?.length ? [row(m, null), ...m.zones.map(row)] : []));
  }
  /** Mueve una capa a otro puesto. Lo que va después se aplica encima. */
  function shift(n, to) {
    const all = list(), on = current();
    if (to < 0 || to >= all.length || n === to) return false;
    all.splice(to, 0, ...all.splice(n, 1));
    if (on) sel = all.indexOf(on);
    sync();
    return true;
  }
  $('r-masks').onpointerdown = (down) => {
    const from = down.target.closest('.pick')?.closest('[data-n]');
    if (!from || down.button > 0) return;
    let n = Number(from.dataset.n), moved = false;
    const move = (e) => {
      if (!moved && Math.abs(e.clientY - down.clientY) < 6) return;
      const over = [...$('r-masks').querySelectorAll('[data-n]')].find((r) => { const b = r.getBoundingClientRect(); return e.clientY >= b.top && e.clientY < b.bottom; });
      if (over && shift(n, Number(over.dataset.n))) { n = Number(over.dataset.n); moved = true; }
      if (moved) $('r-masks').querySelector(`[data-n="${n}"]`)?.classList.add('moving');
    };
    const end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); if (moved) { sync(); settle(); } };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  };
  function numbers() { for (const k of ['size', 'feather', 'amount']) fill($(`r-${k}`)); $('rv-amount').textContent = `${$('r-amount').value} %`; $('rv-size').textContent = `${Number($('r-size').value).toLocaleString(locale)} %`; $('rv-feather').textContent = `${$('r-feather').value} %`; }
  $('r-size').oninput = () => { numbers(); draw(true); };
  $('r-feather').oninput = () => { numbers(); const m = part(); if (m.type === 'radial') { m.feather = $('r-feather').value / 100; refresh(); } else draw(true); };
  $('r-feather').onchange = settle;
  $('r-range').onchange = () => { const m = current(); if ($('r-range').value) m.range = $('r-range').value; else delete m.range; refresh(); settle(); };
  // Se enseña en rojo hasta tocar un control: así se ve qué lado ha quedado.
  $('r-invert').onclick = () => { const m = part(); if (m.invert) delete m.invert; else m.invert = true; fresh = true; sync(); settle(); };
  $('r-draw').onclick = () => { erase = false; panel(); draw(true); };
  $('r-erase').onclick = () => { erase = true; panel(); draw(true); };
  $('r-amount').oninput = () => { const m = current(), v = $('r-amount').value / 100; if (v < 1) m.amount = v; else delete m.amount; fresh = false; numbers(); refresh(); };
  $('r-amount').onchange = settle;
  $('r-show').onclick = () => { fresh = false; $('r-show').setAttribute('aria-pressed', $('r-show').getAttribute('aria-pressed') !== 'true'); refresh(); };
  /** Sin `n`, borra la zona elegida o, si es la primera, la capa entera. */
  function drop(n = sel) {
    const m = current();
    if (n === sel && zone !== null) {
      m.zones.splice(zone, 1);
      if (!m.zones.length) delete m.zones;
      zone = null; sync(); settle();
      return;
    }
    edit().masks.splice(n, 1);
    if (!list().length) delete edit().masks;
    if (sel === n) select(null); else if (sel > n) sel--;
    sync(); settle();
  }
  function copy(n) {
    if (list().length >= MAX_MASKS) { $('r-status').textContent = tr`Caben ${MAX_MASKS} capas por foto.`; return; }
    list().splice(n + 1, 0, structuredClone(list()[n]));
    select(n + 1); sync(); settle();
  }

  /** Coloca los tiradores sobre la foto. */
  function draw(on) {
    const m = part(), box = $('r-marks');
    box.toggleAttribute('hidden', !on || !(m || aim) || !view());
    if (box.hasAttribute('hidden')) return;
    const v = view(), k = v.w / ($('r-fit').clientWidth || 1), out = [];
    box.setAttribute('viewBox', `0 0 ${v.w} ${v.h}`);
    const dot = ([cx, cy], id, label) => { const d = svg('circle', 'dot', { cx, cy, r: 8 * k, 'data-h': id }); d.append(svg('title', '', {})); d.firstChild.textContent = label; out.push(d); };
    if (aim) {
      const area = svg('rect', 'area', { x: 0, y: 0, width: v.w, height: v.h, 'data-h': 'aim' });
      const r = aim.box && svg('rect', 'line', { x: Math.min(aim.box[0], aim.box[2]) * v.w, y: Math.min(aim.box[1], aim.box[3]) * v.h, width: Math.abs(aim.box[2] - aim.box[0]) * v.w, height: Math.abs(aim.box[3] - aim.box[1]) * v.h });
      box.replaceChildren(area, ...(r ? [r] : []));
      return;
    }
    // Se mueve arrastrando en cualquier sitio; los tiradores van encima.
    if (!paints(m)) out.push(svg('rect', 'grab', { x: 0, y: 0, width: v.w, height: v.h, 'data-h': 'move' }));
    const full = m.invert ? 'line soft' : 'line', none = m.invert ? 'line' : 'line soft'; // la línea continua marca el lado con todo el efecto
    if (m.type === 'linear') {
      const a = toView(m.x0, m.y0), b = toView(m.x1, m.y1), W = base().width, H = base().height, far = v.w + v.h;
      // En ángulo recto sobre la foto: con la perspectiva corregida, en pantalla puede no serlo.
      const px = (m.y1 - m.y0) * H, py = (m.x0 - m.x1) * W, s = long() / 100 / (Math.hypot(px, py) || 1);
      const across = ([x, y], [mx, my], cls) => { const c = toView(mx + px * s / W, my + py * s / H), dx = c[0] - x, dy = c[1] - y, n = far / (Math.hypot(dx, dy) || 1); out.push(svg('line', cls, { x1: x - dx * n, y1: y - dy * n, x2: x + dx * n, y2: y + dy * n })); };
      across(a, [m.x0, m.y0], full); across(b, [m.x1, m.y1], none);
      out.push(svg('line', 'line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }));
      const [all, nothing] = [tr('Hasta aquí, todo el efecto'), tr('Desde aquí, nada')];
      dot(a, 'a', m.invert ? nothing : all); dot(b, 'b', m.invert ? all : nothing);
    } else if (m.type === 'radial') {
      const c = toView(m.x, m.y), l = long(), t = m.angle * Math.PI / 180, W = base().width, H = base().height;
      const point = (x, y) => toView(m.x + (Math.cos(t) * x - Math.sin(t) * y) * l / W, m.y + (Math.sin(t) * x + Math.cos(t) * y) * l / H);
      const e = point(m.rx, 0), turn = Math.atan2(e[1] - c[1], e[0] - c[0]) * 180 / Math.PI;
      const bent = (f) => `M${Array.from({ length: 72 }, (_, i) => point(m.rx * f * Math.cos(i * Math.PI / 36), m.ry * f * Math.sin(i * Math.PI / 36)).join(' ')).join('L')}Z`;
      const ring = (cls, f, at) => out.push(v.bent ? svg('path', cls, { d: bent(f), ...at }) : svg('ellipse', cls, { cx: c[0], cy: c[1], rx: m.rx * l * f, ry: m.ry * l * f, transform: `rotate(${turn} ${c[0]} ${c[1]})`, ...at }));
      const soft = m.feather < 0.98;
      ring(soft ? none : 'line', 1);
      if (soft) ring(full, 1 - m.feather);
      // El giro va aparte, fuera de la elipse: tirar de un lado solo cambia ese lado.
      const away = Math.hypot(e[0] - c[0], e[1] - c[1]) || 1, knob = [0, 1].map((i) => e[i] + (e[i] - c[i]) / away * 34 * k);
      out.push(svg('line', 'line', { x1: e[0], y1: e[1], x2: knob[0], y2: knob[1] }));
      for (const n of [1, -1]) { dot(point(m.rx * n, 0), 'x', tr('Ancho. Con Mayús, sin deformar')); dot(point(0, m.ry * n), 'y', tr('Alto. Con Mayús, sin deformar')); }
      dot(knob, 'turn', tr('Girar'));
    } else {
      out.push(svg('rect', 'area', { x: 0, y: 0, width: v.w, height: v.h, 'data-h': 'paint' }));
      if (pointer) {
        const r = $('r-size').value / 100 * long(), at = { cx: pointer[0] * v.w, cy: pointer[1] * v.h };
        out.push(svg('circle', 'line', { ...at, r }), svg('circle', 'line soft', { ...at, r: r * (1 - $('r-feather').value / 100) }));
      }
    }
    // Durante un trazo el elemento pulsado no puede cambiar: perdería el puntero.
    if (drawing) { for (const n of [...box.children]) if (n !== drawing) n.remove(); box.append(...out.filter((n) => n.dataset.h !== 'paint')); } else box.replaceChildren(...out);
  }
  /** Un clic señala un punto; arrastrar rodea el objeto. */
  function trace(down) {
    down.preventDefault();
    const mine = aim, [x, y] = at(down);
    if (mine.busy) return;
    const cut = (e) => at(e).map((v) => clamp(v, 0, 1));
    const move = (e) => {
      if (aim !== mine) return end(e);
      if (!mine.box && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 6) return;
      mine.box = [x, y, ...cut(e)];
      draw(true);
    };
    const end = (e) => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
      if (aim !== mine) return;
      if (e.type !== 'pointerup') { mine.box = null; draw(true); return; }
      const [a, b, c, d] = mine.box ?? [];
      // Con la foto girada, el recuadro de la pantalla no va recto en la foto: valen sus cuatro esquinas.
      point(mine.box ? [toPhoto(a, b), toPhoto(c, b), toPhoto(c, d), toPhoto(a, d)] : [toPhoto(x, y)]);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  }
  const box = $('r-marks');
  box.onpointerdown = (down) => {
    const id = down.target.dataset.h, m = part();
    if (id === 'aim' && down.button === 0) { trace(down); return; }
    if (!id || !m || down.button > 0) return;
    down.preventDefault();
    const start = structuredClone(m), [sx, sy] = at(down), from = toPhoto(sx, sy), W = base().width, H = base().height, l = long();
    let stroke = null;
    if (id === 'paint') {
      drawing = down.target;
      stroke = { r: $('r-size').value / 100, soft: $('r-feather').value / 100, p: from.map((v) => Number(v.toFixed(4))) };
      if (erase !== down.altKey) stroke.erase = true;
      m.strokes.push(stroke);
      if (!Object.keys(current().tone).length) fresh = true;
      refresh();
    }
    const move = (e) => {
      const [vx, vy] = at(e), [x, y] = toPhoto(vx, vy), dx = x - from[0], dy = y - from[1], now = part();
      pointer = [vx, vy];
      if (stroke) {
        const [px, py] = stroke.p.slice(-2);
        if (Math.hypot((x - px) * W, (y - py) * H) < Math.max(stroke.r * 0.15, 0.002) * l) return draw(true);
        stroke.p.push(Number(clamp(x, -1, 2).toFixed(4)), Number(clamp(y, -1, 2).toFixed(4)));
      } else if (now.type === 'linear') {
        for (const [p, on] of [[0, id !== 'b'], [1, id !== 'a']]) if (on) { now[`x${p}`] = start[`x${p}`] + dx; now[`y${p}`] = start[`y${p}`] + dy; }
      } else if (id === 'move') { now.x = start.x + dx; now.y = start.y + dy; } else {
        const ax = (x - now.x) * W, ay = (y - now.y) * H, t = now.angle * Math.PI / 180;
        if (id === 'turn') now.angle = Math.atan2(ay, ax) * 180 / Math.PI;
        else {
          // Solo cuenta lo que se aleja del centro por su eje.
          const [key, other] = id === 'x' ? ['rx', 'ry'] : ['ry', 'rx'], far = Math.abs(id === 'x' ? Math.cos(t) * ax + Math.sin(t) * ay : Math.cos(t) * ay - Math.sin(t) * ax);
          now[key] = clamp(far / l, 0.01, 2);
          now[other] = e.shiftKey ? clamp(start[other] * now[key] / start[key], 0.01, 2) : start[other];
        }
      }
      refresh();
    };
    const end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); drawing = false; refresh(); settle(); };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  };
  box.addEventListener('pointermove', (e) => { if (aim || !paints(part()) || drawing) return; pointer = at(e); draw(true); });
  box.addEventListener('pointerleave', () => { if (!drawing && pointer) { pointer = null; draw(true); } });

  return {
    current, select, draw, sync: panel, rest, aiming: () => !!aim,
    /** Tras deshacer, la máscara elegida puede ya no estar. */
    drop: () => { if (sel !== null) drop(); },
    keep: () => { if (sel !== null && !list()[sel]) select(null); if (!part()) zone = null; fresh = false; },
    /** Al mover un control se deja de enseñar en rojo, para ver el efecto. */
    touched: () => { fresh = false; },
    /** La máscara que hay que enseñar en rojo: recién puesta o si se ha pedido. */
    tinted: () => (fresh || $('r-show').getAttribute('aria-pressed') === 'true' ? current() : null),
  };
}
