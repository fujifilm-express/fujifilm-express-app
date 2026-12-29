// Lee C1–C7 de la cámara, trae sus recetas a la biblioteca y escribe en ella las del planificador.
import { settingRows, signed } from './recipe-view.js';
import { sameRecipe } from './recipe-groups.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const names = (slots) => slots.map((n) => `C${n}`).join(', ');

/** `changed` se llama cuando la biblioteca o el planificador cambian. */
export function setupCamera({ api, changed }) {
  let first = true, busy = false, seen = null;
  const buttons = () => [$('k-read'), $('k-close'), $('k-write'), $('k-restore'), $('k-take')];
  const chosen = () => [...$('k-table').querySelectorAll('input:checked')].map((i) => Number(i.value));

  const refresh = () => {
    const slots = chosen();
    $('k-write').disabled = busy || !slots.length;
    $('k-write').textContent = slots.length ? `Escribir ${names(slots)}` : 'Escribir';
  };
  const wanted = () => [...$('k-in').querySelectorAll('input[type=checkbox]:checked')].map((i) => Number(i.value));
  const refreshTake = () => {
    const slots = wanted();
    $('k-take').disabled = busy || !slots.length;
    $('k-take').textContent = slots.length ? `Traer ${names(slots)}` : 'Traer';
  };
  // Mientras se habla con la cámara no se puede cerrar ni empezar otra cosa.
  const working = async (text, fn) => {
    if (busy) return;
    busy = true;
    for (const b of buttons()) b.disabled = true;
    $('k-table').inert = $('k-in').inert = true;
    $('k-status').textContent = text;
    $('k-note').textContent = '';
    try { await fn(); } catch (e) { $('k-status').textContent = ''; $('k-note').textContent = e.message; }
    busy = false;
    for (const b of buttons()) b.disabled = false;
    $('k-table').inert = $('k-in').inert = false;
    $('k-restore').disabled = !$('k-backup').value;
    refresh(); refreshTake();
  };

  const summary = (s) => `${s.simulation} · ${s.dynamicRange} · ${s.whiteBalance} R${signed(s.wbRed)} B${signed(s.wbBlue)}`;
  /** Las recetas de la cámara: las que faltan en la biblioteca vienen marcadas. */
  function drawIn() {
    const plan = $('k-plan').checked, head = el('tr'), body = el('tbody'), thead = el('thead');
    const ticked = new Set(wanted()), typed = new Map([...$('k-in').querySelectorAll('input.title')].map((i) => [Number(i.dataset.slot), i.value]));
    head.append(...['', 'En la cámara', 'Nombre en la app', ''].map((t) => el('th', '', t)));
    for (const s of seen.slots) {
      const tr = el('tr'), pick = el('td'), label = el('label', '', ` C${s.slot}`), now = el('td', '', s.name || 'Sin nombre'), called = el('td'), state = el('td');
      const box = Object.assign(el('input'), { type: 'checkbox', value: s.slot, disabled: !s.settings || (!!s.known && !plan), onchange: refreshTake });
      box.checked = !box.disabled && (seen.fresh ? true : ticked.has(s.slot));
      label.prepend(box);
      pick.append(label);
      now.append(el('span', 'name', s.settings ? summary(s.settings) : 'Vacía o con ajustes que la app no reconoce'));
      if (s.settings) now.title = settingRows(s.settings).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join('\n');
      if (!s.settings) state.textContent = 'No se puede traer';
      else if (s.known) { called.textContent = s.known; state.textContent = 'Ya la tienes'; } else {
        const input = Object.assign(el('input', 'title'), { value: typed.get(s.slot) ?? s.title, maxLength: 80 });
        input.dataset.slot = s.slot;
        input.setAttribute('aria-label', `Nombre para C${s.slot}`);
        input.oninput = () => { state.textContent = seen.names.some((n) => sameRecipe({ name: n }, { name: input.value })) ? 'Nueva versión de una que ya tienes' : 'Nueva'; };
        input.oninput();
        called.append(input);
      }
      tr.append(pick, now, called, state);
      body.append(tr);
    }
    seen.fresh = false;
    thead.append(head);
    $('k-in').replaceChildren(thead, body);
    refreshTake();
  }
  function draw(c) {
    first = c.first;
    seen = { ...c, fresh: true };
    drawIn();
    $('k-title').textContent = `Recetas de la ${c.model} (firmware ${c.firmware})`;
    const head = el('tr');
    head.append(...['', 'En la cámara', 'En el planificador', ''].map((t) => el('th', '', t)));
    const body = el('tbody');
    for (const s of c.slots) {
      const tr = el('tr'), pick = el('td'), p = s.plan;
      const input = Object.assign(el('input'), { type: 'checkbox', value: s.slot, disabled: !p || p.same || !!p.reason || !!c.refusal });
      const label = el('label', '', ` C${s.slot}`);
      label.prepend(input);
      pick.append(label);
      input.onchange = () => {
        if (first && input.checked) for (const o of $('k-table').querySelectorAll('input')) if (o !== input) o.checked = false;
        refresh();
      };
      const now = el('td', '', s.name || 'Sin nombre');
      now.append(el('span', 'name', s.settings ? summary(s.settings) : 'Con ajustes que la app no reconoce'));
      const plan = el('td', '', p?.recipe ?? 'Vacía');
      if (p) plan.append(el('span', 'name', `En la cámara: «${p.name}»`));
      const why = !p ? '' : p.same ? 'Ya está igual' : p.reason ? `No se puede: ${p.reason}`
        : s.risky ? 'Lo que hay ahora usa rango dinámico automático, prioridad o tinte: puede que no se pueda restaurar' : 'Distinta';
      tr.append(pick, now, plan, el('td', p && !p.same && (p.reason || s.risky) ? 'warn' : '', why));
      body.append(tr);
    }
    const thead = el('thead');
    thead.append(head);
    $('k-table').replaceChildren(thead, body);
    $('k-found').hidden = false;
    $('k-refusal').textContent = c.refusal ? `${c.refusal}.` : '';
  }
  const read = async () => { draw(await api('/api/camera')); };
  const backups = async () => {
    const list = await api('/api/camera/backups');
    $('k-backup').replaceChildren(...list.map((n) => new Option(n.replace('.json', ''), n)));
    $('k-old').hidden = !list.length;
  };
  // Lo que ha pasado se enseña aunque después no se pueda releer la cámara.
  const finish = async (r, done) => {
    let problem = r.problem ?? '';
    try { await backups(); await read(); } catch (e) { problem = [problem, `No he podido volver a leer la cámara: ${e.message}`].filter(Boolean).join(' '); }
    $('k-status').textContent = r.written.length ? done(names(r.written)) : r.problem ? '' : 'La cámara ya estaba como en esa copia';
    if (problem) $('k-note').textContent = problem;
  };

  $('k-read').onclick = () => working('Leyendo C1–C7…', async () => {
    await read();
    $('k-status').textContent = 'Leída. En la cámara no ha cambiado nada';
    $('k-first').hidden = !first;
  });
  $('k-plan').onchange = drawIn;
  $('k-take-form').onsubmit = (e) => {
    e.preventDefault();
    const slots = wanted(), plan = $('k-plan').checked;
    if (!slots.length) return;
    const title = (n) => $('k-in').querySelector(`input[data-slot="${n}"]`)?.value;
    const recipes = seen.slots.filter((s) => slots.includes(s.slot)).map((s) => ({ slot: s.slot, name: title(s.slot) ?? s.known, settings: s.settings }));
    working('Guardando…', async () => {
      const r = await api('/api/camera/take', { recipes, plan });
      const done = [r.saved.length && `${names(r.saved)}: ${r.saved.length === 1 ? 'receta guardada' : 'recetas guardadas'}`, plan && 'Planificador al día'].filter(Boolean).join('. ');
      const twice = r.repeated.length ? `${names(r.repeated)} repite una receta que ya está en otra posición: esa posición del planificador se queda como estaba.` : '';
      await changed();
      try { await read(); } catch (x) { // ya está guardado aunque la cámara no conteste
        $('k-found').hidden = true;
        $('k-status').textContent = done;
        $('k-note').textContent = `${twice} Para seguir hay que leer la cámara otra vez: ${x.message}`.trim();
        return;
      }
      $('k-status').textContent = done;
      $('k-note').textContent = twice;
    });
  };
  $('k-form').onsubmit = (e) => {
    e.preventDefault();
    const slots = chosen();
    if (!slots.length || !confirm(`Se va a sustituir ${names(slots)} en la cámara. ¿Seguir?`)) return;
    working(`Escribiendo ${names(slots)}. No desconectes la cámara…`, async () => {
      await finish(await api('/api/camera/write', { slots }), (n) => `${n}: escrito y comprobado. Mira en la cámara que los ajustes son los tuyos`);
    });
  };
  $('k-restore').onclick = () => {
    const backup = $('k-backup').value;
    if (!backup || !confirm(`C1–C7 volverán a como estaban en la copia ${backup.replace('.json', '')}. ¿Seguir?`)) return;
    working('Restaurando. No desconectes la cámara…', async () => {
      await finish(await api('/api/camera/restore', { backup }), (n) => `${n}: restaurado y comprobado`);
    });
  };
  $('k-close').onclick = () => $('camera').close();
  $('camera').oncancel = (e) => { if (busy) e.preventDefault(); };

  return {
    async open() {
      $('k-found').hidden = true;
      $('k-title').textContent = 'Recetas de la cámara';
      $('k-status').textContent = $('k-note').textContent = '';
      await backups();
      $('k-restore').disabled = !$('k-backup').value;
      $('camera').showModal();
    },
  };
}
