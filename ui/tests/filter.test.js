import test from 'node:test';
import assert from 'node:assert/strict';
import { isReady, matches, sortByDate, versionsOf, calendarMonths, seriesOf, coverOf, outLabel, dateTree, periodRange, periodOf, tally } from '../filter.js';

const photo = (o) => ({ id: 'x', name: 'DSCF0001', folder: '2026/2026-11-28', taken: '2026:11:28 16:42:00', lens: 'XF35', camera: 'X-T4', iso: 160, rating: 0, warnings: [], recipe: 'r', albums: [], tags: [], ...o });
const ctx = { recipes: new Map([['r', { id: 'r', name: 'Verano', settings: { simulation: 'Acros+R' } }]]),
  albums: new Map([[1, { id: 1, name: 'Cádiz', rule: null }], [2, { id: 2, name: 'Top', rule: { rating: '4', sim: 'Acros+R' } }]]) };

test('buscador: sin acentos, por fecha, receta, etiqueta y álbum', () => {
  const p = photo({ tags: ['Atardecer'], albums: [1] });
  for (const q of ['dscf0001', '28 noviembre', 'sabado', '2026-11', 'ACROS verano', 'atardecer', 'cadiz', 'xf35']) assert.ok(matches(p, { text: q }, ctx), q);
  assert.ok(!matches(photo({ name: 'DSCF2811', taken: '2026:11:06 10:00:00', folder: '' }), { text: '28 noviembre' }, ctx));
  for (const q of ['29 noviembre', 'cadiz diciembre', 'velvia']) assert.ok(!matches(p, { text: q }, ctx), q);
});
test('álbumes manuales, automáticos y rango de fechas', () => {
  assert.ok(matches(photo({ albums: [1] }), { album: 1 }, ctx));
  assert.ok(!matches(photo(), { album: 1 }, ctx));
  assert.ok(matches(photo({ rating: 5 }), { album: 2 }, ctx));
  assert.ok(!matches(photo({ rating: 3 }), { album: 2 }, ctx));
  assert.ok(!matches(photo({ rating: 5 }), { album: 2, text: 'velvia' }, ctx));
  assert.ok(!matches(photo(), { album: 99 }, ctx));
  assert.ok(matches(photo(), { from: '2026-11-28', to: '2026-11-28' }, ctx));
  assert.ok(!matches(photo(), { from: '2026-11-29' }, ctx));
  assert.ok(!matches(photo({ taken: null }), { to: '2027-01-01' }, ctx));
});
test('orden y calendario', () => {
  const list = [photo({ id: 'a', taken: '2026:11:01 10:00:00' }), photo({ id: 'n', taken: null }), photo({ id: 'b', taken: '2026:11:30 10:00:00' }), photo({ id: 'c', taken: '2024:02:29 10:00:00' })];
  assert.deepEqual(sortByDate(list).map((p) => p.id), ['b', 'a', 'c', 'n']);
  assert.deepEqual(sortByDate(list, true).map((p) => p.id), ['c', 'a', 'b', 'n']);
  const months = calendarMonths(list);
  assert.deepEqual(months.map((m) => [m.month, m.blanks, m.days.length]), [['2026-11', 6, 30], ['2024-02', 3, 29]]); // 1 nov 2026 domingo, 1 feb 2024 jueves
  assert.equal(months[0].days[29].photos[0].id, 'b');
});
test('origen: editadas u originales', () => {
  assert.ok(matches(photo({ edited: true }), { edited: 'yes' }, ctx));
  assert.ok(!matches(photo(), { edited: 'yes' }, ctx));
  assert.ok(matches(photo(), { edited: 'no' }, ctx) && !matches(photo({ edited: true }), { edited: 'no' }, ctx));
});
test('series: seguidas, de la misma cámara y objetivo, en los dos sentidos', () => {
  const at = (id, time, o) => photo({ id, taken: `2026:11:28 ${time}`, ...o });
  const list = [at('a', '10:00:58'), at('b', '10:01:01'), at('e', '10:01:01', { edited: true }), at('c', '10:01:04'), at('d', '10:01:08'), at('f', '10:01:09', { lens: 'XF56' }),
    at('g', '23:59:59'), at('h', '00:00:01', { taken: '2026:11:29 00:00:01' }), photo({ id: 'n', taken: null }), photo({ id: 'm', taken: null })];
  for (const [photos, ids] of [[list, 'abc'], [list.toReversed(), 'cba']]) {
    const s = seriesOf(photos);
    assert.deepEqual([...s.keys()].sort(), ['a', 'b', 'c']);
    assert.equal(s.get('b').map((p) => p.id).join(''), ids);
  }
  assert.equal(coverOf([at('a', '1', { rating: -1 }), at('b', '1'), at('c', '1')]).id, 'b');
  assert.equal(coverOf([at('a', '1'), at('b', '1', { rating: 3 }), at('c', '1', { rating: 3 })]).id, 'b');
});
test('formato: una pareja RAF + JPEG cuenta en los dos', () => {
  const both = photo({ formats: ['RAF', 'JPG'] }), raw = photo({ formats: ['RAF'] });
  assert.deepEqual([both, raw].map((p) => [matches(p, { format: 'RAF' }, ctx), matches(p, { format: 'JPG' }, ctx)]), [[true, true], [true, false]]);
  assert.ok(matches(raw, { format: '' }, ctx));
  const jpg = photo({ formats: ['JPG'] }), found = (format) => [both, raw, jpg].map((p) => matches(p, { format }, ctx));
  assert.deepEqual(['both', 'raw', 'jpg', 'otro'].map(found), [[true, false, false], [false, true, false], [false, false, true], [false, false, false]]);
});

test('las versiones siguen a su original en los dos sentidos', () => {
  const t = '2026:11:28 10:00:00', list = [
    photo({ id: 'v2', name: 'DSCF1-Editar', taken: t, edited: true, of: 'a' }), photo({ id: 'b', name: 'DSCF2', taken: t }),
    photo({ id: 'a', name: 'DSCF1', taken: t }), photo({ id: 'v1', name: 'DSCF1 Velvia', taken: '2026:11:28 11:00:00', edited: true, of: 'a' }),
    photo({ id: 'x', name: 'Suelta', taken: t, edited: true, of: 'no está' }),
  ];
  const ids = (l) => l.map((p) => p.id).join(' ');
  assert.equal(ids(sortByDate(list, true)), 'a v1 v2 b x');
  assert.equal(ids(sortByDate(list, false)), 'x b a v1 v2');
  const all = versionsOf(list);
  assert.deepEqual([...all.keys()].sort(), ['a', 'v1', 'v2']);
  assert.equal(ids(all.get('v1')), 'a v1 v2');
});
test('exportadas: por filtro, en un álbum automático y con su fecha', () => {
  const out = photo({ out: new Date(2026, 11, 30, 23, 30).getTime() }), fresh = photo({ out: null });
  assert.ok(matches(out, { out: 'yes' }, ctx) && !matches(fresh, { out: 'yes' }, ctx));
  assert.ok(matches(fresh, { out: 'no' }, ctx) && !matches(out, { out: 'no' }, ctx));
  const albums = new Map([[3, { id: 3, name: 'Por publicar', rule: { rating: '4', out: 'no' } }]]);
  assert.ok(matches({ ...fresh, rating: 5 }, { album: 3 }, { ...ctx, albums }) && !matches({ ...out, rating: 5 }, { album: 3 }, { ...ctx, albums }));
  assert.match(outLabel(out), /30/);
  assert.equal(outLabel(fresh), '');
});

test('fechas: años, meses y días con sus fotos, del más reciente al más antiguo', () => {
  const on = (day) => photo({ taken: `${day.replaceAll('-', ':')} 10:00:00` });
  const tree = dateTree([on('2025-12-31'), on('2026-11-28'), on('2026-11-28'), on('2026-02-03'), photo({ taken: null })]);
  assert.deepEqual(tree.map((y) => [y.key, y.count]), [['2026', 3], ['2025', 1]]);
  assert.deepEqual(tree[0].inside.map((m) => [m.key, m.count, m.inside.map((d) => d.key)]), [['2026-11', 2, ['2026-11-28']], ['2026-02', 1, ['2026-02-03']]]);
});
test('fechas: elegir un año, un mes o un día es un rango, y se reconoce al volver', () => {
  assert.deepEqual(periodRange('2028-02'), ['2028-02-01', '2028-02-29']);
  for (const key of ['2026', '2026-11', '2026-12', '2026-11-28', '2026-01-01']) assert.equal(periodOf(...periodRange(key)), key);
  assert.equal(periodOf('2026-11-01', '2026-12-31'), null);
  assert.equal(periodOf('2026-11-01', ''), null);
  const [from, to] = periodRange('2026-11');
  assert.ok(matches(photo(), { from, to }, ctx));
  assert.ok(!matches(photo({ taken: '2026:12:01 00:00:00' }), { from, to }, ctx));
});
test('filtros: la cuenta de cada valor es la de las fotos que enseña', () => {
  const photos = [photo({ rating: 5, formats: ['RAF', 'JPG'], out: '2026-12-01T10:00:00Z' }), photo({ rating: 3, formats: ['RAF'], lens: null }), photo({ rating: -1, formats: ['JPG'], edited: true, warnings: ['x'] }), photo({ formats: ['JPG'], recipe: null })];
  const counts = tally(photos, ctx.recipes);
  for (const [key, values] of Object.entries(counts)) for (const [value, n] of values) assert.equal(photos.filter((p) => matches(p, { [key]: value }, ctx)).length, n, `${key} ${value}`);
  assert.equal(counts.rating.get('3'), 2);
  assert.equal(counts.format.get('both'), 1);
});
test('lista para montar: con JPEG o con un RAF ya retocado', () => {
  assert.deepEqual([{ formats: ['RAF', 'JPG'] }, { formats: ['JPG'] }, { formats: ['RAF'] }, { formats: ['RAF'], edit: null }, { formats: ['RAF'], edit: { raw: true } }].map(isReady), [true, true, false, false, true]);
});
