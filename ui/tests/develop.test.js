import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SLIDERS, cleanEdit, toneTables, applyTone, dragCrop, dragSide, turnCrop, snapshot, fade, untouched } from '../develop.js';
import { applyMasks } from '../masks.js';
import { applyDetail, lifts } from '../detail.js';

const ramp = () => Uint8Array.from({ length: 256 * 3 }, (_, i) => Math.floor(i / 3));

test('sin ajustes no cambia ni un píxel', () => {
  assert.deepEqual(applyTone(ramp(), 3, {}), ramp());
  for (const t of toneTables({})) t.forEach((v, i) => assert.ok(Math.abs(v - i) < 0.01));
  assert.equal(cleanEdit({ exposure: 0, angle: 0, turns: 4, crop: { x: 0, y: 0, w: 1, h: 1 } }), null);
});
test('una foto con RAF empieza en RAW, tenga o no JPEG', () => {
  for (const raw of [['RAF', 'JPG'], ['RAF']]) assert.deepEqual(untouched(raw), { raw: true });
  assert.deepEqual(untouched(['JPG']), {});
});
test('las curvas nunca invierten tonos, ni con todo al extremo', () => {
  const ends = (k) => { const s = SLIDERS.find((x) => x.key === k); return [s.min, 0, s.max]; };
  for (const exposure of ends('exposure')) for (const contrast of ends('contrast')) for (const temperature of ends('temperature'))
    for (const t of toneTables({ exposure, contrast, temperature })) for (let i = 1; i < 256; i++) assert.ok(t[i] >= t[i - 1] - 1e-3, JSON.stringify({ exposure, contrast, temperature, i }));
  for (const highlights of ends('highlights')) for (const shadows of ends('shadows')) lifts({ highlights, shadows })?.forEach((k, i, t) => assert.ok(!i || k * i >= t[i - 1] * (i - 1) - 1e-3, JSON.stringify({ highlights, shadows, i })));
});
test('cada control actúa en su sentido', () => {
  const mid = (e, c = 1) => toneTables(e)[c][128];
  assert.ok(mid({ exposure: 1 }) > 150 && mid({ exposure: -1 }) < 110);
  const flat = (v, e) => applyDetail(new Uint8ClampedArray(40 * 30 * 4).fill(v), 4, 40, 30, 1000, e)[2000];
  assert.ok(flat(60, { shadows: 100 }) > 75 && Math.abs(flat(230, { shadows: 100 }) - 230) < 3);
  assert.ok(flat(200, { highlights: -100 }) < 180 && Math.abs(flat(30, { highlights: -100 }) - 30) < 3);
  assert.ok(mid({ temperature: 50 }, 0) > 128 && mid({ temperature: 50 }, 2) < 128);
  const grey = applyTone(Uint8Array.from([200, 100, 50]), 3, { saturation: -100 });
  assert.ok(grey[0] === grey[1] && grey[1] === grey[2]);
  assert.deepEqual([...applyTone(Uint8Array.from([0, 0, 0, 9, 255, 255, 255, 9]), 4, { exposure: 2, contrast: 100 })], [0, 0, 0, 9, 255, 255, 255, 9]); // alfa intacto
});
test('recorte: límites, proporción y giro', () => {
  const near = (a, b) => assert.ok(Object.keys(b).every((k) => Math.abs(a[k] - b[k]) < 1e-9), JSON.stringify([a, b]));
  near(dragCrop(0.2, 0.2, 5, 5, null), { x: 0.2, y: 0.2, w: 0.8, h: 0.8 });
  near(dragCrop(0.8, 0.8, 0.3, 0.7, 2), { x: 0.3, y: 0.55, w: 0.5, h: 0.25 });
  near(dragCrop(0.9, 0.5, 2, 0.6, 1), { x: 0.9, y: 0.5, w: 0.1, h: 0.1 });
  const all = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };
  near(dragSide(all, 'l', 0.4, 0.9, null), { x: 0.4, y: 0.2, w: 0.4, h: 0.6 });
  near(dragSide(all, 'b', 0, 5, null), { x: 0.2, y: 0.2, w: 0.6, h: 0.8 });
  near(dragSide(all, 'r', 0.6, 0, 1), { x: 0.2, y: 0.3, w: 0.4, h: 0.4 }); // con proporción se abre desde el centro
  near(dragSide(all, 't', 0, -3, 2), { x: 0, y: 0.3, w: 1, h: 0.5 });
  let c = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }; const first = c;
  for (let i = 0; i < 4; i++) c = turnCrop(c);
  near(c, first);
  assert.throws(() => cleanEdit({ exposure: 'x' })); assert.throws(() => cleanEdit({ crop: { x: NaN, y: 0, w: 1, h: 1 } }));
  assert.deepEqual(cleanEdit({ exposure: 99, crop: { x: 0.9, y: 0, w: 0.5, h: 1 }, otra: 1 }), { exposure: 2, crop: { x: 0.5, y: 0, w: 0.5, h: 1 } });
});
// El motor en Rust comprueba estos mismos valores: la vista previa y el JPEG exportado deben coincidir.
test('las curvas son las que usa la exportación', () => {
  for (const { edit, curves } of JSON.parse(readFileSync(new URL('fixtures/tone.json', import.meta.url))))
    toneTables(edit).forEach((t, c) => curves[c].forEach((v, i) => assert.ok(Math.abs(t[i * 15] - v) < 0.05, `${JSON.stringify(edit)} ${c} ${i}`)));
});

test('lo guardado no cambia al seguir retocando la misma foto', () => {
  const edit = { exposure: 0.5, masks: [{ type: 'auto', what: 'sky', strokes: [], tone: { exposure: 1 } }], double: { photo: 'a1', mode: 'additive', amount: 70, x: 0, y: 0, size: 1 } };
  const saved = snapshot(edit), before = JSON.stringify(saved);
  edit.exposure = 1; edit.masks[0].tone.exposure = -1; edit.double.amount = 20;
  assert.equal(JSON.stringify(saved), before);
  assert.notEqual(JSON.stringify(snapshot(edit)), before);
});
test('la pantalla de retoque no se queda con el mismo objeto como guardado', async () => {
  const { readFileSync } = await import('node:fs');
  assert.doesNotMatch(readFileSync(new URL('../retouch-view.js', import.meta.url), 'utf8'), /saved = edit;/);
});
test('un estilo con menos fuerza se queda a medio camino, también sus capas', () => {
  const look = { exposure: 1, saturation: -40, mix: { red: [20, -40, 10] }, curve: [[0, 40], [255, 235]], masks: [{ type: 'tones', range: 'lights', amount: 0.8, tone: { mist: 60 } }] };
  const half = fade(look, 0.5);
  assert.deepEqual([half.exposure, half.saturation, half.mix.red, half.curve], [0.5, -20, [10, -20, 5], [[0, 20], [255, 245]]]);
  assert.deepEqual([half.masks[0].amount, half.masks[0].tone], [0.4, { mist: 60 }]);
  assert.deepEqual([fade(look, 1), fade({ exposure: 1 }, 0)], [cleanEdit(look), {}]);
  assert.deepEqual(look.curve[0], [0, 40], 'el estilo guardado no cambia');
});
// Cada color topaba por su lado: el naranja de un atardecer se iba al amarillo y el azul del cielo, al violeta.
test('al cambiar la luz, los colores conservan su tono', () => {
  const place = ([r, g, b]) => (g - Math.min(r, g, b)) / (Math.max(r, g, b) - Math.min(r, g, b)), orange = [250, 190, 120], sky = [10, 90, 140];
  const of = (px, edit) => [...applyTone(Uint8ClampedArray.from(px), 3, edit)];
  for (const [px, edit] of [[orange, { exposure: 1 }], [orange, { contrast: 80 }], [sky, { contrast: 80 }], [sky, { curve: [[0, 0], [70, 45], [185, 215], [255, 255]] }]]) assert.ok(Math.abs(place(of(px, edit)) - place(px)) < 0.09, `${px} ${JSON.stringify(edit)}: ${of(px, edit)}`);
  for (const v of [0, 90, 255]) { const [r, g, b] = of([v, v, v], { exposure: 0.7, contrast: 30 }); assert.ok(r === g && g === b, 'un gris sigue gris'); }
  assert.deepEqual(of(orange, { temperature: 20 }), of(orange, { temperature: 20, exposure: 0 }));
});
test('la viveza da menos color a la piel que a lo demás', () => {
  const spread = (px) => Math.max(...px) - Math.min(...px), more = (px, edit) => spread([...applyTone(Uint8ClampedArray.from(px), 3, edit)]) / spread(px);
  const skin = [200, 150, 120], blue = [120, 150, 200];
  assert.ok(more(skin, { vibrance: 80 }) - 1 < (more(blue, { vibrance: 80 }) - 1) * 0.5, `${more(skin, { vibrance: 80 })} ${more(blue, { vibrance: 80 })}`);
  assert.ok(Math.abs(more(skin, { vibrance: -60 }) - more(blue, { vibrance: -60 })) < 0.02, 'al bajar, igual');
});
// Lo que no cabía en la pantalla se cortaba canal a canal: un cielo turquesa se volvía azul puro.
test('saturar no cambia de tono lo que ya tiene mucho color', () => {
  const hue = ([r, g, b]) => Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180 / Math.PI;
  for (const px of [[5, 105, 150], [250, 170, 70], [240, 215, 90], [30, 140, 60]]) {
    const out = [...applyTone(Uint8ClampedArray.from(px), 3, { saturation: 50 })];
    assert.ok(Math.abs(hue(out) - hue(px)) < 4, `${px} → ${out}`);
    assert.ok(Math.max(...out) - Math.min(...out) > Math.max(...px) - Math.min(...px), `${px} gana color: ${out}`);
  }
});
test('una capa satura igual que la foto entera', () => {
  const px = Uint8ClampedArray.from([5, 105, 150, 255, 250, 170, 70, 255, 200, 150, 120, 255, 90, 90, 90, 255]), size = { w: 4, h: 1 }, tone = { saturation: 50, vibrance: 40 };
  const layer = applyMasks(px.slice(), size, 0, size, { x: 0, y: 0, ...size }, [{ type: 'radial', x: 0.5, y: 0.5, rx: 50, ry: 50, angle: 0, feather: 0, tone }]);
  assert.deepEqual([...layer], [...applyTone(px.slice(), 4, tone)]);
});
