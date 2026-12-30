import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanEdit, geometryOnly, portable, restyle, toneOnly } from '../develop.js';
import { MAX_MASKS, applyMasks, placing, readMap, toneWeight, weigher } from '../masks.js';

const linear = { type: 'linear', x0: 0.5, y0: 0.2, x1: 0.5, y1: 0.8, tone: { exposure: 1 } };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ${b}`);

// El motor en Rust comprueba estos mismos valores: la vista previa y el JPEG exportado deben coincidir.
test('los pesos son los que usa la exportación', () => {
  const { areas, tones } = JSON.parse(readFileSync(new URL('fixtures/masks.json', import.meta.url)));
  for (const { w, h, mask, map, points } of areas) { const f = weigher(mask, w, h, map); for (const [x, y, v] of points) near(f(x, y), v, 0.001); }
  for (const [range, l, v] of tones) near(toneWeight(range, l), v, 0.001);
});
test('cada máscara actúa donde debe y la inversa es lo contrario', () => {
  const f = weigher(linear, 300, 200), g = weigher({ ...linear, invert: true }, 300, 200);
  assert.deepEqual([f(10, 10), f(10, 190), f(150, 100)], [1, 0, 0.5]);
  for (const y of [10, 77, 190]) near(f(5, y) + g(5, y), 1);
  const c = weigher({ type: 'radial', x: 0.5, y: 0.5, rx: 0.1, ry: 0.1, angle: 0, feather: 0.5 }, 300, 200);
  assert.deepEqual([c(150, 100), c(150, 140), c(185, 100)], [1, 0, 0]);
});
test('un trazo que sigue creciendo da lo mismo que uno entero, y el borrador quita', () => {
  const whole = { type: 'brush', strokes: [{ r: 0.05, soft: 0.5, p: [0.2, 0.2, 0.6, 0.5, 0.8, 0.2] }] };
  const live = { type: 'brush', strokes: [{ r: 0.05, soft: 0.5, p: [0.2, 0.2] }] };
  weigher(live, 300, 200);
  live.strokes[0].p.push(0.6, 0.5); weigher(live, 300, 200); live.strokes[0].p.push(0.8, 0.2);
  const a = weigher(whole, 300, 200), b = weigher(live, 300, 200);
  for (let x = 0; x < 300; x += 7) for (let y = 0; y < 200; y += 7) near(a(x, y), b(x, y));
  assert.equal(a(180, 100), 1);
  whole.strokes.push({ r: 0.1, soft: 0, erase: true, p: [0.6, 0.5] });
  assert.equal(weigher(whole, 300, 200)(180, 100), 0);
});
test('la vista y la foto se corresponden con giro, enderezado y recorte', () => {
  const v = placing({ w: 300, h: 200 }, 93, { w: 180, h: 270 }, { x: 20, y: 30, w: 100, h: 90 }), [x, y] = v.toView(120, 80), back = v.toBase(x, y);
  near(back[0], 120); near(back[1], 80);
  const quarter = placing({ w: 300, h: 200 }, 90, { w: 200, h: 300 }, { x: 0, y: 0, w: 200, h: 300 }).toBase(200, 0);
  near(quarter[0], 0); near(quarter[1], 0);
});
test('aclara solo su zona y sus tonos, sin tocar la transparencia', () => {
  const run = (mask) => applyMasks(Uint8ClampedArray.from({ length: 4 * 20 * 4 }, (_, i) => (i % 4 === 3 ? 7 : (i >> 2) % 4 < 2 ? 40 : 230)), { w: 4, h: 20 }, 0, { w: 4, h: 20 }, { x: 0, y: 0, w: 4, h: 20 }, [mask]);
  const all = run(linear), last = 4 * 19 * 4;
  assert.ok(all[0] > 50 && all[last] === 40 && all[3] === 7);
  const lights = run({ ...linear, range: 'lights' });
  assert.ok(lights[0] === 40 && lights[8] > 230);
});
test('una capa oculta no hace nada y la intensidad la reparte', () => {
  const run = (mask) => applyMasks(new Uint8ClampedArray(4 * 4 * 20).fill(100), { w: 4, h: 20 }, 0, { w: 4, h: 20 }, { x: 0, y: 0, w: 4, h: 20 }, [mask])[0];
  const full = run(linear), half = run({ ...linear, amount: 0.5 });
  assert.equal(run({ ...linear, off: true }), 100);
  assert.equal(run({ ...linear, amount: 0 }), 100);
  near(half - 100, (full - 100) / 2, 1);
  assert.deepEqual(cleanEdit({ masks: [{ ...linear, off: true, amount: 0.5 }, { ...linear, off: false, amount: 1 }] }).masks, [{ ...linear, off: true, amount: 0.5 }, linear]);
  assert.throws(() => cleanEdit({ masks: [{ ...linear, amount: 'x' }] }), /Máscara/);
  const sky = { type: 'auto', what: 'sky', strokes: [], tone: { exposure: 1 } };
  assert.deepEqual(portable({ masks: [{ ...sky, off: true }] }), {});
});
test('se validan y se guardan solo las que cambian algo', () => {
  const e = cleanEdit({ exposure: 0.5, masks: [linear, { ...linear, tone: {} }, { type: 'brush', strokes: [], tone: { contrast: 5 } }] });
  assert.deepEqual(e, { exposure: 0.5, masks: [linear] });
  assert.equal(cleanEdit({ masks: [{ ...linear, tone: { exposure: 0 } }] }), null);
  for (const bad of [{ type: 'otra', tone: { exposure: 1 } }, { ...linear, x0: NaN }, { ...linear, range: 'x' }, { type: 'brush', strokes: [{ r: 0.1, soft: 1, p: [1] }], tone: { exposure: 1 } }]) assert.throws(() => cleanEdit({ masks: [bad] }), /Máscara/);
  assert.throws(() => cleanEdit({ masks: Array(MAX_MASKS + 1).fill(linear) }), /máscaras/);
  assert.deepEqual([toneOnly(e), geometryOnly({ ...e, turns: 1 })], [{ exposure: 0.5 }, { turns: 1 }]);
});
test('una máscara automática cubre lo que encontró el motor, y el borrador la corrige', () => {
  const map = readMap(Uint8Array.from([2, 0, 1, 0, 255, 0]).buffer), sky = { type: 'auto', what: 'sky', strokes: [], tone: { exposure: 1 } };
  assert.deepEqual([map.w, map.h, [...map.v]], [2, 1, [255, 0]]);
  const f = weigher(sky, 200, 100, map);
  assert.deepEqual([f(10, 50), f(100, 50), f(190, 50)], [1, 0.5, 0]);
  assert.equal(weigher({ ...sky, strokes: [{ r: 0.5, soft: 0, erase: true, p: [0.2, 0.5] }] }, 200, 100, map)(10, 50), 0);
  assert.deepEqual(cleanEdit({ masks: [sky] }).masks, [sky]);
  assert.throws(() => cleanEdit({ masks: [{ ...sky, what: 'otra' }] }));
});
test('un estilo cambia la luz, el color y lo automático, y respeta lo propio de la foto', () => {
  for (const { own, look, want } of JSON.parse(readFileSync(new URL('fixtures/looks.json', import.meta.url)))) assert.deepEqual(cleanEdit(restyle(own, look)), want);
  assert.deepEqual(portable({ exposure: 0, turns: 1, masks: [{ type: 'brush', strokes: [], tone: { exposure: 1 } }] }), {}, 'nada que llevar');
});
test('si en la foto no hay cielo, su máscara no hace nada, ni invertida', () => {
  const data = Uint8ClampedArray.from([100, 100, 100, 255]), m = { type: 'auto', what: 'sky', strokes: [], invert: true, tone: { exposure: 1 } }, one = { w: 1, h: 1 }, crop = { x: 0, y: 0, w: 1, h: 1 };
  assert.deepEqual([...applyMasks(data, one, 0, one, crop, [m])], [100, 100, 100, 255]);
});
