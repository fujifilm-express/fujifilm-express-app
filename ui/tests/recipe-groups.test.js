import test from 'node:test';
import assert from 'node:assert/strict';
import { alike, changes, describe, families, suggestion, versionName } from '../recipe-groups.js';
import { defaults } from '../options.js';
import { matches } from '../filter.js';
import { computeStats } from '../stats.js';

const recipe = (id, name, o = {}, named = true) => ({ id, signature: id, name, named, count: 0, settings: { ...defaults(), simulation: 'Classic Chrome', ...o } });
const list = [
  { ...recipe('a', 'Leica X'), count: 193 }, { ...recipe('b', 'leica x ', { sharpness: -2 }), count: 9 },
  { ...recipe('c', 'Portra 800', { color: 3, wbBlue: -3, whiteBalance: '6000K' }), count: 58 },
  { ...recipe('d', 'Classic Chrome · R+1', { color: 3, wbBlue: -5, whiteBalance: '5200K' }, false), count: 40 },
  recipe('e', 'Noche', { simulation: 'Acros' }),
];
const photos = [{ recipe: 'a', taken: '2026:11:01 10:00:00' }, { recipe: 'b', taken: '2026:12:20 10:00:00' }, { recipe: 'c', taken: '2026:11:28 10:00:00' }]
  .map((p, i) => ({ id: `${i}`, tags: [], albums: [], warnings: [], rating: 0, ...p }));
const all = families(list, photos);

test('las recetas con el mismo nombre son versiones, y manda la última usada', () => {
  assert.deepEqual(all.map((f) => [f.versions.map((v) => v.id).join(), f.count]), [['b,a', 202], ['c', 58], ['d', 40], ['e', 0]]);
  assert.equal(describe(list[1], list[0]), 'nitidez −2');
  assert.equal(versionName(all, list[1]), 'leica x ');
  assert.equal(versionName(all, list[0]), 'Leica X (nitidez 0)');
  assert.deepEqual(changes(list[0], list[0]), []);
});
test('a una receta sin nombre se le propone la más parecida', () => {
  const by = (id) => all.find((f) => f.versions.some((v) => v.id === id));
  assert.equal(suggestion(all, by('d')).name, 'Portra 800');
  assert.equal(suggestion(all, by('c')), null, 'ya tiene nombre');
  assert.deepEqual(alike(all, by('e')), [], 'solo con la misma simulación');
});
test('el filtro abarca todas las versiones o solo una', () => {
  const ctx = { recipes: new Map(list.map((r) => [r.id, r])), albums: new Map() };
  const ids = (c) => photos.filter((p) => matches(p, c, ctx)).map((p) => p.recipe).join();
  assert.equal(ids({ recipe: 'a' }), 'a,b');
  assert.equal(ids({ recipe: 'a', version: 'b' }), 'b');
  assert.equal(ids({ recipe: 'c' }), 'c');
});
test('las estadísticas juntan las versiones', () => {
  const same = list.map((r) => (r.id === 'b' ? { ...r, name: 'Leica X' } : r));
  const s = computeStats(photos, same);
  assert.deepEqual(s.recipes.map((r) => [r.label, r.value])[0], ['Leica X', 2]);
});
