import { request } from './net.js';
import { $, el, src } from './dom.js';
import { locale, photoCount, plural, setupLanguage, tr } from './i18n.js';
import { setupIcons } from './icons.js';
import { coverOf, dayLabel, dayOf, matches, seriesOf, sortByDate, stars } from './filter.js';
import { openCalendar } from './collection-view.js';
import { openCanvas } from './canvas-view.js';
import { setupLayouts } from './layouts-view.js';
import { setupExports } from './exports-view.js';
import { setupCaption } from './caption.js';
import { setupPages } from './mobile-pages.js';
import { setupRecipes } from './mobile-recipes.js';
import { setupViewer } from './mobile-viewer.js';
import { isHole } from './layout.js';
import { families } from './recipe-groups.js';

setupIcons();
setupLanguage($('f-lang'));
const state = { photos: [], recipes: [], slots: [], albums: [], looks: [], shown: [], current: -1, tab: 'photos', slot: null, series: new Map() };

/** Igual que `request`, contando lo que le pasa a un móvil: sin conexión o sin permiso. */
async function api(url, body, read) {
  try { return await request(url, body, read); } catch (e) {
    if (!e.status) throw new Error(tr('No llego al ordenador. Comprueba que la app sigue abierta y que estás en la misma wifi.'));
    if (e.status === 401) showPair();
    throw e;
  }
}

let hiding;
/** `undo` enseña además un botón para deshacer mientras dura el aviso. */
function say(text, undo) {
  clearTimeout(hiding);
  $('message').textContent = $('v-message').textContent = text;
  $('message').hidden = !text;
  $('v-undo').hidden = !undo;
  $('v-undo').onclick = undo ?? null;
  if (text) hiding = setTimeout(() => say(''), undo ? 10000 : 5000);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { say($('pair').hidden ? e.message : ''); } };

function showPair() {
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  $('viewer').hidden = $('app').hidden = $('nav').hidden = true;
  $('pair').hidden = false;
}
$('pair').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/api/pair', { code: $('pair-code').value });
    $('pair').hidden = true;
    $('pair-code').value = $('pair-message').textContent = '';
    await guard(load)();
  } catch (err) { $('pair-message').textContent = err.message; }
};

async function load() {
  const id = state.shown[state.current]?.id;
  Object.assign(state, ...await Promise.all([api('/api/photos'), api('/api/looks')]));
  state.families = families(state.recipes, state.photos);
  $('app').hidden = $('nav').hidden = false;
  choices('f-album', tr('Todos'), state.albums.map((a) => [a.name, a.id]));
  const tags = [...new Set(state.photos.flatMap((p) => p.tags))].sort((a, b) => a.localeCompare(b, locale));
  choices('f-tag', tr('Todas'), tags.map((t) => [t, t]));
  choices('f-recipe', tr('Todas'), state.families.filter((f) => f.count).map((f) => [f.name, f.versions[0].id]));
  $('tag-names').replaceChildren(...tags.map((t) => new Option(t)));
  drawSlots();
  drawRecipes();
  if ($('viewer').hidden) return drawGrid();
  // Con el visor abierto no se vuelve a filtrar: la foto que se mira no debe desaparecer.
  const fresh = new Map(state.photos.map((p) => [p.id, p]));
  state.shown = state.shown.map((p) => fresh.get(p.id)).filter(Boolean);
  state.current = state.shown.findIndex((p) => p.id === id);
  group();
  if (state.current < 0) history.back(); else drawViewer();
}

function choices(id, all, rows) {
  const keep = $(id).value;
  $(id).replaceChildren(new Option(all, ''), ...rows.map(([name, value]) => new Option(name, value)));
  $(id).value = keep;
  if ($(id).selectedIndex < 0) $(id).value = '';
}

const { drawSlots, drawRecipes } = setupRecipes({ api, state, load, say, see(r) { clearFilters(); $('f-recipe').value = r.id; drawGrid(); showTab('photos'); } });
const { openViewer, drawViewer } = setupViewer({ api, state, load, say, guard, drawGrid, cellOf: (id) => cellOf(id), layouts: () => layouts });

/** Las fotos seguidas van juntas, salvo al elegir fotos: ahí hay que verlas todas. */
function group() { state.series = $('f-series').checked && !picked ? seriesOf(state.shown) : new Map(); }
const cellOf = (id) => document.querySelector(`.cell[data-id="${state.series.get(id)?.[0].id ?? id}"]`);
const FILTERS = ['f-text', 'f-rating', 'f-out', 'f-album', 'f-tag', 'f-recipe'];
// Con miles de fotos, cada miniatura nace vacía y se rellena al acercarse a la vista.
const fills = new WeakMap(), near = new IntersectionObserver((list) => {
  for (const e of list) if (e.isIntersecting) { near.unobserve(e.target); fills.get(e.target)(); }
}, { rootMargin: '900px' });
let drawn = null; // con qué se hizo la galería que está a la vista
function drawGrid() {
  const c = Object.fromEntries(FILTERS.map((id) => [id.slice(2), $(id).value.trim()]));
  c.album = Number(c.album) || null;
  const ctx = { recipes: new Map(state.recipes.map((r) => [r.id, r])), albums: new Map(state.albums.map((a) => [a.id, a])) };
  state.shown = sortByDate(state.photos.filter((p) => matches(p, c, ctx)), $('sort').value === 'old');
  const active = FILTERS.slice(1).filter((id) => $(id).value).length;
  $('open-filters').textContent = active ? tr`Filtros (${active})` : tr('Filtros');
  $('open-filters').className = active ? 'on' : '';
  $('count').textContent = state.shown.length === state.photos.length ? photoCount(state.photos.length) : tr`${state.shown.length} de ${state.photos.length} fotos`;
  group();
  // Al volver de una foto sin haber cambiado nada, la galería ya está hecha.
  const now = { photos: state.photos, grouped: state.series.size, list: state.shown.map((p) => p.id + p.rating).join() };
  if (drawn && Object.keys(now).every((k) => now[k] === drawn[k])) return drawPicked();
  drawn = now;
  near.disconnect();
  const cells = [];
  let last;
  state.shown.forEach((p, i) => {
    const pile = state.series.get(p.id);
    if (pile && pile[0] !== p) return;
    const day = dayOf(p);
    if (day !== last || !i) { const h = el('h2', 'day', day ? dayLabel(day) : tr('Sin fecha')); if (day) h.dataset.day = day; cells.push(h); last = day; }
    if (pile) { p = coverOf(pile); i = state.shown.indexOf(p); }
    const b = el('button', 'cell' + (p.rating < 0 ? ' rejected' : ''));
    b.dataset.id = pile ? pile[0].id : p.id;
    fills.set(b, () => {
      b.setAttribute('aria-label', `${pile ? tr`Serie de ${pile.length}, ` : ''}${p.name}${p.rating > 0 ? `, ${plural(p.rating, tr('estrella'), tr('estrellas'))}` : p.rating < 0 ? tr(', descartada') : ''}`);
      b.append(Object.assign(el('img'), { loading: 'lazy', alt: '', src: src(p, 'thumb') }));
      if (p.rating) b.append(el('span', '', stars(p.rating)));
      if (pile) b.append(el('b', '', String(pile.length)));
    });
    near.observe(b);
    b.onclick = () => (picked ? pick(p.id) : openViewer(i));
    cells.push(b);
  });
  if (!cells.length) cells.push(el('p', 'empty', !state.open ? tr('Abre una carpeta de fotos en el ordenador y vuelve a esta pantalla.') : state.photos.length ? tr('Ninguna foto coincide con los filtros.') : tr('La carpeta abierta en el ordenador no tiene fotos.')));
  $('grid').replaceChildren(...cells);
  drawPicked();
}

// Elegir fotos para un lienzo o para un layout; el orden en que se tocan es el de los huecos o las páginas.
const MOST = 20, CANVAS = 4;
let picked = null;
function drawPicked() {
  if (picked) picked = picked.filter((id) => state.photos.some((p) => p.id === id));
  $('pick').hidden = !!picked || !state.photos.length;
  $('picking').hidden = !picked || state.tab !== 'photos';
  $('app').classList.toggle('picking', !!picked);
  for (const c of document.querySelectorAll('.cell')) {
    const n = picked?.indexOf(c.dataset.id) ?? -1;
    if (n < 0) delete c.dataset.pick; else c.dataset.pick = n + 1;
    if (picked) c.setAttribute('aria-pressed', n >= 0); else c.removeAttribute('aria-pressed');
  }
  $('pick-count').textContent = picked?.length ? photoCount(picked.length) : tr('Toca las fotos');
  $('pick-go').disabled = !picked?.length || picked.length > CANVAS;
  $('pick-layout').disabled = !picked?.length;
}
function pick(id) {
  if (picked.includes(id)) picked = picked.filter((x) => x !== id);
  else if (picked.length < MOST) picked.push(id);
  else return say(tr`Un layout tiene como mucho ${MOST} páginas`);
  drawPicked();
}
/** Al empezar o dejar de elegir, las series se abren o se recogen sin perder el sitio de la galería. */
function setPicked(list) {
  const seen = [...document.querySelectorAll('.cell')].find((c) => c.getBoundingClientRect().bottom > 0), id = seen?.dataset.id, top = seen?.getBoundingClientRect().top;
  picked = list;
  drawGrid();
  const now = id && cellOf(id);
  if (now) scrollBy(0, now.getBoundingClientRect().top - top);
}
$('pick').onclick = () => setPicked([]);
$('pick-cancel').onclick = () => setPicked(null);
const chosen = () => picked.map((id) => state.photos.find((p) => p.id === id));
$('pick-go').onclick = () => openLayout(chosen());
$('pick-layout').onclick = () => layouts.create(chosen());

function showTab(tab) {
  state.tab = tab;
  for (const t of ['photos', 'slots', 'recipes', 'layouts', 'exports']) $(`tab-${t}`).hidden = t !== tab;
  for (const b of document.querySelectorAll('[data-tab]')) if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  drawPicked();
  if (tab === 'layouts' && !layouts.editing()) layouts.sync();
  if (tab === 'exports') guard(exports.load)();
  scrollTo(0, 0);
}

$('f-series').checked = localStorage.getItem('series') !== 'no';
$('f-series').onchange = () => { localStorage.setItem('series', $('f-series').checked ? '' : 'no'); drawGrid(); };

// Lienzos: los compone el ordenador a tamaño completo y el móvil recibe el JPEG, sin guardar nada allí.
async function makeCanvas(items, canvas) {
  const make = { photos: items.map(({ photo, x, y }) => ({ id: photo.id, x, y })), canvas };
  const url = `/canvas?v=${items.map((i) => i.photo.version).join()}&make=${encodeURIComponent(JSON.stringify(make))}`;
  await api(url, undefined, (r) => r.blob());
  load().catch(() => {}); // ya constan como exportadas
  if (!$('canvas').open) return { message: '' };
  $('k-img').src = $('k-download').href = url; // la dirección real, no un blob: así funciona «Guardar en Fotos»
  $('k-download').download = `${items[0].photo.name}${items.length > 1 ? tr`_${items.length}fotos` : ''}_${canvas.w}x${canvas.h}.jpg`;
  $('result').showModal();
  return { message: '' };
}
const openLayout = (photos) => openCanvas({ photos, single: true, url: (p) => src(p, 'large'), save: makeCanvas, action: tr('Crear JPEG') });
$('v-canvas').onclick = () => openLayout([state.shown[state.current]]);
$('k-close').onclick = () => $('result').close();

// Layouts: el mismo editor que en el ordenador. Los JPEG se envían al móvil y allí no se guarda nada.
function part(name) {
  for (const b of $('y-tabs').children) b.setAttribute('aria-pressed', b.dataset.part === name);
  for (const d of $('y-parts').children) d.hidden = d.dataset.part !== name;
  $('y-parts').scrollTop = 0;
}
for (const b of $('y-tabs').children) b.onclick = () => part(b.dataset.part);
const looks = {
  get any() { return state.looks.length > 0; },
  options: () => state.looks.map((l) => new Option(l.name, l.id)),
  byId: (id) => state.looks.find((l) => l.id === Number(id)),
};
const { makePages, saveAll } = setupPages({ api, load });
const layouts = setupLayouts({
  looks: () => looks,
  api, state, src, kind: 'medium', exportPages: makePages, back: () => history.back(),
  context: () => ({ recipes: new Map(state.recipes.map((r) => [r.id, r])), albums: new Map(state.albums.map((a) => [a.id, a])) }),
  tapped: (item) => { if (item) part(isHole(item) ? 'tray' : 'frame'); },
  opened: (on) => {
    document.body.style.overflow = on ? 'hidden' : '';
    if (!on) return;
    setPicked(null);
    part('tray');
    if (state.tab !== 'layouts') showTab('layouts');
    if (!history.state?.layout) history.pushState({ layout: true }, '');
  },
});
const exports = setupExports({ api, saveAll, state, caption: guard(setupCaption({ api, state })) });
function clearFilters() { for (const id of FILTERS) $(id).value = ''; }
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => showTab(b.dataset.tab);
$('open-calendar').onclick = () => openCalendar(state.shown, src, (day) => { showTab('photos'); document.querySelector(`.day[data-day="${day}"]`)?.scrollIntoView(); });
$('open-filters').onclick = () => $('filters').showModal();
$('f-close').onclick = $('f-done').onclick = () => $('filters').close();
$('f-clear').onclick = () => { clearFilters(); drawGrid(); $('filters').close(); };
for (const id of [...FILTERS.slice(1), 'sort']) $(id).onchange = drawGrid;
let typing;
$('f-text').oninput = () => { clearTimeout(typing); typing = setTimeout(drawGrid, 250); };
// Al volver a la página, recoge lo que se haya cambiado en el ordenador.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !$('pair').hidden || document.querySelector('dialog[open]')) return;
  await guard(load)();
  if (state.tab === 'layouts' && $('pair').hidden) await layouts.sync();
  if (state.tab === 'exports' && $('pair').hidden) await guard(exports.load)();
});

showTab('photos');
if (history.state?.viewer || history.state?.layout) history.replaceState(null, '');
await guard(load)();
