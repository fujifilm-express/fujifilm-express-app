// El planificador de C1–C7: qué receta va en cada posición y en qué se diferencian.
import { $, el, guarded } from './dom.js';
import { tr } from './i18n.js';
import { versionName } from './recipe-groups.js';
import { settingRows, slotName } from './recipe-view.js';

/** `send` lleva a la pantalla que las escribe en la cámara. Devuelve cómo pintar unas posiciones. */
export function setupPlanner({ api, state, send }) {
  const action = guarded((t) => { $('p-status').textContent = t; });
  function draw(slots) {
    state.slots = slots;
    const at = [1, 2, 3, 4, 5, 6, 7].map((n) => slots.find((s) => s.slot === n));
    const head = el('tr');
    head.append(el('th', '', ''), ...at.map((s, i) => {
      const th = el('th', '', `C${i + 1}`);
      const pick = el('select');
      pick.setAttribute('aria-label', tr`Receta para C${i + 1}`);
      pick.append(new Option(tr('Vacía'), ''), ...state.recipes.map((r) => new Option(`${versionName(state.families, r)} (${r.count || tr('sin fotos')})`, r.signature)));
      for (const x of slots) if (!state.recipes.some((r) => r.signature === x.signature)) pick.append(new Option(x.name, x.signature));
      pick.value = s?.signature ?? '';
      pick.onchange = action(async () => {
        draw(await api('/api/slot', { slot: i + 1, signature: pick.value || null }));
        $('p-table').querySelectorAll('select')[i].focus();
      });
      th.append(pick, el('span', 'name', s ? slotName(s, state.recipes) : ''));
      return th;
    }));
    const columns = at.map((s) => s && settingRows(s.settings));
    const filled = columns.filter(Boolean);
    const body = el('tbody');
    for (const [i, [label]] of (filled[0] ?? []).entries()) {
      if (filled.every((c) => c[i][1] === null)) continue; // p. ej. ajustes de blanco y negro si no hay ninguna
      const tableRow = el('tr');
      const th = el('th', '', label);
      th.scope = 'row';
      tableRow.append(th, ...columns.map((c) => el('td', '', c ? c[i][1] ?? '–' : '')));
      body.append(tableRow);
    }
    const thead = el('thead');
    thead.append(head);
    $('p-table').replaceChildren(thead, body);
    $('p-notes').replaceChildren(...slots.filter((s) => s.similar).map((s) => el('li', '', `C${s.slot}. ${s.similar}`)));
    $('p-fill').disabled = !state.recipes.length || slots.length === 7;
    $('p-copy').disabled = $('p-print').disabled = !slots.length;
    $('p-status').textContent = state.recipes.length || slots.length ? '' : tr('Abre primero una carpeta para ver tus recetas.');
  }
  $('p-fill').onclick = action(async () => draw(await api('/api/slots/fill', { root: state.root })));
  $('p-copy').onclick = action(async () => {
    await navigator.clipboard.writeText(state.slots.map((s) => [`C${s.slot} · ${slotName(s, state.recipes)}`,
      ...settingRows(s.settings).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`)].join('\n')).join('\n\n'));
    $('p-status').textContent = tr('Copiado');
  });
  $('p-print').onclick = () => window.print();
  $('p-camera').onclick = () => send();
  return draw;
}
