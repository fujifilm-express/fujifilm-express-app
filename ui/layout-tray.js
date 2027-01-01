// La bandeja de un layout: las fotos elegidas o la Biblioteca, con sus filtros.
import { openCalendar } from './collection-view.js';
import { $, el } from './dom.js';
import { dayOf, isReady, matches, outLabel, shortDay, sortByDate, timeOf } from './filter.js';
import { photoCount, tr } from './i18n.js';

const FORMAT = 'ready'; // en un layout van las fotos acabadas; las que solo tienen RAF y no se han retocado se piden aparte
const TRAY = 150; // miniaturas de cada tanda; las siguientes llegan al acercarse al final

/** `used` da las fotos que ya están en el layout, `pick` pone una y `drag` la lleva con el ratón. */
export function setupTray({ state, src, context, photo, used, pick, drag }) {
  // Qué fotos enseña la bandeja. El día se elige en el calendario, que solo tiene las que cumplen lo demás.
  let day = null, found = [], loaded = 0;
  // Las que se eligieron para este layout y las que se traen marcadas ahora. Mientras se ven, los filtros sobran.
  let picks = [], brought = [], onlyPicked = false;
  const picked = () => [...new Set([...picks, ...brought])].map(photo).filter((p) => p && !p.missing);
  function sought(withDay = true, format = $('y-format').value) {
    const album = $('y-album').value, only = withDay ? day : null;
    const c = { text: $('y-text').value.trim(), album: album ? Number(album) : null, rating: $('y-rating').value, from: only, to: only, ...(format === 'edited' ? { edited: 'yes' } : format === 'fresh' ? { out: 'no' } : format === FORMAT ? {} : { format }) }, ready = format === 'fresh' || format === FORMAT;
    const ctx = context();
    return sortByDate(state.photos.filter((p) => p.rating !== -1 && (!ready || isReady(p)) && matches(p, c, ctx)), false);
  }
  /** Sin pedir que estén listas sí habría fotos. */
  const onlyRaw = () => $('y-format').value === FORMAT && sought(true, '').length > 0;
  const rest = el('p', 'rest'), ahead = new IntersectionObserver((list) => { if (list.some((e) => e.isIntersecting)) more(); }, { rootMargin: '600px' });
  function thumb(p) {
    const b = el('button'), img = Object.assign(new Image(), { loading: 'lazy', alt: p.name, src: src(p, 'thumb'), draggable: false });
    // De una foto de otra carpeta solo se sabe el nombre.
    b.title = p.formats ? [p.name, p.formats.join(' + '), p.edited && tr('editada'), timeOf(p), outLabel(p)].filter(Boolean).join(' · ') : p.name; b.dataset.id = p.id;
    b.append(img);
    // Con el puntero y no con el arrastre del navegador, que la ventana de Windows se queda para sí.
    // Con el dedo la bandeja se desplaza: la foto se pone al tocarla.
    let mouse = false;
    b.onpointerdown = (e) => { mouse = e.pointerType === 'mouse'; if (mouse && e.button === 0) drag(e, p); };
    b.onclick = (e) => { if (!mouse || e.detail === 0) pick(p); };
    return b;
  }
  function more() {
    ahead.disconnect();
    rest.remove();
    const cells = [];
    for (const end = Math.min(found.length, loaded + TRAY); loaded < end; loaded++) {
      const p = found[loaded], d = onlyPicked ? null : dayOf(p);
      if (!onlyPicked && (!loaded || dayOf(found[loaded - 1]) !== d)) cells.push(el('span', 'when', d ? shortDay(d) : tr('Sin fecha')));
      cells.push(thumb(p));
    }
    $('y-photos').append(...cells);
    if (loaded < found.length) { $('y-photos').append(rest); ahead.observe(rest); }
    markUsed();
  }
  function draw() {
    const mine = picked();
    if (!mine.length) onlyPicked = false;
    $('y-from').hidden = !mine.length;
    $('y-find').classList.toggle('picked', onlyPicked);
    $('y-picked').setAttribute('aria-pressed', onlyPicked); $('y-library').setAttribute('aria-pressed', !onlyPicked);
    found = onlyPicked ? mine : sought(); loaded = 0;
    $('y-photos').replaceChildren();
    more();
    if (!found.length) $('y-photos').append(el('p', 'dim', state.photos.length ? (onlyRaw() ? tr('Estas fotos solo tienen RAF y están sin retocar. Elige «Todas» para usarlas.') : tr('Ninguna foto coincide.')) : tr('Abre antes una carpeta en la Biblioteca.')));
    $('y-day').textContent = day ? shortDay(day) : tr('Día');
    $('y-day').setAttribute('aria-pressed', !!day);
    $('y-count').textContent = photoCount(found.length);
    $('y-clear').hidden = !day && $('y-format').value === FORMAT && !['y-text', 'y-rating', 'y-album'].some((k) => $(k).value.trim());
  }
  /** Otro filtro: se empieza por el principio. */
  function seek() { draw(); $('y-photos').scrollTo(0, 0); }
  function markUsed() {
    const mine = used();
    for (const b of $('y-photos').children) b.classList.toggle('used', !!b.dataset.id && mine.has(b.dataset.id));
  }

  $('y-photos').addEventListener('wheel', (e) => { if (e.deltaY && !e.shiftKey && !$('y-tray').classList.contains('big')) { e.preventDefault(); $('y-photos').scrollLeft += e.deltaY; } }, { passive: false });
  for (const [k, on] of [['y-picked', true], ['y-library', false]]) $(k).onclick = () => { onlyPicked = on; seek(); };
  let writing;
  $('y-text').oninput = () => { clearTimeout(writing); writing = setTimeout(seek, 200); };
  for (const k of ['y-format', 'y-rating', 'y-album']) $(k).onchange = seek;
  $('y-day').onclick = () => openCalendar(sought(false), src, (d) => { day = d; seek(); });
  $('y-clear').onclick = () => { day = null; for (const k of ['y-text', 'y-rating', 'y-album']) $(k).value = ''; $('y-format').value = FORMAT; seek(); };
  if ($('y-big')) {
    const set = (on) => {
      $('y-tray').classList.toggle('big', on); $('y-big').setAttribute('aria-pressed', on);
      $('y-big').title = on ? tr('Volver a la tira') : tr('Ampliar las fotos'); $('y-big').setAttribute('aria-label', $('y-big').title);
    };
    set(localStorage.getItem('tray') === 'big');
    $('y-big').onclick = () => { const on = !$('y-tray').classList.contains('big'); set(on); localStorage.setItem('tray', on ? 'big' : ''); };
  }

  return {
    draw, mark: markUsed,
    get picks() { return picks; },
    /** Otro layout empieza por sus fotos elegidas. */
    open(other, mine, now) { if (other) onlyPicked = true; picks = mine; brought = now; },
  };
}
