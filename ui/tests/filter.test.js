import test from 'node:test';
import assert from 'node:assert/strict';
import { matches, sortByDate, calendarMonths } from '../filter.js';

const photo = (o) => ({ id: 'x', name: 'DSCF0001', folder: '2026/2026-11-28', taken: '2026:11:28 16:42:00', lens: 'XF35', camera: 'X-T4', iso: 160, rating: 0, warnings: [], recipe: 'r', albums: [], tags: [], ...o });
const ctx = { recipes: new Map([['r', { id: 'r', name: 'Verano', settings: { simulation: 'Acros+R' } }]]),
  albums: new Map([[1, { id: 1, name: 'Cádiz', rule: null }], [2, { id: 2, name: 'Top', rule: { rating: '4', sim: 'Acros+R' } }]]) };

test('buscador: sin acentos, por fecha, receta, etiqueta y álbum', () => {
  const p = photo({ tags: ['Atardecer'], albums: [1] });
  for (const q of ['dscf0001', '28 noviembre', 'sabado', '2026-11', 'ACROS verano', 'atardecer', 'cadiz', 'xf35']) assert.ok(matches(p, { text: q }, ctx), q);
  assert.ok(!matches(photo({ name: 'DSCF2811', taken: '2026:11:06 10:00:00', folder: '' }), { text: '28 noviembre' }, ctx));
  for (const q of ['29 noviembre', 'cadiz diciembre', 'velvia']) assert.ok(!matches(p, { text: q }, ctx), q);
});
test('álbumes manuales, automáticos y rango de fechas', () => {
  assert.ok(matches(photo({ albums: [1] }), { album: 1 }, ctx));
  assert.ok(!matches(photo(), { album: 1 }, ctx));
  assert.ok(matches(photo({ rating: 5 }), { album: 2 }, ctx));
  assert.ok(!matches(photo({ rating: 3 }), { album: 2 }, ctx));
  assert.ok(!matches(photo({ rating: 5 }), { album: 2, text: 'velvia' }, ctx));
  assert.ok(!matches(photo(), { album: 99 }, ctx));
  assert.ok(matches(photo(), { from: '2026-11-28', to: '2026-11-28' }, ctx));
  assert.ok(!matches(photo(), { from: '2026-11-29' }, ctx));
  assert.ok(!matches(photo({ taken: null }), { to: '2027-01-01' }, ctx));
});
test('orden y calendario', () => {
  const list = [photo({ id: 'a', taken: '2026:11:01 10:00:00' }), photo({ id: 'n', taken: null }), photo({ id: 'b', taken: '2026:11:30 10:00:00' }), photo({ id: 'c', taken: '2024:02:29 10:00:00' })];
  assert.deepEqual(sortByDate(list).map((p) => p.id), ['b', 'a', 'c', 'n']);
  assert.deepEqual(sortByDate(list, true).map((p) => p.id), ['c', 'a', 'b', 'n']);
  const months = calendarMonths(list);
  assert.deepEqual(months.map((m) => [m.month, m.blanks, m.days.length]), [['2026-11', 6, 30], ['2024-02', 3, 29]]); // 1 nov 2026 domingo, 1 feb 2024 jueves
  assert.equal(months[0].days[29].photos[0].id, 'b');
});
test('origen: editadas u originales', () => {
  assert.ok(matches(photo({ edited: true }), { edited: 'yes' }, ctx));
  assert.ok(!matches(photo(), { edited: 'yes' }, ctx));
  assert.ok(matches(photo(), { edited: 'no' }, ctx) && !matches(photo({ edited: true }), { edited: 'no' }, ctx));
});
