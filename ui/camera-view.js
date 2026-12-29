// Lee C1–C7 de la cámara, las compara con el planificador y escribe las elegidas.
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const names = (slots) => slots.map((n) => `C${n}`).join(', ');

export function setupCamera({ api }) {
  let first = true, busy = false;
  const buttons = () => [$('k-read'), $('k-close'), $('k-write'), $('k-restore')];
  const chosen = () => [...$('k-table').querySelectorAll('input:checked')].map((i) => Number(i.value));

  const refresh = () => {
    const slots = chosen();
    $('k-write').disabled = busy || !slots.length;
    $('k-write').textContent = slots.length ? `Escribir ${names(slots)}` : 'Escribir';
  };
  // Mientras se habla con la cámara no se puede cerrar ni empezar otra cosa.
  const working = async (text, fn) => {
    if (busy) return;
    busy = true;
    for (const b of buttons()) b.disabled = true;
    $('k-table').inert = true;
    $('k-status').textContent = text;
    $('k-note').textContent = '';
    try { await fn(); } catch (e) { $('k-status').textContent = ''; $('k-note').textContent = e.message; }
    busy = false;
    for (const b of buttons()) b.disabled = false;
    $('k-table').inert = false;
    $('k-restore').disabled = !$('k-backup').value;
    refresh();
  };

  function draw(c) {
    first = c.first;
    $('k-title').textContent = `Pasar recetas a la ${c.model} (firmware ${c.firmware})`;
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
      now.append(el('span', 'name', s.settings ? `${s.settings.simulation} · ${s.settings.dynamicRange} · ${s.settings.whiteBalance}` : 'Con ajustes que la app no reconoce'));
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
    $('k-form').hidden = false;
    if (c.refusal) $('k-note').textContent = `${c.refusal}.`;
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
    $('k-status').textContent = first ? 'La primera vez se escribe una sola posición. Empieza por una que no uses, como C7' : '';
  });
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
      $('k-form').hidden = true;
      $('k-title').textContent = 'Pasar recetas a la cámara';
      $('k-status').textContent = $('k-note').textContent = '';
      await backups();
      $('k-restore').disabled = !$('k-backup').value;
      $('camera').showModal();
    },
  };
}
