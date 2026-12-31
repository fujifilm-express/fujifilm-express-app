// Estilos: retoques guardados con nombre, para una foto en la pantalla de retoque o para muchas desde la galería.
import { $, button, guarded, make } from './dom.js';
import { askText, sure } from './ask.js';
import { tr } from './i18n.js';
import { iconButton } from './icons.js';
import { cleanEdit, fade, portable, restyle } from './develop.js';
import { fill as paintBar } from './sliders.js';

const DWELL = 120; // ms sobre un estilo antes de enseñarlo en la foto
/** La luz y el color de un retoque, para saber si es justo lo que dejó un estilo. */
const mark = (edit) => JSON.stringify(cleanEdit(portable(edit)));

export function setupLooks({ api, changed }) {
  let looks = [];
  const byId = (id) => looks.find((l) => l.id === Number(id));
  const options = () => looks.map((l) => new Option(l.name, l.id));
  const load = async () => { ({ looks } = await api('/api/looks')); changed(); };

  /** La lista de la pantalla de retoque. `screen` lee y cambia el retoque que se está haciendo. */
  function bind(screen) {
    let used = null, timer;
    const made = new Map(); // lo que ha dejado cada estilo → con qué fuerza
    const trying = (edit) => { clearTimeout(timer); if (edit) timer = setTimeout(() => screen.show(edit()), DWELL); else screen.show(null); };
    const guard = guarded((t) => screen.say(t));
    const fill = (id = null) => {
      used = id;
      trying(null);
      $('r-looks').replaceChildren(...looks.map((look) => {
        const row = make('div', { className: `layer look${look.id === used ? ' on' : ''}` }), wear = (part) => { const e = restyle(screen.edit(), fade(look.edit, part / 100)); made.set(`${look.id} ${mark(e)}`, part); return e; };
        row.dataset.look = look.id;
        const pick = button('pick', '', guard(async () => { fill(look.id); await screen.apply(wear(100)); sync(); }));
        // Al pasar por encima se ve en la foto, sin ponerlo. El que ya está puesto no: taparía su fuerza.
        row.onpointerenter = (e) => { if (e.pointerType === 'mouse' && !row.querySelector('[type=range]')) trying(() => restyle(screen.edit(), look.edit)); };
        row.onpointerleave = () => trying(null);
        pick.append(make('span', { textContent: look.name }));
        const drop = iconButton('trash', tr`Borrar el estilo «${look.name}»`, guard(async () => {
          if (!await sure(tr`¿Borrar el estilo «${look.name}»?`, tr('Borrar'), tr('Tus fotos no cambian.'))) return;
          await api('/api/looks/delete', { id: look.id });
          await load();
          fill();
        }));
        drop.classList.add('tool');
        row.append(pick, drop);
        row.wear = wear;
        return row;
      }));
      if (!looks.length) $('r-looks').append(make('p', { className: 'none', textContent: tr('Guarda aquí tus ajustes con +') }));
      sync();
    };
    /** Mientras la foto esté como la dejó el estilo, se puede cambiar su fuerza. */
    function sync() {
      const row = $('r-looks').querySelector(`[data-look="${used}"]`), part = row && made.get(`${used} ${mark(screen.edit())}`);
      const bar = row?.querySelector('[type=range]');
      if (part === undefined || !row) { bar?.previousElementSibling.remove(); bar?.remove(); return; }
      if (bar) { put(bar, part); return; }
      const name = byId(used).name, own = make('input', { type: 'range', min: 0, max: 100, step: 1, title: tr('Intensidad'), ariaLabel: tr`Intensidad de ${name}` });
      row.append(make('output'), own);
      own.oninput = () => { const v = Number(own.value); screen.wear(row.wear(v)); put(own, v); };
      own.onchange = () => screen.settle();
      own.ondblclick = () => { own.value = 100; own.oninput(); own.onchange(); };
      put(own, part);
    }
    function put(bar, part) { paintBar(bar, part); bar.previousElementSibling.textContent = `${part} %`; }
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
    return { fill, sync };
  }
  return { load, bind, options, byId, get any() { return looks.length > 0; } };
}
