//! Biblioteca: la base de datos y lo que se sabe de cada foto. Los originales solo se leen.
pub mod backup;
mod exports;
mod layouts;
mod list;
mod output;
mod scan;
mod slots;
mod trash;
mod versions;

use crate::{
    collection,
    error::{Error, Result, err},
    paths,
    raw::{self, Negative},
    rgb::Rgb,
    segment::Look,
    update,
    util::{lock, sha},
};
use rusqlite::{Connection, OptionalExtension, params};
use scan::Scan;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

/// Una foto y lo que la red de objetos ha visto en ella.
type Seen = Arc<(Rgb, Look)>;
/// Un RAF leído y cómo lo imprime la cámara.
type Ready = Arc<(Negative, raw::Look)>;

fn photo_id(stem: &str) -> String {
    sha(stem, 20)
}
/// Al cambiar cómo se revela el RAW, `RAW_LOOK` sube y las vistas que salían de él se rehacen.
const RAW_LOOK: u8 = 8;
/// Lo mismo con la claridad y con las sombras y altas luces, que se aplican también al JPEG.
const CLARITY_LOOK: &str = "2";
const LIGHT_LOOK: &str = "l2";
/// Y con el ajuste por color.
const MIX_LOOK: &str = "m3";
/// Y con el borde y el desenfoque de lo que la app selecciona sola.
const AUTO_LOOK: &str = "a3";
/// Y con el grano.
const GRAIN_LOOK: &str = "g2";
/// Y con el tono de los colores al cambiar su luz.
const HUE_LOOK: &str = "h2";
/// Y con la viveza.
const VIVID_LOOK: &str = "v2";
/// Y con el ruido, que sobre el JPEG ya no deja motas.
const NOISE_LOOK: &str = "n2";
/// Y con la saturación, que ya no cambia los tonos.
const RICH_LOOK: &str = "s2";
/// Qué ajustes llevan cada marca. El orden no puede cambiar: de él salen las de las vistas ya hechas.
const LOOKS: [(&[&str], &str); 9] = [
    (&["\"clarity\""], CLARITY_LOOK),
    (&["\"shadows\"", "\"highlights\""], LIGHT_LOOK),
    (&["\"mix\""], MIX_LOOK),
    (&["\"auto\""], AUTO_LOOK),
    (&["\"grain\""], GRAIN_LOOK),
    (
        &[
            "\"exposure\"",
            "\"contrast\"",
            "\"whites\"",
            "\"blacks\"",
            "\"curve\"",
        ],
        HUE_LOOK,
    ),
    (&["\"vibrance\""], VIVID_LOOK),
    (&["\"denoise\""], NOISE_LOOK),
    (&["\"saturation\"", "\"vibrance\""], RICH_LOOK),
];
fn edit_tag(e: Option<&str>) -> String {
    e.map_or(String::new(), |e| {
        let has = |keys: &[&str]| keys.iter().any(|k| e.contains(k));
        let mut mark: String = LOOKS.iter().filter(|l| has(l.0)).map(|l| l.1).collect();
        if e.contains("\"raw\":true") {
            mark += &RAW_LOOK.to_string();
        }
        format!("-e{}", sha(&format!("{mark}{e}"), 10))
    })
}
/// Cambia con el archivo y con su retoque: las vistas previas se piden con ella.
fn version(size: i64, mtime: f64, jpg_at: i64, edit: Option<&str>) -> String {
    format!("{}{}", stamp(size, mtime, jpg_at), edit_tag(edit))
}
/// Lo que identifica la imagen de una foto: su archivo y, si tiene RAF y JPEG, también la fecha del JPEG.
fn stamp(size: i64, mtime: f64, jpg_at: i64) -> String {
    let jpg = if jpg_at == 0 {
        String::new()
    } else {
        format!("-j{jpg_at}")
    };
    format!("{size}-{}{jpg}", mtime.round() as i64)
}
pub struct Library {
    pub db: Mutex<Connection>,
    data: PathBuf,
    cache: PathBuf,
    told: Mutex<backup::Told>,
    pub scan: Mutex<Scan>,
    /// Lo visto en la última foto en la que se señalan objetos.
    seen: Mutex<Option<(String, Seen)>>,
    /// Los últimos RAF leídos para la pantalla, el más reciente al final: el que se retoca, el anterior y el siguiente.
    negatives: Mutex<Vec<(String, Ready)>>,
    /// Mientras se lee uno, los demás esperan: entero ocupa mucha memoria. Los ya leídos se usan sin esperar.
    reading: Mutex<()>,
    rendering: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

impl Library {
    pub fn open(data: &Path) -> Result<Self> {
        let cache = data.join("previews");
        fs::create_dir_all(&cache)?;
        let file = data.join("library.db");
        let (existed, mut problem, mut notice) = (file.exists(), None, None);
        let mut db = Connection::open(&file)?;
        if existed {
            if !backup::healthy(&db)? {
                drop(db);
                notice = backup::rescue(data)?;
                db = Connection::open(&file)?;
            }
            // Sin copia se puede trabajar, pero hay que saberlo.
            if let Err(e) = backup::daily(&db, &data.join("backups")) {
                problem = Some(format!("No he podido hacer la copia de la biblioteca: {e}"));
            }
        }
        prepare(&db)?;
        let lib = Self {
            db: Mutex::new(db),
            data: data.to_owned(),
            cache,
            told: Mutex::default(),
            scan: Mutex::default(),
            seen: Mutex::default(),
            negatives: Mutex::default(),
            reading: Mutex::default(),
            rendering: Mutex::default(),
        };
        lib.set_setting("app", update::CURRENT)?;
        lib.tell(problem, notice);
        Ok(lib)
    }
    pub fn db(&self) -> MutexGuard<'_, Connection> {
        lock(&self.db)
    }
    pub fn scan_state(&self) -> MutexGuard<'_, Scan> {
        lock(&self.scan)
    }
    pub fn status(&self) -> Value {
        let s = self.scan_state();
        json!({ "running": s.running, "total": s.total, "done": s.done, "errors": s.errors, "root": s.root.as_deref().map(paths::show), "away": s.away })
    }

    pub fn rate(&self, b: &Value) -> Result<Value> {
        let rating = b["rating"]
            .as_i64()
            .filter(|r| (-1..=5).contains(r))
            .ok_or_else(|| Error::new("Puntuación no válida"))?;
        if self.db().execute(
            "UPDATE photos SET rating = ? WHERE id = ?",
            params![rating, b["id"].as_str()],
        )? == 0
        {
            return err("Foto desconocida");
        }
        Ok(json!({ "ok": true }))
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .db()
            .query_row("SELECT value FROM settings WHERE key = ?", [key], |r| {
                r.get(0)
            })
            .optional()?)
    }
    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.db().execute(
            "INSERT INTO settings VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value",
            [key, value],
        )?;
        Ok(())
    }
    /// Carpeta donde los editores dejan los JPEG terminados. Sus fotos se ven junto a las de la colección.
    pub fn edited_folder(&self) -> Result<Option<PathBuf>> {
        edited_folder(&self.db())
    }
    pub fn set_edited_folder(&self, input: &str) -> Result<Value> {
        if input.trim().is_empty() {
            self.db()
                .execute("DELETE FROM settings WHERE key = 'edited'", [])?;
            return Ok(json!({ "edited": null }));
        }
        let folder = paths::show(&paths::root(&paths::show(&paths::require_folder(
            input,
            "la carpeta de fotos editadas",
        )?)));
        if let Some(root) = &self.scan_state().root
            && paths::within(root, Path::new(&folder)).is_some()
        {
            return err(
                "Esa carpeta contiene toda tu colección. Elige la que usa tu editor para exportar",
            );
        }
        self.set_setting("edited", &folder)?;
        Ok(json!({ "edited": folder }))
    }

    /// Carpeta donde exporta Capture One si no se le cambia, junto a la colección abierta.
    pub fn suggest_edited(&self) -> Option<String> {
        let root = self.scan_state().root.clone()?;
        let folder = root.parent()?.join("Capture One").join("Exports");
        folder.is_dir().then(|| paths::show(&folder))
    }
    pub fn file(&self, id: &str) -> Result<PathBuf> {
        self.db()
            .query_row("SELECT file FROM photos WHERE id = ?", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .map(PathBuf::from)
            .ok_or_else(|| Error::new("Foto desconocida"))
    }
    /// De dónde sale la imagen de una foto y qué la identifica. Con RAF y JPEG manda el JPEG, que es el acabado
    /// y tiene toda la resolución; el que va dentro del RAF es más pequeño.
    /// Con `look` mira si el JPEG sigue ahí: si lo han borrado y aún no se ha vuelto a leer la carpeta, queda el RAF.
    fn picture(&self, id: &str, look: bool) -> Result<(PathBuf, String)> {
        let (file, jpg, size, mtime, jpg_at): (String, Option<String>, i64, f64, i64) = self
            .db()
            .query_row(
                "SELECT file, jpg, size, mtime, jpg_at FROM photos WHERE id = ?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?
            .ok_or_else(|| Error::new("Foto desconocida"))?;
        let (file, jpg_at) = match jpg.map(PathBuf::from) {
            Some(j) if !look || j.is_file() => (j, jpg_at),
            _ => (PathBuf::from(file), 0),
        };
        Ok((file, stamp(size, mtime, jpg_at)))
    }
    /// El RAF de una foto, aunque también tenga JPEG.
    pub fn raf(&self, id: &str) -> Result<PathBuf> {
        self.db()
            .query_row("SELECT raf FROM photos WHERE id = ?", [id], |r| {
                r.get::<_, Option<String>>(0)
            })
            .optional()?
            .flatten()
            .map(PathBuf::from)
            .ok_or_else(|| Error::new("Para revelarla en la cámara hace falta el RAF"))
    }
}

/// Crea lo que falte. Abre también bibliotecas de versiones anteriores.
fn prepare(db: &Connection) -> Result<()> {
    db.execute_batch(&format!("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;
          CREATE TABLE IF NOT EXISTS photos (
            id TEXT PRIMARY KEY, stem TEXT UNIQUE, file TEXT, raf TEXT, jpg TEXT, size INTEGER, mtime REAL,
            taken TEXT, camera TEXT, lens TEXT, iso INTEGER, aperture REAL, shutter TEXT, focal REAL,
            warnings TEXT, recipe TEXT, signature TEXT, rating INTEGER, exported INTEGER, missing INTEGER NOT NULL DEFAULT 0,
            jpg_at INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE IF NOT EXISTS recipes (signature TEXT PRIMARY KEY, name TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS slots (slot INTEGER PRIMARY KEY CHECK (slot BETWEEN 1 AND 7), signature TEXT NOT NULL UNIQUE);
          {}
          {}
          CREATE TABLE IF NOT EXISTS edits (photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE, settings TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS keywords (photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE, wanted TEXT NOT NULL, added TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS imports (key TEXT PRIMARY KEY, day TEXT NOT NULL, imported_at TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS looks (id INTEGER PRIMARY KEY, name TEXT NOT NULL, settings TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
          {}
          {}", collection::SCHEMA, layouts::SCHEMA, versions::SCHEMA, exports::SCHEMA))?;
    // Bibliotecas de versiones anteriores, sin estas columnas.
    for (table, column, default) in [
        ("photos", "missing", 0),
        ("photos", "jpg_at", 0),
        ("layouts", "rev", 1),
    ] {
        if !db
            .prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?")?
            .exists([table, column])?
        {
            db.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN {column} INTEGER NOT NULL DEFAULT {default}"
            ))?;
        }
    }
    if cfg!(windows) {
        convert_wsl_paths(db)?;
    }
    Ok(())
}
fn edited_folder(db: &Connection) -> Result<Option<PathBuf>> {
    Ok(db
        .query_row("SELECT value FROM settings WHERE key = 'edited'", [], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
        .map(PathBuf::from))
}
fn pairs(db: &Connection, sql: &str) -> Result<Vec<(String, String)>> {
    Ok(db
        .prepare(sql)?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?)
}
fn column(db: &Connection, sql: &str) -> Result<Vec<String>> {
    Ok(db
        .prepare(sql)?
        .query_map([], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?)
}
fn under<T>(
    db: &Connection,
    root: &Path,
    cols: &str,
    with_missing: bool,
    f: impl FnMut(&rusqlite::Row) -> rusqlite::Result<T>,
) -> Result<Vec<T>> {
    let mut prefix = paths::show(root);
    if !prefix.ends_with(std::path::MAIN_SEPARATOR) {
        prefix.push(std::path::MAIN_SEPARATOR);
    }
    let mut q = db.prepare(&format!(
        "SELECT {cols} FROM photos WHERE substr(stem, 1, ?1) = ?2 {} ORDER BY taken, stem",
        if with_missing { "" } else { "AND missing = 0" }
    ))?;
    Ok(
        q.query_map(params![prefix.chars().count() as i64, prefix], f)?
            .collect::<std::result::Result<_, _>>()?,
    )
}

/// Una biblioteca hecha con la versión de WSL guarda /mnt/c/…: pasa sus rutas a C:\… sin perder nada de cada foto.
pub fn convert_wsl_paths(db: &Connection) -> Result<usize> {
    let win = |p: &str| -> Option<String> {
        let r = p.strip_prefix("/mnt/")?;
        let (d, rest) = r.split_once('/')?;
        (d.len() == 1).then(|| format!("{}:\\{}", d.to_uppercase(), rest.replace('/', "\\")))
    };
    type Paths = (String, String, String, Option<String>, Option<String>);
    let rows: Vec<Paths> = db
        .prepare("SELECT id, stem, file, raf, jpg FROM photos WHERE stem LIKE '/mnt/_/%'")?
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    let tx = db.unchecked_transaction()?;
    let mut n = 0;
    for (id, stem, file, raf, jpg) in rows {
        let Some(new) = win(&stem) else { continue };
        n += tx.execute(
            "UPDATE OR IGNORE photos SET id = ?, stem = ?, file = ?, raf = ?, jpg = ? WHERE id = ?",
            params![
                photo_id(&new),
                new,
                win(&file),
                raf.as_deref().and_then(win),
                jpg.as_deref().and_then(win),
                id
            ],
        )?;
    }
    tx.commit()?;
    Ok(n)
}
