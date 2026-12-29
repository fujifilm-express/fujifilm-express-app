import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { develop } from './develop.js';
import { normalizePath, requireFolder } from './paths.js';

const inside = (a, b) => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);

/** Crea la carpeta de exportación si hace falta. No puede estar dentro de la colección, o las copias saldrían como fotos nuevas. */
async function exportFolder(dest, root) {
  if (typeof dest !== 'string' || !dest.trim()) throw new Error('Indica la carpeta de exportación');
  const wanted = normalizePath(dest);
  const target = path.join(await requireFolder(path.dirname(wanted), 'la carpeta que contendrá la exportación'), path.basename(wanted));
  if (root && inside(target, await realpath(root))) throw new Error('Exporta fuera de la carpeta de tu colección: si no, las copias aparecerían como fotos nuevas');
  await mkdir(target, { recursive: true });
  return target;
}

/** Exporta un JPEG con el retoque aplicado y los datos de la toma. Si el nombre existe, añade _2, _3… */
export async function exportJpeg({ jpeg, original, stem, edit, dest, root, quality = 92, maxSize = null }, exiftool) {
  if (!Number.isInteger(quality) || quality < 50 || quality > 100) throw new Error('Calidad no válida');
  if (maxSize !== null && (!Number.isInteger(maxSize) || maxSize < 200 || maxSize > 20000)) throw new Error('Tamaño no válido');
  const folder = await exportFolder(dest, root);
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'fuji-export-'));
  try {
    const file = path.join(tmp, 'foto.jpg');
    const info = await (await develop(jpeg, edit, maxSize ?? Infinity)).jpeg({ quality, chromaSubsampling: '4:4:4' }).toFile(file);
    // Los datos de Fuji van incluidos; la orientación no, porque los píxeles ya están girados.
    await exiftool.write(file, { Software: 'Fuji Companion' }, { writeArgs: ['-overwrite_original', '-m', '-TagsFromFile', original, '-ExifIFD:all', '--ExifIFD:ExifImageWidth', '--ExifIFD:ExifImageHeight',
      '-IFD0:Make', '-IFD0:Model', '-IFD0:Artist', '-IFD0:Copyright', '-GPS:all', '-MakerNotes'] });
    for (let n = 1; ; n++) {
      const name = `${stem}${n === 1 ? '' : `_${n}`}.jpg`;
      try {
        await copyFile(file, path.join(folder, name), constants.COPYFILE_EXCL);
        return { name, width: info.width, height: info.height };
      } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
