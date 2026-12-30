import test from 'node:test';
import assert from 'node:assert/strict';
import { windowOf } from '../retouch-zoom.js';

const crop = { x: 100, y: 50, w: 2000, h: 1000 };
test('entera, la ventana es todo el recorte', () => {
  assert.deepEqual(windowOf(crop, { w: Infinity, h: Infinity }, 0.5, [0.9, 0.1]), { ...crop, at: [0.5, 0.5] });
});
test('ampliada, muestra lo que cabe alrededor del punto y no se sale de la foto', () => {
  assert.deepEqual(windowOf(crop, { w: 800, h: 600 }, 2, [0.5, 0.5]), { x: 900, y: 400, w: 400, h: 300, at: [0.5, 0.5] });
  assert.deepEqual(windowOf(crop, { w: 800, h: 600 }, 2, [5, -5]), { x: 1700, y: 50, w: 400, h: 300, at: [0.9, 0.15] });
  assert.deepEqual(windowOf(crop, { w: 800, h: 3000 }, 1, [0.1, 0.9]), { x: 100, y: 50, w: 800, h: 1000, at: [0.2, 0.5] }, 'si cabe de alto, se ve todo el alto');
});
