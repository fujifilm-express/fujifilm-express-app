import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMasks, toneWeight } from '../masks.js';
import { cellOf, softened } from '../tone-soft.js';

const table = (range) => Float32Array.from({ length: 1021 }, (_, i) => toneWeight(range, i / 4));
const grey = (list) => Uint8ClampedArray.from(list.flatMap((v) => [v, v, v, 255]));
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what ?? ''} ${a} ${b}`);

// El motor en Rust comprueba estos mismos valores: la vista previa y el JPEG exportado deben coincidir.
test('los pesos suavizados son los que usa la exportación', () => {
  for (const { w, h, long, range, grey: g, weights } of JSON.parse(readFileSync(new URL('fixtures/soft.json', import.meta.url)))) {
    softened(grey(g), 4, w, h, long, table(range)).forEach((v, i) => near(v, weights[i], 0.001, i));
  }
});
test('el borde entre lo oscuro y lo claro no se queda con un contorno', () => {
  // De 30 a 240 en ocho píxeles, que pasan por los tonos elegidos sin ser de ellos.
  const w = 120, h = 60, range = [110, 130, 150, 170], px = Array.from({ length: w * h }, (_, i) => Math.round(30 + 210 * Math.min(1, Math.max(0, (i % w - 56) / 8))));
  const hard = px.map((v) => toneWeight(range, v)), soft = softened(grey(px), 4, w, h, 1600, table(range));
  assert.equal(Math.max(...hard), 1);
  assert.ok(Math.max(...soft) < 0.3, String(Math.max(...soft)));
});
test('lo liso conserva su peso y un borde elegido no mancha lo de al lado', () => {
  const w = 120, h = 60, range = [150, 170, 255, 255], px = Array.from({ length: w * h }, (_, i) => (i % w < 60 ? 40 : 220));
  const soft = softened(grey(px), 4, w, h, 1600, table(range));
  for (const [x, tol] of [[5, 0.02], [50, 0.02], [59, 0.1]]) near(soft[30 * w + x], 0, tol, x);
  for (const [x, tol] of [[60, 0.1], [70, 0.02], [115, 0.02]]) near(soft[30 * w + x], 1, tol, x);
  near(softened(grey(Array(w * h).fill(160)), 4, w, h, 1600, table(range))[700], toneWeight(range, 160), 1e-6);
});
test('la celda crece con la foto y una capa con tonos sigue en su sitio', () => {
  assert.deepEqual([20, 1600, 6240].map(cellOf), [1, 4, 16]);
  const size = { w: 12, h: 8 }, m = { type: 'tones', range: 'darks', tone: { exposure: 1 } };
  const out = applyMasks(grey(Array.from({ length: 96 }, (_, i) => (i % 12 < 6 ? 30 : 230))), size, 0, size, { x: 0, y: 0, ...size }, [m]);
  assert.ok(out[0] > 35 && out[11 * 4] === 230);
});
