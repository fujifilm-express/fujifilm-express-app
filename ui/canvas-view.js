// Ventana de lienzos: de una a cuatro fotos en cada uno, con los mismos ajustes para toda la tanda.
import { locale, tr } from './i18n.js';
import { storyGuide } from './story-guide.js';
import { FORMATS, LAYOUTS, formatOptions, extras, swapped, cells, cover, drag, place } from './canvas.js';

const $ = (id) => document.getElementById(id);
const DEFAULTS = { w: 1080, h: 1350, fit: 'whole', margin: 5, background: '#ffffff', layout: 'one', gap: 2 };
const LOADING = tr('Cargando…');
let photos, url, save, action, current, images, loaded, positions, settings, pending, running, over;

try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('canvas') ?? '{}') }; } catch { settings = { ...DEFAULTS }; }

// Otros formatos en los que se guarda a la vez, solo en el ordenador: en el móvil cada lienzo se descarga suelto.
let also = [];
try { if ($('c-also')) also = JSON.parse(localStorage.getItem('canvas-also') ?? '[]').filter((id) => FORMATS.some((f) => f.id === id)); } catch { /* sin otros formatos */ }
const shownFormat = () => FORMATS.find((f) => f.w === settings.w && f.h === settings.h)?.id;
function drawAlso() {
  if (!$('c-also')) return;
  const now = shownFormat();
  $('c-also').hidden = !FORMATS.some((f) => f.id === now && !f.print);
  for (const b of $('c-also').querySelectorAll('button')) {
    b.hidden = b.value === now;
    b.setAttribute('aria-pressed', String(also.includes(b.value)));
  }
  localStorage.setItem('canvas-also', JSON.stringify(also));
}
const each = () => LAYOUTS.find((l) => l.id === settings.layout).cells.length; // fotos por lienzo
const pages = () => photos.length / each();
const group = (n = current) => photos.slice(n * each(), (n + 1) * each());
const spot = (p, at = positions) => at.get(p.id) ?? { x: 0.5, y: 0.5 };
const say = (t) => { $('c-status').textContent = t; };
const refresh = () => { pending ??= requestAnimationFrame(() => { pending = null; draw(); }); };

function image(photo) {
  if (!images.has(photo.id)) {
    const i = new Image(), ready = loaded;
    images.set(photo.id, new Promise((ok, no) => { i.onload = () => { ready.set(photo.id, i); ok(); }; i.onerror = () => no(new Error(tr`No puedo leer ${photo.name}`)); }));
    i.src = url(photo);
  }
  return images.get(photo.id);
}
async function draw() {
  if (!photos) return;
  const list = group(), c = settings, view = $('c-canvas'), g = view.getContext('2d');
  if (view.width !== c.w || view.height !== c.h) Object.assign(view, { width: c.w, height: c.h });
  $('c-guides').hidden = !$('c-safe').checked || $('c-format').value !== 'story';
  if (!list.every((p) => loaded.has(p.id))) { // el lienzo vacío, mientras llegan las fotos
    g.fillStyle = c.background === 'blur' ? '#222222' : c.background;
    g.fillRect(0, 0, c.w, c.h);
    if (!running) say(LOADING);
    try { await Promise.all(list.map(image)); } catch (e) { if (photos) say(e.message); return; }
    return refresh(); // con lo que haya elegido mientras cargaban
  }
  if ($('c-status').textContent === LOADING) say('');
  g.imageSmoothingQuality = 'high';
  if (c.background === 'blur') {
    const first = loaded.get(list[0].id), s = 24 / Math.min(c.w, c.h);
    const tiny = Object.assign(document.createElement('canvas'), { width: Math.round(c.w * s), height: Math.round(c.h * s) });
    const t = tiny.getContext('2d');
    t.imageSmoothingQuality = 'high';
    t.drawImage(first, ...cover(first.naturalWidth, first.naturalHeight, c.w, c.h), 0, 0, tiny.width, tiny.height);
    g.drawImage(tiny, 0, 0, c.w, c.h);
    g.fillStyle = 'rgb(0 0 0 / 25%)';
  } else g.fillStyle = c.background;
  g.fillRect(0, 0, c.w, c.h);
  cells(c).forEach((cell, i) => {
    const img = loaded.get(list[i].id), { from, to } = place(img.naturalWidth, img.naturalHeight, { ...c, ...spot(list[i]) }, cell);
    g.drawImage(img, ...from, ...to);
    if (i === over) { g.strokeStyle = '#ff5a61'; g.lineWidth = 12; g.strokeRect(cell[0] + 6, cell[1] + 6, cell[2] - 12, cell[3] - 12); }
  });
}
function sync() {
  const f = FORMATS.find((x) => x.w === settings.w && x.h === settings.h);
  if (!$('c-own').contains(document.activeElement)) {
    $('c-format').value = f?.id ?? 'own';
    $('c-w').value = settings.w; $('c-h').value = settings.h;
  }
  $('c-own').hidden = $('c-format').value !== 'own';
  $('c-safe').parentElement.hidden = $('c-format').value !== 'story';
  $('c-fit').value = settings.fit;
  $('c-margin').value = settings.margin;
  $('c-margin-value').textContent = settings.margin ? `${settings.margin.toLocaleString(locale)} %` : tr('Sin marco');
  const plain = { '#ffffff': 'white', '#000000': 'black', blur: 'blur' }[settings.background];
  $('c-background').value = plain ?? 'color';
  $('c-color').hidden = !!plain;
  if (!plain) $('c-color').value = settings.background;
  const many = each() > 1, total = pages(), name = group().map((p) => p.name).join(' + ');
  $('c-layout').value = settings.layout;
  $('c-gap').parentElement.hidden = !many;
  $('c-gap').value = settings.gap;
  $('c-gap-value').textContent = settings.gap ? `${settings.gap.toLocaleString(locale)} %` : tr('Juntas');
  $('c-hint').textContent = many ? tr('Arrastra para mover o intercambiar.') : tr('Arrastra para mover.');
  $('c-title').textContent = total === 1 ? name : tr`${name} · ${current + 1} de ${total}`;
  if ($('c-prev')) { // en el móvil, los lienzos van de uno en uno
    $('c-prev').hidden = $('c-next').hidden = total === 1;
    $('c-prev').disabled = current === 0;
    $('c-next').disabled = current === total - 1;
  }
  drawAlso();
  const files = total * (1 + extras(shownFormat(), also).length);
  $('c-save').textContent = files === 1 ? action : tr`Guardar los ${files} JPEG`;
  localStorage.setItem('canvas', JSON.stringify(settings));
  refresh();
}
const change = (o) => { Object.assign(settings, o); say(''); sync(); };
const go = (n) => { if (current + n >= 0 && current + n < pages()) { current += n; sync(); } };

$('c-format').append(...formatOptions());
$('c-format').onchange = () => {
  const f = FORMATS.find((x) => x.id === $('c-format').value);
  if (f) { also = swapped(shownFormat(), f.id, also); change({ w: f.w, h: f.h }); }
  else { $('c-own').hidden = false; $('c-w').focus(); $('c-safe').parentElement.hidden = true; refresh(); }
};
if ($('c-also')) $('c-also').append(...FORMATS.filter((f) => !f.print).map((f) => {
  const b = Object.assign(document.createElement('button'), { type: 'button', value: f.id, className: 'compact', textContent: f.label.match(/\d+:\d+/)[0], title: f.label });
  b.setAttribute('aria-label', f.label);
  b.onclick = () => { also = also.includes(f.id) ? also.filter((id) => id !== f.id) : [...also, f.id]; say(''); sync(); };
  return b;
}));
$('c-own').oninput = () => {
  const [w, h] = [$('c-w'), $('c-h')].map((i) => Number(i.value));
  if ([w, h].every((n) => Number.isInteger(n) && n >= 320 && n <= 4096)) change({ w, h });
  else say('Cada lado debe medir entre 320 y 4096 px');
};
$('c-fit').onchange = () => change({ fit: $('c-fit').value });
$('c-layout').onchange = () => { current = 0; change({ layout: $('c-layout').value }); };
$('c-gap').oninput = () => change({ gap: Number($('c-gap').value) });
$('c-margin').oninput = () => change({ margin: Number($('c-margin').value) });
$('c-background').onchange = () => change({ background: { white: '#ffffff', black: '#000000', blur: 'blur', color: '#e9e4da' }[$('c-background').value] });
$('c-color').oninput = () => change({ background: $('c-color').value });
$('c-safe').onchange = refresh;
$('c-guides').append(storyGuide());
if ($('c-prev')) { $('c-prev').onclick = () => go(-1); $('c-next').onclick = () => go(1); }
$('c-close').onclick = () => $('canvas').close();
$('canvas').onclose = () => { photos = images = loaded = null; running = false; }; // cerrar detiene la tanda tras la foto en curso
$('canvas').onkeydown = (e) => {
  const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!move || ['INPUT', 'SELECT'].includes(e.target.tagName)) return;
  e.preventDefault();
  go(move);
};

// Mover una foto en su hueco, o soltarla en otro para intercambiarlas; doble clic la centra.
function cellAt(e) {
  const box = $('c-canvas').getBoundingClientRect(), k = settings.w / box.width;
  const px = (e.clientX - box.left) * k, py = (e.clientY - box.top) * k;
  return cells(settings).findIndex(([x, y, w, h]) => px >= x && px < x + w && py >= y && py < y + h);
}
$('c-canvas').onpointerdown = (e) => {
  const from = cellAt(e), photo = group()[from], img = photo && loaded.get(photo.id);
  if (!e.isPrimary || !img) return; // un segundo dedo, el marco, o la foto aún no ha llegado
  const before = positions.get(photo.id), start = { ...settings, ...spot(photo) }, page = current;
  const k = start.w / $('c-canvas').getBoundingClientRect().width, view = $('c-canvas');
  view.setPointerCapture(e.pointerId);
  view.onpointermove = (m) => {
    if (m.pointerId !== e.pointerId) return;
    positions.set(photo.id, drag(img.naturalWidth, img.naturalHeight, start, (m.clientX - e.clientX) * k, (m.clientY - e.clientY) * k, cells(start)[from]));
    const to = cellAt(m);
    over = to >= 0 && to !== from ? to : null;
    refresh();
  };
  view.onpointerup = view.onpointercancel = (u) => {
    if (u.pointerId !== e.pointerId) return;
    view.onpointermove = view.onpointerup = view.onpointercancel = null;
    if (over != null && u.type === 'pointerup') {
      const a = page * each() + from, b = page * each() + over;
      [photos[a], photos[b]] = [photos[b], photos[a]];
      if (before) positions.set(photo.id, before); else positions.delete(photo.id);
    }
    over = null;
    sync();
  };
};
$('c-canvas').ondblclick = (e) => { const p = group()[cellAt(e)]; if (p) { positions.delete(p.id); refresh(); } };
$('c-center').onclick = () => { for (const p of group()) positions.delete(p.id); refresh(); };

$('c-form').onsubmit = async (e) => {
  e.preventDefault();
  if (running) return;
  running = true;
  $('c-save').disabled = true;
  // Todo se fija al empezar: lo que se cambie mientras guarda no afecta a la tanda.
  const session = photos, lot = String(Date.now()), fixed = { ...settings }, errors = [];
  const sizes = [fixed, ...extras(shownFormat(), also).map(({ w, h }) => ({ ...fixed, w, h }))];
  const list = sizes.flatMap((canvas) => Array.from({ length: pages() }, (_, n) => ({ canvas, items: group(n).map((p) => ({ photo: p, ...spot(p) })) })));
  let done = 0, last;
  for (const { canvas, items } of list) {
    if (photos !== session) break;
    say(tr`Guardando ${done + errors.length + 1} de ${list.length}…`);
    try { last = await save(items, canvas, $('c-dest')?.value, lot); done++; }
    catch (err) { errors.push(`${items[0].photo.name}: ${err.message}`); }
  }
  $('c-save').disabled = false;
  if (photos !== session) return;
  running = false;
  if (done && $('c-dest')) { localStorage.setItem('export-dest', $('c-dest').value); $('c-folder').hidden = false; }
  say(errors.length ? tr`${done} guardadas. ${errors.slice(0, 3).join('; ')}` : list.length === 1 ? last.message ?? tr`Guardada como ${last.name}` : tr`${done} lienzos guardados`);
};

/** `single`: todas las fotos van en un solo lienzo, como en el móvil. */
export function openCanvas(options) {
  ({ url, save, action = tr('Guardar JPEG') } = options);
  photos = [...options.photos]; // el orden puede cambiar al intercambiarlas
  current = 0; running = false; over = null; images = new Map(); loaded = new Map(); positions = new Map();
  const fits = (l) => (options.single ? l.cells.length === photos.length : photos.length % l.cells.length === 0);
  const shown = LAYOUTS.filter((l) => !options.single || fits(l));
  $('c-layout').replaceChildren(...shown.map((l) => {
    const n = l.cells.length;
    return Object.assign(new Option(fits(l) ? l.label : tr`${l.label} · marca ${n}, ${2 * n}, ${3 * n}… fotos`, l.id), { disabled: !fits(l) });
  }));
  $('c-layout').parentElement.hidden = shown.length === 1;
  if (!shown.some((l) => l.id === settings.layout && fits(l))) settings.layout = shown[0].id;
  if ($('c-dest')) { $('c-dest').value = options.dest; $('c-folder').hidden = true; }
  $('c-save').disabled = false;
  say('');
  $('canvas').showModal();
  sync();
}
