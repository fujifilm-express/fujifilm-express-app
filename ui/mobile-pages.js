// Las páginas de un layout en el móvil: las crea el ordenador y aquí se enseñan y se descargan.
import { $, el, src, button } from './dom.js';
import { photoCount, plural, tr } from './i18n.js';
import { isHole } from './layout.js';
import { downloadAll, fileName } from './zip.js';

export function setupPages({ api, load }) {
  let making = null;
  async function makePages({ id, name, doc, photo }) {
    const job = making = {}, stamp = Date.now(), total = doc.pages; // el sello evita ver un JPEG anterior de la misma página
    const empty = doc.items.filter(isHole).length, gone = doc.items.filter((i) => i.photo && (!photo(i.photo) || photo(i.photo).missing)).length;
    $('g-title').textContent = name;
    $('g-warn').textContent = [empty && tr`${plural(empty, tr('marco vacío'), tr('marcos vacíos'))}: en el JPEG se verá el fondo.`, gone && tr`El ordenador no encuentra ${photoCount(gone)}.`].filter(Boolean).join(' ');
    $('g-pages').replaceChildren();
    $('g-all').hidden = true;
    $('g-hint').textContent = '';
    $('ready').showModal();
    const made = [], failed = [], folder = fileName(name);
    for (let page = 0; page < total; page++) {
      if (making !== job) return;
      $('g-status').textContent = tr`Creando la página ${page + 1} de ${total}…`;
      const url = `/layout?id=${id}&page=${page}&v=${stamp}`;
      try { await api(url, undefined, (r) => r.blob()); } catch (e) { failed.push(tr`Página ${page + 1}: ${e.message}`); continue; }
      if (making !== job) return;
      const box = el('figure'), file = `${folder}${total > 1 ? `_${String(page + 1).padStart(2, '0')}` : ''}.jpg`;
      box.append(Object.assign(new Image(), { src: url, alt: tr`Página ${page + 1}` }), Object.assign(el('a', total > 1 ? 'one' : 'main', total > 1 ? tr`Descargar la página ${page + 1}` : tr('Descargar JPEG')), { href: url, download: file }));
      $('g-pages').append(box);
      made.push({ name: file, url });
    }
    if (made.length) load().catch(() => {});
    $('g-status').textContent = [failed.length || total > 1 ? tr`${made.length} de ${plural(total, tr('página lista'), tr('páginas listas'))}.` : '', ...failed].filter(Boolean).join(' ');
    if (!made.length) return;
    $('g-hint').textContent = made.length > 1 ? tr('O mantén pulsada cada imagen para guardarla. Súbelas en este orden.') : tr('Mantén pulsada la imagen para guardarla.');
    $('g-all').hidden = made.length < 2;
    $('g-all').onclick = saveAll($('g-all'), (t) => { $('g-status').textContent = t; }, folder, made);
  }
  /** El botón que descarga varias imágenes en un solo archivo. */
  function saveAll(button, say, folder, files) {
    return async () => {
      button.disabled = true;
      say(tr('Preparando la descarga…'));
      try { await downloadAll(folder, files, (url) => api(url, undefined, (r) => r.arrayBuffer())); say(tr`Descargado ${`${folder}.zip`}: al abrirlo sale una carpeta con las ${files.length} imágenes.`); } catch (e) { say(e.message); } finally { button.disabled = false; }
    };
  }
  $('g-close').onclick = () => $('ready').close();
  $('ready').onclose = () => { making = null; };
  return { makePages, saveAll };
}
