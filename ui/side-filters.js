// Fechas y filtros de la barra lateral: el árbol de año, mes y día, y los valores que hay en la biblioteca con sus fotos.
import { $, button, el } from './dom.js';
import { tr } from './i18n.js';
import { dateTree, dayLabel, dayName, monthName, periodOf, periodRange, shortDay, tally, VALUES as KEYS } from './filter.js';
import { sideList, sideRow } from './collection-view.js';

const RATINGS = [['5', '★★★★★'], ['4', tr('★★★★ o más')], ['3', tr('★★★ o más')], ['2', tr('★★ o más')], ['1', tr('★ o más')], ['none', tr('Sin puntuar')], ['reject', tr('Descartadas')]];
const FORMATS = [['both', 'RAF+JPG'], ['raw', tr('Solo RAF')], ['jpg', tr('Solo JPG')], ['RAF', tr('Con RAF')], ['JPG', tr('Con JPG')]];
const LABELS = {
  rating: new Map(RATINGS), format: new Map(FORMATS),
  out: new Map([['no', tr('Sin exportar')], ['yes', tr('Ya exportadas')]]),
  edited: new Map([['no', tr('Solo originales')], ['yes', tr('Reveladas y editadas')]]),
  warn: new Map([[true, tr('Con aviso')]]),
};
const EMPTY = { rating: '', format: '', sim: '', lens: '', out: '', edited: '', from: '', to: '', warn: false };
const OPEN = 'open-dates';

/** Cómo se lee un periodo: «2026», «noviembre de 2026», un día o dos fechas. */
function datesLabel(from, to) {
  const key = periodOf(from, to);
  if (key) return key.length === 4 ? key : key.length === 7 ? monthName(key, true) : dayLabel(key);
  if (from && to) return `${shortDay(from)} – ${shortDay(to)}`;
  return from ? `${tr('Desde el')} ${dayLabel(from)}` : `${tr('Hasta el')} ${dayLabel(to)}`;
}

export function setupSideFilters(render) {
  const set = { ...EMPTY };
  // Lo desplegado se recuerda. La primera vez, el año más reciente.
  let open = null;
  try { const kept = JSON.parse(localStorage.getItem(OPEN)); if (Array.isArray(kept)) open = new Set(kept); } catch { /* se empieza de nuevo */ }
  const unfold = (key, on) => { if (on) open.add(key); else open.delete(key); localStorage.setItem(OPEN, JSON.stringify([...open])); };

  function pickDates(key, extend) {
    const [from, to] = periodRange(key);
    if (extend && (set.from || set.to)) {
      set.from = !set.from || set.from < from ? set.from : from;
      set.to = !set.to || set.to > to ? set.to : to;
    } else if (set.from === from && set.to === to) set.from = set.to = '';
    else {
      Object.assign(set, { from, to });
      if (key.length < 10) unfold(key, true);
    }
    render();
  }

  function drawDates(tree) {
    open ??= new Set(tree.slice(0, 1).map((y) => y.key));
    const now = periodOf(set.from, set.to), rows = [];
    // De un rango suelto se marcan sus días.
    const within = ({ key, inside }) => !inside && !!(set.from || set.to) && key >= set.from && (!set.to || key <= set.to);
    const add = (node, level, label) => {
      const line = el('div', `line level-${level}`), unfolded = open.has(node.key);
      const row = sideRow({ name: label, count: node.count, active: now === node.key || (!now && within(node)), key: `date-${node.key}`, onclick: (e) => pickDates(node.key, e.shiftKey) });
      if (node.inside) {
        const fold = button('twig', '', () => { unfold(node.key, !unfolded); drawDates(tree); back(`fold-${node.key}`); });
        fold.dataset.key = `fold-${node.key}`;
        fold.setAttribute('aria-expanded', unfolded);
        fold.setAttribute('aria-label', tr`Desplegar ${label}`);
        line.append(fold);
      }
      line.append(row);
      rows.push(line);
      if (unfolded) for (const kid of node.inside ?? []) add(kid, level + 1, kid.key.length === 7 ? monthName(kid.key) : dayName(kid.key));
    };
    for (const y of tree) add(y, 0, y.key);
    $('dates').replaceChildren(...rows);
    $('s-dates').hidden = !tree.length;
  }

  // Las filas se rehacen: quien va con el teclado sigue donde estaba.
  const back = (key) => { if (key) [...$('side').querySelectorAll('[data-key]')].find((b) => b.dataset.key === key)?.focus({ preventScroll: true }); };

  function draw(photos, recipes) {
    const at = $('side').contains(document.activeElement) ? document.activeElement.dataset.key : null, counts = tally(photos, recipes);
    drawDates(dateTree(photos));
    const rows = (key, values) => values.filter(([v]) => counts[key].get(v) || set[key] === v).map(([v, name]) => ({
      name, count: counts[key].get(v) ?? 0, active: set[key] === v, key: `${key}-${v}`,
      onclick: () => { set[key] = set[key] === v ? EMPTY[key] : v; render(); },
    }));
    const found = (key) => [...new Set([...counts[key].keys(), set[key]])].filter(Boolean).sort().map((v) => [v, v]);
    sideList($('v-rating'), rows('rating', RATINGS), '');
    sideList($('v-format'), rows('format', FORMATS), '');
    sideList($('v-sim'), rows('sim', found('sim')), '');
    sideList($('v-lens'), rows('lens', found('lens')), '');
    const states = ['out', ...(counts.edited.get('yes') || set.edited ? ['edited'] : []), 'warn'];
    sideList($('v-state'), states.flatMap((k) => rows(k, [...LABELS[k]])), '');
    for (const k of ['rating', 'format', 'sim', 'lens', 'state']) $(`v-${k}`).closest('section').hidden = !$(`v-${k}`).querySelector('.recipe');
    back(at);
  }

  return {
    draw,
    criteria: () => ({ ...set }),
    clear: () => Object.assign(set, EMPTY),
    /** Ver solo un año, un mes o un día; `period`, el que se ve. */
    pick(key) { [set.from, set.to] = periodRange(key); unfold(key.slice(0, 4), true); unfold(key.slice(0, 7), true); render(); },
    period: () => periodOf(set.from, set.to),
    /** Lo que ya no existe en la biblioteca deja de filtrar. */
    prune(photos, recipes) {
      const counts = tally(photos, recipes);
      for (const k of ['sim', 'lens']) if (!counts[k].has(set[k])) set[k] = '';
      if (!counts.edited.has('yes')) set.edited = '';
    },
    /** Lo que está puesto, como { text, clear }. */
    active() {
      const on = KEYS.filter((k) => set[k]).map((k) => ({ text: LABELS[k]?.get(set[k]) ?? set[k], clear: () => { set[k] = EMPTY[k]; } }));
      if (set.from || set.to) on.unshift({ text: datesLabel(set.from, set.to), clear: () => { set.from = set.to = ''; } });
      return on;
    },
  };
}
