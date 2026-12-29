import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/library.js';
import { parseRecipe, signature, intendedSignature } from '../src/recipe.js';
import { buildRecipe, defaults, parseRecipeText } from '../public/options.js';

const fuji = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`FujiFilm:${k}`, v]));
// Metadatos tal como los devuelve exiftool para una X-T4.
const camera = fuji({ FilmMode: 'Classic Chrome', Saturation: '+3 (very high)', DynamicRangeSetting: 'Manual', DevelopmentDynamicRange: 400, WhiteBalance: 'Kelvin', ColorTemperature: 5200,
  WhiteBalanceFineTune: 'Red +20, Blue -100', HighlightTone: '+1 (medium hard)', ShadowTone: '0 (normal)', Sharpness: '-2 (soft)', NoiseReduction: '-4 (weakest)', Clarity: 0,
  GrainEffectRoughness: 'Strong', GrainEffectSize: 'Large', ColorChromeEffect: 'Strong', ColorChromeFXBlue: 'Weak' });
const text = `Kodachrome Summer
Classic Chrome
Dynamic Range: DR400
Highlight: +1
Shadow: 0
Color: +3
Noise Reduction: −4
Sharpening: -2
Clarity: 0
Grain Effect: Strong, Large
Color Chrome Effect: Strong
Color Chrome Effect Blue: Weak
White Balance: 5200K, +1 Red & −5 Blue
ISO: Auto, up to ISO 6400
Exposure Compensation: +1/3 to +2/3`;

test('receta pegada = receta leída de la cámara', () => {
  const r = parseRecipeText(text);
  assert.deepEqual(r.missing, []);
  assert.equal(signature(buildRecipe(r.settings)), signature(parseRecipe(camera)));
});
test('blanco y negro a mano = blanco y negro de la cámara', () => {
  const tags = fuji({ Saturation: 'Acros Red Filter', WhiteBalance: 'Auto', DynamicRangeSetting: 'Auto', WhiteBalanceFineTune: 'Red +0, Blue +0', HighlightTone: '+2 (hard)', ShadowTone: '+2 (hard)',
    Sharpness: '-1 (medium soft)', NoiseReduction: '-4 (weakest)', Clarity: 0, GrainEffectRoughness: 'Strong', GrainEffectSize: 'Small', ColorChromeEffect: 'Off', ColorChromeFXBlue: 'Off', BWAdjustment: 0, BWMagentaGreen: 0 });
  assert.equal(signature(buildRecipe({ ...defaults(), simulation: 'Acros+R', highlight: 2, shadow: 2, sharpness: -1, noiseReduction: -4, grain: 'Strong Small' })), signature(parseRecipe(tags)));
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
test('DR reducido por ISO', () => {
  const full = parseRecipe(camera), low = { ...full, dynamicRange: 'DR100' };
  const known = new Set([signature(full)]);
  assert.equal(intendedSignature(low, 160, known), signature(full));
  assert.equal(intendedSignature(low, 640, known), signature(low)); // con ISO suficiente fue una elección
  assert.equal(intendedSignature(low, 160, new Set()), signature(low));
});
test('guardar, editar y borrar', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fuji-'));
  const lib = new Library(dir);
  t.after(async () => { await lib.close(); rmSync(dir, { recursive: true }); });
  const a = lib.saveRecipe('Uno', defaults()).signature;
  assert.equal(lib.list(null).recipes[0].manual, true);
  assert.throws(() => lib.saveRecipe('Dos', defaults()), /Uno/);
  assert.throws(() => lib.saveRecipe(' ', { ...defaults(), color: 1 }));
  lib.setSlot(6, a);
  const b = lib.saveRecipe('Uno b', { ...defaults(), color: 2 }, a).signature;
  assert.deepEqual(lib.slotList().map((s) => [s.slot, s.signature, s.name]), [[6, b, 'Uno b']]);
  assert.equal(lib.list(null).recipes.length, 1);
  lib.db.prepare('INSERT INTO photos (id, stem, file, size, mtime, warnings, recipe, signature) VALUES (?,?,?,1,1,?,?,?)').run('1', '/f/1', '/f/1.RAF', '[]', JSON.stringify(Object.fromEntries(JSON.parse(b))), b);
  assert.equal(lib.list('/f').recipes[0].count, 1);
  assert.throws(() => lib.saveRecipe('x', defaults(), b), /fotos/);
  const c = lib.saveRecipe('Temporal', { ...defaults(), color: 4 }).signature;
  lib.setSlot(7, c);
  lib.nameRecipe(c, '');
  assert.deepEqual(lib.slotList().map((s) => s.slot), [6]);
});
