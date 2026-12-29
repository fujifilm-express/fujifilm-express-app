import { SLIDERS, applyTone, centeredCrop, cleanEdit, cropPixels, dragCrop, frameSize, toneOnly, geometryOnly, turnCrop } from './develop.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const SIZE = 1500; // lado largo de la vista previa
let base, edit, saved, cropping, before, pending, frame, onSave;

const same = (a, b) => JSON.stringify(cleanEdit(a)) === JSON.stringify(cleanEdit(b));
const refresh = () => { pending ??= requestAnimationFrame(() => { pending = null; draw(); }); };
const show = (s) => { const v = edit[s.key] ?? 0; return `${v > 0 ? '+' : ''}${v.toLocaleString('es', { maximumFractionDigits: 2 })}`.replace('-', '−'); };

for (const group of ['Luz', 'Color', 'Encuadre']) {
  const box = $(`r-${group.toLowerCase()}`);
  for (const s of SLIDERS.filter((x) => x.group === group)) {
    const label = el('label', 'slider');
    const input = Object.assign(el('input'), { type: 'range', min: s.min, max: s.max, step: s.step, id: `r-${s.key}` });
    input.oninput = () => { edit[s.key] = Number(input.value); $(`rv-${s.key}`).textContent = show(s); refresh(); };
    label.ondblclick = () => { edit[s.key] = 0; sync(); };
    label.append(el('span', '', s.label), Object.assign(el('output', '', '0'), { id: `rv-${s.key}` }), input);
    box.append(label);
  }
}

function sync() {
  for (const s of SLIDERS) { $(`r-${s.key}`).value = edit[s.key] ?? 0; $(`rv-${s.key}`).textContent = show(s); }
  refresh();
}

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
  ctx.putImageData(pixels, 0, 0);
  // El lienzo se ajusta al hueco sin deformarse; el marco de recorte se coloca encima.
  const room = $('r-stage').getBoundingClientRect(), z = Math.min((room.width - 40) / crop.w, (room.height - 40) / crop.h);
  $('r-fit').style.width = `${crop.w * z}px`; $('r-fit').style.height = `${crop.h * z}px`;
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
  $('r-crop').onpointerup = $('r-crop').onpointercancel = () => { $('r-crop').onpointermove = null; };
};
$('r-crop').onkeydown = (e) => {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!d || !edit.crop) return;
  e.preventDefault();
  const c = edit.crop;
  edit.crop = { ...c, x: Math.min(1 - c.w, Math.max(0, c.x + d[0] / 100)), y: Math.min(1 - c.h, Math.max(0, c.y + d[1] / 100)) };
  refresh();
};
$('r-crop-toggle').onclick = () => setCropping(!cropping);
$('r-ratio').onchange = () => { const r = ratio(); if (r) edit.crop = centeredCrop(r); setCropping(true); };
$('r-turn').onclick = () => { edit.turns = ((edit.turns ?? 0) + 1) % 4; edit.crop = turnCrop(edit.crop); refresh(); };
$('r-reset').onclick = () => { edit = {}; $('r-ratio').value = ''; setCropping(false); sync(); };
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

export async function openRetouch({ name, url, current, save }) {
  onSave = save;
  saved = current ?? {};
  edit = structuredClone(saved);
  base = null;
  $('r-title').textContent = name;
  $('r-status').textContent = 'Cargando…';
  $('r-ratio').value = '';
  $('retouch').showModal();
  setCropping(false);
  sync();
  const img = Object.assign(new Image(), { src: url });
  try { await img.decode(); } catch { $('r-status').textContent = 'No puedo cargar esta foto.'; return; }
  const z = Math.min(1, SIZE / Math.max(img.naturalWidth, img.naturalHeight));
  base = Object.assign(document.createElement('canvas'), { width: Math.round(img.naturalWidth * z), height: Math.round(img.naturalHeight * z) });
  const ctx = base.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, base.width, base.height);
  $('r-status').textContent = '';
  refresh();
}
export { toneOnly };
