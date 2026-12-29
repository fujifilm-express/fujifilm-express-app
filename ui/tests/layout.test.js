import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TEMPLATES, applyTemplate, blank, fitTo, frame, grow, guides, moveTo, pageOf, pan, part, removePage, resize } from '../layout.js';

const doc = (pages = 3, items = []) => ({ ...blank(1080, 1350, pages), items });

// El motor en Rust comprueba estos mismos valores: lo que se ve debe ser lo que se exporta.
test('la foto se encuadra en su marco como en el motor', () => {
  for (const { photo, item, part: want } of JSON.parse(readFileSync(new URL('fixtures/layout.json', import.meta.url))))
    assert.deepEqual(part(...photo, item), want, JSON.stringify([photo, item]));
});
test('arrastrar dentro del marco sigue al ratón y no enseña huecos', () => {
  const i = { ...frame(0, 0, 500, 500), zoom: 2 }, to = { ...i, ...pan(3000, 2000, i, 60, -9999) };
  const s = 500 / 2000 * 2, seen = (x) => -part(3000, 2000, x)[0] * s;
  assert.ok(Math.abs(seen(to) - seen(i) - 60) <= 1);
  assert.equal(to.fy, 1);
});
test('cada plantilla cabe en su página y conserva las fotos', () => {
  for (const { id } of TEMPLATES) {
    const start = doc(3, [frame(1100, 10, 500, 500, 'a'), frame(1700, 10, 300, 500, 'b'), frame(0, 0, 900, 900, 'otra página')]);
    const { doc: d, left } = applyTemplate(start, 1, id, 5, 2);
    assert.equal(d.items[0].photo, 'otra página');
    const mine = d.items.slice(1), end = id === 'wide' ? 3240 : 2160;
    assert.equal(left, Math.max(0, 2 - mine.length));
    assert.equal(mine[0].photo, 'a');
    for (const i of mine) assert.ok(i.x >= 1080 + 54 && i.x + i.w <= end - 54 && i.y >= 54 && i.y + i.h <= 1350 - 54, id);
    assert.equal(start.items.length, 3, 'no cambia el de partida');
  }
});
test('una foto en dos páginas añade la que falta', () => {
  const { doc: d } = applyTemplate(doc(1), 0, 'wide', 0, 0);
  assert.deepEqual([d.pages, d.items[0].w], [2, 2160]);
  assert.throws(() => applyTemplate(doc(20), 19, 'wide', 0, 0), /20 páginas/);
});
test('quitar una página corre las siguientes y solo borra sus marcos', () => {
  const d = removePage(doc(3, [frame(0, 0, 100, 100, 'a'), frame(1200, 0, 100, 100, 'b'), frame(2200, 0, 100, 100, 'c'), frame(500, 0, 900, 100, 'd')]), 1);
  assert.deepEqual([d.pages, d.items.map((i) => [i.photo, i.x])], [2, [['a', 0], ['c', 1120], ['d', 500]]]);
  assert.ok(d.items.every((i) => pageOf(d, i) < 2));
});
test('el marco toma la forma de la foto sin salirse', () => {
  const i = fitTo(frame(54, 54, 972, 1242), 6000, 4000);
  assert.deepEqual([i.x, i.y, i.w, i.h], [54, 351, 972, 648]);
});
test('los marcos se pegan a páginas y a otros marcos', () => {
  const d = doc(2, [frame(0, 0, 200, 200), frame(400, 500, 300, 300)]), g = guides(d, 0);
  const near = moveTo(d.items[0], 604, 497, g, 8); // borde izquierdo de la página central y borde de arriba del otro
  assert.deepEqual([near.x, near.y], [600, 500]);
  assert.deepEqual(moveTo(d.items[0], 640, 580, g, 3).lines, { x: null, y: null });
});
test('tirar de una esquina mantiene la forma; de un lado, no', () => {
  const i = frame(100, 100, 300, 200);
  const corner = resize(i, 'nw', -150, 0);
  assert.deepEqual([corner.x, corner.y, corner.w, corner.h], [-50, 0, 450, 300]);
  const edge = resize(i, 'e', 50, 999);
  assert.deepEqual([edge.x, edge.y, edge.w, edge.h], [100, 100, 350, 200]);
  assert.equal(resize(i, 's', 0, -900).h, 40, 'no se da la vuelta');
  assert.equal(resize(i, 'e', 0, 0, { lines: { x: [405], y: [] }, tol: 8 }).w, 305);
});
test('pellizcar cambia el tamaño desde el centro, con límites', () => {
  const i = frame(100, 100, 300, 200);
  assert.deepEqual(grow(i, 2, 9999, 9999), { x: -50, y: 0, w: 600, h: 400 });
  assert.equal(grow(i, 0.01, 9999, 9999).h, 40);
  assert.equal(grow(i, 50, 600, 9999).w, 600);
});
