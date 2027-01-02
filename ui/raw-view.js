// Partir del RAW en vez del JPEG de la cámara. El motor imprime la foto con su luz y aquí se usa como si fuera la original.
import { $, make } from './dom.js';
import { localized, tr } from './i18n.js';
import { readMap } from './masks.js';

/** Lo que calcula el motor sobre el RAF. El resto del retoque va después, igual que con el JPEG. */
export const LIGHT = ['exposure', 'highlights', 'shadows', 'temperature', 'tint'];
/** Lo mismo, pero solo en toda la foto: en una capa va después. */
export const FINE = ['sharpen', 'denoise'];
/** La bruma, que también es solo de toda la foto. */
const HAZE = 'dehaze';
/** Lo demás de toda la foto que cambia sus tonos. */
const SHADES = ['contrast', 'whites', 'blacks', 'curve', 'saturation', 'vibrance', 'mix'];
const QUIET = 700; // ms sin pedir nada antes de preparar la foto siguiente: así no frena lo que se está moviendo
const without = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const only = (o, keys = LIGHT) => Object.fromEntries(keys.filter((k) => o?.[k]).map((k) => [k, o[k]]));
const lit = (m) => !m.off && Object.keys(only(m.tone)).length > 0;

const copies = new WeakMap(); // capa → la misma sin su luz. Siempre el mismo objeto, para no repetir lo ya calculado de ella
function layerAfter(m, i, tones) {
  const kept = copies.get(m) ?? { layer: {}, inside: { type: 'auto', strokes: [], less: true, invert: true } }, { layer, inside } = kept;
  for (const k in layer) delete layer[k];
  copies.set(m, kept);
  Object.assign(layer, m, { tone: without(m.tone ?? {}, LIGHT) });
  const what = `tones-${i}`;
  if (m.range && tones[what]) { // restar lo de fuera es quedarse con lo de dentro
    delete layer.range;
    layer.zones = [...(m.zones ?? []), Object.assign(inside, { what })];
  }
  return layer;
}
/** El retoque que queda por aplicar sobre una foto que ya trae su luz y la de sus capas. Con `tones`, a qué tonos afecta cada capa
 *  según el motor: medidos ahora, lo ya oscurecido no estaría entre las luces. crates/engine/src/raw_layers.rs hace lo mismo. */
export function afterRaw(edit, tones = {}) {
  const out = without(edit, [...LIGHT, ...FINE, HAZE]);
  if (out.masks) out.masks = out.masks.map((m, i) => layerAfter(m, i, tones));
  return out;
}
/** Lo que se pide al motor: solo lo que cambia la luz. Si una capa con luz elige tonos, también lo que decide cuáles son. */
export function lightOf(edit) {
  const out = only(edit, [...LIGHT, ...FINE, HAZE]), masks = edit.masks ?? [];
  if (!masks.some(lit)) return JSON.stringify(out);
  if (masks.some((m) => lit(m) && m.range)) for (const k of SHADES) if (edit[k]) out[k] = edit[k];
  // Las que no cambian la luz dejan su sitio, para que las demás no se muevan.
  out.masks = masks.map((m) => { if (!lit(m)) return { type: 'tones' }; const { name, ...own } = m; return { ...own, tone: only(m.tone) }; });
  return JSON.stringify(out);
}
const alike = (a, b) => b && a.w === b.w && a.h === b.h && a.v.every((v, i) => v === b.v[i]);
/** Separa lo que manda el motor: la foto, en franjas, y los tonos de cada capa. */
export async function unpack(buffer) {
  const size = new DataView(buffer).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size)));
  let at = 4 + size;
  const take = (n) => buffer.slice(at, at += n);
  const strips = head.strips.map(take), tones = Object.fromEntries(head.tones.map(([i, n]) => [`tones-${i}`, readMap(take(n))]));
  const parts = await Promise.all(strips.map((s) => createImageBitmap(new Blob([s], { type: 'image/jpeg' }))));
  const img = make('canvas', { width: head.w, height: head.h }), ctx = img.getContext('2d');
  parts.forEach((p, i) => { ctx.drawImage(p, 0, i * head.rows); p.close(); });
  return { img, tones };
}

/** `ready(img, tones)`: ha llegado una foto con otra luz. `choose(sí)`: se ha pulsado RAW o JPEG. `failed`: no se ha podido revelar. `say`: lo que se cuenta al usuario. */
export function setupRaw({ ready, choose, failed: gaveUp, say }) {
  let last = {}, id = null, ahead = null, waiting, asked = null, here = null, failed = null, flying = false, turn = 0;
  const buttons = [$('r-from-jpeg'), $('r-from-raw')];
  buttons.forEach((b, i) => { b.onclick = () => { if (b.getAttribute('aria-pressed') !== 'true') choose(!!i); }; });
  const post = (photo, body) => fetch(`/raw?${new URLSearchParams({ id: photo })}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  /** Prepara la foto siguiente, una vez, cuando la de ahora se deja quieta. Si falla no se dice: se dirá al llegar a ella. */
  function soon() {
    clearTimeout(waiting);
    waiting = setTimeout(() => { const next = ahead?.(); ahead = null; if (next) post(next, '{"ahead":true}').catch(() => {}); }, QUIET);
  }
  /** Pide la última luz que se quiera. Mientras llega una no se piden más: las de en medio no se van a ver. */
  async function fetchIt() {
    if (flying) return;
    if (asked === null || asked === here) { if (here !== null) soon(); return; }
    const mine = turn, light = asked; // lo que se pide, tal como se manda
    flying = true;
    try {
      if (here === null) say(tr('Revelando el RAW…'));
      const r = await post(id, light);
      if (!r.ok) throw new Error(localized(await r.json()).error);
      const { img, tones } = await unpack(await r.arrayBuffer());
      if (mine !== turn) return;
      if (here === null) say('');
      here = light;
      // Si los tonos de una capa no han cambiado, los de antes: lo ya calculado con ellos vale.
      for (const k in tones) if (alike(tones[k], last[k])) tones[k] = last[k];
      last = tones;
      if (asked !== null) ready(img, tones);
    } catch (e) {
      if (mine === turn) { failed = `${turn} ${light}`; asked = null; say(e.message); if (here === null) gaveUp(); }
    } finally { flying = false; fetchIt(); }
  }
  return {
    /** Otra foto. `has`: si tiene RAF. `then()`: la que viene después, si también va a partir del suyo. */
    begin(photo, has, then) { turn++; clearTimeout(waiting); id = photo; ahead = then ?? null; last = {}; asked = here = null; $('r-source').classList.toggle('none', !has); },
    /** Lo que necesita el retoque que se ve. Vale llamarlo en cada dibujo. `whole`: se ve entera y basta con una más pequeña; si ya está la grande, sirve. */
    want(edit, whole = false) {
      const full = edit.raw ? `{"light":${lightOf(edit)}}` : null, light = full && whole && here !== full ? `${full.slice(0, -1)},"whole":true}` : full;
      if (light === asked || (light !== null && failed === `${turn} ${light}`)) return;
      clearTimeout(waiting);
      asked = light;
      if (light === null) here = null;
      fetchIt();
    },
    sync(edit) { buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(!!edit.raw === !!i))); },
  };
}
