import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDetail, applyEffects, blurred, rowsOf, softened } from '../detail.js';
import { applyTone } from '../develop.js';
import { applyFocus } from '../focus.js';
import { applyMasks, focusLayers, warp, weigh } from '../masks.js';
import { setupPaint } from '../retouch-paint.js';
import { keepMasks, packMasks, setupStrips, split } from '../retouch-strips.js';

const W = 90, H = 61, size = { w: W, h: H }, win = { x: 4, y: 3, w: 70, h: 53 };
const pixels = (w, h) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 37) % 251));
const stroke = (x, more) => ({ r: 0.1, soft: 0.5, p: [x, 0.3, x + 0.2, 0.5], ...more });
const start = () => ({ exposure: 0.3, saturation: 20, vignette: -40, grain: 30, masks: [
  { type: 'auto', what: 'sky', strokes: [stroke(0.2, { erase: true })], tone: { exposure: -1 } },
  { type: 'radial', x: 0.5, y: 0.5, rx: 0.3, ry: 0.2, angle: 20, feather: 0.5, range: 'lights', tone: { contrast: 40 } },
  { type: 'brush', strokes: [stroke(0.1), stroke(0.5)], invert: true, tone: { temperature: 50 } },
] });
const sky = () => ({ w: 45, h: 30, v: Uint8Array.from({ length: 45 * 30 }, (_, i) => (i < 600 ? 255 : i % 90)) });
function direct(edit, place, maps, tint) {
  const e = structuredClone(edit), [base, degrees, frame, crop] = place, n = edit.masks.indexOf(tint);
  const d = frame.kx ? warp(pixels(W, H), ...place) : pixels(crop.w, crop.h), raw = d.slice();
  applyDetail(d, 4, crop.w, crop.h, W, e); applyFocus(d, 4, raw, crop.w, crop.h, W, focusLayers(e, ...place, e.masks, maps)); applyTone(d, 4, e, { w: crop.w, h: crop.h, long: W }); applyMasks(d, base, degrees, frame, crop, e.masks, e.masks[n] ?? null, maps);
  return applyEffects(d, 4, crop, crop, W, e);
}

/** Un `Worker` de mentira con el mismo código, que copia los mensajes como los de verdad. */
async function worker() {
  const source = (await import('node:fs')).readFileSync(new URL('../retouch-worker.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace('onmessage =', 'const onmessage =');
  const w = { postMessage: (m) => { const copy = structuredClone(m); queueMicrotask(() => w.on({ data: copy })); }, terminate() { w.dead = true; } };
  w.on = new Function('shareRoom', 'softened', 'rowsOf', 'warp', 'weigh', 'keepMasks', 'setupPaint', 'postMessage', `${source}; return onmessage;`)(() => {}, softened, rowsOf, warp, weigh, keepMasks, setupPaint, (m) => { if (!w.mute) queueMicrotask(() => w.onmessage({ data: structuredClone(m) })); });
  return w;
}
async function team(count) {
  const all = await Promise.all(Array.from({ length: count }, worker)), strips = setupStrips({ count, make: () => all.shift() });
  await new Promise((r) => setTimeout(r));
  assert.ok(strips.live);
  return strips;
}

test('las franjas cubren todas las filas una vez', () => {
  for (const [h, n] of [[61, 7], [3, 8], [1000, 1]]) {
    const rows = split(h, n);
    assert.equal(rows.reduce((y, r) => { assert.equal(r.y, y); assert.ok(r.h > 0); return y + r.h; }, 0), h);
  }
});
test('con tonos elegidos, las franjas cogen filas de más y empiezan en una celda', () => {
  for (const [h, n] of [[1001, 7], [17, 3], [5, 4]]) {
    const rows = split(h, n, 8, 40);
    assert.equal(rows.reduce((y, r) => { assert.equal(r.y, y); assert.ok(r.h > 0 && r.y % 8 === 0 && r.from % 8 === 0); assert.ok((r.to === h || r.to === r.y + r.h + 40) && r.from === Math.max(0, r.y - 40)); return y + r.h; }, 0), h);
  }
});
test('un desenfoque grande, ampliado por franjas, es el mismo que de una vez', () => {
  const w = 130, h = 97, px = pixels(w, h);
  for (const kind of ['wide', 'soft4', 'glow']) { // a 1500 de lado, todos se reducen antes
    const soft = softened(px, kind, w, h, 1500), whole = blurred(px, kind, w, h, 1500), k = whole.length / h;
    assert.ok(soft[0].f > 1);
    for (const r of split(h, 4)) assert.deepEqual(rowsOf(soft, w, r.from, r.to, px.subarray(r.from * w * 4, r.to * w * 4)), whole.slice(r.from * k, r.to * k), kind);
  }
});
test('por franjas sale exactamente lo mismo que de una vez', async () => {
  const strips = await team(4), edit = start();
  let maps = { sky: sky() }, degrees = 0, frame = size, turn = 0, tint = null;
  const check = async (what, at) => {
    const place = [size, degrees, frame, win], key = `${turn} ${degrees} ${frame.kx}`;
    const got = await strips.draw({ key, pixels: () => pixels(win.w, win.h), bent: frame.kx && { key: turn, pixels: () => pixels(W, H) }, edit, masks: edit.masks, at, area: win, place, tint, maps });
    assert.deepEqual(got, direct(edit, place, maps, tint), what);
  };
  await check('al abrir', null);
  edit.masks[2].tone.temperature = -80; await check('un control', 2);
  edit.masks[2].strokes[1].p.push(0.9, 0.9); await check('sigue el trazo', 2);
  edit.masks[2].strokes.push(stroke(0.3, { erase: true })); await check('otro trazo', 2);
  tint = edit.masks[2]; await check('en rojo', 2); tint = null;
  edit.masks[1].range = 'darks'; await check('otros tonos', 1);
  edit.clarity = 40; edit.sharpen = 60; await check('detalle', null); delete edit.clarity; await check('otro detalle', 0);
  edit.masks[1].tone.blur = 90; edit.masks[2].tone.clarity = 60; edit.mist = 40; await check('desenfoque por capas', 1); edit.masks[1].tone.blur = 50; await check('menos desenfoque', 1); edit.masks[1].tone.mix = { green: [30, 20, 10] }; await check('color en una capa', 1); edit.mix = { blue: [20, 40, -80], orange: [0, -30, 60] }; await check('color en toda la foto', null);
  edit.denoise = 70; await check('ruido', null); edit.masks[2].tone.denoise = 90; await check('ruido en una capa', 2); delete edit.denoise; delete edit.masks[2].tone.denoise;
  edit.masks[0].tone.blur = 100; await check('cielo desenfocado', 0); edit.masks[0].strokes[0].p.push(0.7, 0.2); await check('se corrige su borde', 0); edit.masks[0].invert = true; await check('lo demás desenfocado', 0);
  const place = [size, degrees, frame, win], go = (rough) => strips.draw({ key: `${turn} ${degrees} ${frame.kx}`, pixels: () => pixels(win.w, win.h), edit, masks: edit.masks, at: 0, area: win, place, tint, maps, rough });
  edit.masks[0].strokes[0].p.push(0.3, 0.8); await go(true); assert.ok(strips.behind, 'mientras se pinta, el desenfoque espera');
  assert.deepEqual(await go(false), direct(edit, place, maps, tint)); assert.ok(!strips.behind);
  edit.masks.reverse(); await check('en otro orden', 2); edit.masks.reverse(); await check('y de vuelta', 0);
  edit.masks = structuredClone(edit.masks); edit.masks[2].strokes.pop(); await check('al deshacer', 2);
  delete edit.sharpen; degrees = 3; await check('girada', 2);
  for (const d of [0, 2, -7, 90]) { degrees = d; turn++; frame = { ...size, kx: 0.002, ky: 0.001 }; await check('foto nueva ya girada', null); degrees += 4; await check('la misma, girando', null); }
  degrees = 3; frame = { ...size, kx: 0.002, ky: 0.001 }; await check('con perspectiva', null); edit.denoise = 20; edit.clarity = -30; await check('con perspectiva y detalle', 0);
  const layers = edit.masks; edit.masks = []; await check('sin capas', null); edit.masks = layers;
  strips.clear(); turn++; maps = { sky: { ...sky(), v: sky().v.reverse() } }; await check('otra foto', 0);
  maps = {}; await check('sin cielo', 0);
  edit.masks.shift(); await check('una menos', 0);
  edit.masks[0].zones = [{ type: 'brush', less: true, strokes: [{ r: 0.1, soft: 0.5, p: [0.4, 0.4] }] }]; await check('con zonas', 0);
  edit.masks[0].zones[0].strokes[0].p.push(0.6, 0.6); await check('pintando en una zona', 0);
});
test('de un trazo solo viajan los puntos nuevos', () => {
  const pack = packMasks(), keep = keepMasks(), m = start().masks[2];
  const first = keep.read(structuredClone(pack([m])))[0];
  m.strokes[1].p.push(0.7, 0.7);
  const sent = pack([m]);
  assert.deepEqual(sent[0].strokes.map((s) => s.p), [[], [0.7, 0.7]]);
  const again = keep.read(structuredClone(sent))[0];
  assert.equal(again, first); assert.equal(again.strokes[1], first.strokes[1]);
  assert.deepEqual(again, m);
});
test('si uno falla, se avisa y no se vuelve a contar con ellos', async () => {
  const all = [await worker(), await worker()], copy = [...all], strips = setupStrips({ count: 2, make: () => copy.shift() });
  await new Promise((r) => setTimeout(r));
  all[1].mute = true;
  const edit = start(), job = strips.draw({ key: '1', pixels: () => pixels(win.w, win.h), edit, masks: edit.masks, at: null, area: win, place: [size, 0, size, win], maps: {} });
  await new Promise((r) => setTimeout(r));
  all[1].onerror();
  await assert.rejects(job);
  assert.equal(strips.live, false); assert.ok(all.every((w) => w.dead));
  assert.equal(setupStrips({ count: 1, make: () => { throw new Error('sin workers'); } }).live, false);
});
// Cada nivel se hacía al llegar a él: al subir el control había una pausa en cada uno.
test('al subir el desenfoque no se hace nada nuevo', async () => {
  const all = [await worker(), await worker()], asked = [], copy = all.map((w) => ({ get onmessage() { return w.onmessage; }, set onmessage(f) { w.onmessage = f; }, terminate: () => w.terminate(), postMessage: (m) => { if (m.what === 'blur') asked.push(m.kind); w.postMessage(m); } }));
  const strips = setupStrips({ count: 2, make: () => copy.shift() }), edit = { blur: 10, masks: [] };
  while (!strips.live) await new Promise((ok) => setTimeout(ok));
  const draw = () => strips.draw({ key: 'x', pixels: () => pixels(win.w, win.h), edit, masks: edit.masks, place: [size, 0, size, win], at: null, area: win });
  const soft = await draw(), first = asked.length;
  assert.ok(first > 0);
  edit.blur = 95;
  assert.notDeepEqual(await draw(), soft); assert.equal(asked.length, first);
});
