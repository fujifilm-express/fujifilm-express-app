// Editor de un layout: la tira de páginas, las fotos de la biblioteca y los ajustes del marco elegido.
import { sure } from './ask.js';
import { locale, tr } from './i18n.js';
import { storyGuide } from './story-guide.js';
import { MAX_PAGES, TEMPLATES, applyOwn, applyTemplate, copyPage, everyPage, fitTo, frame, freePage, grow, guides, isHole, isText, linked, movePage, moveTo, pageOf, pan, removePage, resize, slide, space, spacing, swap, toTemplate, whole, zoomed } from './layout.js';
import { dayOf, matches, outLabel, shortDay, sortByDate, timeOf } from './filter.js';
import { iconButton } from './icons.js';
import { openCalendar } from './collection-view.js';
import { paint } from './layouts-view.js';
import { loadFonts, newText, setupText } from './layout-text.js';
import { setupPreview } from './layout-preview.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const SIDES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const FORMAT = 'JPG'; // en un layout van las fotos acabadas; las que solo tienen RAF se piden aparte
const TRAY = 150; // miniaturas de cada tanda; las siguientes llegan al acercarse al final

export function setupEditor({ api, state, src, kind, context, photo, back, exportPages, tapped, templates, reread, retouch, looks }) {
  let id, name, rev, doc, scale = 1, sel = null, page = 0, inside = false, lines = {}, fit = false;
  let last, undo, redo; // copias del layout, como texto
  let timer, dirty = false, saving = Promise.resolve(true);
  const finger = matchMedia('(pointer:coarse)').matches;
  const say = (t) => { $('y-status').textContent = t; };
  const safely = (fn) => async (...a) => { try { await fn(...a); } catch (e) { say(e.message); } };
  const item = () => doc.items[sel];
  const image = (n) => $('y-paper').children[n]?.querySelector('img');

  // --- Guardado: solo, poco después de cada cambio.
  function save() { dirty = true; say(tr('Guardando…')); clearTimeout(timer); timer = setTimeout(flush, 400); }
  /** Guarda lo pendiente. Devuelve si todo está a salvo. */
  function flush() {
    clearTimeout(timer);
    saving = saving.then(async () => {
      if (!dirty) return true;
      dirty = false;
      try {
        try { ({ rev } = await api('/api/layouts', { id, rev, name, doc })); if (!dirty) say(tr('Guardado')); }
        catch (e) {
          if (e.status !== 409) throw e;
          // Se ha cambiado o borrado en otro dispositivo: no se pisa, y lo de aquí sigue en una copia.
          const copy = tr`${name.slice(0, 72)} (copia)`;
          ({ id, rev } = await api('/api/layouts', { name: copy, doc, picks }));
          name = $('y-name').value = copy;
          say(tr`Este layout se ha cambiado en otro dispositivo. Lo tuyo está en «${copy}».`);
        }
        return true;
      } catch (e) {
        dirty = true;
        say(tr`Sin guardar: ${e.message}`);
        clearTimeout(timer);
        timer = setTimeout(flush, 5000); // la wifi del móvil puede volver sola
        return false;
      }
    });
    return saving;
  }
  async function leave() {
    if (await flush()) return true;
    if (!await sure(tr('¿Salir y perder los últimos cambios?'), tr('Salir'), tr('No se han podido guardar.'))) return false;
    dirty = false;
    return true;
  }
  function commit() {
    const now = JSON.stringify(doc);
    if (now !== last) { undo.push(last); if (undo.length > 100) undo.shift(); redo = []; last = now; save(); }
    draw();
  }
  const step = (from, to) => () => {
    if (!from().length) return;
    to().push(last);
    last = from().pop();
    doc = JSON.parse(last);
    sel = null; inside = false;
    save(); draw();
  };
  const goBack = step(() => undo, () => redo), goForward = step(() => redo, () => undo);

  // --- Dibujo
  const chosen = el('div', 'chosen');
  chosen.append(...SIDES.map((s) => { const h = el('b'); h.dataset.side = s; return h; }));
  const grip = Object.assign(el('span', 'grip', '⇄'), { title: tr('Arrastra a otro marco para cambiar las fotos de sitio') });
  chosen.append(grip);
  $('y-over').append(chosen);
  function draw() {
    const stage = $('y-stage');
    // El hueco de la barra de desplazamiento se cuenta siempre: si dependiera de verla, el tamaño haría que saliera y se fuera sin parar.
    scale = Math.max(0.02, Math.min((stage.offsetHeight - 103) / doc.h, (stage.clientWidth - (fit ? 170 : 60)) / (fit ? doc.pages : 1) / doc.w));
    if (sel !== null && !doc.items[sel]) { sel = null; inside = false; }
    page = Math.min(page, doc.pages - 1);
    paint($('y-paper'), doc, scale, photo, src, kind);
    $('y-strip').style.width = `${doc.pages * doc.w * scale}px`;
    const marks = [];
    for (let p = 0; p < doc.pages; p++) {
      const mark = Object.assign(el('i', `page${p === page ? ' on' : ''}`), { style: `left:${p * doc.w * scale}px;width:${doc.w * scale}px` });
      if (doc.w * 16 === doc.h * 9 && $('y-safe').checked) mark.append(storyGuide());
      marks.push(mark);
    }
    if (lines.x != null) marks.push(Object.assign(el('i', 'guide'), { style: `left:${lines.x * scale}px;top:0;bottom:0;width:1px` }));
    if (lines.y != null) marks.push(Object.assign(el('i', 'guide'), { style: `top:${lines.y * scale}px;left:0;right:0;height:1px` }));
    if (sel !== null) {
      const i = item();
      chosen.className = `chosen${inside ? ' inside' : ''}${isText(i) ? ' type' : ''}${Math.min(i.w, i.h) * scale < 110 ? ' tiny' : ''}`;
      chosen.style.cssText = `left:${i.x * scale}px;top:${i.y * scale}px;width:${i.w * scale}px;height:${i.h * scale}px`;
    }
    chosen.hidden = sel === null;
    grip.hidden = inside || sel === null || !item().photo || doc.items.length < 2 || Math.min(item().w, item().h) * scale < 70;
    // El recuadro elegido no se saca nunca de la página: puede tener un dedo encima.
    for (const old of [...$('y-over').children]) if (old !== chosen) old.remove();
    $('y-over').prepend(...marks);
    drawPages();
    drawPanel();
  }
  function drawPages() {
    const list = [];
    for (let p = 0; p < doc.pages; p++) {
      const box = Object.assign(el('div'), { style: `width:${doc.w * scale}px` });
      const pick = Object.assign(el('button', '', tr`Página ${p + 1}`), { onclick: () => { page = p; sel = null; inside = false; draw(); revealPage(); } });
      pick.setAttribute('aria-pressed', p === page);
      box.append(pick);
      list.push(box);
    }
    $('y-pages').replaceChildren(...list);
    $('y-add').disabled = doc.pages >= MAX_PAGES;
  }
  const percent = (v, none) => (v ? `${v.toLocaleString(locale, { maximumFractionDigits: 1 })} %` : none);
  function drawPanel() {
    const i = sel === null ? null : item(), has = !!(i?.photo && photo(i.photo));
    $('y-before').disabled = !movePage(doc, page, -1); $('y-after').disabled = !movePage(doc, page, 1);
    $('y-keep').disabled = !doc.items.some((i) => pageOf(doc, i) === page);
    $('y-page-copy').disabled = doc.pages >= MAX_PAGES;
    $('y-page-delete').disabled = doc.pages === 1 && !doc.items.length;
    $('y-undo').disabled = !undo.length; $('y-redo').disabled = !redo.length;
    $('y-frame').hidden = !i;
    $('y-page-title').textContent = tr`Página ${page + 1}`;
    $('y-margin').value = doc.margin; $('y-gap').value = doc.gap;
    $('y-margin-value').textContent = percent(doc.margin, tr('Sin margen'));
    $('y-gap-value').textContent = percent(doc.gap, tr('Juntas'));
    $('y-color').value = doc.background;
    $('y-safe').parentElement.hidden = doc.w * 16 !== doc.h * 9;
    if (i) {
      $('y-frame-title').textContent = isText(i) ? tr('Texto') : has ? photo(i.photo).name : tr('Marco vacío');
      for (const b of ['y-inside', 'y-center', 'y-whole', 'y-shape']) $(b).hidden = !has;
      $('y-empty').hidden = !i.photo;
      $('y-fill').hidden = isText(i);
      $('y-zoom').parentElement.hidden = !has;
      $('y-zoom').value = i.zoom;
      $('y-zoom-value').textContent = `${Math.round(i.zoom * 100)} %`;
      $('y-inside').setAttribute('aria-pressed', inside);
      $('y-front').disabled = sel === doc.items.length - 1; $('y-back-one').disabled = sel === 0;
    }
    drawStyle(has);
    type.draw(doc);
    $('y-hint').textContent = i && isText(i) ? (finger ? tr('Pellizca para cambiar el tamaño.') : '') : finger
      ? inside ? tr('Arrastra y pellizca la foto.')
        : i ? has ? tr('Arrastra para mover, pellizca para el tamaño.') : tr('Toca una foto para ponerla aquí.')
          : doc.items.length ? tr('Toca un marco o una foto.') : tr('Toca una foto o elige una plantilla en Página.')
      : inside ? tr('Arrastra la foto; la rueda la acerca. Esc para terminar.')
        : i ? tr('Doble clic para encuadrar. Con Mayús, el borde no arrastra al vecino.')
          : doc.items.length ? '' : tr('Pulsa una foto o elige una plantilla.');
    markUsed();
  }
  // Retoque de las fotos sin salir del layout; en el móvil, solo los estilos. Cambia la foto, no el layout: Ctrl Z no lo toca.
  let styled = null; // cómo estaba cada foto antes del último estilo
  function drawStyle(has) {
    if (retouch) $('y-retouch').hidden = !has;
    if (!looks) return;
    $('y-style').hidden = !looks.any || !used().length;
    $('y-look').replaceChildren(new Option(tr('Para todas las fotos…'), ''), ...looks.options());
    $('y-look-undo').disabled = !styled?.length;
  }
  /** Las fotos del layout, sin repetir y en el orden en que se ven. */
  const used = () => [...new Set(doc.items.filter((i) => i.photo).sort((a, b) => pageOf(doc, a) - pageOf(doc, b) || a.y - b.y || a.x - b.x).map((i) => i.photo))].map(photo).filter((p) => p && !p.missing);
  /** Tras cambiar una foto llega con otra versión: se vuelve a leer y a pintar. */
  const renew = async () => { await flush(); await reread(); if (doc && !$('y-editor').hidden) draw(); };
  function edit() {
    const p = sel !== null && !isText(item()) && photo(item().photo);
    if (p) retouch(p, used, async () => { styled = null; await renew(); });
  }
  if (retouch) $('y-retouch').onclick = edit;
  if (looks) {
    $('y-look').onchange = safely(async () => {
      const look = looks.byId($('y-look').value), photos = used();
      if (!look) return;
      const { changed, before } = await api('/api/edit/paste', { photos: photos.map((p) => p.id), edit: look.edit });
      styled = before;
      await renew();
      say(tr`«${look.name}» en ${changed} ${changed === 1 ? tr('foto') : tr('fotos')}, también en la Biblioteca`);
    });
    $('y-look-undo').onclick = safely(async () => {
      try { while (styled.length) { await api('/api/edit', styled.at(-1)); styled.pop(); } } finally { await renew(); }
      say(tr('Retoque deshecho'));
    });
  }
  function markUsed() {
    const used = new Set(doc.items.map((x) => x.photo));
    for (const b of $('y-photos').children) b.classList.toggle('used', !!b.dataset.id && used.has(b.dataset.id));
  }

  // --- Fotos
  const natural = async (p) => { const i = new Image(); i.src = src(p, kind); try { await i.decode(); } catch { throw new Error(tr`No puedo leer ${p.name}`); } return [i.naturalWidth, i.naturalHeight]; };
  const nextEmpty = () => {
    const free = doc.items.map((i, n) => [i, n]).filter(([i]) => isHole(i)).sort(([a], [b]) => pageOf(doc, a) - pageOf(doc, b));
    return (free.find(([i]) => pageOf(doc, i) >= page) ?? free[0])?.[1] ?? null;
  };
  /** Un marco con la forma de la foto en el centro de la página, o en `at` algo más pequeño. */
  function centered(p, w, h, at) {
    const side = at ? 0.6 : 1 - 2 * doc.margin / 100 * Math.min(doc.w, doc.h) / Math.max(doc.w, doc.h);
    const box = fitTo(frame(0, 0, doc.w * side, doc.h * side, p.id), w, h), c = at ?? { x: (page + 0.5) * doc.w, y: doc.h / 2 };
    return { ...box, x: Math.round(c.x - box.w / 2), y: Math.round(c.y - box.h / 2) };
  }
  /** Pone la foto en un marco o, si no hay ninguno, crea uno con su forma en `at` o en el centro de la página. */
  async function place(p, target, at) {
    if (target === null) {
      const mine = doc, [w, h] = await natural(p);
      if (doc !== mine) return; // se ha cambiado algo mientras llegaba la foto
      doc.items.push(centered(p, w, h, at));
      sel = doc.items.length - 1;
    } else {
      Object.assign(doc.items[target], { photo: p.id, fx: 0.5, fy: 0.5, zoom: 1 });
      page = pageOf(doc, doc.items[target]);
      sel = target;
    }
    inside = false;
    commit();
  }
  /** Sin marcos libres, cada foto va a la siguiente página vacía; si no queda ninguna, a una nueva. */
  async function spread(p) {
    const mine = doc, [w, h] = await natural(p);
    if (doc !== mine) return;
    const free = freePage(doc, page), more = free < 0 && doc.pages < MAX_PAGES;
    page = more ? doc.pages++ : Math.max(free, free < 0 ? page : 0);
    doc.items.push(centered(p, w, h));
    // Sin elegirla: si no, el siguiente clic la cambiaría por otra.
    sel = null; inside = false;
    commit(); revealPage();
    if (more) say(tr`Página ${page + 1} añadida`);
  }
  // De una en una: con clics seguidos, cada foto espera a que la anterior tenga su sitio.
  let line = Promise.resolve();
  const pick = (p) => { const turn = line.then(() => put(p)); line = turn.catch(() => {}); return turn; };
  async function put(p) { // un clic: marco elegido, primer hueco o marco nuevo
    const target = sel !== null && !isText(item()) ? sel : nextEmpty(), was = target !== null && !doc.items[target].photo;
    if (target === null) return spread(p);
    await place(p, target);
    if (was) { sel = nextEmpty(); if (sel !== null) page = pageOf(doc, item()); draw(); reveal(); }
  }
  function revealPage() {
    const s = $('y-stage'), left = page * doc.w * scale, right = left + doc.w * scale;
    if (left < s.scrollLeft || right + 48 > s.scrollLeft + s.clientWidth) s.scrollTo({ left: Math.max(0, left - 24), behavior: 'smooth' });
  }
  function reveal() { // el marco elegido puede quedar fuera de la vista
    if (sel === null) return;
    const s = $('y-stage'), left = item().x * scale, right = left + item().w * scale;
    if (left < s.scrollLeft || right > s.scrollLeft + s.clientWidth - 48) s.scrollTo({ left: left - 24, behavior: 'smooth' });
  }
  // Qué fotos enseña la bandeja. El día se elige en el calendario, que solo tiene las que cumplen lo demás.
  let day = null, found = [], loaded = 0;
  // Las que se eligieron para este layout y las que se traen marcadas ahora. Mientras se ven, los filtros sobran.
  let picks = [], brought = [], onlyPicked = false;
  const picked = () => [...new Set([...picks, ...brought])].map(photo).filter((p) => p && !p.missing);
  function sought(withDay = true, format = $('y-format').value) {
    const album = $('y-album').value, only = withDay ? day : null;
    const c = { text: $('y-text').value.trim(), album: album ? Number(album) : null, rating: $('y-rating').value, from: only, to: only, ...(format === 'edited' ? { edited: 'yes' } : format === 'fresh' ? { format: 'JPG', out: 'no' } : { format }) };
    const ctx = context();
    return sortByDate(state.photos.filter((p) => p.rating !== -1 && matches(p, c, ctx)), false);
  }
  /** Sin el filtro de JPEG sí habría fotos. */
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
    b.onclick = (e) => { if (!mouse || e.detail === 0) safely(pick)(p); };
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
  function drawTray() {
    const mine = picked();
    if (!mine.length) onlyPicked = false;
    $('y-from').hidden = !mine.length;
    $('y-find').classList.toggle('picked', onlyPicked);
    $('y-picked').setAttribute('aria-pressed', onlyPicked); $('y-library').setAttribute('aria-pressed', !onlyPicked);
    found = onlyPicked ? mine : sought(); loaded = 0;
    $('y-photos').replaceChildren();
    more();
    if (!found.length) $('y-photos').append(el('p', 'dim', state.photos.length ? (onlyRaw() ? tr('Estas fotos solo tienen RAF. Elige «Todas» para usarlas.') : tr('Ninguna foto coincide.')) : tr('Abre antes una carpeta en la Biblioteca.')));
    $('y-day').textContent = day ? shortDay(day) : tr('Día');
    $('y-day').setAttribute('aria-pressed', !!day);
    $('y-count').textContent = `${found.length.toLocaleString(locale)} ${found.length === 1 ? tr('foto') : tr('fotos')}`;
    $('y-clear').hidden = !day && $('y-format').value === FORMAT && !['y-text', 'y-rating', 'y-album'].some((k) => $(k).value.trim());
    drawPanel();
  }
  /** Otro filtro: se empieza por el principio. */
  function seek() { drawTray(); $('y-photos').scrollTo(0, 0); }
  let drop = null; // cómo cancelar el arrastre en marcha
  /**
   * Lleva la miniatura de `p` con el puntero. Se escucha en la ventana, no en la foto: si la bandeja se rehace a medias o
   * no llega el final (una captura de pantalla, otra ventana delante), la miniatura no se queda colgada.
   * `over(m)` da el marco de debajo y `done(u, moved)` termina; si se cancela no se llama.
   */
  function carry(e, holder, p, slack, over, done) {
    drop?.();
    const off = new AbortController(), on = (type, f, capture = false) => addEventListener(type, f, { signal: off.signal, capture });
    let ghost = null;
    const mark = (n) => [...$('y-paper').children].forEach((f, k) => f.classList.toggle('over', k === n));
    const end = drop = () => { off.abort(); drop = null; ghost?.remove(); mark(null); };
    try { holder.setPointerCapture(e.pointerId); } catch { /* ya se ha soltado */ }
    on('pointermove', (m) => {
      if (m.pointerId !== e.pointerId) return;
      if (!m.buttons) return end();
      if (!ghost) {
        if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < slack) return;
        ghost = Object.assign(p ? new Image() : el('div'), { id: 'y-ghost' });
        if (p) ghost.src = src(p, 'thumb');
        document.body.append(ghost);
      }
      Object.assign(ghost.style, { left: `${m.clientX}px`, top: `${m.clientY}px` });
      mark(over(m));
    });
    on('pointerup', (u) => { if (u.pointerId !== e.pointerId) return; const moved = !!ghost; end(); done(u, moved); });
    on('pointercancel', (u) => { if (u.pointerId === e.pointerId) end(); });
    on('blur', end);
    on('keydown', (k) => { if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); end(); } }, true);
  }
  function drag(e, p) {
    const target = (m) => {
      const r = $('y-stage').getBoundingClientRect();
      return m.clientX >= r.left && m.clientX <= r.right && m.clientY >= r.top && m.clientY <= r.bottom ? where(m) : null;
    };
    carry(e, $('y-photos'), p, 6, (m) => { const at = target(m); return at && hit(at, null, true); }, (u, moved) => {
      if (!moved) return safely(pick)(p);
      const at = target(u);
      if (!at) return;
      page = Math.min(doc.pages - 1, Math.max(0, Math.floor(at.x / doc.w)));
      safely(place)(p, hit(at, null, true), at);
    });
  }

  // --- Ratón y teclado sobre la tira
  const where = (e) => { const r = $('y-paper').getBoundingClientRect(); return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale }; };
  /** El marco de más arriba en un punto. Una foto que se suelta atraviesa los textos. */
  const hit = ({ x, y }, skip = null, photos = false) => { const n = doc.items.findLastIndex((i, k) => k !== skip && !(photos && isText(i)) && x >= i.x && x < i.x + i.w && y >= i.y && y < i.y + i.h); return n < 0 ? null : n; };
  function choose(found, at) {
    if (found !== sel) inside = false;
    sel = found;
    page = found === null ? Math.min(doc.pages - 1, Math.max(0, Math.floor(at.x / doc.w))) : pageOf(doc, item());
    draw();
  }
  /** Lleva la foto elegida a otro marco; si allí hay una, viene a este. */
  function trade(e) {
    const from = sel, over = (m) => hit(where(m), from, true);
    carry(e, $('y-strip'), photo(item().photo), 4, over, (u, moved) => {
      const to = moved ? over(u) : null;
      if (to === null) return;
      doc = swap(doc, from, to);
      sel = to; page = pageOf(doc, item());
      commit();
    });
  }
  /** Medida nueva de lo elegido. En un texto, la letra crece con su caja. */
  const sized = (from, to) => { Object.assign(item(), to); if (isText(from) && to.w) item().size = Math.round(Math.max(4, from.size * to.w / from.w) * 10) / 10; };
  let pinch = null; // cómo sigue el gesto en marcha si llega un segundo dedo
  $('y-strip').onpointerdown = (e) => {
    if (e.button !== 0) return;
    if (!e.isPrimary) return pinch?.(e);
    e.preventDefault();
    document.activeElement?.blur?.();
    if (e.target === grip) return trade(e);
    const from = where(e), side = e.target.dataset?.side, found = side ? sel : hit(from);
    const touch = e.pointerType === 'touch', held = touch && sel !== null && (side || e.target === chosen);
    if (touch && !held) { // con el dedo se elige al soltar: arrastrar por fuera de lo elegido desplaza la tira
      const strip = $('y-strip'), end = () => { strip.onpointerup = strip.onpointercancel = null; };
      strip.onpointercancel = end;
      strip.onpointerup = (u) => {
        if (!u.isPrimary) return;
        end();
        if (Math.hypot(u.clientX - e.clientX, u.clientY - e.clientY) > 10) return;
        choose(found, from);
        tapped?.(found === null ? null : item());
      };
      return;
    }
    if (!held && !side) choose(found, from);
    if (sel === null) return;
    const start = { ...item() }, img = image(sel), tol = 7 / scale, link = side?.length === 1 && !e.shiftKey ? linked(doc, sel, side) : null, joint = link && !link.alone ? link : null, before = structuredClone(doc), snap = guides(doc, joint ? [...joint.before, ...joint.after] : [sel]), strip = $('y-strip');
    let moved = false, second = null, apart = 0, first = e, base = null;
    strip.setPointerCapture(e.pointerId);
    pinch = (f) => {
      if (second || side) return;
      second = f; moved = true; lines = {};
      apart = Math.max(20, Math.hypot(f.clientX - first.clientX, f.clientY - first.clientY));
      base = { ...item() };
      strip.setPointerCapture(f.pointerId);
    };
    strip.onpointermove = (m) => {
      if (second) {
        if (m.pointerId === e.pointerId) first = m; else if (m.pointerId === second.pointerId) second = m; else return;
        const k = Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY) / apart;
        if (inside) item().zoom = zoomed(base.zoom * k);
        else sized(base, grow(base, k, doc.w * doc.pages, doc.h * 2, isText(base) ? 10 : undefined));
        return draw();
      }
      if (m.pointerId !== e.pointerId) return;
      first = m;
      const at = where(m), dx = at.x - from.x, dy = at.y - from.y;
      if (!moved && Math.hypot(dx, dy) * scale < 3) return;
      moved = true;
      if (inside) { if (img?.naturalWidth) Object.assign(item(), pan(img.naturalWidth, img.naturalHeight, start, dx, dy)); }
      else {
        const { lines: near, ...o } = side ? resize(start, side, dx, dy, { free: m.shiftKey && !isText(start), lines: snap, tol, maxW: doc.w * doc.pages, maxH: doc.h * 2, min: isText(start) ? 10 : undefined }) : moveTo(start, start.x + dx, start.y + dy, snap, tol);
        if (joint) doc.items = slide(before, joint, side === 'e' ? o.w - start.w : side === 'w' ? o.x - start.x : side === 's' ? o.h - start.h : o.y - start.y);
        else sized(start, o);
        lines = near;
      }
      draw();
    };
    strip.onpointerup = strip.onpointercancel = (u) => {
      if (u.pointerId !== e.pointerId && u.pointerId !== second?.pointerId) return;
      strip.onpointermove = strip.onpointerup = strip.onpointercancel = pinch = null;
      lines = {};
      const top = hit(from);
      if (touch && !moved && !side && top !== sel) { choose(top, from); tapped?.(top === null ? null : item()); return; } // había otro marco encima
      if (u.type === 'pointercancel') doc = before;
      commit();
    };
  };
  const toggleInside = () => { if (sel !== null && isText(item())) return type.focus(); if (sel !== null && image(sel)) { inside = !inside; draw(); } };
  $('y-strip').ondblclick = (e) => { if (hit(where(e)) === sel) toggleInside(); };
  let wheel;
  $('y-stage').addEventListener('wheel', (e) => {
    if (inside && hit(where(e)) === sel) {
      e.preventDefault();
      item().zoom = zoomed(item().zoom - Math.sign(e.deltaY) * 0.05);
      draw();
      clearTimeout(wheel);
      wheel = setTimeout(commit, 300);
    } else if (!e.shiftKey && e.deltaY) { e.preventDefault(); $('y-stage').scrollLeft += e.deltaY; }
  }, { passive: false });
  $('y-photos').addEventListener('wheel', (e) => { if (e.deltaY && !e.shiftKey && !$('y-tray').classList.contains('big')) { e.preventDefault(); $('y-photos').scrollLeft += e.deltaY; } }, { passive: false });
  document.addEventListener('keydown', (e) => {
    if ($('layouts')?.hidden || $('y-editor').hidden || document.querySelector('dialog[open]')) return;
    const typing = e.target.matches?.('input:not([type=range]):not([type=checkbox]),select,textarea');
    const key = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && !typing && (key === 'z' || key === 'y')) (key === 'y' || e.shiftKey ? goForward : goBack)();
    else if (typing || e.altKey) return;
    else if (e.key === 'Escape') { if (inside) inside = false; else if (sel !== null) sel = null; else { if (!document.querySelector(':popover-open')) $('y-back').click(); return; } draw(); }
    else if (sel === null) return;
    else if (ctrl && key === 'd') duplicate();
    else if (ctrl) return;
    else if (retouch && key === 'r') edit();
    else if (e.key === 'Delete' || e.key === 'Backspace') remove();
    else if (e.key.startsWith('Arrow') && e.target.type !== 'range') {
      const d = e.shiftKey ? 10 : 1, [x, y] = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
      item().x += x; item().y += y;
      commit();
    } else return;
    e.preventDefault();
  });

  // --- Panel
  const change = (fn) => () => { if (sel === null) return; fn(item()); commit(); };
  const remove = change(() => { doc.items.splice(sel, 1); sel = null; inside = false; });
  const duplicate = change((i) => { doc.items.push({ ...i, x: i.x + 40, y: i.y + 40 }); sel = doc.items.length - 1; });
  const layer = (by) => change((i) => { const to = sel + by; if (to < 0 || to >= doc.items.length) return; doc.items.splice(sel, 1); doc.items.splice(to, 0, i); sel = to; });
  $('y-delete').onclick = remove;
  $('y-copy').onclick = duplicate;
  $('y-front').onclick = layer(1);
  $('y-back-one').onclick = layer(-1);
  $('y-inside').onclick = toggleInside;
  $('y-center').onclick = change((i) => Object.assign(i, { fx: 0.5, fy: 0.5, zoom: 1 }));
  $('y-whole').onclick = () => { const img = image(sel); if (img?.naturalWidth) change((i) => Object.assign(i, { fx: 0.5, fy: 0.5, zoom: whole(img.naturalWidth, img.naturalHeight, i) }))(); };
  $('y-empty').onclick = change((i) => { Object.assign(i, { photo: null, fx: 0.5, fy: 0.5, zoom: 1 }); inside = false; });
  $('y-shape').onclick = () => { const img = image(sel); if (img?.naturalWidth) change((i) => Object.assign(i, fitTo(i, img.naturalWidth, img.naturalHeight)))(); };
  $('y-fill').onclick = change((i) => Object.assign(i, { x: pageOf(doc, i) * doc.w, y: 0, w: doc.w, h: doc.h }));
  $('y-zoom').oninput = () => { if (sel !== null) { item().zoom = zoomed(Number($('y-zoom').value)); draw(); } };
  $('y-zoom').onchange = () => commit();
  $('y-color').oninput = () => { doc.background = $('y-color').value; draw(); };
  $('y-color').onchange = () => commit();
  $('y-white').onclick = () => { doc.background = '#ffffff'; commit(); };
  $('y-black').onclick = () => { doc.background = '#000000'; commit(); };
  const pages = (fn) => () => {
    try {
      const next = fn();
      if (!next) return;
      ({ doc, page } = next);
      sel = null; inside = false;
      commit(); revealPage();
    } catch (e) { say(e.message); }
  };
  $('y-before').onclick = pages(() => movePage(doc, page, -1));
  $('y-after').onclick = pages(() => movePage(doc, page, 1));
  $('y-page-delete').onclick = () => {
    const only = doc.pages === 1, n = page + 1;
    doc = removePage(doc, page);
    page = Math.min(page, doc.pages - 1); sel = null; inside = false;
    commit(); revealPage();
    say(only ? tr('Página vaciada. Puedes deshacerlo.') : tr`Página ${n} borrada. Puedes deshacerlo.`);
  };
  $('y-page-copy').onclick = pages(() => copyPage(doc, page));
  $('y-hole').onclick = () => {
    const w = doc.w / 2, h = doc.h / 2;
    doc.items.push(frame(page * doc.w + w / 2, h / 2, w, h));
    sel = doc.items.length - 1; inside = false;
    commit(); reveal(); tapped?.(null);
  };
  if ($('y-fit')) $('y-fit').onclick = () => { fit = !fit; $('y-fit').setAttribute('aria-pressed', fit); draw(); revealPage(); };
  $('y-safe').onchange = () => draw();
  $('y-add').onclick = () => { if (doc.pages >= MAX_PAGES) return; doc.pages++; page = doc.pages - 1; sel = null; inside = false; commit(); $('y-stage').scrollLeft = $('y-stage').scrollWidth; };
  /** `make(doc, page)` pone la plantilla, que ocupa `pages`; con la casilla marcada, en todo el layout. */
  function useTemplate(pages, make) {
    try {
      const r = $('y-every').checked ? everyPage(doc, pages, make) : make(doc, page);
      doc = r.doc;
      sel = null; inside = false;
      commit();
      if (r.left) say(tr`${r.left === 1 ? tr('Una foto no cabe') : tr`${r.left} fotos no caben`} en esta plantilla y ${r.left === 1 ? tr('ha salido') : tr('han salido')} del layout. Puedes deshacerlo.`);
    } catch (e) { say(e.message); }
  }
  $('y-templates').append(...TEMPLATES.map((t) => {
    const b = Object.assign(el('button'), { type: 'button', title: t.label, onclick: () => useTemplate(t.pages, (d, p) => applyTemplate(d, p, t.id, d.margin, d.gap)) }), view = Object.assign(el('span', 'mini'), { style: `width:${32 * t.pages}px` });
    b.setAttribute('aria-label', t.label);
    const m = applyTemplate({ w: 32, h: 40, pages: t.pages, background: '#ffffff', items: [] }, 0, t.id, 8, 6).doc.items;
    view.append(...m.map((i) => Object.assign(el('i'), { style: `left:${i.x}px;top:${i.y}px;width:${i.w}px;height:${i.h}px` })));
    for (let p = 1; p < t.pages; p++) view.append(Object.assign(el('u'), { style: `left:${32 * p}px` }));
    b.append(view);
    return b;
  }));
  $('y-templates').children[TEMPLATES.findIndex((t) => t.pages > 1)].before(el('span', 'dim', tr('Collage en varias páginas')));
  // Plantillas propias: están en la biblioteca, así que valen para todos los layouts y también en el móvil.
  function drawOwn() {
    $('y-own').replaceChildren(...templates().map((t) => {
      const k = 40 / t.doc.h, box = el('span', 'own'), view = Object.assign(el('span', 'mini'), { style: `width:${t.doc.w * t.doc.pages * k}px` });
      const use = Object.assign(el('button'), { type: 'button', title: t.name, onclick: () => useTemplate(t.doc.pages, (d, p) => applyOwn(d, p, t.doc)) });
      use.setAttribute('aria-label', tr`Plantilla ${t.name}`);
      view.append(...t.doc.items.map((i) => Object.assign(el('i', isText(i) ? 'words' : ''), { style: `left:${i.x * k}px;top:${i.y * k}px;width:${i.w * k}px;height:${i.h * k}px` })));
      for (let p = 1; p < t.doc.pages; p++) view.append(Object.assign(el('u'), { style: `left:${p * t.doc.w * k}px` }));
      use.append(view);
      const x = Object.assign(el('button', 'x', '✕'), { type: 'button', onclick: safely(async () => {
        if (!await sure(tr`¿Borrar la plantilla «${t.name}»?`, tr('Borrar'), tr('Los layouts en los que la has usado no cambian.'))) return;
        await api('/api/templates/delete', { id: t.id });
        await reread(); drawOwn();
      }) });
      x.setAttribute('aria-label', tr`Borrar la plantilla ${t.name}`);
      box.append(use, x);
      return box;
    }));
  }
  const keep = Object.assign(el('dialog', 'modal'), { id: 'y-keep-as' }), form = el('form'), called = Object.assign(el('input'), { maxLength: 80, required: true }), told = el('p', 'warn');
  {
    const bar = el('div', 'bar'), label = el('label', '', tr('Nombre')), shut = iconButton('close', tr('Cerrar'), () => keep.close());
    told.setAttribute('role', 'alert');
    bar.append(el('h2', '', tr('Guardar como plantilla')), shut);
    label.append(called);
    form.append(bar, label, el('p', 'dim', tr('Guarda los marcos y textos de esta página, sin las fotos. Si una foto ocupa dos páginas, guarda las dos.')), told, el('button', 'main', tr('Guardar')));
    keep.append(form);
    document.body.append(keep);
  }
  let made = null;
  $('y-keep').onclick = safely(() => {
    made = toTemplate(doc, page);
    called.value = tr`Plantilla ${templates().length + 1}`;
    told.textContent = '';
    keep.showModal();
    called.select();
  });
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!made) return; // ya se está guardando
    const mine = made;
    made = null;
    try {
      await api('/api/templates', { name: called.value, doc: mine });
      keep.close();
      say(tr('Plantilla guardada'));
      await reread(); drawOwn();
    } catch (x) { made = mine; told.textContent = x.message; }
  };
  let spaced = null; // el layout antes de empezar a mover el control, para no acumular redondeos
  for (const id of ['y-margin', 'y-gap']) {
    $(id).oninput = () => {
      localStorage.setItem(id, $(id).value);
      spaced ??= structuredClone(doc);
      const at = (k) => (id === `y-${k}` ? Number($(id).value) : spaced[k]);
      doc = space(spaced, at('margin'), at('gap'));
      draw();
    };
    $(id).onchange = () => { spaced = null; commit(); };
  }
  const type = setupText($('y-type'), {
    item: () => (sel === null ? null : item()), say,
    edit: (fn, done) => { if (sel !== null && isText(item())) fn(item()); if (done) commit(); else draw(); },
  });
  $('y-write').onclick = safely(async () => {
    const mine = doc;
    await loadFonts();
    if (doc !== mine) return;
    doc.items.push(newText(doc, page));
    sel = doc.items.length - 1; inside = false;
    commit(); reveal(); tapped?.(item()); type.focus();
  });
  $('y-undo').onclick = goBack;
  $('y-redo').onclick = goForward;
  $('y-name').onchange = () => { const v = $('y-name').value.trim(); if (v) { name = v; save(); } else $('y-name').value = name; };
  $('y-name').onkeydown = (e) => { if (e.key === 'Enter') $('y-name').blur(); };
  $('y-back').onclick = async () => { if (await leave()) back(); };
  // Al cerrarla se sigue en la página que se estaba viendo.
  const preview = setupPreview({ photo, src, kind, closed: (p) => { if (p === page) return; page = p; sel = null; inside = false; draw(); revealPage(); } });
  $('y-play').onclick = () => preview(doc, page);
  $('y-out').onclick = async () => { if (await flush()) exportPages({ id, name, doc }); };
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
  new ResizeObserver(() => { if (doc && !$('y-editor').hidden && $('y-stage').clientHeight) draw(); }).observe($('y-stage'));

  function refresh() {
    const keep = $('y-album').value;
    $('y-album').replaceChildren(new Option(tr('Álbum'), ''), ...state.albums.map((a) => new Option(a.name, a.id)));
    $('y-album').value = keep;
    if ($('y-album').selectedIndex < 0) $('y-album').value = '';
    draw();
    drawTray();
    drawOwn();
  }
  return {
    leave, refresh, say,
    current: () => ({ id, rev, idle: !dirty }),
    open(l, now = []) {
      if (l.id !== id) onlyPicked = true;
      ({ id, name, rev } = l);
      picks = l.picks ?? []; brought = now.map((p) => p.id);
      doc = structuredClone(l.doc);
      if (doc.margin == null || doc.gap == null) { // guardado por una versión anterior
        const used = (k) => Number(localStorage.getItem(k) ?? $(k).defaultValue);
        Object.assign(doc, spacing(doc, used('y-margin'), used('y-gap')));
      }
      spaced = null;
      last = JSON.stringify(doc); undo = []; redo = []; dirty = false;
      sel = null; page = 0; inside = false; lines = {};
      $('y-every').checked = false;
      $('y-name').value = name;
      say('');
      $('y-stage').scrollLeft = 0;
      refresh();
      loadFonts().catch((e) => say(e.message)); // para medir los textos que se cambien
    },
  };
}
