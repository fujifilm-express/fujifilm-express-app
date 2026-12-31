import test from 'node:test';
import assert from 'node:assert/strict';
import { trail, typed } from '../sliders.js';

test('la barra se rellena desde el cero', () => {
  assert.deepEqual(trail(-100, 100, 50), [50, 75]);
  assert.deepEqual(trail(0, 100, 30), [0, 30]);
});
test('un valor escrito admite coma, signo y tanto por ciento, y no se sale de los límites', () => {
  assert.deepEqual(['1,5', '−0.7', '+20 %', '900', ' '].map((t) => typed(t, -2, 100)), [1.5, -0.7, 20, 100, null]);
  assert.equal(typed('hola', 0, 1), null);
});
