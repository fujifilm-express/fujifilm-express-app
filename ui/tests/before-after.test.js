import test from 'node:test';
import assert from 'node:assert/strict';
import { along } from '../before-after.js';

test('la línea sigue al puntero sin salirse de la foto', () => {
  assert.equal(along(300, 100, 800), 0.25);
  assert.equal(along(20, 100, 800), 0);
  assert.equal(along(2000, 100, 800), 1);
  assert.equal(along(50, 0, 0), 0.5, 'sin foto a la vista');
});
