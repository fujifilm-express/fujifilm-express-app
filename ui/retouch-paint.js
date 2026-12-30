// Cálculo de la vista previa del retoque sin repetir lo que no ha cambiado: la foto encuadrada y todo lo que va
// antes de la máscara elegida se guardan, así que mover un control solo rehace desde ahí.
import { applyTone, toneOnly } from './develop.js';
import { applyMasks, maskKey } from './masks.js';

export function setupPaint() {
  let photo = {}, before = {}, work = null;
  return {
    /** `pixels` da los de la foto ya encuadrada, que `key` identifica. `at` es la máscara elegida, o null. Lo devuelto solo vale hasta la próxima vez. */
    draw({ key, pixels, edit, masks, at, place, tint = null, maps = {} }) {
      if (photo.key !== key) photo = { key, data: pixels() };
      if (work?.length !== photo.data.length) work = new Uint8ClampedArray(photo.data.length);
      const first = at === null ? 0 : Math.min(at, masks.length), head = masks.slice(0, first);
      const mark = first && JSON.stringify([key, toneOnly(edit), head.map((m) => [maskKey(m, ...place, maps[m.what]), m.tone, m.range, m.amount, m.off])]);
      if (first && before.key === mark) work.set(before.data);
      else {
        work.set(photo.data);
        applyTone(work, 4, edit);
        applyMasks(work, ...place, head, null, maps);
        if (first) before = { key: mark, data: before.data?.length === work.length ? before.data : new Uint8ClampedArray(work.length) };
        if (first) before.data.set(work);
      }
      return applyMasks(work, ...place, masks.slice(first), tint, maps);
    },
    clear() { photo = {}; before = {}; work = null; },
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
