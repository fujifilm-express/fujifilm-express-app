import { $, el, follow, make } from './dom.js';
import { sure } from './ask.js';
import { locale, tr } from './i18n.js';
import { applyMasks, needs, placing, readMap, warp } from './masks.js';
import { autoLight, neutral } from './auto-light.js';
import { setupBeforeAfter } from './before-after.js';
import { setupDouble } from './double-view.js';
import { setupHeal } from './heal-view.js';
import { setupSpread } from './spread-view.js';
import { drawHistogram, lost, markLost } from './histogram.js';
import { iconButton } from './icons.js';
import { afterRaw, setupRaw } from './raw-view.js';
import { setupMix } from './mix-view.js';
import { setupCrop } from './crop-view.js';
import { setupCurve } from './curve-view.js';
import { setupMasks } from './masks-view.js';
import { setupPace, setupPaint } from './retouch-paint.js';
import { setupStrips } from './retouch-strips.js';
import { setupRetouchZoom } from './retouch-zoom.js';
import { fill, setupTyping } from './sliders.js';
import { around as toneSpan } from './tone-range.js';
import { hazeOf } from './haze.js';
import { SIDE } from './level.js';
import { seenAt } from './focus-point.js';
import { lumaOf } from './detail.js';
import { ONCE, SLIDERS, applyTone, cleanEdit, cropPixels, restyle, flipped, frameSize, geometryOnly, inLayer, turned, snapshot, lookOf } from './develop.js';
const SIDES = [2400, 1500, 1000, 700, 450], WHOLE = 1500; // lados largos de las copias: ampliada, entera y mientras se arrastra
const paint = setupPaint(), pace = setupPace(), strips = setupStrips(), film = make('canvas');
let docked = false, aimed = null; // dónde enfocó la cámara, en la foto sin retocar
let start = {}, asked = false, situated, flat = {}, air = {}, copies = [], camera = [], hasRaw = false, whole = 0, shape, idle, turn = 0, shot = 0, onGo, busy = false, styles, trying = null, base, edit, saved, cropping, before, pending, frame, view, onSave, onFind, maps = {}, chosen = {}, past = [], next = [], settled, placed, flying = false, again = false;
/** La foto partiendo del RAF: llega con su luz ya puesta y ocupa el sitio de la de la cámara. */
const negative = setupRaw({
  say: (t) => tell(t),
  choose(on) { if (!camera.length) return; if (on) edit.raw = true; else delete edit.raw; sync(); settle(); },
  /** Si no se puede revelar y el retoque guardado no era en RAW, se sigue con el JPEG. */
  failed() {
    if (!start.raw || asked) return;
    const plain = (e) => { const { raw, ...rest } = e; return rest; }, text = (t) => JSON.stringify(plain(JSON.parse(t)));
    if (same(saved, start)) saved = {};
    start = {}; edit = plain(edit); settled = text(settled); past = past.map(text); next = next.map(text);
    sync();
  },
  ready(img, tones) { chosen = tones; copies = asNeeded(img, camera); reprint(); },
});
/** La foto de antes sigue en `base` hasta que se pinta la nueva: miden lo mismo, y lo que se está arrastrando la necesita. */
const reprint = () => { shot++; flat = {}; refresh(); };
/** El retoque que falta por aplicar: si la foto viene del RAF, sin su luz. */
const rest = (e) => (copies === camera ? e : afterRaw(e, chosen));
/** Lo encontrado en la foto y, si viene del RAF, los tonos de cada capa. */
const allMaps = () => (copies === camera ? maps : { ...maps, ...chosen });
const masks = setupMasks({ edit: () => edit, view: () => view, base: () => base, photoNow: () => camera, refresh: () => refresh(), sync: () => sync(), settle: () => settle(), find, leaveCrop: () => { picking(false); if (cropping || spots.active()) setCropping(false); } });
const spots = setupHeal({ edit: () => edit, view: () => view, base: () => base, sample: () => spots.photo(copies, whole), refresh: () => refresh(), sync: () => sync(), settle: () => settle() });
const second = setupDouble({ edit: () => edit, view: () => view, base: () => base, free: () => !cropping && !spots.active() && !masks.current() && !masks.aiming(), refresh: () => refresh(), sync: () => sync(), settle: () => settle() });
/** La copia `n` de la foto con lo que va antes de la luz: manchas tapadas y doble exposición. */
const ground = (n) => second.photo(spots.photo(copies, n), n, groundKey(n)), groundKey = (n) => JSON.stringify([turn, shot, n, edit.spots, second.key()]);
/** La bruma de una copia, que se mide una vez. */
function hazeIn(photo, key) {
  if (air.key !== key) air = { key, haze: hazeOf(pixelsOf(photo, key), 4, photo.width, photo.height) };
  return air.haze;
}
const zoom = setupRetouchZoom({ stage: $('r-stage'), box: $('r-fit'), button: $('r-zoom'), percent: $('r-percent'), refresh: () => refresh(), free: () => !cropping, picks: () => !masks.current(), aim: () => aimed && seenAt(aimed, edit)?.at });
const versus = setupBeforeAfter({ box: $('r-fit'), button: $('r-before'), free: () => !cropping && !before && copies.length > 0, whole: (on) => { before = on; refresh(); }, refresh: () => refresh() });
const framing = setupCrop({
  edit: () => edit, frame: () => copies[0] && frameSize(copies[0].width, copies[0].height, edit), active: () => !!cropping && !$('r-crop').hidden, // sin el marco a la vista, aún no
  look() {
    const from = copies[whole], k = Math.min(1, SIDE / Math.max(from.width, from.height)), [c] = copiesOf(from, [[Math.round(from.width * k), Math.round(from.height * k)]]), size = { w: c.width, h: c.height }, own = frameSize(size.w, size.h, edit);
    return { luma: lumaOf(warp(c.getContext('2d').getImageData(0, 0, size.w, size.h).data, size, (edit.turns ?? 0) * 90 + (edit.angle ?? 0), own, cropPixels(own, null)), 4), w: own.w, h: own.h };
  },
  say: (t) => tell(t), done: () => setCropping(false), refresh: () => refresh(), sync: () => sync(), settle: () => settle(),
});
/** Pide al motor lo que cubre el cielo, el sujeto o un objeto. Se guarda mientras la foto siga abierta. */
async function find(what) {
  const own = maps, answer = own[what] ? null : await onFind(what);
  if (answer?.byteLength) own[what] = readMap(answer);
  refresh();
}
/** Lo que se está ajustando: la capa elegida o toda la foto. */
const own = () => masks.current()?.tone ?? edit, moved = () => { masks.touched(); changed(); refresh(); };
const mix = setupMix({ edit: own, refresh: moved, settle: () => settle() });
const bend = setupCurve({ edit: own, refresh: moved, settle: () => settle() });
const target = (s) => (inLayer(s) ? own() : edit);

const same = (a, b) => JSON.stringify(cleanEdit(a)) === JSON.stringify(cleanEdit(b));
const refresh = () => { pending ??= requestAnimationFrame(() => { pending = null; draw(false); }); };
const show = (s) => { const v = target(s)[s.key] ?? 0; return `${v > 0 ? '+' : ''}${v.toLocaleString(locale, { maximumFractionDigits: 2 })}`.replace('-', '−'); };

for (const group of ['Luz', 'Color', 'Detalle', 'Efectos', 'Encuadre']) {
  const box = $(`r-${group.toLowerCase()}`);
  for (const s of SLIDERS.filter((x) => x.group === group)) {
    const label = el('label', 'slider');
    const input = Object.assign(el('input'), { type: 'range', min: s.min, max: s.max, step: s.step, id: `r-${s.key}` });
    input.oninput = () => { target(s)[s.key] = Number(input.value); masks.touched(); fill(input); $(`rv-${s.key}`).textContent = show(s); changed(); refresh(); };
    input.onchange = () => settle();
    label.ondblclick = () => { target(s)[s.key] = 0; sync(); settle(); };
    label.append(el('span', '', s.label), Object.assign(el('output', '', '0'), { id: `rv-${s.key}` }), input);
    box.append(label);
  }
}

setupTyping($('r-right'));

/** Las esquinas del histograma: se encienden si hay zonas sin detalle y, al pulsarlas, las señalan en la foto. */
const ALARMS = [$('r-black'), $('r-burnt')];
const alarm = (b, on) => { b.setAttribute('aria-pressed', on); refresh(); };
for (const b of ALARMS) b.onclick = () => alarm(b, b.getAttribute('aria-pressed') !== 'true');
const alarms = () => { const on = ALARMS.some((b) => b.getAttribute('aria-pressed') !== 'true'); for (const b of ALARMS) alarm(b, on); };

/** Botones propios de una sección. */
const MORE = {
  Luz: () => Object.assign(el('button', '', tr('Auto')), {
    type: 'button', id: 'r-auto', title: tr('Ajusta la luz a esta foto'),
    onclick: (e) => {
      e.preventDefault();
      if (!copies.length) return;
      const c = camera.at(-1);
      for (const s of SLIDERS) if (s.group === 'Luz') delete edit[s.key];
      Object.assign(edit, autoLight(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, !!edit.raw));
      sync(); settle();
    },
  }),
  Color: () => {
    const b = iconButton('dropper', tr('Cuentagotas: pulsa algo gris o blanco'), (e) => { e.preventDefault(); masks.rest(); picking(dropping !== 'white' && 'white'); });
    b.id = 'r-pick';
    return b;
  },
  'Por color': () => {
    const b = iconButton('dropper', tr('Elige un color en la foto. Arrastra a los lados para la saturación, y arriba o abajo para la luz'), (e) => { e.preventDefault(); $('r-by-color').open = true; masks.rest(); picking(dropping !== 'mix' && 'mix'); });
    b.id = 'r-mix-pick';
    return b;
  },
};
let dropping = false;
/** Con el cuentagotas en la mano, el siguiente clic en la foto elige lo que debe quedar gris. */
/** `on` es lo que se toma de la foto: `white`, el blanco; `tone`, los tonos de la capa; `mix`, un color, y sigue en la mano. */
function picking(on) {
  dropping = on;
  $('r-pick').setAttribute('aria-pressed', on === 'white'); $('r-tone-pick').setAttribute('aria-pressed', on === 'tone'); $('r-mix-pick').setAttribute('aria-pressed', on === 'mix');
  $('r-stage').classList.toggle('pick', !!on);
  if (edit?.raw) refresh();
}
$('r-tone-pick').onclick = () => { masks.rest(); picking(dropping !== 'tone' && 'tone'); };
/** Los píxeles de la foto alrededor de un punto de la pantalla, antes de retocar. */
function around(e, r, photo = base) {
  const b = $('r-fit').getBoundingClientRect(), [x, y] = view.toBase((e.clientX - b.left) / b.width * view.w, (e.clientY - b.top) / b.height * view.h);
  return photo.getContext('2d').getImageData(Math.round(x) - r, Math.round(y) - r, 2 * r + 1, 2 * r + 1).data;
}
/** El color medio (0–255) de un punto cuando le toca a lo que se ajusta: con el retoque de la foto y las capas de debajo. */
function colorAt(e) {
  const r = 3, d = around(e, r), b = $('r-fit').getBoundingClientRect(), [size, degrees, own, crop] = situated, n = 2 * r + 1;
  const x = Math.round(crop.x + (e.clientX - b.left) / b.width * crop.w) - r, y = Math.round(crop.y + (e.clientY - b.top) / b.height * crop.h) - r;
  const layer = masks.current(), left = rest(edit);
  applyTone(d, 4, layer ? left : { ...left, mix: undefined });
  if (layer) applyMasks(d, size, degrees, own, { x, y, w: n, h: n }, left.masks.slice(0, edit.masks.indexOf(layer)), null, allMaps());
  return mean(d);
}
const mean = (d) => {
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3]) { n++; for (let c = 0; c < 3; c++) sum[c] += d[i + c]; }
  return n ? sum.map((v) => v / n) : null;
};
const lightAt = (e) => { const c = colorAt(e); return c && 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
/** Elige el color que se pulsa y, al arrastrar, lo ajusta. */
function takeColor(down) {
  const color = colorAt(down), pull = color && mix.take(color);
  $('r-status').textContent = pull ? '' : tr('Ahí no hay color: prueba en otro sitio.');
  if (pull) follow((e) => pull(e.clientX - down.clientX, e.clientY - down.clientY), () => settle());
}
/** Toma los tonos por donde pasa el puntero, hasta soltar. */
function takeTones(down) {
  let dark = 255, light = 0;
  const take = (e) => {
    const l = masks.current() && document.elementsFromPoint(e.clientX, e.clientY).includes($('r-fit')) ? lightAt(e) : null;
    if (l === null) return;
    dark = Math.min(dark, l); light = Math.max(light, l);
    masks.tones.put(toneSpan(dark, light));
  };
  take(down);
  follow(take, () => { picking(false); settle(); });
}
addEventListener('pointerdown', (e) => {
  if (!dropping || !$('r-stage').contains(e.target)) return;
  e.preventDefault(); e.stopPropagation();
  if (!view || !$('r-fit').contains(e.target)) return;
  if (dropping === 'tone') { takeTones(e); return; }
  if (dropping === 'mix') { takeColor(e); return; }
  const color = mean(around(e, 4, camera.find((c) => c.width === base.width))), found = color && neutral(color);
  $('r-status').textContent = found ? '' : tr('Prueba en un sitio menos claro y menos oscuro.');
  if (!found) return;
  for (const k in found) if (found[k]) edit[k] = found[k]; else delete edit[k];
  picking(false); sync(); settle();
}, true);
/** Cada sección, lo que mueve y su botón para dejarla como estaba. Se recuerda cuáles están abiertas. */
const OPEN = 'retoque-secciones', kept = JSON.parse(localStorage.getItem(OPEN) ?? '{}');
const SECTIONS = [...document.querySelectorAll('#r-adjust details')].map((box) => {
  const summary = box.querySelector('summary'), name = box.dataset.name;
  const keys = { 'Por color': ['mix'], Curva: ['curve'], 'Dos fotos': ['double'] }[name] ?? SLIDERS.filter((s) => s.group === name).map((s) => s.key);
  const button = iconButton('undo', tr`Restablecer ${summary.textContent}`, (e) => { e.preventDefault(); for (const k of keys) delete own()[k]; sync(); settle(); });
  const extra = Object.assign(el('span', 'extra')), more = MORE[name]?.();
  extra.append(button, ...(more ? [more] : []));
  // Cerrada, dice lo que lleva dentro: así se encuentra un ajuste sin abrirlas todas.
  const inside = SLIDERS.filter((s) => s.group === name).map((s) => s.label).join(', ');
  if (inside) summary.append(el('span', 'inside', inside));
  summary.append(extra);
  if (name in kept) box.open = kept[name];
  box.addEventListener('toggle', () => { kept[name] = box.open; localStorage.setItem(OPEN, JSON.stringify(kept)); });
  return () => { button.hidden = !keys.some((k) => own()[k]); };
});
const changed = () => { for (const show of SECTIONS) show(); };

function sync() {
  for (const s of SLIDERS) { fill($(`r-${s.key}`), target(s)[s.key] ?? 0); $(`rv-${s.key}`).textContent = show(s); }
  masks.sync();
  mix.sync();
  bend.sync();
  spots.sync();
  second.sync();
  negative.sync(edit);
  $('r-source').hidden = !!masks.current();
  $('r-second-box').hidden = !!masks.current();
  for (const id of ['r-auto', 'r-pick']) $(id).hidden = !!masks.current();
  for (const k of ONCE) $(`r-${k}`).parentElement.hidden = !!masks.current();
  if (dropping && dropping !== 'mix' && (dropping === 'tone') !== !!masks.current()) picking(false);
  $('r-adjust').hidden = !!cropping || spots.active(); $('r-frame').hidden = !cropping;
  $('r-stage').classList.toggle('cropping', !!cropping);
  $('r-tune').setAttribute('aria-pressed', !cropping && !spots.active()); $('r-crop-toggle').setAttribute('aria-pressed', !!cropping);
  framing.sync();
  changed();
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
const history = () => { $('r-undo').disabled = !past.length; $('r-redo').disabled = !next.length; styles.sync(); };
function step(from, to) {
  if (!from.length) return;
  to.push(settled);
  settled = from.pop();
  edit = JSON.parse(settled);
  masks.keep(); spots.keep();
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
  if (!ctrl && !e.altKey && e.target.tagName !== 'SELECT') {
    if (framing.key(e)) { e.preventDefault(); return; }
    if (e.key.toLowerCase() === 'n' && copies.length) { e.preventDefault(); if (!cropping) setCropping(true); framing.level(); return; }
    if (e.key.toLowerCase() === 'y') { e.preventDefault(); versus.toggle(); return; }
    if (e.key.toLowerCase() === 'f') { e.preventDefault(); $('r-clean').click(); return; }
    if (e.key.toLowerCase() === 'j') { e.preventDefault(); alarms(); return; }
    if (e.key.toLowerCase() === 'o' && masks.current()) { e.preventDefault(); $('r-show').click(); return; }
    if (/^[[\],.]$/.test(e.key) && masks.resize('].'.includes(e.key) ? 1 : -1)) { e.preventDefault(); return; }
    if (e.key === 'Delete' && spots.active() && spots.drop()) { e.preventDefault(); return; }
    if (e.key === 'Delete' && masks.current()) { e.preventDefault(); masks.drop(); return; }
  }
  if (e.key === 'Escape' && framing.rest()) { e.preventDefault(); return; }
  if (e.key === 'Escape' && !dropping && masks.rest()) { e.preventDefault(); return; }
  if (e.key === 'Escape' && !dropping && second.rest()) { e.preventDefault(); return; }
  if (e.key === 'Escape' && dropping) { e.preventDefault(); picking(false); return; }
  if (ctrl && !e.shiftKey && !e.altKey && /^[cv]$/i.test(e.key) && !e.target.matches('input:not([type=range]),select,textarea') && getSelection().isCollapsed) { e.preventDefault(); if (e.key.toLowerCase() === 'c') copyLook(); else pasteLook(); return; }
  if (ctrl && /^Arrow(Left|Right)$/.test(e.key)) { e.preventDefault(); go(e.key === 'ArrowLeft' ? -1 : 1); return; }
  if (!ctrl || !/^[zy]$/i.test(e.key)) return;
  e.preventDefault(); e.stopPropagation();
  (e.key.toLowerCase() === 'y' || e.shiftKey ? $('r-redo') : $('r-undo')).click();
});

/** Los píxeles de una copia, que se guardan mientras no cambie: leerlos cuesta más que corregir la perspectiva. */
function pixelsOf(photo, key) {
  if (flat.key !== key) flat = { key, data: photo.getContext('2d').getImageData(0, 0, photo.width, photo.height).data };
  return flat.data;
}
/** La foto a varios tamaños: cada uno sale del anterior, que es más rápido que volver a la grande. */
function copiesOf(img, sizes) {
  let from = img;
  return sizes.map(([width, height]) => {
    const c = make('canvas', { width, height }), ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(from, 0, 0, width, height);
    from = c;
    return c;
  });
}
/** Las mismas copias de otra foto, pero cada una se hace al usarla: al mover la luz solo se ve una. */
function asNeeded(img, like) {
  const list = [];
  like.forEach((c, i) => Object.defineProperty(list, i, { enumerable: true, configurable: true, get() {
    const value = c.width === img.width && c.height === img.height ? img : copiesOf(img, [[c.width, c.height]])[0];
    Object.defineProperty(list, i, { value });
    return value;
  } }));
  return list;
}
/** Pinta lo que haya que ver. Las cuentas van en franjas fuera de este hilo, a su tamaño salvo al mover el encuadre; si no se puede, aquí mismo, bajándolo mientras se arrastra. */
function draw(full) {
  clearTimeout(idle);
  if (!copies.length) return;
  if (flying) { again = true; return; }
  const live = strips.live, started = performance.now(), hid = before, shown = trying ?? edit;
  if (!shown.raw && copies !== camera) { copies = camera; reprint(); }
  const e = hid ? geometryOnly(edit) : rest(shown), list = e.masks ?? [];
  const cut = (photo) => { const f = frameSize(photo.width, photo.height, e); return [f, cropPixels(f, cropping ? null : e.crop)]; };
  // Si cambia el encuadre hay que situar de nuevo todas las máscaras: es lo único que baja un escalón mientras se mueve.
  const now = JSON.stringify([turn, { ...geometryOnly(e), spots: null, ...(cropping && { crop: null }) }, cropping]), moved = !!shape && shape !== now && list.length > 0;
  const drop = full === true ? 0 : live ? +moved : pace.drop(moved);
  shape = now;
  const { n, win: crop, scale: z } = zoom.place(camera.map((c) => cut(c)[1]), whole, drop);
  // Los tonos de una capa se toman de la foto sin la luz de las capas, que es donde se miden.
  negative.want(dropping === 'tone' ? { ...shown, masks: undefined } : shown, whole > 0 && n - drop >= whole);
  const photo = hid ? camera[n] : ground(n), [own, area] = cut(photo), degrees = (e.turns ?? 0) * 90 + (e.angle ?? 0), size = { w: photo.width, h: photo.height };
  const order = shown.masks ?? [], at = order.indexOf(masks.current()), healed = hid ? JSON.stringify([turn, 'camera', n]) : groundKey(n), tint = hid || trying ? null : list[order.indexOf(masks.tinted())] ?? null, next = { ...placing(size, degrees, own, crop), w: crop.w, h: crop.h };
  const key = JSON.stringify([healed, degrees, own, crop]);
  // Los tiradores y el recuadro no esperan a la foto, salvo que cambie el encuadre: entonces van juntos.
  const place = () => {
    base = photo; frame = own; view = next; situated = [size, degrees, own, crop];
    $('r-fit').style.width = `${crop.w * z}px`; $('r-fit').style.height = `${crop.h * z}px`;
    masks.draw(!cropping && !before && !trying); spots.draw(!before);
    $('r-crop').hidden = !cropping;
    if (!cropping) return;
    const c = edit.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    Object.assign($('r-crop').style, { left: `${c.x * 100}%`, top: `${c.y * 100}%`, width: `${c.w * 100}%`, height: `${c.h * 100}%` });
  };
  /** La foto encuadrada, dibujada en `to`. */
  const framed = (from, to) => {
    const ctx = to.getContext('2d', { willReadFrequently: to === film });
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(own.w / 2 - crop.x, own.h / 2 - crop.y);
    ctx.rotate(degrees * Math.PI / 180);
    if (own.flip) ctx.scale(-1, 1);
    ctx.drawImage(from, -from.width / 2, -from.height / 2);
    return ctx;
  };
  const job = {
    key, edit: e, area, masks: list, at: at < 0 ? null : at, place: [size, degrees, own, crop], tint, maps: allMaps(), rough: live && full !== true,
    haze: () => hazeIn(photo, healed),
    bent: (next.bent || degrees % 90 !== 0) && { key: healed, pixels: () => pixelsOf(photo, healed) },
    pixels() {
      if (next.bent) return warp(pixelsOf(photo, healed), size, degrees, own, crop);
      film.width = crop.w; film.height = crop.h;
      return framed(photo, film).getImageData(0, 0, crop.w, crop.h).data;
    },
  };
  const finish = (data) => {
    if (!hid && !tint) {
      drawHistogram($('r-histogram'), data);
      lost(data).forEach((v, i) => ALARMS[i].classList.toggle('lit', v));
      const [black, burnt] = ALARMS.map((b) => b.getAttribute('aria-pressed') === 'true');
      if (black || burnt) markLost(data, black, burnt);
    }
    const canvas = $('r-canvas');
    if (canvas.width !== crop.w || canvas.height !== crop.h) { canvas.width = crop.w; canvas.height = crop.h; }
    canvas.getContext('2d').putImageData(new ImageData(data, crop.w, crop.h), 0, 0);
    versus.draw(JSON.stringify([turn, n, degrees, own, crop]), (to) => {
      to.width = crop.w; to.height = crop.h;
      const raw = camera[n];
      if (!next.bent) return framed(raw, to);
      const data = photo === raw ? pixelsOf(photo, healed) : raw.getContext('2d').getImageData(0, 0, raw.width, raw.height).data;
      to.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(warp(data, size, degrees, own, crop)), crop.w, crop.h), 0, 0);
    });
    placed = key;
    place();
    $('retouch').classList.remove('fresh');
  };
  $('r-save').disabled = !drop && same(edit, saved);
  if (!live) {
    finish(paint.draw(job));
    if (full === true) pace.rest(); else pace.took(performance.now() - started);
    if (drop) idle = setTimeout(() => draw(true), 130);
    return;
  }
  if (placed === key && base) place();
  const mine = turn;
  flying = true;
  strips.draw(job).then((data) => { if (mine !== turn || !copies.length) return; finish(data); if ((drop || strips.behind) && !again) idle = setTimeout(() => draw(true), strips.behind ? 400 : 130); }, () => { again = true; }).finally(() => { flying = false; if (again) { again = false; refresh(); } });
}

function setCropping(on) {
  cropping = on;
  spots.open(false);
  if (on) { masks.select(null); zoom.reset(); picking(false); }
  sync();
}

$('r-crop-toggle').onclick = () => setCropping(true);
$('r-heal').onclick = () => { masks.select(null); picking(false); setCropping(false); spots.open(true); sync(); };
$('r-tune').onclick = $('r-crop-done').onclick = () => setCropping(false);
$('r-clean').onclick = () => { $('r-clean').setAttribute('aria-pressed', $('retouch').classList.toggle('clean')); refresh(); };
for (const [id, move] of [['r-turn', turned], ['r-flip', flipped]]) $(id).onclick = () => { edit = move(edit); sync(); settle(); };
$('r-reset').onclick = () => { edit = { ...start }; masks.select(null); setCropping(false); settle(); };
/** Lo guardado es una copia: los controles cambian `edit` sin crear otro, y lo que se toque mientras se guarda sigue pendiente. */
async function keep() {
  const now = snapshot(edit);
  await onSave(now);
  saved = snapshot(now);
  if (onGo) spread.show(onGo.strip(), onGo.id);
}
async function store() {
  try { await keep(); if (docked) { $('r-status').textContent = tr('Guardado'); refresh(); } return true; } catch (e) { $('r-status').textContent = e.message; return false; }
}
/** Antes de cerrar la app: guarda lo que esté a medias, sin salir de la pantalla. Falso si no se ha podido. */
export const saveOpen = async () => !$('retouch').open || same(edit, saved) || store();
/** Como paso de la app, al irse a otro se guarda solo. Falso si no se ha podido. */
export async function leaveDocked() {
  if (!$('retouch').open || !docked) return true;
  if (!same(edit, saved) && !await store()) return false;
  $('retouch').close();
  return true;
}
$('r-save').onclick = async () => {
  if (await store() && !docked) $('retouch').close();
};
/** Pasa a la foto anterior o siguiente. Lo que se haya cambiado se guarda antes. Solo se espera a que se guarde: mientras una foto carga ya se puede pasar a otra. */
async function go(d, id) {
  if (busy || (d ? !onGo?.can(d) : id === onGo?.id)) return;
  busy = true;
  try { if (!same(edit, saved)) await keep(); } catch (e) { tell(e.message); return; } finally { busy = false; }
  await onGo.to(d, id);
}
$('r-prev').onclick = () => go(-1);
$('r-next').onclick = () => go(1);
const leave = async () => { if (same(edit, saved) || await sure(tr('¿Salir sin guardar el retoque?'), tr('Salir sin guardar'))) $('retouch').close(); };
$('r-close').onclick = leave;
$('retouch').oncancel = (e) => { e.preventDefault(); if (dropping) picking(false); else if (!framing.rest()) leave(); };
$('retouch').onclose = () => { picking(false); clearTimeout(idle); base = shape = null; copies = camera = []; negative.begin(null, false); flat = {}; paint.clear(); strips.clear(); versus.clear(); spots.clear(); second.clear(); air = {}; spread.clear(); turn++; };
addEventListener('resize', refresh);

const tell = (t) => { $('r-status').textContent = t; };
/** Cambia el retoque por otro entero, como un paso que se puede deshacer. */
async function replace(e) {
  if (!copies.length) return;
  edit = e; masks.select(null); sync(); settle();
  await findAll();
}
/** La luz, el color y las capas que valen para cualquier foto. */
function copyable() {
  const look = lookOf(edit);
  if (Object.keys(look).length) return look;
  tell(tr('Cambia antes la luz o el color.'));
  return null;
}
function copyLook() { const look = copyable(); if (look) { onGo.look.set(look); tell($('r-strip').childElementCount > 1 ? tr('Copiado. Marca otras fotos en la tira o ve a otra foto y pulsa «Pegar».') : tr('Retoque copiado')); $('r-paste').disabled = false; } }
const pasteLook = async () => { const look = onGo?.look.get(); if (look) { await replace(restyle(edit, { ...look, raw: look.raw && hasRaw })); if (!$('r-status').textContent) tell(tr('Retoque pegado')); } };
$('r-copy').onclick = copyLook; $('r-paste').onclick = pasteLook;
const spread = setupSpread({
  strip: $('r-strip'), foot: $('r-end'), pick: (id) => go(0, id), canBack: () => !!onGo?.look.spread(),
  async apply(ids) {
    const look = copyable();
    if (!look || busy) return false;
    busy = true;
    // Se guarda antes: guardar después quitaría la opción de deshacerlo en las otras.
    try { if (!same(edit, saved)) await keep(); tell(await onGo.look.apply(ids, look)); spread.show(onGo.strip(), onGo.id); refresh(); return true; } catch (e) { tell(e.message); return false; } finally { busy = false; }
  },
  async back() {
    const here = onGo.look.spread().includes(onGo.id);
    if (busy || (here && !same(edit, saved) && !await sure(tr('¿Deshacer también lo que estás cambiando en esta foto?'), tr('Deshacer')))) return;
    busy = true;
    try { const done = await onGo.look.back(); if (here) await onGo.to(0, onGo.id); else spread.show(onGo.strip(), onGo.id); tell(done); } catch (e) { tell(e.message); spread.show(onGo.strip(), onGo.id); } finally { busy = false; }
  },
});

/** Busca lo que falte para las máscaras automáticas y dice qué no se ha encontrado. */
async function findAll(from = edit, quiet = false) {
  const photo = camera[0], wanted = [...new Set((from.masks ?? []).flatMap(needs).filter((k) => !maps[k]))];
  if (!quiet) tell(wanted.length ? tr('Cargando las capas…') : '');
  if (!wanted.length) return;
  const answers = await Promise.allSettled(wanted.map(find));
  if (camera[0] === photo && !quiet) $('r-status').textContent = answers.filter((a) => a.reason).map((a) => `${a.reason.message}.`).join(' ');
}
/** Conecta los estilos guardados con el retoque abierto. */
export function useLooks(looks) {
  styles = looks.bind({
    edit: () => edit, say: tell, apply: replace, settle: () => settle(),
    wear: (e) => { edit = e; sync(); },
    show(e) { if (e === trying) return; trying = e; refresh(); if (e) findAll(e, true); },
  });
}

/** De dónde sale la segunda foto de una doble exposición. */
export const useLibrary = (library) => second.use(library);

/** `step`: es un paso de la app, bajo su cabecera, y no una pantalla de la que volver. */
export async function openRetouch({ id, name, url, look = [], current, blank = {}, save, raf = false, focus, find: ask, go: around, step: inside = false }) {
  const mine = ++turn;
  onSave = save; onFind = ask; onGo = around; maps = {};
  start = blank; asked = !!current?.raw;
  saved = current ?? start;
  edit = structuredClone(saved);
  settled = JSON.stringify(edit); past = []; next = [];
  view = null; second.begin(id, around?.near);
  base = shape = aimed = null; copies = camera = []; clearTimeout(idle);
  hasRaw = raf; negative.begin(id, raf, around?.ahead);
  for (const [id, d] of [['r-prev', -1], ['r-next', 1]]) $(id).disabled = !around?.can(d);
  $('r-title').textContent = name;
  $('r-save').disabled = true;
  $('r-status').textContent = tr('Cargando…');
  $('r-wait').style.backgroundImage = look.map((u) => `url("${u}")`).join();
  $('retouch').classList.add('fresh');
  framing.begin();
  if (!$('retouch').open) {
    docked = inside;
    $('retouch').classList.toggle('docked', docked);
    zoom.reset();
    if (docked) $('retouch').show(); else $('retouch').showModal();
    $('retouch').focus(); // si no, el foco empieza en «Volver» e Intro lo pulsa
  }
  masks.select(null);
  setCropping(false);
  styles.fill(); history(); $('r-paste').disabled = !around?.look.get();
  spread.show(around?.strip() ?? [], around?.id);
  const img = Object.assign(new Image(), { src: url });
  try { await img.decode(); } catch { if (mine === turn) $('r-status').textContent = tr('No puedo cargar esta foto. Comprueba que su disco está conectado'); return; }
  if (mine !== turn) return; // ya se ha pasado a otra
  const long = Math.max(img.naturalWidth, img.naturalHeight), sides = [...new Set(SIDES.map((v) => Math.min(v, long)))];
  copies = camera = copiesOf(img, sides.map((side) => [img.naturalWidth, img.naturalHeight].map((v) => Math.round(v * side / long))));
  whole = Math.max(0, sides.findIndex((v) => v <= WHOLE));
  base = copies[whole];
  refresh();
  focus?.(img).then((at) => { if (mine === turn) aimed = at; });
  await findAll();
}
