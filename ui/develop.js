import { clamp, smooth } from './num.js';
import { tr } from './i18n.js';
import { applyMix, cleanMix } from './color-mix.js';
import { cleanDouble } from './double.js';
import { cleanSpots } from './heal.js';
import { cleanMasks, travels } from './masks.js';
import { cleanCurve, curveAt } from './tone-curve.js';

// Matemática del retoque. La ejecutan el navegador (vista previa) y el servidor (exportación): mismo resultado en ambos.
export const SLIDERS = [
  { key: 'exposure', label: tr('Exposición'), min: -2, max: 2, step: 0.05, group: 'Luz' },
  { key: 'contrast', label: tr('Contraste'), min: -100, max: 100, step: 1, group: 'Luz' },
  { key: 'highlights', label: tr('Altas luces'), min: -100, max: 100, step: 1, group: 'Luz' },
  { key: 'shadows', label: tr('Sombras'), min: -100, max: 100, step: 1, group: 'Luz' },
  { key: 'whites', label: tr('Blancos'), min: -100, max: 100, step: 1, group: 'Luz' },
  { key: 'blacks', label: tr('Negros'), min: -100, max: 100, step: 1, group: 'Luz' },
  { key: 'temperature', label: tr('Temperatura'), min: -100, max: 100, step: 1, group: 'Color' },
  { key: 'tint', label: tr('Matiz'), min: -100, max: 100, step: 1, group: 'Color' },
  { key: 'saturation', label: tr('Saturación'), min: -100, max: 100, step: 1, group: 'Color' },
  { key: 'vibrance', label: tr('Viveza'), min: -100, max: 100, step: 1, group: 'Color' },
  { key: 'clarity', label: tr('Claridad'), min: -100, max: 100, step: 1, group: 'Detalle' },
  { key: 'sharpen', label: tr('Nitidez'), min: 0, max: 100, step: 1, group: 'Detalle' },
  { key: 'denoise', label: tr('Reducir ruido'), min: 0, max: 100, step: 1, group: 'Detalle' },
  { key: 'dehaze', label: tr('Quitar bruma'), min: 0, max: 100, step: 1, group: 'Detalle' },
  { key: 'blur', label: tr('Desenfoque'), min: 0, max: 100, step: 1, group: 'Efectos' },
  { key: 'mist', label: tr('Neblina'), min: 0, max: 100, step: 1, group: 'Efectos' },
  { key: 'vignette', label: tr('Viñeta'), min: -100, max: 100, step: 1, group: 'Efectos' },
  { key: 'grain', label: tr('Grano'), min: 0, max: 100, step: 1, group: 'Efectos' },
  { key: 'angle', label: tr('Enderezar'), min: -45, max: 45, step: 0.1, group: 'Encuadre' },
  { key: 'vertical', label: tr('Vertical'), min: -100, max: 100, step: 1, group: 'Encuadre' },
  { key: 'horizontal', label: tr('Horizontal'), min: -100, max: 100, step: 1, group: 'Encuadre' },
];
const TONE = [...SLIDERS.filter((s) => s.group !== 'Encuadre').map((s) => s.key), 'mix', 'curve'];
const MIN_CROP = 0.05;
/** Lo que solo se ajusta en toda la foto. */
export const ONCE = ['vignette', 'grain'];

function sliders(input, list) {
  const out = {};
  for (const { key, min, max, step } of list) {
    const v = input?.[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(tr('Retoque no válido'));
    const r = Number((Math.round(clamp(v, min, max) / step) * step).toFixed(2));
    if (r) out[key] = r;
  }
  return out;
}
/** Si un control vale también para una capa. La viñeta y el grano son de toda la foto. */
export const inLayer = (s) => s.group !== 'Encuadre' && !ONCE.includes(s.key);
/** El ajuste de una capa, validado. */
export function cleanTone(input) {
  const out = sliders(input, SLIDERS.filter(inLayer)), mix = cleanMix(input?.mix), bend = cleanCurve(input?.curve);
  return { ...out, ...(mix && { mix }), ...(bend && { curve: bend }) };
}
/** Copia validada que ya no cambia con el original: los controles del retoque modifican el suyo sin crear otro. */
export const snapshot = (edit) => structuredClone(cleanEdit(edit));

/** Cómo empieza el retoque de una foto sin tocar: en RAW si hay RAF. */
export const untouched = (formats) => (formats.includes('RAF') ? { raw: true } : {});
/** Valida y normaliza un retoque. Devuelve null si no cambia nada. */
export function cleanEdit(input) {
  const out = sliders(input, SLIDERS);
  const turns = input?.turns ?? 0;
  if (!Number.isInteger(turns)) throw new Error(tr('Retoque no válido'));
  if (((turns % 4) + 4) % 4) out.turns = ((turns % 4) + 4) % 4;
  if (input?.flip === true) out.flip = true;
  if (input?.raw === true) out.raw = true; // se parte del RAF y no del JPEG de la cámara
  if (input?.crop) {
    const c = ['x', 'y', 'w', 'h'].map((k) => input.crop[k]);
    if (c.some((v) => typeof v !== 'number' || !Number.isFinite(v))) throw new Error(tr('Recorte no válido'));
    const w = clamp(c[2], MIN_CROP, 1), h = clamp(c[3], MIN_CROP, 1);
    const round = (v) => Number(v.toFixed(5));
    const crop = { x: round(clamp(c[0], 0, 1 - w)), y: round(clamp(c[1], 0, 1 - h)), w: round(w), h: round(h) };
    if (crop.w < 0.9995 || crop.h < 0.9995) out.crop = crop;
  }
  const mix = cleanMix(input?.mix);
  if (mix) out.mix = mix;
  const bend = cleanCurve(input?.curve);
  if (bend) out.curve = bend;
  const spots = cleanSpots(input?.spots);
  if (spots.length) out.spots = spots;
  const double = cleanDouble(input?.double);
  if (double) out.double = double;
  const masks = cleanMasks(input?.masks);
  if (masks.length) out.masks = masks;
  return Object.keys(out).length ? out : null;
}
/** Solo luz y color: lo que tiene sentido copiar de una foto a otra. */
export const toneOnly = (edit) => Object.fromEntries(Object.entries(edit ?? {}).filter(([k]) => TONE.includes(k)));
const blank = (z) => (z.strokes ? { ...z, strokes: [] } : z);
/** Lo que un retoque puede llevar a otras fotos: luz, color y máscaras de sujeto, cielo o tonos, sin lo corregido a mano. */
export function portable(edit) {
  const masks = (edit?.masks ?? []).filter((m) => travels(m) && !m.off && Object.values(m.tone ?? {}).some(Boolean)).map(({ zones, ...m }) => { const found = (zones ?? []).filter(travels).map(blank); return { ...blank(m), ...(found.length && { zones: found }) }; });
  return { ...Object.fromEntries(Object.entries(toneOnly(edit)).filter(([, v]) => v)), ...(masks.length && { masks }) };
}
/** Lo que se copia de un retoque: lo que vale para otra foto y si parte del RAW. */
export const lookOf = (edit) => structuredClone({ ...portable(edit), ...(edit?.raw && { raw: true }) });
/** Un retoque con otra luz, color y máscaras automáticas. Conserva el encuadre y las máscaras puestas a mano. */
/** Un estilo con menos fuerza: de 0, nada, a 1, tal como se guardó. */
export function fade(look, part) {
  const lighter = ({ mix, curve, ...tone }) => ({ ...Object.fromEntries(Object.entries(tone).map(([k, v]) => [k, v * part])),
    ...(mix && { mix: Object.fromEntries(Object.entries(mix).map(([k, v]) => [k, v.map((n) => n * part)])) }),
    ...(curve && { curve: curve.map(([x, y]) => [x, x + (y - x) * part]) }) });
  const { masks, ...tone } = portable(look);
  return cleanEdit({ ...lighter(tone), ...(masks && { masks: masks.map((m) => ({ ...m, amount: (m.amount ?? 1) * part })) }) }) ?? {};
}
export function restyle(edit, look) {
  const { masks: found = [], ...tone } = portable(look), masks = [...found, ...(edit?.masks ?? []).filter((m) => !travels(m))];
  return structuredClone({ ...geometryOnly(edit), ...(look?.raw && { raw: true }), ...tone, ...(masks.length && { masks }) });
}
/** El encuadre, las manchas tapadas y la doble exposición: la foto sin luz, color ni máscaras. */
export const geometryOnly = (edit) => Object.fromEntries(Object.entries(edit ?? {}).filter(([k]) => !TONE.includes(k) && k !== 'masks'));

const BEND = 0.6; // con la perspectiva al máximo, cada borde crece o mengua un 30 %
/** Mayor marco con la proporción original que cabe en la imagen girada, sin esquinas vacías. Lleva también la perspectiva
 *  (`kx`, `ky`: cuánto cambia la escala por píxel) y si la foto está volteada: es lo que necesita `placing`. */
export function frameSize(width, height, edit) {
  const [w, h] = (edit?.turns ?? 0) % 2 ? [height, width] : [width, height], flip = edit?.flip ? { flip: true } : {};
  if (edit?.vertical || edit?.horizontal) {
    const k = BEND / 100 / Math.max(w, h), kx = (edit.horizontal ?? 0) * k, ky = -(edit.vertical ?? 0) * k, t = (edit.angle ?? 0) * Math.PI / 180, cos = Math.cos(t), sin = Math.sin(t);
    let f = 1;
    // Cada esquina del marco debe caer dentro de la foto por los cuatro lados.
    for (const x of [-w / 2, w / 2]) for (const y of [-h / 2, h / 2]) for (const [at, half] of [[cos * x + sin * y, w / 2], [cos * y - sin * x, h / 2]]) {
      const need = Math.abs(at) - half * (kx * x + ky * y);
      if (need > 0) f = Math.min(f, half / need);
    }
    return { w: Math.max(1, Math.floor(w * f)), h: Math.max(1, Math.floor(h * f)), kx, ky, ...flip };
  }
  const a = Math.abs((edit?.angle ?? 0) * Math.PI) / 180;
  const zoom = Math.cos(a) + Math.sin(a) * Math.max(w / h, h / w);
  return { w: Math.max(1, Math.floor(w / zoom)), h: Math.max(1, Math.floor(h / zoom)), ...flip };
}
export function cropPixels(frame, crop) {
  if (!crop) return { x: 0, y: 0, w: frame.w, h: frame.h };
  const x = Math.min(frame.w - 1, Math.round(crop.x * frame.w)), y = Math.min(frame.h - 1, Math.round(crop.y * frame.h));
  return { x, y, w: clamp(Math.round(crop.w * frame.w), 1, frame.w - x), h: clamp(Math.round(crop.h * frame.h), 1, frame.h - y) };
}

/** Recorte de un tirador: esquina fija (ax, ay), puntero (px, py). ratio = ancho/alto normalizado, o null si es libre. */
export function dragCrop(ax, ay, px, py, ratio) {
  const right = px >= ax, down = py >= ay;
  const maxW = right ? 1 - ax : ax, maxH = down ? 1 - ay : ay;
  let w = clamp(Math.abs(px - ax), Math.min(MIN_CROP, maxW), maxW), h = clamp(Math.abs(py - ay), Math.min(MIN_CROP, maxH), maxH);
  if (ratio) { w = Math.min(Math.max(w, h * ratio), maxW, maxH * ratio); h = w / ratio; }
  return { x: right ? ax : ax - w, y: down ? ay : ay - h, w, h };
}
/** Recorte al tirar de un lado (l, r, t, b). Con proporción, el otro par de lados se abre desde su centro. */
export function dragSide(c, side, px, py, ratio) {
  const wide = side === 'l' || side === 'r', fixed = { l: c.x + c.w, r: c.x, t: c.y + c.h, b: c.y }[side], back = side === 'l' || side === 't';
  const room = back ? fixed : 1 - fixed, p = wide ? px : py;
  let size = clamp(back ? fixed - p : p - fixed, Math.min(MIN_CROP, room), room);
  if (!ratio) return wide ? { ...c, x: back ? fixed - size : fixed, w: size } : { ...c, y: back ? fixed - size : fixed, h: size };
  const [at, held] = wide ? [c.y, c.h] : [c.x, c.w], mid = at + held / 2, k = wide ? 1 / ratio : ratio; // lo que mide el otro par por cada parte de este
  size = Math.min(size, 1 / k);
  const other = size * k, from = clamp(mid - other / 2, 0, 1 - other), own = back ? fixed - size : fixed;
  return wide ? { x: own, y: from, w: size, h: other } : { x: from, y: own, w: other, h: size };
}
/** El recorte acompaña a la foto al girarla 90° a la derecha. */
export const turnCrop = (c) => c && { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w };
/** Gira 90° a la derecha lo que se ve, con su recorte y su perspectiva. */
export const turned = (e) => ({ ...e, turns: ((e.turns ?? 0) + 1) % 4, crop: turnCrop(e.crop), horizontal: e.vertical ?? 0, vertical: -(e.horizontal ?? 0) || 0 });
/** Voltea en horizontal lo que se ve. La foto se voltea antes de girarla, así que el giro cambia de sentido. */
export const flipped = (e) => ({ ...e, flip: !e.flip, turns: (4 - (e.turns ?? 0)) % 4, angle: -(e.angle ?? 0) || 0, horizontal: -(e.horizontal ?? 0) || 0, crop: e.crop && { ...e.crop, x: 1 - e.crop.x - e.crop.w } });

const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** Aclara en lineal; al subir, comprime las luces hacia el blanco en vez de cortarlas. */
export function gain(x, g) {
  if (g <= 1) return x * g;
  const k = 1 - 0.5 * (1 - 1 / g), v = x * g;
  if (v <= k) return v;
  const t = (v - k) / (g - k), m = (g - k) / (1 - k);
  return k + ((1 - k) * m * t) / (1 + (m - 1) * t);
}
/** Las sombras y las altas luces van antes, en `detail.js`. Curvas siempre crecientes: no pueden invertir tonos ni con los controles al máximo. */
function curve(v, e) {
  const c = (e.contrast ?? 0) / 100;
  v += c * (c > 0 ? 0.9 : 1.2) * v * (1 - v) * (2 * v - 1);
  const w = (e.whites ?? 0) / 100, b = (e.blacks ?? 0) / 100;
  return v + w * 0.15 * v ** 4 + b * 0.13 * (1 - v) ** 4;
}

/** Lo que multiplica a cada color, sin la exposición. */
function tint(e) {
  const t = (e.temperature ?? 0) / 100, n = (e.tint ?? 0) / 100, g = [2 ** (0.35 * t), 2 ** (-0.25 * n), 2 ** (-0.35 * t)];
  const luma = 0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2]; // cambiar el color no debe cambiar la luz
  return g.map((v) => v / luma);
}
const STEADY = 0.75; // cuánto se conserva el tono de un color al cambiar su luz; del todo, lo muy aclarado tira a salmón
/** Los colores antes de cambiar su luz, para que `steady` conserve su tono. Nulo si la luz no cambia. */
export function hueTables(e) {
  if (!['exposure', 'contrast', 'whites', 'blacks', 'curve'].some((k) => e?.[k])) return null;
  return tint(e).map((k) => Float32Array.from({ length: 256 }, (_, i) => toGamma(toLinear(i / 255) * k)));
}
/** Cada color se aclara por su lado y el que más tiene topa antes: un naranja se iba al amarillo. El mayor y el menor se quedan como salen
 *  y el de en medio vuelve a su sitio entre los dos. `v` son los tres ya cambiados, y se corrigen ahí; `x`, `y`, `z`, los de antes. */
export function steady(v, x, y, z) {
  const h = x >= y ? (x >= z ? 0 : 2) : y >= z ? 1 : 2, l = x < y ? (x < z ? 0 : 2) : y < z ? 1 : 2;
  const m = 3 - h - l, high = h === 0 ? x : h === 1 ? y : z, low = l === 0 ? x : l === 1 ? y : z, mid = m === 0 ? x : m === 1 ? y : z;
  if (high > low) v[m] += (v[l] + (v[h] - v[l]) * (mid - low) / (high - low) - v[m]) * STEADY;
}
export function toneTables(edit) {
  const e = edit ?? {}, g = tint(e).map((v) => v * 2 ** (e.exposure ?? 0));
  const bend = e.curve ? curveAt(e.curve) : (v) => v;
  return g.map((k) => Float32Array.from({ length: 256 }, (_, i) => bend(clamp(curve(toGamma(gain(toLinear(i / 255), k)), e), 0, 1) * 255)));
}

/** Viveza: satura más lo apagado y respeta lo que ya tiene color. Al subir, la piel cambia menos: su tono está a mitad de camino entre el rojo y el amarillo. */
export function lively(vib, x, y, z) {
  const mx = x > y ? (x > z ? x : z) : y > z ? y : z, mn = x < y ? (x < z ? x : z) : y < z ? y : z;
  if (mx <= 0) return 1;
  const t = vib > 0 && x === mx && z === mn && x > z ? (y - z) / (x - z) : 0;
  return 1 + vib * (mn / mx) * (1 - 0.6 * smooth(t / 0.25) * smooth((1 - t) / 0.35));
}

/** Cuánto se satura de verdad un color de luz `L` al que se le pide `k`: al acercarse a lo que cabe en la pantalla frena, para no cambiar de tono. */
export function vivid(k, x, y, z, L) {
  if (k <= 1) return k;
  const mx = Math.max(x, y, z), mn = Math.min(x, y, z);
  if (mx - mn < 0.001) return k;
  const r = Math.min((255 - mx) / (mx - L), mn / (L - mn)), a = k - 1; // lo que queda hasta el borde
  return r <= 0 ? 1 + a * 0.25 : 1 + a * (0.25 + 0.75 * r / Math.sqrt(a * a + r * r));
}

/** Aplica luz y color sobre píxeles RGB o RGBA de 8 bits, en el mismo búfer. `size` y `kept`, como en `applyMix`. */
export function applyTone(data, channels, edit, size = null, kept = undefined) {
  const { mix, ...tone } = toneOnly(edit);
  if (Object.keys(tone).length) applyLight(data, channels, tone);
  if (mix) applyMix(bytes(data), channels, mix, size, kept);
  return data;
}
function applyLight(data, channels, edit) {
  const [r, g, b] = toneTables(edit), sat = 1 + (edit.saturation ?? 0) / 100, vib = (edit.vibrance ?? 0) / 100, px = bytes(data), hue = hueTables(edit);
  if (sat === 1 && !vib && !hue) {
    const [R, G, B] = [r, g, b].map((t) => Uint8Array.from(t, (v) => v + 0.5));
    for (let i = 0; i < px.length; i += channels) { px[i] = R[px[i]]; px[i + 1] = G[px[i + 1]]; px[i + 2] = B[px[i + 2]]; }
    return data;
  }
  const v = new Float64Array(3);
  for (let i = 0; i < px.length; i += channels) {
    const p = px[i], q = px[i + 1], s = px[i + 2];
    v[0] = r[p]; v[1] = g[q]; v[2] = b[s];
    if (hue) steady(v, hue[0][p], hue[1][q], hue[2][s]);
    const x = v[0], y = v[1], z = v[2], l = 0.2126 * x + 0.7152 * y + 0.0722 * z, k = vivid(vib ? sat * lively(vib, x, y, z) : sat, x, y, z, l), L = l * (1 - k) + 0.5;
    const R = L + x * k, G = L + y * k, B = L + z * k;
    px[i] = R < 0 ? 0 : R > 255 ? 255 : R | 0; px[i + 1] = G < 0 ? 0 : G > 255 ? 255 : G | 0; px[i + 2] = B < 0 ? 0 : B > 255 ? 255 : B | 0;
  }
  return data;
}
/** Los mismos píxeles sin el redondeo de Uint8ClampedArray, que aclararía medio nivel lo ya redondeado. */
export const bytes = (data) => new Uint8Array(data.buffer, data.byteOffset, data.length);
