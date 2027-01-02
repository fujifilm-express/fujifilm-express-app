// Buscar un ajuste o una herramienta de Retocar por su nombre, sin saber en qué sección está.
import { $, button, el } from './dom.js';
import { tr } from './i18n.js';

/** Otras formas de llamar a cada cosa. */
const ALSO = {
  exposure: tr('brillo aclarar oscurecer'), highlights: tr('cielo quemado claro'), shadows: tr('oscuro contraluz'), temperature: tr('cálido frío balance de blancos'),
  tint: tr('verde magenta'), saturation: tr('color blanco y negro'), clarity: tr('textura'), sharpen: tr('enfocar afilar'), denoise: tr('grano ISO motas'),
  dehaze: tr('niebla calima neblina'), blur: tr('fondo bokeh'), mist: tr('difuso suave'), vignette: tr('bordes esquinas'), grain: tr('película'),
  angle: tr('horizonte torcida girar'), vertical: tr('perspectiva edificios'), horizontal: tr('perspectiva'),
};
/** Los botones que se encuentran por su nombre, con dónde están y el panel que los enseña. */
const TOOLS = [
  ['r-auto', tr('Luz'), 'r-tune'], ['r-pick', tr('Color'), 'r-tune'], ['r-mix-pick', tr('Por color'), 'r-tune'], ['r-from-raw', '', 'r-tune'], ['r-from-jpeg', '', 'r-tune'],
  ['r-crop-toggle', ''], ['r-level', tr('Recorte'), 'r-crop-toggle'], ['r-level-auto', tr('Recorte'), 'r-crop-toggle'], ['r-turn', tr('Recorte'), 'r-crop-toggle'], ['r-flip', tr('Recorte'), 'r-crop-toggle'],
  ['r-heal', ''], ['r-look-save', tr('Estilos')], ['r-copy', ''], ['r-paste', ''], ['r-reset', ''], ['r-before', ''], ['r-clean', ''], ['r-burnt', ''], ['r-black', ''],
];

const plain = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Lo que casa con todas las palabras escritas; antes, lo que empieza así. */
export function search(items, text) {
  const words = plain(text).split(/\s+/).filter(Boolean), start = plain(text).trim();
  const found = items.filter((i) => { const all = plain(`${i.name} ${i.where} ${i.also}`); return words.every((w) => all.includes(w)); });
  const rank = (i) => (plain(i.name).startsWith(start) ? 0 : words.every((w) => plain(i.name).includes(w)) ? 1 : 2);
  return found.sort((a, b) => rank(a) - rank(b));
}

/** `whole` deja de ajustar una capa: lo que es de toda la foto no se enseña con una elegida. */
export function setupFindTool({ whole }) {
  const menu = $('menu-find'), field = $('r-find-text'), list = $('r-found');
  let rows = [], at = 0;
  const panel = (id) => { if (id && $(id).getAttribute('aria-pressed') !== 'true') $(id).click(); };
  function show(box, focus) {
    if (!box.checkVisibility()) whole();
    box.scrollIntoView({ block: 'center' });
    (focus ?? box).focus({ preventScroll: true });
    box.classList.add('found');
    box.addEventListener('animationend', () => box.classList.remove('found'), { once: true });
  }
  const nameOf = (b) => b.textContent.trim() || b.getAttribute('aria-label') || '';
  /** Sale de lo que hay en la pantalla: un ajuste nuevo se encuentra sin apuntarlo en ningún sitio. */
  function items() {
    const sections = [...document.querySelectorAll('#r-adjust details')].map((box) => ({ box, title: box.querySelector('summary').firstChild.textContent.trim() }));
    const sliders = sections.flatMap(({ box, title }) => [...box.querySelectorAll('.slider')].filter((s) => !s.closest('#r-mix,#r-double')).map((s) => [s, title, 'r-tune', box]));
    sliders.push(...[...document.querySelectorAll('#r-encuadre .slider')].map((s) => [s, tr('Recorte'), 'r-crop-toggle']));
    return [
      ...sliders.map(([s, where, tab, box]) => {
        const input = s.querySelector('input');
        return { name: s.querySelector('span').textContent, where, also: ALSO[input.id.slice(2)] ?? '', go() { panel(tab); if (box) box.open = true; show(s, input); } };
      }),
      ...sections.filter(({ box }) => !box.querySelector('.inside')).map(({ box, title }) => ({ name: title, where: '', also: '', go() { panel('r-tune'); box.open = true; show(box.querySelector('summary')); } })),
      ...[...$('r-add').children].map((b) => ({ name: nameOf(b), where: tr('Capas'), also: b.title, go: () => b.click() })),
      ...TOOLS.map(([id, where, tab]) => [$(id), where, tab]).filter(([b]) => !b.disabled && !b.hidden).map(([b, where, tab]) => ({ name: nameOf(b), where, also: b.title, go() { panel(tab); b.click(); } })),
    ];
  }
  function mark(n) {
    at = rows.length ? (n + rows.length) % rows.length : 0;
    rows.forEach((r, i) => r.setAttribute('aria-selected', i === at));
    rows[at]?.scrollIntoView({ block: 'nearest' });
  }
  function draw() {
    rows = search(items(), field.value).map((i) => {
      const b = button('', '', () => { menu.hidePopover(); i.go(); }, { role: 'option', tabIndex: -1 });
      b.append(el('span', '', i.name), el('span', 'dim', i.where));
      return b;
    });
    list.replaceChildren(...rows.length ? rows : [el('p', 'none', tr('Nada con ese nombre'))]);
    mark(0);
  }
  menu.addEventListener('beforetoggle', (e) => { if (e.newState === 'open') { field.value = ''; draw(); } });
  field.oninput = draw;
  // Lo que se escribe aquí no es un atajo de la pantalla.
  field.onkeydown = (e) => {
    e.stopPropagation();
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) { e.preventDefault(); mark(at + move); }
    if (e.key === 'Enter') { e.preventDefault(); rows[at]?.click(); }
  };
  return { open: () => menu.showPopover({ source: $('r-find') }) };
}
