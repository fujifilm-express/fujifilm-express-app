import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanEdit, cleanTone, portable } from '../develop.js';
import { applyFocus } from '../focus.js';
import { hazeOf, placeHaze } from '../haze.js';
import { focusLayers } from '../masks.js';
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
/** La parte `crop` de la foto, con el retoque puesto. */
function develop(px, w, h, edit, crop = { x: 0, y: 0, w, h }) {
  const d = new Uint8Array(crop.w * crop.h * 3), at = [{ w, h }, 0, { w, h }, crop];
  for (let y = 0; y < crop.h; y++) { const o = ((y + crop.y) * w + crop.x) * 3; d.set(px.subarray(o, o + crop.w * 3), y * crop.w * 3); }
  return applyFocus(d, 3, d.slice(), crop.w, crop.h, Math.max(w, h), focusLayers(edit, ...at, edit.masks ?? []), { veil: placeHaze(hazeOf(px, 3, w, h), ...at) });
}

test('la bruma se quita igual en la vista previa y al exportar', () => {
  for (const { w, h, crop, edit, points } of JSON.parse(readFileSync(new URL('fixtures/haze.json', import.meta.url)))) {
    const out = develop(scene(w, h), w, h, edit, crop);
    for (const [x, y, ...want] of points) assert.deepEqual([...out.subarray((y * crop.w + x) * 3, (y * crop.w + x) * 3 + 3)], want, `${JSON.stringify(edit)} ${x},${y}`);
  }
});
test('una capa quita la bruma solo de su zona', () => {
  const w = 120, h = 90, px = scene(w, h), out = develop(px, w, h, { masks: [{ type: 'linear', x0: 0.4, y0: 0.5, x1: 0.6, y1: 0.5, tone: { dehaze: 100 } }] }), all = develop(px, w, h, { dehaze: 100 });
  const at = (p, x) => [...p.subarray((20 * w + x) * 3, (20 * w + x) * 3 + 3)];
  assert.deepEqual(at(out, 10), at(all, 10)); assert.notDeepEqual(at(out, 10), at(px, 10));
  assert.deepEqual(at(out, 110), at(px, 110));
});
test('lo lejano gana contraste y lo cercano apenas cambia', () => {
  const w = 120, h = 90, px = scene(w, h), out = develop(px, w, h, { dehaze: 100 });
  const spread = (p, y) => { const row = [...p.subarray(y * w * 3, (y + 1) * w * 3)].filter((_, i) => i % 3 === 0); return Math.max(...row) - Math.min(...row); };
  assert.ok(spread(out, 20) > spread(px, 20) * 1.3, `${spread(px, 20)} → ${spread(out, 20)}`);
  const near = (h - 4) * w * 3;
  assert.ok(out.subarray(near).every((v, i) => Math.abs(v - px[near + i]) <= 6));
});
test('una foto oscura no tiene bruma que quitar', () => {
  assert.equal(hazeOf(new Uint8Array(300).fill(20), 3, 10, 10), null);
});
test('la bruma se quita de toda la foto o de una capa, viaja con un estilo y en RAW la quita el motor', () => {
  assert.deepEqual(cleanTone({ dehaze: 40, clarity: 5 }), { dehaze: 40, clarity: 5 });
  assert.deepEqual(portable(cleanEdit({ dehaze: 40 })), { dehaze: 40 });
  const edit = { raw: true, dehaze: 40, clarity: 5, masks: [{ type: 'tones', tone: { dehaze: 20, clarity: 5 } }] };
  assert.deepEqual(JSON.parse(lightOf(edit)), { dehaze: 40, masks: [{ type: 'tones', tone: { dehaze: 20 } }] });
  assert.deepEqual(afterRaw(edit), { raw: true, clarity: 5, masks: [{ type: 'tones', tone: { clarity: 5 } }] });
});
