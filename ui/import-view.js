import { locale, tr } from './i18n.js';
import { icon } from './icons.js';
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const size = (b) => (b >= 1e9 ? `${(b / 1e9).toLocaleString(locale, { maximumFractionDigits: 1 })} GB` : `${Math.ceil(b / 1e6)} MB`);
const plural = (n, one, many) => `${n.toLocaleString(locale)} ${n === 1 ? one : many}`;
const date = (d) => new Date(`${d}T12:00`).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
let api, onDone, shots = [], warning = '', polling = false, camera = null; // camera: la elegida, que no tiene ruta que escribir

// Ritmo de los últimos segundos: el del principio engaña, y el cable no va siempre igual.
const SPAN = 20_000;
let pace = [];
/** Cuánto queda, o '' si aún no se puede saber. */
export function remaining(samples, total) {
  const a = samples[0], b = samples.at(-1);
  if (!a || b.at - a.at < 3000 || b.bytes <= a.bytes) return '';
  const s = (total - b.bytes) * (b.at - a.at) / (b.bytes - a.bytes) / 1000;
  return s < 60 ? tr('Queda menos de un minuto') : tr`Quedan unos ${Math.ceil(s / 60)} min`;
}

// Con qué se buscó: si los campos cambian mientras busca, lo encontrado ya no vale.
const FIELDS = ['i-source', 'i-dest', 'i-backup'];
let asked = null;
const moved = () => !!asked && FIELDS.some((id, i) => $(id).value !== asked[i]);

const label = (c) => (c.camera ? tr`${c.name} (por cable)` : c.path);
/** Lo encontrado vale para el origen y el destino con los que se buscó. */
function stale() {
  if ($('i-days').hidden) return;
  outdated();
}
function outdated() {
  $('i-days').hidden = $('i-start').hidden = $('i-more').hidden = $('i-left').hidden = true;
  $('i-read').hidden = false;
  message(tr('Has cambiado el origen o el destino: pulsa Buscar fotos.'));
}
/** Elige de dónde importar. Con el destino ya sabido, busca sin preguntar más. */
function choose(c) {
  camera = c?.camera ? c : null;
  $('i-source').value = c ? label(c) : '';
  message('');
  stale();
  able();
  if (c && $('i-dest').value) $('i-form').requestSubmit();
}
function able() {
  const from = $('i-source').value;
  $('i-read').disabled = busy || !from;
  for (const b of $('i-cards').querySelectorAll('.choice')) { b.disabled = busy; b.setAttribute('aria-pressed', b.value === from); }
}
const message = (t, isError) => { $('i-message').textContent = t; $('i-message').className = isError ? 'warn' : ''; };
const action = (fn) => async (e) => { e?.preventDefault(); try { await fn(); } catch (err) { message(err.message, true); } };

// Lo conectado, tal como está dibujado. Con la ventana abierta se mira cada poco: no hay que pedirlo.
let drawn = null;
async function findCards() {
  const cards = await api('/api/cards').catch(() => []), now = JSON.stringify(cards);
  notice(cards);
  if (now === drawn) return cards;
  drawn = now;
  $('i-cards').replaceChildren(...cards.map((c) => {
    const b = el('button', 'choice');
    Object.assign(b, { type: 'button', value: label(c), onclick: () => choose(c) });
    b.append(icon(c.camera ? 'camera' : 'card'), el('strong', '', c.camera ? c.name : c.name || c.path), el('span', '', c.camera ? tr('Por cable') : [c.name && c.path, size(c.size)].filter(Boolean).join(' · ')));
    return b;
  }));
  if (!cards.length) {
    const none = el('div', 'nothing');
    none.append(icon('camera'), el('strong', '', tr('Conecta la cámara o una tarjeta')), el('span', '', tr('La cámara, encendida y en modo USB CARD READER.')));
    $('i-cards').append(none);
  }
  able();
  return cards;
}
/** Con una sola tarjeta o cámara y nada a medias, no hay nada que preguntar. */
async function lookAround() {
  const before = drawn, cards = await findCards();
  if (cards.length === 1 && before !== drawn && idle && !busy && $('importer').open && $('i-from').hidden && localStorage.getItem('import-dest')) choose(cards[0]);
}

// En la cabecera, un atajo para importar de lo conectado y, con la ventana cerrada, cómo va.
let busy = false, idle = true, unseen = false;
function notice(cards) {
  if (busy || unseen) return;
  $('import-now').hidden = !cards.length;
  $('import-now').textContent = cards.length === 1 ? tr`Importar de ${cards[0].camera ? cards[0].name : cards[0].path}` : tr('Importar');
}
function progress(s) {
  if (s.phase === 'copying') $('import-now').textContent = tr`Importando ${Math.floor(100 * s.bytes / (s.totalBytes || 1))} %`;
  else if (unseen) $('import-now').textContent = s.phase === 'failed' || s.pending ? tr('Revisa la importación') : plural(s.shots.length, tr('foto importada'), tr('fotos importadas'));
  else return;
  $('import-now').hidden = false;
}
async function watch() {
  // En Cámara no se mira, ni mientras se busca o se copia: podría estorbar a quien está hablando con ella.
  if (document.hidden || polling || busy) return;
  if ($('importer').open) { if (idle) await lookAround(); else if ($('i-days').hidden) await findCards(); return; }
  if (document.body.dataset.tab === 'camera' || document.querySelector('dialog[open]')) return;
  notice(await api('/api/cards').catch(() => []));
}

function drawDays(s) {
  const rows = s.days.map((d) => {
    const label = el('label', 'day');
    const box = Object.assign(el('input'), { type: 'checkbox', value: d.day, checked: d.fresh > 0, disabled: !d.fresh });
    Object.assign(box.dataset, { fresh: d.fresh, bytes: d.bytes, again: d.again, againBytes: d.againBytes, gone: d.gone, goneBytes: d.goneBytes });
    label.append(box, el('span', '', date(d.day)), el('span', '', d.fresh ? `${plural(d.fresh, tr('nueva'), tr('nuevas'))}, ${size(d.bytes)}` : tr('Nada nuevo')), el('span', 'dim', [d.pairs && tr`${d.pairs} completan una que ya tienes`, d.gone && tr`${d.gone} quizá descartadas`, d.known && tr`${d.known} ya importadas`, d.again && tr`${d.again} no están en este destino`].filter(Boolean).join(', ')));
    return label;
  });
  $('i-days').replaceChildren(...(rows.length ? rows : [el('p', 'dim', tr('No hay fotos RAF ni JPEG.'))]));
  const others = Object.entries(s.others).map(([k, n]) => `${n} ${k}`).join(', ');
  const sum = (k) => s.days.reduce((n, d) => n + d[k], 0);
  const again = sum('again'), gone = sum('gone');
  $('i-gone').checked = false;
  $('i-left').hidden = !gone;
  $('i-left').querySelector('span').textContent = tr`Traer también ${plural(gone, tr('foto que no está'), tr('fotos que no están'))} en su carpeta, quizá a propósito (${size(sum('goneBytes'))})`;
  $('i-again').checked = false;
  $('i-more').hidden = !again;
  $('i-more').querySelector('span').textContent = tr`Traer también ${plural(again, tr('foto que ya importaste y falta'), tr('fotos que ya importaste y faltan'))} en este destino (${size(sum('againBytes'))})`;
  const nothing = !rows.length || sum('fresh') ? '' : gone ? tr('No hay fotos nuevas. Si quieres las que faltan en sus carpetas, marca la casilla.') : again ? tr('No hay fotos nuevas: ya importaste todas. Si las quieres también aquí, marca la casilla.') : tr('No hay nada que importar: todas las fotos están ya en el destino.');
  warning = others ? tr`Ojo: no se copian otros archivos de la tarjeta (${others}). Guárdalos aparte antes de formatearla.` : '';
  const found = rows.length ? tr`He encontrado ${s.found.raf.toLocaleString(locale)} RAF y ${s.found.jpg.toLocaleString(locale)} JPG.` : '';
  message([found, nothing, warning].filter(Boolean).join(' '), !!warning);
  count();
}

function count() {
  const again = $('i-again').checked, gone = $('i-gone').checked;
  const on = [...$('i-days').querySelectorAll('input:checked')];
  const sum = (a, b, c) => on.reduce((n, x) => n + Number(x.dataset[a]) + (again ? Number(x.dataset[b]) : 0) + (gone ? Number(x.dataset[c]) : 0), 0);
  const photos = sum('fresh', 'again', 'gone');
  $('i-start').disabled = !photos;
  $('i-start').textContent = photos ? tr`Importar ${plural(photos, tr('foto'), tr('fotos'))} (${size(sum('bytes', 'againBytes', 'goneBytes'))})` : tr('Importar');
}

function draw(s) {
  const was = busy;
  busy = s.phase === 'reading' || s.phase === 'copying'; idle = s.phase === 'idle';
  if (was && !busy && !$('importer').open) unseen = s.phase === 'failed' || s.phase === 'done';
  progress(s);
  $('i-read').hidden = s.phase === 'ready' || busy;
  // Al copiar, los campos dicen adónde va: no se pueden cambiar.
  for (const x of $('i-form').querySelectorAll('input, [data-pick]')) x.disabled = s.phase === 'copying';
  $('i-other').hidden = busy || !$('i-from').hidden;
  able();
  $('i-days').hidden = $('i-start').hidden = s.phase !== 'ready';
  if (s.phase !== 'ready') $('i-more').hidden = $('i-left').hidden = true;
  $('i-see').hidden = s.phase !== 'done' || !s.copied;
  $('i-cancel').hidden = $('i-progress').hidden = !busy;
  if (s.phase === 'reading') { $('i-progress').max = s.total || 1; $('i-progress').value = s.done; message(s.total ? tr`Leyendo fechas: ${s.done} de ${s.total}` : tr`Buscando fotos: ${s.done}`); }
  if (s.phase === 'copying') { $('i-progress').max = s.totalBytes; $('i-progress').value = s.bytes; 
    const at = Date.now();
    pace = [...pace.filter((x) => at - x.at < SPAN && x.bytes <= s.bytes), { at, bytes: s.bytes }];
    message([tr`Copiando y verificando: ${s.done} de ${s.total} archivos, ${size(s.bytes)} de ${size(s.totalBytes)}`, remaining(pace, s.totalBytes)].filter(Boolean).join('. '));
  } else pace = [];
  if (s.phase === 'ready') { drawDays(s); if (moved()) outdated(); }
  if (s.phase === 'failed') message(s.error, true);
  if (s.phase === 'done') {
    const lines = [`${plural(s.copied, tr('archivo copiado y verificado'), tr('archivos copiados y verificados'))}.`];
    if (s.left) lines.push(tr`Quedan ${plural(s.left, tr('foto nueva'), tr('fotos nuevas'))} de otros días sin importar.`);
    else if (!s.pending) lines.push(tr('No quedan fotos nuevas por importar.'));
    if (s.pending) lines.push(tr`${s.cancelled ? tr('Cancelado. ') : s.aborted ? tr('Detenido por errores seguidos. ') : ''}Quedan ${s.pending} sin copiar: vuelve a buscar fotos para continuar.`);
    if (s.errors.length) lines.push(tr`Errores: ${s.errors.slice(0, 5).join('; ')}`);
    // Antes de formatear importa tanto como al empezar.
    if (warning) lines.push(warning);
    message(lines.join(' '), s.pending > 0 || !!warning);
    shots = s.shots;
    $('i-see').textContent = tr`Ver ${plural(shots.length, tr('foto'), tr('fotos'))}`;
  }
}

/** Sigue lo que esté haciendo el motor. Verdadero si había algo en marcha. */
async function poll() {
  if (polling) return true;
  polling = true;
  let ran = false;
  try {
    let s, worked = false;
    do {
      s = await api('/api/import');
      draw(s);
      if (s.phase === 'copying') worked = true;
      if (s.phase === 'reading' || s.phase === 'copying') { ran = true; await new Promise((r) => setTimeout(r, 400)); } else break;
    } while (true);
    if (s.phase === 'done' && s.copied && worked) await onDone($('i-dest').value);
    return ran;
  } finally { polling = false; }
}

export function setupImport(options) {
  ({ api, onDone } = options);
  $('i-see').onclick = () => options.onSee(shots);
  const open = action(async () => {
    if ($('importer').open) return;
    $('importer').showModal();
    if (busy) return; // ya se ve cómo va
    const news = unseen;
    unseen = false;
    if (!news) {
      $('i-dest').value = localStorage.getItem('import-dest') ?? $('path').value;
      $('i-backup').value = localStorage.getItem('import-backup') ?? '';
      $('i-twice').open = !!$('i-backup').value;
      $('i-source').value = ''; camera = null;
      $('i-from').hidden = true; $('i-other').hidden = false;
      message('');
    }
    if (await poll() || news) return;
    draw({ phase: 'idle' }); // lo que quedó de otra vez no cuenta
    drawn = null;
    await lookAround();
  });
  $('i-close').onclick = () => $('importer').close();
  $('i-other').onclick = () => {
    choose(null);
    $('i-from').hidden = false; $('i-other').hidden = true;
    const pick = $('i-from').querySelector('[data-pick]');
    if (pick.hidden) $('i-source').focus(); else pick.click();
  };
  $('i-form').onsubmit = action(async () => {
    asked = FIELDS.map((id) => $(id).value);
    localStorage.setItem('import-dest', $('i-dest').value);
    localStorage.setItem('import-backup', $('i-backup').value);
    message('');
    $('i-days').hidden = $('i-start').hidden = $('i-more').hidden = $('i-left').hidden = true;
    await api('/api/import/read', { source: camera && $('i-source').value === label(camera) ? camera.path : $('i-source').value, dest: $('i-dest').value, backup: $('i-backup').value });
    await poll();
  });
  $('i-start').onclick = action(async () => {
    await api('/api/import/start', { days: [...$('i-days').querySelectorAll('input:checked')].map((b) => b.value), again: $('i-again').checked, gone: $('i-gone').checked });
    await poll();
  });
  $('i-cancel').onclick = action(() => api('/api/import/cancel', {}));
  $('i-days').onchange = count;
  // Los días sin nada nuevo se activan y se marcan con estas casillas.
  $('i-again').onchange = $('i-gone').onchange = () => {
    for (const b of $('i-days').querySelectorAll('input')) {
      const on = ($('i-again').checked && Number(b.dataset.again) > 0) || ($('i-gone').checked && Number(b.dataset.gone) > 0);
      if (Number(b.dataset.fresh) || b.disabled === !on) continue;
      b.disabled = !on;
      b.checked = on;
    }
    count();
  };
  $('i-form').addEventListener('input', () => { stale(); able(); });
  const again = async () => { await watch(); setTimeout(again, $('importer').open ? 2000 : 5000); };
  again();
  return { open };
}
