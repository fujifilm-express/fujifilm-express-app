import test from 'node:test';
import assert from 'node:assert/strict';
import { WHOLE, around, pointsOf, slide } from '../tone-range.js';
import { cleanEdit } from '../develop.js';

test('los puntos de un rango no se cruzan y conservan su suavidad', () => {
  assert.deepEqual(slide(WHOLE, 1, 120), [70, 120, 255, 255], 'un lado abierto se cierra suave');
  assert.deepEqual(slide([70, 120, 200, 230], 1, 40), [110, 160, 200, 230]);
  assert.deepEqual(slide([70, 120, 200, 230], 1, 200), [150, 200, 200, 230], 'no pasa del otro');
  assert.deepEqual(slide([70, 120, 200, 230], 0, 90), [120, 120, 200, 230]);
  assert.deepEqual(slide([70, 120, 200, 230], 3, -90), [70, 120, 200, 200]);
  assert.deepEqual(slide([70, 120, 200, 230], null, 20), [90, 140, 220, 250], 'entero');
  for (const n of [0, 1, 2, 3, null]) for (const by of [-300, -40, 40, 300]) { const r = slide([70, 120, 200, 230], n, by); assert.ok(r.every((v, i) => v >= 0 && v <= 255 && (!i || v >= r[i - 1])), `${n} ${by}: ${r}`); }
});

test('el rango se guarda con la capa, y los de antes siguen valiendo', () => {
  const kept = (range) => cleanEdit({ masks: [{ type: 'linear', x0: 0, y0: 0, x1: 0, y1: 1, range, tone: { exposure: 1 } }] }).masks[0].range;
  assert.deepEqual(kept([70, 120.4, 200, 230]), [70, 120, 200, 230]);
  assert.equal(kept([0, 0, 255, 255]), undefined, 'todos los tonos');
  assert.equal(kept('lights'), 'lights');
  assert.deepEqual(pointsOf('lights'), [115, 204, 255, 255]);
  for (const bad of [[1, 2, 3], [9, 2, 30, 40], [0, NaN, 3, 4], {}]) assert.throws(() => kept(bad), /Máscara/);
});

test('los tonos tomados de la foto dan un rango con margen, abierto en los extremos', () => {
  assert.deepEqual(around(100, 100), [32, 82, 118, 168]);
  assert.deepEqual(around(80, 150), [12, 62, 168, 218], 'al arrastrar, de lo más oscuro a lo más claro');
  assert.deepEqual(around(235, 240).slice(2), [255, 255], 'una nube coge todas las luces');
  assert.deepEqual(around(10, 12).slice(0, 2), [0, 0]);
});
