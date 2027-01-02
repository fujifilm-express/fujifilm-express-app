import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyDetail } from '../detail.js';
import { applyTone } from '../develop.js';
import { applyFocus } from '../focus.js';
import { applyMasks, focusLayers } from '../masks.js';

const run = (px, edit, base, crop) => {
  const d = Uint8ClampedArray.from(px), at = [base, 0, base, crop], long = Math.max(base.w, base.h), masks = edit.masks ?? [];
  applyDetail(d, 4, crop.w, crop.h, long, edit); applyFocus(d, 4, px, crop.w, crop.h, long, focusLayers(edit, ...at, masks)); applyTone(d, 4, edit, { w: crop.w, h: crop.h, long });
  return applyMasks(d, ...at, masks);
};
const opaque = (rgb) => Uint8ClampedArray.from({ length: rgb.length / 3 * 4 }, (_, i) => (i % 4 === 3 ? 255 : rgb[(i >> 2) * 3 + i % 4]));

// El motor en Rust comprueba estos mismos píxeles.
test('el desenfoque y la neblina de las capas dan los píxeles que espera la exportación', () => {
  const f = JSON.parse(readFileSync(new URL('fixtures/focus.json', import.meta.url)));
  for (const { edit, px } of f.cases) assert.deepEqual([...run(opaque(f.px), edit, { w: f.bw, h: f.bh }, { x: f.x, y: f.y, w: f.w, h: f.h })].filter((_, i) => i % 4 < 3), px, JSON.stringify(edit));
});
test('una capa desenfoca solo su zona, y más cuanto más entra', () => {
  const size = { w: 300, h: 100 }, all = { x: 0, y: 0, ...size }, px = new Uint8ClampedArray(300 * 100 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i >> 2) % 2 ? 200 : 60));
  const out = run(px, { masks: [{ type: 'linear', x0: 0.7, y0: 0.5, x1: 0.3, y1: 0.5, tone: { blur: 100 } }] }, size, all), step = (x) => Math.abs(out[(50 * 300 + x) * 4] - out[(50 * 300 + x + 1) * 4]);
  assert.equal(step(20), 140); assert.ok(step(280) < 12); assert.ok(step(120) > step(150) && step(150) >= step(200));
});
test('la neblina aclara junto a las luces y deja lo oscuro casi igual', () => {
  const size = { w: 400, h: 60 }, all = { x: 0, y: 0, ...size }, px = new Uint8ClampedArray(400 * 60 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i >> 2) % 400 < 100 ? 240 : 20));
  const out = run(px, { mist: 100 }, size, all), at = (x) => out[(30 * 400 + x) * 4];
  assert.ok(at(50) <= 255 && at(104) > at(140) + 10 && at(140) >= at(390)); assert.ok(at(390) - 20 <= 3, `${at(390)}`);
});
