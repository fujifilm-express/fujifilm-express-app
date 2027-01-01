import { request } from './net.js';
import { $, el, src } from './dom.js';
import { askText } from './ask.js';
import { locale, photoCount, plural, setupLanguage, tr } from './i18n.js';
import { setupIcons } from './icons.js';
import { defaults, parseRecipeText } from './options.js';
import { coverOf, dayLabel, dayOf, formatsOf, matches, outLabel, seriesOf, sortByDate, stars, timeOf } from './filter.js';
import { chips, openCalendar } from './collection-view.js';
import { openCanvas } from './canvas-view.js';
import { setupLayouts } from './layouts-view.js';
import { setupExports } from './exports-view.js';
import { downloadAll, fileName } from './zip.js';
import { setupCaption } from './caption.js';
import { isHole } from './layout.js';
import { families, versionName } from './recipe-groups.js';
import { drawSettings, slotName, fillForm, readForm, syncForm } from './recipe-view.js';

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

// Visor
function openViewer(i) {
  state.current = i;
  $('viewer').hidden = false;
  document.body.style.overflow = 'hidden';
  history.pushState({ viewer: true }, ''); // el gesto de «atrás» del móvil vuelve a la galería
  drawViewer();
}
addEventListener('popstate', async () => {
  if (layouts.editing()) {
    const top = [...document.querySelectorAll('dialog[open]')].pop();
    if (top) top.close();
    if (top || !await layouts.close()) history.pushState({ layout: true }, '');
    return;
  }
  if ($('viewer').hidden) return;
  const open = [...document.querySelectorAll('dialog[open]')].pop(); // encima del visor, «atrás» solo cierra la ventana
  if (open) { open.close(); history.pushState({ viewer: true }, ''); return; }
  const id = state.shown[state.current]?.id;
  $('viewer').hidden = true;
  document.body.style.overflow = '';
  say('');
  drawGrid();
  cellOf(id)?.scrollIntoView({ block: 'center' });
});

function zoom(on, x = 0.5, y = 0.5) {
  const s = $('v-stage');
  s.classList.toggle('zoom', on);
  if (on) s.scrollTo(x * s.scrollWidth - s.clientWidth / 2, y * s.scrollHeight - s.clientHeight / 2);
}

/** Mientras llega la foto por la wifi se ve su miniatura, nunca la anterior con el nombre de la nueva. */
let wanted = '', ahead = [];
function showPhoto(p) {
  const url = src(p, 'large'), img = $('v-img');
  if (wanted === url) return;
  wanted = url;
  const large = Object.assign(new Image(), { src: url });
  if (large.complete) img.src = url;
  else {
    img.src = src(p, 'thumb');
    large.decode().catch(() => {}).then(() => { if (wanted === url) img.src = url; });
  }
  ahead = [1, -1].map((n) => state.shown[state.current + n]).filter(Boolean).map((x) => Object.assign(new Image(), { src: src(x, 'large') }));
}

function drawViewer() {
  const p = state.shown[state.current], r = state.recipes.find((x) => x.id === p.recipe);
  if ($('viewer').dataset.id !== p.id) { zoom(false); $('viewer').dataset.id = p.id; $('v-details').scrollTop = 0; }
  showPhoto(p);
  $('v-img').alt = p.name;
  $('v-name').textContent = tr`${p.name} · ${state.current + 1} de ${state.shown.length}`;
  $('v-date').textContent = p.taken ? `${dayLabel(dayOf(p))}, ${timeOf(p)}` : tr('Sin fecha');
  $('v-out').textContent = outLabel(p);
  $('v-exif').textContent = [formatsOf(p), p.lens, p.focal && `${p.focal} mm`, p.aperture && `f/${p.aperture}`, p.shutter && `${p.shutter} s`, p.iso && `ISO ${p.iso}`].filter(Boolean).join(' · ');
  $('v-warn').textContent = p.warnings.join(' · ');
  $('v-recipe').textContent = r?.name ?? tr('Sin datos de receta');
  drawSettings($('v-settings'), r?.settings);
  const mine = state.albums.filter((a) => p.albums.includes(a.id));
  chips($('v-albums'), mine.map((a) => a.name), tr('del álbum'), guard(async (name) => { await api('/api/albums/photos', { id: mine.find((a) => a.name === name).id, photos: [p.id], add: false }); await load(); }));
  $('v-album').replaceChildren(new Option(tr('Añadir a un álbum…'), ''), ...state.albums.filter((a) => !a.rule && !p.albums.includes(a.id)).map((a) => new Option(a.name, a.id)), new Option(tr('Nuevo álbum…'), 'new'));
  chips($('v-tags'), p.tags, tr('la etiqueta'), guard(async (tag) => { await api('/api/tags', { photos: [p.id], tag, add: false }); await load(); }));
  drawSeries(p);
  drawLooks(p);
  $('v-stars').replaceChildren(...[-1, 1, 2, 3, 4, 5].map((n) => {
    const on = n > 0 ? p.rating >= n : p.rating === -1;
    const b = el('button', (n < 0 ? 'no' : '') + (on ? ' on' : ''), n > 0 ? '★' : '✕');
    b.setAttribute('aria-label', n > 0 ? plural(n, tr('estrella'), tr('estrellas')) : tr('Descartar'));
    b.setAttribute('aria-pressed', on);
    b.onclick = guard(async () => {
      const rating = p.rating === n ? 0 : n;
      await api('/api/rate', { id: p.id, rating });
      p.rating = rating;
      if (state.shown[state.current] !== p || $('viewer').hidden) return;
      if (rating && $('v-advance').checked && state.shown[state.current + 1]) state.current++;
      drawViewer();
    });
    return b;
  }));
}

// Serie: sus tomas en una tira, para pasar de una a otra y quedarse con la mejor.
function drawSeries(p) {
  const series = state.series.get(p.id);
  $('v-series').hidden = !series;
  if (!series) return $('v-strip').replaceChildren();
  $('v-strip').replaceChildren(...series.map((x, n) => {
    const b = el('button', x.rating < 0 ? 'rejected' : '');
    b.setAttribute('aria-label', tr`${n + 1} de ${series.length}, ${x.name}`);
    b.setAttribute('aria-pressed', x === p);
    b.append(Object.assign(el('img'), { alt: '', src: src(x, 'thumb') }));
    if (x.rating > 0) b.append(el('span', '', `${x.rating}★`));
    b.onclick = () => { state.current = state.shown.indexOf(x); drawViewer(); };
    return b;
  }));
  $('v-strip').querySelector('[aria-pressed=true]').scrollIntoView({ block: 'nearest', inline: 'center' });
}
// Estilos: la foto en pequeño con cada uno. Los crea el ordenador, en la pantalla de retoque.
let looking = '';
async function drawLooks(p) {
  const box = $('v-looks');
  if (box.hidden) { looking = ''; return; }
  const key = p.id + state.looks.map((l) => l.id + l.mark + l.name);
  if (looking !== key) {
    looking = key;
    box.scrollLeft = 0;
    box.replaceChildren(...!state.looks.length ? [el('p', '', tr('Guarda estilos al retocar en el ordenador y aplícalos aquí.'))]
      : [{ id: 0, name: tr('Sin estilo'), mark: '', edit: {} }, ...state.looks].map((look) => {
        const b = el('button');
        b.dataset.look = look.id;
        b.append(Object.assign(el('img'), { alt: '', src: `/look?photo=${p.id}&look=${look.id}&v=${p.version}${look.mark}` }), el('span', '', look.name));
        b.onclick = guard(() => dress(p.id, look));
        return b;
      }));
  }
  if (!state.looks.length) return;
  let used = null;
  try { ({ look: used } = await api(`/api/look?photo=${p.id}`)); } catch (e) { say(e.message); }
  if (looking === key) for (const b of box.children) b.setAttribute('aria-pressed', Number(b.dataset.look) === used);
}
async function dress(id, look) {
  const box = $('v-looks');
  if (box.inert) return;
  box.inert = true;
  try {
    const { before } = await api('/api/edit/paste', { photos: [id], edit: look.edit });
    await load();
    say(look.id ? tr`Estilo «${look.name}»` : tr('Sin estilo'), guard(async () => {
      say('');
      await api('/api/edit', before[0]);
      await load();
      say(tr('Deshecho'));
    }));
  } finally { box.inert = false; }
}
/** Puntúa varias seguidas. Devuelve lo hecho, para deshacerlo, y el error si alguna no se ha podido guardar. */
async function rateAll(changes) {
  const done = [];
  try {
    for (const [p, rating] of changes) {
      await api('/api/rate', { id: p.id, rating });
      done.push([p.id, p.rating]);
      p.rating = rating;
    }
  } catch (e) { return { done, error: e.message }; }
  return { done };
}
$('v-keep').onclick = async () => {
  const p = state.shown[state.current], series = state.series.get(p.id);
  const changes = series.filter((x) => x !== p && x.rating === 0).map((x) => [x, -1]);
  if (p.rating < 0) changes.push([p, 0]);
  $('v-keep').disabled = true;
  const { done, error } = await rateAll(changes);
  $('v-keep').disabled = false;
  if ($('viewer').hidden) return;
  const after = Math.max(...series.map((x) => state.shown.findIndex((y) => y.id === x.id))) + 1;
  if (!error && state.shown[state.current]?.id === p.id && state.shown[after]) state.current = after;
  drawViewer();
  const n = done.filter(([id]) => id !== p.id).length, stay = series.filter((x) => x !== p && x.rating > 0).length;
  const undo = async () => {
    say('');
    const find = (id) => state.photos.find((x) => x.id === id);
    const back = await rateAll(done.map(([id, rating]) => [find(id), rating]).filter(([x]) => x));
    if ($('viewer').hidden) return drawGrid();
    const at = state.shown.findIndex((x) => x.id === p.id);
    if (at >= 0) state.current = at;
    drawViewer();
    say(back.error ?? tr('Deshecho'));
  };
  say(error ?? `${p.name}: ${plural(n, tr('descartada'), tr('descartadas'))}${stay ? tr`, ${stay} con estrellas ${stay === 1 ? tr('se queda') : tr('se quedan')}` : ''}`, done.length ? undo : null);
};

function step(n) {
  if (!state.shown[state.current + n]) return say(n > 0 ? tr('Es la última foto') : tr('Es la primera foto'));
  state.current += n;
  drawViewer();
}

// Deslizar cambia de foto; dos toques amplían y, ampliada, el dedo la desplaza.
let start = null, lastTap = null;
const stage = $('v-stage');
$('v-img').draggable = false;
stage.onpointerdown = (e) => { start = e.isPrimary ? { x: e.clientX, y: e.clientY } : null; };
// Sin esto, Chrome puede ignorar el primer toque después de deslizar. Ampliada, el movimiento es del navegador.
stage.addEventListener('touchmove', (e) => { if (!stage.classList.contains('zoom')) e.preventDefault(); }, { passive: false });
stage.onpointercancel = () => { start = null; };
stage.onpointerup = (e) => {
  if (!start || !e.isPrimary) return;
  const dx = e.clientX - start.x, dy = e.clientY - start.y;
  start = null;
  if (Math.hypot(dx, dy) < 12) {
    const near = lastTap && e.timeStamp - lastTap.t < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40;
    lastTap = near ? null : { t: e.timeStamp, x: e.clientX, y: e.clientY };
    if (near) { const b = stage.getBoundingClientRect(); zoom(!stage.classList.contains('zoom'), (e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height); }
  } else if (!stage.classList.contains('zoom') && Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) step(dx < 0 ? 1 : -1);
};
$('v-close').onclick = () => history.back();
// Info y estilos comparten sitio: abrir uno cierra el otro.
const drawers = { 'v-info': 'v-details', 'v-style': 'v-looks' };
for (const b of Object.keys(drawers)) $(b).onclick = () => {
  for (const [other, panel] of Object.entries(drawers)) {
    $(panel).hidden = other !== b || !$(panel).hidden;
    $(other).setAttribute('aria-expanded', !$(panel).hidden);
  }
  drawLooks(state.shown[state.current]);
};
$('f-series').checked = localStorage.getItem('series') !== 'no';
$('f-series').onchange = () => { localStorage.setItem('series', $('f-series').checked ? '' : 'no'); drawGrid(); };
$('v-advance').checked = localStorage.getItem('advance') === '1';
$('v-advance').onchange = () => localStorage.setItem('advance', $('v-advance').checked ? '1' : '');
$('v-album').onchange = guard(async () => {
  const p = state.shown[state.current];
  let id = $('v-album').value;
  $('v-album').value = '';
  if (id === 'new') {
    const name = await askText(tr('Nuevo álbum'), { ok: tr('Crear') });
    if (!name) return;
    ({ id } = await api('/api/albums', { name }));
  }
  if (!id) return;
  await api('/api/albums/photos', { id: Number(id), photos: [p.id], add: true });
  await load();
});
$('v-tag').onsubmit = guard(async (e) => {
  e.preventDefault();
  await api('/api/tags', { photos: [state.shown[state.current].id], tag: $('v-tag-name').value, add: true });
  $('v-tag-name').value = '';
  await load();
});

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
let making = null;
async function makePages({ id, name, doc, photo }) {
  const job = making = {}, stamp = Date.now(), total = doc.pages; // el sello evita ver un JPEG anterior de la misma página
  const empty = doc.items.filter(isHole).length, gone = doc.items.filter((i) => i.photo && (!photo(i.photo) || photo(i.photo).missing)).length;
  $('g-title').textContent = name;
  $('g-warn').textContent = [empty && tr`${plural(empty, tr('marco vacío'), tr('marcos vacíos'))}: en el JPEG se verá el fondo.`, gone && tr`El ordenador no encuentra ${photoCount(gone)}.`].filter(Boolean).join(' ');
  $('g-pages').replaceChildren();
  $('g-all').hidden = true;
  $('g-hint').textContent = '';
  $('ready').showModal();
  const made = [], failed = [], folder = fileName(name);
  for (let page = 0; page < total; page++) {
    if (making !== job) return;
    $('g-status').textContent = tr`Creando la página ${page + 1} de ${total}…`;
    const url = `/layout?id=${id}&page=${page}&v=${stamp}`;
    try { await api(url, undefined, (r) => r.blob()); } catch (e) { failed.push(tr`Página ${page + 1}: ${e.message}`); continue; }
    if (making !== job) return;
    const box = el('figure'), file = `${folder}${total > 1 ? `_${String(page + 1).padStart(2, '0')}` : ''}.jpg`;
    box.append(Object.assign(new Image(), { src: url, alt: tr`Página ${page + 1}` }), Object.assign(el('a', total > 1 ? 'one' : 'main', total > 1 ? tr`Descargar la página ${page + 1}` : tr('Descargar JPEG')), { href: url, download: file }));
    $('g-pages').append(box);
    made.push({ name: file, url });
  }
  if (made.length) load().catch(() => {});
  $('g-status').textContent = [failed.length || total > 1 ? tr`${made.length} de ${plural(total, tr('página lista'), tr('páginas listas'))}.` : '', ...failed].filter(Boolean).join(' ');
  if (!made.length) return;
  $('g-hint').textContent = made.length > 1 ? tr('O mantén pulsada cada imagen para guardarla. Súbelas en este orden.') : tr('Mantén pulsada la imagen para guardarla.');
  $('g-all').hidden = made.length < 2;
  $('g-all').onclick = saveAll($('g-all'), (t) => { $('g-status').textContent = t; }, folder, made);
}
/** El botón que descarga varias imágenes en un solo archivo. */
function saveAll(button, say, folder, files) {
  return async () => {
    button.disabled = true;
    say(tr('Preparando la descarga…'));
    try { await downloadAll(folder, files, (url) => api(url, undefined, (r) => r.arrayBuffer())); say(tr`Descargado ${`${folder}.zip`}: al abrirlo sale una carpeta con las ${files.length} imágenes.`); } catch (e) { say(e.message); } finally { button.disabled = false; }
  };
}
$('g-close').onclick = () => $('ready').close();
$('ready').onclose = () => { making = null; };

// C1–C7 y recetas
function drawSlots() {
  const at = (n) => state.slots.find((s) => s.slot === n);
  state.slot ??= state.slots[0]?.slot ?? 1;
  $('slot-tabs').replaceChildren(...[1, 2, 3, 4, 5, 6, 7].map((n) => {
    const b = el('button', at(n) ? '' : 'none', `C${n}`);
    b.setAttribute('aria-pressed', n === state.slot);
    b.onclick = () => { state.slot = n; drawSlots(); };
    return b;
  }));
  const s = at(state.slot);
  $('slot-name').className = s ? '' : 'dim';
  $('slot-name').textContent = s ? slotName(s, state.recipes) : tr('Sin receta. Asígnala en el ordenador.');
  drawSettings($('slot-settings'), s?.settings);
}

function drawRecipes() {
  $('recipes').replaceChildren(...state.recipes.map((r) => {
    const b = el('button', 'row');
    b.append(el('span', '', versionName(state.families, r)), el('span', '', r.count ? photoCount(r.count) : tr('sin fotos')));
    b.onclick = () => {
      $('r-name').textContent = r.name;
      drawSettings($('r-settings'), r.settings);
      $('r-photos').hidden = !r.count;
      $('r-photos').textContent = tr`Ver ${photoCount(r.count)}`;
      $('r-photos').onclick = () => { clearFilters(); $('f-recipe').value = r.id; $('recipe').close(); drawGrid(); showTab('photos'); };
      $('r-base').onclick = () => { $('recipe').close(); openEditor(r.settings); };
      $('recipe').showModal();
    };
    return b;
  }));
}

function openEditor(settings) {
  $('e-form').reset();
  $('e-status').textContent = '';
  fillForm($('e-fields'), settings);
  $('editor').showModal();
}
$('new').onclick = () => openEditor(defaults());
$('e-fields').onchange = () => syncForm($('e-fields'));
$('e-parse').onclick = () => {
  const { settings, recognized, missing } = parseRecipeText($('e-text').value);
  if (recognized) fillForm($('e-fields'), settings);
  $('e-status').textContent = !recognized ? tr('No reconozco ningún ajuste en ese texto.') : missing.length ? tr`Revisa lo que no venía en el texto: ${missing.join(', ')}` : tr('Todo reconocido. Revísalo y ponle nombre.');
};
$('e-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/api/recipes', { name: $('e-name').value, settings: readForm($('e-fields')) });
    $('editor').close();
    await load();
    say(tr('Receta guardada'));
  } catch (err) { $('e-status').textContent = err.message; $('e-status').scrollIntoView({ block: 'center' }); }
};

function clearFilters() { for (const id of FILTERS) $(id).value = ''; }
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => showTab(b.dataset.tab);
$('open-calendar').onclick = () => openCalendar(state.shown, src, (day) => { showTab('photos'); document.querySelector(`.day[data-day="${day}"]`)?.scrollIntoView(); });
$('open-filters').onclick = () => $('filters').showModal();
$('f-close').onclick = $('f-done').onclick = () => $('filters').close();
$('f-clear').onclick = () => { clearFilters(); drawGrid(); $('filters').close(); };
for (const id of [...FILTERS.slice(1), 'sort']) $(id).onchange = drawGrid;
let typing;
$('f-text').oninput = () => { clearTimeout(typing); typing = setTimeout(drawGrid, 250); };
$('r-close').onclick = () => $('recipe').close();
$('e-close').onclick = () => $('editor').close();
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
