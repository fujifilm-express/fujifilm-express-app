import test from 'node:test';
import assert from 'node:assert/strict';
import { place } from '../loupe-zoom.js';

test('la ampliación centra el punto y no deja bordes vacíos', () => {
  assert.equal(place(1000, 4000, 0.5), -1500);
  assert.equal(place(1000, 4000, 0), 0);
  assert.equal(place(1000, 4000, 1), -3000);
  assert.equal(place(1000, 600, 0.9), 200); // si cabe, va centrada
});
