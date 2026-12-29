import { families, familyOf } from './recipe-groups.js';
import { MIN_JUDGED, computeStats, monthOf, monthLabel } from './stats.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls ?? '', textContent: text ?? '' });
const plural = (n, one, many) => `${n.toLocaleString('es')} ${n === 1 ? one : many}`;
const share = (n, total) => `${((100 * n) / total).toLocaleString('es', { maximumFractionDigits: n / total < 0.1 ? 1 : 0 })} %`;
let data = { photos: [], recipes: [] };

function tip(target, value, label) {
  const show = () => {
    $('s-tip').replaceChildren(el('strong', '', value), el('span', '', label));
    $('s-tip').hidden = false;
    const r = target.getBoundingClientRect(), t = $('s-tip').getBoundingClientRect();
    $('s-tip').style.left = `${Math.max(8, Math.min(innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2))}px`;
    $('s-tip').style.top = `${r.top - t.height - 6 < 8 ? r.bottom + 6 : r.top - t.height - 6}px`;
  };
  const hide = () => { $('s-tip').hidden = true; };
  Object.assign(target, { onpointerenter: show, onpointerleave: hide, onfocus: show, onblur: hide, tabIndex: 0 });
  target.setAttribute('role', 'img');
  target.setAttribute('aria-label', `${label}: ${value}`);
}

/** kind: "bars" (horizontales) o "columns". unit "%" para tasas; si no, fotos. */
function chart(title, rows, { kind = 'columns', total, unit, note } = {}) {
  if (!rows.length) return null;
  const card = el('figure', 'chart' + (rows.length > 12 ? ' wide' : ''));
  card.append(el('figcaption', '', title));
  if (note) card.append(el('p', 'note', note));
  const max = unit === '%' ? 100 : Math.max(...rows.map((r) => r.value));
  const peak = rows.findIndex((r) => r.value === max);
  const plot = el('div', kind);
  const detail = (r) => (unit === '%' ? `${r.value} % de ${plural(r.of, 'foto revisada', 'fotos revisadas')}` : `${plural(r.value, 'foto', 'fotos')} (${share(r.value, total)})`);
  rows.forEach((r, i) => {
    const item = el('div', 'item');
    const mark = el('i');
    mark.style.setProperty('--v', max ? r.value / max : 0);
    // Con muchas columnas solo se rotula la mayor; el resto está al pasar el ratón y en la tabla.
    const value = el('span', 'v', rows.length > 12 && i !== peak ? '' : unit === '%' ? `${r.value} %` : r.value.toLocaleString('es'));
    const track = el('span', 'track');
    if (kind === 'bars') track.append(mark, value); else track.append(value, mark);
    item.append(el('span', 'k', rows.length > 16 && i % 3 ? '' : r.label), track);
    tip(item, detail(r), r.label);
    plot.append(item);
  });
  const table = el('table');
  for (const r of rows) {
    const tr = el('tr'), th = el('th', '', r.label);
    th.scope = 'row';
    tr.append(th, el('td', '', detail(r)));
    table.append(tr);
  }
  const more = el('details');
  more.append(el('summary', '', 'Ver tabla'), table);
  card.append(plot, more);
  return card;
}

function draw() {
  const { recipes } = data;
  const photos = data.photos.filter((p) => (!$('s-month').value || monthOf(p) === $('s-month').value) && (!$('s-lens').value || p.lens === $('s-lens').value)
    && (!$('s-recipe').value || familyOf(data.families, $('s-recipe').value)?.versions.some((v) => v.id === p.recipe)) && (!$('s-kept').checked || p.rating > 0));
  const s = computeStats(photos, recipes);
  if (!s.total) {
    $('s-tiles').replaceChildren();
    $('s-charts').replaceChildren(el('p', 'empty', data.photos.length ? 'Ninguna foto coincide con esta selección.' : 'Abre primero una carpeta con fotos.'));
    return;
  }
  const tiles = [['Fotos', s.total.toLocaleString('es')], ['Días con fotos', s.days], ['Fotos por día', s.days ? Math.round(s.total / s.days) : '–'], ['ISO mediano', s.medianIso ?? '–'],
    ['Con aviso de la cámara', share(s.warned, s.total)], ...(s.judged >= MIN_JUDGED ? [['Elegidas entre las revisadas', share(s.kept, s.judged)]] : [])];
  $('s-tiles').replaceChildren(...tiles.map(([k, v]) => { const t = el('div', 'tile'); t.append(el('span', '', k), el('strong', '', v)); return t; }));
  const total = s.total;
  $('s-charts').replaceChildren(...[
    chart('Recetas', s.recipes, { kind: 'bars', total }),
    chart('Recetas que más eliges', s.keepRate, { kind: 'bars', unit: '%', note: 'Fotos con estrellas entre las puntuadas o descartadas. Solo recetas con 5 o más revisadas.' }),
    chart('Objetivos', s.lenses, { kind: 'bars', total }),
    s.focals.length > 1 && chart('Focal', s.focals, { total }),
    chart('Apertura', s.apertures, { total }),
    chart('Velocidad', s.speed, { kind: 'bars', total }),
    chart('ISO', s.iso, { kind: 'bars', total }),
    s.months.length > 1 && chart('Por mes', s.months, { total }),
    chart('Hora del día', s.hours, { total }),
  ].filter(Boolean));
}

export function openStats(photos, recipes) {
  data = { photos, recipes, families: families(recipes, photos) };
  const fill = (id, all, rows) => { const keep = $(id).value; $(id).replaceChildren(new Option(all, ''), ...rows.map(([v, t]) => new Option(t, v))); $(id).value = keep; if ($(id).selectedIndex < 0) $(id).value = ''; };
  fill('s-month', 'Todo el periodo', [...new Set(photos.map(monthOf).filter(Boolean))].sort().reverse().map((m) => [m, monthLabel(m)]));
  fill('s-lens', 'Todos los objetivos', [...new Set(photos.map((p) => p.lens).filter(Boolean))].sort().map((l) => [l, l]));
  fill('s-recipe', 'Todas las recetas', data.families.filter((f) => f.count).map((f) => [f.versions[0].id, f.name]));
  $('s-tip').hidden = true;
  $('stats').showModal();
  draw();
}
for (const id of ['s-month', 's-lens', 's-recipe', 's-kept']) $(id).onchange = draw;
$('s-close').onclick = () => $('stats').close();
$('stats').onscroll = () => { $('s-tip').hidden = true; };
