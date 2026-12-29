import test from 'node:test';
import assert from 'node:assert/strict';
import { computeStats, speed } from '../public/stats.js';

const photo = (o) => ({ taken: '2026:11:02 08:30:00', lens: 'A', iso: 160, aperture: 8, shutter: '1/250', focal: 35, warnings: [], recipe: 'r', rating: 0, ...o });
const recipes = [{ id: 'r', name: 'Uno' }, { id: 'q', name: 'Dos' }];
const sum = (rows) => rows.reduce((n, r) => n + r.value, 0);

test('velocidad', () => assert.deepEqual(['1/250', '0.5', '2', '1/1.3', null, 'x', '0'].map(speed), [250, 2, 0.5, 1.3, null, null, null]));
test('cada foto cae en un solo tramo, también en los límites', () => {
  const isos = [80, 160, 200, 250, 400, 500, 640, 800, 1000, 1600, 2000, 3200, 4000, 6400, 8000, 51200];
  assert.equal(sum(computeStats(isos.map((iso) => photo({ iso })), recipes).iso), isos.length);
  const shutters = ['30', '1', '1/14', '1/15', '1/29', '1/30', '1/60', '1/125', '1/250', '1/500', '1/1000', '1/2000', '1/4000', '1/32000'];
  assert.equal(sum(computeStats(shutters.map((shutter) => photo({ shutter })), recipes).speed), shutters.length);
});
test('meses sin fotos cuentan como cero, también al cambiar de año', () => {
  const s = computeStats([photo({ taken: '2025:11:30 23:59:00' }), photo({ taken: '2026:02:01 00:00:00' })], recipes);
  assert.deepEqual(s.months.map((m) => [m.label, m.value]), [['nov 2025', 1], ['dic 2025', 0], ['ene 2026', 0], ['feb 2026', 1]]);
  assert.deepEqual([s.hours[0].value, s.hours[23].value, s.days], [1, 1, 2]);
});
test('orden, agrupación en Otras y mediana', () => {
  const s = computeStats(Array.from({ length: 12 }, (_, i) => photo({ lens: `L${i}`, aperture: i % 2 ? 11 : 2.8, iso: i < 6 ? 200 : 400 })), recipes);
  assert.equal(s.lenses.length, 8);
  assert.deepEqual(s.lenses.at(-1), { label: 'Otras (5)', value: 5 });
  assert.deepEqual(s.apertures.map((a) => a.label), ['f/2.8', 'f/11']);
  assert.equal(s.medianIso, 300);
});
test('tasa de elección solo con muestra suficiente', () => {
  const s = computeStats([5, 3, 1, -1, 0].map((rating) => photo({ rating })).concat(photo({ rating: 2 }), photo({ recipe: 'q', rating: 5 })), recipes);
  assert.deepEqual(s.keepRate, [{ label: 'Uno', value: 80, of: 5 }]);
  assert.deepEqual([s.judged, s.kept], [6, 5]);
});
test('fotos sin metadatos y lista vacía', () => {
  const s = computeStats([photo({ taken: null, lens: null, iso: null, aperture: null, shutter: null, focal: null, recipe: null })], recipes);
  assert.deepEqual([s.total, s.days, s.medianIso, s.months.length, s.hours.length, s.iso.length], [1, 0, null, 0, 0, 0]);
  assert.equal(computeStats([], []).total, 0);
});
