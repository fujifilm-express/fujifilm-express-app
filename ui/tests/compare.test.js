import test from 'node:test';
import assert from 'node:assert/strict';
import { columns, longSides } from '../compare-view.js';

test('la cuadrícula aprovecha el hueco según la proporción de las fotos', () => {
  const same = (n, r) => Array(n).fill(r);
  assert.equal(columns(same(2, 1.5), 1400, 800), 2);
  assert.equal(columns(same(3, 0.67), 1400, 800), 3);
  assert.equal(columns(same(4, 1.5), 1400, 800), 2);
  assert.equal(columns(same(6, 1.5), 1400, 800), 3);
  assert.equal(columns(same(2, 1.5), 600, 1000), 1);
  assert.equal(columns([0.67, 1.5, 1.5, 1.5], 1400, 800), 2); // la primera no decide por todas
});

test('una vertical sale a la misma escala que las horizontales', () => {
  const mixed = [1.5, 1.5, 1.5, 2 / 3];
  assert.equal(columns(mixed, 3420, 1290), 4);
  assert.deepEqual(longSides(mixed, 850, 1240), [850, 850, 850, 850]); // la vertical sola llegaría a 1240
  assert.deepEqual(longSides(mixed, 700, 380), [570, 570, 570, 380]); // en celdas bajas no encoge a las demás
  assert.deepEqual(longSides([1.5, 2 / 3], 850, 1240), [850, 850]);
});
