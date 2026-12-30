// Aviso de versión nueva y su instalación. Solo existe en la app de escritorio.
import { tr } from './i18n.js';
const $ = (id) => document.getElementById(id);
const AUTO = 'checkUpdates';
let api, about, ready, latest;

const say = (t) => { $('u-message').textContent = t; };

function show({ latest: version, newer }) {
  latest = newer ? version : null;
  $('update').textContent = newer ? tr`Actualizar a la ${version}` : about.version;
  $('update').classList.toggle('new', newer);
  $('u-install').hidden = !newer || !about.installed;
  $('u-install').textContent = tr`Instalar la ${version} y reiniciar`;
  $('u-manual').hidden = !newer || about.installed;
  $('u-page').textContent = `https://github.com/fujifilm-express/fujifilm-express-app/releases/tag/v${version}`;
  say(newer ? tr`Hay una versión nueva: ${version}.` : tr('Tienes la última versión.'));
}
async function check() {
  $('u-check').disabled = true;
  say(tr('Buscando…'));
  try { show(await api('/api/update')); } catch (e) { say(e.message); } finally { $('u-check').disabled = false; }
}
async function install() {
  if (!await ready()) return;
  for (const id of ['u-install', 'u-check']) $(id).disabled = true;
  say(tr('Descargando y comprobando la firma…'));
  try {
    await api('/api/update/install', { version: latest });
    say(tr('Instalando. La app se cierra y se vuelve a abrir sola.'));
  } catch (e) {
    say(e.message);
    for (const id of ['u-install', 'u-check']) $(id).disabled = false;
  }
}

export function setupUpdate(options) {
  ({ api, about, ready } = options);
  $('update').hidden = false;
  $('update').textContent = $('u-version').textContent = about.version;
  $('update').onclick = () => $('updater').showModal();
  $('u-close').onclick = () => $('updater').close();
  $('u-check').onclick = check;
  $('u-install').onclick = install;
  $('u-copy').onclick = async () => { await navigator.clipboard.writeText($('u-page').textContent); say(tr('Copiada')); };
  $('u-auto').checked = localStorage.getItem(AUTO) !== 'no';
  $('u-auto').onchange = (e) => localStorage.setItem(AUTO, e.target.checked ? 'yes' : 'no');
  if ($('u-auto').checked) check(); // en segundo plano; si falla, solo se ve al abrir la ventana
}
