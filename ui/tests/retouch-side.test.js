import test from 'node:test';
import assert from 'node:assert/strict';
import { bins, lost, markLost, top } from '../histogram.js';
import { trail } from '../sliders.js';
import { nearby } from '../film-strip.js';
import { marking } from '../spread-view.js';

test('el histograma cuenta cada canal por separado', () => {
  const px = new Uint8ClampedArray(4 * 100); // negro
  for (let i = 0; i < 25; i++) px.set([255, 128, 0, 255], i * 4);
  const [r, g, b] = bins(px);
  assert.deepEqual([r[0], r[127], g[64], b[0]], [75, 25, 25, 100]);
  assert.equal(top([r, g, b]), 25); // sin los extremos
  const big = bins(new Uint8ClampedArray(4 * 500000)).map((x) => x[0]);
  assert.ok(big.every((n) => n >= 40000 && n < 90000));
});
test('la barra se llena desde el cero, o desde el principio si no lo tiene', () => {
  assert.deepEqual([trail(-100, 100, 0), trail(-100, 100, 50), trail(-100, 100, -100), trail(0, 100, 25)], [[50, 50], [50, 75], [0, 50], [0, 25]]);
  assert.equal(trail(0.5, 30, 0.5)[0], 0);
});
test('la tira enseña las fotos de alrededor', () => {
  const list = Array.from({ length: 200 }, (_, i) => i);
  assert.deepEqual([nearby(list, 100)[0], nearby(list, 100).length, nearby(list, 3)[0], nearby(list, 199).at(-1)], [70, 61, 0, 199]);
});

test('lo quemado y lo negro se detectan y se señalan, sin contar lo que queda fuera de la foto', () => {
  const px = () => Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 255, 255, 80, 0, 255, 0, 0, 0, 0]);
  assert.deepEqual([lost(px()), lost(px().slice(8))], [[true, true], [false, false]]);
  const one = px(); markLost(one, false, true);
  assert.deepEqual([...one], [255, 40, 40, 255, 0, 0, 0, 255, 255, 80, 0, 255, 0, 0, 0, 0]);
  const both = px(); markLost(both, true, true);
  assert.deepEqual([...both.slice(4, 8), ...both.slice(12)], [40, 110, 255, 255, 0, 0, 0, 0]);
});

test('las fotos de la tira se marcan de una en una o por tramos, y la abierta nunca', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'], mark = (marks, id, o) => [...marking(new Set(marks), ids, id, { current: 'a', ...o })];
  assert.deepEqual(mark([], 'c', { from: 'a' }), ['c']);
  assert.deepEqual(mark(['c'], 'c', { from: 'c' }), []);
  assert.deepEqual(mark([], 'c', { from: 'a', range: true }), ['b', 'c']);
  assert.deepEqual(mark(['e'], 'c', { from: 'e', range: true }), ['e', 'c', 'd']);
  assert.deepEqual(mark([], 'b', { from: 'ya no está', range: true }), ['b']);
});
