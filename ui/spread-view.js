// Llevar el retoque que se está haciendo a otras fotos de la tira: se marcan ahí y se aplica a todas de una vez.
import { button } from './dom.js';
import { photoCount, tr } from './i18n.js';
import { drawStrip } from './film-strip.js';

/** Las marcas tras pulsar `id`: sola, o con mayúsculas todas las que haya desde `from`. La foto abierta no se marca. */
export function marking(marks, ids, id, { from, range, current }) {
  const out = new Set(marks), a = ids.indexOf(from), b = ids.indexOf(id);
  if (range && a >= 0) for (const x of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) out.add(x);
  else if (!out.delete(id)) out.add(id);
  out.delete(current);
  return out;
}

/** `apply` recibe las fotos marcadas; `back` deshace la última vez, si `canBack` dice que se puede. */
export function setupSpread({ strip, foot, pick, apply, back, canBack }) {
  let marks = new Set(), last = null, photos = [], current = null;
  const go = button('main', '', async () => { if (await apply([...marks])) marks.clear(); draw(); }, { id: 'r-spread' });
  const undo = button('', tr('Deshacer en las otras fotos'), async () => { await back(); draw(); }, { id: 'r-spread-undo' });
  foot.prepend(go, undo);
  const buttons = () => {
    go.hidden = !marks.size; go.textContent = tr`Aplicar a ${photoCount(marks.size)}`;
    undo.hidden = !!marks.size || !canBack();
  };
  function draw() {
    const at = strip.scrollLeft, same = strip.dataset.at === current;
    drawStrip(strip, photos, current, (id, e) => {
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.target.closest('.tick')) { pick(id); return; }
      marks = marking(marks, photos.map((p) => p.id), id, { from: last ?? current, range: e.shiftKey, current });
      last = id;
      draw();
    }, marks);
    if (same) strip.scrollLeft = at;
    strip.dataset.at = current;
    buttons();
  }
  return {
    show(list, id) { photos = list; current = id; marks.delete(id); draw(); },
    clear() { marks.clear(); last = null; },
  };
}
