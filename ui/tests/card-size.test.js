import test from 'node:test';
import assert from 'node:assert/strict';
import { widthFor } from '../card-size.js';

test('con el ancho calculado caben justo esas columnas', () => {
  for (const room of [700, 1069, 3170]) for (const gap of [8, 12]) for (let n = 1; n <= 15; n++) {
    const w = widthFor(n, room, gap);
    assert.equal(Math.floor((room + gap) / (w + gap)), n, `${n} en ${room}`);
  }
});
