// Álbumes y etiquetas. Solo viven en la base de datos: los archivos no se mueven ni se tocan.
const RULE = { recipe: 'string', tag: 'string', sim: 'string', lens: 'string', iso: 'string', rating: 'string', warn: 'boolean', from: 'string', to: 'string', text: 'string' };

function text(value, what) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Escribe ${what}`);
  return value.trim().replace(/\s+/g, ' ').slice(0, 80);
}
function cleanRule(rule) {
  const out = Object.fromEntries(Object.entries(rule).filter(([k, v]) => Object.hasOwn(RULE, k) && typeof v === RULE[k] && v && String(v).length <= 200));
  if (!Object.keys(out).length) throw new Error('El filtro está vacío');
  return out;
}

export class Collection {
  constructor(db) {
    this.db = db;
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS albums (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, rule TEXT);
      CREATE TABLE IF NOT EXISTS album_photos (
        album INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
        photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE, PRIMARY KEY (album, photo));
      CREATE TABLE IF NOT EXISTS photo_tags (
        photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE,
        tag TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY (photo, tag));`);
  }

  albums() {
    return this.db.prepare('SELECT * FROM albums ORDER BY name').all().map((a) => ({ id: a.id, name: a.name, rule: a.rule && JSON.parse(a.rule) }));
  }

  /** Mapas foto -> álbumes y foto -> etiquetas. */
  membership() {
    const group = (sql) => Map.groupBy(this.db.prepare(sql).all(), (r) => r.photo);
    return { albums: group('SELECT photo, album AS v FROM album_photos'), tags: group('SELECT photo, tag AS v FROM photo_tags ORDER BY tag') };
  }

  saveAlbum({ id, name, rule }) {
    const clean = text(name, 'un nombre para el álbum');
    const twin = this.db.prepare('SELECT id FROM albums WHERE name = ?').get(clean);
    if (twin && twin.id !== id) throw new Error(`Ya existe un álbum llamado ${clean}`);
    if (id === undefined) return { id: Number(this.db.prepare('INSERT INTO albums (name, rule) VALUES (?, ?)').run(clean, rule ? JSON.stringify(cleanRule(rule)) : null).lastInsertRowid) };
    if (!Number.isInteger(id) || !this.db.prepare('UPDATE albums SET name = ? WHERE id = ?').run(clean, id).changes) throw new Error('Álbum desconocido');
    return { id };
  }

  deleteAlbum(id) {
    if (!Number.isInteger(id) || !this.db.prepare('DELETE FROM albums WHERE id = ?').run(id).changes) throw new Error('Álbum desconocido');
    return { ok: true };
  }

  setAlbum({ id, photos, add }) {
    const album = Number.isInteger(id) && this.db.prepare('SELECT rule FROM albums WHERE id = ?').get(id);
    if (!album) throw new Error('Álbum desconocido');
    if (album.rule) throw new Error('Un álbum automático se rellena solo');
    return this.#each(photos, add ? 'INSERT OR IGNORE INTO album_photos (photo, album) VALUES (?, ?)' : 'DELETE FROM album_photos WHERE photo = ? AND album = ?', id);
  }

  setTag({ photos, tag, add }) {
    let clean = text(tag, 'una etiqueta');
    clean = this.db.prepare('SELECT tag FROM photo_tags WHERE tag = ? LIMIT 1').get(clean)?.tag ?? clean; // «playa» y «Playa» son la misma
    return this.#each(photos, add ? 'INSERT OR IGNORE INTO photo_tags (photo, tag) VALUES (?, ?)' : 'DELETE FROM photo_tags WHERE photo = ? AND tag = ?', clean);
  }

  #each(photos, sql, value) {
    if (!Array.isArray(photos) || !photos.length || photos.some((p) => typeof p !== 'string')) throw new Error('Elige alguna foto');
    const run = this.db.prepare(sql);
    let changed = 0;
    this.db.exec('BEGIN');
    try { for (const p of photos) changed += Number(run.run(p, value).changes); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return { changed };
  }
}
