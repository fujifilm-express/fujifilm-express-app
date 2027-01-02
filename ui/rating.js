// Puntuar y descartar, de una en una, varias o una serie entera, y deshacerlo. También la comparación, que puntúa lo que enseña.
import { $ } from './dom.js';
import { photoCount, plural, tr } from './i18n.js';
import { stars } from './filter.js';
import { setupCompare, MOST } from './compare-view.js';

/** `edits` es lo de pegar retoques: se deshace con el mismo atajo, por el orden en que se hizo. */
export function setupRating({ api, state, src, gallery, zoom, focusOf, picked, summary, render, drawLoupe, say, edits }) {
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
  $('l-next').checked = localStorage.getItem('next') === 'yes';
  $('l-next').onchange = () => { localStorage.setItem('next', $('l-next').checked ? 'yes' : ''); $('l-next').blur(); };
  return { rate, rateMany, keepThis, compare, compareThis, compareSelected, undoLast, steps: () => rated.length };
}
