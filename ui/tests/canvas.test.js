import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FORMATS, LAYOUTS, extras, swapped, cells, cover, drag, place } from '../canvas.js';

const c = (o) => ({ w: 1080, h: 1350, fit: 'whole', margin: 5, x: 0.5, y: 0.5, ...o });

// El motor en Rust comprueba estos mismos valores: lo que se ve debe ser lo que se guarda.
test('la vista previa coloca la foto donde la guarda el motor', () => {
  for (const { photo, canvas, from, to } of JSON.parse(readFileSync(new URL('fixtures/canvas.json', import.meta.url))))
    assert.deepEqual(place(...photo, canvas), { from, to }, JSON.stringify([photo, canvas]));
});
test('una foto entera queda centrada, sin deformar y con el marco pedido', () => {
  for (const { w, h } of FORMATS) for (const photo of [[6240, 4160], [4160, 6240]]) {
    const { from, to: [x, y, pw, ph] } = place(...photo, c({ w, h }));
    const m = Math.round(Math.min(w, h) * 0.05);
    assert.deepEqual(from, [0, 0, ...photo]);
    assert.equal(Math.min(x, y), m);
    assert.ok(Math.abs(w - pw - 2 * x) <= 1 && Math.abs(h - ph - 2 * y) <= 1, 'centrada');
    assert.ok(Math.abs(pw / ph - photo[0] / photo[1]) < 0.003, 'proporción');
  }
});
test('al llenar, el trozo usado cabe en la foto y tiene la forma del hueco', () => {
  for (const at of [0, 0.5, 1]) {
    const [x, y, w, h] = cover(6240, 4160, 1080, 1350, at, at);
    assert.ok(x >= 0 && y >= 0 && x + w <= 6240 && y + h <= 4160);
    assert.ok(Math.abs(w / h - 0.8) < 0.001);
  }
});
test('arrastrar sigue al ratón y no se sale', () => {
  const before = c(), after = { ...before, ...drag(6240, 4160, before, 0, 100) };
  assert.ok(Math.abs(place(6240, 4160, after).to[1] - place(6240, 4160, before).to[1] - 100) <= 1);
  assert.deepEqual(drag(6240, 4160, before, 500, 9999), { x: 0.5, y: 1 }); // a lo ancho ya ocupa todo el hueco
  const full = c({ fit: 'cover' }); // al llenar, mover la foto a la derecha enseña su parte izquierda
  assert.ok(drag(6240, 4160, full, 100, 0).x < 0.5);
});
test('los huecos de cada disposición coinciden con los del motor', () => {
  for (const { canvas, cells: want } of JSON.parse(readFileSync(new URL('fixtures/cells.json', import.meta.url))))
    assert.deepEqual(cells(canvas), want, JSON.stringify(canvas));
});
test('los huecos respetan el marco y la separación, y llenan el lienzo', () => {
  for (const { id } of LAYOUTS) for (const { w, h } of FORMATS) for (const [margin, gap] of [[0, 0], [5, 2], [20, 10]]) {
    const list = cells(c({ w, h, layout: id, margin, gap })), m = Math.round(Math.min(w, h) * margin / 100), g = Math.round(Math.min(w, h) * gap / 100);
    assert.equal(Math.min(...list.map((r) => r[0])), m);
    assert.equal(Math.min(...list.map((r) => r[1])), m);
    assert.equal(Math.max(...list.map((r) => r[0] + r[2])), w - m);
    assert.equal(Math.max(...list.map((r) => r[1] + r[3])), h - m);
    list.forEach((a, i) => list.slice(i + 1).forEach((b) => {
      const apart = Math.max(b[0] - a[0] - a[2], a[0] - b[0] - b[2], b[1] - a[1] - a[3], a[1] - b[1] - b[3]);
      assert.ok(apart >= g - 1, `${id}: ${apart} px entre fotos, no ${g}`);
    }));
  }
});

test('lo mismo se guarda en varios formatos de redes, y verlos no cambia los elegidos', () => {
  const ids = (id, also) => extras(id, also).map((f) => f.id);
  assert.deepEqual(ids('post', ['story', 'post']), ['story']);
  assert.deepEqual(ids('a4', ['story']), [], 'en papel no');
  assert.deepEqual(ids(undefined, ['story']), [], 'con otra medida tampoco');
  assert.deepEqual(swapped('post', 'story', ['story']), ['post']);
  assert.deepEqual(swapped('post', 'square', ['story']), ['story']);
  assert.deepEqual(swapped('a4', 'story', ['story', 'post']), ['post']);
  assert.deepEqual(swapped(undefined, 'story', ['story']), []);
});
