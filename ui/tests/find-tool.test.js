import test from 'node:test';
import assert from 'node:assert/strict';
import { search } from '../find-tool.js';

const items = [
  { name: 'Quitar bruma', where: 'Detalle', also: 'niebla calima neblina' }, { name: 'Neblina', where: 'Efectos', also: '' },
  { name: 'Exposición', where: 'Luz', also: 'brillo' }, { name: 'Nivelar', where: 'Recorte', also: 'Traza una línea sobre el horizonte' },
];
const names = (text) => search(items, text).map((i) => i.name);

test('se busca sin acentos ni mayúsculas, por el nombre, el sitio u otra palabra', () => {
  assert.deepEqual(names('EXPOSICION'), ['Exposición']);
  assert.deepEqual(names('brillo'), ['Exposición']);
  assert.deepEqual(names('horizonte recorte'), ['Nivelar']);
  assert.deepEqual(names('nada de esto'), []);
  assert.equal(names('').length, items.length, 'sin escribir nada sale todo');
});

test('antes lo que se llama así que lo que solo se le parece', () => {
  assert.deepEqual(names('nebl'), ['Neblina', 'Quitar bruma']);
});
