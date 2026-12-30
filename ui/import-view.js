const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const size = (b) => (b >= 1e9 ? `${(b / 1e9).toLocaleString('es', { maximumFractionDigits: 1 })} GB` : `${Math.ceil(b / 1e6)} MB`);
const plural = (n, one, many) => `${n.toLocaleString('es')} ${n === 1 ? one : many}`;
const date = (d) => new Date(`${d}T12:00`).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
let api, onDone, polling = false, camera = null; // camera: la elegida, que no tiene ruta que escribir

const label = (c) => (c.camera ? `${c.name} (por cable)` : c.path);
/** Lo encontrado vale para el origen y el destino con los que se buscó. */
function stale() {
  if ($('i-days').hidden) return;
  $('i-days').hidden = $('i-start').hidden = $('i-more').hidden = true;
  message('Has cambiado el origen o el destino: pulsa Buscar fotos.');
}
function choose(c) {
  camera = c.camera ? c : null;
  $('i-source').value = label(c);
  message('');
  stale();
}
const message = (t, isError) => { $('i-message').textContent = t; $('i-message').className = isError ? 'warn' : ''; };
const action = (fn) => async (e) => { e?.preventDefault(); try { await fn(); } catch (err) { message(err.message, true); } };

async function findCards() {
  $('i-cards').replaceChildren(el('span', 'dim', 'Buscando tarjetas…'));
  const cards = await api('/api/cards').catch(() => []);
  notice(cards);
  $('i-cards').replaceChildren(...cards.map((c) => {
    const b = el('button', '', c.camera ? label(c) : `${c.path} ${c.name} (${size(c.size)})`);
    b.type = 'button';
    b.onclick = () => choose(c);
    return b;
  }));
  if (!cards.length) $('i-cards').append(el('span', 'dim', 'No detecto ninguna tarjeta ni cámara. Conecta la tarjeta con un lector, o la cámara por cable, encendida y en modo USB CARD READER.'));
  const again = el('button', '', 'Volver a buscar');
  again.type = 'button';
  again.onclick = findCards;
  $('i-cards').append(again);
  return cards;
}

// Con una tarjeta o cámara conectada, sale arriba un atajo para importar de ella.
function notice(cards) {
  $('import-now').hidden = !cards.length;
  $('import-now').textContent = cards.length === 1 ? `Importar de ${cards[0].camera ? cards[0].name : cards[0].path}` : 'Importar';
}
async function watch() {
  // En la sección Cámara no se mira: podría estorbar a quien está hablando con ella.
  if (document.hidden || polling || document.body.dataset.tab === 'camera' || document.querySelector('dialog[open]')) return;
  notice(await api('/api/cards').catch(() => []));
}

function drawDays(s) {
  const rows = s.days.map((d) => {
    const label = el('label', 'day');
    const box = Object.assign(el('input'), { type: 'checkbox', value: d.day, checked: d.fresh > 0 && !d.doubtful, disabled: !d.fresh });
    Object.assign(box.dataset, { fresh: d.fresh, bytes: d.bytes, again: d.again, againBytes: d.againBytes });
    label.append(box, el('span', '', date(d.day)), el('span', '', d.fresh ? `${plural(d.fresh, 'nueva', 'nuevas')}, ${size(d.bytes)}` : 'Nada nuevo'), el('span', 'dim', [d.known && `${d.known} ya importadas`, d.again && `${d.again} no están en este destino`].filter(Boolean).join(', ')));
    if (d.doubtful) label.append(el('span', 'warn', 'Ya tenías esta carpeta: puede que borraras estas fotos. Márcala si las quieres.'));
    return label;
  });
  $('i-days').replaceChildren(...(rows.length ? rows : [el('p', 'dim', 'No hay fotos RAF ni JPEG.')]));
  const others = Object.entries(s.others).map(([k, n]) => `${n} ${k}`).join(', ');
  const sum = (k) => s.days.reduce((n, d) => n + d[k], 0);
  const again = sum('again');
  $('i-again').checked = false;
  $('i-more').hidden = !again;
  $('i-more').querySelector('span').textContent = `Traer también ${plural(again, 'foto que ya importaste y falta', 'fotos que ya importaste y faltan')} en este destino (${size(sum('againBytes'))})`;
  const nothing = !rows.length || sum('fresh') ? '' : again ? 'No hay fotos nuevas: ya importaste todas. Si las quieres también aquí, marca la casilla.' : 'No hay nada que importar: todas las fotos están ya en el destino.';
  const left = others ? `Ojo: no se copian otros archivos de la tarjeta (${others}). Guárdalos aparte antes de formatearla.` : '';
  const found = rows.length ? `He encontrado ${s.found.raf.toLocaleString('es')} RAF y ${s.found.jpg.toLocaleString('es')} JPG.` : '';
  message([found, nothing, left].filter(Boolean).join(' '), !!left);
  count();
}

function count() {
  const again = $('i-again').checked;
  const on = [...$('i-days').querySelectorAll('input:checked')];
  const sum = (a, b) => on.reduce((n, x) => n + Number(x.dataset[a]) + (again ? Number(x.dataset[b]) : 0), 0);
  const photos = sum('fresh', 'again');
  $('i-start').disabled = !photos;
  $('i-start').textContent = photos ? `Importar ${plural(photos, 'foto', 'fotos')} (${size(sum('bytes', 'againBytes'))})` : 'Importar';
}

function draw(s) {
  const busy = s.phase === 'reading' || s.phase === 'copying';
  $('i-read').disabled = busy;
  $('i-days').hidden = $('i-start').hidden = s.phase !== 'ready';
  if (s.phase !== 'ready') $('i-more').hidden = true;
  $('i-see').hidden = s.phase !== 'done' || !s.copied;
  $('i-cancel').hidden = $('i-progress').hidden = !busy;
  if (s.phase === 'reading') { $('i-progress').max = s.total || 1; $('i-progress').value = s.done; message(s.total ? `Leyendo fechas: ${s.done} de ${s.total}` : `Buscando fotos: ${s.done}`); }
  if (s.phase === 'copying') { $('i-progress').max = s.totalBytes; $('i-progress').value = s.bytes; message(`Copiando y verificando: ${s.done} de ${s.total} archivos, ${size(s.bytes)} de ${size(s.totalBytes)}`); }
  if (s.phase === 'ready') drawDays(s);
  if (s.phase === 'failed') message(s.error, true);
  if (s.phase === 'done') {
    const lines = [`${plural(s.copied, 'archivo copiado y verificado', 'archivos copiados y verificados')}.`];
    if (s.pending) lines.push(`${s.cancelled ? 'Cancelado. ' : s.aborted ? 'Detenido por errores seguidos. ' : ''}Quedan ${s.pending} sin copiar: vuelve a buscar fotos para continuar.`);
    if (s.errors.length) lines.push(`Errores: ${s.errors.slice(0, 5).join('; ')}`);
    message(lines.join(' '), s.pending > 0);
  }
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    let s, worked = false;
    do {
      s = await api('/api/import');
      draw(s);
      if (s.phase === 'copying') worked = true;
      if (s.phase === 'reading' || s.phase === 'copying') await new Promise((r) => setTimeout(r, 400)); else break;
    } while (true);
    if (s.phase === 'done' && s.copied && worked) await onDone($('i-dest').value);
  } finally { polling = false; }
}

export function setupImport(options) {
  ({ api, onDone } = options);
  const open = action(async () => {
    $('i-dest').value = localStorage.getItem('import-dest') ?? $('path').value;
    $('i-backup').value = localStorage.getItem('import-backup') ?? '';
    message('');
    const cards = await findCards();
    await poll();
    // Con una sola tarjeta o cámara y el destino ya sabido, no hay nada que preguntar.
    if (cards.length === 1 && localStorage.getItem('import-dest') && !$('importer').hidden && !$('i-read').disabled) {
      choose(cards[0]);
      $('i-form').requestSubmit();
    }
  });
  $('i-form').onsubmit = action(async () => {
    localStorage.setItem('import-dest', $('i-dest').value);
    localStorage.setItem('import-backup', $('i-backup').value);
    message('');
    $('i-days').hidden = $('i-start').hidden = $('i-more').hidden = true;
    await api('/api/import/read', { source: camera && $('i-source').value === label(camera) ? camera.path : $('i-source').value, dest: $('i-dest').value, backup: $('i-backup').value });
    await poll();
  });
  $('i-start').onclick = action(async () => {
    await api('/api/import/start', { days: [...$('i-days').querySelectorAll('input:checked')].map((b) => b.value), again: $('i-again').checked });
    await poll();
  });
  $('i-cancel').onclick = action(() => api('/api/import/cancel', {}));
  $('i-days').onchange = count;
  // Los días que solo tienen fotos repetidas se activan y se marcan con esta casilla.
  $('i-again').onchange = () => {
    const on = $('i-again').checked;
    for (const b of $('i-days').querySelectorAll('input')) {
      if (Number(b.dataset.fresh) || !Number(b.dataset.again)) continue;
      b.disabled = !on;
      b.checked = on;
    }
    count();
  };
  $('i-form').addEventListener('input', stale);
  watch();
  setInterval(watch, 5000);
  return { open };
}
