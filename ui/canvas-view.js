// Ventana de lienzos: una foto por lienzo, con los mismos ajustes para toda la tanda.
import { FORMATS, cover, drag, place } from './canvas.js';

const $ = (id) => document.getElementById(id);
const DEFAULTS = { w: 1080, h: 1350, fit: 'whole', margin: 5, background: '#ffffff' };
const STORY_FREE = 0.13; // franja de arriba y de abajo que la interfaz de Instagram suele tapar en una historia
const LOADING = 'Cargando la foto…';
let photos, url, save, action, current, shown, images, positions, settings, pending, running;

try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('canvas') ?? '{}') }; } catch { settings = { ...DEFAULTS }; }

const now = () => ({ ...settings, ...(positions.get(photos[current].id) ?? { x: 0.5, y: 0.5 }) });
const say = (t) => { $('c-status').textContent = t; };
const refresh = () => { pending ??= requestAnimationFrame(() => { pending = null; draw(); }); };

function image(photo) {
  if (!images.has(photo.id)) {
    const i = new Image();
    images.set(photo.id, new Promise((ok, no) => { i.onload = () => ok(i); i.onerror = () => no(new Error('No puedo leer esta foto')); }));
    i.src = url(photo);
  }
  return images.get(photo.id);
}
async function draw() {
  const photo = photos?.[current];
  if (!photo) return;
  const view = $('c-canvas'), g = view.getContext('2d');
  const fitView = (c) => { if (view.width !== c.w || view.height !== c.h) Object.assign(view, { width: c.w, height: c.h }); };
  if (shown !== photo) { // el lienzo vacío, mientras llega la foto
    const c = now();
    fitView(c);
    g.fillStyle = c.background === 'blur' ? '#222222' : c.background;
    g.fillRect(0, 0, c.w, c.h);
    if (!running) say(LOADING);
  }
  let img;
  try { img = await image(photo); } catch (e) { say(e.message); return; }
  if (photos?.[current] !== photo) return; // se ha pasado a otra mientras cargaba
  shown = photo;
  if ($('c-status').textContent === LOADING) say('');
  const c = now();
  fitView(c);
  const { naturalWidth: w, naturalHeight: h } = img;
  g.imageSmoothingQuality = 'high';
  if (c.background === 'blur') {
    const s = 24 / Math.min(c.w, c.h);
    const tiny = Object.assign(document.createElement('canvas'), { width: Math.round(c.w * s), height: Math.round(c.h * s) });
    const t = tiny.getContext('2d');
    t.imageSmoothingQuality = 'high';
    t.drawImage(img, ...cover(w, h, c.w, c.h), 0, 0, tiny.width, tiny.height);
    g.drawImage(tiny, 0, 0, c.w, c.h);
    g.fillStyle = 'rgb(0 0 0 / 25%)';
  } else g.fillStyle = c.background;
  g.fillRect(0, 0, c.w, c.h);
  const { from, to } = place(w, h, c);
  g.drawImage(img, ...from, ...to);
  $('c-guides').hidden = !$('c-safe').checked || $('c-format').value !== 'story';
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
  $('c-margin-value').textContent = settings.margin ? `${settings.margin.toLocaleString('es')} %` : 'Sin marco';
  const plain = { '#ffffff': 'white', '#000000': 'black', blur: 'blur' }[settings.background];
  $('c-background').value = plain ?? 'color';
  $('c-color').hidden = !!plain;
  if (!plain) $('c-color').value = settings.background;
  $('c-title').textContent = photos.length === 1 ? photos[0].name : `${photos[current].name} · ${current + 1} de ${photos.length}`;
  if ($('c-prev')) { // en el móvil, los lienzos van de uno en uno
    $('c-prev').hidden = $('c-next').hidden = photos.length === 1;
    $('c-prev').disabled = current === 0;
    $('c-next').disabled = current === photos.length - 1;
  }
  $('c-save').textContent = photos.length === 1 ? action : `Guardar los ${photos.length} JPEG`;
  localStorage.setItem('canvas', JSON.stringify(settings));
  refresh();
}
const change = (o) => { Object.assign(settings, o); say(''); sync(); };
const go = (n) => { if (photos[current + n]) { current += n; sync(); } };

$('c-format').append(...FORMATS.map((f) => new Option(`${f.label} (${f.w} × ${f.h})`, f.id)), new Option('Otra medida…', 'own'));
$('c-format').onchange = () => {
  const f = FORMATS.find((x) => x.id === $('c-format').value);
  if (f) change({ w: f.w, h: f.h });
  else { $('c-own').hidden = false; $('c-w').focus(); $('c-safe').parentElement.hidden = true; refresh(); }
};
$('c-own').oninput = () => {
  const [w, h] = [$('c-w'), $('c-h')].map((i) => Number(i.value));
  if ([w, h].every((n) => Number.isInteger(n) && n >= 320 && n <= 4096)) change({ w, h });
  else say('Cada lado debe medir entre 320 y 4096 px');
};
$('c-fit').onchange = () => change({ fit: $('c-fit').value });
$('c-margin').oninput = () => change({ margin: Number($('c-margin').value) });
$('c-background').onchange = () => change({ background: { white: '#ffffff', black: '#000000', blur: 'blur', color: '#e9e4da' }[$('c-background').value] });
$('c-color').oninput = () => change({ background: $('c-color').value });
$('c-safe').onchange = refresh;
$('c-guides').style.setProperty('--free', `${STORY_FREE * 100}%`);
if ($('c-prev')) { $('c-prev').onclick = () => go(-1); $('c-next').onclick = () => go(1); }
$('c-close').onclick = () => $('canvas').close();
$('canvas').onclose = () => { photos = null; images = null; running = false; }; // cerrar detiene la tanda tras la foto en curso
$('canvas').onkeydown = (e) => {
  const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!move || ['INPUT', 'SELECT'].includes(e.target.tagName)) return;
  e.preventDefault();
  go(move);
};

// Mover la foto dentro del lienzo; doble clic la centra.
$('c-canvas').onpointerdown = async (e) => {
  if (!e.isPrimary || shown !== photos[current]) return; // un segundo dedo, o la foto aún no ha llegado
  const photo = photos[current], start = now(), box = $('c-canvas').getBoundingClientRect();
  const img = await image(photo).catch(() => null);
  if (!img) return;
  $('c-canvas').setPointerCapture(e.pointerId);
  $('c-canvas').onpointermove = (m) => {
    const k = start.w / box.width;
    positions.set(photo.id, drag(img.naturalWidth, img.naturalHeight, start, (m.clientX - e.clientX) * k, (m.clientY - e.clientY) * k));
    refresh();
  };
  $('c-canvas').onpointerup = $('c-canvas').onpointercancel = () => { $('c-canvas').onpointermove = null; };
};
$('c-center').onclick = $('c-canvas').ondblclick = () => { positions.delete(photos[current].id); refresh(); };

$('c-form').onsubmit = async (e) => {
  e.preventDefault();
  if (running) return;
  running = true;
  $('c-save').disabled = true;
  const list = photos, at = positions, errors = [], fixed = { ...settings };
  let done = 0, last;
  for (const p of list) {
    if (photos !== list) break;
    say(`Guardando ${done + errors.length + 1} de ${list.length}…`);
    try { last = await save(p, { ...fixed, ...(at.get(p.id) ?? { x: 0.5, y: 0.5 }) }, $('c-dest')?.value); done++; }
    catch (err) { errors.push(`${p.name}: ${err.message}`); }
  }
  $('c-save').disabled = false;
  if (photos !== list) return;
  running = false;
  if (done && $('c-dest')) localStorage.setItem('export-dest', $('c-dest').value);
  say(errors.length ? `${done} guardadas. ${errors.slice(0, 3).join('; ')}` : list.length === 1 ? last.message ?? `Guardada como ${last.name}` : `${done} lienzos guardados`);
};

export function openCanvas(options) {
  ({ photos, url, save, action = 'Guardar JPEG' } = options);
  current = 0; shown = null; running = false; images = new Map(); positions = new Map();
  if ($('c-dest')) $('c-dest').value = options.dest;
  $('c-save').disabled = false;
  say('');
  $('canvas').showModal();
  sync();
}
