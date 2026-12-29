// Exportación de un layout en el ordenador: un JPEG numerado por página, en la carpeta elegida.
import { isHole } from './layout.js';

const $ = (id) => document.getElementById(id);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function setupLayoutExport({ api, state, exportFolder }) {
  let exporting = null;
  function openExport({ id, name, doc, photo, say }) {
    const empty = doc.items.filter(isHole).length, bare = Array.from({ length: doc.pages }, (_, p) => p).filter((p) => !doc.items.some((i) => !isHole(i) && i.x < (p + 1) * doc.w && i.x + i.w > p * doc.w && i.y < doc.h && i.y + i.h > 0));
    exporting = { id, pages: doc.pages, say };
    $('o-title').textContent = `Exportar ${name}`;
    $('o-dest').value = exportFolder();
    $('o-info').textContent = `${plural(doc.pages, 'JPEG', 'JPEG')} de ${doc.w} × ${doc.h}, numerados en orden.`;
    const gone = new Set(doc.items.filter((i) => i.photo && (!photo(i.photo) || photo(i.photo).missing)).map((i) => photo(i.photo)?.name ?? 'una foto'));
    $('o-warn').textContent = [gone.size && `No encuentro ${[...gone].slice(0, 3).join(', ')}: su página no se podrá exportar.`, empty && `${plural(empty, 'marco vacío', 'marcos vacíos')}: en el JPEG se verá el fondo.`, bare.length && `En blanco: ${bare.length === 1 ? 'página' : 'páginas'} ${bare.map((p) => p + 1).join(', ')}.`].filter(Boolean).join(' ');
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
        if (exporting !== job) { job.say(`Exportación detenida: ${done} de ${job.pages} páginas`); return; }
        $('o-status').textContent = `Exportando ${page + 1} de ${job.pages}…`;
        const r = await api('/api/export-layout', { id: job.id, page, dest, root: state.root, stem });
        stem = r.stem; first ??= r.name; done++;
      }
      $('o-status').textContent = done === 1 ? `Guardada como ${first}` : `${done} páginas guardadas, desde ${first}`;
    } catch (err) { $('o-status').textContent = `${done ? `${plural(done, 'página guardada', 'páginas guardadas')}. ` : ''}${err.message}`; }
    finally { if (exporting === job || !exporting) $('o-start').disabled = false; }
  };
  return openExport;
}
