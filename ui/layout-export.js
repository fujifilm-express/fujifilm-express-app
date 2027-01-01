// Exportación de un layout en el ordenador: un JPEG numerado por página, en una carpeta con su nombre.
import { $ } from './dom.js';
import { plural, tr } from './i18n.js';
import { isHole } from './layout.js';

export function setupLayoutExport({ api, state, exportFolder, caption, done: after }) {
  let exporting = null;
  function openExport({ id, name, doc, photo, say }) {
    const empty = doc.items.filter(isHole).length, bare = Array.from({ length: doc.pages }, (_, p) => p).filter((p) => !doc.items.some((i) => !isHole(i) && i.x < (p + 1) * doc.w && i.x + i.w > p * doc.w && i.y < doc.h && i.y + i.h > 0));
    const used = state.photos.filter((p) => doc.items.some((i) => i.photo === p.id));
    $('o-text').hidden = !used.length;
    $('o-text').onclick = () => caption(used);
    exporting = { id, pages: doc.pages, say };
    $('o-title').textContent = tr`Exportar ${name}`;
    $('o-dest').value = exportFolder();
    $('o-info').textContent = tr`${plural(doc.pages, 'JPEG', 'JPEG')} de ${doc.w} × ${doc.h}, numerados y en su propia carpeta.`;
    const gone = new Set(doc.items.filter((i) => i.photo && (!photo(i.photo) || photo(i.photo).missing)).map((i) => photo(i.photo)?.name ?? tr('una foto')));
    $('o-warn').textContent = [gone.size && tr`No encuentro ${[...gone].slice(0, 3).join(', ')}: su página no se podrá exportar.`, empty && tr`${plural(empty, tr('marco vacío'), tr('marcos vacíos'))}: en el JPEG se verá el fondo.`, bare.length && tr`En blanco: ${bare.length === 1 ? tr('página') : tr('páginas')} ${bare.map((p) => p + 1).join(', ')}.`].filter(Boolean).join(' ');
    $('o-status').textContent = '';
    $('o-start').disabled = false;
    $('o-folder').hidden = true;
    $('y-export').showModal();
    // Con la carpeta ya elegida y nada que avisar, no hace falta otro clic.
    if (localStorage.getItem('export-dest') && !$('o-warn').textContent) $('o-form').requestSubmit();
  }
  $('o-close').onclick = () => $('y-export').close();
  $('y-export').onclose = () => { exporting = null; }; // cerrar detiene la tanda tras la página en curso
  $('o-form').onsubmit = async (e) => {
    e.preventDefault();
    const job = exporting, dest = $('o-dest').value;
    if ($('o-start').disabled) return;
    $('o-start').disabled = true;
    localStorage.setItem('export-dest', dest);
    const lot = String(Date.now());
    let folder, path, done = 0;
    try {
      for (let page = 0; page < job.pages; page++) {
        if (exporting !== job) { job.say(tr`Exportación detenida: ${done} de ${job.pages} páginas`); return; }
        $('o-status').textContent = tr`Exportando ${page + 1} de ${job.pages}…`;
        const r = await api('/api/export-layout', { id: job.id, page, dest, root: state.root, folder, lot });
        ({ folder, path } = r); done++;
      }
      $('o-status').textContent = tr`${plural(done, tr('página guardada'), tr('páginas guardadas'))} en la carpeta «${folder}»`;
    } catch (err) { $('o-status').textContent = `${done ? `${plural(done, tr('página guardada'), tr('páginas guardadas'))}. ` : ''}${err.message}`; }
    finally { if (done) after().catch((err) => job.say(err.message)); $('o-folder').hidden = !done; $('o-folder').onclick = () => api('/api/open-folder', { path }).catch((err) => { $('o-status').textContent = err.message; }); if (exporting === job || !exporting) $('o-start').disabled = false; }
  };
  return openExport;
}
