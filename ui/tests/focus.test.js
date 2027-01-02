import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyDetail } from '../detail.js';
import { applyTone } from '../develop.js';
import { applyFocus } from '../focus.js';
import { applyMasks, focusLayers } from '../masks.js';

const run = (px, edit, base, crop, maps = {}) => {
  const d = Uint8ClampedArray.from(px), at = [base, 0, base, crop], long = Math.max(base.w, base.h), masks = edit.masks ?? [];
  applyDetail(d, 4, crop.w, crop.h, long, edit); applyFocus(d, 4, px, crop.w, crop.h, long, focusLayers(edit, ...at, masks, maps)); applyTone(d, 4, edit, { w: crop.w, h: crop.h, long });
  return applyMasks(d, ...at, masks, null, maps);
};
const opaque = (rgb) => Uint8ClampedArray.from({ length: rgb.length / 3 * 4 }, (_, i) => (i % 4 === 3 ? 255 : rgb[(i >> 2) * 3 + i % 4]));

// El motor en Rust comprueba estos mismos píxeles.
test('el desenfoque y la neblina de las capas dan los píxeles que espera la exportación', () => {
  const f = JSON.parse(readFileSync(new URL('fixtures/focus.json', import.meta.url)));
  for (const { edit, px, map } of f.cases) assert.deepEqual([...run(opaque(f.px), edit, { w: f.bw, h: f.bh }, { x: f.x, y: f.y, w: f.w, h: f.h }, map && { [map.what]: map })].filter((_, i) => i % 4 < 3), px, JSON.stringify(edit));
});
test('una capa desenfoca solo su zona, y más cuanto más entra', () => {
  const size = { w: 300, h: 100 }, all = { x: 0, y: 0, ...size }, px = new Uint8ClampedArray(300 * 100 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i >> 2) % 2 ? 200 : 60));
  const out = run(px, { masks: [{ type: 'linear', x0: 0.7, y0: 0.5, x1: 0.3, y1: 0.5, tone: { blur: 100 } }] }, size, all), step = (x) => Math.abs(out[(50 * 300 + x) * 4] - out[(50 * 300 + x + 1) * 4]);
  assert.equal(step(20), 140); assert.ok(step(280) < 12); assert.ok(step(120) > step(150) && step(150) >= step(200));
});
// Antes, el blanco de la figura se derramaba sobre el fondo y dejaba un cerco de hasta 56 niveles.
test('un fondo desenfocado no coge el color de la figura que tiene delante', () => {
  const w = 400, h = 60, size = { w, h }, all = { x: 0, y: 0, ...size }, inside = (x) => x >= 150 && x < 250, map = { w, h, v: Uint8Array.from({ length: w * h }, (_, i) => (inside(i % w) ? 255 : 0)) };
  const px = new Uint8ClampedArray(w * h * 4).map((_, i) => (i % 4 === 3 ? 255 : inside((i >> 2) % w) ? 240 : 60 + (i >> 2) % 2 * 40));
  const out = run(px, { masks: [{ type: 'auto', what: 'subject', strokes: [], invert: true, tone: { blur: 100 } }] }, size, all, { subject: map }), at = (x) => out[(30 * w + x) * 4];
  for (let x = 0; x < 148; x++) assert.ok(Math.abs(at(x) - 80) < 8, `${x}: ${at(x)}`);
  for (let x = 155; x < 245; x++) assert.equal(at(x), 240);
});
test('la neblina aclara junto a las luces y deja lo oscuro casi igual', () => {
  const size = { w: 400, h: 60 }, all = { x: 0, y: 0, ...size }, px = new Uint8ClampedArray(400 * 60 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i >> 2) % 400 < 100 ? 240 : 20));
  const out = run(px, { mist: 100 }, size, all), at = (x) => out[(30 * 400 + x) * 4];
  assert.ok(at(50) <= 255 && at(104) > at(140) + 10 && at(140) >= at(390)); assert.ok(at(390) - 20 <= 3, `${at(390)}`);
});
test('quitar ruido en una capa se lleva las motas, y solo de su zona', () => {
  const size = { w: 300, h: 100 }, all = { x: 0, y: 0, ...size }, px = new Uint8ClampedArray(300 * 100 * 4).map((_, i) => (i % 4 === 3 ? 255 : 90)), spot = (x) => (50 * 300 + x) * 4;
  for (const x of [20, 280]) px.fill(125, spot(x), spot(x) + 3);
  const masks = [{ type: 'linear', x0: 0.6, y0: 0.5, x1: 0.4, y1: 0.5, tone: { denoise: 90 } }], out = run(px, { masks }, { w: 2400, h: 800 }, { ...all, x: 1050, y: 350 });
  const both = [out[spot(20)], out[spot(280)]].sort((a, b) => a - b); assert.ok(both[0] < 118 && both[1] > both[0], `${both}`);
});
