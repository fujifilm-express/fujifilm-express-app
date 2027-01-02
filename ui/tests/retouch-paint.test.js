import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDetail, applyEffects } from '../detail.js';
import { applyTone } from '../develop.js';
import { applyFocus } from '../focus.js';
import { applyMasks, focusLayers, weigher } from '../masks.js';
import { setupPace, setupPaint } from '../retouch-paint.js';

const W = 90, H = 60, size = { w: W, h: H }, crop = { x: 4, y: 3, w: 70, h: 50 };
const photo = Uint8ClampedArray.from({ length: crop.w * crop.h * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 37) % 251));
const map = () => ({ w: 45, h: 30, v: Uint8Array.from({ length: 45 * 30 }, (_, i) => (i < 600 ? 255 : i % 90)) });
const stroke = (x, more) => ({ r: 0.1, soft: 0.5, p: [x, 0.3, x + 0.2, 0.5], ...more });
const start = () => ({ exposure: 0.3, saturation: 20, masks: [
  { type: 'auto', what: 'sky', strokes: [stroke(0.2, { erase: true })], tone: { exposure: -1 } },
  { type: 'linear', x0: 0, y0: 0, x1: 0.5, y1: 1, range: 'lights', tone: { contrast: 40 } },
  { type: 'brush', strokes: [stroke(0.1), stroke(0.5)], invert: true, tone: { temperature: 50 } },
] });
/** La cuenta entera, sin nada guardado: copias nuevas de todo. */
const direct = (edit, maps, degrees) => { const e = structuredClone(edit), d = photo.slice(); applyDetail(d, 4, crop.w, crop.h, W, e); applyFocus(d, 4, photo, crop.w, crop.h, W, focusLayers(e, size, degrees, size, crop, e.masks, structuredClone(maps))); applyTone(d, 4, e); applyMasks(d, size, degrees, size, crop, e.masks, null, structuredClone(maps)); return applyEffects(d, 4, crop, crop, W, e); };

test('lo guardado da lo mismo que calcularlo todo, se cambie lo que se cambie', () => {
  const paint = setupPaint(), edit = start();
  let maps = { sky: map() }, degrees = 0, turn = 0;
  const check = (what, at) => assert.deepEqual(paint.draw({ key: `${turn} ${degrees}`, pixels: () => photo.slice(), edit, masks: edit.masks, at, place: [size, degrees, size, crop], maps }), direct(edit, maps, degrees), what);
  check('al abrir', null);
  edit.masks[2].tone.temperature = -80; check('la última', 2);
  edit.masks[0].tone.exposure = 0.7; check('la primera', 0); check('otra vez la última', 2);
  edit.exposure = -0.6; check('toda la foto con una máscara elegida', 2);
  edit.masks[2].strokes[1].p.push(0.9, 0.9); check('sigue el trazo', 2);
  edit.masks[2].strokes.push(stroke(0.3, { erase: true })); check('otro trazo', 2);
  edit.masks[2].strokes.splice(1, 1); check('sin un trazo de en medio', 2);
  edit.masks[1].range = 'darks'; check('otros tonos', 2);
  edit.clarity = 40; check('claridad', 2); check('claridad sin elegir', null);
  edit.clarity = -30; edit.grain = 50; check('otra claridad y grano', 2);
  edit.vignette = -40; delete edit.clarity; check('viñeta sin claridad', 2); edit.clarity = 20;
  edit.masks[2].tone.blur = 70; check('desenfoque en una capa', 2); edit.masks[1].tone.mist = 60; check('neblina en otra', 2); edit.masks[1].tone.sharpen = 50; check('nitidez en otra', 1);
  edit.blur = 30; check('desenfoque de toda la foto', 1); edit.masks[2].tone.curve = [[0, 40], [255, 230]]; check('curva en una capa', 2); edit.masks[0].tone.mix = { red: [50, 40, -20] }; check('color en una capa', 0);
  degrees = 3; check('girada', 2);
  maps = { sky: { ...map(), v: map().v.reverse() } }; turn++; check('otra foto', 1);
  edit.masks.shift(); check('borrada', 1); check('ninguna elegida', null);
});
test('los degradados desplegados son los de `weigher`', () => { // con 1 de margen: se redondean `full` y el resultado
  const all = { x: 0, y: 0, w: W, h: H };
  for (const own of [{ type: 'linear', x0: 0.1, y0: 0.2, x1: 0.8, y1: 0.7 }, { type: 'radial', x: 0.4, y: 0.6, rx: 0.4, ry: 0.2, angle: 35, feather: 0.6 }, { type: 'radial', x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, angle: 0, feather: 0, invert: true }]) {
    const m = { ...own, tone: { exposure: -4 } }, data = new Uint8ClampedArray(W * H * 4).fill(200), full = new Uint8ClampedArray(4).fill(200), f = weigher(m, W, H);
    applyTone(full, 4, m.tone);
    applyMasks(data, size, 0, size, all, [m]);
    for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) assert.ok(Math.abs(data[4 * (y * W + x)] - (200 + (full[0] - 200) * f(x + 0.5, y + 0.5))) <= 1, `${own.type} ${x},${y}`);
  }
});
test('los pesos de la vista son los de cada punto', () => {
  const m = start().masks[0], data = Uint8ClampedArray.from({ length: W * H * 4 }, () => 100), all = { x: 0, y: 0, w: W, h: H }, sky = map(), f = weigher(m, W, H, { sky: sky });
  applyMasks(data, size, 0, size, all, [m], null, { sky });
  const dark = data[4 * (5 * W + 60)];
  for (let y = 0; y < H; y += 7) for (let x = 0; x < W; x += 7) assert.ok(Math.abs(data[4 * (y * W + x)] - (100 + (dark - 100) * f(x + 0.5, y + 0.5) / f(60.5, 5.5))) <= 1.1, `${x},${y}`);
});
test('al arrastrar baja el tamaño si no llega, y en reposo vuelve entero', () => {
  let t = 0;
  const pace = setupPace({ now: () => t });
  assert.equal(pace.drop(false), 0); t += 90; pace.took(90);
  assert.equal(pace.drop(false), 1); t += 40; pace.took(40);
  assert.equal(pace.drop(false), 2); t += 15; pace.took(15);
  assert.equal(pace.drop(false), 2); t += 400;
  assert.equal(pace.drop(false), 0, 'tras una pausa');
  assert.equal(pace.drop(true), 2, 'salvo que cambie el encuadre');
});
test('al mover un color, lo que se guarda de la foto da lo mismo que mirarla otra vez', () => {
  const paint = setupPaint(), other = photo.map((v, i) => (i % 4 === 3 ? 255 : 250 - v)), edit = { exposure: 0.2, masks: [] };
  let pixels = photo, key = 'una', at = null;
  const check = (what) => assert.deepEqual(paint.draw(asked()), setupPaint().draw(asked()), what);
  const asked = () => ({ key, pixels: () => pixels.slice(), edit, masks: edit.masks, at, place: [size, 0, size, crop], kept: {} });
  const tone = {}, steps = {
    'un color': () => { edit.mix = { blue: [0, 50, 0] }; }, 'más saturación': () => { edit.mix = { blue: [0, 70, 0] }; }, 'y luz': () => { edit.mix = { blue: [0, 70, -40] }; },
    'otro color': () => { edit.mix = { blue: [0, 70, -40], yellow: [30, 0, 20] }; }, 'sin el primero': () => { edit.mix = { orange: [30, 0, 20] }; },
    'la exposición': () => { edit.exposure = -0.5; }, 'la claridad': () => { edit.clarity = 60; }, 'las sombras': () => { edit.shadows = 50; }, 'la neblina': () => { edit.mist = 50; }, 'otra foto': () => { pixels = other; key = 'otra'; },
    'sin colores': () => { delete edit.mix; }, 'la saturación': () => { edit.saturation = 40; }, 'colores otra vez': () => { edit.mix = { green: [10, 20, 30] }; },
    'una capa con color': () => { tone.mix = { blue: [0, 60, 0] }; edit.masks = [{ type: 'linear', x0: 0, y0: 0, x1: 0.5, y1: 1, tone }]; }, 'más en la capa': () => { tone.mix = { blue: [20, 60, 30] }; }, 'su luz': () => { tone.exposure = 0.5; }, 'su forma': () => { edit.masks[0].x1 = 0.9; },
    'solo en lo claro': () => { edit.masks[0].range = 'lights'; }, 'la foto, con la capa': () => { edit.exposure = 0.4; }, 'su foto': () => { pixels = photo; key = 'una'; }, 'otra capa debajo': () => { edit.masks.unshift({ type: 'radial', x: 0.5, y: 0.5, rx: 0.4, ry: 0.4, angle: 0, feather: 0.5, tone: { mix: { green: [0, 50, 30] } } }); at = 1; },
    'la de debajo': () => { edit.masks[0].tone.mix.green[1] = -80; }, 'y la de encima': () => { tone.mix.blue[1] = -50; },
  };
  for (const [what, step] of Object.entries(steps)) { const old = paint.draw(asked()).slice(); step(); check(what); assert.notDeepEqual(paint.draw(asked()), old, `${what} se nota`); }
});
