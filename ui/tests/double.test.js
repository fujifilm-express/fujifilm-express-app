import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MODES, cleanDouble, drawDouble, placeDouble } from '../double.js';
import { cleanEdit, geometryOnly, portable, restyle } from '../develop.js';

const cases = JSON.parse(readFileSync(new URL('./fixtures/double.json', import.meta.url)));
const one = { photo: 'ab12', mode: 'bright', amount: 60, x: 0, y: 0, size: 1 };

test('la segunda foto cae donde en el motor', () => {
  for (const { sizes, edit, at } of cases.place) assert.deepEqual(Object.values(placeDouble(...sizes, edit)), at);
  for (const [from, to] of cases.clean) assert.deepEqual(cleanDouble(from), to);
  for (const d of cases.bad) assert.throws(() => cleanDouble(d));
  assert.equal(cleanDouble(undefined), null);
});
test('es de su foto: ni se copia a otras ni la quita un estilo', () => {
  const edit = cleanEdit({ double: one, exposure: 1 });
  assert.deepEqual(edit.double, one);
  assert.deepEqual(portable(edit), { exposure: 1 });
  assert.deepEqual(restyle(edit, { contrast: 10 }), { double: one, contrast: 10 });
  assert.deepEqual(geometryOnly(edit), { double: one });
});
test('al dibujarla, cada modo usa su mezcla y deja el lienzo como estaba', () => {
  for (const [mode, { blend, most }] of Object.entries(MODES)) {
    const did = [], ctx = { canvas: { width: 300, height: 200 }, save: () => did.push('save'), restore: () => did.push('restore'), translate: (...a) => did.push(a), rotate() {}, scale: (...a) => did.push(a), drawImage(_, ...a) { did.push([this.globalCompositeOperation, this.globalAlpha, ...a]); } };
    drawDouble(ctx, {}, 40, 60, { ...one, mode, turns: 1, flip: true });
    assert.deepEqual(did, ['save', [150, 100], [-1, 1], [blend, 0.6 * most, -100, -150, 200, 300], 'restore']);
  }
});
