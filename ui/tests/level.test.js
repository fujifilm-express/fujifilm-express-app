import test from 'node:test';
import assert from 'node:assert/strict';
import { leaning } from '../level.js';

const W = 480, H = 320;
/** Un borde recto, claro a un lado y oscuro al otro, que pasa por el centro y cae `degrees` a la derecha; con ruido, como una foto. */
const scene = (degrees, upright = false, soft = 0, seed = 1) => Float32Array.from({ length: W * H }, (_, i) => {
  seed = seed * 16807 % 2147483647;
  const a = degrees * Math.PI / 180, x = i % W - W / 2, y = Math.floor(i / W) - H / 2, d = upright ? x * Math.cos(a) + y * Math.sin(a) : y * Math.cos(a) - x * Math.sin(a);
  return 110 + 70 * Math.tanh(d / (1 + soft)) + seed % 9;
});
test('un horizonte o una pared dicen cuánto está girada la foto', () => {
  for (const upright of [false, true]) for (const degrees of [-8, -2.5, 0, 1.3, 6]) assert.ok(Math.abs(leaning(scene(degrees, upright), W, H) - degrees) <= 0.3, `${degrees}, ${upright ? 'pared' : 'horizonte'}`);
});
// Una orilla más larga que el horizonte ganaba, y la foto quedaba torcida.
test('entre el horizonte y la orilla, manda el horizonte', () => {
  const at = (degrees, from) => (x, y) => y > from + Math.tan(degrees * Math.PI / 180) * x, sea = at(-1.5, -50), sand = at(-4, 20);
  const beach = Float32Array.from({ length: W * H }, (_, i) => { const x = i % W - W / 2, y = Math.floor(i / W) - H / 2; return sand(x, y) ? 60 : sea(x, y) && x > -60 ? 130 : 200; });
  assert.ok(Math.abs(leaning(beach, W, H) + 1.5) <= 0.3);
});
test('sin una línea clara no se inventa nada', () => {
  assert.equal(leaning(new Float32Array(W * H).fill(120), W, H), null);
  assert.equal(leaning(scene(3, false, 60), W, H), null, 'un degradado');
  assert.equal(leaning(scene(30), W, H), null, 'demasiado girada para ser un descuido');
  assert.equal(leaning(Float32Array.from({ length: W * H }, (_, i) => (Math.hypot(i % W - W / 2, Math.floor(i / W) - H / 2) < 90 ? 200 : 40)), W, H), null, 'un círculo');
  const low = scene(-4), high = scene(5), cross = low.map((v, i) => (i % W < W / 2 ? v : high[i]));
  assert.equal(leaning(cross, W, H), null, 'dos líneas que no se ponen de acuerdo');
});
