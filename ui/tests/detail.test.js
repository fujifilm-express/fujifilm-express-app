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
    applyDetail(d, 3, f.w, f.h, long, edit); applyTone(d, 3, edit, { w: f.w, h: f.h, long }); applyEffects(d, 3, win, win, long, edit);
    assert.deepEqual([...d], px, JSON.stringify(edit));
  }
});
test('el desenfoque no cambia lo liso ni la media', () => {
  assert.ok(blur(new Float32Array(600).fill(90), 30, 20, 7).every((v) => Math.abs(v - 90) < 0.01));
});
// Con una media sin más, este borde se pasaba 24 niveles.
test('la claridad no deja halos junto a un borde fuerte, pero sí marca lo suave', () => {
  const w = 300, h = 60, draw = (light) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : light((i >> 2) % w)));
  const run = (light) => { const d = draw(light); applyDetail(d, 4, w, h, 1500, { clarity: 100 }); return (x) => d[(30 * w + x) * 4]; };
  const edge = run((x) => (x < 150 ? 30 : 200)), soft = run((x) => 120 + 8 * Math.sin(x / 8));
  for (let x = 151; x < 200; x++) assert.ok(Math.abs(edge(x) - 200) <= 6, `${x}: ${edge(x)}`);
  for (let x = 100; x < 149; x++) assert.ok(Math.abs(edge(x) - 30) <= 6, `${x}: ${edge(x)}`);
  const all = Array.from({ length: 200 }, (_, i) => soft(50 + i));
  assert.ok(Math.max(...all) - Math.min(...all) > 20);
});
// Con una curva sin más, el dibujo de la zona clara se quedaba en la mitad y el rojo y el azul se acercaban al verde.
test('las sombras y las altas luces conservan el dibujo cercano y el color', () => {
  const w = 300, h = 60, run = (rgb, e) => { const d = Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => { const x = (i >> 2) % w; return i % 4 === 3 ? 255 : rgb[i % 4] * (1 + 0.08 * Math.sin(x / 2)); }); applyDetail(d, 4, w, h, 1500, e); return d; };
  for (const [rgb, e] of [[[210, 180, 150], { highlights: -100 }], [[60, 45, 30], { shadows: 100 }]]) {
    const was = run(rgb, {}), now = run(rgb, e), span = (d) => { const row = Array.from({ length: 200 }, (_, i) => d[(30 * w + 50 + i) * 4]); return Math.max(...row) / Math.min(...row); };
    const at = (30 * w + 150) * 4;
    assert.ok(Math.abs(now[at] - was[at]) > 15);
    assert.ok(span(now) > 1 + (span(was) - 1) * 0.85, `${span(was)} → ${span(now)}`);
    assert.ok(Math.abs(now[at] / now[at + 2] - was[at] / was[at + 2]) < 0.06);
  }
});
test('la viñeta y el grano caen en el mismo sitio al ampliar una parte', () => {
  const area = { x: 10, y: 5, w: 90, h: 60 }, e = { vignette: -60, grain: 80 }, whole = new Uint8ClampedArray(90 * 60 * 4).fill(120), part = new Uint8ClampedArray(20 * 10 * 4).fill(120);
  applyEffects(whole, 4, area, area, 200, e);
  applyEffects(part, 4, { x: 40, y: 25, w: 20, h: 10 }, area, 200, e);
  for (let y = 0; y < 10; y++) for (let x = 0; x < 20; x++) assert.ok(Math.abs(part[(y * 20 + x) * 4] - whole[((y + 20) * 90 + x + 30) * 4]) <= 1);
  const mean = (x0, y0) => { let sum = 0; for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) sum += whole[((y + y0) * 90 + x + x0) * 4]; return sum / 64; };
  assert.ok(mean(0, 0) < 70 && Math.abs(mean(41, 26) - 120) < 5 && whole[3] === 120, `${mean(0, 0)} y ${mean(41, 26)}`);
});
// Con una sola rejilla recta, el grano era el doble de fuerte en sus esquinas que en medio, y se veían cuadros.
test('el grano tiene la misma fuerza en todas partes, sin dibujar una cuadrícula', () => {
  const side = 400, area = { x: 0, y: 0, w: side, h: side }, d = new Uint8ClampedArray(side * side * 4).fill(128), at = Array.from({ length: 64 }, () => 0);
  applyEffects(d, 4, area, area, 16000, { grain: 100 }); // ocho píxeles por celda
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) at[y % 8 * 8 + x % 8] += (d[(y * side + x) * 4] - 128) ** 2;
  const force = at.map((v) => Math.sqrt(v / (side / 8) ** 2));
  assert.ok(Math.max(...force) / Math.min(...force) < 1.25, `${Math.min(...force)} a ${Math.max(...force)}`);
});
test('las curvas no invierten tonos ni con blancos y negros al máximo', () => {
  for (const whites of [-100, 100]) for (const blacks of [-100, 100]) for (const contrast of [-100, 0, 100]) for (const t of toneTables({ whites, blacks, contrast })) t.forEach((v, i) => assert.ok(!i || v >= t[i - 1] - 1e-4));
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
test('con sol y sombra a la vez, el automático levanta las sombras en vez de toda la foto', () => {
  const photo = (share, light) => Uint8ClampedArray.from({ length: 4000 }, (_, i) => (i % 4 === 3 ? 255 : (i >> 2) / 1000 < share ? 20 + (i >> 2) / 10 : light));
  const split = autoLight(photo(0.8, 244)), flat = autoLight(photo(0.8, 150)), raw = autoLight(photo(0.8, 244), true);
  assert.ok((split.exposure ?? 0) < flat.exposure / 2 && split.shadows > (flat.shadows ?? 0) + 10, JSON.stringify([split, flat]));
  assert.ok(raw.shadows < split.shadows && raw.exposure === split.exposure);
});
test('el cuentagotas deja gris lo que se pulsa', () => {
  for (const c of [[140, 128, 120], [115, 120, 130], [128, 128, 128]]) {
    const t = toneTables(neutral(c)), out = c.map((v, i) => t[i][v]);
    assert.ok(Math.max(...out) - Math.min(...out) < 2, `${c} → ${out}`);
  }
  assert.equal(neutral([200, 128, 60]).temperature, -100); // el control no da más de sí
  assert.deepEqual([neutral([3, 3, 3]), neutral([255, 250, 240])], [null, null]);
});
// Lo que decidía era cada punto por su cuenta: el grano se iba y las motas más fuertes se quedaban solas.
test('quitar ruido se lleva las motas y respeta los bordes', () => {
  const w = 60, h = 40, px = new Uint8ClampedArray(w * h * 3).fill(90), at = (x, y) => (y * w + x) * 3, gray = (x, y, v) => px.fill(v, at(x, y), at(x, y) + 3);
  gray(15, 20, 125); for (let y = 0; y < h; y++) for (let x = 40; x < w; x++) gray(x, y, 190);
  applyDetail(px, 3, w, h, 2400, { denoise: 80 });
  assert.ok(px[at(15, 20)] < 104, `la mota: ${px[at(15, 20)]}`);
  assert.ok(px[at(39, 20)] < 96 && px[at(40, 20)] > 184, `el borde: ${px[at(39, 20)]} ${px[at(40, 20)]}`);
});
