// La galería de la Biblioteca: una tarjeta por foto o por serie, agrupadas por días.
import { $, el, src } from './dom.js';
import { coverOf, dayLabel, dayOf, formatsOf, kindOf, stars, timeOf } from './filter.js';
import { photoCount, tr } from './i18n.js';
import { icon } from './icons.js';

const THUMB = 480; // px del lado largo de una miniatura

/** `openAt` abre en grande la foto que está en ese puesto, `marked` se entera de lo que se marca y `render` lo vuelve a pintar todo. */
export function setupGallery({ state, recipeOf, openAt, marked, render }) {
  // La galería puede tener miles de fotos: cada tarjeta nace vacía y se rellena al acercarse a la vista.
  const cards = new Map(); // id de la tarjeta a { box, photos, draw }
  const heads = []; // cabeceras de día, con sus fotos
  let drawn = null; // con qué se hizo la galería que está a la vista
  const near = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) fillCard(e.target); }, { root: $('grid'), rootMargin: '900px' });
  // Con las tarjetas grandes, la miniatura se cambia por una vista más nítida cuando está ya a la vista.
  const sharp = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) refine(e.target); }, { root: $('grid'), rootMargin: '200px' });
  function refine(box) {
    const img = box.querySelector('img'), p = cards.get(box.dataset.id)?.cover;
    if (!p || !img || img.clientWidth * devicePixelRatio < THUMB * 1.1) return;
    sharp.unobserve(box);
    const better = new Image();
    better.onload = () => { img.src = better.src; };
    better.src = src(p, 'medium');
  }
  function fillCard(box) {
    near.unobserve(box);
    if (!box.firstChild) { cards.get(box.dataset.id)?.draw(); sharp.observe(box); }
    return box;
  }
  /** Pinta qué está marcado sin rehacer las tarjetas. */
  function drawPicked() {
    for (const { box, photos } of cards.values()) {
      const n = photos.filter((p) => state.selected.has(p.id)).length, input = box.querySelector(':scope>input');
      box.classList.toggle('picked', n > 0);
      if (input) { input.checked = n === photos.length; input.indeterminate = n > 0 && n < photos.length; }
    }
    for (const { pick, photos } of heads) pick.textContent = photos.every((p) => state.selected.has(p.id)) ? tr('Quitar') : tr('Seleccionar');
  }

  /** Pone las tarjetas de `state.shown`. `empty` da lo que se enseña si no hay ninguna. */
  function draw(grouped, empty) {
    const scroll = $('grid').scrollTop;
    // Con las mismas fotos en el mismo orden basta con repintar lo marcado: rehacer miles de tarjetas se nota.
    const now = { photos: state.photos, grouped, open: [...state.unfolded].join(), ids: state.shown.map((p) => p.id).join() };
    if (drawn && Object.keys(now).every((k) => now[k] === drawn[k])) { drawPicked(); return; }
    drawn = now;
    const cells = [];
    const perDay = Map.groupBy(state.shown, dayOf);
    let last;
    near.disconnect(); sharp.disconnect();
    cards.clear();
    heads.length = 0;
    state.shown.forEach((p, i) => {
      const day = dayOf(p);
      if (day !== last || !i) { cells.push(dayHeader(day, perDay.get(day))); last = day; }
      const s = state.series.get(p.id);
      if (!s || isOpen(s) || s[0] === p) cells.push(card(p, i));
    });
    $('grid').replaceChildren(...cells);
    if (!state.shown.length) $('grid').append(empty());
    $('grid').scrollTop = scroll;
  }

  function dayHeader(day, photos) {
    const h = el('div', 'day-head');
    if (day) h.dataset.day = day;
    const every = () => photos.every((p) => state.selected.has(p.id));
    const pick = el('button', '', every() ? tr('Quitar') : tr('Seleccionar'));
    heads.push({ pick, photos });
    pick.onclick = () => { const all = every(); for (const p of photos) state.selected[all ? 'delete' : 'add'](p.id); render(); };
    h.append(el('h2', '', day ? dayLabel(day) : tr('Sin fecha')), el('span', '', photoCount(photos.length)), pick);
    return h;
  }

  // Una serie cerrada ocupa una sola tarjeta, la de su mejor foto.
  const isOpen = (s) => s.some((p) => state.unfolded.has(p.id));
  const folded = (p) => { const s = state.series.get(p.id); return s && !isOpen(s) ? s : null; };
  const cardOf = (p) => { const c = p && cards.get((folded(p)?.[0] ?? p).id); return c && fillCard(c.box); };

  function card(p, i) {
    const series = state.series.get(p.id), pile = folded(p), id = p.id;
    if (pile) { p = coverOf(pile); i = state.shown.indexOf(p); }
    const mine = pile ?? [p], picked = mine.some((x) => state.selected.has(x.id));
    const c = el('div', 'card' + (p.rating < 0 ? ' rejected' : '') + (picked ? ' picked' : ''));
    c.dataset.id = pile ? pile[0].id : id;
    if (p.edit) c.classList.add('edited');
    if (pile) c.classList.add('pile'); else if (series) c.classList.add('unfolded');
    cards.set(c.dataset.id, { box: c, photos: mine, cover: p, draw: () => drawCard(c, p, i, series, pile) });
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
    open.onclick = () => openAt(i);
    const box = Object.assign(el('input'), { type: 'checkbox', checked: count === mine.length, indeterminate: count > 0 && count < mine.length });
    box.setAttribute('aria-label', pile ? tr`Seleccionar las ${pile.length} de la serie` : tr`Seleccionar ${p.name}`);
    box.onclick = (e) => {
      // Con Mayús se marca todo el tramo desde la última foto pulsada.
      const from = e.shiftKey && state.anchor ? state.shown.findIndex((x) => x.id === state.anchor) : i;
      for (let n = Math.min(from < 0 ? i : from, i); n <= Math.max(from, i); n++) for (const x of folded(state.shown[n]) ?? [state.shown[n]]) state.selected[box.checked ? 'add' : 'delete'](x.id);
      state.anchor = p.id;
      drawPicked();
      marked();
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

  return {
    draw, drawPicked, cardOf,
    /** Las fotos de una tarjeta: una, o toda la serie si está recogida. */
    photosOf: (id) => cards.get(id)?.photos ?? [],
    /** Tras cambiar el tamaño de las tarjetas: vuelve a mirar cuáles se quedan cortas. */
    resized() { sharp.disconnect(); for (const { box } of cards.values()) if (box.firstChild && box.querySelector('img')?.src.includes('/thumb/')) sharp.observe(box); },
    /** Rehace la tarjeta de una foto que ha cambiado. */
    renew(p) { if (state.shown.includes(p)) cardOf(p)?.replaceWith(fillCard(card(p, state.shown.indexOf(p)))); },
  };
}
