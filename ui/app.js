import { askText, sure, tell as warnOf } from './ask.js';
import { askWindow } from './window-bar.js';
import { setupShortcuts } from './shortcuts.js';
import { split } from './split.js';
import { locale, localized, setupLanguage, tr } from './i18n.js';
import { icon, setupIcons, setupMenus } from './icons.js';
import { setupUpdate } from './update-view.js';
import { buildRecipe, defaults, parseRecipeText } from './options.js';
import { settingRows, drawSettings, slotName as nameOfSlot, fillForm, readForm, syncForm } from './recipe-view.js';
import { setupPhone } from './phone-view.js';
import { dayOf, timeOf, dayLabel, matches, isActive, sortByDate, seriesOf, coverOf, versionsOf, outLabel, formatsOf } from './filter.js';
import { sideList, chips, openCalendar } from './collection-view.js';
import { leaveDocked, openRetouch, saveOpen, useLibrary, useLooks } from './retouch-view.js';
import { portable } from './develop.js';
import { setupLooks } from './looks-view.js';
import { nearby } from './film-strip.js';
import { setupXraw, openXraw } from './xraw-view.js';
import { openCanvas } from './canvas-view.js';
import { setupEditors, drawEdited } from './editors-view.js';
import { setupCamera } from './camera-view.js';
import { setupDarkroom } from './darkroom-view.js';
import { families, familyOf, versionName, describe } from './recipe-groups.js';
import { drawBook, drawRecipes, setupRecipe, versionLabel } from './recipes-side.js';
import { drawActive, setupFolding } from './filter-bar.js';
import { setupImport } from './import-view.js';
import { setupLayouts } from './layouts-view.js';
import { setupBackup } from './backup-view.js';
import { setupZoom } from './loupe-zoom.js';
import { setupCompare, MOST } from './compare-view.js';
import { setupLayoutExport } from './layout-export.js';
import { setupExport } from './export-view.js';
import { drawChosen } from './chosen.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
setupIcons();
setupMenus();
setupShortcuts();
setupLanguage($('u-lang'));
const state = { root: null, photos: [], recipes: [], families: [], slots: [], albums: [], recipe: null, version: null, album: null, tag: null, selected: new Set(), anchor: null, shown: [], current: -1, series: new Map(), unfolded: new Set(), work: null, focus: null, follow: false };

async function api(url, body) {
  const res = await fetch(url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = localized(await res.json());
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}
const say = (t) => { $('status').textContent = t; };
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { say(e.message); } };
const recipeOf = (p) => state.recipes.find((r) => r.id === p.recipe);
const stars = (n) => (n > 0 ? '★'.repeat(n) : n < 0 ? '✕' : '');
const src = (p, kind) => `/img/${kind}/${p.id}?v=${p.version}`;

/** Quita la pantalla de carga. */
function ready() {
  const splash = $('splash');
  if (!splash || splash.classList.contains('done')) return;
  splash.classList.add('done');
  setTimeout(() => splash.remove(), 250);
}
async function openFolder(path) {
  const { root } = await api('/api/scan', { path });
  state.root = root;
  $('folder').lastChild.textContent = root.split(/[\\/]/).filter(Boolean).at(-1) ?? root;
  $('folder').title = root;
  state.recipe = state.version = state.album = state.tag = state.recent = null;
  state.scanning = true;
  localStorage.setItem('folder', path);
  // Al abrir la app se enseña lo que ya se conoce mientras se busca lo nuevo.
  if (!state.photos.length) await load();
  let s, lastLoad = Date.now();
  do {
    await new Promise((r) => setTimeout(r, 400));
    s = await api('/api/status');
    say(s.total ? tr`Leyendo ${s.done} de ${s.total}` : tr('Buscando fotos…'));
    if (Date.now() - lastLoad > 4000 && !$('loupe').open) { await load(); lastLoad = Date.now(); }
  } while (s.running);
  state.scanning = false;
  await load();
  if (s.errors.length) say(tr`${s.errors.length} con error. ${s.errors[0]}`);
  await editors.suggest();
}

async function load() {
  const currentId = state.shown[state.current]?.id;
  Object.assign(state, await api('/api/photos?root=' + encodeURIComponent(state.root ?? '')));
  state.families = families(state.recipes, state.photos);
  $('recipe-names').replaceChildren(...state.families.filter((f) => f.named).map((f) => new Option(f.name)));
  state.versions = versionsOf(state.photos);
  if (!state.photos.some((p) => p.edited)) $('f-edited').value = '';
  drawEdited(state);
  options('f-sim', state.recipes.map((r) => r.settings.simulation));
  options('f-lens', state.photos.map((p) => p.lens));
  render();
  refresh();
  if (state.photos.length) ready();
  if ($('loupe').open) { state.current = state.shown.findIndex((p) => p.id === currentId); drawLoupe(); }
}

function options(id, values) {
  const keep = $(id).value;
  $(id).replaceChildren(new Option(tr('Todas'), ''), ...[...new Set(values.filter(Boolean))].sort().map((v) => new Option(v, v)));
  if (id === 'f-lens') $(id).options[0].text = tr('Todos');
  $(id).value = keep;
  if ($(id).selectedIndex < 0) $(id).value = '';
}

const FILTERS = ['f-text', 'f-sim', 'f-lens', 'f-rating', 'f-edited', 'f-format', 'f-out', 'f-from', 'f-to'];
const criteria = () => ({ album: state.album, tag: state.tag, recipe: state.recipe, version: state.version, warn: $('f-warn').checked, ...Object.fromEntries(FILTERS.map((id) => [id.slice(2), $(id).value.trim()])) });
const context = () => ({ recipes: new Map(state.recipes.map((r) => [r.id, r])), albums: new Map(state.albums.map((a) => [a.id, a])) });
const toggle = (key, value) => () => { state[key] = state[key] === value ? null : value; render(); };

// La galería puede tener miles de fotos: cada tarjeta nace vacía y se rellena al acercarse a la vista.
const cards = new Map(); // id de la tarjeta a { box, photos, draw }
const heads = []; // cabeceras de día, con sus fotos
let drawn = null; // con qué se hizo la galería que está a la vista
const near = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) fillCard(e.target); }, { root: $('grid'), rootMargin: '900px' });
function fillCard(box) {
  near.unobserve(box);
  if (!box.firstChild) cards.get(box.dataset.id)?.draw();
  return box;
}
/** Pinta qué está marcado sin rehacer las tarjetas. */
function drawPicked() {
  for (const { box, photos } of cards.values()) {
    const n = photos.filter((p) => state.selected.has(p.id)).length, input = box.querySelector(':scope>input');
    box.classList.toggle('picked', n > 0);
    if (input) { input.checked = n === photos.length; input.indeterminate = n > 0 && n < photos.length; }
  }
  for (const { button, photos } of heads) button.textContent = photos.every((p) => state.selected.has(p.id)) ? tr('Quitar') : tr('Seleccionar');
}

function render() {
  const scroll = $('grid').scrollTop;
  const ctx = context();
  if (!ctx.albums.has(state.album)) state.album = null;
  const tags = new Map();
  for (const p of state.photos) for (const t of p.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
  if (!tags.has(state.tag)) state.tag = null;
  if (!familyOf(state.families, state.recipe)) state.recipe = state.version = null;
  const c = criteria();
  state.shown = sortByDate(state.photos.filter((p) => p.id === state.also || ((!state.recent || state.recent.has(`${p.folder}/${p.name}`)) && matches(p, c, ctx))), $('sort').value === 'old');
  const visible = new Set(state.shown.map((p) => p.id));
  for (const id of state.selected) if (!visible.has(id)) state.selected.delete(id); // nunca actuar sobre fotos ocultas

  sideList($('albums'), state.albums.map((a) => ({ name: a.name, auto: !!a.rule, active: state.album === a.id, onclick: toggle('album', a.id),
    count: state.photos.filter((p) => matches(p, { album: a.id }, ctx)).length })), tr('Ninguno todavía.'));
  $('album-tools').hidden = !state.album;
  const names = [...tags].sort(([a], [b]) => a.localeCompare(b, locale));
  sideList($('tags'), names.map(([name, count]) => ({ name, count, active: state.tag === name, onclick: toggle('tag', name) })), '');
  $('s-tags').hidden = !names.length;
  $('tag-names').replaceChildren(...names.map(([name]) => new Option(name)));
  $('save-rule').hidden = !!state.album || !!state.recent || !isActive(c);
  drawRecipes(state, { choose, show: showRecipe });
  const recipe = familyOf(state.families, state.recipe);
  drawActive([
    state.recent && { text: tr('Última importación'), clear: () => { state.recent = null; } },
    recipe && { text: state.version ? `${recipe.name} · ${versionLabel(recipe, state.version)}` : recipe.name, clear: () => { state.recipe = state.version = null; } },
    state.album && { text: ctx.albums.get(state.album).name, clear: () => { state.album = null; } },
    state.tag && { text: state.tag, clear: () => { state.tag = null; } },
  ].filter(Boolean), render);

  const grouped = $('series').getAttribute('aria-pressed') === 'true';
  state.series = grouped ? seriesOf(state.shown) : new Map();
  // Con las mismas fotos en el mismo orden basta con repintar lo marcado: rehacer miles de tarjetas se nota.
  const now = { photos: state.photos, grouped, open: [...state.unfolded].join(), ids: state.shown.map((p) => p.id).join() };
  if (drawn && Object.keys(now).every((k) => now[k] === drawn[k])) { drawPicked(); drawSelection(); return summary(); }
  drawn = now;
  const cells = [];
  const perDay = Map.groupBy(state.shown, dayOf);
  let last;
  near.disconnect();
  cards.clear();
  heads.length = 0;
  state.shown.forEach((p, i) => {
    const day = dayOf(p);
    if (day !== last || !i) { cells.push(dayHeader(day, perDay.get(day))); last = day; }
    const s = state.series.get(p.id);
    if (!s || isOpen(s) || s[0] === p) cells.push(card(p, i));
  });
  $('grid').replaceChildren(...cells);
  if (!state.shown.length) {
    const none = el('div', 'empty', state.photos.length ? tr('Ninguna foto coincide.') : state.root ? tr('Aquí no hay RAF ni JPEG.') : tr('Los originales no se modifican.'));
    if (!state.root) {
      const row = el('div', 'row');
      row.append(Object.assign(el('button', 'main', tr('Abrir carpeta')), { type: 'button', onclick: () => $('folder').click() }), Object.assign(el('button', '', tr('Importar de la cámara')), { type: 'button', onclick: () => showTab('import') }));
      none.prepend(row);
    }
    $('grid').append(none);
  }
  $('grid').scrollTop = scroll;
  drawSelection();
  summary();
}

function dayHeader(day, photos) {
  const h = el('div', 'day-head');
  if (day) h.dataset.day = day;
  const every = () => photos.every((p) => state.selected.has(p.id));
  const pick = el('button', '', every() ? tr('Quitar') : tr('Seleccionar'));
  heads.push({ button: pick, photos });
  pick.onclick = () => { const all = every(); for (const p of photos) state.selected[all ? 'delete' : 'add'](p.id); render(); };
  h.append(el('h2', '', day ? dayLabel(day) : tr('Sin fecha')), el('span', '', `${photos.length} ${photos.length === 1 ? tr('foto') : tr('fotos')}`), pick);
  return h;
}

// Una serie cerrada ocupa una sola tarjeta, la de su mejor foto.
const isOpen = (s) => s.some((p) => state.unfolded.has(p.id));
const folded = (p) => { const s = state.series.get(p.id); return s && !isOpen(s) ? s : null; };
const cardOf = (p) => { const c = p && cards.get((folded(p)?.[0] ?? p).id); return c && fillCard(c.box); };

const kindOf = (p) => (p.kind === 'developed' ? tr('Revelada') : p.edited ? tr('Editada') : tr('Original'));

function card(p, i) {
  const series = state.series.get(p.id), pile = folded(p), id = p.id;
  if (pile) { p = coverOf(pile); i = state.shown.indexOf(p); }
  const mine = pile ?? [p], picked = mine.some((x) => state.selected.has(x.id));
  const c = el('div', 'card' + (p.rating < 0 ? ' rejected' : '') + (picked ? ' picked' : ''));
  c.dataset.id = pile ? pile[0].id : id;
  if (p.edit) c.classList.add('edited');
  if (pile) c.classList.add('pile'); else if (series) c.classList.add('unfolded');
  cards.set(c.dataset.id, { box: c, photos: mine, draw: () => drawCard(c, p, i, series, pile) });
  near.observe(c);
  return c;
}

function drawCard(c, p, i, series, pile) {
  const mine = pile ?? [p], count = mine.filter((x) => state.selected.has(x.id)).length;
  const open = el('button', 'open');
  const img = el('img');
  img.loading = 'lazy'; img.alt = p.name; img.src = src(p, 'thumb');
  const top = el('div', 'top');
  top.append(el('span', '', p.name), el('span', 'stars', stars(p.rating)), el('time', '', timeOf(p)));
  const line = el('div', 'line'), look = el('div', 'look', recipeOf(p)?.name ?? tr('Sin datos de receta')), kind = el('span', 'format', formatsOf(p));
  if (p.formats.length > 1) kind.classList.add('both');
  line.append(look, kind);
  if (p.edited) look.prepend(el('span', 'kind', `${kindOf(p)} · `));
  if (p.warnings.length) look.prepend(el('span', 'warn', '⚠ '));
  open.append(img, top, line);
  open.onclick = () => { state.current = i; $('loupe').showModal(); drawLoupe(); };
  const box = Object.assign(el('input'), { type: 'checkbox', checked: count === mine.length, indeterminate: count > 0 && count < mine.length });
  box.setAttribute('aria-label', pile ? tr`Seleccionar las ${pile.length} de la serie` : tr`Seleccionar ${p.name}`);
  box.onclick = (e) => {
    // Con Mayús se marca todo el tramo desde la última foto pulsada.
    const from = e.shiftKey && state.anchor ? state.shown.findIndex((x) => x.id === state.anchor) : i;
    for (let n = Math.min(from < 0 ? i : from, i); n <= Math.max(from, i); n++) for (const x of folded(state.shown[n]) ?? [state.shown[n]]) state.selected[box.checked ? 'add' : 'delete'](x.id);
    state.anchor = p.id;
    drawPicked();
    drawSelection();
  };
  c.append(open, box);
  if (series && (pile || series[0] === p)) {
    const n = el('button', 'fold', String(series.length));
    n.title = pile ? tr`Ver las ${series.length} de la serie` : tr('Recoger la serie');
    n.setAttribute('aria-label', n.title);
    n.setAttribute('aria-expanded', String(!pile));
    n.prepend(icon('stack'));
    n.onclick = () => {
      for (const x of series) state.unfolded[pile ? 'add' : 'delete'](x.id);
      render();
      cardOf(series[0])?.querySelector('.fold').focus();
    };
    c.append(n);
  }
  return c;
}

const NEW = 'new';
function albumOptions(select, label, skip = []) {
  select.replaceChildren(new Option(label, ''), ...state.albums.filter((a) => !a.rule && !skip.includes(a.id)).map((a) => new Option(a.name, a.id)), new Option(tr('Nuevo álbum…'), NEW));
}

function drawSelection() {
  const n = state.selected.size;
  $('selection').hidden = !n;
  if (!n) return;
  $('sel-count').textContent = `${n} ${n === 1 ? tr('seleccionada') : tr('seleccionadas')}`;
  $('sel-compare').disabled = n < 2 || n > MOST;
  albumOptions($('sel-album'), tr('Álbum…'));
  $('sel-look').hidden = !state.tone && !looks.any;
  $('sel-look').replaceChildren(new Option(tr('Retoque…'), ''), ...(state.tone ? [new Option(tr('Pegar el copiado'), 'copied')] : []), ...looks.options());
  $('sel-undo').hidden = !state.pasted;
  $('sel-remove').hidden = !state.album || !!state.albums.find((a) => a.id === state.album)?.rule;
}

/** Añade fotos al álbum elegido en un desplegable, creándolo antes si hace falta. */
async function addToAlbum(select, photos) {
  let id = select.value;
  select.value = '';
  if (!id) return;
  if (id === NEW) {
    const name = await askText(tr('Nuevo álbum'), { ok: tr('Crear') });
    if (!name) return;
    ({ id } = await api('/api/albums', { name }));
  }
  const { changed } = await api('/api/albums/photos', { id: Number(id), photos, add: true });
  await load();
  say(tr`${changed} ${changed === 1 ? tr('foto añadida') : tr('fotos añadidas')} a ${state.albums.find((a) => a.id === Number(id)).name}`);
}

function summary() {
  if (!state.root) return;
  if (!state.scanning && document.body.dataset.tab === 'photos') say(state.shown.length === state.photos.length ? tr`${state.photos.length} fotos` : tr`${state.shown.length} de ${state.photos.length} fotos`);
  const n = state.photos.filter((p) => p.pending).length;
  $('export').hidden = !n;
  $('export').textContent = tr`Guardar XMP (${n})`;
  const out = state.photos.filter((p) => p.rating < 0).length;
  $('rejects').hidden = !out;
  $('rejects').textContent = tr`Borrar descartadas (${out})`;
}

/** Manda fotos a la papelera, tras preguntarlo. Devuelve lo que ha pasado, en una frase, o nada si se cancela. */
async function trash(photos) {
  if (!photos.length) return;
  const ids = photos.map((p) => p.id), n = ids.length;
  const c = await api('/api/trash', { photos: ids, check: true });
  const files = [c.raf && `${c.raf} RAF`, c.jpg && `${c.jpg} JPG`].filter(Boolean).join(' + ');
  const note = [files && tr`A la papelera de Windows: ${files}.`, c.layouts && (c.layouts === 1 ? tr('Se usa en un layout.') : tr`Se usa en ${c.layouts} layouts.`)].filter(Boolean).join(' ');
  if (!await sure(n === 1 ? tr`¿Borrar ${photos[0].name}?` : tr`¿Borrar ${n} fotos?`, tr('Borrar'), note)) return;
  await saving;
  const r = await api('/api/trash', { photos: ids });
  for (const id of ids) state.selected.delete(id);
  // En la foto en grande se sigue con la de al lado.
  if ($('loupe').open && r.deleted) state.current += state.shown[state.current + 1] ? 1 : -1;
  await load();
  const done = r.deleted === 1 ? tr('1 foto en la papelera') : tr`${r.deleted} fotos en la papelera`;
  if (!r.problem) return done;
  return [r.deleted && done, r.kept.length && tr`Siguen aquí: ${r.kept.slice(0, 3).join(', ')}${r.kept.length > 3 ? '…' : ''}`, r.problem].filter(Boolean).join('. ');
}
const trashMany = guard(async (photos) => { const t = await trash(photos); if (t) say(t); });
const picked = () => state.photos.filter((p) => state.selected.has(p.id));

/** Pasa a `p` en la foto en grande. Si los filtros la ocultan, se deja a la vista hasta volver a la galería. */
function goTo(p) {
  if (!state.shown.includes(p)) { state.also = p.id; render(); }
  state.current = state.shown.indexOf(p);
  drawLoupe();
}
/** La original y sus versiones: lo revelado en la cámara y lo que ha devuelto el editor. */
function drawVersions(p) {
  const all = state.versions.get(p.id) ?? [];
  $('l-versions').hidden = !all.length;
  $('l-versions').replaceChildren(...all.map((v) => {
    const b = el('button'), film = recipeOf(v)?.settings.simulation;
    b.type = 'button'; b.title = v.name;
    if (v === p) b.setAttribute('aria-current', 'true');
    b.append(Object.assign(new Image(), { src: src(v, 'thumb'), alt: '' }), el('span', '', kindOf(v)));
    if (v.kind !== 'edited' && film) b.append(el('small', '', film));
    b.onclick = () => { goTo(v); $('l-versions').querySelector('[aria-current]')?.focus(); };
    return b;
  }));
}

let way = 1, ahead = []; // hacia dónde se pasa, y las fotos ya pedidas
function drawLoupe() {
  const p = state.shown[state.current];
  if (!p) return $('loupe').close();
  const r = recipeOf(p);
  zoom.show({ small: src(p, 'thumb'), large: src(p, 'large'), full: src(p, 'full') }); $('big').alt = p.name;
  // Se preparan las que vienen, más hacia donde se va pasando.
  ahead = (zoom.on ? [1, -1] : [1, 2, 3, -1]).map((n) => state.shown[state.current + n * way]).filter(Boolean).map((x) => Object.assign(new Image(), { src: src(x, zoom.on ? 'full' : 'large') }));
  if ($('loupe').dataset.id !== p.id) { $('loupe').dataset.id = p.id; $('l-message').textContent = ''; }
  $('l-name').textContent = `${p.name} (${p.formats.join(' + ')}${p.edited ? `, ${kindOf(p).toLowerCase()}` : ''})`;
  $('l-count').textContent = tr`${state.current + 1} de ${state.shown.length}`;
  $('l-before').disabled = !state.shown[state.current - 1];
  $('l-after').disabled = !state.shown[state.current + 1];
  $('l-date').textContent = p.taken ? `${dayLabel(dayOf(p))}, ${timeOf(p)}` : tr('Sin fecha');
  $('l-out').textContent = outLabel(p);
  $('l-exif').textContent = [p.lens, p.focal && `${p.focal} mm`, p.aperture && `f/${p.aperture}`, p.shutter && `${p.shutter} s`, p.iso && `ISO ${p.iso}`].filter(Boolean).join(' · ');
  $('l-warn').textContent = [...p.warnings, p.reducedRange && tr`Hecha en ${p.reducedRange}: con ISO ${p.iso} la cámara no llega a ${r.settings.dynamicRange}`].filter(Boolean).join(' · ');
  $('l-stars').replaceChildren(...[1, 2, 3, 4, 5, -1].map((n) => {
    const b = el('button', (n > 0 ? p.rating >= n : p.rating === -1) ? 'on' : '', n > 0 ? '★' : '✕');
    b.setAttribute('aria-label', n > 0 ? tr`${n} estrellas` : tr('Descartar'));
    b.onclick = () => rate(p.rating === n ? 0 : n);
    return b;
  }));
  drawVersions(p);
  const series = state.series.get(p.id);
  $('l-series').hidden = !series;
  if (series) $('l-series').firstChild.textContent = tr`Serie: ${series.indexOf(p) + 1} de ${series.length}`;
  $('l-dark').hidden = $('l-camera').hidden = !p.formats.includes('RAF');
  $('l-copy').hidden = !Object.keys(portable(p.edit)).length;
  const mine = state.albums.filter((a) => p.albums.includes(a.id));
  chips($('l-albums'), mine.map((a) => a.name), tr('del álbum'), guard(async (name) => { await api('/api/albums/photos', { id: mine.find((a) => a.name === name).id, photos: [p.id], add: false }); await load(); }));
  albumOptions($('l-album'), tr('Álbum…'), p.albums);
  chips($('l-tags'), p.tags, tr('la etiqueta'), guard(async (tag) => { await api('/api/tags', { photos: [p.id], tag, add: false }); await load(); }));
  $('l-form').hidden = $('l-base').hidden = !r;
  const family = r && familyOf(state.families, r.id), main = family?.versions[0];
  $('l-version').textContent = !family || family.versions.length < 2 ? '' : r.id === main.id ? tr('Versión actual') : tr`Versión anterior: ${describe(r, main)}`;
  $('l-recipe').value = r?.named ? r.name : '';
  $('l-recipe').placeholder = r?.name ?? '';
  drawSettings($('l-settings'), r?.settings);
}

const zoom = setupZoom(document.querySelector('#loupe .stage'), $('big'));
const tell = (text) => { $('l-message').textContent = text; compare.say(text); if (!$('loupe').open && !compare.isOpen) say(text); };
const rated = []; // lo puntuado, para deshacerlo; cada paso puede ser de varias fotos
let saving = Promise.resolve(); // en orden, aunque se puntúe más rápido de lo que se guarda
/** Puntúa `changes`, [foto, puntuación]. Se enseña al momento y la que no se pueda guardar vuelve atrás, con un aviso. */
function apply(changes) {
  const show = (rows) => {
    for (const [p, now] of rows) {
      Object.assign(p, now);
      if (state.shown.includes(p)) cardOf(p)?.replaceWith(fillCard(card(p, state.shown.indexOf(p))));
    }
    summary();
    if ($('loupe').open) drawLoupe();
    compare.draw();
  };
  const before = new Map(changes.map(([p]) => [p, { rating: p.rating, pending: p.pending }]));
  show(changes.map(([p, rating]) => [p, { rating, pending: p.formats.includes('RAF') }]));
  for (const [p, rating] of changes) {
    saving = saving.then(() => api('/api/rate', { id: p.id, rating })).catch((e) => {
      show([[p, before.get(p)]]);
      tell(tr`${p.name} se queda como estaba: ${e.message}`);
    });
  }
  return saving;
}
function rate(rating) {
  const p = state.shown[state.current];
  rated.push([{ id: p.id, rating: p.rating }]);
  if (rating && $('l-next').checked && state.shown[state.current + 1]) state.current++;
  return apply([[p, rating]]);
}
let together = null; // las elegidas en la Biblioteca, mientras se comparan
/** Al dejar de compararlas siguen elegidas las que no se han descartado. */
function parted(p) {
  for (const x of together) if (x.rating < 0) state.selected.delete(x.id);
  together = null;
  render();
  cardOf(p)?.querySelector('.open').focus();
}
/** Descarta el resto de la serie o de las comparadas, menos lo que ya tenga estrellas, y pasa a la foto siguiente a la serie. */
function keepThis(p = state.shown[state.current]) {
  const series = together ?? state.series.get(p.id);
  if (!series) return;
  const changes = series.filter((x) => x !== p && x.rating === 0).map((x) => [x, -1]);
  if (p.rating < 0) changes.unshift([p, 0]);
  if (changes.length) rated.push([p, ...changes.map(([x]) => x).filter((x) => x !== p)].map((x) => ({ id: x.id, rating: x.rating })));
  const n = changes.filter(([, r]) => r < 0).length, stay = series.filter((x) => x !== p && x.rating > 0).length;
  const text = `${p.name}: ${n} ${n === 1 ? tr('descartada') : tr('descartadas')}${stay ? tr`, ${stay} con estrellas ${stay === 1 ? tr('se queda') : tr('se quedan')}` : ''}`;
  if (together) {
    if (compare.isOpen) compare.close();
    const saved = apply(changes);
    parted(p);
    say(text);
    return saved;
  }
  const after = Math.max(...series.map((x) => state.shown.indexOf(x))) + 1;
  if (compare.isOpen) compare.close();
  state.current = state.shown[after] ? after : state.shown.indexOf(p);
  const saved = apply(changes);
  drawLoupe();
  $('l-message').textContent = text;
  return saved;
}
/** Puntúa todas las elegidas en la Biblioteca. */
function rateMany(rating) {
  const photos = picked(), changes = photos.filter((p) => p.rating !== rating).map((p) => [p, rating]);
  if (changes.length) rated.push(changes.map(([p]) => ({ id: p.id, rating: p.rating })));
  const saved = apply(changes), n = photos.length;
  render(); // los filtros pueden ocultar las que acaban de cambiar
  say(`${n} ${n === 1 ? tr('foto') : tr('fotos')}: ${rating < 0 ? (n === 1 ? tr('descartada') : tr('descartadas')) : stars(rating) || tr('sin puntuar')}`);
  return saved;
}
async function undoRating() {
  const back = (rated.pop() ?? []).map(({ id, rating }) => [state.photos.find((x) => x.id === id), rating]).filter(([p]) => p);
  if (!back.length) return;
  const [p, rating] = back[0], i = state.shown.indexOf(p);
  if (i >= 0) state.current = i;
  const saved = apply(back);
  if (!$('loupe').open && !compare.isOpen) render();
  tell(tr`Deshecho: ${back.length > 1 ? `${back.length} ${tr('fotos')}` : `${p.name}, ${stars(rating) || tr('sin puntuar')}`}`);
  await saved;
}
const compare = setupCompare({
  src, stars, undo: () => undoRating(), keep: (p) => keepThis(p),
  rate(p, rating) { rated.push([{ id: p.id, rating: p.rating }]); compare.say(''); apply([[p, rating]]); },
  closed(p) { if (together) return parted(p); state.current = state.shown.indexOf(p); drawLoupe(); },
});
const compareThis = () => { const p = state.shown[state.current], s = state.series.get(p.id); if (s) { zoom.off(); compare.open(s, p); } };
function compareSelected() {
  const hidden = picked().filter((p) => !state.shown.includes(p)), photos = [...state.shown.filter((p) => state.selected.has(p.id)), ...hidden]; // en el orden en que se ven
  if (photos.length < 2 || photos.length > MOST) return;
  together = photos;
  compare.open(photos, photos[0]);
}
$('sel-compare').title = tr('Verlas juntas, de 2 a 6 (C)');
$('sel-compare').onclick = compareSelected;
$('l-compare').onclick = () => { $('l-compare').blur(); compareThis(); };
$('l-keep').onclick = () => { $('l-keep').blur(); keepThis(); };
$('series').setAttribute('aria-pressed', String(localStorage.getItem('series') !== 'no'));
$('series').onclick = () => {
  const on = $('series').getAttribute('aria-pressed') !== 'true';
  localStorage.setItem('series', on ? '' : 'no');
  $('series').setAttribute('aria-pressed', String(on));
  state.unfolded.clear();
  render();
};
$('l-next').checked = localStorage.getItem('next') === 'yes';
$('l-next').onchange = () => { localStorage.setItem('next', $('l-next').checked ? 'yes' : ''); $('l-next').blur(); };

$('open').onsubmit = guard(async (e) => { e.preventDefault(); await openFolder($('path').value); });
$('export').onclick = guard(async () => {
  const r = await api('/api/export', { root: state.root });
  await load();
  say(r.errors.length ? tr`${r.errors.length} con error. ${r.errors[0]}` : tr`${r.written} archivos XMP guardados`);
});
$('l-form').onsubmit = guard(async (e) => {
  e.preventDefault();
  // El nombre es de la receta entera: cambia en todas sus versiones.
  for (const v of familyOf(state.families, state.shown[state.current].recipe).versions) await api('/api/recipe', { signature: v.signature, name: $('l-recipe').value });
  $('l-recipe').blur();
  await load();
});
const slotName = (s) => nameOfSlot(s, state.recipes);

function drawPlanner(slots) {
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
    pick.onchange = plannerAction(async () => {
      drawPlanner(await api('/api/slot', { slot: i + 1, signature: pick.value || null }));
      $('p-table').querySelectorAll('select')[i].focus();
    });
    th.append(pick, el('span', 'name', s ? slotName(s) : ''));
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
const plannerAction = (fn) => async () => { try { await fn(); } catch (e) { $('p-status').textContent = e.message; } };

const inLoupe = (fn) => async () => { $('l-message').textContent = ''; try { await fn(state.shown[state.current]); } catch (e) { $('l-message').textContent = e.message; } };
/** La foto anterior o siguiente de una lista. */
const beside = (list, p, d) => { const i = list.findIndex((x) => x.id === p.id); return i < 0 ? undefined : list[i + d]; };
const inGallery = { list: () => state.shown, moved: (p) => { state.current = state.shown.indexOf(p); drawLoupe(); } };
/** `list`: entre qué fotos se pasa con las flechas. `moved`, al pasar a otra; `kept`, tras guardar. */
const retouch = (p, { list, moved, kept, step = false }) => openRetouch({
  step,
  id: p.id, name: p.name, url: src(p, 'base'), current: p.edit,
  save: async (edit) => { await api('/api/edit', { id: p.id, edit }); state.pasted = null; await load(); await kept?.(); },
  find: async (what) => {
    const r = await fetch(`/select?id=${encodeURIComponent(p.id)}&what=${what}`);
    if (!r.ok) throw new Error(localized(await r.json()).error);
    return r.arrayBuffer();
  },
  go: {
    can: (d) => !!beside(list(), p, d),
    strip: () => nearby(list(), list().findIndex((x) => x.id === p.id)).map((x) => ({ id: x.id, name: x.name, edited: !!x.edit, url: src(x, 'thumb') })), id: p.id,
    to: (d, id) => { const next = d ? beside(list(), p, d) : list().find((x) => x.id === id); if (!next) return; moved?.(next); return retouch(next, { list, moved, kept, step }); },
  },
});
$('l-retouch').onclick = inLoupe((p) => retouch(p, inGallery));
$('l-open').onclick = inLoupe(async (p) => { await api('/api/open', { id: p.id }); });
setupXraw({ api, state });
const camera = setupCamera({ api, changed: async () => { await load(); drawPlanner(await api('/api/slots')); } });
$('from-camera').onclick = () => showTab('camera', 'camera');
setupPhone({ api });
// Los bordes de los paneles se arrastran.
const side = { min: 180, max: .4 }, tools = { min: 230, max: .45 };
split($('side'), { name: 'side', css: '--side', edge: 'right', ...side });
split($('cam-nav'), { name: 'cam', css: '--cam', edge: 'right', min: 150, max: .3 });
for (const [name, box] of [['loupe', document.querySelector('#loupe .panel')], ['canvas', $('c-form')], ['layout', $('y-panel')]]) split(box, { name, css: '--wide', owner: box.parentElement, edge: 'left', ...tools });
for (const k of ['r', 'dk']) { // el retoque y el revelado comparten esqueleto y tamaños
  split($(`${k}-left`), { name: 'left', css: '--left', edge: 'right', ...side });
  split($(`${k}-right`), { name: 'right', css: '--right', edge: 'left', ...tools });
}
split($('r-strip'), { name: 'strip', css: '--strip', edge: 'top', min: 36, max: .3, measure: () => $('r-strip').querySelector('button') });
const big = () => $('y-tray').classList.contains('big');
const tray = split($('y-tray'), { name: () => (big() ? 'tray-big' : 'tray'), css: () => (big() ? '--tray' : '--photos'), edge: 'top', min: 70, max: .7, measure: () => (big() ? $('y-tray') : $('y-photos')) });
$('y-big').addEventListener('click', tray.restore);
const pickFolder = async () => (native ? (await api('/api/pick-folder', {})).path : askText(tr('Elegir carpeta'), { field: tr('Ruta'), ok: tr('Elegir') }));
const backupNews = setupBackup({ api, pick: pickFolder });
const editors = setupEditors({ api, state, pick: pickFolder, reload: load, say: (t) => { say(t); $('l-message').textContent = t; } });
$('l-send').onclick = inLoupe((p) => editors.open([p]));
$('sel-send').onclick = () => editors.open(state.shown.filter((p) => state.selected.has(p.id)));
// Al volver a esta ventana, recoge lo que se haya hecho desde el móvil.
window.addEventListener('focus', guard(async () => { if (state.root && !state.scanning && (document.body.dataset.tab !== 'camera' || pane === 'book') && !document.querySelector('dialog[open]') && (await api('/api/mobile')).on) { await load(); if (!$('layouts').hidden) await layouts.sync(); } }));
const choose = (o) => { Object.assign(state, o); render(); };
const showRecipe = setupRecipe({ api, state, choose: (o) => { choose(o); showTab('photos'); }, edit: openEditor, reload: load });
setupFolding();
$('l-camera').onclick = inLoupe((p) => { $('loupe').close(); return showTab('camera', 'xraw', p); });
const darkroom = setupDarkroom({ api, state, src, folder: () => exportFolder(), saved: async (id) => { await load(); return () => { const p = state.photos.find((x) => x.id === id); if (p && $('loupe').open) goTo(p); $('l-message').textContent = tr('Revelada y guardada'); }; }, keep: async (name, settings) => { await api('/api/recipes', { name, settings: buildRecipe(settings) }); await load(); } });
$('sel-trash').onclick = () => trashMany(picked());
$('rejects').onclick = () => { $('menu-folder').hidePopover(); return trashMany(state.photos.filter((p) => p.rating < 0)); };
const trashThis = inLoupe(async (p) => { const t = await trash([p]); if (!t) return; $('l-message').textContent = t; say(t); });
$('l-trash').onclick = trashThis;
$('l-dark').onclick = inLoupe((p) => darkroom.open(p));
const looks = setupLooks({ api, changed: () => drawSelection() });
useLooks(looks);
useLibrary({ find: (id) => state.photos.find((p) => p.id === id), search: (text) => sortByDate(state.photos.filter((p) => matches(p, { text }, context()))), url: (p) => src(p, 'base'), thumb: (p) => src(p, 'thumb') });
$('l-copy').onclick = inLoupe((p) => { state.tone = portable(p.edit); $('l-message').textContent = tr('Copiado. Selecciona fotos en la galería y elige «Retoque…».'); });
$('sel-rate').onchange = () => { const v = $('sel-rate').value; $('sel-rate').value = ''; $('sel-rate').blur(); if (v) rateMany(Number(v)); };
$('sel-look').onchange = guard(async () => {
  const pick = $('sel-look').value, edit = pick === 'copied' ? state.tone : looks.byId(pick)?.edit;
  $('sel-look').value = '';
  if (!edit) return;
  const { changed, before } = await api('/api/edit/paste', { photos: [...state.selected], edit });
  state.pasted = before;
  await load();
  say(tr`Retoque aplicado a ${changed} ${changed === 1 ? tr('foto') : tr('fotos')}`);
});
$('sel-undo').onclick = guard(async () => {
  const back = state.pasted;
  try { while (back.length) { await api('/api/edit', back.at(-1)); back.pop(); } } finally { if (!back.length) state.pasted = null; await load(); }
  say(tr('Retoque deshecho'));
});

const exportFolder = () => localStorage.getItem('export-dest') ?? state.root.replace(/[^\\/]+$/, tr('Exportadas'));
const openLayout = (photos) => openCanvas({ photos, dest: exportFolder(), url: (p) => src(p, 'large'), save: (items, canvas, dest, lot) => api('/api/export-canvas', { photos: items.map(({ photo, x, y }) => ({ id: photo.id, x, y })), dest, root: state.root, canvas, lot }).then((r) => { fresh = false; return r; }) });
let fresh = true; // falso si un lienzo ha exportado fotos y la galería aún no lo sabe
$('canvas').addEventListener('close', guard(async () => { if (fresh) return; fresh = true; await load(); }));
$('l-canvas').onclick = inLoupe((p) => openLayout([p]));
/** Las fotos que pasan de un paso al siguiente: la que se tenía en grande, las marcadas o la que se estaba retocando. */
function chosen() {
  const ids = state.work ?? (state.selected.size ? [...state.selected] : state.follow && state.focus ? [state.focus] : []);
  if (!ids.length) return [];
  const wanted = new Set(ids), at = new Map(state.shown.map((p, i) => [p.id, i]));
  return state.photos.filter((p) => wanted.has(p.id)).sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9));
}
const change = () => showTab('photos');
const layouts = setupLayouts({ chosen, api, state, src, context, looks: () => looks, retouch: (p, list, kept) => retouch(p, { list, kept }), exportPages: setupLayoutExport({ api, state, done: load, exportFolder: () => localStorage.getItem('export-dest') ?? (state.root ? exportFolder() : '') }) });
const exporter = setupExport({ api, state, src, chosen, change, say, frame: (photos) => openLayout(photos), folder: () => exportFolder(), done: () => load() });
const SECTIONS = { photos: document.querySelector('main'), retouch: $('no-retouch'), layouts: $('layouts'), export: $('exporter'), camera: $('cam') };
const PANES = {
  book: () => drawBook(state, { show: showRecipe, src }),
  planner: async () => drawPlanner(await api('/api/slots')),
  camera: () => camera.open(),
  xraw: (photo) => openXraw(photo),
};
let pane = 'book';
/** Las recetas salen de la biblioteca: se vuelven a pintar cuando esta cambia. */
function refresh() { if (document.body.dataset.tab === 'camera' && pane === 'book') PANES.book(); }
/** Retocar entre las fotos elegidas o, si no hay, entre las que enseña la biblioteca, por donde se iba. */
function startRetouch() {
  const some = chosen(), ids = new Set((some.length > 1 || state.work ? some : state.selected.size ? some : state.shown).map((p) => p.id));
  const order = [...ids], list = () => { const now = new Map(state.photos.filter((p) => ids.has(p.id)).map((p) => [p.id, p])); return order.map((id) => now.get(id)).filter(Boolean); };
  const all = list(), p = all.find((x) => x.id === state.focus) ?? all[0];
  if (!p) return;
  const moved = (x) => { state.focus = x.id; state.follow = true; };
  moved(p);
  return retouch(p, { list, moved, step: true });
}
function drawMount() { drawChosen($('y-chosen'), chosen(), { src, change }); }
const STEPS = {
  photos: () => { state.work = null; state.follow = false; render(); }, // por si C1–C7 ha cambiado
  retouch: startRetouch,
  layouts: async () => { drawMount(); await layouts.sync(); },
  export: () => exporter.open(),
  camera: (photo) => guard(PANES[pane])(photo),
};
/** Antes de cerrar la app o de actualizarla: guarda lo que esté a medias. Falso si no se ha podido y se prefiere seguir. */
async function readyToLeave() {
  if (layouts.editing() && !await layouts.leave()) return false;
  return await saveOpen() || sure(tr('¿Salir y perder los últimos cambios?'), tr('Salir'), tr('No se han podido guardar.'));
}
addEventListener('leave-app', async () => {
  let leave = true;
  try { leave = await readyToLeave(); } finally { await askWindow(leave ? 'leave' : 'stay'); }
});
/** Cambia de paso. En Cámara, `part` elige el apartado; si no, sigue en el último. */
async function showTab(name, part, photo = null) {
  if (name === 'import') return importing.open(); // una ventana sobre el paso en el que se esté
  if (name !== 'layouts' && layouts.editing() && !await layouts.leave()) return;
  if (document.body.dataset.tab === 'retouch' && !await leaveDocked()) return;
  document.body.dataset.tab = name;
  for (const [k, box] of Object.entries(SECTIONS)) box.hidden = k !== name;
  for (const b of $('tabs').children) b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false');
  if (name !== 'photos' && !state.scanning) say('');
  if (name === 'camera') {
    pane = part ?? pane;
    for (const b of $('cam-nav').children) { $(b.dataset.pane).hidden = b.dataset.pane !== pane; b.setAttribute('aria-current', b.dataset.pane === pane ? 'page' : 'false'); }
  }
  await STEPS[name](photo);
}
/** Lleva a un paso la foto que está en grande. */
const send = (name) => inLoupe((p) => { state.work = [p.id]; $('loupe').close(); return showTab(name); });
$('l-mount').onclick = send('layouts');
$('l-export').onclick = send('export');
$('r-pick-photos').onclick = change;
for (const [id, name] of [['sel-retouch', 'retouch'], ['sel-mount', 'layouts'], ['sel-export', 'export']]) $(id).onclick = () => showTab(name);
$('y-framed').onclick = () => { const photos = chosen(); if (photos.length) return openLayout(photos); return change().then(() => say(tr('Marca las fotos y pulsa Montar'))); };
for (const b of $('cam-nav').children) b.onclick = () => showTab('camera', b.dataset.pane);
$('import-now').onclick = () => showTab('import');
for (const b of $('tabs').children) b.onclick = () => showTab(b.dataset.tab);
const startLayout = async (photos) => { await showTab('layouts'); layouts.create(photos); };
$('l-layout').onclick = inLoupe((p) => { state.work = [p.id]; $('loupe').close(); return startLayout([p]); });
const importing = setupImport({ api, onDone: guard(async (dest) => { $('path').value = dest; await openFolder(dest); }),
  // Lo recién importado, sin nada más que lo tape.
  onSee: (shots) => {
    $('importer').close();
    for (const id of FILTERS) $(id).value = '';
    $('f-warn').checked = false;
    Object.assign(state, { recipe: null, version: null, album: null, tag: null, recent: new Set(shots) });
    return showTab('photos');
  } });
$('p-fill').onclick = plannerAction(async () => drawPlanner(await api('/api/slots/fill', { root: state.root })));
$('p-copy').onclick = plannerAction(async () => {
  await navigator.clipboard.writeText(state.slots.map((s) => [`C${s.slot} · ${slotName(s)}`,
    ...settingRows(s.settings).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`)].join('\n')).join('\n\n'));
  $('p-status').textContent = tr('Copiado');
});
$('p-print').onclick = () => window.print();
$('p-camera').onclick = () => showTab('camera', 'camera');
let editing = null; // firma de la receta sin fotos que se modifica, o null si es nueva

/** Con `change` modifica esa receta, que aún no tiene fotos; si no, parte de sus ajustes para crear otra. */
function openEditor(recipe, name = '', change = false) {
  editing = change ? recipe.signature : null;
  $('e-title').textContent = editing ? tr('Editar receta') : name ? tr`Nueva versión de ${name}` : tr('Nueva receta');
  $('e-name').value = name;
  $('e-text').value = '';
  $('e-import').open = false;
  $('e-delete').hidden = !editing;
  $('e-status').textContent = '';
  fillForm($('e-fields'), recipe ? recipe.settings : defaults());
  $('editor').showModal();
  $('e-name').focus();
}

const editorAction = (fn) => async (e) => { e?.preventDefault(); try { await fn(); } catch (err) { $('e-status').textContent = err.message; } };
$('new').onclick = () => openEditor(null);
$('l-base').onclick = () => { const r = recipeOf(state.shown[state.current]); openEditor(r, r.named ? r.name : ''); };
$('e-fields').onchange = () => syncForm($('e-fields'));
$('e-close').onclick = () => $('editor').close();
$('e-parse').onclick = () => {
  const { settings, recognized, missing } = parseRecipeText($('e-text').value);
  if (!recognized) { $('e-status').textContent = tr('No reconozco ningún ajuste en ese texto.'); return; }
  fillForm($('e-fields'), settings);
  $('e-status').textContent = missing.length ? tr`Revisa lo que no venía en el texto: ${missing.join(', ')}` : tr('Todo reconocido. Revísalo y ponle nombre.');
};
$('e-form').onsubmit = editorAction(async () => {
  const { signature } = await api('/api/recipes', { name: $('e-name').value, settings: readForm($('e-fields')), replaces: editing });
  $('editor').close();
  await load();
  const r = state.recipes.find((x) => x.signature === signature);
  say(r?.count ? tr`Receta guardada. Coincide con ${r.count} fotos` : tr('Receta guardada'));
});
$('e-delete').onclick = editorAction(async () => {
  if (!await sure(tr`¿Borrar la receta «${$('e-name').value}»?`, tr('Borrar'))) return;
  await api('/api/recipe', { signature: editing, name: '' });
  $('editor').close();
  await load();
});

for (const id of ['f-sim', 'f-lens', 'f-rating', 'f-edited', 'f-format', 'f-out', 'f-from', 'f-to', 'f-warn', 'sort']) $(id).onchange = render;
let typing;
$('f-text').oninput = () => { clearTimeout(typing); typing = setTimeout(render, 200); };
$('open-calendar').onclick = () => openCalendar(state.shown, src, (day) => {
  document.querySelector(`.day-head[data-day="${day}"]`)?.scrollIntoView({ block: 'start' });
});
$('album-new').onclick = guard(async () => {
  const name = await askText(tr('Nuevo álbum'), { ok: tr('Crear') });
  if (!name) return;
  await api('/api/albums', { name });
  await load();
});
$('album-rename').onclick = guard(async () => {
  const name = await askText(tr('Cambiar el nombre del álbum'), { value: state.albums.find((a) => a.id === state.album).name });
  if (!name) return;
  await api('/api/albums', { id: state.album, name });
  await load();
});
$('album-delete').onclick = guard(async () => {
  if (!await sure(tr`¿Borrar el álbum «${state.albums.find((a) => a.id === state.album).name}»?`, tr('Borrar'), tr('Las fotos no se borran.'))) return;
  await api('/api/albums/delete', { id: state.album });
  await load();
});
$('save-rule').onclick = guard(async () => {
  const name = await askText(tr('Nuevo álbum automático'), { ok: tr('Crear'), note: tr('Tendrá siempre las fotos que cumplan los filtros de ahora.') });
  if (!name) return;
  const { id } = await api('/api/albums', { name, rule: criteria() });
  clearFilters();
  state.album = id;
  await load();
});
$('sel-album').onchange = guard(() => addToAlbum($('sel-album'), [...state.selected]));
$('sel-tag').onsubmit = guard(async (e) => {
  e.preventDefault();
  const { changed } = await api('/api/tags', { photos: [...state.selected], tag: $('sel-tag-name').value, add: true });
  $('sel-tag-name').value = '';
  await load();
  say(`${changed} ${changed === 1 ? tr('foto etiquetada') : tr('fotos etiquetadas')}`);
});
$('sel-remove').onclick = guard(async () => { await api('/api/albums/photos', { id: state.album, photos: [...state.selected], add: false }); await load(); });
$('sel-clear').onclick = () => { state.pasted = null; state.selected.clear(); render(); };
$('l-album').onchange = guard(() => addToAlbum($('l-album'), [state.shown[state.current].id]));
$('l-tag').onsubmit = guard(async (e) => {
  e.preventDefault();
  await api('/api/tags', { photos: [state.shown[state.current].id], tag: $('l-tag-name').value, add: true });
  $('l-tag-name').value = '';
  $('l-tag-name').blur(); // devuelve las flechas y los números al visor
  await load();
});
function clearFilters() {
  for (const id of FILTERS) $(id).value = '';
  $('f-warn').checked = false;
  state.recipe = state.version = state.album = state.tag = null;
}
$('clear').onclick = () => { clearFilters(); render(); };
$('close').onclick = () => $('loupe').close();
$('loupe').onclose = () => {
  zoom.off();
  const id = state.shown[state.current]?.id;
  state.also = null;
  render(); // reaplica filtros tras puntuar
  cardOf(state.shown.find((p) => p.id === id))?.querySelector('.open').focus();
};
const step = (n) => { if (state.shown[state.current + n]) { way = n; state.current += n; drawLoupe(); } };
$('l-before').onclick = () => step(-1);
$('l-after').onclick = () => step(1);
document.onkeydown = (e) => {
  const inLibrary = !document.querySelector('dialog[open]') && document.body.dataset.tab === 'photos' && !e.target.matches('input:not([type=checkbox]),select,textarea') && !e.altKey, key = e.key.toLowerCase();
  if (inLibrary && key === 'c' && !e.ctrlKey && !e.metaKey && state.selected.size) { e.preventDefault(); return compareSelected(); }
  if (inLibrary && key === 'a' && (e.ctrlKey || e.metaKey) && state.shown.length) { e.preventDefault(); for (const p of state.shown) state.selected.add(p.id); drawPicked(); return drawSelection(); }
  if (inLibrary && !e.ctrlKey && !e.metaKey && state.selected.size) {
    if (/^[0-5x]$/.test(key)) { e.preventDefault(); return rateMany(key === 'x' ? -1 : Number(key)); }
    if (key === 'escape' && !document.querySelector(':popover-open')) { e.preventDefault(); return $('sel-clear').click(); }
  }
  if (inLibrary && key === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey) { e.preventDefault(); return undoRating(); }
  if (inLibrary && key === 'delete' && state.selected.size) { e.preventDefault(); return trashMany(picked()); }
  if (!$('loupe').open || compare.isOpen || $('editor').open || $('recipe').open || $('retouch').open || $('sender').open || $('darkroom').open || $('canvas').open || ['INPUT', 'SELECT'].includes(e.target.tagName) || e.altKey) return;
  if (e.ctrlKey || e.metaKey) { if (e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undoRating(); } return; }
  const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (move) step(move);
  else if (/^[0-5]$/.test(e.key)) rate(Number(e.key));
  else if (e.key.toLowerCase() === 'x') rate(-1);
  else if (e.key.toLowerCase() === 'q') keepThis();
  else if (e.key.toLowerCase() === 'c') compareThis();
  else if (e.key.toLowerCase() === 'z') zoom.toggle();
  else if (e.key === 'Delete') trashThis();
  else if (e.key === 'Escape' && zoom.on) zoom.off();
  else return;
  e.preventDefault();
};

// En la app de escritorio, las carpetas se eligen con la ventana de Windows.
const about = await api('/api/app').catch(() => ({ native: false }));
const { native } = about;
if (native) setupUpdate({ api, about, ready: readyToLeave });
$('m-firewall').hidden = !native;
// En qué carpeta ha quedado lo exportado.
for (const b of document.querySelectorAll('[data-open]')) b.onclick = async () => { try { await api('/api/open-folder', { path: $(b.dataset.open).value }); } catch (e) { warnOf(e.message); } };
for (const b of document.querySelectorAll('[data-pick]')) {
  b.hidden = !native;
  b.onclick = guard(async () => {
    const { path } = await api('/api/pick-folder', {});
    if (!path) return;
    $(b.dataset.pick).value = path;
    $(b.dataset.pick).dispatchEvent(new Event('input', { bubbles: true }));
    if (b.dataset.pick === 'path') await openFolder(path);
  });
}
$('path').value = localStorage.getItem('folder') ?? '';
await guard(looks.load)();
await guard(load)(); // recetas guardadas, aunque aún no haya carpeta
if ($('path').value) await guard(openFolder)($('path').value);
ready();
await guard(async () => { const problem = await backupNews(); if (problem) say(problem); })();
