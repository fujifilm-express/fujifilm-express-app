import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanEdit, geometryOnly, portable, restyle, toneOnly } from '../develop.js';
import { MAX_MASKS, MAX_ZONES, applyMasks, focusLayers, needs, placing, readMap, spot, spotName, toneWeight, weigher } from '../masks.js';

const linear = { type: 'linear', x0: 0.5, y0: 0.2, x1: 0.5, y1: 0.8, tone: { exposure: 1 } };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ${b}`);

// El motor en Rust comprueba estos mismos valores: la vista previa y el JPEG exportado deben coincidir.
test('los pesos son los que usa la exportación', () => {
  const { areas, tones } = JSON.parse(readFileSync(new URL('fixtures/masks.json', import.meta.url)));
  for (const { w, h, mask, map, points } of areas) { const f = weigher(mask, w, h, { [mask.what]: map }); for (const [x, y, v] of points) near(f(x, y), v, 0.001); }
  for (const [range, l, v] of tones) near(toneWeight(range, l), v, 0.001);
});
test('cada máscara actúa donde debe y la inversa es lo contrario', () => {
  const f = weigher(linear, 300, 200), g = weigher({ ...linear, invert: true }, 300, 200);
  assert.deepEqual([f(10, 10), f(10, 190), f(150, 100)], [1, 0, 0.5]);
  for (const y of [10, 77, 190]) near(f(5, y) + g(5, y), 1);
  const c = weigher({ type: 'radial', x: 0.5, y: 0.5, rx: 0.1, ry: 0.1, angle: 0, feather: 0.5 }, 300, 200);
  assert.deepEqual([c(150, 100), c(150, 140), c(185, 100)], [1, 0, 0]);
});
test('un trazo que sigue creciendo da lo mismo que uno entero, y el borrador quita', () => {
  const whole = { type: 'brush', strokes: [{ r: 0.05, soft: 0.5, p: [0.2, 0.2, 0.6, 0.5, 0.8, 0.2] }] };
  const live = { type: 'brush', strokes: [{ r: 0.05, soft: 0.5, p: [0.2, 0.2] }] };
  weigher(live, 300, 200);
  live.strokes[0].p.push(0.6, 0.5); weigher(live, 300, 200); live.strokes[0].p.push(0.8, 0.2);
  const a = weigher(whole, 300, 200), b = weigher(live, 300, 200);
  for (let x = 0; x < 300; x += 7) for (let y = 0; y < 200; y += 7) near(a(x, y), b(x, y));
  assert.equal(a(180, 100), 1);
  whole.strokes.push({ r: 0.1, soft: 0, erase: true, p: [0.6, 0.5] });
  assert.equal(weigher(whole, 300, 200)(180, 100), 0);
});
test('un trazo flojo suma en cada pasada y solo guarda su fuerza si no es toda', () => {
  const s = { r: 0.1, soft: 0, flow: 0.5, p: [0.5, 0.5] }, at = (...strokes) => weigher({ type: 'brush', strokes }, 300, 200)(150, 100);
  near(at(s), 0.5); near(at(s, { ...s }), 0.75); near(at({ ...s, flow: 1 }, { ...s, erase: true }), 0.5);
  const kept = (flow) => cleanEdit({ masks: [{ type: 'brush', strokes: [{ ...s, flow }], tone: { exposure: 1 } }] }).masks[0].strokes[0].flow;
  assert.deepEqual([kept(0.5), kept(1), kept(undefined), kept(0)], [0.5, undefined, undefined, 0.01]);
  assert.throws(() => kept('x'));
});
test('la vista y la foto se corresponden con giro, enderezado y recorte', () => {
  const v = placing({ w: 300, h: 200 }, 93, { w: 180, h: 270 }, { x: 20, y: 30, w: 100, h: 90 }), [x, y] = v.toView(120, 80), back = v.toBase(x, y);
  near(back[0], 120); near(back[1], 80);
  const quarter = placing({ w: 300, h: 200 }, 90, { w: 200, h: 300 }, { x: 0, y: 0, w: 200, h: 300 }).toBase(200, 0);
  near(quarter[0], 0); near(quarter[1], 0);
});
test('aclara solo su zona y sus tonos, sin tocar la transparencia', () => {
  const run = (mask) => applyMasks(Uint8ClampedArray.from({ length: 4 * 20 * 4 }, (_, i) => (i % 4 === 3 ? 7 : (i >> 2) % 4 < 2 ? 40 : 230)), { w: 4, h: 20 }, 0, { w: 4, h: 20 }, { x: 0, y: 0, w: 4, h: 20 }, [mask]);
  const all = run(linear), last = 4 * 19 * 4;
  assert.ok(all[0] > 50 && all[last] === 40 && all[3] === 7);
  const lights = run({ ...linear, range: 'lights' });
  assert.ok(lights[0] === 40 && lights[8] > 230);
});
test('una capa oculta no hace nada y la intensidad la reparte', () => {
  const run = (mask) => applyMasks(new Uint8ClampedArray(4 * 4 * 20).fill(100), { w: 4, h: 20 }, 0, { w: 4, h: 20 }, { x: 0, y: 0, w: 4, h: 20 }, [mask])[0];
  const full = run(linear), half = run({ ...linear, amount: 0.5 });
  assert.equal(run({ ...linear, off: true }), 100);
  assert.equal(run({ ...linear, amount: 0 }), 100);
  near(half - 100, (full - 100) / 2, 1);
  assert.deepEqual(cleanEdit({ masks: [{ ...linear, off: true, amount: 0.5 }, { ...linear, off: false, amount: 1 }] }).masks, [{ ...linear, off: true, amount: 0.5 }, linear]);
  assert.throws(() => cleanEdit({ masks: [{ ...linear, amount: 'x' }] }), /Máscara/);
  const sky = { type: 'auto', what: 'sky', strokes: [], tone: { exposure: 1 } };
  assert.deepEqual(portable({ masks: [{ ...sky, off: true }] }), {});
});
test('se validan y se guardan solo las que cambian algo', () => {
  const e = cleanEdit({ exposure: 0.5, masks: [linear, { ...linear, tone: {} }, { type: 'brush', strokes: [], tone: { contrast: 5 } }] });
  assert.deepEqual(e, { exposure: 0.5, masks: [linear] });
  assert.equal(cleanEdit({ masks: [{ ...linear, tone: { exposure: 0 } }] }), null);
  for (const bad of [{ type: 'otra', tone: { exposure: 1 } }, { ...linear, x0: NaN }, { ...linear, range: 'x' }, { type: 'brush', strokes: [{ r: 0.1, soft: 1, p: [1] }], tone: { exposure: 1 } }]) assert.throws(() => cleanEdit({ masks: [bad] }), /Máscara/);
  assert.throws(() => cleanEdit({ masks: Array(MAX_MASKS + 1).fill(linear) }), /máscaras/);
  assert.deepEqual([toneOnly(e), geometryOnly({ ...e, turns: 1 })], [{ exposure: 0.5 }, { turns: 1 }]);
});
test('una máscara automática cubre lo que encontró el motor, y el borrador la corrige', () => {
  const map = readMap(Uint8Array.from([2, 0, 1, 0, 255, 0]).buffer), sky = { type: 'auto', what: 'sky', strokes: [], tone: { exposure: 1 } };
  assert.deepEqual([map.w, map.h, [...map.v]], [2, 1, [255, 0]]);
  const f = weigher(sky, 200, 100, { sky: map });
  assert.deepEqual([f(10, 50), f(100, 50), f(190, 50)], [1, 0.5, 0]);
  assert.equal(weigher({ ...sky, strokes: [{ r: 0.5, soft: 0, erase: true, p: [0.2, 0.5] }] }, 200, 100, { sky: map })(10, 50), 0);
  assert.deepEqual(cleanEdit({ masks: [sky] }).masks, [sky]);
  assert.throws(() => cleanEdit({ masks: [{ ...sky, what: 'otra' }] }));
});
test('un estilo cambia la luz, el color y lo automático, y respeta lo propio de la foto', () => {
  for (const { own, look, want } of JSON.parse(readFileSync(new URL('fixtures/looks.json', import.meta.url)))) assert.deepEqual(cleanEdit(restyle(own, look)), want);
  assert.deepEqual(portable({ exposure: 0, turns: 1, masks: [{ type: 'brush', strokes: [], tone: { exposure: 1 } }] }), {}, 'nada que llevar');
});
test('si en la foto no hay cielo, su máscara no hace nada, ni invertida', () => {
  const data = Uint8ClampedArray.from([100, 100, 100, 255]), m = { type: 'auto', what: 'sky', strokes: [], invert: true, tone: { exposure: 1 } }, one = { w: 1, h: 1 }, crop = { x: 0, y: 0, w: 1, h: 1 };
  assert.deepEqual([...applyMasks(data, one, 0, one, crop, [m])], [100, 100, 100, 255]);
});
test('las zonas de una capa suman y restan, en orden, y la inversa vale para su zona', () => {
  const dab = (x, more) => ({ type: 'brush', strokes: [{ r: 0.08, soft: 0, p: [x, 0.5] }], ...more });
  const m = { ...dab(0.2), zones: [dab(0.6), dab(0.2, { less: true })] }, f = weigher(m, 300, 200), g = weigher({ ...m, invert: true }, 300, 200);
  assert.deepEqual([f(60, 100), f(180, 100), f(280, 100)], [0, 1, 0]);
  assert.deepEqual([g(60, 100), g(180, 100), g(280, 100)], [0, 1, 1]);
  assert.equal(weigher({ ...dab(0.2), zones: [dab(0.2, { less: true }), dab(0.2)] }, 300, 200)(60, 100), 1, 'cuenta el orden');
  assert.equal(weigher({ ...dab(0.2), zones: [{ type: 'auto', what: 'sky', strokes: [], less: true }] }, 300, 200)(60, 100), 1, 'sin cielo no resta');
  assert.deepEqual(needs({ ...dab(0.2), zones: [{ type: 'auto', what: 'sky' }] }), ['sky']);
});
test('lo dibujado con zonas es lo que dan los pesos', () => {
  const size = { w: 60, h: 40 }, all = { x: 0, y: 0, ...size }, m = { ...linear, zones: [{ type: 'radial', x: 0.5, y: 0.5, rx: 0.2, ry: 0.3, angle: 20, feather: 0.5, less: true }, { type: 'brush', strokes: [{ r: 0.1, soft: 0.5, p: [0.8, 0.8] }] }], invert: true };
  const paint = (own) => applyMasks(new Uint8ClampedArray(4 * 60 * 40).fill(100), size, 0, size, all, [own]), top = paint({ ...m, type: 'brush', strokes: [], zones: undefined })[0];
  const check = () => { const got = paint(m), f = weigher(m, 60, 40); for (let y = 0; y < 40; y += 3) for (let x = 0; x < 60; x += 3) near(got[4 * (y * 60 + x)], 100 + (top - 100) * f(x + 0.5, y + 0.5), 1); };
  check();
  m.zones[1].strokes[0].p.push(0.3, 0.9); check(); // el trazo sigue creciendo
  m.zones[0].x = 0.3; check();
  m.zones.pop(); check();
});
test('las zonas se validan, y un estilo solo lleva las automáticas', () => {
  const sky = { type: 'auto', what: 'sky', strokes: [], tone: { exposure: 1 } }, hand = { type: 'linear', x0: 0, y0: 0, x1: 1, y1: 1, less: true }, found = { type: 'auto', what: 'subject', strokes: [], less: true };
  const m = { ...sky, zones: [hand, found, { type: 'brush', strokes: [] }] };
  assert.deepEqual(cleanEdit({ masks: [m] }).masks, [{ ...sky, zones: [hand, found] }]);
  assert.deepEqual(portable({ masks: [m] }).masks, [{ ...sky, zones: [found] }]);
  assert.throws(() => cleanEdit({ masks: [{ ...sky, zones: [{ type: 'otra' }] }] }), /Máscara/);
  assert.throws(() => cleanEdit({ masks: [{ ...sky, zones: Array(MAX_ZONES + 1).fill(hand) }] }), /zonas/);
});
test('restar quita siempre, también de una capa invertida, y cada zona se invierte por su lado', () => {
  const round = (x, more) => ({ type: 'radial', x, y: 0.5, rx: 0.1, ry: 0.1, angle: 0, feather: 0, ...more }), at = (m, x) => weigher({ ...m, tone: {} }, 300, 200)(x, 100);
  const out = { ...round(0.25), invert: true };
  assert.deepEqual([at(out, 75), at(out, 225)], [0, 1]);
  assert.deepEqual([75, 150, 225].map((x) => at({ ...out, zones: [round(0.75, { less: true })] }, x)), [0, 1, 0]);
  assert.deepEqual([75, 150, 225].map((x) => at({ ...round(0.25), zones: [round(0.25, { invert: true, less: true })] }, x)), [1, 0, 0]);
  const [m] = cleanEdit({ masks: [{ ...out, zones: [round(0.75, { less: true, invert: true })], tone: { blur: 20 } }] }).masks;
  assert.deepEqual([m.invert, m.zones[0].invert, m.zones[0].less], [true, true, true]);
  assert.deepEqual(['  Cara   de Ana ', '', 7].map((name) => cleanEdit({ masks: [{ ...out, name, tone: { blur: 20 } }] }).masks[0].name), ['Cara de Ana', undefined, undefined]);
});
test('un objeto señalado se guarda como un punto o un recuadro de la foto', () => {
  assert.deepEqual([spot('object-2500-10000'), spot('object-0-0-5000-2500')], [[0.25, 1], [0, 0, 0.5, 0.25]]);
  for (const bad of ['object', 'object-', 'object-1', 'object-1-2-3', 'object-01-2', 'object-1-10001', 'object-9-0-1-5', 'object--1-2', 'sky', null]) assert.equal(spot(bad), null, String(bad));
  assert.equal(spotName([[0.25, 1.2]]), 'object-2500-10000');
  assert.equal(spotName([[0.5, 0.1], [0.2, 0.3], [0.4, 0.6], [0.3, -0.1]]), 'object-2000-0-5000-6000', 'cabe todo lo rodeado');
  assert.equal(spotName([[0.5, 0.5], [0.5, 0.5]]), null);
  const m = { type: 'auto', what: 'object-2500-5000', strokes: [], tone: { exposure: 1 } };
  assert.deepEqual(cleanEdit({ masks: [m] }), { masks: [m] });
  assert.throws(() => cleanEdit({ masks: [{ ...m, what: 'object-x' }] }));
});
// Al seguir un trazo solo se rehace lo que toca: tiene que dar lo mismo que empezar de cero.
test('pintar poco a poco da lo mismo que calcularlo todo', () => {
  const base = { w: 300, h: 200 }, map = { w: 150, h: 100, v: Uint8Array.from({ length: 15000 }, (_, i) => (i * 7) % 256) }, maps = { subject: map };
  const line = (x, y, more) => ({ r: 0.06, soft: 0.5, p: [x, y], ...more });
  for (const [degrees, frame] of [[0, base], [90, { w: 200, h: 300 }], [7, { ...base, flip: true }]]) for (const first of [{ type: 'auto', what: 'subject' }, { type: 'brush' }]) {
    const m = { ...first, strokes: [line(0.1, 0.1)], tone: { blur: 50 } }, twin = { ...m, strokes: [...m.strokes] }, crop = { x: 5, y: 5, w: 180, h: 180 };
    const same = (what, list = [m]) => {
      const now = focusLayers({}, base, degrees, frame, crop, list, maps), fresh = focusLayers({}, { ...base }, degrees, frame, { ...crop }, structuredClone(list), { subject: { ...map } });
      now.forEach((l, i) => assert.deepEqual(l.v, fresh[i].v, `${degrees} ${first.type} ${what}`));
    };
    same('al empezar');
    for (let i = 1; i < 8; i++) { m.strokes[0].p.push(i / 8, 0.1 + i / 10); same('sigue'); }
    m.strokes.push(line(1, 1, { erase: true, flow: 0.5 })); same('borra junto al borde');
    m.strokes[1].p.push(0.2, 0.9); same('sigue borrando', [m, twin]);
    m.strokes[1].p.push(0.1, 0.1); same('con otra capa igual', [twin, m]);
    m.invert = true; same('invertida'); m.strokes.pop(); same('al deshacer'); m.strokes.pop(); same('sin trazos');
    m.strokes.push(line(0.5, 0.5)); same('otra vez'); crop.x = 20; same('otro encuadre');
  }
});
