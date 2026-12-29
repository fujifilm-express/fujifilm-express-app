import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildRecipe, defaults, parseRecipeText } from '../options.js';

// El motor en Rust comprueba que estos ajustes son los que lee de una foto hecha con la receta.
test('una receta pegada da los ajustes que escribe la cámara', () => {
  const { text, settings } = JSON.parse(readFileSync(new URL('fixtures/recipe.json', import.meta.url)));
  const r = parseRecipeText(text);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(buildRecipe(r.settings), settings);
});
test('otras formas de escribir', () => {
  const r = parseRecipeText('Film Simulation: Acros+R\nWB Shift: R: 2 B: -3\nWhite Balance: Daylight\nD-Range Priority: Strong\nGrain Effect: Off').settings;
  assert.deepEqual([r.simulation, r.wbRed, r.wbBlue, r.whiteBalance, r.dynamicRange, r.grain], ['Acros+R', 2, -3, 'Daylight', 'Prioridad Strong', 'Off']);
  assert.equal(buildRecipe(r).highlight, null);
  assert.ok(parseRecipeText('Film Simulation: Reala Ace\nColor: 1').missing.includes('Simulación'));
  assert.equal(parseRecipeText('hola').recognized, 0);
});
test('formatos de ajuste WB', () => {
  for (const [wb, ...want] of [['Auto, +2 Red & -4 Blue', 2, -4], ['Auto, 2 Red -4 Blue', 2, -4], ['5200K, R: +2 B: -4', 2, -4], ['Auto, Red +2, Blue -4', 2, -4],
    ['Fluorescent 1, R2 B-4', 2, -4], ['Daylight, -4 Blue', 0, -4], ['Auto', 0, 0]]) {
    const { wbRed, wbBlue } = parseRecipeText(`White Balance: ${wb}`).settings;
    assert.deepEqual([wbRed, wbBlue], want, wb);
  }
});
test('rechaza valores imposibles', () => {
  for (const bad of [{ color: 9 }, { highlight: 0.3 }, { simulation: 'Reala Ace' }, { whiteBalance: '900K' }, { whiteBalance: 'Kelvin' }, { wbRed: '1' }])
    assert.throws(() => buildRecipe({ ...defaults(), ...bad }), undefined, JSON.stringify(bad));
  assert.throws(() => buildRecipe(undefined));
});
