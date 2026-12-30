import { applyMasks, placing, readMap } from './masks.js';
import { setupMasks } from './masks-view.js';
import { SLIDERS, applyTone, centeredCrop, cleanEdit, cropPixels, dragCrop, frameSize, geometryOnly, turnCrop } from './develop.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const SIZE = 1500; // lado largo de la vista previa
let fillLooks, base, edit, saved, cropping, before, pending, frame, view, onSave, onFind, maps = {}, past = [], next = [], settled;
const masks = setupMasks({ edit: () => edit, view: () => view, base: () => base, refresh: () => refresh(), sync: () => sync(), settle: () => settle(), find });
/** Pide al motor lo que cubre el cielo o el sujeto. Se guarda mientras la foto siga abierta. */
async function find(what) {
  const own = maps, answer = own[what] ? null : await onFind(what);
  if (answer) own[what] = readMap(answer);
  refresh();
}
/** Lo que mueven los controles de luz y color: la foto o la máscara elegida. */
const target = (s) => (s.group === 'Encuadre' ? edit : masks.current()?.tone ?? edit);

const same = (a, b) => JSON.stringify(cleanEdit(a)) === JSON.stringify(cleanEdit(b));
const refresh = () => { pending ??= requestAnimationFrame(() => { pending = null; draw(); }); };
const show = (s) => { const v = target(s)[s.key] ?? 0; return `${v > 0 ? '+' : ''}${v.toLocaleString('es', { maximumFractionDigits: 2 })}`.replace('-', '−'); };

for (const group of ['Luz', 'Color', 'Encuadre']) {
  const box = $(`r-${group.toLowerCase()}`);
  for (const s of SLIDERS.filter((x) => x.group === group)) {
    const label = el('label', 'slider');
    const input = Object.assign(el('input'), { type: 'range', min: s.min, max: s.max, step: s.step, id: `r-${s.key}` });
    input.oninput = () => { target(s)[s.key] = Number(input.value); masks.touched(); $(`rv-${s.key}`).textContent = show(s); refresh(); };
    input.onchange = () => settle();
    label.ondblclick = () => { target(s)[s.key] = 0; sync(); settle(); };
    label.append(el('span', '', s.label), Object.assign(el('output', '', '0'), { id: `rv-${s.key}` }), input);
    box.append(label);
  }
}

function sync() {
  for (const s of SLIDERS) { $(`r-${s.key}`).value = target(s)[s.key] ?? 0; $(`rv-${s.key}`).textContent = show(s); }
  masks.sync();
  $('r-frame').hidden = !!masks.current();
  refresh();
}
/** Apunta el último cambio para poder deshacerlo. */
function settle() {
  const now = JSON.stringify(edit);
  if (now === settled) return;
  past.push(settled);
  if (past.length > 100) past.shift();
  settled = now; next = [];
  history();
}
const history = () => { $('r-undo').disabled = !past.length; $('r-redo').disabled = !next.length; };
function step(from, to) {
  if (!from.length) return;
  to.push(settled);
  settled = from.pop();
  edit = JSON.parse(settled);
  masks.keep();
  history(); sync();
}
$('r-undo').onclick = () => step(past, next);
$('r-redo').onclick = () => step(next, past);
$('retouch').addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || !/^[zy]$/i.test(e.key)) return;
  e.preventDefault(); e.stopPropagation();
  (e.key.toLowerCase() === 'y' || e.shiftKey ? $('r-redo') : $('r-undo')).click();
});

function draw() {
  if (!base) return;
  const e = before ? geometryOnly(edit) : edit;
  frame = frameSize(base.width, base.height, e);
  const crop = cropPixels(frame, cropping ? null : e.crop);
  const canvas = $('r-canvas');
  canvas.width = crop.w; canvas.height = crop.h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(frame.w / 2 - crop.x, frame.h / 2 - crop.y);
  ctx.rotate(((e.turns ?? 0) * 90 + (e.angle ?? 0)) * Math.PI / 180);
  ctx.drawImage(base, -base.width / 2, -base.height / 2);
  const pixels = ctx.getImageData(0, 0, crop.w, crop.h);
  applyTone(pixels.data, 4, e);
  const degrees = (e.turns ?? 0) * 90 + (e.angle ?? 0), size = { w: base.width, h: base.height };
  view = { ...placing(size, degrees, frame, crop), w: crop.w, h: crop.h };
  applyMasks(pixels.data, size, degrees, frame, crop, e.masks ?? [], before ? null : masks.tinted(), maps);
  ctx.putImageData(pixels, 0, 0);
  // El lienzo se ajusta al hueco sin deformarse; el marco de recorte se coloca encima.
  const room = $('r-stage').getBoundingClientRect(), z = Math.min((room.width - 40) / crop.w, (room.height - 40) / crop.h);
  $('r-fit').style.width = `${crop.w * z}px`; $('r-fit').style.height = `${crop.h * z}px`;
  masks.draw(!cropping && !before);
  $('r-crop').hidden = !cropping;
  if (cropping) {
    const c = edit.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    Object.assign($('r-crop').style, { left: `${c.x * 100}%`, top: `${c.y * 100}%`, width: `${c.w * 100}%`, height: `${c.h * 100}%` });
  }
  $('r-save').disabled = same(edit, saved);
}

/** Proporción elegida, en coordenadas normalizadas del marco. */
function ratio() {
  const v = $('r-ratio').value;
  if (!v) return null;
  const px = v === 'original' ? frame.w / frame.h : v.split(':').reduce((a, b) => a / b);
  return (px * frame.h) / frame.w;
}
function setCropping(on) {
  cropping = on;
  if (on) masks.select(null);
  $('r-crop-toggle').setAttribute('aria-pressed', on);
  $('r-crop-toggle').textContent = on ? 'Terminar recorte' : 'Recortar';
  refresh();
}

$('r-crop').onpointerdown = (down) => {
  down.preventDefault();
  const box = $('r-fit').getBoundingClientRect(), corner = down.target.dataset.corner, start = edit.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const at = (e) => [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
  const [sx, sy] = at(down);
  $('r-crop').setPointerCapture(down.pointerId);
  $('r-crop').onpointermove = (e) => {
    const [x, y] = at(e);
    edit.crop = corner
      ? dragCrop(corner.includes('l') ? start.x + start.w : start.x, corner.includes('t') ? start.y + start.h : start.y, x, y, ratio())
      : { ...start, x: Math.min(1 - start.w, Math.max(0, start.x + x - sx)), y: Math.min(1 - start.h, Math.max(0, start.y + y - sy)) };
    refresh();
  };
  $('r-crop').onpointerup = $('r-crop').onpointercancel = () => { $('r-crop').onpointermove = null; settle(); };
};
$('r-crop').onkeydown = (e) => {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!d || !edit.crop) return;
  e.preventDefault();
  const c = edit.crop;
  edit.crop = { ...c, x: Math.min(1 - c.w, Math.max(0, c.x + d[0] / 100)), y: Math.min(1 - c.h, Math.max(0, c.y + d[1] / 100)) };
  refresh(); settle();
};
$('r-crop-toggle').onclick = () => setCropping(!cropping);
$('r-ratio').onchange = () => { const r = ratio(); if (r) edit.crop = centeredCrop(r); setCropping(true); settle(); };
$('r-turn').onclick = () => { edit.turns = ((edit.turns ?? 0) + 1) % 4; edit.crop = turnCrop(edit.crop); refresh(); settle(); };
$('r-reset').onclick = () => { edit = {}; masks.select(null); $('r-ratio').value = ''; setCropping(false); sync(); settle(); };
const compare = (on) => () => { before = on; refresh(); };
$('r-before').onpointerdown = compare(true);
$('r-before').onpointerup = $('r-before').onpointerleave = $('r-before').onblur = compare(false);
$('r-before').onkeydown = (e) => { if (e.key === ' ' || e.key === 'Enter') compare(true)(); };
$('r-before').onkeyup = compare(false);
$('r-save').onclick = async () => {
  try { await onSave(cleanEdit(edit)); saved = edit; $('retouch').close(); } catch (e) { $('r-status').textContent = e.message; }
};
const leave = () => { if (same(edit, saved) || confirm('¿Salir sin guardar el retoque?')) $('retouch').close(); };
$('r-close').onclick = leave;
$('retouch').oncancel = (e) => { e.preventDefault(); leave(); };
$('retouch').onclose = () => { base = null; };
addEventListener('resize', refresh);

/** Busca lo que falte para las máscaras automáticas y dice qué no se ha encontrado. */
async function findAll() {
  const photo = base, wanted = [...new Set((edit.masks ?? []).filter((m) => m.what && !maps[m.what]).map((m) => m.what))];
  $('r-status').textContent = wanted.length ? 'Cargando las máscaras…' : '';
  if (!wanted.length) return;
  const answers = await Promise.allSettled(wanted.map(find));
  if (base === photo) $('r-status').textContent = answers.filter((a) => a.reason).map((a) => `${a.reason.message}.`).join(' ');
}
/** Conecta los estilos guardados con el retoque abierto. */
export function useLooks(looks) {
  fillLooks = looks.bind({
    edit: () => edit, say: (t) => { $('r-status').textContent = t; },
    async apply(e) { if (!base) return; edit = e; masks.select(null); sync(); settle(); await findAll(); },
  });
}

export async function openRetouch({ name, url, current, save, find: ask }) {
  onSave = save; onFind = ask; maps = {};
  saved = current ?? {};
  edit = structuredClone(saved);
  settled = JSON.stringify(edit); past = []; next = [];
  view = null;
  base = null;
  $('r-title').textContent = name;
  $('r-status').textContent = 'Cargando…';
  $('r-ratio').value = '';
  $('retouch').showModal();
  masks.select(null);
  setCropping(false);
  fillLooks(); history(); sync();
  const img = Object.assign(new Image(), { src: url });
  try { await img.decode(); } catch { $('r-status').textContent = 'No puedo cargar esta foto.'; return; }
  const z = Math.min(1, SIZE / Math.max(img.naturalWidth, img.naturalHeight));
  base = Object.assign(document.createElement('canvas'), { width: Math.round(img.naturalWidth * z), height: Math.round(img.naturalHeight * z) });
  const ctx = base.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, base.width, base.height);
  refresh();
  await findAll();
}
