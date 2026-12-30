import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTone, cleanEdit, restyle, toneOnly } from '../develop.js';
import { cleanCurve, curveAt } from '../tone-curve.js';

test('una curva se ordena, siempre crece y desaparece si no cambia nada', () => {
  assert.equal(cleanCurve([[0, 0], [100, 100], [255, 255]]), null);
  assert.equal(cleanCurve([[9, 9]]), null);
  assert.deepEqual(cleanCurve([[255, 200], [0, 40.4], [128, 20], [128, 90], [300, 9]]), [[0, 40], [128, 40], [255, 200]]);
  for (const bad of ['x', [[0, 0], [1]], [[0, 'a'], [1, 2]], Array(9).fill([0, 0])]) assert.throws(() => cleanCurve(bad));
});
test('pasa por sus puntos y nunca baja, ni con los puntos más forzados', () => {
  for (const points of [[[0, 0], [64, 50], [192, 206], [255, 255]], [[0, 0], [10, 0], [14, 255], [255, 255]], [[20, 30], [100, 31], [104, 200], [240, 201]]]) {
    const at = curveAt(points);
    for (const [x, y] of points) assert.ok(Math.abs(at(x) - y) < 1e-9);
    for (let v = 0.5; v <= 255; v += 0.5) assert.ok(at(v) >= at(v - 0.5) - 1e-9 && at(v) >= points[0][1] && at(v) <= points.at(-1)[1] + 1e-9);
  }
});
test('va en los estilos y se aplica a los píxeles', () => {
  const curve = [[0, 28], [255, 242]], edit = cleanEdit({ curve });
  assert.deepEqual(edit, { curve });
  assert.deepEqual(toneOnly({ curve, angle: 2 }), { curve });
  assert.deepEqual(restyle({ angle: 2, curve: [[0, 9], [255, 255]] }, edit), { angle: 2, curve });
  assert.deepEqual([...applyTone(Uint8Array.from([0, 0, 0, 255, 255, 255]), 3, edit)], [28, 28, 28, 242, 242, 242]);
});
