import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanEdit, flipped, frameSize, geometryOnly, portable, turned } from '../develop.js';
import { applyMasks, placing, warp } from '../masks.js';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ${b}`);
const W = 300, H = 200;
const see = (e, w = W, h = H) => { const f = frameSize(w, h, e); return { f, ...placing({ w, h }, (e.turns ?? 0) * 90 + (e.angle ?? 0), f, { x: 0, y: 0, w: f.w, h: f.h }) }; };

// El motor en Rust comprueba estos mismos valores.
test('el encuadre es el que usa la exportación', () => {
  for (const { w, h, edit, frame, points } of JSON.parse(readFileSync(new URL('fixtures/place.json', import.meta.url)))) {
    const v = see(edit, w, h);
    assert.deepEqual([v.f.w, v.f.h], frame);
    for (const [x, y, bx, by] of points) { const p = v.toBase(x, y); near(p[0], bx, 0.01); near(p[1], by, 0.01); }
  }
});
test('nunca quedan esquinas vacías y se aprovecha lo posible', () => {
  for (const [w, h] of [[300, 200], [200, 300], [900, 300]]) for (const vertical of [-100, 0, 60]) for (const horizontal of [-70, 0, 100]) for (const angle of [-15, 0, 4]) for (const turns of [0, 1]) for (const flip of [false, true]) {
    const v = see({ vertical, horizontal, angle, turns, flip }, w, h);
    let gap = Infinity;
    for (const [x, y] of [[0, 0], [v.f.w, 0], [0, v.f.h], [v.f.w, v.f.h]]) {
      const [bx, by] = v.toBase(x, y), room = Math.min(bx, by, w - bx, h - by), back = v.toView(bx, by);
      assert.ok(room > -1e-6, `${room}`); gap = Math.min(gap, room); near(back[0], x, 1e-6); near(back[1], y, 1e-6);
    }
    assert.ok(gap < 3, `${gap}`);
  }
});
test('la vertical ensancha arriba y la horizontal, a la derecha', () => {
  const wide = (v, y) => v.toBase(v.f.w, y)[0] - v.toBase(0, y)[0], tall = (v, x) => v.toBase(x, v.f.h)[1] - v.toBase(x, 0)[1];
  const v = see({ vertical: 50 }), h = see({ horizontal: 50 });
  assert.ok(wide(v, 0) < wide(v, v.f.h)); assert.ok(tall(h, h.f.w) < tall(h, 0)); // menos foto en el mismo sitio: más grande
});
test('girar y voltear mueven justo lo que se ve', () => {
  const e = { vertical: 40, horizontal: -25, angle: 3, turns: 1, crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } }, a = see(e), f = see(flipped(e)), t = see(turned(e));
  assert.deepEqual([f.f.w, f.f.h, t.f.w, t.f.h], [a.f.w, a.f.h, a.f.h, a.f.w]);
  for (const [x, y] of [[10, 20], [100, 50], [33, 140]]) {
    const p = a.toBase(x, y), q = f.toBase(a.f.w - x, y), r = t.toBase(a.f.h - y, x);
    for (const i of [0, 1]) { near(p[i], q[i]); near(p[i], r[i]); }
  }
  near(flipped(e).crop.x, 0.4);
  assert.deepEqual(cleanEdit(flipped(flipped(e))), cleanEdit(e));
  assert.deepEqual(cleanEdit([1, 2, 3, 4].reduce(turned, e)), cleanEdit(e));
});
test('la imagen y las máscaras caen en el mismo sitio', () => {
  // Blanco a la izquierda; la máscara cubre esa mitad.
  const src = Uint8ClampedArray.from({ length: W * H * 4 }, (_, i) => (i % 4 === 3 || (i >> 2) % W < W / 2 ? 255 : 0)), mask = { type: 'linear', x0: 0.499, y0: 0.5, x1: 0.501, y1: 0.5, tone: { exposure: 1 } };
  for (const e of [{ horizontal: 80 }, { vertical: 60, flip: true, angle: 5 }, { vertical: -40, turns: 3 }]) {
    const v = see(e), place = [{ w: W, h: H }, (e.turns ?? 0) * 90 + (e.angle ?? 0), v.f, { x: 0, y: 0, w: v.f.w, h: v.f.h }], out = warp(src, ...place), gray = new Uint8ClampedArray(out.length).fill(100);
    applyMasks(gray, ...place, [mask]);
    let off = 0;
    for (let i = 0; i < out.length; i += 4) if (out[i] > 128 !== gray[i] > 110) off++;
    assert.ok(off < v.f.w + v.f.h, `${off}`);
  }
});
test('es encuadre: no se copia a otras fotos', () => {
  const e = cleanEdit({ vertical: 20, horizontal: -300, flip: true, exposure: 1 });
  assert.deepEqual(e, { vertical: 20, horizontal: -100, flip: true, exposure: 1 });
  assert.deepEqual([portable(e), geometryOnly(e)], [{ exposure: 1 }, { vertical: 20, horizontal: -100, flip: true }]);
  assert.equal(cleanEdit({ vertical: 0, flip: false }), null);
});
