import { FIELDS, applies, defaults, parseRecipeText } from './options.js';
import { openStats } from './stats-view.js';
import { dayOf, timeOf, dayLabel, matches, isActive, sortByDate } from './filter.js';
import { sideList, chips, openCalendar } from './collection-view.js';
import { openRetouch, toneOnly } from './retouch-view.js';
import { setupXraw, openXraw } from './xraw-view.js';
import { setupImport } from './import-view.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const state = { root: null, photos: [], recipes: [], slots: [], albums: [], recipe: null, album: null, tag: null, selected: new Set(), anchor: null, shown: [], current: -1 };

async function api(url, body) {
  const res = await fetch(url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
const say = (t) => { $('status').textContent = t; };
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { say(e.message); } };
const recipeOf = (p) => state.recipes.find((r) => r.id === p.recipe);
const signed = (n) => (n > 0 ? `+${n}` : String(n).replace('-', '−'));
const stars = (n) => (n > 0 ? '★'.repeat(n) : n < 0 ? '✕' : '');
const src = (p, kind) => `/img/${kind}/${p.id}?v=${p.version}`;

const WORDS = { Off: 'No', Weak: 'Débil', Strong: 'Fuerte', Small: 'Pequeño', Large: 'Grande' };
const show = (v) => (v === null || v === undefined ? null : typeof v === 'number' ? signed(v) : v);
const translate = (v) => v?.split(' ').map((w) => WORDS[w] ?? w).join(' ') ?? null;

/** Ajustes en el orden del menú de calidad de imagen de la X-T4. */
const settingRows = (s) => [['Simulación', s.simulation], ['Mono: cálido/frío', show(s.monoWarmCool)], ['Mono: magenta/verde', show(s.monoMagentaGreen)],
  ['Grano', translate(s.grain)], ['Color Chrome', translate(s.colorChrome)], ['Color Chrome azul', translate(s.colorChromeBlue)],
  ['Balance de blancos', s.whiteBalance], ['Ajuste WB', `R${signed(s.wbRed)} B${signed(s.wbBlue)}`], ['Rango dinámico', s.dynamicRange],
  ['Altas luces', show(s.highlight)], ['Sombras', show(s.shadow)], ['Color', show(s.color)], ['Nitidez', show(s.sharpness)],
  ['Reducción de ruido', show(s.noiseReduction)], ['Claridad', show(s.clarity)]];

async function openFolder(path) {
  const { root } = await api('/api/scan', { path });
  state.root = root;
  state.recipe = state.album = state.tag = null;
  state.scanning = true;
  localStorage.setItem('folder', path);
  let s, lastLoad = Date.now();
  do {
    await new Promise((r) => setTimeout(r, 400));
    s = await api('/api/status');
    say(s.total ? `Leyendo ${s.done} de ${s.total}` : 'Buscando fotos…');
    if (Date.now() - lastLoad > 4000 && !$('loupe').open) { await load(); lastLoad = Date.now(); }
  } while (s.running);
  state.scanning = false;
  await load();
  if (s.errors.length) say(`${s.errors.length} con error. ${s.errors[0]}`);
}

async function load() {
  const currentId = state.shown[state.current]?.id;
  Object.assign(state, await api('/api/photos?root=' + encodeURIComponent(state.root ?? '')));
  options('f-sim', state.recipes.map((r) => r.settings.simulation));
  options('f-lens', state.photos.map((p) => p.lens));
  render();
  if ($('loupe').open) { state.current = state.shown.findIndex((p) => p.id === currentId); drawLoupe(); }
}

function options(id, values) {
  const keep = $(id).value;
  $(id).replaceChildren(new Option('Todas', ''), ...[...new Set(values.filter(Boolean))].sort().map((v) => new Option(v, v)));
  if (id === 'f-lens') $(id).options[0].text = 'Todos';
  $(id).value = keep;
  if ($(id).selectedIndex < 0) $(id).value = '';
}

const FILTERS = ['f-text', 'f-sim', 'f-lens', 'f-iso', 'f-rating', 'f-from', 'f-to'];
const criteria = () => ({ album: state.album, tag: state.tag, recipe: state.recipe, warn: $('f-warn').checked, ...Object.fromEntries(FILTERS.map((id) => [id.slice(2), $(id).value.trim()])) });
const context = () => ({ recipes: new Map(state.recipes.map((r) => [r.id, r])), albums: new Map(state.albums.map((a) => [a.id, a])) });
const toggle = (key, value) => () => { state[key] = state[key] === value ? null : value; render(); };

function render() {
  const scroll = $('grid').scrollTop;
  const ctx = context();
  if (!ctx.albums.has(state.album)) state.album = null;
  const tags = new Map();
  for (const p of state.photos) for (const t of p.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
  if (!tags.has(state.tag)) state.tag = null;
  const c = criteria();
  state.shown = sortByDate(state.photos.filter((p) => matches(p, c, ctx)), $('sort').value === 'old');
  const visible = new Set(state.shown.map((p) => p.id));
  for (const id of state.selected) if (!visible.has(id)) state.selected.delete(id); // nunca actuar sobre fotos ocultas

  sideList($('albums'), state.albums.map((a) => ({ name: a.name, auto: !!a.rule, active: state.album === a.id, onclick: toggle('album', a.id),
    count: state.photos.filter((p) => matches(p, { album: a.id }, ctx)).length })), 'Selecciona fotos en la galería para crear el primero.');
  $('album-tools').hidden = !state.album;
  const names = [...tags].sort(([a], [b]) => a.localeCompare(b, 'es'));
  sideList($('tags'), names.map(([name, count]) => ({ name, count, active: state.tag === name, onclick: toggle('tag', name) })), 'Sin etiquetas todavía.');
  $('tag-names').replaceChildren(...names.map(([name]) => new Option(name)));
  $('save-rule').hidden = !!state.album || !isActive(c);
  $('recipes').replaceChildren(...state.recipes.map((r) => {
    const b = el('button', 'recipe' + (r.named ? '' : ' unnamed'));
    b.setAttribute('aria-pressed', state.recipe === r.id);
    b.title = r.name;
    const slot = state.slots.find((s) => s.signature === r.signature);
    if (slot) b.append(el('span', 'slot', `C${slot.slot}`));
    b.append(el('span', 'label', r.name), el('span', '', r.count));
    b.onclick = () => { if (!r.count) return openEditor(r); toggle('recipe', r.id)(); };
    return b;
  }));

  const cells = [];
  const perDay = Map.groupBy(state.shown, dayOf);
  let last;
  state.shown.forEach((p, i) => {
    const day = dayOf(p);
    if (day !== last || !i) { cells.push(dayHeader(day, perDay.get(day))); last = day; }
    cells.push(card(p, i));
  });
  $('grid').replaceChildren(...cells);
  if (!state.shown.length) $('grid').append(el('p', 'empty', state.photos.length ? 'Ninguna foto coincide con los filtros.' : 'Abre una carpeta con RAF o JPEG de tu cámara. Los originales no se modifican.'));
  $('grid').scrollTop = scroll;
  drawSelection();
  summary();
}

function dayHeader(day, photos) {
  const h = el('div', 'day-head');
  if (day) h.dataset.day = day;
  const all = photos.every((p) => state.selected.has(p.id));
  const pick = el('button', '', all ? 'Quitar selección' : 'Seleccionar día');
  pick.onclick = () => { for (const p of photos) state.selected[all ? 'delete' : 'add'](p.id); render(); };
  h.append(el('h2', '', day ? dayLabel(day) : 'Sin fecha'), el('span', '', `${photos.length} ${photos.length === 1 ? 'foto' : 'fotos'}`), pick);
  return h;
}

function card(p, i) {
  const picked = state.selected.has(p.id);
  const c = el('div', 'card' + (p.rating < 0 ? ' rejected' : '') + (picked ? ' picked' : ''));
  c.dataset.id = p.id;
  const open = el('button', 'open');
  const img = el('img');
  img.loading = 'lazy'; img.alt = p.name; img.src = src(p, 'thumb');
  const top = el('div', 'top');
  if (p.edit) c.classList.add('edited');
  top.append(el('span', '', p.name), el('span', 'stars', stars(p.rating)), el('time', '', timeOf(p)));
  const look = el('div', 'look', recipeOf(p)?.name ?? 'Sin datos de receta');
  if (p.warnings.length) look.prepend(el('span', 'warn', '⚠ '));
  open.append(img, top, look);
  open.onclick = () => { state.current = i; $('loupe').showModal(); drawLoupe(); };
  const box = Object.assign(el('input'), { type: 'checkbox', checked: picked });
  box.setAttribute('aria-label', `Seleccionar ${p.name}`);
  box.onclick = (e) => {
    // Con Mayús se marca todo el tramo desde la última foto pulsada.
    const from = e.shiftKey && state.anchor ? state.shown.findIndex((x) => x.id === state.anchor) : i;
    for (let n = Math.min(from < 0 ? i : from, i); n <= Math.max(from, i); n++) state.selected[box.checked ? 'add' : 'delete'](state.shown[n].id);
    state.anchor = p.id;
    render();
    document.querySelector(`.card[data-id="${p.id}"] input`)?.focus();
  };
  c.append(open, box);
  return c;
}

const NEW = 'new';
function albumOptions(select, label, skip = []) {
  select.replaceChildren(new Option(label, ''), ...state.albums.filter((a) => !a.rule && !skip.includes(a.id)).map((a) => new Option(a.name, a.id)), new Option('Nuevo álbum…', NEW));
}

function drawSelection() {
  const n = state.selected.size;
  $('selection').hidden = !n;
  if (!n) return;
  $('sel-count').textContent = `${n} ${n === 1 ? 'seleccionada' : 'seleccionadas'}`;
  albumOptions($('sel-album'), 'Añadir a un álbum…');
  $('sel-paste').hidden = !state.tone;
  $('sel-remove').hidden = !state.album || !!state.albums.find((a) => a.id === state.album)?.rule;
}

/** Añade fotos al álbum elegido en un desplegable, creándolo antes si hace falta. */
async function addToAlbum(select, photos) {
  let id = select.value;
  select.value = '';
  if (!id) return;
  if (id === NEW) {
    const name = prompt('Nombre del álbum');
    if (!name?.trim()) return;
    ({ id } = await api('/api/albums', { name }));
  }
  const { changed } = await api('/api/albums/photos', { id: Number(id), photos, add: true });
  await load();
  say(`${changed} ${changed === 1 ? 'foto añadida' : 'fotos añadidas'} a ${state.albums.find((a) => a.id === Number(id)).name}`);
}

function summary() {
  if (!state.root) return;
  if (!state.scanning) say(state.shown.length === state.photos.length ? `${state.photos.length} fotos` : `${state.shown.length} de ${state.photos.length} fotos`);
  const n = state.photos.filter((p) => p.pending).length;
  $('export').hidden = !n;
  $('export').textContent = `Guardar ${n} en XMP`;
}

function drawLoupe() {
  const p = state.shown[state.current];
  if (!p) return $('loupe').close();
  const r = recipeOf(p);
  $('big').src = src(p, 'large'); $('big').alt = p.name;
  for (const n of [1, -1]) if (state.shown[state.current + n]) new Image().src = src(state.shown[state.current + n], 'large');
  if ($('loupe').dataset.id !== p.id) { $('loupe').dataset.id = p.id; $('l-message').textContent = ''; }
  $('l-name').textContent = `${p.name} (${p.formats.join(' + ')})`;
  $('l-date').textContent = p.taken ? `${dayLabel(dayOf(p))}, ${timeOf(p)}` : 'Sin fecha';
  $('l-exif').textContent = [p.lens, p.focal && `${p.focal} mm`, p.aperture && `f/${p.aperture}`, p.shutter && `${p.shutter} s`, p.iso && `ISO ${p.iso}`].filter(Boolean).join(' · ');
  $('l-warn').textContent = [...p.warnings, p.reducedRange && `Hecha en ${p.reducedRange}: con ISO ${p.iso} la cámara no llega a ${r.settings.dynamicRange}`].filter(Boolean).join(' · ');
  $('l-stars').replaceChildren(...[1, 2, 3, 4, 5, -1].map((n) => {
    const b = el('button', (n > 0 ? p.rating >= n : p.rating === -1) ? 'on' : '', n > 0 ? '★' : '✕');
    b.setAttribute('aria-label', n > 0 ? `${n} estrellas` : 'Descartar');
    b.onclick = () => rate(p.rating === n ? 0 : n);
    return b;
  }));
  $('l-camera').hidden = !p.formats.includes('RAF');
  $('l-copy').hidden = !Object.keys(toneOnly(p.edit)).length;
  const mine = state.albums.filter((a) => p.albums.includes(a.id));
  chips($('l-albums'), mine.map((a) => a.name), 'del álbum', guard(async (name) => { await api('/api/albums/photos', { id: mine.find((a) => a.name === name).id, photos: [p.id], add: false }); await load(); }));
  albumOptions($('l-album'), 'Añadir a un álbum…', p.albums);
  chips($('l-tags'), p.tags, 'la etiqueta', guard(async (tag) => { await api('/api/tags', { photos: [p.id], tag, add: false }); await load(); }));
  $('l-form').hidden = !r;
  $('l-recipe').value = r?.named ? r.name : '';
  $('l-recipe').placeholder = r?.name ?? '';
  const s = r?.settings;
  $('l-settings').replaceChildren(...(s ? settingRows(s) : []).filter(([, v]) => v !== null).flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v)]));
}

const rate = guard(async (rating) => {
  const p = state.shown[state.current];
  await api('/api/rate', { id: p.id, rating });
  p.rating = rating;
  p.pending = p.formats.includes('RAF');
  document.querySelector(`.card[data-id="${p.id}"]`)?.replaceWith(card(p, state.shown.indexOf(p)));
  summary();
  if (state.shown[state.current] === p) drawLoupe();
});

$('open').onsubmit = guard(async (e) => { e.preventDefault(); await openFolder($('path').value); });
$('export').onclick = guard(async () => {
  const r = await api('/api/export', { root: state.root });
  await load();
  say(r.errors.length ? `${r.errors.length} con error. ${r.errors[0]}` : `${r.written} archivos XMP guardados`);
});
$('l-form').onsubmit = guard(async (e) => {
  e.preventDefault();
  await api('/api/recipe', { signature: recipeOf(state.shown[state.current]).signature, name: $('l-recipe').value });
  $('l-recipe').blur();
  await load();
});
const slotName = (s) => state.recipes.find((r) => r.signature === s.signature)?.name ?? s.name;

function drawPlanner(slots) {
  state.slots = slots;
  const at = [1, 2, 3, 4, 5, 6, 7].map((n) => slots.find((s) => s.slot === n));
  const head = el('tr');
  head.append(el('th', '', ''), ...at.map((s, i) => {
    const th = el('th', '', `C${i + 1}`);
    const pick = el('select');
    pick.setAttribute('aria-label', `Receta para C${i + 1}`);
    pick.append(new Option('Vacía', ''), ...state.recipes.map((r) => new Option(`${r.name} (${r.count || 'sin fotos'})`, r.signature)));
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
    const tr = el('tr');
    const th = el('th', '', label);
    th.scope = 'row';
    tr.append(th, ...columns.map((c) => el('td', '', c ? c[i][1] ?? '–' : '')));
    body.append(tr);
  }
  const thead = el('thead');
  thead.append(head);
  $('p-table').replaceChildren(thead, body);
  $('p-notes').replaceChildren(...slots.filter((s) => s.similar).map((s) => el('li', '', `C${s.slot}. ${s.similar}`)));
  $('p-fill').disabled = !state.recipes.length || slots.length === 7;
  $('p-copy').disabled = $('p-print').disabled = !slots.length;
  $('p-status').textContent = state.recipes.length || slots.length ? '' : 'Abre primero una carpeta para ver tus recetas.';
}
const plannerAction = (fn) => async () => { try { await fn(); } catch (e) { $('p-status').textContent = e.message; } };

const inLoupe = (fn) => async () => { $('l-message').textContent = ''; try { await fn(state.shown[state.current]); } catch (e) { $('l-message').textContent = e.message; } };
$('l-retouch').onclick = inLoupe((p) => openRetouch({
  name: p.name, url: src(p, 'base'), current: p.edit,
  save: async (edit) => { await api('/api/edit', { id: p.id, edit }); await load(); },
}));
$('l-open').onclick = inLoupe(async (p) => { await api('/api/open', { id: p.id }); });
setupXraw({ api, state });
$('to-camera').onclick = () => openXraw(null);
$('l-camera').onclick = inLoupe((p) => openXraw(p));
$('l-copy').onclick = inLoupe((p) => { state.tone = toneOnly(p.edit); $('l-message').textContent = 'Retoque copiado. Selecciona fotos en la galería y pulsa «Pegar retoque».'; });
$('sel-paste').onclick = guard(async () => {
  const { changed } = await api('/api/edit/paste', { photos: [...state.selected], edit: state.tone });
  await load();
  say(`Retoque aplicado a ${changed} ${changed === 1 ? 'foto' : 'fotos'}`);
});

let exporting = null; // fotos por exportar mientras el diálogo está abierto
function openExport(photos) {
  exporting = photos;
  const root = $('path').value.replace(/[\\/]+$/, '');
  $('x-dest').value = localStorage.getItem('export-dest') ?? root.replace(/[^\\/]+$/, 'Exportadas');
  $('x-title').textContent = photos.length === 1 ? `Exportar ${photos[0].name}` : `Exportar ${photos.length} fotos`;
  $('x-status').textContent = '';
  $('x-start').disabled = false;
  $('exporter').showModal();
}
$('l-export').onclick = inLoupe((p) => openExport([p]));
$('sel-export').onclick = () => openExport(state.shown.filter((p) => state.selected.has(p.id)));
$('x-close').onclick = () => $('exporter').close();
$('exporter').onclose = () => { exporting = null; }; // cerrar detiene la tanda tras la foto en curso
$('x-form').onsubmit = async (e) => {
  e.preventDefault();
  const list = exporting, dest = $('x-dest').value, errors = [];
  localStorage.setItem('export-dest', dest);
  $('x-start').disabled = true;
  let done = 0, last;
  for (const p of list) {
    if (exporting !== list) return say(`Exportación detenida: ${done} de ${list.length}`);
    $('x-status').textContent = `Exportando ${done + errors.length + 1} de ${list.length}…`;
    try { last = await api('/api/export-jpeg', { id: p.id, dest, root: state.root, quality: Number($('x-quality').value), maxSize: Number($('x-size').value) || null }); done++; }
    catch (err) { errors.push(`${p.name}: ${err.message}`); if (!done) break; }
  }
  $('x-start').disabled = false;
  $('x-status').textContent = errors.length ? `${done} exportadas. ${errors.slice(0, 3).join('; ')}` : list.length === 1 ? `Guardada como ${last.name} (${last.width} × ${last.height})` : `${done} fotos exportadas`;
};
setupImport({ api, onDone: guard(async (dest) => { $('path').value = dest; await openFolder(dest); }) });
$('show-stats').onclick = () => openStats(state.photos, state.recipes);
$('plan').onclick = guard(async () => { drawPlanner(await api('/api/slots')); $('planner').showModal(); });
$('p-fill').onclick = plannerAction(async () => drawPlanner(await api('/api/slots/fill', { root: state.root })));
$('p-copy').onclick = plannerAction(async () => {
  await navigator.clipboard.writeText(state.slots.map((s) => [`C${s.slot} · ${slotName(s)}`,
    ...settingRows(s.settings).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`)].join('\n')).join('\n\n'));
  $('p-status').textContent = 'Copiado';
});
$('p-print').onclick = () => window.print();
$('p-close').onclick = () => $('planner').close();
$('planner').onclose = render;
let editing = null; // firma de la receta sin fotos que se modifica, o null si es nueva

function openEditor(recipe) {
  editing = recipe?.manual ? recipe.signature : null;
  $('e-title').textContent = editing ? 'Editar receta' : 'Nueva receta';
  $('e-name').value = editing ? recipe.name : '';
  $('e-text').value = '';
  $('e-import').open = false;
  $('e-delete').hidden = !editing;
  $('e-status').textContent = '';
  fillEditor(recipe ? recipe.settings : defaults());
  $('editor').showModal();
  $('e-name').focus();
}

function fillEditor(settings) {
  const kelvin = /^\d+K$/.test(settings.whiteBalance);
  $('e-fields').replaceChildren(...FIELDS.flatMap((f) => {
    const label = el('label', '', f.label);
    const input = el('select');
    input.name = f.key;
    if (f.options) input.append(...f.options.map(([v, text]) => new Option(text, v)));
    else for (let v = f.range[1]; v >= f.range[0]; v -= f.range[2]) input.append(new Option(signed(v), v));
    input.value = f.key === 'whiteBalance' && kelvin ? 'Kelvin' : settings[f.key] ?? 0;
    label.append(input);
    if (f.key !== 'whiteBalance') return [label];
    const temp = el('label', '', 'Temperatura (K)');
    const n = Object.assign(el('input'), { type: 'number', name: 'kelvin', min: 2500, max: 10000, step: 10, required: true, value: kelvin ? parseInt(settings.whiteBalance, 10) : 5500 });
    temp.append(n);
    return [label, temp];
  }));
  syncEditor();
}

function readEditor() {
  const at = (key) => $('e-fields').querySelector(`[name="${key}"]`).value;
  const s = Object.fromEntries(FIELDS.map((f) => [f.key, f.range ? Number(at(f.key)) : at(f.key)]));
  if (s.whiteBalance === 'Kelvin') s.whiteBalance = `${at('kelvin')}K`;
  return s;
}

/** Muestra solo los ajustes que la cámara permite con esa combinación. */
function syncEditor() {
  const s = readEditor();
  const toggle = (key, on) => { const i = $('e-fields').querySelector(`[name="${key}"]`); i.disabled = !on; i.parentElement.hidden = !on; };
  for (const f of FIELDS) toggle(f.key, applies(f, s));
  toggle('kelvin', /K$/.test(s.whiteBalance));
}

const editorAction = (fn) => async (e) => { e?.preventDefault(); try { await fn(); } catch (err) { $('e-status').textContent = err.message; } };
$('new').onclick = () => openEditor(null);
$('l-base').onclick = () => openEditor({ ...recipeOf(state.shown[state.current]), manual: false });
$('e-fields').onchange = syncEditor;
$('e-close').onclick = () => $('editor').close();
$('e-parse').onclick = () => {
  const { settings, recognized, missing } = parseRecipeText($('e-text').value);
  if (!recognized) { $('e-status').textContent = 'No reconozco ningún ajuste en ese texto.'; return; }
  fillEditor(settings);
  $('e-status').textContent = missing.length ? `Revisa lo que no venía en el texto: ${missing.join(', ')}` : 'Todo reconocido. Revísalo y ponle nombre.';
};
$('e-form').onsubmit = editorAction(async () => {
  const { signature } = await api('/api/recipes', { name: $('e-name').value, settings: readEditor(), replaces: editing });
  $('editor').close();
  await load();
  const r = state.recipes.find((x) => x.signature === signature);
  say(r?.count ? `Receta guardada. Coincide con ${r.count} fotos` : 'Receta guardada');
});
$('e-delete').onclick = editorAction(async () => {
  if (!confirm(`¿Borrar la receta «${$('e-name').value}»?`)) return;
  await api('/api/recipe', { signature: editing, name: '' });
  $('editor').close();
  await load();
});

for (const id of ['f-sim', 'f-lens', 'f-iso', 'f-rating', 'f-from', 'f-to', 'f-warn', 'sort']) $(id).onchange = render;
let typing;
$('f-text').oninput = () => { clearTimeout(typing); typing = setTimeout(render, 200); };
$('open-calendar').onclick = () => openCalendar(state.shown, src, (day) => {
  document.querySelector(`.day-head[data-day="${day}"]`)?.scrollIntoView({ block: 'start' });
});
$('album-new').onclick = guard(async () => {
  const name = prompt('Nombre del álbum');
  if (!name?.trim()) return;
  await api('/api/albums', { name });
  await load();
});
$('album-rename').onclick = guard(async () => {
  const name = prompt('Nuevo nombre', state.albums.find((a) => a.id === state.album).name);
  if (!name?.trim()) return;
  await api('/api/albums', { id: state.album, name });
  await load();
});
$('album-delete').onclick = guard(async () => {
  if (!confirm(`¿Borrar el álbum «${state.albums.find((a) => a.id === state.album).name}»? Las fotos no se borran.`)) return;
  await api('/api/albums/delete', { id: state.album });
  await load();
});
$('save-rule').onclick = guard(async () => {
  const name = prompt('Nombre del álbum automático');
  if (!name?.trim()) return;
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
  say(`${changed} ${changed === 1 ? 'foto etiquetada' : 'fotos etiquetadas'}`);
});
$('sel-remove').onclick = guard(async () => { await api('/api/albums/photos', { id: state.album, photos: [...state.selected], add: false }); await load(); });
$('sel-clear').onclick = () => { state.selected.clear(); render(); };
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
  state.recipe = state.album = state.tag = null;
}
$('clear').onclick = () => { clearFilters(); render(); };
$('close').onclick = () => $('loupe').close();
$('loupe').onclose = () => {
  const id = state.shown[state.current]?.id;
  render(); // reaplica filtros tras puntuar
  document.querySelector(`.card[data-id="${id}"] .open`)?.focus();
};
document.onkeydown = (e) => {
  if (!$('loupe').open || $('editor').open || $('retouch').open || $('exporter').open || $('xraw').open || ['INPUT', 'SELECT'].includes(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (move) { if (state.shown[state.current + move]) { state.current += move; drawLoupe(); } }
  else if (/^[0-5]$/.test(e.key)) rate(Number(e.key));
  else if (e.key.toLowerCase() === 'x') rate(-1);
  else return;
  e.preventDefault();
};

$('path').value = localStorage.getItem('folder') ?? '';
await guard(load)(); // recetas guardadas, aunque aún no haya carpeta
if ($('path').value) guard(openFolder)($('path').value);
