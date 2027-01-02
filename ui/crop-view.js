// Recorte en la pantalla de retoque: el marco, su proporción, el giro y el nivel.
import { clamp } from './num.js';
import { $, button, follow, make } from './dom.js';
import { iconButton } from './icons.js';
import { tr } from './i18n.js';
import { dragCrop, dragSide } from './develop.js';
import { leaning } from './level.js';

/** Proporciones, de pie. Tumbadas se leen al revés. */
const KINDS = ['', 'original', '1:1', '4:5', '3:4', '2:3', '9:16'], CLOSE = 0.01, SHORT = 12;
const WHOLE = { x: 0, y: 0, w: 1, h: 1 };
const sides = (kind, frame) => { const [a, b] = kind === 'original' ? [frame.w, frame.h] : kind.split(':').map(Number); return Math.max(a, b) / Math.min(a, b); };
/** Ancho entre alto, en partes del marco. Null si el recorte es libre. */
export const ratioOf = (kind, wide, frame) => (kind ? (wide ? sides(kind, frame) : 1 / sides(kind, frame)) * frame.h / frame.w : null);
/** El mayor recorte con esa proporción, lo más cerca que se pueda del centro del que hay. */
export function placed(ratio, from = null) {
  const c = from ?? WHOLE, w = Math.min(1, ratio), h = w / ratio;
  return { x: clamp(c.x + c.w / 2 - w / 2, 0, 1 - w), y: clamp(c.y + c.h / 2 - h / 2, 0, 1 - h), w, h };
}
/** El recorte tumbado si está de pie, y al revés, sobre su centro y del mismo tamaño si cabe. */
export function swapped(crop, frame) {
  const c = crop ?? WHOLE, pw = c.h * frame.h / frame.w, ph = c.w * frame.w / frame.h, k = Math.min(1, 1 / pw, 1 / ph), w = pw * k, h = ph * k;
  return { x: clamp(c.x + c.w / 2 - w / 2, 0, 1 - w), y: clamp(c.y + c.h / 2 - h / 2, 0, 1 - h), w, h };
}
/** Qué proporción tiene un recorte, o '' si ninguna. Si vale más de una, gana `now`. */
export function kindOf(crop, frame, now = '') {
  const r = crop.w * frame.w / (crop.h * frame.h), long = Math.max(r, 1 / r), fits = (k) => k && Math.abs(sides(k, frame) / long - 1) < CLOSE;
  return fits(now) ? now : KINDS.find(fits) ?? '';
}
/** Lo que se desvía una línea del eje más cercano, en grados. */
export function tilt(dx, dy) { const t = Math.atan2(dy, dx) * 180 / Math.PI; return t - 90 * Math.round(t / 90); }

/** `frame` da el tamaño de la foto encuadrada; `look`, su luz en pequeño, sin recortar, y `active`, si se está recortando con el marco a la vista. */
export function setupCrop({ edit, frame, look, say, active, done, refresh, sync, settle }) {
  let kind = '', wide = true, fresh = true, level = false;
  const ratio = () => ratioOf(kind, wide, frame()), stage = $('r-stage'), line = make('i', { id: 'r-line', hidden: true });
  stage.append(line);
  const chips = KINDS.map((k) => {
    const b = button('', '', () => { kind = k; if (k) edit().crop = placed(ratio(), edit().crop); sync(); settle(); });
    $('r-ratios').append(b);
    return [k, b];
  });
  const swap = () => { edit().crop = swapped(edit().crop, frame()); sync(); settle(); };
  $('r-ratios').append(Object.assign(iconButton('swap', tr('Tumbado o de pie (X)'), swap), { id: 'r-swap' }));
  $('r-crop-drop').onclick = () => { for (const k of ['crop', 'angle', 'vertical', 'horizontal']) delete edit()[k]; kind = ''; sync(); settle(); };
  const aim = (on) => { level = on; $('r-level').setAttribute('aria-pressed', on); stage.classList.toggle('pick', on); line.hidden = true; };
  $('r-level').onclick = () => aim(!level);
  /** Pone el ángulo como lo haría su control. */
  const turnTo = (v) => { const input = $('r-angle'); input.value = clamp(v, Number(input.min), Number(input.max)); input.dispatchEvent(new Event('input')); };
  $('r-level-auto').onclick = () => {
    if (!active()) return;
    aim(false);
    const { luma, w, h } = look(), by = leaning(luma, w, h);
    if (by === null) say(tr('No hay una línea clara por la que guiarse: trázala con «Nivelar».'));
    else if (Math.abs(by) < 0.15) say(tr('La foto ya está recta'));
    else { turnTo((edit().angle ?? 0) - by); settle(); }
  };

  // Con el nivel en la mano se traza una línea, por encima del marco.
  stage.addEventListener('pointerdown', (down) => {
    if (!level || !active() || down.button > 0) return;
    down.preventDefault(); down.stopPropagation();
    const b = stage.getBoundingClientRect();
    Object.assign(line.style, { left: `${down.clientX - b.left}px`, top: `${down.clientY - b.top}px`, width: '0' });
    line.hidden = false;
    let dx = 0, dy = 0;
    follow((e) => {
      dx = e.clientX - down.clientX; dy = e.clientY - down.clientY;
      line.style.width = `${Math.hypot(dx, dy)}px`; line.style.rotate = `${Math.atan2(dy, dx)}rad`;
    }, () => {
      line.hidden = true;
      if (Math.hypot(dx, dy) < SHORT) return;
      turnTo((edit().angle ?? 0) - tilt(dx, dy));
      aim(false); settle();
    });
  }, true);
  $('r-crop').onpointerdown = (down) => {
    down.preventDefault();
    const box = $('r-fit').getBoundingClientRect(), { corner, side } = down.target.dataset, start = edit().crop ?? WHOLE;
    const at = (e) => [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
    const [sx, sy] = at(down);
    $('r-crop').setPointerCapture(down.pointerId);
    $('r-crop').onpointermove = (e) => {
      const [x, y] = at(e);
      edit().crop = corner
        ? dragCrop(corner.includes('l') ? start.x + start.w : start.x, corner.includes('t') ? start.y + start.h : start.y, x, y, ratio())
        : side ? dragSide(start, side, x, y, ratio()) : { ...start, x: clamp(start.x + x - sx, 0, 1 - start.w), y: clamp(start.y + y - sy, 0, 1 - start.h) };
      refresh();
    };
    $('r-crop').onpointerup = $('r-crop').onpointercancel = () => { $('r-crop').onpointermove = null; sync(); settle(); };
  };
  // Fuera del recorte se gira la foto, alrededor del centro del recorte.
  stage.addEventListener('pointerdown', (down) => {
    if (!active() || down.button > 0 || down.target.closest('#r-crop')) return;
    down.preventDefault();
    const b = $('r-crop').getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height / 2;
    const at = (e) => Math.atan2(e.clientY - cy, e.clientX - cx);
    let last = at(down), angle = edit().angle ?? 0;
    stage.classList.add('turning');
    follow((e) => {
      const now = at(e);
      let by = now - last;
      if (by > Math.PI) by -= 2 * Math.PI; else if (by < -Math.PI) by += 2 * Math.PI;
      last = now; angle += by * 180 / Math.PI;
      turnTo(angle);
    }, () => { stage.classList.remove('turning'); settle(); });
  });
  $('r-crop').onkeydown = (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], c = edit().crop;
    if (!d || !c) return;
    e.preventDefault();
    edit().crop = { ...c, x: clamp(c.x + d[0] / 100, 0, 1 - c.w), y: clamp(c.y + d[1] / 100, 0, 1 - c.h) };
    refresh(); settle();
  };
  // Un botón pulsado con el ratón se queda con el foco, pero Intro es para terminar. Si se ha llegado con el tabulador, es suyo.
  let pointed = true;
  addEventListener('pointerdown', () => { pointed = true; }, true);
  addEventListener('keydown', (e) => { if (e.key === 'Tab') pointed = false; }, true);

  return {
    /** Una foto nueva: su proporción se lee de su recorte. */
    begin() { kind = ''; fresh = true; },
    sync() {
      if (!active() && level) aim(false);
      const f = frame(), c = edit().crop;
      if (!f) return;
      if (c) {
        if (fresh || kind) kind = kindOf(c, f, kind);
        const r = c.w * f.w / (c.h * f.h);
        if (Math.abs(r - 1) > CLOSE) wide = r > 1; // cuadrado, se queda como estaba
      } else { kind = ''; wide = f.w >= f.h; }
      fresh = false;
      for (const [k, b] of chips) {
        b.textContent = k === '' ? tr('Libre') : k === 'original' ? tr('Original') : wide ? k.split(':').reverse().join(':') : k;
        b.setAttribute('aria-pressed', k === kind);
      }
      $('r-crop-drop').hidden = !['crop', 'angle', 'vertical', 'horizontal'].some((k) => edit()[k]);
    },
    /** `X` cambia el sentido e `Intro` termina. Verdadero si la tecla era suya. */
    key(e) {
      if (!active()) return false;
      if (e.key.toLowerCase() === 'x') swap();
      else if (e.key === 'Enter' && (pointed || !e.target.closest('button'))) done();
      else return false;
      return true;
    },
    /** Coge o suelta el nivel. */
    level: () => aim(!level),
    /** Suelta el nivel. Verdadero si lo había en la mano. */
    rest() { const had = level; if (had) aim(false); return had; },
  };
}
