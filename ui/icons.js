// Iconos y menús. Un botón con `data-icon` lleva su dibujo; si no tiene texto, su `aria-label` sale al pasar el ratón.
const PATHS = {
  expand: 'M4 14h16v6H4zM12 10V3M8 7l4-4 4 4', close: 'M6 6l12 12M18 6 6 18', stack: 'M4 9h12v11H4zM8 9V4h12v11h-4', plus: 'M12 5v14M5 12h14', more: 'M5 12h.01M12 12h.01M19 12h.01', folder: 'M3 6h6l2 2h10v11H3z', side: 'M3 5h18v14H3zM9 5v14',
  filter: 'M4 6h16M7 12h10M10 18h4', calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', undo: 'M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3',
  redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h3', play: 'M7 5l12 7-12 7z', pages: 'M3 7h5v10H3zM9.5 7h5v10h-5zM16 7h5v10h-5z',
  left: 'M19 12H5M11 6l-6 6 6 6', right: 'M5 12h14M13 6l6 6-6 6', copy: 'M8 8h12v12H8zM16 8V4H4v12h4', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  front: 'M12 19V5M6 11l6-6 6 6', back: 'M12 5v14M6 13l6 6 6-6', center: 'M12 3v6M12 15v6M3 12h6M15 12h6', whole: 'M4 4h16v16H4zM4 9h16M4 15h16',
  shape: 'M4 16V8h16v8zM4 4h3M17 4h3M4 20h3M17 20h3', fill: 'M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5', clear: 'M4 5h16v14H4zM9 9l6 6M15 9l-6 6',
  frame: 'M4 4h16v16H4zM12 8v8M8 12h8', text: 'M5 7V5h14v2M12 5v14M9 19h6', 'align-left': 'M4 6h16M4 12h10M4 18h13',
  'align-center': 'M4 6h16M7 12h10M5 18h14', 'align-right': 'M4 6h16M10 12h10M7 18h13', keep: 'M6 4h12v16l-6-4-6 4z', phone: 'M7 3h10v18H7zM11 18h2', print: 'M7 9V4h10v5M7 17H4V9h16v8h-3M7 14h10v6H7z', edit: 'M4 20l1-4L16 5l3 3L8 19z',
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
