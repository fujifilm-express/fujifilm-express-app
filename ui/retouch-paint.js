// Cálculo de la vista previa del retoque sin repetir lo que no ha cambiado: la foto encuadrada y todo lo que va
// antes de la máscara elegida se guardan, así que mover un control solo rehace desde ahí.
import { applyDetail, applyEffects, hasDetail, hasEffects } from './detail.js';
import { applyTone, toneOnly } from './develop.js';
import { applyMasks, maskKey } from './masks.js';

export function setupPaint() {
  let photo = {}, before = {}, work = null, sharp = {};
  /** La foto con su detalle: solo se rehace si cambia, y mover la luz no la toca. */
  function detailed(e, [base, , , win]) {
    if (!hasDetail(e)) return photo.data;
    const key = [e.clarity, e.sharpen, e.denoise].join();
    if (sharp.key !== key) {
      const data = sharp.data ?? new Uint8ClampedArray(photo.data.length);
      data.set(photo.data);
      sharp = { key, data: applyDetail(data, 4, win.w, win.h, Math.max(base.w, base.h), e, photo.kept) };
    }
    return sharp.data;
  }
  return {
    /** `pixels` da los de la foto ya encuadrada, que `key` identifica. `at` es la máscara elegida, o null; `area`, el encuadre final; `kept`, los desenfoques del detalle si ya están hechos. Lo devuelto solo vale hasta la próxima vez. */
    draw({ key, pixels, kept = {}, edit, masks, at, place, area, tint = null, maps = {} }) {
      if (photo.key !== key) { photo = { key, data: pixels(), kept }; sharp = {}; }
      if (work?.length !== photo.data.length) work = new Uint8ClampedArray(photo.data.length);
      const first = at === null ? 0 : Math.min(at, masks.length), head = masks.slice(0, first);
      const mark = first && JSON.stringify([key, toneOnly(edit), head.map((m) => [maskKey(m, ...place, maps[m.what]), m.tone, m.range, m.amount, m.off])]);
      if (first && before.key === mark) work.set(before.data);
      else {
        work.set(detailed(edit, place));
        applyTone(work, 4, edit);
        applyMasks(work, ...place, head, null, maps);
        if (first) before = { key: mark, data: before.data?.length === work.length ? before.data : new Uint8ClampedArray(work.length) };
        if (first) before.data.set(work);
      }
      applyMasks(work, ...place, masks.slice(first), tint, maps);
      return hasEffects(edit) ? applyEffects(work, 4, place[3], area ?? place[3], Math.max(place[0].w, place[0].h), edit) : work;
    },
    clear() { photo = {}; sharp = {}; before = {}; work = null; },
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
