// Pestaña de layouts: la lista, crear uno nuevo y exportar sus páginas.
import { FORMATS } from './canvas.js';
import { MAX_PAGES, blank, fitTo, frame, part } from './layout.js';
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
    const p = item.photo && photo(item.photo);
    box.classList.toggle('empty', !p);
    box.dataset.text = item.photo && !p ? 'Foto no disponible' : '';
    if (!p) return box.replaceChildren();
    const img = box.firstChild ?? box.appendChild(Object.assign(new Image(), { draggable: false }));
    const url = src(p, kind);
    const place = () => {
      const { naturalWidth: w, naturalHeight: h } = img;
      if (!w) return;
      const [x, y, cw, ch] = part(w, h, item), kx = item.w / cw * scale, ky = item.h / ch * scale;
      Object.assign(img.style, { width: `${w * kx}px`, height: `${h * ky}px`, left: `${-x * kx}px`, top: `${-y * ky}px` });
    };
    img.alt = p.name;
    img.onload = place;
    img.onerror = () => { img.remove(); box.classList.add('empty'); box.dataset.text = `No puedo leer ${p.name}`; };
    if (img.dataset.url !== url) { img.dataset.url = url; img.src = url; } else place();
  });
}

export function setupLayouts({ api, state, src, context, exportFolder }) {
  let layouts = [], extra = {}, starting = [], exporting = null;
  // La versión de la galería es la más reciente; las fotos de otras carpetas llegan con los layouts.
  const photo = (id) => state.photos.find((p) => p.id === id) ?? extra[id];
  const say = (t) => { $('y-message').textContent = t; };
  const guard = (fn) => async (...a) => { try { say(''); await fn(...a); } catch (e) { say(e.message); } };
  const editor = setupEditor({ api, state, src, context, photo, back: guard(list), exportPages: openExport });

  async function read() { ({ layouts, photos: extra } = await api('/api/layouts')); }
  async function list() {
    await read();
    $('y-editor').hidden = true;
    $('y-list').hidden = false;
    $('y-none').hidden = layouts.length > 0;
    $('y-grid').replaceChildren(...layouts.map((l) => {
      const c = el('div', 'layout'), open = el('button', 'open'), view = el('div', 'view'), paper = el('div', 'paper');
      paint(paper, l.doc, 150 / l.doc.h, photo, src, 'thumb');
      for (let p = 1; p < l.doc.pages; p++) view.append(Object.assign(el('i'), { style: `left:${p * l.doc.w * 150 / l.doc.h}px` }));
      view.prepend(paper);
      const used = l.doc.items.filter((i) => i.photo).length, empty = l.doc.items.length - used;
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
    $('n-photos').textContent = photos.length ? `${plural(photos.length, 'foto', 'fotos')}, una por página. Después puedes moverlas, juntarlas o añadir más.` : 'Podrás añadir y quitar páginas después.';
    $('n-status').textContent = '';
    $('y-create').showModal();
    $('n-name').select();
  }
  const natural = (p) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok([i.naturalWidth, i.naturalHeight]); i.onerror = () => no(new Error(`No puedo leer ${p.name}`)); i.src = src(p, 'large'); });
  $('n-form').onsubmit = async (e) => {
    e.preventDefault();
    if ($('n-save').disabled) return;
    $('n-save').disabled = true;
    try {
      const f = FORMATS.find((x) => x.id === $('n-format').value) ?? { w: Number($('n-w').value), h: Number($('n-h').value) };
      const d = blank(f.w, f.h, starting.length || Number($('n-pages').value)), m = Math.round(Math.min(f.w, f.h) * 0.05);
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

  function openExport({ id, name, doc }) {
    const empty = doc.items.filter((i) => !i.photo).length, bare = Array.from({ length: doc.pages }, (_, p) => p).filter((p) => !doc.items.some((i) => i.photo && i.x < (p + 1) * doc.w && i.x + i.w > p * doc.w && i.y < doc.h && i.y + i.h > 0));
    exporting = { id, pages: doc.pages };
    $('o-title').textContent = `Exportar ${name}`;
    $('o-dest').value = exportFolder();
    $('o-info').textContent = `${plural(doc.pages, 'JPEG', 'JPEG')} de ${doc.w} × ${doc.h}, numerados en orden.`;
    const gone = new Set(doc.items.filter((i) => i.photo && (!photo(i.photo) || photo(i.photo).missing)).map((i) => photo(i.photo)?.name ?? 'una foto'));
    $('o-warn').textContent = [gone.size && `No encuentro ${[...gone].slice(0, 3).join(', ')}: su página no se podrá exportar.`, empty && `${plural(empty, 'marco vacío', 'marcos vacíos')}: en el JPEG se verá el fondo.`, bare.length && `Sin fotos: ${bare.length === 1 ? 'página' : 'páginas'} ${bare.map((p) => p + 1).join(', ')}.`].filter(Boolean).join(' ');
    $('o-status').textContent = '';
    $('o-start').disabled = false;
    $('y-export').showModal();
  }
  $('o-close').onclick = () => $('y-export').close();
  $('y-export').onclose = () => { exporting = null; }; // cerrar detiene la tanda tras la página en curso
  $('o-form').onsubmit = async (e) => {
    e.preventDefault();
    const job = exporting, dest = $('o-dest').value;
    if ($('o-start').disabled) return;
    $('o-start').disabled = true;
    localStorage.setItem('export-dest', dest);
    let stem, first, done = 0;
    try {
      for (let page = 0; page < job.pages; page++) {
        if (exporting !== job) { editor.say(`Exportación detenida: ${done} de ${job.pages} páginas`); return; }
        $('o-status').textContent = `Exportando ${page + 1} de ${job.pages}…`;
        const r = await api('/api/export-layout', { id: job.id, page, dest, root: state.root, stem });
        stem = r.stem; first ??= r.name; done++;
      }
      $('o-status').textContent = done === 1 ? `Guardada como ${first}` : `${done} páginas guardadas, desde ${first}`;
    } catch (err) { $('o-status').textContent = `${done ? `${plural(done, 'página guardada', 'páginas guardadas')}. ` : ''}${err.message}`; }
    finally { if (exporting === job || !exporting) $('o-start').disabled = false; }
  };

  const tab = async (name) => {
    if (name === 'photos' && !$('y-editor').hidden && !await editor.leave()) return;
    document.body.classList.toggle('in-layouts', name === 'layouts');
    $('layouts').hidden = name !== 'layouts';
    for (const b of $('tabs').children) b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false');
    if (name === 'layouts') { if ($('y-editor').hidden) await guard(list)(); else editor.refresh(); }
  };
  for (const b of $('tabs').children) b.onclick = () => tab(b.dataset.tab);
  return { create: async (photos) => { await tab('layouts'); create(photos); } };
}
