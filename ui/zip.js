// Varias imágenes en un solo archivo: un ZIP sin comprimir (un JPEG ya lo está), con una carpeta dentro.
import { el } from './dom.js';

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
export function crc(data) {
  let c = ~0;
  for (const b of data) c = TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}
/** Campos seguidos, del menos al más significativo: [bytes, valor]. */
function record(...fields) {
  const out = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0)));
  let at = 0;
  for (const [size, value] of fields) { if (size === 4) out.setUint32(at, value, true); else out.setUint16(at, value, true); at += size; }
  return new Uint8Array(out.buffer);
}
/** Los trozos del ZIP, en orden. `files`: nombre y contenido (Uint8Array). Dos nombres iguales no se pisan. */
export function zip(folder, files, now = new Date()) {
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1, date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
  const parts = [], index = [], taken = new Set();
  let at = 0;
  for (const { name, data } of files) {
    let own = name;
    for (let n = 2; taken.has(own); n++) own = name.replace(/(\.\w+)?$/, (ext) => `_${n}${ext}`);
    taken.add(own);
    const path = new TextEncoder().encode(`${folder}/${own}`);
    // Versión 2.0, nombres en UTF-8 (0x800), sin comprimir, hora, suma, tamaños y largo del nombre.
    const common = [[2, 20], [2, 0x800], [2, 0], [2, time], [2, date], [4, crc(data)], [4, data.length], [4, data.length], [2, path.length], [2, 0]];
    const head = record([4, 0x04034b50], ...common);
    index.push(record([4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]), path);
    parts.push(head, path, data);
    at += head.length + path.length + data.length;
  }
  const size = index.reduce((n, p) => n + p.length, 0);
  return [...parts, ...index, record([4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0])];
}
/** Un nombre que sirve de archivo y de carpeta en cualquier sistema. */
export const fileName = (s) => s.replace(/[\\/:*?"<>|]/g, '-').replace(/^[ .]+|[ .]+$/g, '') || 'Layout';
/** Descarga todas las imágenes de una vez. `files`: nombre y dirección. */
export async function downloadAll(folder, files, load) {
  const got = [];
  for (const { name, url } of files) got.push({ name, data: new Uint8Array(await load(url)) });
  const href = URL.createObjectURL(new Blob(zip(folder, got), { type: 'application/zip' }));
  const a = Object.assign(el('a'), { href, download: `${folder}.zip` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60000); // el móvil puede preguntar antes de guardarlo
}
