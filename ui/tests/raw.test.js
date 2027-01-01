import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanEdit, geometryOnly, portable, restyle } from '../develop.js';
import { FINE, LIGHT, afterRaw, lightOf, setupRaw } from '../raw-view.js';

test('un retoque que parte del RAW lo recuerda', () => {
  assert.deepEqual(cleanEdit({ raw: true }), { raw: true });
  assert.equal(cleanEdit({ raw: 'sí' }), null);
  assert.deepEqual(geometryOnly({ raw: true, exposure: 1, flip: true }), { raw: true, flip: true });
});
test('un estilo no cambia de dónde parte la foto; copiar un retoque que parte del RAW, sí', () => {
  assert.deepEqual(portable({ raw: true, exposure: 1 }), { exposure: 1 });
  assert.deepEqual(restyle({ raw: true, exposure: 1 }, { contrast: 5 }), { raw: true, contrast: 5 });
  assert.deepEqual(restyle({ exposure: 1 }, { raw: true, contrast: 5 }), { raw: true, contrast: 5 });
});
test('la luz la pone el motor sobre el RAF y el resto se aplica después', () => {
  const edit = { raw: true, exposure: 1, tint: 0, contrast: 20, masks: [] };
  assert.equal(lightOf(edit), '{"exposure":1}');
  assert.deepEqual(afterRaw(edit), { raw: true, contrast: 20, masks: [] });
});
test('el motor y la pantalla se reparten los mismos ajustes', () => {
  for (const [file, name, list] of [['raw', 'LIGHT', LIGHT], ['raw_fine', 'FINE', FINE]]) {
    const rust = readFileSync(new URL(`../../crates/engine/src/${file}.rs`, import.meta.url), 'utf8').match(new RegExp(`${name}: \\[&str; \\d\\] = \\[([^\\]]+)\\]`))[1];
    assert.deepEqual([...rust.matchAll(/"(\w+)"/g)].map((m) => m[1]), list);
  }
});
test('la nitidez y el ruido de toda la foto también los pone el motor; los de una capa van después', () => {
  const masks = [{ type: 'tones', tone: { exposure: 1, sharpen: 30 } }], edit = { raw: true, sharpen: 40, denoise: 20, clarity: 5, masks };
  assert.deepEqual(JSON.parse(lightOf(edit)), { sharpen: 40, denoise: 20, masks: [{ type: 'tones', tone: { exposure: 1 } }] });
  assert.deepEqual(afterRaw(edit), { raw: true, clarity: 5, masks: [{ type: 'tones', tone: { sharpen: 30 } }] });
});
test('la luz de cada capa también la pone el motor, y su sitio en la lista no cambia', () => {
  const masks = [
    { type: 'tones', tone: { contrast: 9 } },
    { type: 'auto', what: 'sky', strokes: [], name: 'Cielo', tone: { exposure: -1, saturation: 10 } },
    { type: 'tones', off: true, tone: { exposure: 1 } },
  ];
  assert.deepEqual(JSON.parse(lightOf({ raw: true, contrast: 5, masks })), { masks: [
    { type: 'tones' }, { type: 'auto', what: 'sky', strokes: [], tone: { exposure: -1 } }, { type: 'tones' },
  ] });
  assert.equal(lightOf({ contrast: 5, masks: masks.slice(0, 1) }), '{}'); // sin luz en las capas no hay nada que revelar
  assert.deepEqual(afterRaw({ masks }).masks.map((m) => m.tone), [{ contrast: 9 }, { saturation: 10 }, {}]);
  masks[1].range = [1, 2, 3, 4];
  assert.equal(JSON.parse(lightOf({ contrast: 5, masks })).contrast, 5); // decide qué tonos son
});
test('los tonos de una capa son los de antes de cambiar su luz', () => {
  const layer = { type: 'tones', range: 'lights', tone: { exposure: -1, contrast: 9 } }, edit = { masks: [layer] }, tones = { 'tones-0': {} };
  const [first] = afterRaw(edit, tones).masks;
  assert.equal(first.range, undefined);
  assert.deepEqual(first.zones, [{ type: 'auto', what: 'tones-0', strokes: [], less: true, invert: true }]);
  assert.equal(afterRaw(edit, tones).masks[0], first); // el mismo objeto: lo ya calculado de la capa vale
  assert.equal(afterRaw(edit).masks[0].range, 'lights');
  assert.equal(layer.zones, undefined);
});
test('la foto siguiente se prepara una vez, cuando la de ahora se deja quieta', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const node = () => ({ append() {}, setAttribute() {}, getAttribute() {}, classList: { toggle() {} }, getContext: () => ({ drawImage() {} }) });
  globalThis.document = { getElementById: node, createElement: node };
  t.after(() => { delete globalThis.document; });
  const head = new TextEncoder().encode('{"w":1,"h":1,"rows":16,"strips":[],"tones":[]}'), sent = [];
  const reply = new Uint8Array([...new Uint8Array(Uint32Array.of(head.length).buffer), ...head]).buffer;
  t.mock.method(globalThis, 'fetch', async (url, { body }) => { sent.push(`${url.split('=')[1]} ${body}`); return { ok: true, arrayBuffer: async () => reply }; });
  const settled = () => new Promise((done) => { setImmediate(done); });
  let said = '';
  const raw = setupRaw({ ready() {}, choose() {}, failed() {}, say(t) { said = t; } });
  raw.begin('a', true, () => 'b');
  raw.want({ raw: true }); await settled();
  t.mock.timers.tick(500);
  raw.want({ raw: true, exposure: 1 }); await settled();
  t.mock.timers.tick(500);
  assert.equal(said, '');
  assert.deepEqual(sent, ['a {"light":{}}', 'a {"light":{"exposure":1}}']);
  t.mock.timers.tick(300);
  assert.equal(sent.at(-1), 'b {"ahead":true}');
  raw.want({ raw: true, exposure: 2 }); await settled();
  t.mock.timers.tick(5000);
  assert.equal(sent.length, 4);
});
test('sin ampliar se pide la foto pequeña, y la grande que ya esté sirve', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const node = () => ({ append() {}, setAttribute() {}, getAttribute() {}, classList: { toggle() {} }, getContext: () => ({ drawImage() {} }) });
  globalThis.document = { getElementById: node, createElement: node };
  t.after(() => { delete globalThis.document; });
  const head = new TextEncoder().encode('{"w":1,"h":1,"rows":16,"strips":[],"tones":[]}'), sent = [];
  const reply = new Uint8Array([...new Uint8Array(Uint32Array.of(head.length).buffer), ...head]).buffer;
  t.mock.method(globalThis, 'fetch', async (_, { body }) => { sent.push(body); return { ok: true, arrayBuffer: async () => reply }; });
  const settled = () => new Promise((done) => { setImmediate(done); });
  const raw = setupRaw({ ready() {}, choose() {}, failed() {}, say() {} }), edit = { raw: true, exposure: 1 };
  raw.begin('a', true);
  raw.want(edit, true); await settled();
  raw.want(edit, false); await settled();
  raw.want(edit, true); await settled();
  assert.deepEqual(sent, ['{"light":{"exposure":1},"whole":true}', '{"light":{"exposure":1}}']);
});
