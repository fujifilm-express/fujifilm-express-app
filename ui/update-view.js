// Aviso de versión nueva y su instalación. Solo existe en la app de escritorio.
const $ = (id) => document.getElementById(id);
const AUTO = 'checkUpdates';
let api, about, latest;

const say = (t) => { $('u-message').textContent = t; };

function show({ latest: version, newer }) {
  latest = newer ? version : null;
  $('update').textContent = newer ? `Actualizar a la ${version}` : about.version;
  $('update').classList.toggle('new', newer);
  $('u-install').hidden = !newer || !about.installed;
  $('u-install').textContent = `Instalar la ${version} y reiniciar`;
  $('u-manual').hidden = !newer || about.installed;
  $('u-page').textContent = `https://github.com/fujifilm-express/fujifilm-express-app/releases/tag/v${version}`;
  say(newer ? `Hay una versión nueva: ${version}.` : 'Tienes la última versión.');
}
async function check() {
  $('u-check').disabled = true;
  say('Buscando…');
  try { show(await api('/api/update')); } catch (e) { say(e.message); } finally { $('u-check').disabled = false; }
}
async function install() {
  for (const id of ['u-install', 'u-check']) $(id).disabled = true;
  say('Descargando y comprobando la firma…');
  try {
    await api('/api/update/install', { version: latest });
    say('Instalando. La app se cierra y se vuelve a abrir sola.');
  } catch (e) {
    say(e.message);
    for (const id of ['u-install', 'u-check']) $(id).disabled = false;
  }
}

export function setupUpdate(options) {
  ({ api, about } = options);
  $('update').hidden = false;
  $('update').textContent = $('u-version').textContent = about.version;
  $('update').onclick = () => $('updater').showModal();
  $('u-close').onclick = () => $('updater').close();
  $('u-check').onclick = check;
  $('u-install').onclick = install;
  $('u-copy').onclick = async () => { await navigator.clipboard.writeText($('u-page').textContent); say('Copiada'); };
  $('u-auto').checked = localStorage.getItem(AUTO) !== 'no';
  $('u-auto').onchange = (e) => localStorage.setItem(AUTO, e.target.checked ? 'yes' : 'no');
  if ($('u-auto').checked) check(); // en segundo plano; si falla, solo se ve al abrir la ventana
}
