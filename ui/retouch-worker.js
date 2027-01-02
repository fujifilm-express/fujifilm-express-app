// Hace las cuentas de una franja de la foto fuera del hilo de la ventana, con el mismo código que la vista entera.
import { rowsOf, softened } from './detail.js';
import { shareRoom, warp, weigh } from './masks.js';
import { keepMasks } from './retouch-strips.js';
import { setupPaint } from './retouch-paint.js';

const paint = setupPaint(), masks = keepMasks();
let source = null, top = 0, photo = null, kept = {}, key = 0, maps = {}, list = [];
const take = (data) => { photo = data; kept = {}; key++; return data; };
const DO = {
  ready: (m) => shareRoom(m.count),
  source: (m) => { source = m.data; top = m.top; },
  warp: (m) => { take(warp(source, ...m.at, top)); },
  give: () => photo.slice(),
  strip: (m) => { take(m.data); },
  blur: (m) => softened(m.from, m.kind, m.w, m.h, m.long, 4, m.at ? weigh(list[m.mask], ...m.at, maps) : null, m.only),
  haze: (m) => { kept.haze = m.haze; },
  clear: () => { source = photo = null; kept = {}; paint.clear(); },
  masks(m) { if (m.maps) maps = m.maps; list = masks.read(m.masks); },
  draw(m) {
    return paint.draw({ ...m.job, key, pixels: () => photo, kept, masks: list, tint: list[m.tint] ?? null, maps }).slice();
  },
};
onmessage = ({ data: m }) => {
  if (m.own) kept.turn = (kept.turn ?? 0) + 1;
  const data = m.what in DO ? DO[m.what](m) : void (kept[m.what] = m.own ? { out: rowsOf(m.soft, m.w, m.from, m.to, photo) } : rowsOf(m.soft, m.w, m.from, m.to, photo)); // lo demás son desenfoques ya hechos
  if (m.id) postMessage({ id: m.id, data }, data ? (Array.isArray(data) ? data.map((s) => s.out.buffer) : [data.buffer]) : []);
};
