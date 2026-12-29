// Copias de la biblioteca: cuándo se hicieron, volver a una y guardarlas también en otra carpeta.
const $ = (id) => document.getElementById(id);
const when = (t) => new Date(t).toLocaleString('es', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const photos = (n) => `${n.toLocaleString('es')} ${n === 1 ? 'foto' : 'fotos'}`;
const text = (c) => `${when(c.taken)} · ${c.damaged ? 'dañada' : `${photos(c.photos)}, ${c.stars.toLocaleString('es')} con estrellas`}`;

export function setupBackup({ api, pick }) {
  const say = (t, warn) => { $('b-message').textContent = t; $('b-message').className = warn ? 'warn' : ''; };
  const action = (fn) => async () => {
    for (const b of $('backups').querySelectorAll('button')) b.disabled = true;
    try { await fn(); } catch (e) { say(e.message, true); }
    for (const b of $('backups').querySelectorAll('button')) b.disabled = false;
    $('b-restore').disabled = !$('b-list').value;
  };
  function draw({ list, folder, problem }) {
    $('b-list').replaceChildren(...list.map((c) => Object.assign(new Option(text(c), c.name), { disabled: !!c.damaged })));
    $('b-list').hidden = $('b-restore').hidden = !list.length;
    $('b-none').hidden = list.length > 0;
    $('b-folder').textContent = folder ? `También en ${folder}` : 'Solo en este disco. Mejor si eliges otra carpeta en otro disco o en la nube.';
    $('b-clear').hidden = !folder;
    if (problem) say(problem, true);
  }
  const read = async () => draw(await api('/api/backups'));
  const open = async (message = '') => { $('backups').showModal(); say(message); await action(read)(); };
  $('b-list').onchange = () => { $('b-restore').disabled = !$('b-list').value; };
  $('safety').onclick = () => open();
  $('b-close').onclick = () => $('backups').close();
  $('b-now').onclick = action(async () => {
    say('Guardando…');
    try { await api('/api/backups', {}); say('Copia guardada'); } finally { await read(); }
  });
  $('b-pick').onclick = action(async () => {
    const path = await pick();
    if (!path) return;
    draw(await api('/api/backups/folder', { path }));
    say('Copia guardada también ahí');
  });
  $('b-clear').onclick = action(async () => { draw(await api('/api/backups/folder', { path: '' })); say('Las copias que había en esa carpeta siguen ahí'); });
  $('b-restore').onclick = action(async () => {
    const chosen = $('b-list').selectedOptions[0];
    if (!confirm(`Las estrellas, álbumes, etiquetas, recetas, retoques y layouts volverán a como estaban: ${chosen.text}. Antes se guarda una copia de ahora. ¿Seguir?`)) return;
    await api('/api/backups/restore', { name: chosen.value });
    location.reload(); // todo lo que se ve ha podido cambiar
  });
  /** Lo que haya pasado al arrancar. Un aviso abre la ventana; un fallo al copiar se devuelve para la barra. */
  return async () => {
    const { notice, problem } = await api('/api/backups/status');
    if (notice) await open(notice);
    return problem;
  };
}
