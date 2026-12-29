import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { Library } from '../src/library.js';

let shade = 0;
const jpeg = (date) => sharp({ create: { width: 64, height: 40, channels: 3, background: { r: ++shade * 9 % 255, g: 90, b: 60 } } })
  .withExif({ IFD0: { Make: 'FUJIFILM' }, IFD2: { DateTimeOriginal: date } }).jpeg().toBuffer();
async function raf(date) {
  const body = await jpeg(date), head = Buffer.alloc(160);
  head.write('FUJIFILMCCD-RAW 0201FF159505X-T4');
  head.writeUInt32BE(160, 84); head.writeUInt32BE(body.length, 88);
  return Buffer.concat([head, body]);
}
async function setup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fuji-'));
  const at = (...p) => path.join(dir, ...p);
  for (const d of ['card/DCIM/100_FUJI', 'card/DCIM/101_FUJI', 'dest', 'backup']) await mkdir(at(d), { recursive: true });
  const lib = new Library(at('data')), imp = lib.importer;
  t.after(async () => { await lib.close(); await rm(dir, { recursive: true }); });
  const read = async (o = {}) => { await imp.read({ source: at('card'), dest: at('dest'), ...o }); await imp.job; return imp.state; };
  const start = async (days) => { await imp.start(days ?? imp.state.days.map((d) => d.day)); await imp.job; return imp.state; };
  const tree = async (d) => (await readdir(at(d), { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.relative(at(d), path.join(e.parentPath, e.name))).sort();
  return { at, imp, read, start, tree, put: (f, data) => writeFile(at('card/DCIM', f), data) };
}

test('copia por fecha, con segunda copia, y recuerda lo importado', async (t) => {
  const { at, read, start, tree, put } = await setup(t);
  const a = await raf('2026:11:02 23:50:00');
  await put('100_FUJI/DSCF0001.RAF', a);
  await put('100_FUJI/DSCF0001.JPG', await jpeg('2026:11:02 23:50:00'));
  await put('100_FUJI/DSCF0002.RAF', await raf('2026:11:03 00:10:00'));
  await put('100_FUJI/DSCF0003.MOV', 'video');
  const before = await tree('card');
  const plan = await read({ backup: at('backup') });
  assert.deepEqual(plan.days.map((d) => [d.day, d.fresh, d.doubtful]), [['2026-11-03', 1, false], ['2026-11-02', 1, false]]);
  assert.deepEqual(plan.others, { MOV: 1 });
  const done = await start();
  assert.deepEqual([done.phase, done.copied, done.pending, done.errors], ['done', 3, 0, []]);
  const expected = ['2026/2026-11-02/DSCF0001.JPG', '2026/2026-11-02/DSCF0001.RAF', '2026/2026-11-03/DSCF0002.RAF'];
  assert.deepEqual(await tree('dest'), expected);
  assert.deepEqual(await tree('backup'), expected);
  assert.ok((await readFile(at('dest', expected[1]))).equals(a));
  assert.equal(Math.round((await stat(at('dest', expected[1]))).mtimeMs / 1000), Math.round((await stat(at('card/DCIM/100_FUJI/DSCF0001.RAF'))).mtimeMs / 1000));
  assert.deepEqual(await tree('card'), before);

  await unlink(at('dest', expected[2])); // descarte
  assert.equal((await read()).days.reduce((n, d) => n + d.fresh, 0), 0);
  await put('100_FUJI/DSCF0004.RAF', await raf('2026:11:03 09:00:00')); // más fotos del mismo día
  const again = await read();
  assert.deepEqual([again.days[0].fresh, again.days[0].known, again.days[0].doubtful], [1, 1, false]);
});

test('lo que ya estaba en el destino tampoco vuelve si se borra', async (t) => {
  const { at, read, put } = await setup(t);
  const a = await raf('2026:11:02 10:00:00'), file = at('dest/2026/2026-11-02/DSCF0001.RAF');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, a);
  await put('100_FUJI/DSCF0001.RAF', a);
  assert.equal((await read()).days[0].known, 1);
  await unlink(file);
  assert.equal((await read()).days[0].fresh, 0);
});

test('avisa si el día ya estaba en el destino antes de usar el importador', async (t) => {
  const { at, read, put } = await setup(t);
  await mkdir(at('dest/2026/2026-11-02'), { recursive: true });
  await put('100_FUJI/DSCF0001.RAF', await raf('2026:11:02 10:00:00'));
  assert.equal((await read()).days[0].doubtful, true);
});

test('no pisa: mismo nombre y distinto contenido recibe sufijo, igual en RAF y JPEG', async (t) => {
  const { at, read, start, tree, put } = await setup(t);
  await mkdir(at('dest/2026/2026-11-02'), { recursive: true });
  await writeFile(at('dest/2026/2026-11-02/DSCF0001.JPG'), 'mío');
  await put('100_FUJI/DSCF0001.RAF', await raf('2026:11:02 10:00:00'));
  await put('100_FUJI/DSCF0001.JPG', await jpeg('2026:11:02 10:00:00'));
  await put('101_FUJI/DSCF0001.RAF', await raf('2026:11:02 18:00:00'));
  await read(); await start();
  assert.deepEqual((await tree('dest')).map((f) => path.basename(f)), ['DSCF0001.JPG', 'DSCF0001.RAF', 'DSCF0001_2.JPG', 'DSCF0001_2.RAF']);
  assert.equal(await readFile(at('dest/2026/2026-11-02/DSCF0001.JPG'), 'utf8'), 'mío');
});

test('una copia corrupta no se da por buena ni deja restos', async (t) => {
  const { imp, read, start, tree, put } = await setup(t);
  for (const n of [1, 2, 3, 4, 5]) await put(`100_FUJI/DSCF000${n}.RAF`, await raf('2026:11:02 10:00:00'));
  await read();
  imp.hashFile = async () => 'otro';
  const s = await start();
  assert.deepEqual([s.copied, s.pending, s.aborted, s.errors.length], [0, 5, true, 3]);
  assert.deepEqual(await tree('dest'), []);
  delete imp.hashFile;
  assert.equal((await read()).days[0].fresh, 5); // se puede reintentar
  assert.equal((await start()).copied, 5);
});

test('completa la segunda copia si faltó, y cancela sin dejar restos', async (t) => {
  const { at, imp, read, start, tree, put } = await setup(t);
  const a = await raf('2026:11:02 10:00:00');
  await put('100_FUJI/DSCF0001.RAF', a);
  await mkdir(at('dest/2026/2026-11-02'), { recursive: true });
  await writeFile(at('dest/2026/2026-11-02/DSCF0001.RAF'), a);
  await read({ backup: at('backup') });
  await imp.start(['2026-11-02']); imp.cancel(); await imp.job;
  assert.deepEqual([imp.state.cancelled, imp.state.copied, await tree('backup')], [true, 0, []]);
  await read({ backup: at('backup') }); await start();
  assert.deepEqual(await tree('backup'), ['2026/2026-11-02/DSCF0001.RAF']);
});

test('rechaza rutas peligrosas o inexistentes', async (t) => {
  const { at, imp, read } = await setup(t);
  await assert.rejects(read({ dest: at('card/DCIM') }), /dentro/);
  await assert.rejects(read({ backup: at('dest') }), /otra carpeta/);
  await assert.rejects(read({ dest: at('nada') }), /No encuentro/);
  await assert.rejects(read({ source: '' }), /Indica/);
  assert.equal(imp.state.phase, 'idle');
  await assert.rejects(imp.start(['2026-11-02']), /Lee primero/);
});
