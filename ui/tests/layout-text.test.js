import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyOwn, applyTemplate, blank, frame, isHole, linked, space, spacing, toTemplate } from '../layout.js';
import { FONTS, LINE, clean, shadow } from '../layout-text.js';

const text = (x, y, w, h, words = 'Hola') => ({ ...frame(x, y, w, h), text: words, font: 'modern', size: 100, color: '#000000', align: 'center' });
const doc = (pages, items) => ({ ...blank(1080, 1350, pages), margin: 5, gap: 2, items });

// El motor comprueba con el mismo archivo que las fuentes tienen todas estas letras.
test('las letras y las fuentes son las del motor', () => {
  const f = JSON.parse(readFileSync(new URL('fixtures/text.json', import.meta.url)));
  assert.equal(LINE, f.line);
  assert.deepEqual(FONTS.map(([id]) => id), f.fonts);
  const all = f.more + f.ranges.map(([a, b]) => Array.from({ length: b - a + 1 }, (_, n) => String.fromCodePoint(a + n)).join('')).join('');
  assert.deepEqual(clean(all.normalize('NFC')), { text: all.normalize('NFC'), lost: false });
  for (const c of ['😀', '→', 'ħ', '日', '\u00ad', '\u200b']) assert.deepEqual(clean(`a${c}b`), { text: 'ab', lost: true }, c);
  assert.deepEqual(clean('an\u0303o\r\nnuevo'), { text: 'año\nnuevo', lost: false });
});
test('cambiar de plantilla conserva el texto, delante de las fotos', () => {
  const t = text(200, 600, 300, 115), { doc: d, left } = applyTemplate(doc(2, [t, frame(0, 0, 900, 900, 'a')]), 0, 'stack2', 5, 2);
  assert.deepEqual(d.items.at(-1), t);
  assert.equal(left, 0);
  assert.ok(d.items.slice(0, -1).some((i) => i.photo === 'a'));
  assert.equal(isHole(t), false);
});
test('el margen y la separación no mueven el texto ni lo cuentan', () => {
  const { doc: d } = applyTemplate(doc(1, []), 0, 'stack2', 5, 2), t = text(3, 640, 300, 115);
  d.items.push(t);
  const s = spacing(d, 9, 9);
  assert.ok(Math.abs(s.margin - 5) < 0.1 && Math.abs(s.gap - 2) < 0.2, JSON.stringify(s));
  const wide = space(d, 12, 4);
  assert.deepEqual(wide.items.at(-1), t);
  assert.notDeepEqual(wide.items[0], d.items[0]);
  assert.ok(!linked(d, 0, 's').after.includes(2));
});
test('una plantilla propia lleva su texto, salvo que la página ya tenga', () => {
  const own = toTemplate(doc(1, [frame(54, 54, 972, 1242, 'a'), text(390, 600, 300, 115, 'Portada')]), 0);
  assert.equal(own.items[0].photo, null);
  assert.equal(own.items[1].text, 'Portada');
  const story = applyOwn({ ...blank(1080, 1920, 1), margin: 5, gap: 2 }, 0, own).doc;
  const t = story.items[1];
  assert.deepEqual([t.text, t.size, t.x + t.w / 2], ['Portada', 100, 540]);
  assert.ok(Math.abs(t.y + t.h / 2 - 657.5 * 1920 / 1350) <= 1);
  const mine = applyOwn(doc(1, [text(0, 0, 200, 100, 'El mío'), frame(0, 0, 500, 500, 'b')]), 0, own);
  assert.deepEqual(mine.doc.items.map((i) => i.text ?? i.photo), ['b', 'El mío']);
  assert.equal(mine.left, 0);
});
test('la sombra contrasta con el color y crece con el tamaño', () => {
  const t = { ...text(0, 0, 100, 100), shadow: true };
  assert.equal(shadow({ ...t, shadow: undefined }), 'none');
  assert.equal(shadow({ ...t, color: '#ffffff' }), '0 4px 24px rgba(0,0,0,.6)');
  assert.equal(shadow(t, 0.5), '0 2px 12px rgba(255,255,255,.6)');
});
