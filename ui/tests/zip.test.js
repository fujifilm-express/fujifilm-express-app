import test from 'node:test';
import assert from 'node:assert/strict';
import { crc, fileName, zip } from '../zip.js';
import { folderOf } from '../exports-view.js';

const bytes = (s) => new TextEncoder().encode(s);
test('la suma es la del formato ZIP', () => assert.equal(crc(bytes('123456789')), 0xcbf43926));
test('el ZIP lleva una carpeta con cada imagen, sin pisar nombres', () => {
  const files = ['Año_01.jpg', 'Año_02.jpg', 'Año_02.jpg'].map((name, n) => ({ name, data: bytes(`imagen ${n}`) }));
  const all = Buffer.concat(zip('Playa', files, new Date(2027, 0, 2, 10, 30, 8)));
  const end = all.length - 22;
  assert.equal(all.readUInt32LE(end), 0x06054b50);
  assert.equal(all.readUInt16LE(end + 10), 3);
  let at = all.readUInt32LE(end + 16);
  const found = [];
  for (let n = 0; n < 3; n++) {
    assert.equal(all.readUInt32LE(at), 0x02014b50);
    const size = all.readUInt32LE(at + 24), long = all.readUInt16LE(at + 28), head = all.readUInt32LE(at + 42);
    assert.equal(all.readUInt32LE(head), 0x04034b50);
    const from = head + 30 + long;
    found.push([all.toString('utf8', at + 46, at + 46 + long), all.toString('utf8', from, from + size)]);
    at += 46 + long;
  }
  assert.equal(at, end);
  assert.deepEqual(found, [['Playa/Año_01.jpg', 'imagen 0'], ['Playa/Año_02.jpg', 'imagen 1'], ['Playa/Año_02_2.jpg', 'imagen 2']]);
});
test('el nombre del layout sirve de carpeta', () => {
  assert.equal(fileName('Playa: 1/2'), 'Playa- 1-2');
  assert.equal(fileName(' .. '), 'Layout');
});
test('un layout exportado da nombre a su carpeta; varias fotos sueltas, el día', () => {
  const at = new Date(2027, 0, 2, 12).getTime(), lot = (...names) => ({ at, items: names.map((name) => ({ name })) });
  assert.equal(folderOf(lot('Playa_01.jpg', 'Playa_02.jpg')), 'Playa');
  assert.equal(folderOf(lot('DSCF0001.jpg', 'DSCF0002.jpg')), '2027-01-02');
});
