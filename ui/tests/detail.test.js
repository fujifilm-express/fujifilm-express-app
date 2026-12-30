import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { autoLight, neutral } from '../auto-light.js';
import { applyDetail, applyEffects, blur } from '../detail.js';
import { applyTone, cleanEdit, cleanTone, portable, toneTables } from '../develop.js';

// El motor en Rust comprueba estos mismos píxeles.
test('detalle y efectos dan los píxeles que espera la exportación', () => {
  const f = JSON.parse(readFileSync(new URL('fixtures/detail.json', import.meta.url)));
  for (const { edit, long, px } of f.cases) {
    const d = Uint8ClampedArray.from(f.px), win = { x: f.x, y: f.y, w: f.w, h: f.h };
    applyDetail(d, 3, f.w, f.h, long, edit); applyTone(d, 3, edit); applyEffects(d, 3, win, win, long, edit);
    assert.deepEqual([...d], px, JSON.stringify(edit));
  }
});
test('el desenfoque no cambia lo liso ni la media', () => {
  assert.ok(blur(new Float32Array(600).fill(90), 30, 20, 7).every((v) => Math.abs(v - 90) < 0.01));
});
test('la viñeta y el grano caen en el mismo sitio al ampliar una parte', () => {
  const area = { x: 10, y: 5, w: 90, h: 60 }, e = { vignette: -60, grain: 80 }, whole = new Uint8ClampedArray(90 * 60 * 4).fill(120), part = new Uint8ClampedArray(20 * 10 * 4).fill(120);
  applyEffects(whole, 4, area, area, 200, e);
  applyEffects(part, 4, { x: 40, y: 25, w: 20, h: 10 }, area, 200, e);
  for (let y = 0; y < 10; y++) for (let x = 0; x < 20; x++) assert.ok(Math.abs(part[(y * 20 + x) * 4] - whole[((y + 20) * 90 + x + 30) * 4]) <= 1);
  assert.ok(whole[0] < 60 && whole[3] === 120);
});
test('las curvas no invierten tonos ni con blancos y negros al máximo', () => {
  for (const whites of [-100, 100]) for (const blacks of [-100, 100]) for (const contrast of [-100, 0, 100]) for (const highlights of [-100, 100]) for (const t of toneTables({ whites, blacks, contrast, highlights, shadows: -highlights })) t.forEach((v, i) => assert.ok(!i || v >= t[i - 1] - 1e-4));
});
test('las capas llevan todo menos la viñeta y el grano; los estilos, todo', () => {
  const all = { whites: 10, vibrance: 20, clarity: 30, sharpen: 40, denoise: 50, blur: 60, mist: 30, vignette: -60, grain: 70, mix: { blue: [10, 0, 0] }, curve: [[0, 20], [255, 255]] }, { vignette, grain, ...own } = all;
  assert.deepEqual(cleanTone(all), own);
  assert.deepEqual(portable(cleanEdit(all)), all);
  assert.equal(cleanEdit({ sharpen: -30, grain: 0 }), null);
});
test('el automático aclara lo oscuro, no toca lo equilibrado y respeta lo quemado', () => {
  const photo = (f) => Uint8ClampedArray.from({ length: 4000 }, (_, i) => (i % 4 === 3 ? 255 : f((i >> 2) / 1000) * 255));
  const dark = autoLight(photo((v) => v * 0.4)), fine = autoLight(photo((v) => 0.02 + 0.9 * v)), burnt = autoLight(photo((v) => Math.min(1, 0.5 + v)));
  assert.ok(dark.exposure > 0.2 && dark.whites > 0);
  assert.ok(Math.abs(fine.exposure ?? 0) <= 0.1);
  assert.ok(burnt.exposure < 0 && burnt.highlights < 0 && !burnt.whites);
  for (const e of [dark, fine, burnt]) assert.deepEqual(cleanEdit(e) ?? {}, e);
});
test('el cuentagotas deja gris lo que se pulsa', () => {
  for (const c of [[140, 128, 120], [115, 120, 130], [128, 128, 128]]) {
    const t = toneTables(neutral(c)), out = c.map((v, i) => t[i][v]);
    assert.ok(Math.max(...out) - Math.min(...out) < 2, `${c} → ${out}`);
  }
  assert.equal(neutral([200, 128, 60]).temperature, -100); // el control no da más de sí
  assert.deepEqual([neutral([3, 3, 3]), neutral([255, 250, 240])], [null, null]);
});
