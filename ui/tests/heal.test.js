import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanEdit, geometryOnly, portable, restyle } from '../develop.js';
import { MAX_SPOTS, findSource, heal } from '../heal.js';

const W = 200, H = 140, spot = { x: 0.5, y: 0.5, r: 0.05 };
/** Un cielo en degradado con grano suave, un borde oscuro a la derecha y, si se pide, una mancha en el centro. */
const sky = (dirty) => { const d = new Uint8ClampedArray(W * H * 4).fill(255); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) d[(y * W + x) * 4 + c] = (x > 150 ? 20 : 120 + x / 4 + y / 3 + c * 10) + (x * 7919 + y * 104729) % 3 - (dirty && Math.hypot(x - 100, y - 70) < 6 ? 60 : 0); return d; };

// El motor en Rust comprueba estos mismos píxeles.
test('el corrector da los píxeles que espera la exportación', () => {
  const f = JSON.parse(readFileSync(new URL('fixtures/heal.json', import.meta.url)));
  for (const { edit, px } of f.cases) {
    const d = Uint8ClampedArray.from(f.px);
    heal(d, 3, f.w, f.h, edit.spots);
    assert.deepEqual([...d], px);
  }
});
test('una mancha en el cielo desaparece sin dejar marca', () => {
  const d = sky(true), clean = sky(false);
  heal(d, 4, W, H, [{ ...spot, ...findSource(d, 4, W, H, spot) }]);
  for (let i = 0; i < d.length; i++) assert.ok(Math.abs(d[i] - clean[i]) <= 4, `${i}: ${d[i]} y ${clean[i]}`);
});
test('el trozo que tapa se busca lejos del borde, de otras manchas y dentro de la foto', () => {
  const d = sky(true), near = { x: 0.7, y: 0.5, r: 0.04 }, other = { x: 0.6, y: 0.5, r: 0.05 }, found = findSource(d, 4, W, H, near, [other]);
  assert.ok(found.fx * W < 150 - 8, JSON.stringify(found));
  assert.ok(Math.hypot((found.fx - 0.6) * W, (found.fy - 0.5) * H) >= 18);
  const corner = findSource(d, 4, W, H, { x: 0, y: 1, r: 0.08 });
  assert.ok(corner.fx > 0.07 && corner.fy < 0.9);
});
test('las correcciones son de cada foto: no van en los estilos y se quedan al aplicar uno', () => {
  const spots = [{ ...spot, fx: 0.6, fy: 0.5 }];
  assert.deepEqual(cleanEdit({ spots }), { spots });
  assert.equal(cleanEdit({ spots: [] }), null);
  assert.deepEqual(portable({ exposure: 1, spots }), { exposure: 1 });
  assert.deepEqual(restyle({ exposure: 1, spots }, { contrast: 5 }), { spots, contrast: 5 });
  assert.deepEqual(geometryOnly({ exposure: 1, spots }), { spots });
  assert.throws(() => cleanEdit({ spots: [spot] }));
  assert.throws(() => cleanEdit({ spots: Array(MAX_SPOTS + 1).fill(spots[0]) }));
});
