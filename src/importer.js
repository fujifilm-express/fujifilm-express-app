import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, open, readdir, rename, stat, statfs, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { requireFolder } from './paths.js';

const PHOTO = /\.(raf|jpe?g)$/i;
const MAX_FAILS = 3; // fallos seguidos: tarjeta desconectada o disco lleno
const exists = (f) => access(f).then(() => true, () => false);
const sizeOf = (f) => stat(f).then((s) => s.size, (e) => { if (e.code === 'ENOENT') return null; throw e; });
const inside = (a, b) => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);

/** Copia fotos de la tarjeta a DESTINO/AAAA/AAAA-MM-DD. Nunca escribe en la tarjeta ni pisa un fichero. */
export class Importer {
  constructor(db, exiftool) {
    this.db = db;
    this.exiftool = exiftool;
    // Recuerda lo importado aunque luego se borre: un descarte no debe volver a copiarse.
    db.exec('CREATE TABLE IF NOT EXISTS imports (key TEXT PRIMARY KEY, day TEXT NOT NULL, imported_at TEXT NOT NULL)');
    this.state = { phase: 'idle' };
    this.plan = null;
    this.cancelled = false;
  }

  get busy() { return ['reading', 'copying'].includes(this.state.phase); }

  async read({ source, dest, backup }) {
    if (this.busy) throw new Error('Ya hay una importación en marcha');
    this.cancelled = false;
    this.plan = null;
    this.state = { phase: 'reading', done: 0, total: 0 };
    try {
      const card = await requireFolder(source, 'la tarjeta');
      const targets = [await requireFolder(dest, 'la carpeta de destino')];
      if (backup?.trim()) targets.push(await requireFolder(backup, 'la carpeta de la segunda copia'));
      for (const t of targets) if (inside(t, card) || inside(card, t)) throw new Error('La tarjeta y el destino no pueden estar uno dentro del otro');
      if (targets[1] && targets[0] === targets[1]) throw new Error('La segunda copia debe ir a otra carpeta');
      const dcim = path.join(card, 'DCIM');
      this.job = this.#read((await exists(dcim)) ? dcim : card, targets).catch((e) => this.#fail(e));
    } catch (e) {
      this.state = { phase: 'idle' };
      throw e;
    }
    return this.state;
  }

  #remember(key, day) {
    this.db.prepare('INSERT OR IGNORE INTO imports VALUES (?, ?, ?)').run(key, day, new Date().toISOString());
  }

  #fail(e) {
    this.plan = null;
    this.state = { phase: 'failed', error: ['EIO', 'ENODEV', 'ENOENT'].includes(e.code) ? `Se ha perdido el acceso a la tarjeta o al destino (${e.code})` : e.message };
  }

  async #read(root, targets) {
    const groups = new Map();
    const others = {};
    const walk = async (dir) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (!/^(System Volume Information|\$RECYCLE\.BIN)$/i.test(e.name)) await walk(full); continue; }
        if (!e.isFile()) continue;
        const ext = path.extname(e.name);
        if (!PHOTO.test(e.name)) { const k = ext.slice(1).toUpperCase() || 'sin extensión'; others[k] = (others[k] ?? 0) + 1; continue; }
        const stem = full.slice(0, -ext.length);
        groups.set(stem, [...(groups.get(stem) ?? []), { source: full, ext }]);
      }
    };
    await walk(root);
    this.state.total = groups.size;

    const list = [...groups].sort(([a], [b]) => (a < b ? -1 : 1));
    let next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < list.length && !this.cancelled) {
        const i = next++;
        const [stem, files] = list[i];
        for (const f of files) Object.assign(f, await stat(f.source).then((s) => ({ size: s.size, mtime: s.mtime })));
        const lead = files.find((f) => /raf$/i.test(f.ext)) ?? files[0];
        let taken = null;
        try { taken = (await this.exiftool.readRaw(lead.source, { readArgs: ['-G1', '-fast', '-DateTimeOriginal'] }))['ExifIFD:DateTimeOriginal']; } catch { /* sin EXIF: fecha del fichero */ }
        const m = String(taken ?? '').match(/^(\d{4}):(0[1-9]|1[0-2]):([0-2]\d|3[01]) /);
        const d = lead.mtime;
        const day = m ? m.slice(1, 4).join('-') : [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
        for (const f of files) f.key = `${path.basename(f.source).toUpperCase()}|${f.size}|${m ? taken : day}`;
        list[i] = [stem, files, day];
        this.state.done++;
      }
    }));
    if (this.cancelled) { this.state = { phase: 'idle' }; return; }

    const seen = this.db.prepare('SELECT 1 FROM imports WHERE key = ?');
    const taken = new Map(); // ruta relativa -> clave, para dos fotos distintas con el mismo nombre
    const photos = [];
    for (const [stem, files, day] of list) {
      const photo = { day, files: files.filter((f) => !seen.get(f.key)) };
      if (photo.files.length) await this.#place(photo, path.basename(stem), targets, taken);
      photos.push(photo);
    }
    const days = new Map();
    for (const p of photos) {
      const d = days.get(p.day) ?? { day: p.day, fresh: 0, known: 0, bytes: 0 };
      if (p.files.length) { d.fresh++; d.bytes += p.files.reduce((n, f) => n + f.size * f.missing.length, 0); } else d.known++;
      days.set(p.day, d);
    }
    for (const d of days.values()) {
      // La carpeta ya estaba y no la creó este importador: lo que falta quizá se borró a propósito.
      d.doubtful = d.fresh > 0 && !this.db.prepare('SELECT 1 FROM imports WHERE day = ? LIMIT 1').get(d.day) && (await exists(path.join(targets[0], d.day.slice(0, 4), d.day)));
    }
    this.plan = { targets, photos: photos.filter((p) => p.files.length) };
    this.state = { phase: 'ready', days: [...days.values()].sort((a, b) => (a.day < b.day ? 1 : -1)), others };
  }

  /** Decide el nombre final. RAF y JPEG de una foto comparten sufijo si hay que evitar un choque. */
  async #place(photo, stem, targets, taken) {
    const folder = path.join(photo.day.slice(0, 4), photo.day);
    for (let n = 1; ; n++) {
      const name = n === 1 ? stem : `${stem}_${n}`;
      let clash = false;
      for (const f of photo.files) {
        f.relative = path.join(folder, name + f.ext);
        f.missing = [];
        const id = f.relative.toLowerCase(); // Windows no distingue mayúsculas
        if (taken.has(id)) clash = true;
        for (const t of targets) {
          const size = await sizeOf(path.join(t, f.relative));
          if (size === null) f.missing.push(t);
          else if (size !== f.size) clash = true;
        }
      }
      if (clash) continue;
      for (const f of photo.files) taken.set(f.relative.toLowerCase(), f.key);
      // Lo que ya está en su sitio también cuenta como importado, por si se borra más adelante.
      for (const f of photo.files) if (!f.missing.length) this.#remember(f.key, photo.day);
      photo.files = photo.files.filter((f) => f.missing.length);
      return;
    }
  }

  async start(days) {
    if (this.state.phase !== 'ready' || !this.plan) throw new Error('Lee primero la tarjeta');
    if (!Array.isArray(days)) throw new Error('Datos no válidos');
    const photos = this.plan.photos.filter((p) => days.includes(p.day));
    const files = photos.flatMap((p) => p.files.map((f) => ({ ...f, day: p.day })));
    if (!files.length) throw new Error('No hay nada que importar en esos días');
    const { targets } = this.plan;
    this.plan = null;
    this.cancelled = false;
    this.state = { phase: 'copying', photos: photos.length, done: 0, total: files.length, bytes: 0, totalBytes: files.reduce((n, f) => n + f.size * f.missing.length, 0), errors: [] };
    this.job = this.#copyAll(files, targets).catch((e) => this.#fail(e));
    return this.state;
  }

  async #copyAll(files, targets) {
    for (const t of targets) {
      const need = files.filter((f) => f.missing.includes(t)).reduce((n, f) => n + f.size, 0);
      const disk = await statfs(t);
      if (disk.bavail * disk.bsize < need * 1.02) throw new Error(`No hay espacio suficiente en ${t}`);
    }
    const s = this.state;
    let copied = 0, fails = 0;
    for (const f of files) {
      if (this.cancelled || fails >= MAX_FAILS) break;
      try {
        for (const t of f.missing) await this.#copy(f, path.join(t, f.relative));
        this.#remember(f.key, f.day);
        copied++; fails = 0;
      } catch (e) {
        if (this.cancelled) break;
        s.errors.push(`${path.basename(f.source)}: ${e.message}`);
        fails++;
      }
      s.done++;
    }
    this.state = { phase: 'done', copied, pending: files.length - copied, errors: s.errors, cancelled: this.cancelled, aborted: fails >= MAX_FAILS };
  }

  /** Copia a un temporal, relee lo escrito y solo entonces le da su nombre definitivo. */
  async #copy(f, target) {
    await mkdir(path.dirname(target), { recursive: true });
    const part = path.join(path.dirname(target), `.${path.basename(target)}.fujipart`);
    try {
      const hash = createHash('sha256');
      const out = await open(part, 'w');
      try {
        for await (const chunk of createReadStream(f.source, { highWaterMark: 1 << 20 })) {
          if (this.cancelled) throw new Error('Cancelado');
          hash.update(chunk);
          await out.writeFile(chunk);
          this.state.bytes += chunk.length;
        }
        await out.sync();
      } finally { await out.close(); }
      if ((await this.hashFile(part)) !== hash.digest('hex')) throw new Error('la copia no coincide con el original');
      await utimes(part, f.mtime, f.mtime);
      if (await exists(target)) throw new Error('ha aparecido otro fichero con ese nombre');
      await rename(part, target);
    } catch (e) {
      await unlink(part).catch(() => {});
      throw e;
    }
  }

  async hashFile(file) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk);
    return hash.digest('hex');
  }

  cancel() { if (this.busy) this.cancelled = true; return this.state; }

  async close() { this.cancel(); await this.job; }
}
