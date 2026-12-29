import test from 'node:test';
import assert from 'node:assert/strict';
import { columns } from '../compare-view.js';

test('la cuadrícula aprovecha el hueco según la proporción de las fotos', () => {
  const same = (n, r) => Array(n).fill(r);
  assert.equal(columns(same(2, 1.5), 1400, 800), 2);
  assert.equal(columns(same(3, 0.67), 1400, 800), 3);
  assert.equal(columns(same(4, 1.5), 1400, 800), 2);
  assert.equal(columns(same(6, 1.5), 1400, 800), 3);
  assert.equal(columns(same(2, 1.5), 600, 1000), 1);
  assert.equal(columns([0.67, 1.5, 1.5, 1.5], 1400, 800), 2); // la primera no decide por todas
});
