// La barra de la ventana es de la app: la cabecera la mueve y aquí están sus tres botones. En un navegador no hay nada que hacer.
import { make } from './dom.js';
import { tr } from './i18n.js';
import { iconButton, icon } from './icons.js';

export const askWindow = async (what) => {
  const r = await fetch('/window', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(what) });
  return r.ok ? r.json() : null;
};
const ask = askWindow, start = await ask('state').catch(() => null);
// En macOS los botones son los del sistema, a la izquierda, y basta con dejarles sitio.
const mac = start?.system === 'macos';
if (start) {
  const bar = make('div', { id: 'window' }), root = document.documentElement;
  const button = (name, label, what) => { const b = iconButton(name, label, () => ask(what)); b.tabIndex = -1; b.setAttribute('aria-label', label); return b; };
  const size = button('window-max', '', 'maximize');
  const show = ({ maximized }) => {
    const label = maximized ? tr('Restaurar') : tr('Maximizar');
    size.replaceChildren(icon(maximized ? 'window-restore' : 'window-max'));
    size.title = label; size.setAttribute('aria-label', label);
  };
  bar.append(button('minus', tr('Minimizar'), 'minimize'), size, button('close', tr('Cerrar'), 'close'));
  bar.popover = 'manual';
  root.classList.add('framed');
  root.classList.toggle('mac', mac);

  // Un diálogo bloquea todo lo que queda fuera de él: los botones se mudan al que esté encima.
  const open = [];
  const place = () => {
    if (mac) return;
    const home = open.at(-1) ?? document.body;
    if (bar.parentElement !== home) home.append(bar);
    if (!bar.matches(':popover-open')) bar.showPopover();
  };
  new MutationObserver((all) => {
    for (const d of new Set(all.map((m) => m.target))) {
      const at = open.indexOf(d);
      if (at >= 0) open.splice(at, 1);
      if (d.matches('dialog:modal')) open.push(d);
    }
    place();
  }).observe(document.body, { attributes: true, attributeFilter: ['open'], subtree: true });
  place();
  show(start);

  // Mover y, con doble clic, maximizar. En un diálogo cuenta también lo que se ve detrás de él.
  const free = (e) => {
    const strip = e.target.closest('body>header,.topbar,#splash');
    if (strip ? strip.getBoundingClientRect().top > 0 : !(e.target.matches('dialog') && e.clientY < 48)) return false;
    return !e.target.closest('button,input,select,textarea,a,label,summary,[contenteditable],[popover]');
  };
  let from = null;
  addEventListener('pointerdown', (e) => { from = e.button === 0 && free(e) ? [e.screenX, e.screenY] : null; }, true);
  addEventListener('pointermove', (e) => {
    if (!from || !(e.buttons & 1) || Math.hypot(e.screenX - from[0], e.screenY - from[1]) < 4) return;
    from = null;
    ask('drag'); // desde aquí lo mueve el sistema, con sus ajustes a los bordes
  }, true);
  addEventListener('pointerup', () => { from = null; }, true);
  addEventListener('dblclick', (e) => { if (free(e)) ask('maximize'); }, true);
  let wait;
  addEventListener('resize', () => { clearTimeout(wait); wait = setTimeout(async () => { const now = await ask('state').catch(() => null); if (now) show(now); }, 80); });
  for (const [on, away] of [['blur', true], ['focus', false]]) addEventListener(on, () => root.classList.toggle('away', away));
}
