// Estilos: retoques guardados con nombre, para una foto en la pantalla de retoque o para muchas desde la galería.
import { askText, sure } from './ask.js';
import { tr } from './i18n.js';
import { iconButton } from './icons.js';
import { portable, restyle } from './develop.js';

const $ = (id) => document.getElementById(id);

export function setupLooks({ api, changed }) {
  let looks = [];
  const byId = (id) => looks.find((l) => l.id === Number(id));
  const options = () => looks.map((l) => new Option(l.name, l.id));
  const load = async () => { ({ looks } = await api('/api/looks')); changed(); };

  /** La lista de la pantalla de retoque. `screen` lee y cambia el retoque que se está haciendo. */
  function bind(screen) {
    let used = null;
    const guard = (fn) => async () => { try { await fn(); } catch (e) { screen.say(e.message); } };
    const fill = (id = null) => {
      used = id;
      $('r-looks').replaceChildren(...looks.map((look) => {
        const row = Object.assign(document.createElement('div'), { className: `layer look${look.id === used ? ' on' : ''}` });
        const pick = Object.assign(document.createElement('button'), { type: 'button', className: 'pick', onclick: guard(async () => { fill(look.id); await screen.apply(restyle(screen.edit(), look.edit)); }) });
        pick.append(Object.assign(document.createElement('span'), { textContent: look.name }));
        const drop = iconButton('trash', tr`Borrar el estilo «${look.name}»`, guard(async () => {
          if (!await sure(tr`¿Borrar el estilo «${look.name}»?`, tr('Borrar'), tr('Tus fotos no cambian.'))) return;
          await api('/api/looks/delete', { id: look.id });
          await load();
          fill();
        }));
        drop.classList.add('tool');
        row.append(pick, drop);
        return row;
      }));
      if (!looks.length) $('r-looks').append(Object.assign(document.createElement('p'), { className: 'none', textContent: tr('Guarda aquí tus ajustes con +') }));
    };
    $('r-look-save').onclick = guard(async () => {
      const edit = portable(screen.edit());
      if (!Object.keys(edit).length) return screen.say(tr('Cambia antes la luz o el color.'));
      const name = (await askText(tr('Guardar como estilo'), { value: byId(used)?.name }))?.replace(/\s+/g, ' ');
      if (!name) return;
      const same = looks.find((l) => l.name.toLowerCase() === name.toLowerCase());
      if (same && !await sure(tr`Ya tienes «${same.name}»`, tr('Cambiarlo por este'))) return;
      const { id } = await api('/api/looks', { name, edit, ...(same && { replaces: same.id }) });
      await load();
      fill(id);
      screen.say(tr`Estilo «${name}» guardado.`);
    });
    return fill;
  }
  return { load, bind, options, byId, get any() { return looks.length > 0; } };
}
