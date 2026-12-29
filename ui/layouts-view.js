// Pestaña de layouts: la lista, crear uno nuevo y exportar sus páginas.
import { FORMATS } from './canvas.js';
import { MAX_PAGES, blank, fitTo, frame, isHole, isText, part } from './layout.js';
import { LINE, family, shadow } from './layout-text.js';
import { setupEditor } from './layout-editor.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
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
      box.dataset.text = item.text ? '' : 'Texto';
      Object.assign(box.style, { font: `${item.size * scale}px/${LINE} ${family(item.font)}`, color: item.color, textAlign: item.align, textShadow: shadow(item, scale) });
      if (box.textContent !== item.text) box.textContent = item.text;
      return;
    }
    if (box.classList.contains('words')) { box.classList.remove('words'); box.replaceChildren(); }
    const p = item.photo && photo(item.photo);
    box.classList.toggle('vacant', !p);
    box.dataset.text = item.photo && !p ? 'Foto no disponible' : '';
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
    good.onerror = () => { if (img.dataset.url !== url) return; img.remove(); box.classList.add('vacant'); box.dataset.text = `No puedo leer ${p.name}`; };
    good.src = url;
  });
}

/** `kind`: tamaño de las fotos del editor. `opened` avisa al entrar en él y al salir; `tapped`, al tocar un marco. */
export function setupLayouts({ api, state, src, context, kind = 'large', exportPages, back, opened, tapped }) {
  let layouts = [], extra = {}, templates = [], starting = [];
  // La versión de la galería es la más reciente; las fotos de otras carpetas llegan con los layouts.
  const photo = (id) => state.photos.find((p) => p.id === id) ?? extra[id];
  const say = (t) => { $('y-message').textContent = t; };
  const guard = (fn) => async (...a) => { try { say(''); await fn(...a); } catch (e) { say(e.message); } };
  const editor = setupEditor({ api, state, src, kind, context, photo, tapped, templates: () => templates, reread: read, back: back ?? guard(list), exportPages: (l) => exportPages({ ...l, photo, say: editor.say }) });

  async function read() { ({ layouts, photos: extra, templates } = await api('/api/layouts')); }
  async function list() {
    await read();
    if (!$('y-editor').hidden) { $('y-editor').hidden = true; opened?.(false); }
    $('y-list').hidden = false;
    $('y-none').hidden = layouts.length > 0;
    $('y-grid').replaceChildren(...layouts.map((l) => {
      const c = el('div', 'layout'), open = el('button', 'open'), view = el('div', 'view'), paper = el('div', 'paper');
      paint(paper, l.doc, 150 / l.doc.h, photo, src, 'thumb');
      for (let p = 1; p < l.doc.pages; p++) view.append(Object.assign(el('i'), { style: `left:${p * l.doc.w * 150 / l.doc.h}px` }));
      view.prepend(paper);
      const used = l.doc.items.filter((i) => i.photo).length, empty = l.doc.items.filter(isHole).length;
      open.append(view, el('strong', '', l.name), el('span', 'dim', [sizeName(l.doc), plural(l.doc.pages, 'página', 'páginas'), plural(used, 'foto', 'fotos'), empty && plural(empty, 'hueco', 'huecos')].filter(Boolean).join(' · ')));
      open.onclick = () => show(l);
      const tools = el('div', 'row');
      const tool = (text, fn) => { const b = Object.assign(el('button', '', text), { onclick: guard(fn) }); b.setAttribute('aria-label', `${text} ${l.name}`); tools.append(b); };
      tool('Duplicar', async () => { await api('/api/layouts', { name: `${l.name.slice(0, 74)} copia`, doc: l.doc }); await list(); });
      tool('Borrar', async () => { if (confirm(`¿Borrar el layout «${l.name}»? Las fotos y los JPEG exportados no se borran.`)) { await api('/api/layouts/delete', { id: l.id }); await list(); } });
      c.append(open, tools);
      return c;
    }));
  }
  function show(l) {
    $('y-list').hidden = true;
    $('y-editor').hidden = false;
    opened?.(true);
    editor.open(l);
  }

  $('n-format').append(...FORMATS.map((f) => new Option(`${f.label} (${f.w} × ${f.h})`, f.id)), new Option('Otra medida…', 'own'));
  $('n-format').onchange = () => { $('n-own').hidden = $('n-format').value !== 'own'; };
  /** Con fotos elegidas, cada una va entera y centrada en su página. */
  function create(photos = []) {
    if (photos.length > MAX_PAGES) return say(`Un layout tiene como mucho ${MAX_PAGES} páginas: elige menos fotos o añádelas después`);
    starting = photos;
    $('n-name').value = `Layout ${new Date().toLocaleDateString('es', { day: 'numeric', month: 'long' })}`;
    $('n-format').value = localStorage.getItem('layout-format') ?? 'post';
    if ($('n-format').selectedIndex < 0) $('n-format').value = 'post';
    $('n-format').onchange();
    $('n-pages').value = photos.length || 3;
    $('n-pages').parentElement.hidden = photos.length > 0;
    $('n-photos').textContent = photos.length ? `${plural(photos.length, 'foto', 'fotos')}, una por página.` : '';
    $('n-status').textContent = '';
    $('y-create').showModal();
    $('n-name').select();
  }
  const natural = (p) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok([i.naturalWidth, i.naturalHeight]); i.onerror = () => no(new Error(`No puedo leer ${p.name}`)); i.src = src(p, kind); });
  $('n-form').onsubmit = async (e) => {
    e.preventDefault();
    if ($('n-save').disabled) return;
    $('n-save').disabled = true;
    try {
      const f = FORMATS.find((x) => x.id === $('n-format').value) ?? { w: Number($('n-w').value), h: Number($('n-h').value) };
      const d = blank(f.w, f.h, starting.length || Number($('n-pages').value)), used = (k) => Number(localStorage.getItem(k) ?? $(k).defaultValue);
      Object.assign(d, { margin: used('y-margin'), gap: used('y-gap') });
      const m = Math.round(Math.min(f.w, f.h) * d.margin / 100);
      const sizes = await Promise.all(starting.map(natural));
      d.items = starting.map((p, n) => fitTo(frame(n * d.w + m, m, d.w - 2 * m, d.h - 2 * m, p.id), ...sizes[n]));
      const name = $('n-name').value, { id } = await api('/api/layouts', { name, doc: d });
      localStorage.setItem('layout-format', $('n-format').value);
      await read();
      $('y-create').close();
      show(layouts.find((l) => l.id === id));
    } catch (err) { $('n-status').textContent = err.message; }
    $('n-save').disabled = false;
  };
  $('n-close').onclick = () => $('y-create').close();
  $('y-new').onclick = () => create();

  /** Recoge lo que se haya cambiado en otro dispositivo, sin tocar lo que esté a medias aquí. */
  async function sync() {
    if (document.querySelector('dialog[open]')) return;
    if ($('y-editor').hidden) return list();
    if (!editor.current().idle) return;
    await read();
    const now = editor.current(), l = layouts.find((x) => x.id === now.id);
    if (!now.idle) return;
    if (!l) { await list(); say('El layout abierto se ha borrado en otro dispositivo'); }
    else if (l.rev > now.rev) { editor.open(l); editor.say('Actualizado con los cambios del otro dispositivo'); }
    else editor.refresh();
  }
  return {
    create, sync: guard(sync), leave: editor.leave, editing: () => !$('y-editor').hidden,
    close: async () => { if (!await editor.leave()) return false; await guard(list)(); return true; },
  };
}
