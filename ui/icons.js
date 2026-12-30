// Iconos y menús. Un botón con `data-icon` lleva su dibujo; si no tiene texto, su `aria-label` sale al pasar el ratón.
const PATHS = {
  expand: 'M4 14h16v6H4zM12 10V3M8 7l4-4 4 4', close: 'M6 6l12 12M18 6 6 18', stack: 'M4 9h12v11H4zM8 9V4h12v11h-4', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', more: 'M5 12h.01M12 12h.01M19 12h.01', folder: 'M3 6h6l2 2h10v11H3z', side: 'M3 5h18v14H3zM9 5v14',
  filter: 'M4 6h16M7 12h10M10 18h4', calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', undo: 'M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3',
  redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h3', play: 'M7 5l12 7-12 7z', pages: 'M3 7h5v10H3zM9.5 7h5v10h-5zM16 7h5v10h-5z',
  left: 'M19 12H5M11 6l-6 6 6 6', right: 'M5 12h14M13 6l6 6-6 6', copy: 'M8 8h12v12H8zM16 8V4H4v12h4', move: 'M12 3v18M3 12h18M9.5 5.5 12 3l2.5 2.5M9.5 18.5 12 21l2.5-2.5M5.5 9.5 3 12l2.5 2.5M18.5 9.5 21 12l-2.5 2.5', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  front: 'M12 19V5M6 11l6-6 6 6', back: 'M12 5v14M6 13l6 6 6-6', center: 'M12 3v6M12 15v6M3 12h6M15 12h6', whole: 'M4 4h16v16H4zM4 9h16M4 15h16',
  shape: 'M4 16V8h16v8zM4 4h3M17 4h3M4 20h3M17 20h3', fill: 'M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5', clear: 'M4 5h16v14H4zM9 9l6 6M15 9l-6 6',
  pencil: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3', frame: 'M4 4h16v16H4zM12 8v8M8 12h8', text: 'M5 7V5h14v2M12 5v14M9 19h6', 'align-left': 'M4 6h16M4 12h10M4 18h13',
  'align-center': 'M4 6h16M7 12h10M5 18h14', 'align-right': 'M4 6h16M10 12h10M7 18h13', keep: 'M6 4h12v16l-6-4-6 4z', phone: 'M7 3h10v18H7zM11 18h2', print: 'M7 9V4h10v5M7 17H4V9h16v8h-3M7 14h10v6H7z', edit: 'M4 20l1-4L16 5l3 3L8 19z',
  dropper: 'M14 7l3 3M12.5 5.5l6 6M17 3.5a2.1 2.1 0 0 1 3.5 3.5L17 10.5 13.5 7zM14 8.5 5.5 17 4 20l3-1.5L15.5 10', eye: 'M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'eye-off': 'M4 4l16 16M9.5 6.3A9 9 0 0 1 12 6c6 0 10 6 10 6a18 18 0 0 1-3 3.4M6 8.2A18 18 0 0 0 2 12s4 6 10 6a10 10 0 0 0 4-.8',
  'window-max': 'M6 6h12v12H6z', 'window-restore': 'M5 9h10v10H5zM9 9V5h10v10h-4',
  import: 'M12 3v11M8 10l4 4 4-4M4 15v5h16v-5', export: 'M12 14V3M8 7l4-4 4 4M4 15v5h16v-5', library: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', card: 'M6 3h9l4 4v14H6zM10 3v4M13 3v4', camera: 'M3 7h4l2-3h6l2 3h4v13H3zM12 9.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M18 10h.01M7 14h10',
  photo: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 5M16 9h.01', subject: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21c0-4 3-6 8-6s8 2 8 6', object: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z', sky: 'M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6 10.4 3.8 3.8 0 0 0 7 18z',
  linear: 'M4 5h16M4 10h16M4 15h3M10.5 15h3M17 15h3M5 20h.01M12 20h.01M19 20h.01', radial: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', brush: 'M20 4 10.5 13.5M10.5 13.5c-3-1-5 1-5 3s-1 3-2 3c4 1 9 0 9-4z',
  heal: 'M8.5 3.5 20.5 15.5a3.5 3.5 0 0 1-5 5L3.5 8.5a3.5 3.5 0 0 1 5-5zM10 10h.01M14 14h.01M12 12h.01M14 10h.01M10 14h.01',
  sliders: 'M4 7h8M16 7h4M14 5v4M4 17h4M12 17h8M10 15v4', crop: 'M7 2v15h15M2 7h15v15', turn: 'M20 12a8 8 0 1 1-3-6.2M20 3v5h-5', flip: 'M12 3v18M9 7v10H3zM15 7v10h6z', split: 'M4 5h16v14H4zM12 3v18', zoom: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 21 21', invert: 'M12 4a8 8 0 1 0 0 16zM12 4a8 8 0 0 1 0 16M12 8h3M12 12h4M12 16h3', mark: 'M4 4h16v16H4zM4 12l8-8M4 20 20 4M12 20l8-8',
};

export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `ic ic-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

/** Botón solo con icono. */
export function iconButton(name, label, onclick) {
  const b = Object.assign(document.createElement('button'), { type: 'button', className: 'icon', title: label, onclick });
  b.setAttribute('aria-label', label);
  b.append(icon(name));
  return b;
}

export function setupIcons() {
  for (const b of document.querySelectorAll('[data-icon]')) {
    if (!b.textContent.trim()) { b.classList.add('icon'); b.title ||= b.getAttribute('aria-label') ?? ''; }
    b.prepend(icon(b.dataset.icon));
  }
}

/** Cada botón con `data-menu` abre su menú debajo. Elegir algo lo cierra. */
export function setupMenus() {
  for (const b of document.querySelectorAll('[data-menu]')) {
    const menu = document.getElementById(b.dataset.menu);
    b.popoverTargetElement = menu;
    menu.addEventListener('toggle', () => {
      if (!menu.matches(':popover-open')) return;
      const at = b.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
      menu.style.left = `${Math.max(8, Math.min(at.left, innerWidth - w - 8))}px`;
      menu.style.top = `${at.bottom + h + 12 > innerHeight ? Math.max(8, at.top - h - 4) : at.bottom + 4}px`;
      menu.querySelector('input')?.select();
    });
    const close = () => { if (menu.matches(':popover-open')) menu.hidePopover(); };
    menu.addEventListener('click', (e) => { if (e.target.closest('button')?.type === 'button') close(); });
    menu.addEventListener('submit', close);
  }
}
