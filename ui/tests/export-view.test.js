import test from 'node:test';
import assert from 'node:assert/strict';
import { hopeless } from '../export-view.js';

test('una foto dañada no para la tanda; un disco que no deja escribir, sí', () => {
  assert.equal(hopeless(0, ['dañada']), false);
  assert.equal(hopeless(0, ['dañada', 'otra cosa', 'dañada']), false);
  assert.equal(hopeless(0, ['sin permiso', 'sin permiso', 'sin permiso']), true);
  assert.equal(hopeless(1, ['sin permiso', 'sin permiso', 'sin permiso']), false); // ya ha salido alguna
});
