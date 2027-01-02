// El menú del botón derecho sobre una foto de la Biblioteca: lo mismo que la barra de las elegidas, a mano.
import { $, button, make } from './dom.js';
import { tr } from './i18n.js';

/** Cada fila pulsa un botón de la barra de las elegidas; lo que allí no se puede usar, aquí tampoco. */
const ROWS = [
  ['sel-retouch', tr('Retocar')], ['sel-copy', tr('Copiar retoque')], ['sel-paste', tr('Pegar retoque')], ['sel-compare', tr('Comparar')],
  ['sel-mount', tr('Montar')], ['sel-export', tr('Exportar')], ['sel-trash', tr('Borrar')],
];

/** `pick` deja elegida la foto sobre la que se ha pulsado, si no lo estaba ya. */
export function setupPhotoMenu({ grid, pick }) {
  const rows = ROWS.map(([id, text]) => [button('', text, () => { menu.hidePopover(); $(id).click(); }), $(id)]);
  const menu = make('div', { className: 'menu', popover: 'auto', id: 'menu-grid' }, ...rows.map(([b]) => b));
  document.body.append(menu);
  const show = (x, y) => {
    for (const [b, like] of rows) b.disabled = like.disabled;
    menu.showPopover();
    menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
  };
  grid.addEventListener('contextmenu', (e) => {
    const card = e.target.closest('.card');
    if (!card) return;
    e.preventDefault();
    pick(card.dataset.id);
    const box = card.getBoundingClientRect(), [x, y] = e.clientX || e.clientY ? [e.clientX, e.clientY] : [box.left, box.top];
    // Donde el menú se pide al pulsar, y no al soltar, soltar el botón lo cerraría.
    if (e.buttons) addEventListener('pointerup', () => setTimeout(() => show(x, y)), { once: true }); else show(x, y);
  });
}
