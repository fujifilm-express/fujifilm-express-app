// Recetas en la barra lateral y la ficha de cada una, con sus versiones.
import { alike, changes, describe, familyOf, suggestion } from './recipe-groups.js';
import { settingRows } from './recipe-view.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const button = (text, onclick) => Object.assign(el('button', '', text), { type: 'button', onclick });
const plural = (n, one, many) => `${n.toLocaleString('es')} ${n === 1 ? one : many}`;
const day = (t) => new Date(`${t.slice(0, 10).replaceAll(':', '-')}T12:00`).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
const open = new Set(); // nombres de las recetas desplegadas

/** Una fila por receta; las versiones se despliegan. `choose({ recipe, version })` filtra la galería. */
export function drawRecipes(state, { choose, show }) {
  const row = (cls, label, count, pressed, onclick) => {
    const b = button('', onclick);
    b.className = `recipe ${cls}`;
    b.title = label;
    b.setAttribute('aria-pressed', pressed);
    b.append(el('span', 'label', label), el('span', '', count));
    return b;
  };
  $('recipes').replaceChildren(...state.families.map((f) => {
    const [main, ...older] = f.versions, box = el('div', 'family');
    const chosen = f.versions.some((v) => v.id === state.recipe);
    const top = row(f.named ? '' : 'unnamed', f.name, f.count, chosen && !state.version, () => (f.count ? choose({ recipe: chosen && !state.version ? null : main.id, version: null }) : show(f)));
    for (const s of state.slots.filter((x) => f.versions.some((v) => v.signature === x.signature)).toReversed()) top.prepend(el('span', 'slot', `C${s.slot}`));
    const more = button('⋯', () => show(f));
    more.setAttribute('aria-label', `Ver y organizar ${f.name}`);
    const line = el('div', 'line');
    if (older.length) {
      const fold = button(open.has(f.name) ? '▾' : '▸', () => { if (!open.delete(f.name)) open.add(f.name); drawRecipes(state, { choose, show }); });
      fold.setAttribute('aria-expanded', open.has(f.name));
      fold.setAttribute('aria-label', `${f.versions.length} versiones de ${f.name}`);
      line.append(fold);
    }
    line.append(top, more);
    box.append(line);
    if (older.length && open.has(f.name)) box.append(...f.versions.map((v) => row('version', v === main ? 'Versión actual' : describe(v, main), v.count, state.version === v.id,
      () => choose(state.version === v.id ? { recipe: null, version: null } : { recipe: main.id, version: v.id }))));
    const like = suggestion(state.families, f);
    if (like) { const b = button(`¿Es una versión de ${like.name}?`, () => show(f)); b.className = 'hint'; box.append(b); }
    return box;
  }));
  if (!state.families.length) $('recipes').append(el('p', 'dim', 'Abre una carpeta y aparecerán las recetas de tus fotos.'));
}

/** Ficha de la receta. `edit(receta, nombre)` abre el editor; `choose` filtra; `reload` vuelve a leer la biblioteca. */
export function setupRecipe({ api, state, choose, edit, reload }) {
  let family = null;
  const say = (t) => { $('q-status').textContent = t; };
  // Un cambio cada vez: mientras se guarda, la ficha aún enseña lo anterior.
  const action = (fn) => async (e) => {
    e?.preventDefault();
    if ($('q-body').inert) return;
    say('');
    $('q-body').inert = true;
    try { await fn(); } catch (err) { say(err.message); }
    $('q-body').inert = false;
  };
  const rename = async (versions, name) => { for (const v of versions) await api('/api/recipe', { signature: v.signature, name }); };
  /** Tras un cambio, sigue en la receta que contiene esa versión. */
  const stay = async (id) => { await reload(); family = familyOf(state.families, id); if (family) draw(); else $('recipe').close(); };

  function draw() {
    const { versions } = family, [main] = versions, many = versions.length > 1;
    $('q-title').textContent = family.name;
    $('q-name').value = family.named ? family.name : '';
    $('q-name').placeholder = family.name;
    $('q-count').textContent = `${plural(family.count, 'foto', 'fotos')}${many ? ` en ${versions.length} versiones` : ''}`;
    const head = el('tr');
    head.append(el('th'), ...versions.map((v, i) => {
      const th = el('th', '', many ? (i ? `Versión anterior ${versions.length - i}` : 'Versión actual') : 'Ajustes');
      const slot = state.slots.find((s) => s.signature === v.signature);
      th.append(el('span', 'name', [slot && `C${slot.slot}`, v.count ? plural(v.count, 'foto', 'fotos') : 'sin fotos', v.last && `última, ${day(v.last)}`].filter(Boolean).join(' · ')));
      const tools = el('div', 'row');
      if (v.count) tools.append(button('Ver fotos', () => { $('recipe').close(); choose({ recipe: main.id, version: many ? v.id : null }); }));
      if (v.manual) tools.append(button('Editar', () => { $('recipe').close(); edit(v, v.name, true); }));
      tools.append(button('Nueva versión', () => { $('recipe').close(); edit(v, family.named ? family.name : '', false); }));
      if (many) tools.append(button('Separar', action(async () => {
        const name = prompt('Nombre para esta versión, que pasará a ser otra receta', `${family.name} ${versions.length - i}`);
        if (!name?.trim()) return;
        await rename([v], name);
        await stay(v.id);
      })));
      th.append(tools);
      return th;
    }));
    const columns = versions.map((v) => settingRows(v.settings));
    const body = el('tbody');
    columns[0].forEach(([label], i) => {
      const values = columns.map((c) => c[i][1]);
      if (values.every((v) => v === null)) return;
      const tr = el('tr', new Set(values).size > 1 ? 'differs' : '');
      tr.append(Object.assign(el('th', '', label), { scope: 'row' }), ...values.map((v) => el('td', '', v ?? '–')));
      body.append(tr);
    });
    const thead = el('thead');
    thead.append(head);
    $('q-table').replaceChildren(thead, body);
    const others = alike(state.families, family), like = suggestion(state.families, family);
    $('q-join').hidden = !others.length;
    $('q-other').replaceChildren(...others.map((o) => new Option(`${o.family.name} (${o.changes === 1 ? '1 ajuste distinto' : `${o.changes} ajustes distintos`})`, o.family.versions[0].id)));
    if (like) $('q-other').value = like.versions[0].id;
    compare();
  }
  function compare() {
    const other = familyOf(state.families, $('q-other').value);
    const rows = other ? changes(family.versions[0], other.versions[0]) : [];
    $('q-diff').textContent = rows.length ? `Frente a ${other.name}, esta tiene ${describe(family.versions[0], other.versions[0])}.` : '';
  }
  $('q-other').onchange = compare;
  $('q-form').onsubmit = action(async () => {
    const name = $('q-name').value.trim();
    if (!name) return say('Escribe un nombre');
    const other = state.families.find((f) => f !== family && f.named && f.name.toLowerCase() === name.toLowerCase());
    if (other && !confirm(`Ya tienes una receta llamada ${other.name}. ¿Unirlas como versiones?`)) return;
    await rename(family.versions, other?.name ?? name);
    await stay(family.versions[0].id);
  });
  $('q-merge').onclick = action(async () => {
    const other = familyOf(state.families, $('q-other').value);
    const name = other.named ? other.name : family.named ? family.name : prompt('Nombre de la receta', '');
    if (!name?.trim()) return;
    const mine = family.versions[0].id;
    await rename([...family.versions, ...other.versions].filter((v) => !v.named || v.name !== name), name);
    await stay(mine);
    say(`Unidas como versiones de ${name}. Puedes volver a separarlas cuando quieras.`);
  });
  $('q-close').onclick = () => $('recipe').close();
  return (f) => { family = f; say(''); draw(); $('recipe').showModal(); };
}
