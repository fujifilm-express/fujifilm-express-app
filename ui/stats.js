// Cálculo de estadísticas, sin interfaz. Recibe las fotos tal como las sirve /api/photos.
import { tr } from './i18n.js';
const ISO_BINS = [[0, 200, tr('Hasta 200')], [201, 400, '250–400'], [401, 800, '500–800'], [801, 1600, '1000–1600'], [1601, 3200, '2000–3200'], [3201, 6400, '4000–6400'], [6401, Infinity, tr('Más de 6400')]];
// Límites en 1/s, de lento a rápido.
const SPEED_BINS = [[0, 15, tr('Más lenta de 1/15')], [15, 30, '1/15–1/29'], [30, 60, '1/30–1/59'], [60, 125, '1/60–1/124'], [125, 250, '1/125–1/249'], [250, 500, '1/250–1/499'],
  [500, 1000, '1/500–1/999'], [1000, 2000, '1/1000–1/1999'], [2000, 4000, '1/2000–1/3999'], [4000, Infinity, tr('1/4000 o más')]];
const MONTHS = [tr('ene'), tr('feb'), tr('mar'), tr('abr'), tr('may'), tr('jun'), tr('jul'), tr('ago'), tr('sep'), tr('oct'), tr('nov'), tr('dic')];
export const MIN_JUDGED = 5; // con menos fotos revisadas un porcentaje no dice nada

/** "1/250" -> 250, "0.5" -> 2, "2" -> 0.5 (inversa de los segundos) */
export function speed(shutter) {
  const m = String(shutter ?? '').match(/^(?:1\/)?(\d+(?:\.\d+)?)$/);
  if (!m || !Number(m[1])) return null;
  return String(shutter).startsWith('1/') ? Number(m[1]) : 1 / Number(m[1]);
}
export const monthOf = (p) => p.taken?.match(/^(\d{4}):(\d\d)/)?.slice(1).join('-') ?? null;
export const monthLabel = (m) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;

function tally(values) {
  const counts = new Map();
  for (const v of values) if (v !== null && v !== undefined) counts.set(v, (counts.get(v) ?? 0) + 1);
  return counts;
}
const ranked = (counts, max = 8) => {
  const all = [...counts].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  if (all.length <= max) return all;
  return [...all.slice(0, max - 1), { label: tr`Otras (${all.length - max + 1})`, value: all.slice(max - 1).reduce((n, x) => n + x.value, 0) }];
};
/** Quita los tramos vacíos de los extremos, no los de en medio. */
const trim = (rows) => {
  const used = rows.map((r) => r.value > 0);
  return used.includes(true) ? rows.slice(used.indexOf(true), used.lastIndexOf(true) + 1) : [];
};
const median = (list) => { const s = list.toSorted((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

export function computeStats(photos, recipes) {
  const names = new Map(recipes.map((r) => [r.id, r.name]));
  const isos = photos.map((p) => p.iso).filter(Boolean);
  const speeds = photos.map((p) => speed(p.shutter)).filter(Boolean);
  const months = tally(photos.map(monthOf));
  const hours = tally(photos.map((p) => { const h = p.taken?.slice(11, 13); return h ? Number(h) : null; }));
  const byValue = (counts, label) => [...counts].sort(([a], [b]) => a - b).map(([v, value]) => ({ label: label(v), value }));

  const monthRows = [];
  if (months.size) {
    const keys = [...months.keys()].sort();
    for (let [y, m] = keys[0].split('-').map(Number), k; (k = `${y}-${String(m).padStart(2, '0')}`) <= keys.at(-1); m === 12 ? (y++, m = 1) : m++) monthRows.push({ label: monthLabel(k), value: months.get(k) ?? 0 });
  }

  const judged = new Map();
  for (const p of photos) if (p.rating && p.recipe) {
    const name = names.get(p.recipe), j = judged.get(name) ?? { total: 0, kept: 0 };
    j.total++; if (p.rating > 0) j.kept++;
    judged.set(name, j);
  }
  const rated = photos.filter((p) => p.rating);
  return {
    total: photos.length,
    days: new Set(photos.map((p) => p.taken?.slice(0, 10)).filter(Boolean)).size,
    medianIso: median(isos),
    warned: photos.filter((p) => p.warnings.length).length,
    judged: rated.length, kept: rated.filter((p) => p.rating > 0).length,
    recipes: ranked(tally(photos.map((p) => names.get(p.recipe)))),
    lenses: ranked(tally(photos.map((p) => p.lens))),
    focals: byValue(tally(photos.map((p) => p.focal)), (v) => `${v} mm`),
    apertures: byValue(tally(photos.map((p) => p.aperture)), (v) => `f/${v}`),
    iso: trim(ISO_BINS.map(([a, b, label]) => ({ label, value: isos.filter((i) => i >= a && i <= b).length }))),
    speed: trim(SPEED_BINS.map(([a, b, label]) => ({ label, value: speeds.filter((s) => s >= a && s < b).length }))),
    hours: hours.size ? Array.from({ length: 24 }, (_, h) => ({ label: `${h} h`, value: hours.get(h) ?? 0 })) : [],
    months: monthRows,
    keepRate: [...judged].filter(([, j]) => j.total >= MIN_JUDGED).map(([label, j]) => ({ label, value: Math.round((100 * j.kept) / j.total), of: j.total })).sort((a, b) => b.value - a.value),
  };
}
