import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceOf, targetsOf } from '../copy-edit.js';
import { lookOf } from '../develop.js';

test('con varias elegidas se copia de la primera que tenga retoque', () => {
  const plain = { id: 'a', edit: null }, done = { id: 'b', edit: { exposure: 0.5 } }, cropped = { id: 'c', edit: { angle: 3 } };
  assert.equal(sourceOf([plain, cropped, done]), done, 'el encuadre es de cada foto');
  assert.equal(sourceOf([plain]), undefined);
});

test('no se pega en la foto de la que se copió, salvo que sea la única', () => {
  assert.deepEqual(targetsOf(['a', 'b', 'c'], 'b'), ['a', 'c']);
  assert.deepEqual(targetsOf(['b'], 'b'), ['b']);
  assert.deepEqual(targetsOf(['a', 'b'], null), ['a', 'b']);
});

test('lo copiado dice si parte del RAW y no cambia con la foto', () => {
  const edit = { raw: true, exposure: 0.5, angle: 2, mix: { red: [1, 2, 3] } }, look = lookOf(edit);
  assert.equal(look.raw, true); assert.equal(look.exposure, 0.5); assert.ok(!('angle' in look));
  edit.mix.red[0] = 50;
  assert.equal(look.mix.red[0], 1);
});
