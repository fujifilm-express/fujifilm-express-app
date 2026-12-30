import { applyMasks, placing, readMap } from './masks.js';
import { setupMasks } from './masks-view.js';
import { setupRetouchZoom } from './retouch-zoom.js';
import { SLIDERS, applyTone, centeredCrop, cleanEdit, cropPixels, dragCrop, frameSize, geometryOnly, turnCrop } from './develop.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const SIZE = 1500, LARGE = 2400; // lado largo de la vista previa, entera y ampliada
let small, large, turn = 0, onGo, busy = false, fillLooks, base, edit, saved, cropping, before, pending, frame, view, onSave, onFind, maps = {}, past = [], next = [], settled;
const masks = setupMasks({ edit: () => edit, view: () => view, base: () => base, photoNow: () => small, refresh: () => refresh(), sync: () => sync(), settle: () => settle(), find });
const zoom = setupRetouchZoom({ stage: $('r-stage'), box: $('r-fit'), button: $('r-zoom'), refresh: () => refresh(), free: () => !cropping, picks: () => !masks.current() });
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
// En el documento: tras un clic en la foto, el teclado ya no está en la ventana de retoque.
document.addEventListener('keyup', (e) => { if ($('retouch').open && e.key === ' ' && zoom.hold(false)) e.preventDefault(); });
document.addEventListener('keydown', (e) => {
  if (!$('retouch').open) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (e.key === ' ' && zoom.hold(true)) { e.preventDefault(); return; }
  if (!ctrl && !e.altKey && e.key.toLowerCase() === 'z' && e.target.tagName !== 'SELECT') { e.preventDefault(); zoom.toggle(); return; }
  if (ctrl && /^Arrow(Left|Right)$/.test(e.key)) { e.preventDefault(); go(e.key === 'ArrowLeft' ? -1 : 1); return; }
  if (!ctrl || !/^[zy]$/i.test(e.key)) return;
  e.preventDefault(); e.stopPropagation();
  (e.key.toLowerCase() === 'y' || e.shiftKey ? $('r-redo') : $('r-undo')).click();
});

function draw() {
  if (!small) return;
  const e = before ? geometryOnly(edit) : edit;
  const cut = (photo) => { const f = frameSize(photo.width, photo.height, e); return [f, cropPixels(f, cropping ? null : e.crop)]; };
  const { wide, win: crop, scale: z } = zoom.place(cut(small)[1], large && cut(large)[1]);
  base = wide ? large : small;
  [frame] = cut(base);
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
  if (on) { masks.select(null); zoom.reset(); }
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
/** Pasa a la foto anterior o siguiente. Lo que se haya cambiado se guarda antes. */
async function go(d) {
  if (busy || !onGo?.can(d)) return;
  busy = true;
  try { if (!same(edit, saved)) { await onSave(cleanEdit(edit)); saved = edit; } await onGo.to(d); } catch (e) { $('r-status').textContent = e.message; } finally { busy = false; }
}
$('r-prev').onclick = () => go(-1);
$('r-next').onclick = () => go(1);
const leave = () => { if (same(edit, saved) || confirm('¿Salir sin guardar el retoque?')) $('retouch').close(); };
$('r-close').onclick = leave;
$('retouch').oncancel = (e) => { e.preventDefault(); leave(); };
$('retouch').onclose = () => { base = small = large = null; turn++; };
addEventListener('resize', refresh);

/** Busca lo que falte para las máscaras automáticas y dice qué no se ha encontrado. */
async function findAll() {
  const photo = small, wanted = [...new Set((edit.masks ?? []).filter((m) => m.what && !maps[m.what]).map((m) => m.what))];
  $('r-status').textContent = wanted.length ? 'Cargando las máscaras…' : '';
  if (!wanted.length) return;
  const answers = await Promise.allSettled(wanted.map(find));
  if (small === photo) $('r-status').textContent = answers.filter((a) => a.reason).map((a) => `${a.reason.message}.`).join(' ');
}
/** Conecta los estilos guardados con el retoque abierto. */
export function useLooks(looks) {
  fillLooks = looks.bind({
    edit: () => edit, say: (t) => { $('r-status').textContent = t; },
    async apply(e) { if (!small) return; edit = e; masks.select(null); sync(); settle(); await findAll(); },
  });
}

export async function openRetouch({ name, url, current, save, find: ask, go: around }) {
  const mine = ++turn;
  onSave = save; onFind = ask; onGo = around; maps = {};
  saved = current ?? {};
  edit = structuredClone(saved);
  settled = JSON.stringify(edit); past = []; next = [];
  view = null;
  base = small = large = null;
  for (const [id, d] of [['r-prev', -1], ['r-next', 1]]) $(id).disabled = !around?.can(d);
  $('r-title').textContent = name;
  $('r-status').textContent = 'Cargando…';
  $('r-ratio').value = '';
  if (!$('retouch').open) { zoom.reset(); $('retouch').showModal(); }
  masks.select(null);
  setCropping(false);
  fillLooks(); history(); sync();
  const img = Object.assign(new Image(), { src: url });
  try { await img.decode(); } catch { if (mine === turn) $('r-status').textContent = 'No puedo cargar esta foto.'; return; }
  if (mine !== turn) return; // ya se ha pasado a otra
  const copy = (side) => {
    const z = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.naturalWidth * z), height: Math.round(img.naturalHeight * z) }), ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  };
  base = small = copy(SIZE);
  if (Math.max(img.naturalWidth, img.naturalHeight) > SIZE) large = copy(LARGE);
  refresh();
  await findAll();
}
