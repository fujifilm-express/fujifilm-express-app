import test from 'node:test';
import assert from 'node:assert/strict';
import { SCREENS, screenOf } from '../shortcuts.js';

test('se enseñan los atajos de la pantalla de encima', () => {
  assert.equal(screenOf([], 'photos', false), 'photos');
  assert.equal(screenOf(['loupe'], 'photos', false), 'loupe');
  assert.equal(screenOf(['loupe', 'retouch'], 'photos', false), 'retouch');
  assert.equal(screenOf([], 'layouts', true), 'layouts');
  assert.equal(screenOf([], 'layouts', false), null, 'la lista de layouts no tiene');
  assert.equal(screenOf(['loupe', 'recipe'], 'photos', false), null, 'encima hay otra ventana');
  assert.equal(screenOf([''], 'photos', false), null, 'una pregunta');
  assert.equal(screenOf([], 'import', false), null);
});

test('cada atajo dice sus teclas y lo que hace, sin repetir teclas en una pantalla', () => {
  for (const [name, rows] of Object.entries(SCREENS)) {
    assert.ok(rows.length, name);
    for (const [keys, what] of rows) assert.ok(keys.length && keys.every(Boolean) && what, name);
    const all = rows.map(([keys]) => keys.join(' '));
    assert.equal(new Set(all).size, all.length, name);
  }
});
