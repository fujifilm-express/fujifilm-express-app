import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { Library, findPhotos } from '../src/library.js';
import { normalizePath } from '../src/paths.js';
import { createServer } from '../src/server.js';

async function fakeRaf() {
  const jpeg = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#486' } }).jpeg().toBuffer();
  const head = Buffer.alloc(160);
  head.write('FUJIFILMCCD-RAW 0201FF159505X-T4');
  head.writeUInt32BE(160, 84);
  head.writeUInt32BE(jpeg.length, 88);
  return { raf: Buffer.concat([head, jpeg]), jpeg };
}

test('escanea, puntúa y exporta sin tocar originales', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fuji-'));
  const photos = path.join(dir, 'fotos') ;
  const lib = new Library(path.join(dir, 'data'));
  const server = createServer(lib);
  t.after(async () => { server.closeAllConnections(); server.close(); await lib.close(); await rm(dir, { recursive: true }); });
  await (await import('node:fs/promises')).mkdir(photos);
  const { raf, jpeg } = await fakeRaf();
  await writeFile(path.join(photos, 'A.RAF'), raf);
  await writeFile(path.join(photos, 'A.JPG'), jpeg);
  await writeFile(path.join(photos, 'B.RAF'), raf);
  await writeFile(path.join(photos, 'C.jpg'), jpeg);
  await writeFile(path.join(photos, 'B.xmp'), `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmp:Rating="2" crs:Exposure2012="+0.50"/></rdf:RDF></x:xmpmeta>`);
  assert.equal((await findPhotos(photos)).length, 3);

  await lib.startScan(photos); await lib.scanning;
  assert.deepEqual(lib.scan.errors, []);
  const get = (n) => lib.list(photos).photos.find((p) => p.name === n);
  assert.deepEqual(get('A').formats, ['RAF', 'JPG']);
  assert.equal(get('B').rating, 2);
  assert.equal(get('B').pending, false);

  lib.rate(get('A').id, 5); lib.rate(get('B').id, -1); lib.rate(get('C').id, 3);
  assert.throws(() => lib.rate(get('A').id, 9));
  assert.deepEqual(await lib.exportXmp(photos), { written: 2, errors: [] });
  assert.match(await readFile(path.join(photos, 'A.xmp'), 'utf8'), /Rating="5"/);
  const b = await readFile(path.join(photos, 'B.xmp'), 'utf8');
  assert.match(b, /Rating[>="]+-1/);
  assert.match(b, /Exposure2012/); // conserva los ajustes de edición previos
  assert.ok((await readdir(photos)).includes('B.xmp_original'));
  assert.ok((await readFile(path.join(photos, 'A.RAF'))).equals(raf));
  assert.deepEqual(await lib.exportXmp(photos), { written: 0, errors: [] });

  // La puntuación sobrevive a un nuevo escaneo, y pedirlo dos veces no falla.
  await lib.startScan(photos); assert.equal(await lib.startScan(photos), photos); await lib.scanning;
  assert.equal(get('A').rating, 5);

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const img = await fetch(`${base}/img/thumb/${get('A').id}`);
  assert.equal((await sharp(Buffer.from(await img.arrayBuffer())).metadata()).width, 480);
  assert.equal((await fetch(`${base}/api/rate`, { method: 'POST', body: '{}' })).status, 415);
});

test('rutas de Windows en WSL', { skip: process.platform !== 'linux' }, () => {
  assert.equal(normalizePath('C:\\Users\\a\\Fotos'), '/mnt/c/Users/a/Fotos');
});
