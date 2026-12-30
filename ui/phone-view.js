// Ventana del ordenador para activar el acceso desde el móvil y emparejar dispositivos.
import { locale, tr } from './i18n.js';
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
let api, timer;
const message = (t) => { $('m-message').textContent = t; };
const action = (fn) => async () => { message(''); try { await fn(); } catch (e) { message(e.message); } };

function draw(s) {
  $('m-toggle').textContent = s.on ? tr('Desactivar') : tr('Activar acceso');
  $('m-toggle').dataset.on = s.on;
  $('m-on').hidden = !s.on;
  $('m-code').textContent = s.code ? `${s.code.value.slice(0, 3)} ${s.code.value.slice(3)}` : '';
  $('m-code-note').textContent = s.code ? tr('Vale 5 minutos y para un solo móvil.') : '';
  $('m-devices').replaceChildren(...s.devices.map((d) => {
    const row = el('li', '', tr`${d.name} · último uso: ${new Date(d.seen).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })} `);
    const b = el('button', '', tr('Olvidar'));
    b.onclick = action(async () => draw(await api('/api/mobile/forget', { id: d.id })));
    row.append(b);
    return row;
  }));
  $('m-paired').hidden = !s.devices.length;
}

async function network() {
  $('m-url').textContent = tr('Buscando la dirección…');
  const n = await api('/api/mobile/network');
  $('m-url').textContent = n.url ?? tr('No encuentro la dirección de este ordenador en la red');
}

export function setupPhone(options) {
  ({ api } = options);
  $('phone').onclick = action(async () => {
    $('mobile').showModal();
    const s = await api('/api/mobile');
    draw(s);
    clearInterval(timer);
    timer = setInterval(async () => { try { draw(await api('/api/mobile')); } catch { /* la app se está cerrando */ } }, 3000);
    if (s.on) await network();
  });
  $('mobile').onclose = () => clearInterval(timer);
  $('m-close').onclick = () => $('mobile').close();
  $('m-toggle').onclick = action(async () => {
    const on = $('m-toggle').dataset.on !== 'true';
    draw(await api('/api/mobile/power', { on }));
    if (on) await network();
  });
  $('m-new').onclick = action(async () => draw(await api('/api/mobile/code', {})));
}
