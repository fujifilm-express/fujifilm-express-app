// El planificador de C1–C7: qué receta va en cada posición y en qué se diferencian.
import { $, el, guarded } from './dom.js';
import { tr } from './i18n.js';
import { versionName } from './recipe-groups.js';
import { settingRows, slotName } from './recipe-view.js';

/** `drawn` se llama cada vez que la tabla cambia. Devuelve cómo pintar unas posiciones. */
export function setupPlanner({ api, state, drawn }) {
  const action = guarded((t) => { $('p-status').textContent = t; });
  /** Una entrada por receta, en su versión actual, y las colocadas que no lo sean. */
  function choices(slots) {
    const named = state.families.filter((f) => f.named).toSorted((a, b) => a.name.localeCompare(b.name)), others = state.families.filter((f) => !f.named);
    const old = slots.filter((s) => !state.families.some((f) => f.versions[0].signature === s.signature));
    const nameOf = (s) => { const r = state.recipes.find((x) => x.signature === s.signature); return r ? versionName(state.families, r) : s.name; };
    const group = (label, list) => { const g = el('optgroup'); g.label = label; g.append(...list); return g; };
    const current = (f) => new Option(`${f.name} (${f.count || tr('sin fotos')})`, f.versions[0].signature);
    return [...old.map((s) => new Option(nameOf(s), s.signature)), ...named.map(current), ...(others.length ? [group(tr('Sin nombre'), others.map(current))] : [])];
  }
  function draw(slots) {
    state.slots = slots;
    const at = [1, 2, 3, 4, 5, 6, 7].map((n) => slots.find((s) => s.slot === n));
    const head = el('tr');
    head.append(el('th', '', ''), ...at.map((s, i) => {
      const th = el('th', '', `C${i + 1}`);
      const pick = el('select');
      pick.setAttribute('aria-label', tr`Receta para C${i + 1}`);
      pick.append(new Option(tr('Vacía'), ''), ...choices(slots));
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
    drawn();
  }
  $('p-fill').onclick = action(async () => draw(await api('/api/slots/fill', { root: state.root })));
  $('p-copy').onclick = action(async () => {
    await navigator.clipboard.writeText(state.slots.map((s) => [`C${s.slot} · ${slotName(s, state.recipes)}`,
      ...settingRows(s.settings).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`)].join('\n')).join('\n\n'));
    $('p-status').textContent = tr('Copiado');
  });
  $('p-print').onclick = () => window.print();
  return draw;
}
