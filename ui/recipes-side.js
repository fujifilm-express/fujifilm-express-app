// Recetas en la barra lateral, su sección y la ficha de cada una, con sus versiones.
import { askText, sure } from './ask.js';
import { locale, tr } from './i18n.js';
import { alike, changes, describe, familyOf, suggestion } from './recipe-groups.js';
import { settingRows } from './recipe-view.js';
import { iconButton } from './icons.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const button = (text, onclick) => Object.assign(el('button', '', text), { type: 'button', onclick });
const plural = (n, one, many) => `${n.toLocaleString(locale)} ${n === 1 ? one : many}`;
const day = (t) => new Date(`${t.slice(0, 10).replaceAll(':', '-')}T12:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });

/** Nombre corto de una versión; la primera es la última que se ha usado. */
export function versionLabel(family, id) {
  const i = family.versions.findIndex((v) => v.id === id);
  return i ? tr`Versión ${family.versions.length - i}` : tr('Actual');
}

/** Una fila por receta. Al elegirla se ven sus versiones. `choose({ recipe, version })` filtra la galería. */
export function drawRecipes(state, { choose, show }) {
  const row = (cls, label, versions, count, pressed, onclick, about) => {
    const b = button('', onclick), at = state.slots.filter((s) => versions.some((v) => v.signature === s.signature)).map((s) => `C${s.slot}`);
    b.className = `recipe ${cls}`;
    b.title = about ? `${label}: ${about}` : versions.length > 1 ? tr`${label} · ${versions.length} versiones` : label;
    b.setAttribute('aria-pressed', pressed);
    b.append(el('span', 'label', label));
    if (at.length) b.append(el('span', 'slot', at.join(' ')));
    b.append(el('span', 'count', count || '–'));
    return b;
  };
  const used = state.families.filter((f) => f.count);
  $('recipes').replaceChildren(...used.map((f) => {
    const [main] = f.versions, many = f.versions.length > 1, box = el('div', 'family'), line = el('div', 'line');
    const chosen = f.versions.some((v) => v.id === state.recipe), like = suggestion(state.families, f);
    const label = like ? tr`${f.name}: parece una versión de ${like.name}` : tr`Ver y organizar ${f.name}`;
    const more = iconButton('more', label, () => show(f));
    if (like) more.classList.add('tip');
    line.append(row(f.named ? '' : 'unnamed', f.name, f.versions, f.count, chosen && !state.version, () => choose({ recipe: chosen && !state.version ? null : main.id, version: null })), more);
    box.append(line);
    if (many && chosen) box.append(...f.versions.map((v) => row('version', versionLabel(f, v.id), [v], v.count, state.version === v.id,
      () => choose({ recipe: main.id, version: state.version === v.id ? null : v.id }), v === main ? '' : describe(v, main))));
    return box;
  }));
  if (!used.length) $('recipes').append(el('p', 'dim', tr('Saldrán de tus fotos.')));
}

/** Sección Recetas: todas, también las que aún no tienen fotos, cada una con su mejor foto. */
export function drawBook(state, { show, src }) {
  $('cards').replaceChildren(...state.families.map((f) => {
    const ids = new Set(f.versions.map((v) => v.id)), slots = state.slots.filter((s) => f.versions.some((v) => v.signature === s.signature)).map((s) => `C${s.slot}`);
    const best = state.photos.reduce((a, p) => (ids.has(p.recipe) && p.rating >= 0 && !p.edited && (!a || p.rating > a.rating) ? p : a), null);
    const card = button('', () => show(f)), like = suggestion(state.families, f), look = el('span', 'look');
    card.className = 'recipe-card';
    if (best) look.append(Object.assign(new Image(), { src: src(best, 'thumb'), alt: '', loading: 'lazy' }));
    card.append(look, el('strong', '', f.name));
    if (slots.length) card.append(el('span', 'slot', slots.join(' ')));
    card.append(el('span', 'dim', [f.count ? plural(f.count, tr('foto'), tr('fotos')) : tr('Sin fotos'), f.versions.length > 1 && tr`${f.versions.length} versiones`].filter(Boolean).join(' · ')));
    if (like) card.append(el('span', 'tip', tr`¿Versión de ${like.name}?`));
    return card;
  }));
  if (!state.families.length) $('cards').append(el('p', 'dim', tr('Saldrán de tus fotos. También puedes crear una o traerlas de la cámara.')));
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
    $('q-count').textContent = `${plural(family.count, tr('foto'), tr('fotos'))}${many ? tr` en ${versions.length} versiones` : ''}`;
    const head = el('tr');
    head.append(el('th'), ...versions.map((v, i) => {
      const th = el('th', '', many ? (i ? tr`Versión anterior ${versions.length - i}` : tr('Versión actual')) : tr('Ajustes'));
      const slot = state.slots.find((s) => s.signature === v.signature);
      th.append(el('span', 'name', [slot && `C${slot.slot}`, v.count ? plural(v.count, tr('foto'), tr('fotos')) : tr('sin fotos'), v.last && tr`última, ${day(v.last)}`].filter(Boolean).join(' · ')));
      const tools = el('div', 'row');
      if (v.count) tools.append(button(tr('Ver fotos'), () => { $('recipe').close(); choose({ recipe: main.id, version: many ? v.id : null }); }));
      if (v.manual) tools.append(button(tr('Editar'), () => { $('recipe').close(); edit(v, v.name, true); }));
      tools.append(button(tr('Nueva versión'), () => { $('recipe').close(); edit(v, family.named ? family.name : '', false); }));
      if (many) tools.append(button(tr('Separar'), action(async () => {
        const name = await askText(tr('Separar como otra receta'), { value: `${family.name} ${versions.length - i}`, ok: tr('Separar') });
        if (!name) return;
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
      const tableRow = el('tr', new Set(values).size > 1 ? 'differs' : '');
      tableRow.append(Object.assign(el('th', '', label), { scope: 'row' }), ...values.map((v) => el('td', '', v ?? '–')));
      body.append(tableRow);
    });
    const thead = el('thead');
    thead.append(head);
    $('q-table').replaceChildren(thead, body);
    const others = alike(state.families, family), like = suggestion(state.families, family);
    $('q-join').hidden = !others.length;
    $('q-other').replaceChildren(...others.map((o) => new Option(`${o.family.name} (${o.changes === 1 ? tr('1 ajuste distinto') : tr`${o.changes} ajustes distintos`})`, o.family.versions[0].id)));
    if (like) $('q-other').value = like.versions[0].id;
    compare();
  }
  function compare() {
    const other = familyOf(state.families, $('q-other').value);
    const rows = other ? changes(family.versions[0], other.versions[0]) : [];
    $('q-diff').textContent = rows.length ? tr`Frente a ${other.name}, esta tiene ${describe(family.versions[0], other.versions[0])}.` : '';
  }
  $('q-other').onchange = compare;
  $('q-form').onsubmit = action(async () => {
    const name = $('q-name').value.trim();
    if (!name) return say(tr('Escribe un nombre'));
    const other = state.families.find((f) => f !== family && f.named && f.name.toLowerCase() === name.toLowerCase());
    if (other && !await sure(tr`Ya tienes una receta llamada ${other.name}`, tr('Unir como versiones'))) return;
    await rename(family.versions, other?.name ?? name);
    await stay(family.versions[0].id);
  });
  $('q-merge').onclick = action(async () => {
    const other = familyOf(state.families, $('q-other').value);
    const name = other.named ? other.name : family.named ? family.name : await askText(tr('Unir como versiones'), { ok: tr('Unir') });
    if (!name) return;
    const mine = family.versions[0].id;
    await rename([...family.versions, ...other.versions].filter((v) => !v.named || v.name !== name), name);
    await stay(mine);
    say(tr`Unidas como versiones de ${name}. Puedes volver a separarlas cuando quieras.`);
  });
  $('q-close').onclick = () => $('recipe').close();
  return (f) => { family = f; say(''); draw(); $('recipe').showModal(); };
}
