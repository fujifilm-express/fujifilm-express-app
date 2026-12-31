// Lee C1–C7 de la cámara, trae sus recetas a la biblioteca y escribe en ella las de la tabla (planner-view.js).
import { $, el } from './dom.js';
import { sure } from './ask.js';
import { tr } from './i18n.js';
import { settingRows, signed } from './recipe-view.js';
import { sameRecipe } from './recipe-groups.js';
const names = (slots) => slots.map((n) => `C${n}`).join(', ');

/** `changed` se llama cuando la biblioteca o la tabla cambian. */
export function setupCamera({ api, changed }) {
  let first = true, busy = false, seen = null;
  const buttons = () => [$('k-read'), $('k-write'), $('k-restore'), $('k-take')];
  const away = (inert) => { document.querySelector('header').inert = $('cam-nav').inert = $('p-table').inert = $('p-fill').inert = inert; };
  const chosen = () => [...$('k-table').querySelectorAll('input:checked')].map((i) => Number(i.value));

  const refresh = () => {
    const slots = chosen();
    $('k-write').disabled = busy || !slots.length;
    $('k-write').textContent = slots.length ? tr`Escribir ${names(slots)}` : tr('Escribir');
  };
  const wanted = () => [...$('k-in').querySelectorAll('input[type=checkbox]:checked')].map((i) => Number(i.value));
  const refreshTake = () => {
    const slots = wanted();
    $('k-take').disabled = busy || !slots.length;
    $('k-take').textContent = slots.length ? tr`Traer ${names(slots)}` : tr('Traer');
  };
  // Mientras se habla con la cámara no se puede cambiar de sección ni empezar otra cosa.
  const working = async (text, fn) => {
    if (busy) return;
    busy = true;
    away(true);
    for (const b of buttons()) b.disabled = true;
    $('k-table').inert = $('k-in').inert = true;
    $('k-status').textContent = text;
    $('k-note').textContent = '';
    try { await fn(); } catch (e) { $('k-status').textContent = ''; $('k-note').textContent = e.message; }
    busy = false;
    away(false);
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
    head.append(...['', tr('En la cámara'), tr('Nombre en la app'), ''].map((t) => el('th', '', t)));
    for (const s of seen.slots) {
      const tableRow = el('tr'), pick = el('td'), label = el('label', 'check', `C${s.slot}`), now = el('td', '', s.name || tr('Sin nombre')), called = el('td'), state = el('td');
      const box = Object.assign(el('input'), { type: 'checkbox', value: s.slot, disabled: !s.settings || (!!s.known && !plan), onchange: refreshTake });
      box.checked = !box.disabled && (seen.fresh ? true : ticked.has(s.slot));
      label.prepend(box);
      pick.append(label);
      now.append(el('span', 'name', s.settings ? summary(s.settings) : tr('Vacía o con ajustes que la app no reconoce')));
      if (s.settings) now.title = settingRows(s.settings).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join('\n');
      if (!s.settings) state.textContent = tr('No se puede traer');
      else if (s.known) { called.textContent = s.known; state.textContent = tr('Ya la tienes'); } else {
        const input = Object.assign(el('input', 'title'), { value: typed.get(s.slot) ?? s.title, maxLength: 80 });
        input.dataset.slot = s.slot;
        input.setAttribute('aria-label', tr`Nombre para C${s.slot}`);
        input.oninput = () => { state.textContent = seen.names.some((n) => sameRecipe({ name: n }, { name: input.value })) ? tr('Nueva versión de una que ya tienes') : tr('Nueva'); };
        input.oninput();
        called.append(input);
      }
      tableRow.append(pick, now, called, state);
      body.append(tableRow);
    }
    seen.fresh = false;
    thead.append(head);
    $('k-in').replaceChildren(thead, body);
    refreshTake();
  }
  /** `fresh`: recién leída. Si no, se conserva lo que ya estaba marcado. */
  function draw(c, fresh) {
    const before = fresh ? [] : chosen();
    first = c.first;
    seen = { ...c, fresh };
    drawIn();
    $('k-title').textContent = tr`Recetas de la ${c.model} (firmware ${c.firmware})`;
    const head = el('tr');
    head.append(...['', tr('En la cámara'), tr('En la tabla'), ''].map((t) => el('th', '', t)));
    const body = el('tbody');
    for (const s of c.slots) {
      const tableRow = el('tr'), pick = el('td'), p = s.plan;
      const input = Object.assign(el('input'), { type: 'checkbox', value: s.slot, disabled: !p || p.same || !!p.reason || !!c.refusal });
      input.checked = !input.disabled && before.includes(s.slot);
      const label = el('label', 'check', `C${s.slot}`);
      label.prepend(input);
      pick.append(label);
      input.onchange = () => {
        if (first && input.checked) for (const o of $('k-table').querySelectorAll('input')) if (o !== input) o.checked = false;
        refresh();
      };
      const now = el('td', '', s.name || tr('Sin nombre'));
      now.append(el('span', 'name', s.settings ? summary(s.settings) : tr('Con ajustes que la app no reconoce')));
      const plan = el('td', '', p?.recipe ?? tr('Vacía'));
      if (p) plan.append(el('span', 'name', tr`En la cámara: «${p.name}»`));
      const why = !p ? '' : p.same ? tr('Ya está igual') : p.reason ? tr`No se puede: ${p.reason}`
        : s.risky ? tr('Lo que hay ahora usa rango dinámico automático, prioridad o tinte: puede que no se pueda restaurar') : tr('Distinta');
      tableRow.append(pick, now, plan, el('td', p && !p.same && (p.reason || s.risky) ? 'warn' : '', why));
      body.append(tableRow);
    }
    const thead = el('thead');
    thead.append(head);
    $('k-table').replaceChildren(thead, body);
    $('k-found').hidden = false;
    $('k-how').hidden = true;
    $('k-read').classList.remove('main'); // la acción principal pasa a ser traer o escribir
    $('k-first').hidden = !first;
    refresh();
    $('k-refusal').textContent = c.refusal ? `${c.refusal}.` : '';
  }
  const read = async () => {
    const timer = setInterval(async () => {
      const { slot } = await api('/api/camera/progress').catch(() => ({ slot: 0 }));
      if (slot && busy) $('k-status').textContent = tr`Leyendo C${slot} de 7…`;
    }, 700);
    hide(); // si falla, lo leído antes ya no vale
    try { draw(await api('/api/camera'), true); } finally { clearInterval(timer); }
  };
  /** Vuelve a comparar lo último leído con la tabla, sin hablar con la cámara. */
  const sync = async () => {
    if (busy) return;
    const c = await api('/api/camera/seen').catch(() => null);
    if (c) draw(c, false); else hide();
  };
  function hide() { $('k-found').hidden = true; $('k-how').hidden = false; $('k-read').classList.add('main'); }
  const backups = async () => {
    const list = await api('/api/camera/backups');
    $('k-backup').replaceChildren(...list.map((n) => new Option(n.replace('.json', ''), n)));
    $('k-old').hidden = !list.length;
  };
  // Lo que ha pasado se enseña aunque después no se pueda releer la cámara.
  const finish = async (r, done) => {
    let problem = r.problem ?? '';
    try { await backups(); await read(); } catch (e) { problem = [problem, tr`No he podido volver a leer la cámara: ${e.message}`].filter(Boolean).join(' '); }
    $('k-status').textContent = r.written.length ? done(names(r.written)) : r.problem ? '' : tr('La cámara ya estaba como en esa copia');
    if (problem) $('k-note').textContent = problem;
  };

  $('k-read').onclick = () => working(tr('Leyendo C1–C7…'), async () => {
    await read();
    $('k-status').textContent = tr('Leída. En la cámara no ha cambiado nada');
    $('k-title').scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
  $('k-plan').onchange = drawIn;
  $('k-take-form').onsubmit = (e) => {
    e.preventDefault();
    const slots = wanted(), plan = $('k-plan').checked;
    if (!slots.length) return;
    const title = (n) => $('k-in').querySelector(`input[data-slot="${n}"]`)?.value;
    const recipes = seen.slots.filter((s) => slots.includes(s.slot)).map((s) => ({ slot: s.slot, name: title(s.slot) ?? s.known, settings: s.settings }));
    working(tr('Guardando…'), async () => {
      const r = await api('/api/camera/take', { recipes, plan });
      const done = [r.saved.length && `${names(r.saved)}: ${r.saved.length === 1 ? tr('receta guardada') : tr('recetas guardadas')}`, plan && tr('Tabla al día')].filter(Boolean).join('. ');
      const twice = r.repeated.length ? tr`${names(r.repeated)} repite una receta que ya está en otra posición: esa posición de la tabla se queda como estaba.` : '';
      await changed();
      const now = await api('/api/camera/seen');
      if (now) draw(now, false); else hide();
      $('k-status').textContent = done;
      $('k-note').textContent = twice;
    });
  };
  $('k-form').onsubmit = async (e) => {
    e.preventDefault();
    const slots = chosen();
    if (!slots.length || !await sure(tr`¿Sustituir ${names(slots)} en la cámara?`, tr('Escribir'), tr('Antes se guarda una copia. No desconectes la cámara mientras escribe.'))) return;
    working(tr`Escribiendo ${names(slots)}. No desconectes la cámara…`, async () => {
      await finish(await api('/api/camera/write', { slots }), (n) => tr`${n}: escrito y comprobado. Mira en la cámara que los ajustes son los tuyos`);
    });
  };
  $('k-restore').onclick = async () => {
    const backup = $('k-backup').value;
    if (!backup || !await sure(tr`¿Volver a la copia ${backup.replace('.json', '')}?`, tr('Restaurar'), tr('C1–C7 quedarán en la cámara como entonces.'))) return;
    working(tr('Restaurando. No desconectes la cámara…'), async () => {
      await finish(await api('/api/camera/restore', { backup }), (n) => tr`${n}: restaurado y comprobado`);
    });
  };

  return {
    sync,
    async open() {
      $('k-status').textContent = $('k-note').textContent = '';
      await backups();
      $('k-restore').disabled = !$('k-backup').value;
    },
  };
}
