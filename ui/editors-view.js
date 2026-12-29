// Puente con Lightroom y Capture One: enviarles fotos y recoger lo que exportan.
const $ = (id) => document.getElementById(id);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const EDITOR = 'editor', SAVE = 'sendXmp', EVERY = 10000;

export function setupEditors({ api, state, pick, reload, say }) {
  let editors = [], sending = [];

  const open = (photos) => {
    sending = photos;
    const raws = photos.filter((p) => p.formats.includes('RAF')).length;
    $('d-title').textContent = photos.length === 1 ? `Enviar ${photos[0].name}` : `Enviar ${photos.length} fotos`;
    $('d-editor').replaceChildren(...editors.map((e) => new Option(e.name, e.id)));
    const last = localStorage.getItem(EDITOR);
    if (editors.some((e) => e.id === last)) $('d-editor').value = last;
    $('d-none').hidden = !!editors.length;
    $('d-form').hidden = !editors.length;
    $('d-xmp').checked = localStorage.getItem(SAVE) !== 'no';
    $('d-xmp').parentElement.hidden = !raws;
    $('d-status').textContent = '';
    $('d-send').disabled = false;
    $('sender').showModal();
  };
  $('d-close').onclick = () => $('sender').close();
  $('d-form').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('d-editor').selectedOptions[0].text;
    localStorage.setItem(EDITOR, $('d-editor').value);
    localStorage.setItem(SAVE, $('d-xmp').checked ? 'yes' : 'no');
    $('d-send').disabled = true;
    try {
      const r = await api('/api/send', { root: state.root, photos: sending.map((p) => p.id), editor: $('d-editor').value, xmp: $('d-xmp').checked });
      if (r.written) await reload();
      if (r.errors.length) $('d-status').textContent = `No he enviado nada: ${plural(r.errors.length, 'XMP no se ha podido', 'XMP no se han podido')} guardar. ${r.errors[0]}`;
      else { $('sender').close(); say(`${plural(r.sent, 'foto enviada', 'fotos enviadas')} a ${name}`); }
    } catch (err) { $('d-status').textContent = err.message; }
    $('d-send').disabled = false;
  };

  const folder = async (path) => { await api('/api/edited', { path }); state.edited = path; await check(); await reload(); await suggest(); };
  const action = (fn) => async () => { $('ed-error').textContent = ''; try { await fn(); } catch (e) { $('ed-error').textContent = e.message; } };
  $('ed-use').onclick = action(() => folder($('ed-use').value));
  $('ed-pick').onclick = action(async () => { const p = await pick(); if (p) await folder(p); });
  $('ed-clear').onclick = action(() => folder(''));

  // Con un diálogo abierto no se redibuja la galería: el cambio espera a la siguiente vuelta.
  let waiting = false, failed = '';
  async function check() {
    if (!state.edited && !waiting) return;
    try {
      waiting = (await api('/api/edited/check', {})).changed || waiting;
      failed = '';
    } catch (e) {
      if (e.message !== failed) say(`Carpeta de fotos editadas: ${e.message}`); // una vez, no cada diez segundos
      failed = e.message;
    }
    if (waiting && !state.scanning && !document.querySelector('dialog[open]')) { waiting = false; await reload(); }
  }
  // Donde exporta Capture One si no se le cambia: se ofrece hecha.
  const suggest = async () => {
    const { path } = state.edited ? {} : await api('/api/edited/suggest');
    $('ed-use').hidden = !path;
    $('ed-use').value = path ?? '';
    $('ed-use').title = path ?? '';
    $('ed-use').textContent = 'Usar la de Capture One';
  };
  setInterval(() => check().catch(() => {}), EVERY);
  api('/api/editors').then((list) => { editors = list; }).catch(() => {});
  return { open, suggest };
}

/** Lo que cambia en la barra lateral con cada carga. */
export function drawEdited(state) {
  const n = state.photos.filter((p) => p.edited).length;
  $('ed-info').textContent = state.edited ? `${state.edited} (${plural(n, 'foto', 'fotos')})` : 'Elige la carpeta donde exporta tu editor y sus JPEG aparecerán aquí, listos para lienzos.';
  $('ed-pick').textContent = state.edited ? 'Cambiar carpeta' : 'Elegir carpeta…';
  $('ed-clear').hidden = !state.edited;
  $('f-edited').parentElement.hidden = !state.edited;
}
