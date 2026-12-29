import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { Library } from '../src/library.js';
import { develop } from '../src/develop.js';
import { openCommand } from '../src/paths.js';
import { SLIDERS, cleanEdit, toneTables, applyTone, frameSize, dragCrop, centeredCrop, turnCrop } from '../public/develop.js';

const ramp = () => Uint8Array.from({ length: 256 * 3 }, (_, i) => Math.floor(i / 3));

test('sin ajustes no cambia ni un píxel', () => {
  assert.deepEqual(applyTone(ramp(), 3, {}), ramp());
  for (const t of toneTables({})) t.forEach((v, i) => assert.ok(Math.abs(v - i) < 0.01));
  assert.equal(cleanEdit({ exposure: 0, angle: 0, turns: 4, crop: { x: 0, y: 0, w: 1, h: 1 } }), null);
});
test('las curvas nunca invierten tonos, ni con todo al extremo', () => {
  const ends = (k) => { const s = SLIDERS.find((x) => x.key === k); return [s.min, 0, s.max]; };
  for (const exposure of ends('exposure')) for (const contrast of ends('contrast')) for (const highlights of ends('highlights')) for (const shadows of ends('shadows')) for (const temperature of ends('temperature'))
    for (const t of toneTables({ exposure, contrast, highlights, shadows, temperature })) for (let i = 1; i < 256; i++) assert.ok(t[i] >= t[i - 1] - 1e-3, JSON.stringify({ exposure, contrast, highlights, shadows, temperature, i }));
});
test('cada control actúa en su sentido', () => {
  const mid = (e, c = 1) => toneTables(e)[c][128];
  assert.ok(mid({ exposure: 1 }) > 150 && mid({ exposure: -1 }) < 110);
  assert.ok(toneTables({ shadows: 100 })[0][60] > 75 && Math.abs(toneTables({ shadows: 100 })[0][230] - 230) < 3);
  assert.ok(toneTables({ highlights: -100 })[0][200] < 180 && Math.abs(toneTables({ highlights: -100 })[0][30] - 30) < 3);
  assert.ok(mid({ temperature: 50 }, 0) > 128 && mid({ temperature: 50 }, 2) < 128);
  const grey = applyTone(Uint8Array.from([200, 100, 50]), 3, { saturation: -100 });
  assert.ok(grey[0] === grey[1] && grey[1] === grey[2]);
  assert.deepEqual([...applyTone(Uint8Array.from([0, 0, 0, 9, 255, 255, 255, 9]), 4, { exposure: 2, contrast: 100 })], [0, 0, 0, 9, 255, 255, 255, 9]); // alfa intacto
});
test('recorte: límites, proporción y giro', () => {
  const near = (a, b) => assert.ok(Object.keys(b).every((k) => Math.abs(a[k] - b[k]) < 1e-9), JSON.stringify([a, b]));
  near(dragCrop(0.2, 0.2, 5, 5, null), { x: 0.2, y: 0.2, w: 0.8, h: 0.8 });
  near(dragCrop(0.8, 0.8, 0.3, 0.7, 2), { x: 0.3, y: 0.55, w: 0.5, h: 0.25 });
  near(dragCrop(0.9, 0.5, 2, 0.6, 1), { x: 0.9, y: 0.5, w: 0.1, h: 0.1 });
  near(centeredCrop(0.5), { x: 0.25, y: 0, w: 0.5, h: 1 });
  let c = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }; const first = c;
  for (let i = 0; i < 4; i++) c = turnCrop(c);
  near(c, first);
  assert.throws(() => cleanEdit({ exposure: 'x' })); assert.throws(() => cleanEdit({ crop: { x: NaN, y: 0, w: 1, h: 1 } }));
  assert.deepEqual(cleanEdit({ exposure: 99, crop: { x: 0.9, y: 0, w: 0.5, h: 1 }, otra: 1 }), { exposure: 2, crop: { x: 0.5, y: 0, w: 0.5, h: 1 } });
});

// Imagen con un color por cuadrante: rojo, verde / azul, blanco.
const quadrants = () => { const d = Buffer.alloc(300 * 200 * 3); for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) d.set(y < 100 ? (x < 150 ? [250, 0, 0] : [0, 250, 0]) : x < 150 ? [0, 0, 250] : [250, 250, 250], (y * 300 + x) * 3); return sharp(d, { raw: { width: 300, height: 200, channels: 3 } }); };
const pixel = async (img, fx, fy) => { const { data, info } = await img.raw().toBuffer({ resolveWithObject: true }); const i = (Math.floor(fy * info.height) * info.width + Math.floor(fx * info.width)) * info.channels; return ['R', 'G', 'B'].filter((_, k) => data[i + k] > 128).join('') + ` ${info.width}x${info.height}`; };

test('giro, enderezado y recorte en el servidor', async () => {
  const jpeg = await quadrants().jpeg({ quality: 100 }).toBuffer();
  assert.equal(await pixel(await develop(jpeg, { turns: 1 }), 0.75, 0.25), 'R 200x300'); // a la derecha: el rojo pasa arriba a la derecha
  assert.equal(await pixel(await develop(jpeg, { crop: { x: 0, y: 0.5, w: 0.5, h: 0.5 } }), 0.5, 0.5), 'B 150x100');
  const f = frameSize(300, 200, { angle: 10 });
  const tilted = await develop(jpeg, { angle: 10 });
  assert.equal(await pixel(tilted, 0.02, 0.02), `R ${f.w}x${f.h}`);
  const { data } = await (await develop(await sharp({ create: { width: 300, height: 200, channels: 3, background: '#fff' } }).jpeg().toBuffer(), { angle: -15 })).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data.every((v) => v > 250)); // sin esquinas negras
  // Orientación EXIF: la foto vertical se guarda tumbada.
  const upright = await quadrants().withMetadata({ orientation: 6 }).jpeg({ quality: 100 }).toBuffer();
  assert.equal(await pixel(await develop(upright, { exposure: 0.1 }, 150), 0.75, 0.25), 'R 100x150');
});

test('guardar, pegar, ver y exportar sin tocar el original', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fuji-')), at = (...p) => path.join(dir, ...p);
  await mkdir(at('fotos'));
  const jpeg = await quadrants().withExif({ IFD0: { Make: 'FUJIFILM', Model: 'X-T4' }, IFD2: { DateTimeOriginal: '2026:11:02 10:00:00' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  await writeFile(at('fotos/A.jpg'), jpeg); await writeFile(at('fotos/B.jpg'), jpeg);
  const lib = new Library(at('data')); t.after(async () => { await lib.close(); await rm(dir, { recursive: true }); });
  const scan = async () => { await lib.startScan(at('fotos')); await lib.scanning; return lib.list(at('fotos')).photos; };
  const [a, b] = await scan();
  const plain = await lib.preview(a.id, 'thumb');
  await lib.saveEdit(b.id, { turns: 1 });
  await lib.saveEdit(a.id, { exposure: 1, crop: { x: 0, y: 0, w: 1, h: 0.5 } });
  const first = await lib.preview(a.id, 'thumb');
  assert.notEqual(first, plain);
  assert.equal(await lib.preview(a.id, 'base').then((f) => sharp(f).metadata()).then((m) => m.height), 300);
  await lib.pasteTone([b.id], { exposure: 0.5, turns: 3, crop: { x: 0, y: 0, w: 0.5, h: 1 } });
  const now = lib.list(at('fotos')).photos;
  assert.deepEqual(now.find((p) => p.id === b.id).edit, { exposure: 0.5, turns: 1 }); // conserva su encuadre
  assert.notEqual(now.find((p) => p.id === a.id).version, a.version);
  await lib.saveEdit(a.id, { exposure: 1.5, crop: { x: 0, y: 0, w: 1, h: 0.5 } });
  assert.ok(!(await readdir(at('data/previews'))).includes(path.basename(first)));

  const go = (o) => lib.exportPhoto({ id: a.id, dest: at('salida'), root: at('fotos'), ...o });
  assert.deepEqual(await go(), { name: 'A.jpg', width: 200, height: 150 });
  assert.equal((await go({ maxSize: 200 })).name, 'A_2.jpg');
  const tags = await lib.exiftool.readRaw(at('salida/A.jpg'), { readArgs: ['-G1', '-n'] });
  assert.deepEqual([tags['IFD0:Model'], tags['ExifIFD:DateTimeOriginal'], tags['IFD0:Orientation'] ?? 1], ['X-T4', '2026:11:02 10:00:00', 1]);
  await assert.rejects(go({ dest: at('fotos/exp') }), /fuera/);
  await assert.rejects(go({ quality: 5 }), /Calidad/);
  await assert.rejects(lib.saveEdit('nada', {}), /desconocida/);
  assert.ok((await readFile(at('fotos/A.jpg'))).equals(jpeg));
  assert.deepEqual((await readdir(at('salida'))).sort(), ['A.jpg', 'A_2.jpg']);
  await rm(at('fotos/A.jpg')); await scan(); // retocada y desaparecida: se recuerda
  assert.equal(lib.db.prepare('SELECT count(*) n FROM edits').get().n, 2);
});
test('abrir en el editor del sistema', () => {
  assert.deepEqual(openCommand('/mnt/c/Mis Fotos/A,1.RAF', 'wsl'), ['explorer.exe', ['C:\\Mis Fotos\\A,1.RAF']]);
  assert.throws(() => openCommand('/home/x/A.RAF', 'wsl'), /Windows/);
  assert.deepEqual(openCommand('/a/b.RAF', 'darwin'), ['open', ['/a/b.RAF']]);
});
