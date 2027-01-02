import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanEdit, cleanTone, portable } from '../develop.js';
import { clearHaze, hazeOf } from '../haze.js';
import { afterRaw, lightOf } from '../raw-view.js';

/** Una ladera que se pierde en la bruma hacia arriba. El motor en Rust hace la misma. */
function scene(w, h) {
  const px = new Uint8Array(w * h * 3);
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 3) {
    const far = Math.floor((h - y) * 190 / h), own = (x * 7 + y * 13) % 41;
    px[o] = 10 + far + own; px[o + 1] = 20 + far + (own >> 1); px[o + 2] = 30 + far;
  }
  return px;
}
const clear = (px, w, h, amount) => clearHaze(px.slice(), 3, w, h, hazeOf(px, 3, w, h), amount);

test('la bruma se quita igual en la vista previa y al exportar', () => {
  for (const { w, h, dehaze, points } of JSON.parse(readFileSync(new URL('fixtures/haze.json', import.meta.url)))) {
    const out = clear(scene(w, h), w, h, dehaze);
    for (const [x, y, ...want] of points) assert.deepEqual([...out.subarray((y * w + x) * 3, (y * w + x) * 3 + 3)], want, `${w}×${h} ${x},${y}`);
  }
});
test('lo lejano gana contraste y lo cercano apenas cambia', () => {
  const w = 120, h = 90, px = scene(w, h), out = clear(px, w, h, 100);
  const spread = (p, y) => { const row = [...p.subarray(y * w * 3, (y + 1) * w * 3)].filter((_, i) => i % 3 === 0); return Math.max(...row) - Math.min(...row); };
  assert.ok(spread(out, 20) > spread(px, 20) * 1.3, `${spread(px, 20)} → ${spread(out, 20)}`);
  const near = (h - 4) * w * 3;
  assert.ok(out.subarray(near).every((v, i) => Math.abs(v - px[near + i]) <= 6));
});
test('una foto oscura no tiene bruma que quitar', () => {
  assert.equal(hazeOf(new Uint8Array(300).fill(20), 3, 10, 10), null);
});
test('la bruma es de toda la foto, viaja con un estilo y en RAW la quita el motor', () => {
  assert.deepEqual(cleanTone({ dehaze: 40, clarity: 5 }), { clarity: 5 });
  assert.deepEqual(portable(cleanEdit({ dehaze: 40 })), { dehaze: 40 });
  assert.equal(lightOf({ raw: true, dehaze: 40 }), '{"dehaze":40}');
  assert.deepEqual(afterRaw({ raw: true, dehaze: 40, clarity: 5 }), { raw: true, clarity: 5 });
});
