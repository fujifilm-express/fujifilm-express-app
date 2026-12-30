import { locale, tr } from './i18n.js';
import { sameRecipe } from './recipe-groups.js';

// Filtros y agrupación de la galería, sin interfaz. Los álbumes automáticos guardan estos mismos criterios.
export const dayOf = (p) => p.taken?.match(/^(\d{4}):(\d\d):(\d\d)/)?.slice(1).join('-') ?? null;
// Un formato para todas: crearlo en cada fecha se nota con miles de fotos.
const format = (options) => { const f = new Intl.DateTimeFormat(locale, options); return (d) => f.format(new Date(`${d}T12:00`)); };
export const shortDay = format({ day: 'numeric', month: 'short', year: 'numeric' });
export const timeOf = (p) => p.taken?.slice(11, 16) ?? '';
export const dayLabel = format({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const stars = (n) => (n > 0 ? '★'.repeat(n) : n < 0 ? '✕' : '');
/** Qué es una versión de una foto. */
export const kindOf = (p) => (p.kind === 'developed' ? tr('Revelada') : p.edited ? tr('Editada') : tr('Original'));
/** «Exportada el 30 dic 2026», o nada si aún no ha salido de la app. */
export const outLabel = (p) => { if (!p.out) return ''; const d = new Date(p.out), two = (n) => String(n).padStart(2, '0'); return tr`Exportada el ${shortDay(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`)}`; };
const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const texts = new WeakMap(); // las fotos son objetos nuevos en cada carga, así que nunca queda anticuado
function searchText(p, ctx) {
  if (!texts.has(p)) {
    const day = dayOf(p), r = ctx.recipes.get(p.recipe);
    texts.set(p, plain([p.name, p.folder, p.lens, p.camera, r?.name, r?.settings.simulation, day, day && dayLabel(day), ...p.tags,
      ...p.albums.map((id) => ctx.albums.get(id)?.name)].filter(Boolean).join(' ')));
  }
  return texts.get(p);
}

/** c: criterios; ctx: { recipes, albums } como Map por id. Un criterio vacío no filtra. */
export function matches(p, c, ctx) {
  if (c.album) {
    const a = ctx.albums.get(c.album);
    if (!a || !(a.rule ? matches(p, { ...a.rule, album: null }, ctx) : p.albums.includes(a.id))) return false;
  }
  // Una receta incluye todas sus versiones; `version`, solo esa.
  if (c.recipe && p.recipe !== c.recipe && !sameRecipe(ctx.recipes.get(p.recipe), ctx.recipes.get(c.recipe))) return false;
  if (c.version && p.recipe !== c.version) return false;
  if (c.tag && !p.tags.includes(c.tag)) return false;
  if (c.sim && ctx.recipes.get(p.recipe)?.settings.simulation !== c.sim) return false;
  if (c.lens && p.lens !== c.lens) return false;
  if (c.iso) { const [a, b] = c.iso.split('-').map(Number); if (!(p.iso >= a && p.iso <= b)) return false; }
  if (c.rating && !(c.rating === 'none' ? p.rating === 0 : c.rating === 'reject' ? p.rating === -1 : p.rating >= Number(c.rating))) return false;
  if (c.edited && !!p.edited !== (c.edited === 'yes')) return false;
  if (c.out && !!p.out !== (c.out === 'yes')) return false;
  if (c.format && !hasFormat(p.formats, c.format)) return false;
  if (c.warn && !p.warnings.length) return false;
  if (c.from || c.to) { const d = dayOf(p); if (!d || (c.from && d < c.from) || (c.to && d > c.to)) return false; }
  return !c.text || plain(c.text).split(/\s+/).every((w) => {
    const t = searchText(p, ctx);
    // «28» es un día, no parte de DSCF2811.
    return /^\d{1,2}$/.test(w) ? new RegExp(`(?<!\\d)${w}(?!\\d)`).test(t) : t.includes(w);
  });
}

/** `both`, la pareja; `raw` y `jpg`, sin la otra mitad; `RAF` y `JPG`, que lo tenga. */
function hasFormat(has, want) {
  const raf = has.includes('RAF'), jpg = has.includes('JPG');
  return { both: raf && jpg, raw: raf && !jpg, jpg: jpg && !raf, RAF: raf, JPG: jpg }[want] ?? false;
}
/** Lo que hay de una foto, como se escribe en pantalla. */
export const formatsOf = (p) => p.formats.join('+');

export const isActive = (c) => Object.values(c).some(Boolean);

/** Versiones de cada foto que tiene alguna: un Map de id, el suyo o el de cualquiera de ellas, a [original, ...versiones]. */
export function versionsOf(photos) {
  const byId = new Map(photos.map((p) => [p.id, p])), out = new Map();
  for (const p of photos) {
    const first = p.of && byId.get(p.of);
    if (!first) continue;
    const all = out.get(first.id) ?? [first];
    all.push(p);
    out.set(first.id, all).set(p.id, all);
  }
  for (const all of new Set(out.values())) all.splice(1, all.length, ...all.slice(1).sort((a, b) => (a.name < b.name ? -1 : 1)));
  return out;
}

/** Ordena por fecha; las fotos sin fecha van siempre al final. Las versiones siguen a su original en los dos sentidos. */
export function sortByDate(photos, oldestFirst) {
  const family = versionsOf(photos), first = (p) => family.get(p.id)?.[0] ?? p;
  const key = (p) => `${p.taken ?? ''} ${p.name}`;
  const dir = oldestFirst ? 1 : -1;
  return photos.toSorted((a, b) => {
    const [x, y] = [first(a), first(b)];
    if (x === y) return family.get(a.id).indexOf(a) - family.get(b.id).indexOf(b);
    return (!x.taken - !y.taken) || (key(x) < key(y) ? -dir : dir);
  });
}

const SERIES_GAP = 3; // segundos entre una foto y la siguiente
const seconds = (p) => Date.parse(p.taken.slice(0, 19).replace(/^(\d+):(\d+):(\d+) /, '$1-$2-$3T') + 'Z') / 1000;

/**
 * Series: fotos seguidas del mismo día, cámara y objetivo. Recibe las fotos ya ordenadas por fecha, en cualquier sentido,
 * y devuelve un Map de id a su serie, solo de las que tienen más de una. Las editadas llevan la hora de su original: van aparte.
 */
export function seriesOf(photos) {
  const last = new Map(), out = new Map();
  for (const p of photos) {
    if (p.edited || !p.taken) continue;
    const key = `${dayOf(p)}|${p.camera}|${p.lens}`, s = last.get(key);
    if (s && Math.abs(seconds(p) - seconds(s.at(-1))) <= SERIES_GAP) {
      s.push(p);
      for (const x of s) out.set(x.id, s);
    } else last.set(key, [p]);
  }
  return out;
}

/** La que representa a la serie: la mejor puntuada y, si empatan, la primera. */
export const coverOf = (series) => series.reduce((a, b) => (b.rating > a.rating ? b : a));

/** Meses con fotos, del más reciente al más antiguo: [{ month, blanks, days: [{ day, photos }] }]. La semana empieza en lunes. */
export function calendarMonths(photos) {
  const days = Map.groupBy(photos.filter(dayOf), dayOf);
  return [...new Set([...days.keys()].map((d) => d.slice(0, 7)))].sort().reverse().map((month) => {
    const [y, m] = month.split('-').map(Number);
    return {
      month, blanks: (new Date(y, m - 1, 1).getDay() + 6) % 7,
      days: Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => { const day = `${month}-${String(i + 1).padStart(2, '0')}`; return { day, photos: days.get(day) ?? [] }; }),
    };
  });
}
