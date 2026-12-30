// Los álbumes y las etiquetas: crearlos, cambiarlos y poner fotos en ellos.
import { askText, sure } from './ask.js';
import { $, guarded } from './dom.js';
import { plural, tr } from './i18n.js';

const NEW = 'new';
/** `criteria` da los filtros puestos y `clearFilters` los quita. Devuelve cómo llenar un desplegable de álbumes. */
export function setupAlbums({ api, state, load, say, criteria, clearFilters }) {
  const guard = guarded(say), current = () => state.albums.find((a) => a.id === state.album);
  function options(select, label, skip = []) {
    select.replaceChildren(new Option(label, ''), ...state.albums.filter((a) => !a.rule && !skip.includes(a.id)).map((a) => new Option(a.name, a.id)), new Option(tr('Nuevo álbum…'), NEW));
  }

  /** Añade fotos al álbum elegido en un desplegable, creándolo antes si hace falta. */
  async function addToAlbum(select, photos) {
    let id = select.value;
    select.value = '';
    if (!id) return;
    if (id === NEW) {
      const name = await askText(tr('Nuevo álbum'), { ok: tr('Crear') });
      if (!name) return;
      ({ id } = await api('/api/albums', { name }));
    }
    const { changed } = await api('/api/albums/photos', { id: Number(id), photos, add: true });
    await load();
    say(tr`${changed} ${changed === 1 ? tr('foto añadida') : tr('fotos añadidas')} a ${state.albums.find((a) => a.id === Number(id)).name}`);
  }

  $('album-new').onclick = guard(async () => {
    const name = await askText(tr('Nuevo álbum'), { ok: tr('Crear') });
    if (!name) return;
    await api('/api/albums', { name });
    await load();
  });
  $('album-rename').onclick = guard(async () => {
    const name = await askText(tr('Cambiar el nombre del álbum'), { value: current().name });
    if (!name) return;
    await api('/api/albums', { id: state.album, name });
    await load();
  });
  $('album-delete').onclick = guard(async () => {
    if (!await sure(tr`¿Borrar el álbum «${current().name}»?`, tr('Borrar'), tr('Las fotos no se borran.'))) return;
    await api('/api/albums/delete', { id: state.album });
    await load();
  });
  $('save-rule').onclick = guard(async () => {
    const name = await askText(tr('Nuevo álbum automático'), { ok: tr('Crear'), note: tr('Tendrá siempre las fotos que cumplan los filtros de ahora.') });
    if (!name) return;
    const { id } = await api('/api/albums', { name, rule: criteria() });
    clearFilters();
    state.album = id;
    await load();
  });
  $('sel-album').onchange = guard(() => addToAlbum($('sel-album'), [...state.selected]));
  $('sel-tag').onsubmit = guard(async (e) => {
    e.preventDefault();
    const { changed } = await api('/api/tags', { photos: [...state.selected], tag: $('sel-tag-name').value, add: true });
    $('sel-tag-name').value = '';
    await load();
    say(plural(changed, tr('foto etiquetada'), tr('fotos etiquetadas')));
  });
  $('sel-remove').onclick = guard(async () => { await api('/api/albums/photos', { id: state.album, photos: [...state.selected], add: false }); await load(); });
  $('l-album').onchange = guard(() => addToAlbum($('l-album'), [state.shown[state.current].id]));
  $('l-tag').onsubmit = guard(async (e) => {
    e.preventDefault();
    await api('/api/tags', { photos: [state.shown[state.current].id], tag: $('l-tag-name').value, add: true });
    $('l-tag-name').value = '';
    $('l-tag-name').blur(); // devuelve las flechas y los números al visor
    await load();
  });
  return options;
}
