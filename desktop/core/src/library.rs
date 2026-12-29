use crate::{collection, develop::{self, Edit}, error::{Error, Result, err}, exif, paths, recipe::{self, Recipe}, xmp};
use rayon::prelude::*;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha1::{Digest, Sha1};
use std::{collections::{HashMap, HashSet}, fs, path::{Path, PathBuf}, sync::{Arc, Mutex, MutexGuard}, time::UNIX_EPOCH};

pub fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
fn sha(s: &str, n: usize) -> String { hex(&Sha1::digest(s.as_bytes()))[..n].to_owned() }
fn photo_id(stem: &str) -> String { sha(stem, 20) }
fn edit_tag(e: Option<&str>) -> String { e.map_or(String::new(), |e| format!("-e{}", sha(e, 10))) }
fn mtime_ms(m: &fs::Metadata) -> f64 { m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0., |d| d.as_secs_f64() * 1000.) }
/// Escribe en un temporal y lo renombra, para no dejar nunca un fichero a medias.
pub fn write_atomic(target: &Path, data: &[u8]) -> Result<()> {
    let tmp = target.with_file_name(format!("{}.tmp", target.file_name().unwrap_or_default().to_string_lossy()));
    fs::write(&tmp, data).and_then(|_| fs::rename(&tmp, target)).inspect_err(|_| { let _ = fs::remove_file(&tmp); })?;
    Ok(())
}

struct Found { stem: String, file: String, raf: Option<String>, jpg: Option<String>, xmp: Option<PathBuf> }
/// Agrupa RAF + JPEG + XMP con el mismo nombre en una sola foto.
fn find_photos(dir: &Path, out: &mut Vec<Found>) -> Result<()> {
    let mut groups: HashMap<String, [Option<String>; 3]> = HashMap::new();
    for e in fs::read_dir(dir)? {
        let (e, p) = { let e = e?; let p = e.path(); (e, p) };
        if e.file_name().to_string_lossy().starts_with('.') { continue; }
        let t = e.file_type()?;
        if t.is_dir() { find_photos(&p, out)?; continue; }
        let kind = match p.extension().map(|x| x.to_string_lossy().to_lowercase()).as_deref() { Some("raf") => 0, Some("jpg" | "jpeg") => 1, Some("xmp") => 2, _ => continue };
        if t.is_file() { groups.entry(paths::show(&p.with_extension(""))).or_default()[kind] = Some(paths::show(&p)); }
    }
    for (stem, [raf, jpg, xmp]) in groups {
        if let Some(file) = raf.clone().or_else(|| jpg.clone()) { out.push(Found { stem, file, raf, jpg, xmp: xmp.map(PathBuf::from) }); }
    }
    Ok(())
}

#[derive(Default, Clone)]
pub struct Scan { pub running: bool, pub total: usize, pub done: usize, pub errors: Vec<String>, pub root: Option<PathBuf> }
struct Row { id: String, stem: String, raf: bool, jpg: bool, size: i64, mtime: f64, taken: Option<String>, camera: Option<String>, lens: Option<String>, iso: Option<i64>,
    aperture: Option<f64>, shutter: Option<String>, focal: Option<f64>, warnings: String, recipe: Option<String>, signature: Option<String>, rating: Option<i64>, exported: Option<i64> }

pub struct Library { pub db: Mutex<Connection>, cache: PathBuf, pub scan: Mutex<Scan>, rendering: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>> }

impl Library {
    pub fn open(data: &Path) -> Result<Self> {
        let cache = data.join("previews");
        fs::create_dir_all(&cache)?;
        let db = Connection::open(data.join("library.db"))?;
        db.execute_batch(&format!("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;
          CREATE TABLE IF NOT EXISTS photos (
            id TEXT PRIMARY KEY, stem TEXT UNIQUE, file TEXT, raf TEXT, jpg TEXT, size INTEGER, mtime REAL,
            taken TEXT, camera TEXT, lens TEXT, iso INTEGER, aperture REAL, shutter TEXT, focal REAL,
            warnings TEXT, recipe TEXT, signature TEXT, rating INTEGER, exported INTEGER, missing INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE IF NOT EXISTS recipes (signature TEXT PRIMARY KEY, name TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS slots (slot INTEGER PRIMARY KEY CHECK (slot BETWEEN 1 AND 7), signature TEXT NOT NULL UNIQUE);
          {}
          CREATE TABLE IF NOT EXISTS edits (photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE, settings TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS imports (key TEXT PRIMARY KEY, day TEXT NOT NULL, imported_at TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);", collection::SCHEMA))?;
        // Bibliotecas de las primeras versiones, sin esta columna.
        if !db.prepare("SELECT 1 FROM pragma_table_info('photos') WHERE name = 'missing'")?.exists([])? { db.execute_batch("ALTER TABLE photos ADD COLUMN missing INTEGER NOT NULL DEFAULT 0")?; }
        if cfg!(windows) { convert_wsl_paths(&db)?; }
        Ok(Self { db: Mutex::new(db), cache, scan: Mutex::default(), rendering: Mutex::default() })
    }
    pub fn db(&self) -> MutexGuard<'_, Connection> { self.db.lock().unwrap_or_else(|e| e.into_inner()) }
    pub fn scan_state(&self) -> MutexGuard<'_, Scan> { self.scan.lock().unwrap_or_else(|e| e.into_inner()) }
    pub fn status(&self) -> Value { let s = self.scan_state(); json!({ "running": s.running, "total": s.total, "done": s.done, "errors": s.errors, "root": s.root.as_deref().map(paths::show) }) }

    pub fn start_scan(self: &Arc<Self>, input: &str) -> Result<Value> {
        let root = paths::root(input);
        if !root.is_absolute() { return err("Escribe la ruta completa de la carpeta"); }
        if !root.metadata()?.is_dir() { return err("No es una carpeta"); }
        {
            let mut s = self.scan_state();
            if s.running {
                if s.root.as_ref() == Some(&root) { return Ok(json!({ "root": paths::show(&root) })); }
                return err("Ya se está leyendo otra carpeta. Espera a que termine");
            }
            *s = Scan { running: true, root: Some(root.clone()), ..Scan::default() };
        }
        let (me, r) = (self.clone(), root.clone());
        std::thread::spawn(move || {
            struct Done(Arc<Library>);
            impl Drop for Done { fn drop(&mut self) { self.0.scan_state().running = false; } }
            let _done = Done(me.clone());
            if let Err(e) = me.run_scan(&r) { me.scan_state().errors.push(e.message); }
        });
        Ok(json!({ "root": paths::show(&root) }))
    }

    fn run_scan(&self, root: &Path) -> Result<()> {
        let mut found = Vec::new();
        find_photos(root, &mut found)?;
        self.scan_state().total = found.len();
        type Known = (String, i64, f64, Option<String>, Option<String>);
        let old: HashMap<String, Known> = {
            let db = self.db();
            let mut q = db.prepare("SELECT stem, size, mtime, file, jpg FROM photos")?;
            q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.map(|r| r.map(|t: Known| (t.0.clone(), t))).collect::<std::result::Result<_, _>>()?
        };
        found.par_iter().for_each(|p| {
            let one = || -> Result<()> {
                let m = fs::metadata(&p.file)?;
                let (size, time) = (m.len() as i64, mtime_ms(&m));
                // Windows y WSL dan la misma fecha con distinta precisión.
                let same = old.get(&p.stem).is_some_and(|o| o.1 == size && (o.2 - time).abs() < 2. && o.3.as_deref() == Some(&p.file) && o.4 == p.jpg);
                if !same { self.index(p, size, time)?; }
                if let Some(r) = p.xmp.as_ref().and_then(|x| xmp::read_rating(x)) {
                    // Solo adopta la puntuación externa si aquí no se ha puesto ninguna.
                    self.db().execute("UPDATE photos SET rating = ?1, exported = ?1 WHERE stem = ?2 AND rating IS NULL", params![r, p.stem])?;
                }
                Ok(())
            };
            let r = one();
            let mut s = self.scan_state();
            if let Err(e) = r { s.errors.push(format!("{}: {e}", Path::new(&p.file).file_name().unwrap_or_default().to_string_lossy())); }
            s.done += 1;
        });
        // De lo que ya no está en disco, olvida solo lo que no tiene nada anotado; lo demás se oculta por si reaparece.
        let alive: HashSet<&str> = found.iter().map(|p| p.stem.as_str()).collect();
        let mut db = self.db();
        let tx = db.transaction()?;
        for stem in under(&tx, root, "stem", true, |r| r.get::<_, String>(0))? {
            let gone = !alive.contains(stem.as_str());
            if gone && tx.execute("DELETE FROM photos WHERE stem = ? AND rating IS NULL AND id NOT IN (SELECT photo FROM album_photos) AND id NOT IN (SELECT photo FROM photo_tags) AND id NOT IN (SELECT photo FROM edits)", [&stem])? > 0 { continue; }
            tx.execute("UPDATE photos SET missing = ?1 WHERE stem = ?2 AND missing <> ?1", params![gone as i64, stem])?;
        }
        tx.commit()?;
        Ok(())
    }

    fn index(&self, p: &Found, size: i64, mtime: f64) -> Result<()> {
        let t = exif::read_tags(Path::new(&p.file))?;
        let recipe = t.maker.as_ref().and_then(recipe::from_maker);
        let flag = |tag: u16| t.maker.as_ref().and_then(|m| m.get(&tag)).is_some_and(|v| v.first() == Some(&1));
        let warnings: Vec<&str> = [(0x1300, "Velocidad lenta: posible trepidación"), (0x1301, "Posible desenfoque")].into_iter().filter(|(k, _)| flag(*k)).map(|(_, m)| m).collect();
        let db = self.db();
        relink(&db, &p.stem, size, t.taken.as_deref())?;
        db.prepare_cached("INSERT INTO photos (id, stem, file, raf, jpg, size, mtime, taken, camera, lens, iso, aperture, shutter, focal, warnings, recipe, signature)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(stem) DO UPDATE SET file=excluded.file, raf=excluded.raf, jpg=excluded.jpg, size=excluded.size, mtime=excluded.mtime,
            taken=excluded.taken, camera=excluded.camera, lens=excluded.lens, iso=excluded.iso, aperture=excluded.aperture,
            shutter=excluded.shutter, focal=excluded.focal, warnings=excluded.warnings, recipe=excluded.recipe, signature=excluded.signature")?
            .execute(params![photo_id(&p.stem), p.stem, p.file, p.raf, p.jpg, size, mtime, t.taken, t.camera, t.lens, t.iso, t.aperture, t.shutter, t.focal,
                json!(warnings).to_string(), recipe.as_ref().map(|r| Value::Object(r.clone()).to_string()), recipe.as_ref().map(recipe::signature)])?;
        Ok(())
    }

    /// Fotos bajo root (None si aún no hay carpeta) y todas las recetas: las vistas ahí y las que tienen nombre.
    pub fn list(&self, root: Option<&Path>) -> Result<Value> {
        let db = self.db();
        let names = pairs(&db, "SELECT signature, name FROM recipes")?;
        let totals: HashSet<String> = column(&db, "SELECT DISTINCT signature FROM photos WHERE signature IS NOT NULL")?.into_iter().collect();
        let slots = slot_list(&db)?;
        let mut chosen: HashSet<String> = names.iter().map(|(s, _)| s.clone()).collect();
        chosen.extend(slots.iter().map(|s| s.signature.clone()));
        let rows = match root { None => Vec::new(), Some(r) => under(&db, r, "id, stem, raf IS NOT NULL, jpg IS NOT NULL, size, mtime, taken, camera, lens, iso, aperture, shutter, focal, warnings, recipe, signature, rating, exported", false, |r| Ok(Row {
            id: r.get(0)?, stem: r.get(1)?, raf: r.get(2)?, jpg: r.get(3)?, size: r.get(4)?, mtime: r.get(5)?, taken: r.get(6)?, camera: r.get(7)?, lens: r.get(8)?, iso: r.get(9)?,
            aperture: r.get(10)?, shutter: r.get(11)?, focal: r.get(12)?, warnings: r.get(13)?, recipe: r.get(14)?, signature: r.get(15)?, rating: r.get(16)?, exported: r.get(17)? }))? };
        let mut albums: HashMap<String, Vec<i64>> = HashMap::new();
        for r in db.prepare("SELECT photo, album FROM album_photos")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))? { let (p, a): (String, i64) = r?; albums.entry(p).or_default().push(a); }
        let mut tags: HashMap<String, Vec<String>> = HashMap::new();
        for (p, t) in pairs(&db, "SELECT photo, tag FROM photo_tags ORDER BY tag")? { tags.entry(p).or_default().push(t); }
        let edits: HashMap<String, String> = pairs(&db, "SELECT photo, settings FROM edits")?.into_iter().collect();
        let collections = collection::albums(&db)?;
        drop(db);

        struct Group { id: String, sig: String, name: String, named: bool, settings: Recipe, count: usize, manual: bool }
        let by_name: HashMap<&str, &str> = names.iter().map(|(s, n)| (s.as_str(), n.as_str())).collect();
        let known: HashSet<String> = chosen.iter().cloned().chain(rows.iter().filter_map(|r| r.signature.clone())).collect();
        let (mut groups, mut at): (Vec<Group>, HashMap<String, usize>) = Default::default();
        let mut group = |groups: &mut Vec<Group>, sig: &str| -> Result<usize> {
            if let Some(i) = at.get(sig) { return Ok(*i); }
            let settings = recipe::from_signature(sig)?;
            groups.push(Group { id: sha(sig, 12), sig: sig.into(), name: by_name.get(sig).map_or_else(|| recipe::default_name(&settings), |n| (*n).into()),
                named: by_name.contains_key(sig), settings, count: 0, manual: !totals.contains(sig) });
            at.insert(sig.into(), groups.len() - 1);
            Ok(groups.len() - 1)
        };
        for (sig, _) in &names { group(&mut groups, sig)?; }
        let mut photos = Vec::with_capacity(rows.len());
        for p in rows {
            let own: Option<Recipe> = p.recipe.as_deref().and_then(|r| serde_json::from_str(r).ok());
            let sig = match (&own, p.signature) { (Some(_), Some(s)) if chosen.contains(&s) => Some(s), (Some(o), _) => Some(recipe::intended_signature(o, p.iso, &known)), _ => None };
            let g = match &sig { Some(s) => { let i = group(&mut groups, s)?; groups[i].count += 1; Some(&groups[i]) } None => None };
            let reduced = own.as_ref().filter(|o| sig.as_ref().is_some_and(|s| *s != recipe::signature(o))).and_then(|o| o.get("dynamicRange").cloned());
            let (stem, edit) = (Path::new(&p.stem), edits.get(&p.id));
            let folder = root.and_then(|r| stem.parent()?.strip_prefix(r).ok()).map(|f| paths::show(f).replace('\\', "/")).unwrap_or_default();
            let formats: Vec<&str> = [(p.raf, "RAF"), (p.jpg, "JPG")].into_iter().filter(|f| f.0).map(|f| f.1).collect();
            photos.push(json!({
                "id": p.id, "name": stem.file_name().unwrap_or_default().to_string_lossy(), "folder": folder,
                "version": format!("{}-{}{}", p.size, p.mtime.round() as i64, edit_tag(edit.map(String::as_str))), "formats": formats,
                "taken": p.taken, "camera": p.camera, "lens": p.lens, "iso": p.iso, "aperture": p.aperture.map(recipe::num), "shutter": p.shutter, "focal": p.focal.map(recipe::num),
                "warnings": serde_json::from_str::<Value>(&p.warnings).unwrap_or_else(|_| json!([])), "recipe": g.map(|g| &g.id),
                "edit": edit.and_then(|e| serde_json::from_str::<Value>(e).ok()), "albums": albums.remove(&p.id).unwrap_or_default(), "tags": tags.remove(&p.id).unwrap_or_default(),
                "reducedRange": reduced, "rating": p.rating.unwrap_or(0), "pending": p.raf && p.rating.is_some() && p.rating != p.exported,
            }));
        }
        groups.sort_by_key(|g| std::cmp::Reverse(g.count));
        // Dos recetas sin nombre pueden coincidir en simulación y WB: aclara la diferencia.
        let mut first: HashMap<String, Recipe> = HashMap::new();
        for g in groups.iter_mut().filter(|g| !g.named) {
            if let Some(base) = first.get(&g.name) { g.name = format!("{} ({})", g.name, recipe::difference(&g.settings, base)); } else { first.insert(g.name.clone(), g.settings.clone()); }
        }
        let recipes: Vec<Value> = groups.into_iter().map(|g| json!({ "id": g.id, "signature": g.sig, "name": g.name, "named": g.named, "settings": g.settings, "count": g.count, "manual": g.manual })).collect();
        Ok(json!({ "root": root.map(paths::show), "photos": photos, "recipes": recipes, "slots": slots.iter().map(Slot::json).collect::<Vec<_>>(), "albums": collections }))
    }

    pub fn rate(&self, b: &Value) -> Result<Value> {
        let rating = b["rating"].as_i64().filter(|r| (-1..=5).contains(r)).ok_or_else(|| Error::new("Puntuación no válida"))?;
        if self.db().execute("UPDATE photos SET rating = ? WHERE id = ?", params![rating, b["id"].as_str()])? == 0 { return err("Foto desconocida"); }
        Ok(json!({ "ok": true }))
    }

    /// Crea una receta escrita a mano o, con replaces, modifica una que aún no tiene fotos.
    pub fn save_recipe(&self, name: &Value, settings: &Value, replaces: Option<&str>) -> Result<Value> {
        let name = name.as_str().filter(|n| !n.trim().is_empty()).ok_or_else(|| Error::new("Ponle un nombre a la receta"))?;
        let sig = recipe::signature(&recipe::build(settings)?);
        let replaces_other = replaces.filter(|r| *r != sig);
        let mut db = self.db();
        let existing: Option<String> = db.query_row("SELECT name FROM recipes WHERE signature = ?", [&sig], |r| r.get(0)).optional()?;
        if let Some(n) = existing && replaces != Some(&sig) { return err(format!("Ya tienes una receta con estos ajustes: {n}")); }
        if let Some(old) = replaces_other && has_photos(&db, old)? { return err("Esa receta ya tiene fotos: guárdala como nueva"); }
        let tx = db.transaction()?;
        if let Some(old) = replaces_other {
            tx.execute("UPDATE OR IGNORE slots SET signature = ? WHERE signature = ?", [&sig, old])?;
            tx.execute("DELETE FROM slots WHERE signature = ?", [old])?;
            tx.execute("DELETE FROM recipes WHERE signature = ?", [old])?;
        }
        name_recipe(&tx, &sig, name)?;
        tx.commit()?;
        Ok(json!({ "signature": sig }))
    }
    pub fn name_recipe(&self, b: &Value) -> Result<Value> {
        let (Some(sig), Some(name)) = (b["signature"].as_str(), b["name"].as_str()) else { return err("Datos no válidos") };
        recipe::from_signature(sig)?;
        name_recipe(&self.db(), sig, name)?;
        Ok(json!({ "ok": true }))
    }
    pub fn slots(&self) -> Result<Value> { slots_json(&self.db()) }
    pub fn set_slot(&self, b: &Value) -> Result<Value> {
        let slot = b["slot"].as_i64().filter(|s| (1..=7).contains(s)).ok_or_else(|| Error::new("Posición no válida"))?;
        let mut db = self.db();
        set_slot(&mut db, slot, b["signature"].as_str())?;
        slots_json(&db)
    }
    /// Rellena los huecos con las recetas más usadas, saltando las casi iguales a otra ya puesta.
    pub fn fill_slots(&self, root: &Path) -> Result<Value> {
        let list = self.list(Some(root))?;
        let mut db = self.db();
        let mut placed: Vec<Recipe> = Vec::new();
        let mut free: Vec<i64> = (1..=7).rev().collect();
        for s in slot_list(&db)? { free.retain(|n| *n != s.slot); placed.push(s.settings); }
        for r in list["recipes"].as_array().into_iter().flatten().filter(|r| r["count"] != 0) {
            let Some(settings) = r["settings"].as_object() else { continue };
            if placed.iter().any(|p| p == settings || recipe::almost_equal(p, settings)) { continue; }
            let Some(slot) = free.pop() else { break };
            set_slot(&mut db, slot, r["signature"].as_str())?;
            placed.push(settings.clone());
        }
        slots_json(&db)
    }

    /// Escribe puntuaciones pendientes en NOMBRE.xmp junto al RAF. El RAF no se toca.
    pub fn export_xmp(&self, root: &Path) -> Result<Value> {
        let rows = under(&self.db(), root, "id, stem, rating, exported, raf", false, |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<i64>>(2)?, r.get::<_, Option<i64>>(3)?, r.get::<_, Option<String>>(4)?)))?;
        let (mut written, mut errors) = (0, Vec::new());
        for (id, stem, rating, exported, raf) in rows {
            let Some(rating) = rating.filter(|r| raf.is_some() && Some(*r) != exported) else { continue };
            let file = PathBuf::from(format!("{stem}.xmp"));
            let one = || -> Result<bool> {
                let write = rating != 0 || file.exists();
                if write { xmp::write_rating(&file, rating)?; }
                self.db().execute("UPDATE photos SET exported = ? WHERE id = ?", params![rating, id])?;
                Ok(write)
            };
            match one() { Ok(w) => written += w as i64, Err(e) => errors.push(format!("{}: {e}", file.file_name().unwrap_or_default().to_string_lossy())) }
        }
        Ok(json!({ "written": written, "errors": errors }))
    }

    fn edit_of(&self, id: &str) -> Result<Option<String>> { Ok(self.db().query_row("SELECT settings FROM edits WHERE photo = ?", [id], |r| r.get(0)).optional()?) }
    /// Guarda el retoque de una foto (null lo quita). El original no cambia: son solo ajustes.
    pub fn save_edit(&self, id: &str, input: &Value) -> Result<Value> {
        self.file(id)?;
        let edit = develop::clean(input)?;
        let text = edit.as_ref().map(|e| Value::Object(e.clone()).to_string());
        match &text {
            Some(t) => self.db().execute("INSERT INTO edits VALUES (?, ?) ON CONFLICT DO UPDATE SET settings = excluded.settings", [id, t])?,
            None => self.db().execute("DELETE FROM edits WHERE photo = ?", [id])?,
        };
        // Las vistas de retoques anteriores ya no sirven.
        let keep = edit_tag(text.as_deref());
        for f in fs::read_dir(&self.cache)?.flatten() {
            let n = f.file_name().to_string_lossy().into_owned();
            if n.starts_with(&format!("{id}-")) && n.contains("-e") && (keep.is_empty() || !n.contains(&format!("{keep}-"))) { let _ = fs::remove_file(f.path()); }
        }
        Ok(json!({ "edit": edit }))
    }
    /// Aplica la luz y el color de un retoque a varias fotos, respetando el encuadre de cada una.
    pub fn paste_tone(&self, b: &Value) -> Result<Value> {
        let photos = b["photos"].as_array().filter(|p| !p.is_empty()).ok_or_else(|| Error::new("Elige alguna foto"))?;
        let tone = develop::clean(&b["edit"])?.unwrap_or_default();
        for p in photos {
            let id = p.as_str().unwrap_or("");
            let own: Edit = self.edit_of(id)?.and_then(|e| serde_json::from_str(&e).ok()).unwrap_or_default();
            let mixed: Edit = own.into_iter().filter(|(k, _)| !develop::is_tone(k)).chain(tone.clone().into_iter().filter(|(k, _)| develop::is_tone(k))).collect();
            self.save_edit(id, &Value::Object(mixed))?;
        }
        Ok(json!({ "changed": photos.len() }))
    }
    pub fn file(&self, id: &str) -> Result<PathBuf> {
        self.db().query_row("SELECT file FROM photos WHERE id = ?", [id], |r| r.get::<_, String>(0)).optional()?.map(PathBuf::from).ok_or_else(|| Error::new("Foto desconocida"))
    }

    /// Exporta un JPEG con el retoque aplicado y los datos de la toma. Si el nombre existe, añade _2, _3…
    pub fn export_photo(&self, b: &Value) -> Result<Value> {
        let id = b["id"].as_str().unwrap_or("");
        let file = self.file(id)?;
        let quality = b.get("quality").map_or(Some(92), Value::as_i64).filter(|q| (50..=100).contains(q)).ok_or_else(|| Error::new("Calidad no válida"))? as u8;
        let max = match b.get("maxSize") { None | Some(Value::Null) => usize::MAX, Some(v) => v.as_u64().filter(|m| (200..=20000).contains(m)).ok_or_else(|| Error::new("Tamaño no válido"))? as usize };
        let dest = b["dest"].as_str().filter(|d| !d.trim().is_empty()).ok_or_else(|| Error::new("Indica la carpeta de exportación"))?;
        let wanted = paths::root(dest);
        let mut folder = paths::require_folder(&wanted.parent().map(paths::show).unwrap_or_default(), "la carpeta que contendrá la exportación")?;
        folder.push(wanted.file_name().ok_or_else(|| Error::new("Indica la carpeta de exportación"))?);
        if let Some(root) = b["root"].as_str() && lower(&folder).starts_with(lower(&dunce::canonicalize(paths::root(root))?)) {
            return err("Exporta fuera de la carpeta de tu colección: si no, las copias aparecerían como fotos nuevas");
        }
        fs::create_dir_all(&folder)?;
        let jpeg = exif::read_jpeg(&file)?;
        let edit: Option<Edit> = self.edit_of(id)?.and_then(|e| serde_json::from_str(&e).ok());
        let img = develop::develop(&jpeg, edit.as_ref(), max)?;
        let data = img.jpeg(quality, true, exif::exif_for_export(&jpeg, img.w as u32, img.h as u32).as_deref())?;
        let stem = file.file_stem().unwrap_or_default().to_string_lossy();
        for n in 1.. {
            let name = if n == 1 { format!("{stem}.jpg") } else { format!("{stem}_{n}.jpg") };
            let target = folder.join(&name);
            // create_new: nunca pisa un fichero existente.
            match fs::File::options().write(true).create_new(true).open(&target) {
                Ok(mut f) => { std::io::Write::write_all(&mut f, &data).inspect_err(|_| { let _ = fs::remove_file(&target); })?; return Ok(json!({ "name": name, "width": img.w, "height": img.h })); }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.into()),
            }
        }
        unreachable!()
    }

    /// Miniatura o vista grande, generada una vez y guardada en la caché propia.
    pub fn preview(&self, id: &str, kind: &str) -> Result<Option<Vec<u8>>> {
        let max = match kind { "thumb" => 480, "large" | "base" => 2400, _ => return Ok(None) };
        let row = self.db().query_row("SELECT p.file, p.size, p.mtime, e.settings FROM photos p LEFT JOIN edits e ON e.photo = p.id WHERE p.id = ?", [id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, f64>(2)?, r.get::<_, Option<String>>(3)?))).optional()?;
        let Some((file, size, mtime, settings)) = row else { return Ok(None) };
        let settings = settings.filter(|_| kind != "base");
        let out = self.cache.join(format!("{id}-{size}-{}{}-{kind}.jpg", mtime.round() as i64, edit_tag(settings.as_deref())));
        if let Ok(d) = fs::read(&out) { return Ok(Some(d)); }
        // Si dos peticiones quieren la misma vista, la segunda espera a la primera.
        let lock = self.rendering.lock().unwrap_or_else(|e| e.into_inner()).entry(out.clone()).or_default().clone();
        let result = (|| {
            let _one = lock.lock().unwrap_or_else(|e| e.into_inner());
            if let Ok(d) = fs::read(&out) { return Ok(d); }
            let edit: Option<Edit> = settings.and_then(|s| serde_json::from_str(&s).ok());
            let data = develop::develop(&exif::read_jpeg(Path::new(&file))?, edit.as_ref(), max)?.jpeg(if kind == "base" { 92 } else { 82 }, false, None)?;
            write_atomic(&out, &data)?;
            Ok(data)
        })();
        self.rendering.lock().unwrap_or_else(|e| e.into_inner()).remove(&out);
        result.map(Some)
    }
}

/// En Windows las rutas no distinguen mayúsculas.
pub fn lower(p: &Path) -> PathBuf { if cfg!(windows) { PathBuf::from(paths::show(p).to_lowercase()) } else { p.into() } }
fn pairs(db: &Connection, sql: &str) -> Result<Vec<(String, String)>> { Ok(db.prepare(sql)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<_, _>>()?) }
fn column(db: &Connection, sql: &str) -> Result<Vec<String>> { Ok(db.prepare(sql)?.query_map([], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?) }
fn under<T>(db: &Connection, root: &Path, cols: &str, with_missing: bool, f: impl FnMut(&rusqlite::Row) -> rusqlite::Result<T>) -> Result<Vec<T>> {
    let mut prefix = paths::show(root);
    if !prefix.ends_with(std::path::MAIN_SEPARATOR) { prefix.push(std::path::MAIN_SEPARATOR); }
    let mut q = db.prepare(&format!("SELECT {cols} FROM photos WHERE substr(stem, 1, ?1) = ?2 {} ORDER BY taken, stem", if with_missing { "" } else { "AND missing = 0" }))?;
    Ok(q.query_map(params![prefix.chars().count() as i64, prefix], f)?.collect::<std::result::Result<_, _>>()?)
}
/// Si la foto se ha movido de carpeta, traslada su ficha para conservar estrellas, álbumes y etiquetas.
fn relink(db: &Connection, stem: &str, size: i64, taken: Option<&str>) -> Result<()> {
    let Some(taken) = taken else { return Ok(()) };
    if db.prepare_cached("SELECT 1 FROM photos WHERE stem = ?")?.exists([stem])? { return Ok(()); }
    let olds: Vec<(String, String, String)> = db.prepare_cached("SELECT id, stem, file FROM photos WHERE size = ? AND taken = ?")?.query_map(params![size, taken], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<std::result::Result<_, _>>()?;
    for (id, old, file) in olds {
        if Path::new(&old).file_name() == Path::new(stem).file_name() && !Path::new(&file).exists() { db.execute("UPDATE photos SET id = ?, stem = ? WHERE id = ?", [&photo_id(stem), stem, &id])?; return Ok(()); }
    }
    Ok(())
}
/// Una biblioteca hecha con la versión de WSL guarda /mnt/c/…: pasa sus rutas a C:\… sin perder nada de cada foto.
pub fn convert_wsl_paths(db: &Connection) -> Result<usize> {
    let win = |p: &str| -> Option<String> { let r = p.strip_prefix("/mnt/")?; let (d, rest) = r.split_once('/')?; (d.len() == 1).then(|| format!("{}:\\{}", d.to_uppercase(), rest.replace('/', "\\"))) };
    let rows: Vec<(String, String, String, Option<String>, Option<String>)> = db.prepare("SELECT id, stem, file, raf, jpg FROM photos WHERE stem LIKE '/mnt/_/%'")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect::<std::result::Result<_, _>>()?;
    let tx = db.unchecked_transaction()?;
    let mut n = 0;
    for (id, stem, file, raf, jpg) in rows {
        let Some(new) = win(&stem) else { continue };
        n += tx.execute("UPDATE OR IGNORE photos SET id = ?, stem = ?, file = ?, raf = ?, jpg = ? WHERE id = ?", params![photo_id(&new), new, win(&file), raf.as_deref().and_then(win), jpg.as_deref().and_then(win), id])?;
    }
    tx.commit()?;
    Ok(n)
}

fn has_photos(db: &Connection, sig: &str) -> Result<bool> { Ok(db.prepare("SELECT 1 FROM photos WHERE signature = ? LIMIT 1")?.exists([sig])?) }
fn name_recipe(db: &Connection, sig: &str, name: &str) -> Result<()> {
    let name: String = name.trim().chars().take(80).collect();
    if !name.is_empty() { db.execute("INSERT INTO recipes VALUES (?, ?) ON CONFLICT DO UPDATE SET name = excluded.name", [sig, &name])?; return Ok(()); }
    db.execute("DELETE FROM recipes WHERE signature = ?", [sig])?;
    // Sin nombre ni fotos la receta deja de existir, también en C1-C7.
    if !has_photos(db, sig)? { db.execute("DELETE FROM slots WHERE signature = ?", [sig])?; }
    Ok(())
}
pub struct Slot { slot: i64, signature: String, name: String, settings: Recipe, similar: Option<String> }
impl Slot { fn json(&self) -> Value { json!({ "slot": self.slot, "signature": self.signature, "name": self.name, "settings": self.settings, "similar": self.similar }) } }
/// Recetas asignadas a C1-C7. La firma contiene todos los ajustes, así que no dependen de la carpeta abierta.
fn slot_list(db: &Connection) -> Result<Vec<Slot>> {
    let rows: Vec<(i64, String, Option<String>)> = db.prepare("SELECT s.slot, s.signature, r.name FROM slots s LEFT JOIN recipes r USING (signature) ORDER BY s.slot")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<std::result::Result<_, _>>()?;
    let mut out: Vec<Slot> = Vec::new();
    for (slot, signature, name) in rows {
        let settings = recipe::from_signature(&signature)?;
        let similar = out.iter().find(|o| recipe::almost_equal(&settings, &o.settings)).map(|o| format!("Casi igual que C{}: solo cambia {}", o.slot, recipe::difference(&settings, &o.settings)));
        out.push(Slot { slot, signature, name: name.unwrap_or_else(|| recipe::default_name(&settings)), settings, similar });
    }
    Ok(out)
}
fn slots_json(db: &Connection) -> Result<Value> { Ok(slot_list(db)?.iter().map(Slot::json).collect()) }
/// Asigna o vacía (None) una posición. Si la receta ya estaba en otra, se intercambian.
fn set_slot(db: &mut Connection, slot: i64, sig: Option<&str>) -> Result<()> {
    let at: Option<String> = db.query_row("SELECT signature FROM slots WHERE slot = ?", [slot], |r| r.get(0)).optional()?;
    if at.as_deref() == sig { return Ok(()); }
    let from: Option<i64> = match sig { Some(s) => db.query_row("SELECT slot FROM slots WHERE signature = ?", [s], |r| r.get(0)).optional()?, None => None };
    if let Some(s) = sig && from.is_none() && !has_photos(db, s)? && !db.prepare("SELECT 1 FROM recipes WHERE signature = ?")?.exists([s])? { return err("Receta desconocida"); }
    let tx = db.transaction()?;
    tx.execute("DELETE FROM slots WHERE slot IN (?, ?)", [slot, from.unwrap_or(slot)])?;
    if let Some(s) = sig { tx.execute("INSERT INTO slots VALUES (?, ?)", params![slot, s])?; }
    if let (Some(f), Some(a)) = (from, at) { tx.execute("INSERT INTO slots VALUES (?, ?)", params![f, a])?; }
    tx.commit()?;
    Ok(())
}
