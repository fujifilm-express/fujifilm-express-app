// Doble exposición en la pantalla de retoque: se elige la segunda foto y se coloca arrastrándola sobre la primera.
import { clamp } from './num.js';
import { $, button, el, make } from './dom.js';
import { MAX_SIZE, MIN_SIZE, MODES, drawDouble } from './double.js';
import { locale, tr } from './i18n.js';
import { fill } from './sliders.js';
import { openCalendar } from './collection-view.js';
import { dayLabel, dayOf, shortDay } from './filter.js';
const BATCH = 90, FILTERS = ['r-seconds-text', 'r-seconds-rating', 'r-seconds-album'];

/** `free` dice si la foto se puede tocar: no con una capa, el recorte o el corrector en la mano. */
export function setupDouble({ edit, view, base, free, refresh, sync, settle }) {
  let library, first, img = null, moving = false, cache = [], found = [], shown = 0, near = () => [], onlyNear = false, day = null;
  const now = () => edit()?.double, area = $('r-second');
  for (const [mode, { label }] of Object.entries(MODES)) $('r-double-mode').append(new Option(label, mode));

  const label = () => {
    const d = now();
    $('rv-double-amount').textContent = `${d.amount} %`;
    $('rv-double-size').textContent = `${Math.round(d.size * 100).toLocaleString(locale)} %`;
    fill($('r-double-amount'), d.amount); fill($('r-double-size'), Math.round(Math.log2(d.size) * 100));
  };
  function panel() {
    const d = now(), p = d && library?.find(d.photo);
    if (!d) moving = false;
    $('r-double').hidden = !d;
    $('r-double-pick').hidden = !!d;
    area.hidden = !d || !moving || !free();
    if (d) {
      $('r-double-photo').replaceChildren(...(p ? [Object.assign(new Image(), { src: library.thumb(p), alt: '' }), el('span', '', p.name)] : [el('span', '', tr('No está en la biblioteca'))]));
      $('r-double-mode').value = d.mode;
      $('r-double-move').setAttribute('aria-pressed', moving);
      label();
    }
    load();
  }
  /** Carga la segunda foto si es otra. Mientras llega se ve la primera sola. */
  async function load() {
    const id = now()?.photo;
    if ((img?.id ?? null) === (id ?? null)) return;
    if (!id) { img = null; return; }
    const next = img = { id, ready: false }, p = library?.find(id), image = p && Object.assign(new Image(), { src: library.url(p) });
    try { if (!image) throw 0; await image.decode(); } catch { if (img === next) $('r-status').textContent = tr('Falta la segunda foto de la doble exposición.'); return; }
    if (img !== next) return;
    Object.assign(next, { image, ready: true });
    refresh();
  }
  const change = (part) => { Object.assign(now(), part); label(); refresh(); };

  $('r-double-mode').onchange = () => { change({ mode: $('r-double-mode').value }); settle(); };
  $('r-double-amount').oninput = () => change({ amount: Number($('r-double-amount').value) });
  // En doblajes: del 100 al 200 % hay lo mismo que del 50 al 100 %.
  $('r-double-size').oninput = () => change({ size: clamp(Number((2 ** ($('r-double-size').value / 100)).toFixed(3)), MIN_SIZE, MAX_SIZE) });
  for (const id of ['r-double-amount', 'r-double-size']) $(id).onchange = settle;
  $('r-double-amount').parentElement.ondblclick = () => { change({ amount: 70 }); settle(); };
  $('r-double-size').parentElement.ondblclick = () => { change({ size: 1 }); settle(); };
  $('r-double-turn').onclick = () => { change({ turns: ((now().turns ?? 0) + 1) % 4 }); settle(); };
  $('r-double-flip').onclick = () => { change({ flip: !now().flip }); settle(); };
  $('r-double-move').onclick = () => { moving = !moving; panel(); };
  $('r-double-drop').onclick = () => { delete edit().double; sync(); settle(); };
  $('r-double-pick').onclick = $('r-double-photo').onclick = () => open();

  area.onpointerdown = (down) => {
    if (down.button || !view()) return;
    down.preventDefault();
    const d = now(), from = { x: d.x, y: d.y }, b = $('r-fit').getBoundingClientRect(), v = view();
    const at = (e) => v.toBase((e.clientX - b.left) / b.width * v.w, (e.clientY - b.top) / b.height * v.h), [sx, sy] = at(down), size = { w: base().width, h: base().height };
    area.setPointerCapture(down.pointerId);
    area.onpointermove = (e) => { const [x, y] = at(e); d.x = clamp(from.x + (x - sx) / size.w, -1, 1); d.y = clamp(from.y + (y - sy) / size.h, -1, 1); refresh(); };
    area.onpointerup = area.onpointercancel = () => { area.onpointermove = null; settle(); };
  };
  let wheel;
  area.addEventListener('wheel', (e) => {
    e.preventDefault(); e.stopPropagation();
    change({ size: clamp(Number((now().size * Math.exp(-e.deltaY * (e.deltaMode ? 0.03 : 0.001))).toFixed(3)), MIN_SIZE, MAX_SIZE) });
    clearTimeout(wheel); wheel = setTimeout(settle, 300);
  }, { passive: false });

  // Elegir la segunda foto.
  const box = $('r-seconds'), grid = $('r-seconds-grid');
  const ahead = new IntersectionObserver((list) => { if (list.some((e) => e.isIntersecting)) more(); }, { root: grid, rootMargin: '400px' });
  const rest = el('i', 'rest');
  function more() {
    ahead.disconnect(); rest.remove();
    const cells = found.slice(shown, shown + BATCH).flatMap((p, i) => {
      const on = dayOf(p), last = shown + i ? dayOf(found[shown + i - 1]) : undefined;
      const b = button('', '', null, { title: p.name });
      b.append(Object.assign(new Image(), { loading: 'lazy', src: library.thumb(p), alt: p.name }));
      b.onclick = () => {
        edit().double = { mode: 'additive', amount: 70, x: 0, y: 0, size: 1, ...now(), photo: p.id };
        moving = true;
        box.close(); sync(); settle();
        $('r-second-box').scrollIntoView({ block: 'nearest' });
      };
      return onlyNear || on === last ? [b] : [el('h3', '', on ? dayLabel(on) : tr('Sin fecha')), b];
    });
    shown = Math.min(found.length, shown + BATCH);
    grid.append(...cells);
    if (shown < found.length) { grid.append(rest); ahead.observe(rest); }
  }
  /** Las que se están retocando a la vez que esta. */
  const mine = () => near().filter((p) => p.id !== first);
  const sought = (only = day) => library.search({ text: $('r-seconds-text').value.trim(), rating: $('r-seconds-rating').value, album: Number($('r-seconds-album').value) || null, from: only, to: only });
  function seek() {
    found = (onlyNear ? mine() : sought()).filter((p) => p.id !== first); shown = 0;
    box.classList.toggle('near', onlyNear);
    $('r-seconds-near').setAttribute('aria-pressed', onlyNear); $('r-seconds-all').setAttribute('aria-pressed', !onlyNear);
    $('r-seconds-day').textContent = day ? shortDay(day) : tr('Día'); $('r-seconds-day').setAttribute('aria-pressed', !!day);
    $('r-seconds-clear').hidden = !day && !FILTERS.some((id) => $(id).value.trim());
    grid.replaceChildren(); more(); grid.scrollTo(0, 0);
    if (!found.length) grid.append(el('p', 'dim', tr('Ninguna foto coincide.')));
  }
  function open() {
    library.albums($('r-seconds-album'));
    clear();
    onlyNear = mine().length > 0; $('r-seconds-from').hidden = !onlyNear;
    box.showModal(); seek();
  }
  function clear() { day = null; for (const id of FILTERS) $(id).value = ''; }
  for (const [id, on] of [['r-seconds-near', true], ['r-seconds-all', false]]) $(id).onclick = () => { onlyNear = on; seek(); };
  $('r-seconds-text').oninput = seek;
  $('r-seconds-rating').onchange = $('r-seconds-album').onchange = seek;
  $('r-seconds-day').onclick = () => openCalendar(sought(null), library.src, (d) => { day = d; seek(); });
  $('r-seconds-clear').onclick = () => { clear(); seek(); };
  $('r-seconds-close').onclick = () => box.close();
  // Lo que se teclea aquí no es para los atajos del retoque.
  box.onkeydown = (e) => e.stopPropagation();
  box.onclose = () => { ahead.disconnect(); grid.replaceChildren(); };

  return {
    sync: panel,
    /** `lib`: `find(id)`, `search(criterios)`, `albums(desplegable)`, `src(foto, tipo)`, `url(foto)` y `thumb(foto)`. */
    use(lib) { library = lib; },
    /** Se abre otra foto, la de este id. `others` da las que se retocan con ella, si se han elegido. */
    begin(id, others = () => []) { first = id; near = others; moving = false; img = null; },
    /** Con el modo de colocarla en la mano, Escape lo deja. */
    rest() { if (!moving) return false; moving = false; panel(); return true; },
    /** Cambia cuando la copia de la foto con la segunda encima ya no vale. */
    key: () => (now() && img?.ready ? [img.id, now()] : null),
    /** `photo`, la copia `n`, con la segunda foto encima. */
    photo(photo, n, key) {
      const d = now();
      if (!d || !img?.ready) return photo;
      const had = cache[n];
      if (had?.key === key) return had.canvas;
      const canvas = had?.canvas ?? make('canvas');
      if (canvas.width !== photo.width || canvas.height !== photo.height) { canvas.width = photo.width; canvas.height = photo.height; }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(photo, 0, 0);
      drawDouble(ctx, img.image, img.image.naturalWidth, img.image.naturalHeight, d);
      cache[n] = { key, canvas };
      return canvas;
    },
    clear() { cache = []; img = null; moving = false; area.hidden = true; },
  };
}
