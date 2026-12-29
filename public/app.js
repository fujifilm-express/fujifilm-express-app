import { FIELDS, applies, defaults, parseRecipeText } from './options.js';
import { openStats } from './stats-view.js';
import { setupImport } from './import-view.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const state = { root: null, photos: [], recipes: [], slots: [], recipe: null, shown: [], current: -1 };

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
  state.recipe = null;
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

function matches(p) {
  const rating = $('f-rating').value, iso = $('f-iso').value.split('-').map(Number);
  return (!state.recipe || p.recipe === state.recipe)
    && (!$('f-sim').value || recipeOf(p)?.settings.simulation === $('f-sim').value)
    && (!$('f-lens').value || p.lens === $('f-lens').value)
    && (!$('f-iso').value || (p.iso >= iso[0] && p.iso <= iso[1]))
    && (!rating || (rating === 'none' ? p.rating === 0 : rating === 'reject' ? p.rating === -1 : p.rating >= Number(rating)))
    && (!$('f-warn').checked || p.warnings.length > 0);
}

function render() {
  const scroll = $('grid').scrollTop;
  state.shown = state.photos.filter(matches);
  $('recipes').replaceChildren(...state.recipes.map((r) => {
    const b = el('button', 'recipe' + (r.named ? '' : ' unnamed'));
    b.setAttribute('aria-pressed', state.recipe === r.id);
    b.title = r.name;
    const slot = state.slots.find((s) => s.signature === r.signature);
    if (slot) b.append(el('span', 'slot', `C${slot.slot}`));
    b.append(el('span', 'label', r.name), el('span', '', r.count));
    b.onclick = () => { if (!r.count) return openEditor(r); state.recipe = state.recipe === r.id ? null : r.id; render(); };
    return b;
  }));
  $('grid').replaceChildren(...state.shown.map((p, i) => card(p, i)));
  if (!state.shown.length) $('grid').append(el('p', 'empty', state.photos.length ? 'Ninguna foto coincide con los filtros.' : 'Abre una carpeta con RAF o JPEG de tu cámara. Los originales no se modifican.'));
  $('grid').scrollTop = scroll;
  summary();
}

function card(p, i) {
  const c = el('button', 'card' + (p.rating < 0 ? ' rejected' : ''));
  c.dataset.id = p.id;
  const img = el('img');
  img.loading = 'lazy'; img.alt = p.name; img.src = src(p, 'thumb');
  const top = el('div', 'top');
  top.append(el('span', '', p.name), el('span', 'stars', stars(p.rating)));
  const look = el('div', 'look', recipeOf(p)?.name ?? 'Sin datos de receta');
  if (p.warnings.length) look.prepend(el('span', 'warn', '⚠ '));
  c.append(img, top, look);
  c.onclick = () => { state.current = i; $('loupe').showModal(); drawLoupe(); };
  return c;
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
  $('l-name').textContent = `${p.name} (${p.formats.join(' + ')})`;
  $('l-exif').textContent = [p.lens, p.focal && `${p.focal} mm`, p.aperture && `f/${p.aperture}`, p.shutter && `${p.shutter} s`, p.iso && `ISO ${p.iso}`].filter(Boolean).join(' · ');
  $('l-warn').textContent = [...p.warnings, p.reducedRange && `Hecha en ${p.reducedRange}: con ISO ${p.iso} la cámara no llega a ${r.settings.dynamicRange}`].filter(Boolean).join(' · ');
  $('l-stars').replaceChildren(...[1, 2, 3, 4, 5, -1].map((n) => {
    const b = el('button', (n > 0 ? p.rating >= n : p.rating === -1) ? 'on' : '', n > 0 ? '★' : '✕');
    b.setAttribute('aria-label', n > 0 ? `${n} estrellas` : 'Descartar');
    b.onclick = () => rate(p.rating === n ? 0 : n);
    return b;
  }));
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

for (const id of ['f-sim', 'f-lens', 'f-iso', 'f-rating', 'f-warn']) $(id).onchange = render;
$('clear').onclick = () => { for (const id of ['f-sim', 'f-lens', 'f-iso', 'f-rating']) $(id).value = ''; $('f-warn').checked = false; state.recipe = null; render(); };
$('close').onclick = () => $('loupe').close();
$('loupe').onclose = () => {
  const id = state.shown[state.current]?.id;
  render(); // reaplica filtros tras puntuar
  document.querySelector(`.card[data-id="${id}"]`)?.focus();
};
document.onkeydown = (e) => {
  if (!$('loupe').open || $('editor').open || e.target.tagName === 'INPUT' || e.ctrlKey || e.metaKey || e.altKey) return;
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
