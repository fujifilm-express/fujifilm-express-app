import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readdir, readFile, stat, unlink, writeFile, rename, access } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ExifTool } from 'exiftool-vendored';
import { parseRecipe, signature, defaultName, difference, almostEqual, intendedSignature } from './recipe.js';
import { buildRecipe } from '../public/options.js';
import { cleanEdit, toneOnly, geometryOnly } from '../public/develop.js';
import { develop } from './develop.js';
import { exportJpeg } from './exporter.js';
import { embeddedJpeg } from './raf.js';
import { normalizePath } from './paths.js';
import { Collection } from './collection.js';
import { Importer } from './importer.js';
import { readSidecarRating, writeSidecarRating } from './xmp.js';

const WORKERS = 4;
const SIZES = { thumb: 480, large: 2400, base: 2400 }; // base: sin retoque, para el editor
const editTag = (json) => (json ? `-e${createHash('sha1').update(json).digest('hex').slice(0, 10)}` : '');

const photoId = (stem) => createHash('sha1').update(stem).digest('hex').slice(0, 20);

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}

/** Agrupa RAF + JPEG + XMP con el mismo nombre en una sola foto. */
export async function findPhotos(root) {
  const photos = [];
  async function walk(dir) {
    const groups = new Map();
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { await walk(full); continue; }
      const ext = path.extname(e.name).toLowerCase();
      const kind = { '.raf': 'raf', '.jpg': 'jpg', '.jpeg': 'jpg', '.xmp': 'xmp' }[ext];
      if (!e.isFile() || !kind) continue;
      const stem = full.slice(0, -ext.length);
      groups.set(stem, { ...groups.get(stem), [kind]: full });
    }
    for (const [stem, g] of groups) if (g.raf || g.jpg) photos.push({ stem, file: g.raf ?? g.jpg, ...g });
  }
  await walk(root);
  return photos;
}

export class Library {
  constructor(dataDir) {
    this.cache = path.join(dataDir, 'previews');
    mkdirSync(this.cache, { recursive: true });
    this.db = new DatabaseSync(path.join(dataDir, 'library.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS photos (
        id TEXT PRIMARY KEY, stem TEXT UNIQUE, file TEXT, raf TEXT, jpg TEXT, size INTEGER, mtime REAL,
        taken TEXT, camera TEXT, lens TEXT, iso INTEGER, aperture REAL, shutter TEXT, focal REAL,
        warnings TEXT, recipe TEXT, signature TEXT,
        rating INTEGER, exported INTEGER);
      CREATE TABLE IF NOT EXISTS recipes (signature TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS slots (slot INTEGER PRIMARY KEY CHECK (slot BETWEEN 1 AND 7), signature TEXT NOT NULL UNIQUE);`);
    // Bibliotecas creadas antes de esta columna. missing = 1: tiene estrellas, álbumes o etiquetas, pero el fichero ya no está.
    if (!this.db.prepare('PRAGMA table_info(photos)').all().some((c) => c.name === 'missing')) this.db.exec('ALTER TABLE photos ADD COLUMN missing INTEGER NOT NULL DEFAULT 0');
    this.collection = new Collection(this.db);
    this.db.exec('CREATE TABLE IF NOT EXISTS edits (photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE, settings TEXT NOT NULL)');
    this.exiftool = new ExifTool({ maxProcs: WORKERS });
    this.importer = new Importer(this.db, this.exiftool);
    this.scan = { running: false, total: 0, done: 0, errors: [], root: null };
    this.jobs = new Map();
    this.slots = WORKERS;
    this.waiting = [];
  }

  async startScan(input) {
    const root = normalizePath(input);
    if (!(await stat(root)).isDirectory()) throw new Error('No es una carpeta');
    if (this.scan.running) {
      if (this.scan.root === root) return root; // p. ej. página recargada: se reengancha
      throw new Error('Ya se está leyendo otra carpeta. Espera a que termine');
    }
    this.scan = { running: true, total: 0, done: 0, errors: [], root };
    this.scanning = this.#scan(root)
      .catch((e) => this.scan.errors.push(e.message))
      .finally(() => { this.scan.running = false; });
    return root;
  }

  async #scan(root) {
    const found = await findPhotos(root);
    this.scan.total = found.length;
    const get = this.db.prepare('SELECT size, mtime, file, jpg FROM photos WHERE stem = ?');
    await pool(found, WORKERS, async (p) => {
      try {
        const s = await stat(p.file);
        const old = get.get(p.stem);
        if (!old || old.size !== s.size || old.mtime !== s.mtimeMs || old.file !== p.file || old.jpg !== (p.jpg ?? null)) {
          await this.#index(p, s);
        }
        if (p.xmp) {
          const r = await readSidecarRating(p.xmp);
          // Solo adopta la puntuación externa si aquí no se ha puesto ninguna.
          if (r !== null) this.db.prepare('UPDATE photos SET rating = ?, exported = ? WHERE stem = ? AND rating IS NULL').run(r, r, p.stem);
        }
      } catch (e) {
        this.scan.errors.push(`${path.basename(p.file)}: ${e.message}`);
      }
      this.scan.done++;
    });
    // De lo que ya no está en disco, olvida solo lo que no tiene nada anotado; lo demás se oculta por si reaparece.
    const alive = new Set(found.map((p) => p.stem));
    const mark = this.db.prepare('UPDATE photos SET missing = ? WHERE stem = ? AND missing <> ?');
    const forget = this.db.prepare(`DELETE FROM photos WHERE stem = ? AND rating IS NULL
      AND id NOT IN (SELECT photo FROM album_photos) AND id NOT IN (SELECT photo FROM photo_tags) AND id NOT IN (SELECT photo FROM edits)`);
    for (const { stem } of this.#under(root, 'stem', true)) {
      const gone = alive.has(stem) ? 0 : 1;
      if (!gone || !forget.run(stem).changes) mark.run(gone, stem, gone);
    }
  }

  #under(root, cols, withMissing = false) {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    return this.db.prepare(`SELECT ${cols} FROM photos WHERE substr(stem, 1, ?) = ? ${withMissing ? '' : 'AND missing = 0'} ORDER BY taken, stem`).all(prefix.length, prefix);
  }

  /** Si la foto se ha movido de carpeta, traslada su ficha para conservar estrellas, álbumes y etiquetas. */
  async #relink(p, size, taken) {
    if (!taken || this.db.prepare('SELECT 1 FROM photos WHERE stem = ?').get(p.stem)) return;
    for (const old of this.db.prepare('SELECT id, stem, file FROM photos WHERE size = ? AND taken = ?').all(size, taken)) {
      if (path.basename(old.stem) !== path.basename(p.stem) || await access(old.file).then(() => true, () => false)) continue;
      this.db.prepare('UPDATE photos SET id = ?, stem = ? WHERE id = ?').run(photoId(p.stem), p.stem, old.id);
      return;
    }
  }

  async #index(p, s) {
    const t = await this.exiftool.readRaw(p.file, { readArgs: ['-G1', '-fast'] });
    await this.#relink(p, s.size, t['ExifIFD:DateTimeOriginal']);
    const recipe = parseRecipe(t);
    const warnings = [
      /blur/i.test(t['FujiFilm:BlurWarning'] ?? '') && 'Velocidad lenta: posible trepidación',
      /out of focus/i.test(t['FujiFilm:FocusWarning'] ?? '') && 'Posible desenfoque',
    ].filter(Boolean);
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
    this.db.prepare(`INSERT INTO photos (id, stem, file, raf, jpg, size, mtime, taken, camera, lens, iso, aperture, shutter, focal, warnings, recipe, signature)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(stem) DO UPDATE SET file=excluded.file, raf=excluded.raf, jpg=excluded.jpg, size=excluded.size, mtime=excluded.mtime,
        taken=excluded.taken, camera=excluded.camera, lens=excluded.lens, iso=excluded.iso, aperture=excluded.aperture,
        shutter=excluded.shutter, focal=excluded.focal, warnings=excluded.warnings, recipe=excluded.recipe, signature=excluded.signature`)
      .run(photoId(p.stem), p.stem, p.file, p.raf ?? null, p.jpg ?? null, s.size, s.mtimeMs,
        t['ExifIFD:DateTimeOriginal'] ?? null, t['IFD0:Model'] ?? null, t['ExifIFD:LensModel'] || null,
        num(t['ExifIFD:ISO']), num(t['ExifIFD:FNumber']), t['ExifIFD:ExposureTime'] != null ? String(t['ExifIFD:ExposureTime']) : null,
        num(t['ExifIFD:FocalLength']), JSON.stringify(warnings), recipe && JSON.stringify(recipe), signature(recipe));
  }

  /** Fotos bajo root (null si aún no hay carpeta) y todas las recetas: las vistas ahí y las que tienen nombre. */
  list(root) {
    const names = new Map(this.db.prepare('SELECT * FROM recipes').all().map((r) => [r.signature, r.name]));
    const totals = new Map(this.db.prepare('SELECT signature, count(*) AS n FROM photos WHERE signature IS NOT NULL GROUP BY 1').all().map((r) => [r.signature, r.n]));
    const slots = this.slotList();
    const chosen = new Set([...names.keys(), ...slots.map((s) => s.signature)]);
    const rows = root ? this.#under(root, '*') : [];
    const member = this.collection.membership();
    const edits = new Map(this.db.prepare('SELECT * FROM edits').all().map((e) => [e.photo, e.settings]));
    const values = (map, id) => (map.get(id) ?? []).map((r) => r.v);
    const known = new Set([...chosen, ...rows.map((p) => p.signature)]);
    const recipes = new Map();
    const group = (sig) => {
      if (!recipes.has(sig)) {
        const settings = Object.fromEntries(JSON.parse(sig));
        recipes.set(sig, {
          id: createHash('sha1').update(sig).digest('hex').slice(0, 12), signature: sig, name: names.get(sig) ?? defaultName(settings),
          named: names.has(sig), settings, count: 0, manual: !totals.has(sig),
        });
      }
      return recipes.get(sig);
    };
    for (const sig of names.keys()) group(sig);
    const photos = rows.map((p) => {
      const own = p.recipe && JSON.parse(p.recipe);
      const sig = own && (chosen.has(p.signature) ? p.signature : intendedSignature(own, p.iso, known));
      const g = sig ? group(sig) : null;
      if (g) g.count++;
      return {
        id: p.id, name: path.basename(p.stem), folder: path.relative(root, path.dirname(p.stem)), version: `${p.size}-${Math.round(p.mtime)}${editTag(edits.get(p.id))}`,
        formats: [p.raf && 'RAF', p.jpg && 'JPG'].filter(Boolean), taken: p.taken, camera: p.camera, lens: p.lens, iso: p.iso,
        aperture: p.aperture, shutter: p.shutter, focal: p.focal, warnings: JSON.parse(p.warnings), recipe: g?.id ?? null,
        edit: edits.has(p.id) ? JSON.parse(edits.get(p.id)) : null,
        albums: values(member.albums, p.id), tags: values(member.tags, p.id),
        reducedRange: g && sig !== p.signature ? own.dynamicRange : null,
        rating: p.rating ?? 0, pending: !!p.raf && p.rating !== null && p.rating !== p.exported,
      };
    });
    const sorted = [...recipes.values()].sort((a, b) => b.count - a.count);
    // Dos recetas sin nombre pueden coincidir en simulación y WB: aclara la diferencia.
    const first = new Map();
    for (const r of sorted.filter((x) => !x.named)) {
      if (first.has(r.name)) r.name += ` (${difference(r.settings, first.get(r.name))})`;
      else first.set(r.name, r.settings);
    }
    return { root, photos, recipes: sorted, slots, albums: this.collection.albums() };
  }

  rate(id, rating) {
    if (!Number.isInteger(rating) || rating < -1 || rating > 5) throw new Error('Puntuación no válida');
    if (!this.db.prepare('UPDATE photos SET rating = ? WHERE id = ?').run(rating, id).changes) throw new Error('Foto desconocida');
  }

  #hasPhotos(sig) {
    return !!this.db.prepare('SELECT 1 FROM photos WHERE signature = ? LIMIT 1').get(sig);
  }

  /** Crea una receta escrita a mano o, con replaces, modifica una que aún no tiene fotos. */
  saveRecipe(name, settings, replaces = null) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('Ponle un nombre a la receta');
    const sig = signature(buildRecipe(settings));
    const existing = this.db.prepare('SELECT name FROM recipes WHERE signature = ?').get(sig);
    if (existing && sig !== replaces) throw new Error(`Ya tienes una receta con estos ajustes: ${existing.name}`);
    if (replaces !== null && replaces !== sig && this.#hasPhotos(replaces)) throw new Error('Esa receta ya tiene fotos: guárdala como nueva');
    this.db.exec('BEGIN');
    try {
      if (replaces !== null && replaces !== sig) {
        this.db.prepare('UPDATE OR IGNORE slots SET signature = ? WHERE signature = ?').run(sig, replaces);
        this.db.prepare('DELETE FROM slots WHERE signature = ?').run(replaces);
        this.db.prepare('DELETE FROM recipes WHERE signature = ?').run(replaces);
      }
      this.nameRecipe(sig, name);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return { signature: sig };
  }

  nameRecipe(sig, name) {
    if (typeof sig !== 'string' || typeof name !== 'string') throw new Error('Datos no válidos');
    if (!name.trim()) {
      this.db.prepare('DELETE FROM recipes WHERE signature = ?').run(sig);
      // Sin nombre ni fotos la receta deja de existir, también en C1-C7.
      if (!this.#hasPhotos(sig)) this.db.prepare('DELETE FROM slots WHERE signature = ?').run(sig);
    }
    else this.db.prepare('INSERT INTO recipes VALUES (?, ?) ON CONFLICT DO UPDATE SET name = excluded.name').run(sig, name.trim().slice(0, 80));
  }

  /** Recetas asignadas a C1-C7. La firma contiene todos los ajustes, así que no dependen de la carpeta abierta. */
  slotList() {
    const rows = this.db.prepare('SELECT s.slot, s.signature, r.name FROM slots s LEFT JOIN recipes r USING (signature) ORDER BY s.slot').all()
      .map((r) => ({ ...r, settings: Object.fromEntries(JSON.parse(r.signature)) }));
    return rows.map((r, i) => {
      const twin = rows.slice(0, i).find((o) => almostEqual(r.settings, o.settings));
      return { ...r, name: r.name ?? defaultName(r.settings), similar: twin ? `Casi igual que C${twin.slot}: solo cambia ${difference(r.settings, twin.settings)}` : null };
    });
  }

  /** Asigna o vacía (null) una posición. Si la receta ya estaba en otra, se intercambian. */
  setSlot(slot, sig) {
    if (!Number.isInteger(slot) || slot < 1 || slot > 7) throw new Error('Posición no válida');
    const at = this.db.prepare('SELECT signature FROM slots WHERE slot = ?').get(slot)?.signature;
    if (sig === at) return this.slotList();
    const from = sig === null ? undefined : this.db.prepare('SELECT slot FROM slots WHERE signature = ?').get(sig)?.slot;
    if (sig !== null && !from && !this.#hasPhotos(sig) && !this.db.prepare('SELECT 1 FROM recipes WHERE signature = ?').get(sig)) throw new Error('Receta desconocida');
    const put = this.db.prepare('INSERT INTO slots VALUES (?, ?)');
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM slots WHERE slot IN (?, ?)').run(slot, from ?? slot);
      if (sig !== null) put.run(slot, sig);
      if (from && at) put.run(from, at);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return this.slotList();
  }

  /** Rellena los huecos con las recetas más usadas, saltando las casi iguales a otra ya puesta. */
  fillSlots(root) {
    const placed = this.slotList();
    const free = [1, 2, 3, 4, 5, 6, 7].filter((n) => !placed.some((s) => s.slot === n));
    for (const r of this.list(root).recipes) {
      if (!free.length) break;
      if (!r.count) continue;
      if (placed.some((s) => s.signature === r.signature || almostEqual(s.settings, r.settings))) continue;
      this.setSlot(free.shift(), r.signature);
      placed.push(r);
    }
    return this.slotList();
  }

  /** Escribe puntuaciones pendientes en NOMBRE.xmp junto al RAF. El RAF no se toca. */
  async exportXmp(root) {
    const rows = this.#under(root, 'id, stem, raf, rating, exported').filter((p) => p.raf && p.rating !== null && p.rating !== p.exported);
    const result = { written: 0, errors: [] };
    for (const p of rows) {
      const file = p.stem + '.xmp';
      try {
        const exists = await access(file).then(() => true, () => false);
        if (p.rating !== 0 || exists) { await writeSidecarRating(file, p.rating, this.exiftool); result.written++; }
        this.db.prepare('UPDATE photos SET exported = ? WHERE id = ?').run(p.rating, p.id);
      } catch (e) {
        result.errors.push(`${path.basename(file)}: ${e.message}`);
      }
    }
    return result;
  }

  /** Guarda el retoque de una foto (null lo quita). El original no cambia: son solo ajustes. */
  async saveEdit(id, input) {
    if (!this.db.prepare('SELECT 1 FROM photos WHERE id = ?').get(String(id))) throw new Error('Foto desconocida');
    const edit = cleanEdit(input);
    if (edit) this.db.prepare('INSERT INTO edits VALUES (?, ?) ON CONFLICT DO UPDATE SET settings = excluded.settings').run(id, JSON.stringify(edit));
    else this.db.prepare('DELETE FROM edits WHERE photo = ?').run(id);
    // Las vistas de retoques anteriores ya no sirven.
    const keep = edit ? editTag(JSON.stringify(edit)) : null;
    for (const f of await readdir(this.cache)) if (f.startsWith(`${id}-`) && /-e[0-9a-f]{10}-/.test(f) && !(keep && f.includes(`${keep}-`))) await unlink(path.join(this.cache, f)).catch(() => {});
    return { edit };
  }

  /** Aplica la luz y el color de un retoque a varias fotos, respetando el encuadre de cada una. */
  async pasteTone(photos, input) {
    if (!Array.isArray(photos) || !photos.length) throw new Error('Elige alguna foto');
    const tone = toneOnly(cleanEdit(input));
    for (const id of photos) {
      const own = this.db.prepare('SELECT settings FROM edits WHERE photo = ?').get(String(id));
      await this.saveEdit(id, { ...geometryOnly(own && JSON.parse(own.settings)), ...tone });
    }
    return { changed: photos.length };
  }

  filePath(id) {
    const p = this.db.prepare('SELECT file FROM photos WHERE id = ?').get(String(id));
    if (!p) throw new Error('Foto desconocida');
    return p.file;
  }

  async exportPhoto({ id, dest, root, quality, maxSize }) {
    const file = this.filePath(id);
    const own = this.db.prepare('SELECT settings FROM edits WHERE photo = ?').get(id);
    return exportJpeg({
      jpeg: /\.raf$/i.test(file) ? await embeddedJpeg(file) : await readFile(file), original: file, stem: path.basename(file, path.extname(file)),
      edit: own ? JSON.parse(own.settings) : null, dest, root: root ? normalizePath(root) : null, quality, maxSize,
    }, this.exiftool);
  }

  /** Miniatura o vista grande, generada una vez y guardada en la caché propia. */
  async preview(id, kind) {
    const p = this.db.prepare('SELECT p.file, p.size, p.mtime, e.settings FROM photos p LEFT JOIN edits e ON e.photo = p.id WHERE p.id = ?').get(id);
    if (!p || !Object.hasOwn(SIZES, kind)) return null;
    const edit = kind === 'base' ? '' : editTag(p.settings);
    const out = path.join(this.cache, `${id}-${p.size}-${Math.round(p.mtime)}${edit}-${kind}.jpg`);
    if (!this.jobs.has(out)) this.jobs.set(out, this.#render(p.file, out, kind, edit && JSON.parse(p.settings)).finally(() => this.jobs.delete(out)));
    await this.jobs.get(out);
    return out;
  }

  async #render(file, out, kind, edit) {
    const size = SIZES[kind];
    if (await access(out).then(() => true, () => false)) return;
    if (this.slots > 0) this.slots--;
    else await new Promise((r) => this.waiting.push(r));
    try {
      const input = /\.raf$/i.test(file) ? await embeddedJpeg(file) : file;
      const image = edit ? await develop(input, edit, size) : sharp(input).rotate().resize(size, size, { fit: 'inside', withoutEnlargement: true });
      const data = await image.jpeg({ quality: kind === 'base' ? 92 : 82 }).toBuffer();
      await writeFile(out + '.tmp', data);
      await rename(out + '.tmp', out);
    } finally {
      const next = this.waiting.shift();
      if (next) next(); else this.slots++;
    }
  }

  async close() {
    await this.importer.close();
    await this.scanning;
    await this.exiftool.end();
    this.db.close();
  }
}
