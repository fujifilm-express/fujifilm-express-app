import test from 'node:test';
import assert from 'node:assert/strict';
import { kindOf, placed, ratioOf, swapped, tilt } from '../crop-view.js';

const frame = { w: 3000, h: 2000 }, tall = { w: 2000, h: 3000 };
const near = (a, b) => { for (const k in b) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, `${k}: ${a[k]} y no ${b[k]}`); };
const shape = (c, f) => c.w * f.w / (c.h * f.h);

test('cada proporción sale de pie o tumbada, en cualquier foto', () => {
  for (const f of [frame, tall]) for (const [kind, long] of [['4:5', 1.25], ['1:1', 1], ['9:16', 16 / 9], ['original', 1.5]]) for (const wide of [true, false]) {
    const c = placed(ratioOf(kind, wide, f));
    assert.ok(Math.abs(shape(c, f) - (wide ? long : 1 / long)) < 1e-9);
    assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= 1 + 1e-9 && c.y + c.h <= 1 + 1e-9 && Math.max(c.w, c.h) === 1);
  }
  assert.equal(ratioOf('', true, frame), null);
  near(placed(ratioOf('1:1', true, frame), { x: 0.6, y: 0, w: 0.4, h: 1 }), { x: 1 / 3, y: 0, w: 2 / 3, h: 1 }); // se queda cerca de donde estaba
});
test('cambiar entre tumbado y de pie conserva el centro y el tamaño si cabe', () => {
  const c = { x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, s = swapped(c, frame);
  near({ x: s.x + s.w / 2, y: s.y + s.h / 2, r: shape(s, frame) }, { x: 0.5, y: 0.5, r: 1 / shape(c, frame) });
  near(swapped(s, frame), c);
  near(swapped(null, frame), { y: 0, h: 1, w: 4 / 9 });
});
test('la proporción de un recorte guardado se reconoce', () => {
  assert.equal(kindOf(placed(ratioOf('4:5', false, frame)), frame), '4:5');
  assert.equal(kindOf({ x: 0, y: 0, w: 0.9, h: 0.3 }, frame), '');
  assert.deepEqual([kindOf({ x: 0, y: 0, w: 0.5, h: 0.5 }, frame), kindOf({ x: 0, y: 0, w: 0.5, h: 0.5 }, frame, '2:3')], ['original', '2:3']);
});
test('el nivel mide el desvío hasta el eje más cercano, se trace como se trace', () => {
  for (const [dx, dy, t] of [[100, 0, 0], [100, 100 * Math.tan(Math.PI / 36), 5], [-100, -100 * Math.tan(Math.PI / 36), 5], [0, 80, 0], [-100 * Math.tan(Math.PI / 36), 100, 5]]) assert.ok(Math.abs(tilt(dx, dy) - t) < 1e-9, `${dx},${dy}`);
});
