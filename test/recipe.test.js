import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRecipe, signature, level, defaultName, difference } from '../src/recipe.js';

const fuji = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`FujiFilm:${k}`, v]));
const classic = fuji({ FilmMode: 'Classic Negative', Saturation: '+4 (highest)', DynamicRangeSetting: 'Manual', DevelopmentDynamicRange: 400,
  WhiteBalance: 'Auto', WhiteBalanceFineTune: 'Red +60, Blue -100', HighlightTone: '-2 (soft)', ShadowTone: 0.5, NoiseReduction: '-4 (weakest)',
  GrainEffectRoughness: 'Weak', GrainEffectSize: 'Small', ColorChromeEffect: 'Strong', Clarity: 0 });

test('normaliza una receta en color', () => {
  const r = parseRecipe(classic);
  assert.equal(r.dynamicRange, 'DR400');
  assert.deepEqual([r.wbRed, r.wbBlue, r.highlight, r.shadow, r.color, r.noiseReduction], [3, -5, -2, 0.5, 4, -4]);
  assert.equal(r.grain, 'Weak Small');
  assert.equal(defaultName(r), 'Classic Negative · R+3 B−5');
});
test('lee Acros desde Saturation', () => {
  const r = parseRecipe(fuji({ Saturation: 'Acros Red Filter' }));
  assert.equal(r.simulation, 'Acros+R');
  assert.equal(r.color, null);
});
test('sin MakerNotes no inventa receta', () => assert.equal(parseRecipe({ 'IFD0:Make': 'FUJIFILM' }), null));
test('la firma cambia con los ajustes', () => {
  assert.equal(signature(parseRecipe(classic)), signature(parseRecipe({ ...classic })));
  assert.notEqual(signature(parseRecipe(classic)), signature(parseRecipe({ ...classic, 'FujiFilm:Clarity': 2 })));
});
test('explica diferencias', () => assert.equal(difference(parseRecipe({ ...classic, 'FujiFilm:Clarity': 2 }), parseRecipe(classic)), 'claridad +2'));
test('traduce el grano en las diferencias', () => assert.equal(difference(parseRecipe({ ...classic, 'FujiFilm:GrainEffectSize': 'Large' }), parseRecipe(classic)), 'grano débil grande'));
test('niveles', () => assert.deepEqual([level('Normal'), level('+1 (medium high)'), level(undefined)], [0, 1, null]));
