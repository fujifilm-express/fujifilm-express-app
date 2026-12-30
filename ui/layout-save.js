// Guardado de un layout: solo, poco después de cada cambio.
import { sure } from './ask.js';
import { tr } from './i18n.js';

/** `doc` y `picks` dan lo que hay que guardar; `renamed` se entera si el nombre cambia. */
export function setupSave({ api, say, doc, picks, renamed }) {
  let id, rev, name, timer, dirty = false, saving = Promise.resolve(true);
  const rename = (v) => { name = v; renamed(v); };
  function save() { dirty = true; say(tr('Guardando…')); clearTimeout(timer); timer = setTimeout(flush, 400); }
  /** Guarda lo pendiente. Devuelve si todo está a salvo. */
  function flush() {
    clearTimeout(timer);
    saving = saving.then(async () => {
      if (!dirty) return true;
      dirty = false;
      try {
        try { ({ rev } = await api('/api/layouts', { id, rev, name, doc: doc() })); if (!dirty) say(tr('Guardado')); }
        catch (e) {
          if (e.status !== 409) throw e;
          // Se ha cambiado o borrado en otro dispositivo: no se pisa, y lo de aquí sigue en una copia.
          const copy = tr`${name.slice(0, 72)} (copia)`;
          ({ id, rev } = await api('/api/layouts', { name: copy, doc: doc(), picks: picks() }));
          rename(copy);
          say(tr`Este layout se ha cambiado en otro dispositivo. Lo tuyo está en «${copy}».`);
        }
        return true;
      } catch (e) {
        dirty = true;
        say(tr`Sin guardar: ${e.message}`);
        clearTimeout(timer);
        timer = setTimeout(flush, 5000); // la wifi del móvil puede volver sola
        return false;
      }
    });
    return saving;
  }
  async function leave() {
    if (await flush()) return true;
    if (!await sure(tr('¿Salir y perder los últimos cambios?'), tr('Salir'), tr('No se han podido guardar.'))) return false;
    dirty = false;
    return true;
  }
  return {
    save, flush, leave,
    open(l) { ({ id, rev } = l); rename(l.name); dirty = false; },
    rename(v) { rename(v); save(); },
    get id() { return id; }, get rev() { return rev; }, get name() { return name; }, get idle() { return !dirty; },
  };
}
