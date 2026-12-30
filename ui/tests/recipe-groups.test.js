import test from 'node:test';
import assert from 'node:assert/strict';
import { alike, changes, describe, families, offered, suggestion, versionName } from '../recipe-groups.js';
import { defaults } from '../options.js';
import { matches } from '../filter.js';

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
test('para elegir salen C1–C7 como en la cámara y, de las demás, solo la versión actual', () => {
  const rows = (slots) => offered(all, slots).map((x) => `${x.slot ?? '-'} ${x.recipe.id}`);
  assert.deepEqual(rows([]), ['- b', '- e', '- c'], 'una fila por receta, sin las que no tienen nombre');
  const at = (slot, id) => ({ slot, signature: id });
  assert.deepEqual(rows([at(7, 'e'), at(1, 'a')]), ['1 a', '7 e', '- c'], 'la versión que lleva la cámara, aunque haya otra más reciente');
  assert.deepEqual(rows([at(1, 'a'), at(4, 'b')]), ['1 a', '4 b', '- e', '- c'], 'dos versiones en la cámara se distinguen por su posición');
  assert.deepEqual(rows([{ ...at(2, 'z'), name: 'Otra', settings: {} }]), ['2 z', '- b', '- e', '- c'], 'una que solo está en el planificador');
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
