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
test('la luz de cada capa también la pone el motor, y su sitio en la lista no cambia', () => {
  const masks = [
    { type: 'tones', tone: { contrast: 9 } },
    { type: 'auto', what: 'sky', strokes: [], name: 'Cielo', tone: { exposure: -1, saturation: 10 } },
    { type: 'tones', off: true, tone: { exposure: 1 } },
  ];
  assert.deepEqual(JSON.parse(lightOf({ raw: true, contrast: 5, masks })), { masks: [
    { type: 'tones' }, { type: 'auto', what: 'sky', strokes: [], tone: { exposure: -1 } }, { type: 'tones' },
  ] });
  assert.equal(lightOf({ contrast: 5, masks: masks.slice(0, 1) }), '{}'); // sin luz en las capas no hay nada que revelar
  assert.deepEqual(afterRaw({ masks }).masks.map((m) => m.tone), [{ contrast: 9 }, { saturation: 10 }, {}]);
  masks[1].range = [1, 2, 3, 4];
  assert.equal(JSON.parse(lightOf({ contrast: 5, masks })).contrast, 5); // decide qué tonos son
});
test('los tonos de una capa son los de antes de cambiar su luz', () => {
  const layer = { type: 'tones', range: 'lights', tone: { exposure: -1, contrast: 9 } }, edit = { masks: [layer] }, tones = { 'tones-0': {} };
  const [first] = afterRaw(edit, tones).masks;
  assert.equal(first.range, undefined);
  assert.deepEqual(first.zones, [{ type: 'auto', what: 'tones-0', strokes: [], less: true, invert: true }]);
  assert.equal(afterRaw(edit, tones).masks[0], first); // el mismo objeto: lo ya calculado de la capa vale
  assert.equal(afterRaw(edit).masks[0].range, 'lights');
  assert.equal(layer.zones, undefined);
});
