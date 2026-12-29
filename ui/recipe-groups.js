// Versiones de una misma receta: las que comparten nombre. Cada versión conserva su firma, sus fotos y su sitio en C1–C7.
import { settingRows } from './recipe-view.js';

const key = (name) => name.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
export const sameRecipe = (a, b) => !!a && !!b && key(a.name) === key(b.name);

/** Ajustes que cambian de una receta a otra: [nombre, valor en a]. */
export function changes(a, b) {
  const other = settingRows(b.settings);
  return settingRows(a.settings).filter(([, v], i) => v !== other[i][1]);
}
export const describe = (a, b) => changes(a, b).map(([k, v]) => `${k[0].toLowerCase()}${k.slice(1)} ${v ?? '–'}`).join(', ');

/** Agrupa las recetas por nombre. La primera versión es la de la foto más reciente: con la que se está trabajando. */
export function families(recipes, photos) {
  const last = new Map();
  for (const p of photos) if (p.recipe && (p.taken ?? '') > (last.get(p.recipe) ?? '')) last.set(p.recipe, p.taken);
  const when = (r) => last.get(r.id) ?? '';
  return [...Map.groupBy(recipes, (r) => key(r.name)).values()].map((list) => {
    const versions = list.toSorted((a, b) => (when(b) > when(a)) - (when(b) < when(a)) || b.count - a.count);
    return { name: versions[0].name, named: versions[0].named, count: versions.reduce((n, r) => n + r.count, 0), versions: versions.map((r) => ({ ...r, last: when(r) || null })) };
  }).sort((a, b) => b.count - a.count);
}
export const familyOf = (list, id) => list.find((f) => f.versions.some((v) => v.id === id));
/** Nombre de una receta; si no es la versión actual, con lo que la distingue. */
export function versionName(list, r) {
  const main = familyOf(list, r.id)?.versions[0];
  return !main || main.id === r.id ? r.name : `${r.name} (${describe(r, main)})`;
}

const ALIKE = 5; // ajustes distintos, como mucho, para proponer que son la misma receta
/** Otras recetas con la misma simulación, de más a menos parecida. */
export function alike(list, family) {
  const main = family.versions[0];
  return list.filter((f) => f !== family && f.versions[0].settings.simulation === main.settings.simulation)
    .map((f) => ({ family: f, changes: Math.min(...f.versions.flatMap((a) => family.versions.map((b) => changes(a, b).length))) }))
    .sort((a, b) => a.changes - b.changes || b.family.count - a.family.count);
}
/** Para una receta sin nombre, la que ya lo tiene y casi coincide. */
export const suggestion = (list, family) => (family.named ? null : alike(list, family).find((x) => x.family.named && x.changes <= ALIKE)?.family ?? null);
