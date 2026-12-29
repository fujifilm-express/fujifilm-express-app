import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rename, unlink, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { Library } from '../src/library.js';
import { matches, sortByDate, calendarMonths } from '../public/filter.js';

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

test('los datos sobreviven a mover, borrar y recuperar fotos', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fuji-'));
  const at = (...p) => path.join(dir, 'fotos', ...p);
  await mkdir(at('a'), { recursive: true }); await mkdir(at('b'));
  // Biblioteca creada por una versión anterior, sin la columna missing.
  const old = new DatabaseSync(path.join(dir, 'library.db'));
  old.exec(`CREATE TABLE photos (id TEXT PRIMARY KEY, stem TEXT UNIQUE, file TEXT, raf TEXT, jpg TEXT, size INTEGER, mtime REAL, taken TEXT, camera TEXT, lens TEXT, iso INTEGER,
    aperture REAL, shutter TEXT, focal REAL, warnings TEXT, recipe TEXT, signature TEXT, rating INTEGER, exported INTEGER)`);
  old.close();
  const lib = new Library(dir), col = lib.collection;
  t.after(async () => { await lib.close(); await rm(dir, { recursive: true }); });
  for (const [i, n] of ['1', '2', '3'].entries()) await writeFile(at('a', `F${n}.jpg`), await sharp({ create: { width: 50, height: 40, channels: 3, background: { r: 80 * i, g: 9, b: 9 } } })
    .withExif({ IFD2: { DateTimeOriginal: `2026:11:0${n} 10:00:00` } }).jpeg().toBuffer());
  const scan = async () => { await lib.startScan(at()); await lib.scanning; assert.deepEqual(lib.scan.errors, []); return lib.list(at()); };
  const find = (l, n) => l.photos.find((p) => p.name === n);
  let l = await scan();
  const { id } = col.saveAlbum({ name: ' Mi  álbum ' });
  assert.equal(col.setAlbum({ id, photos: [find(l, 'F1').id, find(l, 'F2').id], add: true }).changed, 2);
  col.setTag({ photos: [find(l, 'F1').id], tag: 'Playa', add: true });
  col.setTag({ photos: [find(l, 'F2').id], tag: 'playa', add: true });
  lib.rate(find(l, 'F1').id, 4);

  await rename(at('a', 'F1.jpg'), at('b', 'F1.jpg'));
  l = await scan();
  assert.deepEqual([find(l, 'F1').folder, find(l, 'F1').rating, find(l, 'F1').tags, find(l, 'F1').albums], ['b', 4, ['Playa'], [id]]);
  assert.deepEqual(find(l, 'F2').tags, ['Playa']);
  assert.equal(l.photos.length, 3);

  await rename(at('b', 'F1.jpg'), path.join(dir, 'fuera.jpg')); await unlink(at('a', 'F3.jpg'));
  assert.deepEqual((await scan()).photos.map((p) => p.name), ['F2']); // ya no quedan huecos rotos
  assert.equal(lib.db.prepare('SELECT count(*) n FROM photos').get().n, 2); // F3 no tenía nada anotado
  await rename(path.join(dir, 'fuera.jpg'), at('b', 'F1.jpg'));
  assert.equal(find(await scan(), 'F1').rating, 4);

  // Un nombre reutilizado en la ruta antigua no hereda nada ni choca.
  await writeFile(at('a', 'F1.jpg'), await sharp({ create: { width: 60, height: 40, channels: 3, background: '#123' } }).jpeg().toBuffer());
  l = await scan();
  assert.deepEqual(l.photos.filter((p) => p.name === 'F1').map((p) => [p.folder, p.rating]).sort(), [['a', 0], ['b', 4]]);

  assert.throws(() => col.saveAlbum({ name: 'MI ÁLBUM'.replace('Á', 'á') }), /Ya existe/);
  const auto = col.saveAlbum({ name: 'Auto', rule: { rating: '4', album: 3, otra: 'x', warn: false } }).id;
  assert.deepEqual(col.albums().find((a) => a.id === auto).rule, { rating: '4' });
  assert.throws(() => col.setAlbum({ id: auto, photos: ['x'], add: true }), /solo/);
  assert.throws(() => col.saveAlbum({ name: 'Vacío', rule: {} }), /vacío/);
  assert.throws(() => col.setTag({ photos: [], tag: 'x', add: true }));
  assert.throws(() => col.setTag({ photos: ['no-existe'], tag: 'x', add: true }));
  col.deleteAlbum(id);
  assert.equal(lib.list(at()).photos.length, 3);
});
