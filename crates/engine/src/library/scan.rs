//! Lectura de una carpeta: encuentra las fotos, indexa las nuevas y sigue a las que se han movido.
use super::{Library, photo_id, under};
use crate::{
    error::{Result, err},
    exif, paths, recipe,
    util::mtime_ms,
    xmp,
};
use rayon::prelude::*;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

#[derive(Default, Clone)]
pub struct Scan {
    pub running: bool,
    pub total: usize,
    pub done: usize,
    pub errors: Vec<String>,
    pub root: Option<PathBuf>,
    /// La carpeta no está, quizá porque su disco o la red no están conectados: se enseña lo que ya se conocía.
    pub away: bool,
}
struct Found {
    stem: String,
    file: String,
    raf: Option<String>,
    jpg: Option<String>,
    xmp: Option<PathBuf>,
}
/// Agrupa RAF + JPEG + XMP con el mismo nombre en una sola foto.
fn find_photos(dir: &Path, out: &mut Vec<Found>) -> Result<()> {
    let mut groups: HashMap<String, [Option<String>; 3]> = HashMap::new();
    for e in fs::read_dir(dir)? {
        let (e, p) = {
            let e = e?;
            let p = e.path();
            (e, p)
        };
        if e.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        let t = e.file_type()?;
        if t.is_dir() {
            find_photos(&p, out)?;
            continue;
        }
        let kind = match p
            .extension()
            .map(|x| x.to_string_lossy().to_lowercase())
            .as_deref()
        {
            Some("raf") => 0,
            Some("jpg" | "jpeg") => 1,
            Some("xmp") => 2,
            _ => continue,
        };
        if t.is_file() {
            groups
                .entry(paths::show(&p.with_extension("")))
                .or_default()[kind] = Some(paths::show(&p));
        }
    }
    for (stem, [raf, jpg, xmp]) in groups {
        if let Some(file) = raf.clone().or_else(|| jpg.clone()) {
            out.push(Found {
                stem,
                file,
                raf,
                jpg,
                xmp: xmp.map(PathBuf::from),
            });
        }
    }
    Ok(())
}

impl Library {
    pub fn start_scan(self: &Arc<Self>, input: &str) -> Result<Value> {
        let root = paths::root(input);
        if !root.is_absolute() {
            return err("Escribe la ruta completa de la carpeta");
        }
        // Antes que el estado: un disco de red que no contesta puede tardar.
        let there = root.metadata();
        let away = there.is_err() && !under(&self.db(), &root, "id", false, |_| Ok(()))?.is_empty();
        if !away && !there?.is_dir() {
            return err("No es una carpeta");
        }
        {
            let mut s = self.scan_state();
            if s.running {
                if s.root.as_ref() == Some(&root) {
                    return Ok(json!({ "root": paths::show(&root), "away": false }));
                }
                return err("Ya se está leyendo otra carpeta. Espera a que termine");
            }
            *s = Scan {
                running: !away,
                root: Some(root.clone()),
                away,
                ..Scan::default()
            };
        }
        if away {
            return Ok(json!({ "root": paths::show(&root), "away": true }));
        }
        let (me, r) = (self.clone(), root.clone());
        std::thread::spawn(move || {
            struct Done(Arc<Library>);
            impl Drop for Done {
                fn drop(&mut self) {
                    self.0.scan_state().running = false;
                }
            }
            let _done = Done(me.clone());
            if let Err(e) = me.run_scan(&r, true) {
                me.scan_state().errors.push(e.message);
            }
            match me.edited_folder() {
                Ok(Some(f)) if paths::within(&f, &r).is_none() => {
                    if let Err(e) = me.run_scan(&f, true) {
                        me.scan_state()
                            .errors
                            .push(format!("Carpeta de fotos editadas: {e}"));
                    }
                }
                Err(e) => me.scan_state().errors.push(e.message),
                _ => {}
            }
            if let Err(e) = me.check_developed() {
                me.scan_state().errors.push(e.message);
            }
        });
        Ok(json!({ "root": paths::show(&root), "away": false }))
    }

    /// Recoge lo que un editor haya dejado o quitado en su carpeta. Devuelve si ha cambiado algo.
    pub fn watch_edited(&self) -> Result<bool> {
        let Some(folder) = self.edited_folder()? else {
            return Ok(false);
        };
        if self.scan_state().running {
            return Ok(false);
        }
        // Dentro de la colección, con la misma escritura que ella: si no, cada foto saldría dos veces.
        let root = self.scan_state().root.clone();
        let folder = root
            .and_then(|r| paths::within(&folder, &r))
            .unwrap_or(folder);
        self.run_scan(&folder, false)
    }

    /// Con `report` cuenta el avance y los errores en el estado que ve la ventana.
    fn run_scan(&self, root: &Path, report: bool) -> Result<bool> {
        let mut found = Vec::new();
        find_photos(root, &mut found)?;
        if report {
            self.scan_state().total += found.len();
        }
        let changed = AtomicBool::new(false);
        type Known = (String, i64, f64, Option<String>, Option<String>, i64);
        let old: HashMap<String, Known> = {
            let db = self.db();
            let mut q = db.prepare("SELECT stem, size, mtime, file, jpg, jpg_at FROM photos")?;
            q.query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })?
            .map(|r| r.map(|t: Known| (t.0.clone(), t)))
            .collect::<std::result::Result<_, _>>()?
        };
        found.par_iter().for_each(|p| {
            let one = || -> Result<()> {
                let m = fs::metadata(&p.file)?;
                let (size, time) = (m.len() as i64, mtime_ms(&m));
                // Un JPEG junto al RAF puede cambiar solo.
                let beside = match (&p.raf, &p.jpg) {
                    (Some(_), Some(j)) => Some(fs::metadata(j)?),
                    _ => None,
                };
                let jpg_at = beside.as_ref().map_or(0, |m| mtime_ms(m).round() as i64);
                // Windows y WSL dan la misma fecha con distinta precisión.
                let same = old.get(&p.stem).is_some_and(|o| o.1 == size && (o.2 - time).abs() < 2. && o.3.as_deref() == Some(&p.file) && o.4 == p.jpg && (o.5 - jpg_at).abs() < 2);
                // Un editor puede estar aún escribiéndola: se lee en la próxima vuelta.
                let recent = |m: &fs::Metadata| m.modified().is_ok_and(|t| t.elapsed().is_ok_and(|e| e.as_secs() < 2));
                let fresh = !report && (recent(&m) || beside.as_ref().is_some_and(recent));
                if !same && !fresh {
                    self.index(p, size, time, jpg_at)?;
                    changed.store(true, Ordering::Relaxed);
                }
                if let Some(r) = p.xmp.as_ref().and_then(|x| xmp::read_rating(x)) {
                    // Solo adopta la puntuación externa si aquí no se ha puesto ninguna.
                    self.db().execute("UPDATE photos SET rating = ?1, exported = ?1 WHERE stem = ?2 AND rating IS NULL", params![r, p.stem])?;
                }
                Ok(())
            };
            let r = one();
            if !report { return; }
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
            if gone && tx.execute("DELETE FROM photos WHERE stem = ? AND rating IS NULL AND id NOT IN (SELECT photo FROM album_photos) AND id NOT IN (SELECT photo FROM photo_tags) AND id NOT IN (SELECT photo FROM edits) AND NOT EXISTS (SELECT 1 FROM layout_photos l WHERE l.photo = photos.id)", [&stem])? > 0 {
                changed.store(true, Ordering::Relaxed);
                continue;
            }
            let hidden = tx.execute(
                "UPDATE photos SET missing = ?1 WHERE stem = ?2 AND missing <> ?1",
                params![gone as i64, stem],
            )?;
            if hidden > 0 {
                changed.store(true, Ordering::Relaxed);
            }
        }
        tx.commit()?;
        Ok(changed.into_inner())
    }

    /// Lee un JPEG suelto, que no tiene por qué estar en la colección.
    pub(super) fn index_jpeg(&self, file: &Path) -> Result<()> {
        let m = fs::metadata(file)?;
        let name = paths::show(file);
        let p = Found {
            stem: paths::show(&file.with_extension("")),
            file: name.clone(),
            raf: None,
            jpg: Some(name),
            xmp: None,
        };
        self.index(&p, m.len() as i64, mtime_ms(&m), 0)
    }

    fn index(&self, p: &Found, size: i64, mtime: f64, jpg_at: i64) -> Result<()> {
        let t = exif::read_tags(Path::new(&p.file))?;
        let recipe = t.maker.as_ref().and_then(recipe::from_maker);
        let flag = |tag: u16| {
            t.maker
                .as_ref()
                .and_then(|m| m.get(&tag))
                .is_some_and(|v| v.first() == Some(&1))
        };
        let warnings: Vec<&str> = [
            (0x1300, "Velocidad lenta: posible trepidación"),
            (0x1301, "Posible desenfoque"),
        ]
        .into_iter()
        .filter(|(k, _)| flag(*k))
        .map(|(_, m)| m)
        .collect();
        let db = self.db();
        relink(&db, p, size, t.taken.as_deref())?;
        db.prepare_cached("INSERT INTO photos (id, stem, file, raf, jpg, size, mtime, taken, camera, lens, iso, aperture, shutter, focal, warnings, recipe, signature, jpg_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(stem) DO UPDATE SET file=excluded.file, raf=excluded.raf, jpg=excluded.jpg, size=excluded.size, mtime=excluded.mtime,
            taken=excluded.taken, camera=excluded.camera, lens=excluded.lens, iso=excluded.iso, aperture=excluded.aperture,
            shutter=excluded.shutter, focal=excluded.focal, warnings=excluded.warnings, recipe=excluded.recipe, signature=excluded.signature, jpg_at=excluded.jpg_at")?
            .execute(params![photo_id(&p.stem), p.stem, p.file, p.raf, p.jpg, size, mtime, t.taken, t.camera, t.lens, t.iso, t.aperture, t.shutter, t.focal,
                json!(warnings).to_string(), recipe.as_ref().map(|r| Value::Object(r.clone()).to_string()), recipe.as_ref().map(recipe::signature), jpg_at])?;
        Ok(())
    }
}

/// Si la foto se ha movido de carpeta, o es la misma por otra ruta (`Z:` y `\\NAS`), traslada su ficha para conservar
/// estrellas, álbumes y etiquetas.
fn relink(db: &Connection, p: &Found, size: i64, taken: Option<&str>) -> Result<()> {
    let (Some(taken), stem) = (taken, p.stem.as_str()) else {
        return Ok(());
    };
    if db
        .prepare_cached("SELECT 1 FROM photos WHERE stem = ?")?
        .exists([stem])?
    {
        return Ok(());
    }
    let olds: Vec<(String, String, String)> = db
        .prepare_cached("SELECT id, stem, file FROM photos WHERE size = ? AND taken = ?")?
        .query_map(params![size, taken], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    let name = Path::new(stem).file_name();
    let olds = || {
        olds.iter()
            .filter(|o| Path::new(&o.1).file_name() == name)
            .map(|o| (&o.0, Path::new(&o.2)))
    };
    // Entre varias copias, la que es el mismo archivo.
    let moved = olds()
        .find(|(_, file)| paths::same(file, Path::new(&p.file)))
        .or_else(|| olds().find(|(_, file)| !file.exists()));
    if let Some((id, _)) = moved {
        db.execute(
            "UPDATE photos SET id = ?, stem = ? WHERE id = ?",
            [&photo_id(stem), stem, id],
        )?;
        // Las tablas siguen a la foto solas. La segunda de una doble exposición va dentro del retoque.
        db.execute(
            "UPDATE edits SET settings = json_set(settings, '$.double.photo', ?1) WHERE json_extract(settings, '$.double.photo') = ?2",
            [&photo_id(stem), id],
        )?;
    }
    Ok(())
}
