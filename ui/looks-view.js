// Estilos: retoques guardados con nombre, para una foto en la pantalla de retoque o para muchas desde la galería.
import { portable, restyle } from './develop.js';

const $ = (id) => document.getElementById(id);

export function setupLooks({ api, changed }) {
  let looks = [];
  const byId = (id) => looks.find((l) => l.id === Number(id));
  const options = () => looks.map((l) => new Option(l.name, l.id));
  const load = async () => { ({ looks } = await api('/api/looks')); changed(); };

  /** El desplegable de la pantalla de retoque, con sus botones. `screen` lee y cambia el retoque que se está haciendo. */
  function bind(screen) {
    const pick = $('r-look');
    const fill = (id = '') => { pick.replaceChildren(new Option('Estilo…', ''), ...options()); pick.value = byId(id) ? id : ''; sync(); };
    const sync = () => { pick.disabled = !looks.length; $('r-look-drop').hidden = !byId(pick.value); };
    const guard = (fn) => async () => { try { await fn(); } catch (e) { screen.say(e.message); } };
    pick.onchange = guard(async () => {
      sync();
      const look = byId(pick.value);
      if (look) await screen.apply(restyle(screen.edit(), look.edit));
    });
    $('r-look-save').onclick = guard(async () => {
      const edit = portable(screen.edit());
      if (!Object.keys(edit).length) return screen.say('Cambia antes la luz o el color.');
      const name = prompt('Nombre del estilo', byId(pick.value)?.name ?? '')?.trim().replace(/\s+/g, ' ');
      if (!name) return;
      const same = looks.find((l) => l.name.toLowerCase() === name.toLowerCase());
      if (same && !confirm(`Ya tienes «${same.name}». ¿Cambiarlo por este?`)) return;
      const { id } = await api('/api/looks', { name, edit, ...(same && { replaces: same.id }) });
      await load();
      fill(id);
      screen.say(`Estilo «${name}» guardado.`);
    });
    $('r-look-drop').onclick = guard(async () => {
      const look = byId(pick.value);
      if (!look || !confirm(`¿Borrar el estilo «${look.name}»? Tus fotos no cambian.`)) return;
      await api('/api/looks/delete', { id: look.id });
      await load();
      fill();
    });
    return fill;
  }
  return { load, bind, options, byId, get any() { return looks.length > 0; } };
}
