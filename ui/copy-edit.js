// Copiar el retoque de una foto y pegarlo en otras, desde la Biblioteca y desde la foto en grande.
import { $, guarded } from './dom.js';
import { photoCount, tr } from './i18n.js';
import { lookOf } from './develop.js';

/** De qué foto se copia con varias elegidas: la primera que tenga un retoque que llevarse. */
export const sourceOf = (photos) => photos.find((p) => Object.keys(lookOf(p.edit)).length);
/** En cuáles se pega: la foto de la que se copió ya lo tiene, salvo que sea la única. */
export const targetsOf = (ids, from) => (ids.length > 1 ? ids.filter((id) => id !== from) : ids);

/** `steps` dice cuántas puntuaciones se pueden deshacer, para saber si lo último ha sido pegar. */
export function setupCopyEdit({ api, state, load, say, looks, picked, steps }) {
  let from = null, at = -1;
  const guard = guarded(say);

  function copy(photos, tell = say) {
    const p = sourceOf(photos);
    if (!p) { tell(tr('Aquí no hay ningún retoque que copiar.')); return; }
    set(lookOf(p.edit), p.id);
    tell(tr('Copiado. Elige otras fotos y pulsa «Pegar».'));
  }
  function set(edit, id = null) { state.tone = edit; from = id; draw(); }
  /** Lleva un retoque a varias fotos y dice a cuántas. Se recuerda cómo estaban, hasta que se guarde otro. */
  async function apply(photos, edit) {
    const { changed, before } = await api('/api/edit/paste', { photos, edit });
    state.pasted = before; at = steps();
    await load();
    return tr`Retoque aplicado a ${photoCount(changed)}`;
  }
  async function paste(ids, tell = say) {
    if (!state.tone) { tell(tr('Copia antes el retoque de una foto.')); return; }
    tell(await apply(targetsOf(ids, from), state.tone));
  }
  async function back() {
    const left = state.pasted;
    try { while (left.length) { await api('/api/edit', left.at(-1)); left.pop(); } } finally { if (!left.length) state.pasted = null; await load(); }
    return tr('Retoque deshecho');
  }
  function draw() {
    $('sel-paste').disabled = $('l-paste').disabled = !state.tone;
    $('sel-look').hidden = !looks().any;
    $('sel-look').replaceChildren(new Option(tr('Estilo…'), ''), ...looks().options());
    $('sel-undo').hidden = !state.pasted;
  }

  $('sel-copy').onclick = () => copy(picked());
  $('sel-paste').onclick = guard(() => paste([...state.selected]));
  $('sel-undo').onclick = guard(async () => say(await back()));
  $('sel-look').onchange = guard(async () => {
    const edit = looks().byId($('sel-look').value)?.edit;
    $('sel-look').value = '';
    if (edit) say(await apply([...state.selected], edit));
  });
  return {
    copy, paste: guard(paste), set, apply, back, draw,
    /** Si lo último que se puede deshacer es haber pegado, y no una puntuación posterior. */
    isLast: () => !!state.pasted && steps() <= at,
    undo: guard(async (tell = say) => tell(await back())),
  };
}
