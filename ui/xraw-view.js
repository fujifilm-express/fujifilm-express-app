import { tr } from './i18n.js';
import { versionName } from './recipe-groups.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
let api, state;
const message = (t, warn) => { $('w-message').textContent = t; $('w-message').className = warn ? 'warn' : ''; };
const action = (fn) => async () => { try { await fn(); } catch (e) { message(e.message, true); } };

function count() {
  const n = $('w-recipes').querySelectorAll('input:checked').length;
  $('w-send').disabled = !n || $('w-send').dataset.ready !== 'true';
  $('w-send').textContent = n ? tr`Enviar ${n} ${n === 1 ? tr('receta') : tr('recetas')}` : tr('Enviar recetas');
}

async function refresh() {
  const s = await api('/api/xraw');
  $('w-missing').hidden = s.installed;
  $('w-setup').hidden = !s.installed || !!s.template;
  $('w-launch').hidden = !s.canLaunch;
  $('w-send').dataset.ready = !!s.template;
  count();
}

export function setupXraw(options) {
  ({ api, state } = options);
  $('w-recipes').onchange = count;
  $('w-check').onclick = action(async () => { message(''); await refresh(); if (!$('w-setup').hidden) message(tr('Todavía no encuentro ningún perfil de tu X-T4.'), true); });
  $('w-launch').onclick = action(async () => { await api('/api/xraw/launch', {}); message(tr('Abriendo X RAW Studio…')); });
  $('w-send').onclick = action(async () => {
    const signatures = [...$('w-recipes').querySelectorAll('input:checked')].map((b) => b.value);
    const r = await api('/api/xraw/send', { root: state.root, signatures });
    const lines = [tr`${r.written.length} ${r.written.length === 1 ? tr('receta enviada') : tr('recetas enviadas')}. Si X RAW Studio ya estaba abierto, ciérralo y vuelve a abrirlo.`];
    for (const w of r.written.filter((x) => x.notes.length)) lines.push(`${w.name}: ${w.notes.join('; ')}.`);
    for (const k of r.skipped) lines.push(tr`${k.name}, no enviada: ${k.reason}.`);
    message(lines.join('\n'), r.skipped.length > 0);
  });
}

/** photo: la foto que se quiere revelar, si se abre desde la vista grande. */
export async function openXraw(photo) {
  message('');
  $('w-photo').hidden = !photo;
  $('w-photo').textContent = photo ? tr`Foto: ${photo.name}.RAF, en ${photo.folder || tr('la carpeta abierta')}` : '';
  $('w-recipes').replaceChildren(...state.recipes.map((r) => {
    const label = el('label');
    const slot = state.slots.some((s) => s.signature === r.signature);
    label.append(Object.assign(el('input'), { type: 'checkbox', value: r.signature, checked: r.named || slot }), el('span', '', versionName(state.families, r)), el('span', 'dim', r.settings.simulation));
    return label;
  }));
  if (!state.recipes.length) $('w-recipes').append(el('p', 'dim', tr('Abre una carpeta o crea una receta.')));
  await action(refresh)();
}
