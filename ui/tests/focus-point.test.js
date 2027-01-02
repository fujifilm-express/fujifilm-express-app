import test from 'node:test';
import assert from 'node:assert/strict';
import { seenAt, setupFocusPoint, sharpest } from '../focus-point.js';

const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 2e-3, `${a} y no ${b}`));
const at = (...a) => seenAt(...a).at, found = { at: [0.25, 0.4], w: 3000, h: 2000 };

test('el punto de enfoque sigue al retoque', () => {
  near(at(found), [0.25, 0.4]);
  near(at(found, { turns: 1 }), [0.6, 0.25]);
  near(at(found, { flip: true }), [0.75, 0.4]);
  near(at(found, { crop: { x: 0.2, y: 0.2, w: 0.5, h: 0.5 } }), [0.1, 0.4]);
  near(at({ ...found, at: [0.5, 0.5] }, { angle: 12, vertical: 30 }), [0.5, 0.5]);
  assert.equal(seenAt(found, { crop: { x: 0.5, y: 0, w: 0.5, h: 1 } }), null, 'fuera del recorte');
});
test('con enfoque por zona se busca en ella lo más nítido', () => {
  const zone = [0.2, 0.3];
  near(seenAt({ ...found, zone }).box, [0.15, 0.25, 0.35, 0.55]);
  near(seenAt({ ...found, zone }, { turns: 1 }).box, [0.45, 0.15, 0.75, 0.35]);
  near(seenAt({ ...found, zone }, { crop: { x: 0.3, y: 0, w: 0.5, h: 1 } }).box, [0, 0.25, 0.1, 0.55]); // solo lo que queda dentro
  assert.equal(seenAt({ ...found, zone }, { crop: { x: 0.5, y: 0, w: 0.5, h: 1 } }), null);
  const luma = Float32Array.from({ length: 160 * 120 }, (_, i) => { const x = i % 160, y = i / 160 | 0; return x > 100 && x < 120 && y > 15 && y < 30 ? (x + y) % 2 * 90 : x; });
  const [x, y] = sharpest(luma, 160, 120);
  assert.ok(Math.abs(x * 160 - 110) < 15 && Math.abs(y * 120 - 22) < 12, `${x}, ${y}`);
  assert.equal(sharpest(new Float32Array(160 * 120).fill(80), 160, 120), null);
});
test('se pide una vez por foto, y nunca a una editada fuera', async () => {
  let asked = 0;
  const focus = setupFocusPoint(async () => { asked++; if (asked === 1) throw new Error('sin disco'); return found; });
  assert.equal(await focus({ id: 'a', kind: 'edited' }), null);
  assert.equal(asked, 0);
  assert.equal(await focus({ id: 'a' }), null, 'si falla, se amplía el centro');
  near((await focus({ id: 'a' })).at, [0.25, 0.4]);
  near((await focus({ id: 'a', edit: { flip: true } })).at, [0.75, 0.4]);
  near((await focus({ id: 'a', edit: { flip: true } }, null, {})).at, [0.25, 0.4]); // la foto sin su retoque
  assert.equal(asked, 2);
});
