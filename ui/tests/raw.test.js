import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanEdit, geometryOnly, portable, restyle } from '../develop.js';
import { LIGHT, afterRaw, lightOf } from '../raw-view.js';

test('un retoque que parte del RAW lo recuerda', () => {
  assert.deepEqual(cleanEdit({ raw: true }), { raw: true });
  assert.equal(cleanEdit({ raw: 'sí' }), null);
  assert.deepEqual(geometryOnly({ raw: true, exposure: 1, flip: true }), { raw: true, flip: true });
});
test('un estilo no cambia de dónde parte la foto; copiar un retoque que parte del RAW, sí', () => {
  assert.deepEqual(portable({ raw: true, exposure: 1 }), { exposure: 1 });
  assert.deepEqual(restyle({ raw: true, exposure: 1 }, { contrast: 5 }), { raw: true, contrast: 5 });
  assert.deepEqual(restyle({ exposure: 1 }, { raw: true, contrast: 5 }), { raw: true, contrast: 5 });
});
test('la luz la pone el motor sobre el RAF y el resto se aplica después', () => {
  const edit = { raw: true, exposure: 1, tint: 0, contrast: 20, masks: [] };
  assert.equal(lightOf(edit), '{"exposure":1}');
  assert.deepEqual(afterRaw(edit), { raw: true, contrast: 20, masks: [] });
});
test('el motor y la pantalla se reparten los mismos ajustes', () => {
  const rust = readFileSync(new URL('../../crates/engine/src/raw.rs', import.meta.url), 'utf8').match(/LIGHT: \[&str; \d\] = \[([^\]]+)\]/)[1];
  assert.deepEqual([...rust.matchAll(/"(\w+)"/g)].map((m) => m[1]), LIGHT);
});
