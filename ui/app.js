import { setupAlbums } from './albums-view.js';
import { setupRecipeEditor } from './recipe-editor.js';
import { setupPlanner } from './planner-view.js';
import { setupGallery } from './gallery.js';
import { request } from './net.js';
import { $, button, el, guarded, make, src } from './dom.js';
import { askText, sure, tell as warnOf } from './ask.js';
import { askWindow } from './window-bar.js';
import { setupShortcuts } from './shortcuts.js';
import { split } from './split.js';
import { setupCardSize } from './card-size.js';
import { locale, localized, photoCount, plural, setupLanguage, tr } from './i18n.js';
import { setupIcons, setupMenus } from './icons.js';
import { setupUpdate } from './update-view.js';
import { buildRecipe } from './options.js';
import { drawSettings } from './recipe-view.js';
import { setupPhone } from './phone-view.js';
import { dayLabel, dayOf, isActive, kindOf, matches, outLabel, seriesOf, sortByDate, stars, timeOf, versionsOf } from './filter.js';
import { sideList, chips, openCalendar } from './collection-view.js';
import { leaveDocked, openRetouch, saveOpen, useLibrary, useLooks } from './retouch-view.js';
import { untouched } from './develop.js';
import { setupCopyEdit, sourceOf } from './copy-edit.js';
import { setupPhotoMenu } from './photo-menu.js';
import { setupLooks } from './looks-view.js';
import { nearby } from './film-strip.js';
import { setupXraw, openXraw } from './xraw-view.js';
import { openCanvas } from './canvas-view.js';
import { setupEditors, drawEdited } from './editors-view.js';
import { setupCamera } from './camera-view.js';
import { setupDarkroom } from './darkroom-view.js';
import { families, familyOf, describe } from './recipe-groups.js';
import { drawBook, drawRecipes, setupRecipe, versionLabel } from './recipes-side.js';
import { drawActive, setupFolding } from './filter-bar.js';
import { setupSideFilters } from './side-filters.js';
import { setupImport } from './import-view.js';
import { setupLayouts } from './layouts-view.js';
import { setupBackup } from './backup-view.js';
import { setupZoom } from './loupe-zoom.js';
import { setupFocusPoint } from './focus-point.js';
import { setupCompare, MOST } from './compare-view.js';
import { setupLayoutExport } from './layout-export.js';
import { setupExport } from './export-view.js';
import { setupCaption } from './caption.js';
import { drawChosen } from './chosen.js';
import { finishSplash } from './splash.js';
setupIcons();
setupMenus();
setupShortcuts();
setupLanguage($('u-lang'));
const state = { root: null, photos: [], recipes: [], families: [], slots: [], albums: [], recipe: null, version: null, album: null, tag: null, selected: new Set(), anchor: null, shown: [], current: -1, series: new Map(), unfolded: new Set(), work: null, focus: null, follow: false };

const api = request;
const say = (t) => { $('status').textContent = t; };
const guard = guarded(say);
const recipeOf = (p) => state.recipes.find((r) => r.id === p.recipe);

async function openFolder(path) {
  // Lo que ya se conoce sale sin esperar al disco, que puede ser de red o no estar.
  const before = state.root, blank = !state.photos.length;
  if (blank) { state.root = path; await load(); say(tr('Buscando fotos…')); }
  const { root, away } = await api('/api/scan', { path }).catch(async (e) => {
    if (blank) { state.root = before; await load(); }
    throw e;
  });
  state.root = root;
  state.away = away;
  $('away').hidden = !away;
  $('folder').lastChild.textContent = root.split(/[\\/]/).filter(Boolean).at(-1) ?? root;
  $('folder').title = root;
  state.recipe = state.version = state.album = state.tag = state.recent = null;
  localStorage.setItem('folder', path);
  if (away) { say(''); return load(); }
  state.scanning = true;
  let s, lastLoad = Date.now(), pause = 50;
  do {
    await new Promise((r) => setTimeout(r, pause));
    pause = Math.min(400, pause * 2); // casi siempre no hay nada nuevo y acaba enseguida
    s = await api('/api/status');
    say(s.total ? tr`Leyendo ${s.done} de ${s.total}` : tr('Buscando fotos…'));
    if (Date.now() - lastLoad > 4000 && !$('loupe').open) { await load(); lastLoad = Date.now(); }
  } while (s.running);
  state.scanning = false;
  await load();
  if (s.errors.length) say(tr`${s.errors.length} con error. ${s.errors[0]}`);
  await editors.suggest();
}

let received = ''; // las fotos que mandó el motor la última vez
async function load() {
  const currentId = state.shown[state.current]?.id;
  const got = await api('/api/photos?root=' + encodeURIComponent(state.root ?? '')), text = JSON.stringify([got.photos, got.recipes]);
  // Si no ha cambiado nada, se queda la lista que hay: con otra, la galería se rehace entera y parpadea.
  if (text === received && text === JSON.stringify([state.photos, state.recipes])) got.photos = state.photos;
  received = text;
  Object.assign(state, got);
  state.families = families(state.recipes, state.photos);
  $('recipe-names').replaceChildren(...state.families.filter((f) => f.named).map((f) => new Option(f.name)));
  state.versions = versionsOf(state.photos);
  drawEdited(state);
  filters.prune(state.photos, context().recipes);
  render();
  refresh();
  if ($('loupe').open) { state.current = state.shown.findIndex((p) => p.id === currentId); drawLoupe(); }
}

const filters = setupSideFilters(render);
const criteria = () => ({ album: state.album, tag: state.tag, recipe: state.recipe, version: state.version, text: $('f-text').value.trim(), ...filters.criteria() });
const context = () => ({ recipes: new Map(state.recipes.map((r) => [r.id, r])), albums: new Map(state.albums.map((a) => [a.id, a])) });
const toggle = (key, value) => () => { state[key] = state[key] === value ? null : value; render(); };

/** Lo que se enseña en lugar de las fotos. */
function nothing() {
  const none = el('div', 'empty', state.photos.length ? tr('Ninguna foto coincide.') : state.root ? tr('Aquí no hay RAF ni JPEG.') : tr('Los originales no se modifican.'));
  if (!state.root) none.prepend(make('div', { className: 'row' }, button('main', tr('Abrir carpeta'), () => $('folder').click()), button('', tr('Importar'), () => showTab('import'))));
  return none;
}
const gallery = setupGallery({ state, recipeOf, openAt: (i) => { state.current = i; $('loupe').showModal(); drawLoupe(); }, marked: () => drawSelection(), render });

function render() {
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
  filters.draw(state.photos, ctx.recipes);
  const recipe = familyOf(state.families, state.recipe);
  drawActive([
    state.recent && { text: tr('Última importación'), clear: () => { state.recent = null; } },
    recipe && { text: state.version ? `${recipe.name} · ${versionLabel(recipe, state.version)}` : recipe.name, clear: () => { state.recipe = state.version = null; } },
    state.album && { text: ctx.albums.get(state.album).name, clear: () => { state.album = null; } },
    state.tag && { text: state.tag, clear: () => { state.tag = null; } },
    ...filters.active(),
  ].filter(Boolean), render);

  const grouped = $('series').getAttribute('aria-pressed') === 'true';
  state.series = grouped ? seriesOf(state.shown) : new Map();
  gallery.draw(grouped, nothing);
  drawSelection();
  summary();
}

const albumOptions = setupAlbums({ api, state, load, say, criteria, clearFilters });

function drawSelection() {
  const n = state.selected.size;
  $('selection').hidden = !n;
  if (!n) return;
  $('sel-count').textContent = plural(n, tr('seleccionada'), tr('seleccionadas'));
  $('sel-compare').disabled = n < 2 || n > MOST;
  albumOptions($('sel-album'), tr('Álbum…'));
  edits.draw();
  $('sel-remove').hidden = !state.album || !!state.albums.find((a) => a.id === state.album)?.rule;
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
  const note = [files && tr`A la papelera: ${files}.`, c.layouts && (c.layouts === 1 ? tr('Se usa en un layout.') : tr`Se usa en ${c.layouts} layouts.`)].filter(Boolean).join(' ');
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
  zoom.show({ small: src(p, 'thumb'), large: src(p, 'large'), full: src(p, 'full'), focus: async (img) => (await focusOf(p, img))?.at }); $('big').alt = p.name;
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
  $('l-copy').disabled = !sourceOf([p]);
  edits.draw();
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

const edits = setupCopyEdit({ api, state, load, say, looks: () => looks, picked: () => picked(), steps: () => rated.length });
const focusOf = setupFocusPoint(api);
const zoom = setupZoom(document.querySelector('#loupe .stage'), $('big'));
const tell = (text) => { $('l-message').textContent = text; compare.say(text); if (!$('loupe').open && !compare.isOpen) say(text); };
const rated = []; // lo puntuado, para deshacerlo; cada paso puede ser de varias fotos
let saving = Promise.resolve(); // en orden, aunque se puntúe más rápido de lo que se guarda
/** Puntúa `changes`, [foto, puntuación]. Se enseña al momento y la que no se pueda guardar vuelve atrás, con un aviso. */
function apply(changes) {
  const show = (rows) => {
    for (const [p, now] of rows) {
      Object.assign(p, now);
      gallery.renew(p);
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
  gallery.cardOf(p)?.querySelector('.open').focus();
}
/** Descarta el resto de la serie o de las comparadas, menos lo que ya tenga estrellas, y pasa a la foto siguiente a la serie. */
function keepThis(p = state.shown[state.current]) {
  const series = together ?? state.series.get(p.id);
  if (!series) return;
  const changes = series.filter((x) => x !== p && x.rating === 0).map((x) => [x, -1]);
  if (p.rating < 0) changes.unshift([p, 0]);
  if (changes.length) rated.push([p, ...changes.map(([x]) => x).filter((x) => x !== p)].map((x) => ({ id: x.id, rating: x.rating })));
  const n = changes.filter(([, r]) => r < 0).length, stay = series.filter((x) => x !== p && x.rating > 0).length;
  const text = `${p.name}: ${plural(n, tr('descartada'), tr('descartadas'))}${stay ? tr`, ${stay} con estrellas ${stay === 1 ? tr('se queda') : tr('se quedan')}` : ''}`;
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
  say(`${photoCount(n)}: ${rating < 0 ? (n === 1 ? tr('descartada') : tr('descartadas')) : stars(rating) || tr('sin puntuar')}`);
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
/** Lo último de la Biblioteca: haber pegado un retoque o haber puntuado. */
const undoLast = () => (edits.isLast() ? edits.undo(tell) : undoRating());
const compare = setupCompare({
  src, stars, focus: async (p, img) => (await focusOf(p, img))?.at, undo: () => undoRating(), keep: (p) => keepThis(p),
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
const inLoupe = (fn) => async () => { $('l-message').textContent = ''; try { await fn(state.shown[state.current]); } catch (e) { $('l-message').textContent = e.message; } };
/** La foto anterior o siguiente de una lista. */
const beside = (list, p, d) => { const i = list.findIndex((x) => x.id === p.id); return i < 0 ? undefined : list[i + d]; };
const inGallery = { list: () => state.shown, moved: (p) => { state.current = state.shown.indexOf(p); drawLoupe(); } };
/** `list`: entre qué fotos se pasa con las flechas; `all`, si son las de la Biblioteca y no unas elegidas. `moved`, al pasar a otra; `kept`, tras guardar. */
const retouch = (p, { list, moved, kept, step = false, all = false }) => openRetouch({
  step,
  id: p.id, name: p.name, raf: p.formats.includes('RAF'), url: src(p, 'base'), look: [src(p, 'large'), src(p, 'thumb')], current: p.edit, blank: untouched(p.formats),
  save: async (edit) => { await api('/api/edit', { id: p.id, edit }); state.pasted = null; await load(); await kept?.(); },
  focus: (img) => focusOf(p, img, {}),
  find: async (what) => {
    const r = await fetch(`/select?id=${encodeURIComponent(p.id)}&what=${what}`);
    if (!r.ok) throw new Error(localized(await r.json()).error);
    return r.arrayBuffer();
  },
  go: {
    can: (d) => !!beside(list(), p, d),
    /** La siguiente, si al abrirla va a partir del RAF. */
    ahead: () => { const x = beside(list(), p, 1); return x?.formats.includes('RAF') && (x.edit ?? untouched(x.formats)).raw ? x.id : null; },
    strip: () => nearby(list(), list().findIndex((x) => x.id === p.id)).map((x) => ({ id: x.id, name: x.name, edited: !!x.edit, url: src(x, 'thumb') })), id: p.id,
    look: {
      get: () => state.tone, set: (edit) => edits.set(edit),
      spread: () => state.pasted?.map((x) => x.id),
      apply: edits.apply, back: edits.back,
    },
    to: (d, id) => { const next = d ? beside(list(), p, d) : list().find((x) => x.id === id); if (!next) return; moved?.(next); return retouch(next, { list, moved, kept, step, all }); },
    near: () => (all ? [] : list()),
  },
});
$('l-retouch').onclick = inLoupe((p) => retouch(p, { ...inGallery, all: true }));
$('l-open').onclick = inLoupe(async (p) => { await api('/api/open', { id: p.id }); });
setupXraw({ api, state });
const drawPlanner = setupPlanner({ api, state, drawn: () => camera.sync() });
const camera = setupCamera({ api, changed: async () => { await load(); drawPlanner(await api('/api/slots')); } });
$('from-camera').onclick = () => showTab('camera', 'planner');
setupPhone({ api });
// Los bordes de los paneles se arrastran.
const side = { min: 180, max: .4 }, tools = { min: 230, max: .45 };
split($('side'), { name: 'side', css: '--side', edge: 'right', ...side });
const cardSize = setupCardSize({ grid: $('grid'), input: $('card-size'), changed: gallery.resized });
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
const openEditor = setupRecipeEditor({ api, state, load, say });
$('l-base').onclick = () => { const r = recipeOf(state.shown[state.current]); openEditor(r, r.named ? r.name : ''); };
const showRecipe = setupRecipe({ api, state, choose: (o) => { choose(o); showTab('photos'); }, edit: openEditor, reload: load });
const goSearch = setupFolding();
$('l-camera').onclick = inLoupe((p) => { $('loupe').close(); return showTab('camera', 'xraw', p); });
const darkroom = setupDarkroom({ api, state, src, folder: () => exportFolder(), saved: async (id) => { await load(); return () => { const p = state.photos.find((x) => x.id === id); if (p && $('loupe').open) goTo(p); $('l-message').textContent = tr('Revelada y guardada'); }; }, keep: async (name, settings) => { await api('/api/recipes', { name, settings: buildRecipe(settings) }); await load(); } });
$('sel-trash').onclick = () => trashMany(picked());
$('rejects').onclick = () => { $('menu-folder').hidePopover(); return trashMany(state.photos.filter((p) => p.rating < 0)); };
const trashThis = inLoupe(async (p) => { const t = await trash([p]); if (!t) return; $('l-message').textContent = t; say(t); });
$('l-trash').onclick = trashThis;
$('l-dark').onclick = inLoupe((p) => darkroom.open(p));
const looks = setupLooks({ api, changed: () => drawSelection() });
useLooks(looks);
useLibrary({
  find: (id) => state.photos.find((p) => p.id === id), src, url: (p) => src(p, 'base'), thumb: (p) => src(p, 'thumb'),
  search: (c) => sortByDate(state.photos.filter((p) => p.rating !== -1 && matches(p, c, context()))),
  albums: (select) => select.replaceChildren(new Option(tr('Álbum'), ''), ...state.albums.map((a) => new Option(a.name, a.id))),
});
const tellHere = (t) => { $('l-message').textContent = t; };
$('l-copy').onclick = inLoupe((p) => edits.copy([p], tellHere));
$('l-paste').onclick = inLoupe((p) => edits.paste([p.id], tellHere));
setupPhotoMenu({ grid: $('grid'), pick(id) {
  const photos = gallery.photosOf(id);
  if (photos.every((p) => state.selected.has(p.id))) return;
  state.selected = new Set(photos.map((p) => p.id));
  gallery.drawPicked();
  drawSelection();
} });
$('sel-rate').onchange = () => { const v = $('sel-rate').value; $('sel-rate').value = ''; $('sel-rate').blur(); if (v) rateMany(Number(v)); };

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
const writeCaption = setupCaption({ api, state }), caption = guard(writeCaption);
$('l-text').onclick = inLoupe((p) => writeCaption([p]));
const layouts = setupLayouts({ chosen, api, state, src, context, looks: () => looks, retouch: (p, list, kept) => retouch(p, { list, kept }), exportPages: setupLayoutExport({ api, state, caption, done: load, exportFolder: () => localStorage.getItem('export-dest') ?? (state.root ? exportFolder() : '') }) });
const exporter = setupExport({ api, state, src, chosen, change, caption, say, frame: (photos) => openLayout(photos), folder: () => exportFolder(), done: () => load() });
const SECTIONS = { photos: document.querySelector('main'), retouch: $('no-retouch'), layouts: $('layouts'), export: $('exporter'), camera: $('cam') };
const PANES = {
  book: () => drawBook(state, { show: showRecipe, src }),
  planner: async () => { drawPlanner(await api('/api/slots')); await camera.open(); },
  xraw: (photo) => openXraw(photo),
};
let pane = 'book';
/** Las recetas salen de la biblioteca: se vuelven a pintar cuando esta cambia. */
function refresh() { if (document.body.dataset.tab === 'camera' && pane === 'book') PANES.book(); }
/** Retocar entre las fotos elegidas o, si no hay, entre las que enseña la biblioteca, por donde se iba. */
function startRetouch() {
  const some = chosen(), one = some.length === 1 && !state.work && state.shown.includes(some[0]) ? some[0] : null;
  if (one) state.focus = one.id; // con una sola elegida se empieza por ella y se puede seguir con las demás
  const ids = new Set((some.length && !one ? some : state.shown).map((p) => p.id));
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
    clearFilters();
    state.recent = new Set(shots);
    return showTab('photos');
  } });
$('sort').onchange = render;
let typing;
$('f-text').oninput = () => { clearTimeout(typing); typing = setTimeout(render, 200); };
$('open-calendar').onclick = () => {
  // Todas las fechas de lo que se está viendo, también las que ahora no salen.
  const c = { ...criteria(), from: '', to: '' }, ctx = context();
  openCalendar(state.photos.filter((p) => matches(p, c, ctx)), src, filters.pick, { goMonth: filters.pick, at: filters.period() });
};
$('sel-clear').onclick = () => { state.pasted = null; state.selected.clear(); render(); };
function clearFilters() {
  $('f-text').value = '';
  filters.clear();
  state.recipe = state.version = state.album = state.tag = null;
}
$('away-retry').onclick = guard(async () => { $('away-retry').disabled = true; try { await openFolder(state.root); } finally { $('away-retry').disabled = false; } });
$('clear').onclick = () => { clearFilters(); render(); };
$('close').onclick = () => $('loupe').close();
$('loupe').onclose = () => {
  zoom.off();
  const id = state.shown[state.current]?.id;
  state.also = null;
  if (id) state.focus = id; // al retocar se sigue por la que se estaba viendo
  render(); // reaplica filtros tras puntuar
  gallery.cardOf(state.shown.find((p) => p.id === id))?.querySelector('.open').focus();
};
const step = (n) => { if (state.shown[state.current + n]) { way = n; state.current += n; drawLoupe(); } };
$('l-before').onclick = () => step(-1);
$('l-after').onclick = () => step(1);
document.onkeydown = (e) => {
  const inLibrary = !document.querySelector('dialog[open]') && document.body.dataset.tab === 'photos' && !e.target.matches('input:not([type=checkbox]),select,textarea') && !e.altKey, key = e.key.toLowerCase();
  if (inLibrary && key === 'f' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); return goSearch(); }
  if (inLibrary && key === 'c' && !e.ctrlKey && !e.metaKey && state.selected.size) { e.preventDefault(); return compareSelected(); }
  if (inLibrary && key === 'a' && (e.ctrlKey || e.metaKey) && state.shown.length) { e.preventDefault(); for (const p of state.shown) state.selected.add(p.id); gallery.drawPicked(); return drawSelection(); }
  if (inLibrary && !e.ctrlKey && !e.metaKey && state.selected.size) {
    if (/^[0-5x]$/.test(key)) { e.preventDefault(); return rateMany(key === 'x' ? -1 : Number(key)); }
    if (key === 'escape' && !document.querySelector(':popover-open')) { e.preventDefault(); return $('sel-clear').click(); }
  }
  if (inLibrary && (key === '+' || key === '-') && !e.ctrlKey && !e.metaKey) { e.preventDefault(); return cardSize.step(key === '+' ? 1 : -1); }
  if (inLibrary && key === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey) { e.preventDefault(); return undoLast(); }
  if (inLibrary && (key === 'c' || key === 'v') && (e.ctrlKey || e.metaKey) && !e.shiftKey && state.selected.size && getSelection().isCollapsed) { e.preventDefault(); return key === 'c' ? edits.copy(picked()) : edits.paste([...state.selected]); }
  if (inLibrary && key === 'delete' && state.selected.size) { e.preventDefault(); return trashMany(picked()); }
  if (!$('loupe').open || compare.isOpen || $('editor').open || $('recipe').open || $('retouch').open || $('sender').open || $('darkroom').open || $('canvas').open || ['INPUT', 'SELECT'].includes(e.target.tagName) || e.altKey) return;
  if (e.ctrlKey || e.metaKey) {
    const act = { z: undoLast, c: () => $('l-copy').click(), v: () => $('l-paste').click() }[key];
    if (act && !e.shiftKey && (key === 'z' || getSelection().isCollapsed)) { e.preventDefault(); act(); }
    return;
  }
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

// En la app de escritorio, las carpetas se eligen con la ventana del sistema.
const about = await api('/api/app').catch(() => ({ native: false }));
const { native } = about;
if (native) setupUpdate({ api, about, ready: readyToLeave });
$('m-firewall').hidden = !native;
// Lo que pide la cámara por cable, o un programa que no existe en ese sistema, no se enseña.
if (native) document.documentElement.dataset.system = about.system;
if (native && about.system !== 'windows') $('folder').placeholder = about.system === 'macos' ? '/Users/…/Pictures' : '/media/…';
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
const opening = $('path').value ? guard(openFolder)($('path').value) : null;
await finishSplash(opening, $('grid'));
await opening;
await guard(async () => { const problem = await backupNews(); if (problem) say(problem); })();
