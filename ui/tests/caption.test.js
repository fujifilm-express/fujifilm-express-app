import test from 'node:test';
import assert from 'node:assert/strict';
import { captionOf } from '../caption.js';

const settings = { simulation: 'Classic Chrome', grain: 'Weak Small', colorChrome: 'Off', colorChromeBlue: 'Off', whiteBalance: 'Auto', wbRed: 0, wbBlue: 0, dynamicRange: 'DR400', highlight: -1, shadow: 0, color: 2, sharpness: 0, noiseReduction: -4, clarity: 0 };
const recipes = [{ id: 'a', name: 'Leica X', named: true, settings }, ...['b', 'c', 'd'].map((id) => ({ id, name: `Receta ${id}`, named: true, settings })), { id: 'e', name: 'Automático', named: false, settings }];
const photo = (recipe, more) => ({ recipe, camera: 'X-T4', lens: 'XF35mmF1.4 R', focal: 35, aperture: 2, shutter: '1/500', iso: 400, ...more });

test('una foto: receta sin lo que está a cero, toma y final', () => {
  assert.equal(captionOf([photo('a')], recipes, ' #fujifilm '), 'Leica X\nClassic Chrome · Grano Débil Pequeño · WB Auto · DR400 · Altas luces −1 · Color +2 · Reducción de ruido −4\n\nX-T4 · XF35mmF1.4 R · 35 mm · f/2 · 1/500 s · ISO 400\n\n#fujifilm');
});
test('el blanco lleva su ajuste, y el rango automático se entiende', () => {
  const r = [{ ...recipes[0], settings: { ...settings, whiteBalance: '5200K', wbRed: 1, wbBlue: -5, dynamicRange: 'Auto' } }];
  assert.match(captionOf([photo('a')], r), / · WB 5200K R\+1 B−5 · DR Auto · /);
});
test('varias con la misma receta la llevan una vez, y no los datos de cada toma', () => {
  const t = captionOf([photo('a'), photo('a', { lens: ' XF23mm ' })], recipes);
  assert.equal(t.match(/Leica X/g).length, 1);
  assert.match(t, /\n\nX-T4 · XF35mmF1.4 R · XF23mm$/);
});
test('con muchas recetas, solo sus nombres', () => {
  assert.equal(captionOf(['a', 'b', 'c', 'd'].map((r) => photo(r)), recipes).split('\n')[0], 'Leica X · Receta b · Receta c · Receta d');
});
test('sin nombre propio empieza por la simulación, y sin receta quedan los datos', () => {
  assert.match(captionOf([photo('e')], recipes), /^Classic Chrome/);
  assert.equal(captionOf([photo(null, { lens: null, focal: null, aperture: null, shutter: null, iso: null })], recipes), 'X-T4');
  assert.equal(captionOf([photo(null, { camera: null, lens: null, focal: null, aperture: null, shutter: null, iso: null })], recipes), '');
});
