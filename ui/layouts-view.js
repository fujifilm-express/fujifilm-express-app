// Pestaña de layouts: la lista, crear uno nuevo y exportar sus páginas.
import { $, el, guarded } from './dom.js';
import { sure } from './ask.js';
import { locale, photoCount, plural, tr } from './i18n.js';
import { FORMATS, formatOptions } from './canvas.js';
import { MAX_PAGES, blank, cardScale, isHole, isText, part } from './layout.js';
import { LINE, family, shadow } from './layout-text.js';
import { setupEditor } from './layout-editor.js';
const MAX_PICKS = 500; // el mismo tope que `layouts.rs`
const sizeName = (d) => FORMATS.find((f) => f.w === d.w && f.h === d.h)?.label ?? `${d.w} × ${d.h}`;

/** Dibuja los marcos en una caja. Reaprovecha los que ya están para que las fotos no parpadeen. */
export function paint(paper, doc, scale, photo, src, kind) {
  paper.style.cssText = `width:${doc.pages * doc.w * scale}px;height:${doc.h * scale}px;background:${doc.background}`;
  while (paper.children.length > doc.items.length) paper.lastChild.remove();
  doc.items.forEach((item, n) => {
    const box = paper.children[n] ?? paper.appendChild(el('div', 'frame'));
    Object.assign(box.style, { left: `${item.x * scale}px`, top: `${item.y * scale}px`, width: `${item.w * scale}px`, height: `${item.h * scale}px` });
    if (isText(item)) {
      if (!box.classList.contains('words')) box.replaceChildren();
      box.className = `frame words${item.text ? '' : ' vacant'}`;
      box.dataset.text = item.text ? '' : tr('Texto');
      Object.assign(box.style, { font: `${item.size * scale}px/${LINE} ${family(item.font)}`, color: item.color, textAlign: item.align, textShadow: shadow(item, scale) });
      if (box.textContent !== item.text) box.textContent = item.text;
      return;
    }
    if (box.classList.contains('words')) { box.classList.remove('words'); box.replaceChildren(); }
    const p = item.photo && photo(item.photo);
    box.classList.toggle('vacant', !p);
    box.dataset.text = item.photo && !p ? tr('Foto no disponible') : '';
    if (!p) return box.replaceChildren();
    const img = box.firstChild ?? box.appendChild(Object.assign(new Image(), { draggable: false }));
    const url = src(p, kind);
    const place = () => {
      const { naturalWidth: w, naturalHeight: h } = img;
      if (!w) return;
      const { from: [x, y, cw, ch], to: [tx, ty, tw, th] } = part(w, h, item), kx = tw / cw * scale, ky = th / ch * scale;
      Object.assign(img.style, { width: `${w * kx}px`, height: `${h * ky}px`, left: `${tx * scale - x * kx}px`, top: `${ty * scale - y * ky}px` });
    };
    img.alt = p.name;
    img.onload = place;
    if (img.dataset.url === url) return place();
    // Primero la miniatura, que ya está en la bandeja; la buena la sustituye al llegar.
    img.dataset.url = url;
    img.dataset.wait = '1';
    img.src = src(p, 'thumb');
    const good = new Image();
    good.onload = () => { if (img.dataset.url === url) { delete img.dataset.wait; img.src = url; } };
    good.onerror = () => { if (img.dataset.url !== url) return; img.remove(); box.classList.add('vacant'); box.dataset.text = tr`No puedo leer ${p.name}`; };
    good.src = url;
  });
}

/** `kind`: tamaño de las fotos del editor. `opened` avisa al entrar en él y al salir; `tapped`, al tocar un marco. */
export function setupLayouts({ api, state, src, context, kind = 'large', exportPages, back, opened, tapped, retouch, looks, chosen = () => [] }) {
  let layouts = [], extra = {}, templates = [], starting = [];
  // La versión de la galería es la más reciente; las fotos de otras carpetas llegan con los layouts.
  const photo = (id) => state.photos.find((p) => p.id === id) ?? extra[id];
  const say = (t) => { $('y-message').textContent = t; };
  const guard = guarded(say, true);
  const editor = setupEditor({ api, state, src, kind, context, photo, tapped, retouch, looks: looks?.(), templates: () => templates, reread: read, back: back ?? guard(list), exportPages: (l) => exportPages({ ...l, photo, say: editor.say }) });

  async function read() {
    ({ layouts, photos: extra, templates } = await api('/api/layouts'));
    // Un estilo dado desde el layout cambia las fotos: la galería también tiene que enterarse.
    for (const p of state.photos) if (extra[p.id]) Object.assign(p, { version: extra[p.id].version, edit: extra[p.id].edit });
  }
  async function list() {
    await read();
    if (!$('y-editor').hidden) { $('y-editor').hidden = true; opened?.(false); }
    $('y-list').hidden = false;
    $('y-none').hidden = layouts.length > 0;
    $('y-grid').replaceChildren(...layouts.map((l) => {
      const c = el('div', 'layout'), open = el('button', 'open'), view = el('div', 'view'), strip = el('div', 'strip'), paper = el('div', 'paper'), k = cardScale(l.doc);
      paint(paper, l.doc, k, photo, src, 'thumb');
      strip.append(paper);
      for (let p = 1; p < l.doc.pages; p++) strip.append(Object.assign(el('i'), { style: `left:${p * l.doc.w * k}px` }));
      view.append(strip);
      const used = l.doc.items.filter((i) => i.photo).length, empty = l.doc.items.filter(isHole).length;
      open.append(view, el('strong', '', l.name), el('span', 'dim', [sizeName(l.doc), plural(l.doc.pages, tr('página'), tr('páginas')), photoCount(used), empty && plural(empty, tr('hueco'), tr('huecos'))].filter(Boolean).join(' · ')));
      open.onclick = () => show(l);
      const tools = el('div', 'row');
      const tool = (text, fn) => { const b = Object.assign(el('button', '', text), { onclick: guard(fn) }); b.setAttribute('aria-label', `${text} ${l.name}`); tools.append(b); };
      tool(tr('Duplicar'), async () => { await api('/api/layouts', { name: tr`${l.name.slice(0, 74)} copia`, doc: l.doc, picks: l.picks }); await list(); });
      tool(tr('Borrar'), async () => { if (await sure(tr`¿Borrar el layout «${l.name}»?`, tr('Borrar'), tr('Las fotos y los JPEG exportados no se borran.'))) { await api('/api/layouts/delete', { id: l.id }); await list(); } });
      c.append(open, tools);
      return c;
    }));
  }
  function show(l) {
    $('y-list').hidden = true;
    $('y-editor').hidden = false;
    opened?.(true);
    editor.open(l, chosen());
  }

  $('n-format').append(...formatOptions());
  $('n-format').onchange = () => { $('n-own').hidden = $('n-format').value !== 'own'; };
  const page = () => {
    const f = FORMATS.find((x) => x.id === $('n-format').value) ?? { w: Number($('n-w').value), h: Number($('n-h').value) };
    const used = (k) => Number(localStorage.getItem(k) ?? $(k).defaultValue);
    return { w: f.w, h: f.h, margin: used('y-margin'), gap: used('y-gap') };
  };
  /** Cuántas de las fotos elegidas tendrán página. */
  function tellPlaced() {
    const all = starting.length, placed = Math.min(all, Number($('n-pages').value));
    $('n-photos').textContent = all === 1 ? tr('La foto elegida sale ya colocada') : placed === all ? tr`Las ${all} fotos elegidas salen ya colocadas, una por página` : tr`Salen colocadas ${placed} de las ${all} fotos elegidas, una por página. Las demás quedan a mano.`;
  }
  $('n-pages').oninput = tellPlaced;
  /** Un layout nuevo. Con fotos elegidas, empieza con una en cada página, y la bandeja enseña todas. */
  function create(photos = []) {
    if (photos.length > MAX_PICKS) return say(tr`Elige como mucho ${MAX_PICKS} fotos; puedes añadir más después`);
    starting = photos;
    $('n-photos').hidden = !photos.length;
    $('n-name').value = tr`Layout ${new Date().toLocaleDateString(locale, { day: 'numeric', month: 'long' })}`;
    $('n-format').value = localStorage.getItem('layout-format') ?? 'post';
    if ($('n-format').selectedIndex < 0) $('n-format').value = 'post';
    $('n-format').onchange();
    $('n-pages').value = Math.min(photos.length, MAX_PAGES) || 3;
    tellPlaced();
    $('n-status').textContent = '';
    $('y-create').showModal();
    $('n-name').select();
  }
  $('n-form').onsubmit = async (e) => {
    e.preventDefault();
    if ($('n-save').disabled) return;
    $('n-save').disabled = true;
    try {
      const f = page(), d = { ...blank(f.w, f.h, Number($('n-pages').value)), margin: f.margin, gap: f.gap };
      const name = $('n-name').value, { id } = await api('/api/layouts', { name, doc: d, picks: starting.map((p) => p.id) });
      localStorage.setItem('layout-format', $('n-format').value);
      await read();
      $('y-create').close();
      show(layouts.find((l) => l.id === id));
      if (starting.length) editor.fill(starting);
    } catch (err) { $('n-status').textContent = err.message; } finally { $('n-save').disabled = false; }
  };
  $('n-close').onclick = () => $('y-create').close();
  $('y-new').onclick = () => create(chosen());

  /** Recoge lo que se haya cambiado en otro dispositivo, sin tocar lo que esté a medias aquí. */
  async function sync() {
    if (document.querySelector('dialog[open]')) return;
    if ($('y-editor').hidden) return list();
    if (!editor.current().idle) return;
    await read();
    const now = editor.current(), l = layouts.find((x) => x.id === now.id);
    if (!now.idle) return;
    if (!l) { await list(); say(tr('El layout abierto se ha borrado en otro dispositivo')); }
    else if (l.rev > now.rev) { editor.open(l, chosen()); editor.say(tr('Actualizado con los cambios del otro dispositivo')); }
    else editor.refresh();
  }
  return {
    create, sync: guard(sync), leave: editor.leave, editing: () => !$('y-editor').hidden,
    close: async () => { if (!await editor.leave()) return false; await guard(list)(); return true; },
  };
}
