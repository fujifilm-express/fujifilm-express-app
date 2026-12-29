import { open } from 'node:fs/promises';

/** Devuelve el JPEG que la cámara incrusta en el RAF. Solo abre el fichero en lectura. */
export async function embeddedJpeg(file) {
  const fh = await open(file, 'r');
  try {
    const head = Buffer.alloc(92);
    await fh.read(head, 0, 92, 0);
    if (head.toString('latin1', 0, 15) !== 'FUJIFILMCCD-RAW') throw new Error('No es un RAF válido');
    const offset = head.readUInt32BE(84);
    const length = head.readUInt32BE(88);
    const { size } = await fh.stat();
    if (!length || offset + length > size) throw new Error('RAF truncado o sin vista previa');
    const jpeg = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const { bytesRead } = await fh.read(jpeg, done, length - done, offset + done);
      if (!bytesRead) throw new Error('RAF truncado');
      done += bytesRead;
    }
    return jpeg;
  } finally {
    await fh.close();
  }
}
