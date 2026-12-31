// El texto para publicar: la receta y los datos de la toma, listos para pegar en Instagram. Lo comparten el ordenador y el móvil.
import { el } from './dom.js';
import { iconButton } from './icons.js';
import { tr } from './i18n.js';
import { settingRows } from './recipe-view.js';

const FEW = 3; // recetas que caben con sus ajustes; de ahí en adelante, solo sus nombres
const NEUTRAL = new Set([null, '', '0', tr('No')]);
const unique = (list) => [...new Set(list.map((x) => x?.trim()).filter(Boolean))];

/** Los ajustes de una receta en una línea, sin los que se quedan a cero. El blanco y el rango, abreviados como se suelen escribir. */
function settings(s) {
  const rows = settingRows(s), shift = rows.find(([k]) => k === tr('Ajuste WB'))[1];
  const short = {
    [tr('Simulación')]: (v) => v,
    [tr('Balance de blancos')]: (v) => `WB ${v}${shift === 'R0 B0' ? '' : ` ${shift}`}`,
    [tr('Ajuste WB')]: () => null,
    [tr('Rango dinámico')]: (v) => (/^DR/.test(v) ? v : `DR ${v}`),
  };
  return rows.filter(([, v]) => !NEUTRAL.has(v ?? null)).map(([k, v]) => (short[k] ? short[k](v) : `${k} ${v}`)).filter(Boolean).join(' · ');
}
const block = (r) => [r.named && r.name, settings(r.settings)].filter(Boolean).join('\n');
const exposure = (p) => [p.focal && `${p.focal} mm`, p.aperture && `f/${p.aperture}`, p.shutter && `${p.shutter} s`, p.iso && `ISO ${p.iso}`];

/** `tail` es lo que se pone siempre al final, como las etiquetas. */
export function captionOf(photos, recipes, tail = '') {
  const used = unique(photos.map((p) => p.recipe)).map((id) => recipes.find((r) => r.id === id)).filter((r) => r?.settings);
  const looks = used.length <= FEW ? used.map(block) : [unique(used.map((r) => (r.named ? r.name : r.settings.simulation))).join(' · ')];
  const gear = unique([...photos.map((p) => p.camera), ...photos.map((p) => p.lens)]);
  const shot = [...gear, ...(photos.length === 1 ? exposure(photos[0]) : [])].filter(Boolean).join(' · ');
  return [...looks, shot, tail.trim()].filter(Boolean).join('\n\n');
}

/** En el móvil la página no es segura para el navegador y no hay portapapeles: se copia lo seleccionado. */
async function copy(area) {
  if (isSecureContext && navigator.clipboard) return navigator.clipboard.writeText(area.value);
  area.focus();
  area.select();
  if (!document.execCommand('copy')) throw new Error(tr('Mantén pulsado el texto para copiarlo.'));
}

/** Devuelve la función que enseña el texto de unas fotos. */
export function setupCaption({ api, state }) {
  return async (photos) => {
    let { tail } = await api('/api/caption');
    const box = el('dialog', 'modal'), form = el('form'), bar = el('div', 'bar'), foot = el('div', 'foot'), note = el('span', 'dim first'), close = iconButton('close', tr('Cerrar'), () => box.close());
    const area = Object.assign(el('textarea'), { rows: 10, value: captionOf(photos, state.recipes, tail), spellcheck: false });
    const end = Object.assign(el('input'), { value: tail, maxLength: 300, spellcheck: false, placeholder: '#fujifilm #xt4' }), label = el('label', '', tr('Siempre al final'));
    area.setAttribute('aria-label', tr('Texto para publicar'));
    note.setAttribute('role', 'status');
    bar.append(el('h2', '', tr('Texto para publicar')), close);
    label.append(end);
    // Solo cambia el final: lo que se haya escrito a mano se queda.
    end.oninput = () => {
      const old = tail.trim(), now = end.value.trim();
      const body = old && area.value.endsWith(old) ? area.value.slice(0, -old.length) : area.value;
      area.value = [body.trimEnd(), now].filter(Boolean).join('\n\n');
      tail = end.value;
    };
    end.onchange = async () => { try { await api('/api/caption', { tail }); } catch (e) { note.textContent = e.message; } };
    foot.append(note, el('button', 'main', tr('Copiar')));
    form.append(bar, area, label, foot);
    form.onsubmit = async (e) => {
      e.preventDefault();
      try { await copy(area); note.textContent = tr('Copiado'); } catch (err) { note.textContent = err.message; }
    };
    // Lo que se teclea aquí no es para los atajos de la pantalla de debajo.
    box.onkeydown = (e) => e.stopPropagation();
    box.onclose = () => box.remove();
    box.append(form);
    document.body.append(box);
    box.showModal();
  };
}
