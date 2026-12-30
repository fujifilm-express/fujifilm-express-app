import test from 'node:test';
import assert from 'node:assert/strict';
import { along, visible } from '../before-after.js';

test('la línea sigue al puntero sin salirse de la foto', () => {
  assert.equal(along(300, 100, 800), 0.25);
  assert.equal(along(20, 100, 800), 0);
  assert.equal(along(2000, 100, 800), 1);
  assert.equal(along(50, 0, 0), 0.5, 'sin foto a la vista');
});

test('la línea ocupa la foto que se ve, entera o ampliada', () => {
  const room = { w: 1000, h: 600 };
  assert.deepEqual(visible(room, 1.5, 0), { x: 50, y: 0, w: 900, h: 600, photo: { x: 0, y: 0, w: 900, h: 600 } });
  assert.deepEqual(visible(room, 0.5, 50), { x: 375, y: 50, w: 250, h: 500, photo: { x: 0, y: 0, w: 250, h: 500 } }, 'vertical, con margen');
  assert.deepEqual(visible(room, 1.5, 50, { x: -500, y: -200, w: 3000, h: 2000 }), { x: 0, y: 0, w: 1000, h: 600, photo: { x: -500, y: -200, w: 3000, h: 2000 } }, 'ampliada, se sale');
  assert.deepEqual(visible(room, 1.5, 0, { x: 125, y: -10, w: 750, h: 700 }), { x: 125, y: 0, w: 750, h: 600, photo: { x: 0, y: -10, w: 750, h: 700 } }, 'solo se sale por arriba');
});
