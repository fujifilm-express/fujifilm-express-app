// Revelar una foto en la cámara, por USB, con otra simulación u otra receta. El color lo pone la cámara; aquí se elige y se compara.
import { tr } from './i18n.js';
import { FIELDS, isMono } from './options.js';

const $ = (id) => document.getElementById(id);
const SIMS = FIELDS.find((f) => f.key === 'simulation').options.map(([v]) => v);

/** `folder()` es la carpeta de exportación y `saved` se llama con cada JPEG guardado. */
export function setupDarkroom({ api, state, src, folder, saved }) {
  let photo = null, shot = null, busy = false, chosen = null, next = null;
  let looks = new Map(); // lo ya revelado, para volver a ello sin esperar
  const key = (b) => JSON.stringify(b);
  const say = (text, warn = '') => { $('dk-status').textContent = text; $('dk-note').textContent = warn; };
  const original = () => src(photo, 'full');

  function draw() {
    const done = chosen && looks.get(key(chosen)), before = $('dk-before').getAttribute('aria-pressed') === 'true';
    $('dk-image').src = done && !before ? done.url : original();
    $('dk-stage').classList.toggle('loading', busy);
    $('dk-tag').textContent = done && !before ? done.title : shot ? tr`Original: ${shot.simulation}` : tr('Original');
    $('dk-choose').hidden = !shot;
    $('dk-start').hidden = !!shot;
    $('dk-before').disabled = !done;
    $('dk-save').disabled = busy || !done;
    $('dk-retry').disabled = busy;
    for (const b of $('dk-sims').querySelectorAll('button')) b.setAttribute('aria-pressed', String(chosen?.simulation === b.value));
    if (!chosen?.settings) $('dk-recipe').value = '';
  }
  const forget = () => { for (const l of looks.values()) URL.revokeObjectURL(l.url); looks = new Map(); };
  /** Tras un fallo: si la app ha soltado la cámara, hay que volver a enviar la foto. */
  const fail = async (e) => {
    say('', e.message);
    const { report, loaded } = await api('/api/darkroom/report').catch(() => ({ report: '', loaded: false }));
    if (!loaded) shot = null;
    $('dk-report').hidden = !report || !!shot;
    $('dk-report').onclick = async () => { await navigator.clipboard.writeText(report); $('dk-status').textContent = tr('Informe copiado'); };
  };

  async function send() {
    const mine = photo;
    busy = true; shot = null;
    $('dk-report').hidden = true;
    say(tr('Enviando el RAF a la cámara…'));
    draw();
    try {
      const { settings } = await api('/api/darkroom/load', { id: mine.id });
      if (photo !== mine) return;
      shot = settings;
      say(tr('Elige una simulación'));
    } catch (e) {
      if (photo !== mine) return;
      await fail(e);
    } finally { if (photo === mine) { busy = false; draw(); } }
  }

  /** Revela con lo elegido. Si se elige otra cosa mientras tanto, se hace después solo la última. */
  async function show(choice, title) {
    chosen = choice;
    $('dk-before').setAttribute('aria-pressed', 'false');
    next = { choice, title };
    if (busy) return draw();
    const mine = photo;
    while (next && photo === mine) {
      const job = next;
      next = null;
      const known = looks.get(key(job.choice));
      if (known) { say('', known.notes); continue; }
      busy = true;
      say(tr`Revelando en ${job.title}…`);
      draw();
      try {
        const { notes } = await api('/api/darkroom/render', { id: mine.id, ...job.choice });
        const url = URL.createObjectURL(await (await fetch('/darkroom')).blob());
        if (photo !== mine) { URL.revokeObjectURL(url); break; }
        looks.set(key(job.choice), { url, title: job.title, notes: sentence(notes) });
        say('', sentence(notes));
      } catch (e) {
        if (photo !== mine) break;
        next = null; chosen = null;
        await fail(e);
      }
    }
    if (photo === mine) { busy = false; draw(); }
  }
  const sentence = (notes) => { const s = notes.join('; '); return s && `${s[0].toUpperCase()}${s.slice(1)}.`; };

  $('dk-sims').append(...[false, true].map((mono) => {
    const box = Object.assign(document.createElement('div'), { className: 'sims' });
    box.append(...SIMS.filter((s) => isMono(s) === mono).map((s) => Object.assign(document.createElement('button'), {
      type: 'button', className: 'compact', value: s, textContent: s.replace(tr('Eterna Bleach'), tr('Bleach')), onclick: () => show({ simulation: s }, s),
    })));
    return box;
  }));
  $('dk-recipe').onchange = () => {
    const r = state.recipes.find((x) => x.id === $('dk-recipe').value);
    if (r) show({ settings: r.settings }, r.name);
  };
  $('dk-before').onclick = () => { $('dk-before').setAttribute('aria-pressed', String($('dk-before').getAttribute('aria-pressed') !== 'true')); draw(); };
  $('dk-retry').onclick = send;
  $('dk-form').onsubmit = async (e) => {
    e.preventDefault();
    const mine = photo, dest = $('dk-dest').value;
    if (busy || !chosen) return;
    busy = true;
    say(tr('Revelando a tamaño completo…'));
    draw();
    try {
      const r = await api('/api/darkroom/save', { id: mine.id, ...chosen, dest, root: state.root });
      localStorage.setItem('export-dest', dest);
      if (photo === mine) say(tr`Guardada: ${r.saved}`, sentence(r.notes));
      saved();
    } catch (x) { if (photo === mine) await fail(x); }
    if (photo === mine) { busy = false; draw(); }
  };
  $('dk-close').onclick = () => $('darkroom').close();
  $('darkroom').onclose = () => {
    photo = next = null;
    forget();
    $('dk-image').removeAttribute('src');
    api('/api/darkroom/close', {}).catch(() => {}); // suelta la cámara
  };

  return {
    open(p) {
      photo = p; shot = chosen = next = null; busy = false;
      forget();
      $('dk-name').textContent = p.name;
      $('dk-dest').value = folder();
      $('dk-before').setAttribute('aria-pressed', 'false');
      const known = state.recipes.filter((r) => r.settings).sort((a, b) => a.name.localeCompare(b.name));
      $('dk-recipe').replaceChildren(new Option(tr('Elegir…'), ''), ...known.map((r) => new Option(r.name, r.id)));
      $('darkroom').showModal();
      return send();
    },
  };
}
