// Exportar: las fotos elegidas, listas para las redes, para imprimir o tal cual. Un JPEG por foto.
import { $, el } from './dom.js';
import { locale, plural, tr } from './i18n.js';
import { drawChosen } from './chosen.js';
/** Las redes reducen lo que les sobra, y lo hacen peor: cada una recibe ya su medida. */
const NETS = { post: { box: [1080, 1440] }, story: { box: [1080, 1920] }, web: { maxSize: 2048 } };
const NARROW = 0.74; // Instagram recorta en el muro lo más estrecho que 3:4
const LOW = 150; // puntos por pulgada a partir de los que se notan los píxeles
const KEPT = ['x-net', 'x-paper', 'x-fit', 'x-size', 'x-quality'];

/** Lo que se pide al motor para cada destino. */
export function options(kind, pick) {
  if (kind === 'net') return { ...NETS[pick('x-net')], quality: 92, crisp: true };
  if (kind === 'print') return { paper: pick('x-paper').split('x').map(Number), fit: pick('x-fit'), quality: 98, crisp: true };
  return { maxSize: Number(pick('x-size')) || null, quality: Number(pick('x-quality')) };
}

/** Si no merece la pena seguir: aún no ha salido ninguna y las tres primeras han fallado por lo mismo, que será la carpeta o el disco y no una foto dañada. */
export const hopeless = (done, reasons) => !done && reasons.length >= 3 && new Set(reasons).size === 1;

/** `chosen` da las fotos; `change` lleva a elegir otras; `frame` les pone marco; `done` se llama al acabar. */
export function setupExport({ api, state, src, chosen, change, frame, folder, caption, done: after, say }) {
  let photos = [], tall = [], running = null, kind = localStorage.getItem('export-kind') ?? 'net';
  const kinds = [...$('x-kinds').children], pick = (id) => $(id).value;
  for (const id of KEPT) {
    const old = localStorage.getItem(id);
    if (old != null && [...$(id).options].some((o) => o.value === old)) $(id).value = old;
    $(id).onchange = () => { localStorage.setItem(id, pick(id)); sync(); };
  }
  for (const b of kinds) b.onclick = () => { kind = b.dataset.kind; localStorage.setItem('export-kind', kind); if (!running) { $('x-status').textContent = ''; $('x-folder').hidden = true; } sync(); };

  function sync() {
    for (const b of kinds) b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
    for (const box of $('x-form').querySelectorAll('[data-for]')) box.hidden = box.dataset.for !== kind;
    $('x-tall').hidden = kind !== 'net' || pick('x-net') !== 'post' || !tall.length;
    $('x-tall').firstElementChild.textContent = tr`Instagram recortará ${plural(tall.length, tr('foto vertical'), tr('fotos verticales'))}: son más estrechas que 3:4.`;
    $('x-start').hidden = !!running;
    $('x-stop').hidden = !running;
    $('x-start').disabled = $('x-text').disabled = !photos.length;
    $('x-start').textContent = photos.length > 1 ? tr`Exportar ${photos.length} fotos` : tr('Exportar');
  }
  async function recent() {
    const lots = (await api('/api/exports')).slice(0, 12);
    $('x-last').hidden = !lots.length;
    $('x-recent').replaceChildren(...lots.map((lot) => {
      const first = lot.items[0], b = el('button', 'lot'), n = lot.items.length, d = new Date(lot.at);
      b.type = 'button';
      b.title = tr('Abrir su carpeta');
      b.append(Object.assign(new Image(), { alt: '', loading: 'lazy', src: `/export?id=${first.id}&v=${first.version}&small=1` }), el('span', '', first.name), el('span', 'dim', [n > 1 && tr`${n} imágenes`, d.toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · ')));
      b.onclick = async () => { try { await api('/api/exports/open', { id: first.id }); } catch (e) { $('x-status').textContent = e.message; } };
      return b;
    }));
  }
  async function open() {
    photos = chosen();
    tall = [];
    const mine = photos;
    drawChosen($('x-chosen'), photos, { src, change, seen: (p, ratio) => { if (photos === mine && ratio < NARROW) { tall.push(p); sync(); } } });
    if (!running) { $('x-status').textContent = ''; $('x-folder').hidden = true; }
    if (!$('x-dest').value && state.root) $('x-dest').value = folder();
    sync();
    await recent();
  }
  $('x-frame').onclick = () => frame(photos.filter((p) => tall.includes(p)));
  $('x-text').onclick = () => caption(photos);
  $('x-stop').onclick = () => { running = null; };
  $('x-form').onsubmit = async (e) => {
    e.preventDefault();
    if (running || !photos.length) return;
    // Todo se fija al empezar: se puede cambiar de pantalla mientras exporta.
    const list = photos, job = {}, dest = pick('x-dest'), fixed = options(kind, pick), lot = String(Date.now()), errors = [], reasons = [], low = [], inner = [];
    running = job;
    localStorage.setItem('export-dest', dest);
    $('x-folder').hidden = true;
    sync();
    let done = 0, last, given = false;
    for (const p of list) {
      if (running !== job) break;
      $('x-status').textContent = tr`Exportando ${done + errors.length + 1} de ${list.length}…`;
      try { last = await api('/api/export-jpeg', { id: p.id, dest, root: state.root, lot, ...fixed }); done++; if (last.ppi < LOW) low.push(p.name); if (last.embedded) inner.push(p.name); }
      catch (err) { errors.push(`${p.name}: ${err.message}`); reasons.push(err.message); if (hopeless(done, reasons)) { given = true; break; } }
    }
    const stopped = running !== job;
    running = null;
    const all = stopped ? tr`Exportación detenida: ${done} de ${list.length}` : given ? tr`Exportación detenida: ${done} de ${list.length}. ${reasons[0]}` : errors.length ? tr`${done} exportadas y ${errors.length} con error. ${errors.slice(0, 3).join('; ') + (errors.length > 3 ? '…' : '')}` : list.length === 1 ? tr`Guardada como ${last.name} (${last.width} × ${last.height})` : tr`${done} fotos exportadas`;
    const some = (names) => names.slice(0, 3).join(', ') + (names.length > 3 ? '…' : '');
    $('x-status').textContent = [all, low.length && tr`Con poca resolución para ese papel: ${some(low)}`, inner.length && tr`RAF sin revelar, más pequeñas: ${some(inner)}`].filter(Boolean).join('. ');
    if (document.body.dataset.tab !== 'export') say(all);
    $('x-folder').hidden = !done;
    sync();
    if (done) await after();
    await recent().catch(() => {});
  };
  return { open };
}
