import assert from 'node:assert/strict';
import test from 'node:test';
const { remaining } = await import('../import-view.js');

test('el tiempo que falta sale del ritmo reciente, y se calla si no lo sabe', () => {
  const at = (s, mb) => ({ at: s * 1000, bytes: mb * 1e6 });
  assert.equal(remaining([], 1e9), '');
  assert.equal(remaining([at(0, 0), at(1, 40)], 1e9), '', 'demasiado pronto');
  assert.equal(remaining([at(0, 50), at(10, 50)], 1e9), '', 'parado');
  assert.match(remaining([at(0, 0), at(10, 400)], 19.2e9), /\b8 min/);
  assert.match(remaining([at(0, 0), at(10, 400)], 1e9), /menos de un minuto/);
});
