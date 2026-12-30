import assert from 'node:assert/strict';
import test from 'node:test';
import { slot, within } from '../split.js';

test('cada tamaño se recuerda aparte en las pantallas muy anchas', () => {
  assert.equal(slot('left', 1536), 'size-left');
  assert.equal(slot('left', 1920), 'size-left');
  assert.equal(slot('left', 3440), 'size-left-wide');
});
test('un panel no se queda sin sitio ni se come la pantalla', () => {
  assert.equal(within(20, 180, 600), 180);
  assert.equal(within(900.4, 180, 600), 600);
  assert.equal(within(300.6, 180, 600), 301);
});
