// Cálculo de la vista previa del retoque sin repetir lo que no ha cambiado: la foto encuadrada y todo lo que va
// antes de la máscara elegida se guardan, así que mover un control solo rehace desde ahí.
import { applyDetail, applyEffects, hasDetail, hasEffects } from './detail.js';
import { applyTone, toneOnly } from './develop.js';
import { applyFocus } from './focus.js';
import { placeHaze } from './haze.js';
import { applyMasks, focusKey, focusLayers, focusTones, maskKey } from './masks.js';

export function setupPaint() {
  let photo = {}, before = {}, work = null, sharp = {}, lit = {}, layer = {};
  /** La foto con su detalle y sus desenfoques, también los de las capas: solo se rehace si cambian, y mover la luz no la toca. */
  function detailed(e, place, masks, maps, focus) {
    const [base, , , win] = place, layers = focusLayers(e, ...place, masks, maps);
    if (!hasDetail(e) && !layers.length) return photo.data;
    if (!photo.kept.veil && photo.kept.haze && layers.some((l) => l.tone.dehaze)) photo.kept.veil = placeHaze(photo.kept.haze, ...place);
    const key = [e.clarity, e.sharpen, e.denoise, e.shadows, e.highlights, focus].join();
    if (sharp.key !== key) {
      const data = sharp.data ?? new Uint8ClampedArray(photo.data.length);
      data.set(photo.data);
      const long = Math.max(base.w, base.h);
      applyDetail(data, 4, win.w, win.h, long, e, photo.kept);
      sharp = { key, data: applyFocus(data, 4, photo.data, win.w, win.h, long, layers, photo.kept) };
    }
    return sharp.data;
  }
  return {
    /** `pixels` da los de la foto ya encuadrada, que `key` identifica. `at` es la máscara elegida, o null; `area`, el encuadre final; `only`, las filas que importan ([primera, cuántas]), si no son todas; `kept`, los desenfoques del detalle y la bruma (`haze`) si ya están hechos; si no, `haze` la mide. Lo devuelto solo vale hasta la próxima vez. */
    draw({ key, pixels, kept = {}, edit, masks, at, place, area, tint = null, maps = {}, haze = null, only }) {
      if (photo.key !== key) { photo = { key, data: pixels(), kept }; sharp = {}; }
      if (haze && photo.kept.haze === undefined && focusTones(edit, masks).some((t) => t.dehaze)) photo.kept.haze = haze();
      if (work?.length !== photo.data.length) work = new Uint8ClampedArray(photo.data.length);
      const first = at === null ? 0 : Math.min(at, masks.length), head = masks.slice(0, first);
      const focus = `${focusKey(edit, place, masks, maps)} ${photo.kept.turn ?? 0}`; // `turn`: cuántas veces se han rehecho los desenfoques de una capa
      const mark = JSON.stringify([key, focus, toneOnly(edit), head.map((m) => [maskKey(m, ...place, maps), m.tone, m.range, m.amount, m.off])]);
      if (first && before.key === mark) work.set(before.data);
      else {
        const size = { w: place[3].w, h: place[3].h, long: Math.max(place[0].w, place[0].h), only }, { mix, ...light } = toneOnly(edit);
        if (mix) { // al mover un color, la luz ya está puesta y la foto ya está mirada
          const now = JSON.stringify([key, focus, light, edit.clarity, edit.sharpen, edit.denoise, edit.shadows, edit.highlights]);
          if (lit.key === now) work.set(lit.data);
          else {
            work.set(detailed(edit, place, masks, maps, focus));
            applyTone(work, 4, light);
            lit = { key: now, data: lit.data?.length === work.length ? lit.data : new Uint8ClampedArray(work.length), kept: {} };
            lit.data.set(work);
          }
          applyTone(work, 4, { mix }, size, lit.kept);
        } else {
          work.set(detailed(edit, place, masks, maps, focus));
          applyTone(work, 4, light);
        }
        applyMasks(work, ...place, head, null, maps);
        if (first) before = { key: mark, data: before.data?.length === work.length ? before.data : new Uint8ClampedArray(work.length) };
        if (first) before.data.set(work);
      }
      if (layer.key !== mark) layer = { key: mark };
      applyMasks(work, ...place, masks.slice(first), tint, maps, layer);
      return hasEffects(edit) ? applyEffects(work, 4, place[3], area ?? place[3], Math.max(place[0].w, place[0].h), edit) : work;
    },
    clear() { photo = {}; sharp = {}; before = {}; lit = {}; layer = {}; work = null; },
  };
}

/** Mientras se arrastra algo, a qué tamaño calcular para que siga el ritmo: `drop` son los escalones que baja. */
export function setupPace({ now = () => performance.now(), most = 3 } = {}) {
  let level = 0, last = -Infinity;
  return {
    /** `heavy`: cambia el encuadre, que obliga a rehacerlo todo. */
    drop(heavy) { const moving = now() - last < 150; if (heavy && !level) level = 1; return moving || heavy ? level : 0; },
    took(ms) {
      last = now();
      if (ms > 28) level = Math.min(most, level + 1); else if (ms < 8) level = Math.max(0, level - 1);
    },
    /** Una vista entera hecha en reposo no cuenta como parte del arrastre. */
    rest() { last = -Infinity; },
  };
}
