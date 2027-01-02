// Los atajos de teclado y ratón de cada pantalla, con la tecla ? o con el icono del teclado.
import { $, el } from './dom.js';
import { tr } from './i18n.js';
const CTRL = /Mac/.test(globalThis.navigator?.platform ?? '') ? '⌘' : 'Ctrl', SHIFT = tr('Mayús'), DEL = tr('Supr'), CLICK = tr('Clic'), DOUBLE = tr('Doble clic'), WHEEL = tr('Rueda'), DRAG = tr('Arrastrar');
const RATE = [
  [['1', '–', '5'], tr('Puntuar')], [['0'], tr('Quitar la puntuación')], [['X'], tr('Descartar')],
];

/** Cada fila: las teclas y lo que hacen. '/' separa dos formas de hacer lo mismo y '–' un intervalo. */
export const SCREENS = {
  photos: [[[CTRL, 'F'], tr('Buscar')], [[CTRL, WHEEL, '/', '+', '−'], tr('Tamaño de las miniaturas')], [[SHIFT, CLICK], tr('Seleccionar hasta esa foto o, en las fechas, hasta ese día')], [[CTRL, 'A'], tr('Seleccionar todas las que se ven')], [['Esc'], tr('Cancelar selección')], [['1', '–', '5'], tr('Puntuar las seleccionadas')], [['0'], tr('Quitar la puntuación')], [['X'], tr('Descartar')], [['C'], tr('Comparar las seleccionadas')], [[CTRL, 'C', 'V'], tr('Copiar y pegar el retoque')], [[tr('Clic derecho')], tr('Menú de la foto')], [[DEL], tr('Borrar las seleccionadas')], [[CTRL, 'Z'], tr('Deshacer la puntuación o lo pegado')]],
  loupe: [
    [['←', '→'], tr('Foto anterior y siguiente')], ...RATE, [['Z'], tr('Ampliar donde enfocó la cámara')], [[CLICK], tr('Ampliar ahí')],
    [['C'], tr('Comparar la serie')], [['Q'], tr('Quedarme con esta de la serie')], [[CTRL, 'C', 'V'], tr('Copiar y pegar el retoque')], [[DEL], tr('Borrar')], [[CTRL, 'Z'], tr('Deshacer la puntuación o lo pegado')],
  ],
  compare: [
    [['←', '→'], tr('Elegir foto')], ...RATE, [['Q'], tr('Quedarme con esta')], [['Z'], tr('Ampliar cada una donde enfocó la cámara')], [[CLICK], tr('Ampliar todas ahí')],
    [[SHIFT, DRAG], tr('Mover solo una')], [[CTRL, 'Z'], tr('Deshacer')],
  ],
  retouch: [
    [[CTRL, 'F'], tr('Buscar un ajuste o una herramienta')],
    [['Z', '/', CLICK], tr('Ampliar donde enfocó la cámara o en el clic')], [[WHEEL], tr('Acercar y alejar')], [[tr('Barra espaciadora'), DRAG], tr('Mover la foto ampliada')], [[DRAG], tr('Al recortar, por fuera del recorte: girar la foto')], [['N'], tr('Nivelar: trazar una línea sobre el horizonte')], [['X'], tr('Al recortar, tumbado o de pie')], [['Y'], tr('Antes y después')], [['F'], tr('Solo la foto')],
    [['J'], tr('Señalar lo quemado y lo negro')], [['O'], tr('Ver la zona de la capa')], [[SHIFT, WHEEL], tr('Más grande o más pequeño el pincel')], [['Alt'], tr('Con el pincel, borrar')], [[SHIFT, CLICK], tr('Con el pincel, línea recta desde el último trazo')],
    [[CLICK], tr('En el número de un ajuste, escribirlo')], [[DEL], tr('Quitar la capa o la corrección')], [[DOUBLE], tr('En el nombre de un ajuste, a cero')],
    [[CTRL, 'C', 'V'], tr('Copiar y pegar el retoque')], [[CTRL, CLICK], tr('En la tira, marcar fotos para aplicarles el retoque')],
    [[CTRL, 'Z'], tr('Deshacer')], [[CTRL, SHIFT, 'Z'], tr('Rehacer')], [[CTRL, '←', '→'], tr('Guardar y cambiar de foto')],
  ],
  darkroom: [[[CLICK], tr('Ampliar')], [['Y'], tr('Antes y después')], [[DOUBLE], tr('En un ajuste, como en la toma')]],
  layouts: [
    [[DOUBLE], tr('Encuadrar la foto en su marco')], [[WHEEL], tr('Al encuadrar, acercar y alejar')], [['R'], tr('Retocar la foto')],
    [['←', '↑', '↓', '→'], tr('Mover el marco')], [[SHIFT, '←', '↑', '↓', '→'], tr('Moverlo más deprisa')],
    [[CTRL, 'D'], tr('Duplicar')], [[DEL], tr('Quitar')], [[CTRL, 'Z'], tr('Deshacer')], [[CTRL, SHIFT, 'Z'], tr('Rehacer')],
  ],
  canvas: [[['←', '→'], tr('Foto anterior y siguiente')], [[DRAG], tr('Mover la foto en su hueco')], [[DOUBLE], tr('Centrarla')]],
};

/** La pantalla que se ve, o null si no tiene atajos. `open`: diálogos abiertos, el de encima el último. */
export function screenOf(open, tab, editing) {
  const top = open.at(-1);
  if (open.length) return top in SCREENS && top !== 'photos' && top !== 'layouts' ? top : null;
  return tab === 'photos' ? 'photos' : tab === 'layouts' && editing ? 'layouts' : null;
}

function current() {
  // `compare` se abre sobre la foto en grande, y el retoque puede abrirse sobre cualquiera de las dos.
  const over = ['loupe', 'compare', 'canvas', 'retouch'], rank = (id) => { const n = over.indexOf(id); return n < 0 ? over.length : n; };
  const open = [...document.querySelectorAll('dialog[open]')].map((d) => d.id).sort((a, b) => rank(a) - rank(b));
  return screenOf(open, document.body.dataset.tab, !$('y-editor').hidden);
}

export function setupShortcuts() {
  const box = $('shortcuts');
  const show = () => {
    const rows = SCREENS[current()];
    if (!rows) return false;
    $('ks-list').replaceChildren(...rows.flatMap(([keys, what]) => {
      const dd = el('dd');
      dd.append(...keys.map((k) => (k === '/' || k === '–' ? el('span', '', k === '/' ? tr('o') : k) : el('kbd', '', k))));
      return [el('dt', '', what), dd];
    }));
    box.showModal();
    box.focus();
    return true;
  };
  $('ks-close').onclick = () => box.close();
  // Con la ventana abierta, las teclas no son para la pantalla de debajo.
  box.onkeydown = (e) => { e.stopPropagation(); if (e.key === '?') box.close(); };
  for (const b of document.querySelectorAll('[data-shortcuts]')) b.onclick = show;
  document.addEventListener('keydown', (e) => {
    if (e.key !== '?' || e.ctrlKey || e.metaKey || e.target.matches?.('input:not([type=range]):not([type=checkbox]),select,textarea')) return;
    if (show()) e.preventDefault();
  });
}
