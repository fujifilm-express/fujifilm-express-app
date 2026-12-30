import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_PAGES, MAX_PHOTOS, TEMPLATES, applyOwn, applyTemplate, arrange, blank, blocks, cardScale, copyPage, fitTo, frame, grow, guides, linked, movePage, moveTo, pageOf, pan, part, removePage, resize, slide, space, spacing, swap, toTemplate, whole, zoomed } from '../layout.js';

const doc = (pages = 3, items = []) => ({ ...blank(1080, 1350, pages), items });

// El motor en Rust comprueba estos mismos valores: lo que se ve debe ser lo que se exporta.
test('la foto se encuadra en su marco como en el motor', () => {
  for (const { photo, item, part: from, to } of JSON.parse(readFileSync(new URL('fixtures/layout.json', import.meta.url))))
    assert.deepEqual(part(...photo, item), { from, to }, JSON.stringify([photo, item]));
});
test('arrastrar dentro del marco sigue al ratón y no enseña huecos', () => {
  const i = { ...frame(0, 0, 500, 500), zoom: 2 }, to = { ...i, ...pan(3000, 2000, i, 60, -9999) };
  const s = 500 / 2000 * 2, seen = (x) => -part(3000, 2000, x).from[0] * s;
  assert.ok(Math.abs(seen(to) - seen(i) - 60) <= 1);
  assert.equal(to.fy, 1);
});
test('cada plantilla cabe en su página y conserva las fotos', () => {
  for (const { id, pages } of TEMPLATES) {
    const start = doc(3, [frame(1100, 10, 500, 500, 'a'), frame(1700, 10, 300, 500, 'b'), frame(0, 0, 900, 900, 'otra página')]);
    const { doc: d, left } = applyTemplate(start, 1, id, 5, 2);
    assert.equal(d.items[0].photo, 'otra página');
    const mine = d.items.slice(1), end = 1080 * (1 + pages);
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
  const d = doc(2, [frame(0, 0, 200, 200), frame(400, 500, 300, 300)]), g = guides(d, [0]);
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
test('una foto alejada se ve entera, deja fondo y sigue al ratón', () => {
  const i = { ...frame(0, 0, 500, 500) };
  i.zoom = whole(3000, 2000, i);
  const { from, to } = part(3000, 2000, i);
  assert.deepEqual(from, [0, 0, 3000, 2000]);
  assert.ok(to[2] >= 499 && Math.abs(to[3] - 333) <= 1 && Math.abs(to[1] - 84) <= 1, String(to));
  const moved = { ...i, ...pan(3000, 2000, i, 0, 40) };
  assert.ok(Math.abs(part(3000, 2000, moved).to[1] - to[1] - 40) <= 1);
  assert.equal(pan(3000, 2000, i, 0, 9999).fy, 1);
  assert.deepEqual([zoomed(1.01), zoomed(0), zoomed(9), zoomed(0.5)], [1, 0.1, 4, 0.5]);
});
const spaced = (d, margin, gap) => Object.assign(d, { margin, gap });
test('cambiar margen y separación equivale a poner la plantilla con ellos, y conserva los encuadres', () => {
  for (const { id } of TEMPLATES) {
    const at = (m, g) => spaced(applyTemplate(doc(2), 0, id, m, g).doc, m, g), start = at(5, 2);
    Object.assign(start.items[0], { photo: 'a', fx: 0.2, zoom: 1.7 });
    for (const [m, g] of [[0, 0], [12, 0], [20, 10], [5, 2]]) {
      const got = space(start, m, g);
      got.items.forEach((i, n) => { for (const k of 'xywh') assert.ok(Math.abs(i[k] - at(m, g).items[n][k]) <= 2, `${id} ${m} ${g} ${k}`); });
      assert.deepEqual([got.items[0].photo, got.items[0].fx, got.items[0].zoom, got.margin, got.gap], ['a', 0.2, 1.7, m, g]);
      const guess = spacing(got, 9, g);
      assert.ok(Math.abs(guess.margin - m) < 0.2 && Math.abs(guess.gap - g) < 0.2, `${id} ${JSON.stringify(guess)}`);
    }
  }
});
test('con el margen, una foto sola conserva su forma y la que llega al borde no se mueve', () => {
  const d = spaced(doc(2, [frame(54, 351, 972, 648, 'a'), frame(1080, 0, 1080, 1350, 'b')]), 5, 2), got = space(d, 15, 2);
  assert.ok(Math.abs(got.items[0].w / got.items[0].h - 1.5) < 0.01 && Math.abs(got.items[0].x - 162) <= 1);
  assert.deepEqual(got.items[1], d.items[1]);
});
test('un borde compartido mueve a todos sus vecinos', () => {
  const d = spaced(applyTemplate(doc(1), 0, 'left3', 5, 2).doc, 5, 2);
  const link = linked(d, 0, 'e');
  assert.equal(link.before.length + link.after.length, d.items.length);
  const items = slide(d, link, 60);
  assert.equal(items[0].w, d.items[0].w + 60);
  for (const [n, i] of items.entries()) if (n) assert.deepEqual([i.x, i.x + i.w], [d.items[n].x + 60, d.items[n].x + d.items[n].w]);
  assert.ok(slide(d, link, 9999).every((i) => i.w >= 40));
  assert.ok(linked(d, 0, 'w').alone);
});
test('las páginas se mueven y se repiten sin partir la foto que comparten', () => {
  const d = doc(4, [frame(100, 0, 300, 300, 'a'), frame(1130, 0, 2060, 900, 'ancha'), frame(3340, 0, 300, 300, 'z')]);
  assert.deepEqual(blocks(d), [[0, 1], [1, 2], [3, 1]]);
  const at = (r) => r.doc.items.map((i) => i.x);
  assert.deepEqual(at(movePage(d, 0, 1)), [100 + 2160, 50, 3340]);
  assert.equal(movePage(d, 0, 1).page, 2);
  assert.deepEqual([movePage(d, 2, 1).page, at(movePage(d, 2, 1))], [3, [100, 1130 + 1080, 3340 - 2160]]);
  assert.equal(movePage(d, 0, -1), null);
  assert.equal(movePage(d, 3, 1), null);
  const back = movePage(movePage(d, 1, -1).doc, 0, 1);
  assert.deepEqual([back.doc, back.page], [d, 1]);
  const twice = copyPage(d, 2);
  assert.deepEqual([twice.doc.pages, twice.page, at(twice)], [6, 4, [100, 1130, 3340 + 2160, 1130 + 2160]]);
  assert.throws(() => copyPage(doc(20), 3), /20 páginas/);
  assert.equal(d.pages, 4, 'no cambia el de partida');
});
test('dos fotos cambian de marco con su encuadre', () => {
  const d = doc(1, [{ ...frame(0, 0, 100, 100, 'a'), zoom: 2, fx: 0.1 }, frame(200, 0, 300, 100)]), got = swap(d, 0, 1);
  assert.deepEqual(got.items[1], { ...d.items[1], photo: 'a', zoom: 2, fx: 0.1 });
  assert.deepEqual([got.items[0].photo, got.items[0].w, got.items[0].zoom], [null, 100, 1]);
});
test('los marcos se pegan a la separación de sus vecinos', () => {
  const g = guides({ ...doc(1, [frame(100, 100, 200, 200)]), margin: 5, gap: 2 }, []);
  assert.ok(g.x.includes(322) && g.x.includes(78) && g.y.includes(322));
});
test('una plantilla propia se adapta a otro formato como lo haría la de fábrica', () => {
  for (const { id, pages } of TEMPLATES) {
    const d = spaced(applyTemplate(doc(4), 1, id, 5, 2).doc, 5, 2);
    d.items[0].photo = 'privada';
    const own = toTemplate(d, 1);
    assert.equal(own.pages, pages);
    assert.ok(own.items.every((i) => i.photo === null));
    const story = spaced({ ...blank(1080, 1920, 4), items: [frame(3400, 100, 200, 200, 'otra')] }, 8, 3);
    const got = applyOwn(story, 0, own).doc.items.slice(1), want = applyTemplate(story, 0, id, 8, 3).doc.items.slice(1);
    assert.equal(got.length, want.length);
    got.forEach((i, n) => { for (const k of 'xywh') assert.ok(Math.abs(i[k] - want[n][k]) <= 3, `${id} ${k} ${i[k]} ${want[n][k]}`); });
  }
});
test('una plantilla propia conserva las fotos, añade páginas y trae su margen si no hay nada más', () => {
  const own = { ...toTemplate(spaced(applyTemplate(doc(2), 0, 'wide', 12, 4).doc, 12, 4), 0), background: '#102030' };
  const alone = applyOwn(spaced(doc(1, [frame(0, 0, 300, 300, 'a'), frame(500, 0, 300, 300, 'b')]), 5, 2), 0, own);
  assert.deepEqual([alone.doc.pages, alone.doc.margin, alone.doc.gap, alone.doc.background, alone.left, alone.doc.items[0].photo], [2, 12, 4, '#102030', 1, 'a']);
  assert.deepEqual(alone.doc.items.map((i) => [i.x, i.y, i.w, i.h]), own.items.map((i) => [i.x, i.y, i.w, i.h]));
  const busy = applyOwn(spaced(doc(2, [frame(0, 0, 300, 300, 'a')]), 5, 2), 1, own).doc;
  assert.deepEqual([busy.pages, busy.margin, busy.background], [3, 5, '#ffffff']);
  assert.throws(() => applyOwn(doc(20), 19, own), /20 páginas/);
  assert.throws(() => toTemplate(doc(2), 0), /no tiene marcos/);
});
test('quitar una de las dos páginas de una foto deja su parte en la otra, sin tapar a nadie', () => {
  const start = doc(4, [frame(0, 0, 1080, 100, 'a'), frame(1080, 0, 2160, 100, 'b'), frame(3240, 0, 1080, 100, 'c')]);
  for (const page of [1, 2]) assert.deepEqual(removePage(start, page).items.map((i) => [i.photo, i.x, i.w]), [['a', 0, 1080], ['b', 1080, 1080], ['c', 2160, 1080]]);
  assert.deepEqual(removePage(start, 3).items.map((i) => i.photo), ['a', 'b']);
});
test('quitar la única página solo la vacía', () => {
  const d = removePage(doc(1, [frame(0, 0, 100, 100, 'a')]), 0);
  assert.deepEqual([d.pages, d.items], [1, []]);
});
const wide = (n) => ({ id: `h${n}`, w: 480, h: 320 }), tall = (n) => ({ id: `v${n}`, w: 320, h: 480 });
const POST = { w: 1080, h: 1350, margin: 5, gap: 2 };
test('el montaje automático usa cada foto una vez, en orden y sin salirse', () => {
  for (const f of [POST, { ...POST, h: 1920 }, { ...POST, h: 1080 }, { ...POST, w: 1350, h: 1080, margin: 20, gap: 10 }])
    for (const n of [1, 2, 3, 7, 20, 41, MAX_PHOTOS]) for (const variant of [0, 1, 5]) {
      const photos = Array.from({ length: n }, (_, i) => (i % 3 ? wide(i) : tall(i))), d = arrange(photos, f, variant);
      assert.deepEqual(d.items.map((i) => i.photo), photos.map((p) => p.id));
      assert.ok(d.pages <= MAX_PAGES && blocks(d).length <= d.pages);
      assert.equal(new Set(d.items.map((i) => pageOf(d, i))).size >= d.pages / 2, true);
      assert.ok(d.items.every((i) => i.x >= 0 && i.y >= 0 && i.x + i.w <= d.pages * d.w && i.y + i.h <= d.h && i.w >= 40 && i.h >= 40));
    }
  assert.throws(() => arrange([], POST));
  assert.throws(() => arrange(Array.from({ length: MAX_PHOTOS + 1 }, (_, i) => wide(i)), POST));
});
test('el montaje automático agrupa según la forma y ofrece otros repartos', () => {
  const two = arrange([wide(1), wide(2)], POST);
  assert.equal(two.pages, 1);
  assert.ok(two.items[1].y > two.items[0].y, 'dos horizontales, una encima de otra');
  const photos = [1, 2, 3, 4, 5, 6].map((n) => (n % 2 ? wide(n) : tall(n)));
  assert.deepEqual(arrange(photos, POST, 3), arrange(photos, POST, 3));
  assert.ok(new Set([0, 1, 2, 3, 4, 5].map((v) => JSON.stringify(arrange(photos, POST, v)))).size > 2);
});
test('cada collage une sus páginas con alguna foto', () => {
  for (const { id, pages } of TEMPLATES) {
    const { doc: d } = applyTemplate(doc(1), 0, id, 5, 2);
    assert.deepEqual(blocks(d), [[0, pages]], id);
  }
});
test('un collage recoge las fotos de sus páginas y no deja nada debajo', () => {
  const start = doc(4, [frame(0, 0, 500, 500, 'a'), frame(1100, 0, 500, 500, 'b'), frame(2000, 0, 900, 500, 'c'), frame(3300, 0, 500, 500, 'd')]);
  const { doc: d, left } = applyTemplate(start, 0, 'big-left', 5, 2);
  assert.deepEqual([left, d.pages, d.items.map((i) => i.photo)], [0, 4, ['c', 'd', 'a', 'b', null]]);
  assert.deepEqual([d.items[0].x, d.items[0].w], [2160, 740], 'la de la página de al lado se queda en la suya');
  // Desde su segunda página se cambia el mismo collage, no se pone otro encima.
  const again = applyTemplate(d, 1, 'columns', 5, 2).doc;
  assert.deepEqual([again.pages, again.items.map((i) => i.photo)], [4, ['c', 'd', 'a', 'b', null]]);
});
test('en un collage, un borde compartido mueve a los vecinos de la otra página', () => {
  const d = spaced(applyTemplate(doc(2), 0, 'columns', 5, 2).doc, 5, 2), link = linked(d, 1, 'e');
  assert.deepEqual([link.before, link.after, link.alone], [[1], [2], false]);
});
test('el montaje en collage prefiere las fotos entre páginas', () => {
  const photos = Array.from({ length: 12 }, (_, i) => (i % 3 ? wide(i) : tall(i))), d = arrange(photos, POST, 0, true);
  assert.ok(blocks(d).filter(([, n]) => n > 1).length >= 2);
  assert.deepEqual(d.items.map((i) => i.photo), photos.map((p) => p.id));
});

test('la miniatura enseña el layout entero, salvo que sea muy largo', () => {
  const doc = (pages) => ({ w: 1080, h: 1350, pages });
  assert.equal(cardScale(doc(1), 354), 150 / 1350);
  assert.equal(cardScale(doc(2), 354), 150 / 1350);
  assert.equal(cardScale(doc(4), 354) * 4 * 1080, 354);
  assert.equal(cardScale(doc(20), 354), 80 / 1350);
});
