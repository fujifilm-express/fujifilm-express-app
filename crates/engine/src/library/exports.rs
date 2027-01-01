//! Lo exportado: se apunta para verlo y guardarlo desde el móvil. Los JPEG siguen donde los dejó el usuario.
use super::{Library, output::write_new};
use crate::{
    develop,
    error::{Error, Result},
    paths,
    util::{mtime_ms, write_atomic},
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS exports (
    id INTEGER PRIMARY KEY AUTOINCREMENT, file TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, lot TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS export_photos (
    export INTEGER NOT NULL REFERENCES exports(id) ON DELETE CASCADE,
    photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE, PRIMARY KEY (export, photo));
  CREATE TABLE IF NOT EXISTS outputs (
    photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE, at INTEGER NOT NULL);";
/// JPEG que se recuerdan y tandas que se enseñan.
const KEPT: i64 = 400;
const SHOWN: usize = 60;
/// Letras del final del texto para publicar.
const TAIL: usize = 300;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

impl Library {
    /// Apunta cuándo se exportó cada foto, sola o dentro de un lienzo o un layout, para poder filtrarlas.
    pub fn mark_out<'a>(&self, photos: impl IntoIterator<Item = &'a str>) -> Result<()> {
        let (db, at) = (self.db(), now());
        for id in photos {
            db.execute(
                "INSERT INTO outputs SELECT id, ?2 FROM photos WHERE id = ?1 ON CONFLICT DO UPDATE SET at = ?2",
                params![id, at],
            )?;
        }
        Ok(())
    }
    /// Guarda un JPEG y lo apunta, con las fotos que lleva. Con `over` sustituye al que tenga ese nombre; si no, busca uno libre. Los que llevan el mismo `lot` se enseñan juntos, como un carrusel.
    pub(super) fn publish<'a>(
        &self,
        folder: &Path,
        stem: &str,
        over: bool,
        data: &[u8],
        lot: &Value,
        photos: impl IntoIterator<Item = &'a str>,
    ) -> Result<String> {
        let name = if over {
            let name = format!("{stem}.jpg");
            write_atomic(&folder.join(&name), data)?;
            name
        } else {
            write_new(folder, stem, data)?
        };
        let file = paths::show(&folder.join(&name));
        let at = now();
        let lot = lot
            .as_str()
            .filter(|l| !l.is_empty() && l.len() <= 40)
            .map_or_else(|| file.clone(), str::to_owned);
        let db = self.db();
        let note = || -> rusqlite::Result<()> {
            let id: i64 = db.query_row(
                "INSERT INTO exports (file, at, lot) VALUES (?1, ?2, ?3)
                 ON CONFLICT DO UPDATE SET at = ?2, lot = ?3 RETURNING id",
                params![file, at, lot],
                |r| r.get(0),
            )?;
            db.execute("DELETE FROM export_photos WHERE export = ?", [id])?;
            for photo in photos {
                db.execute(
                    "INSERT OR IGNORE INTO export_photos SELECT ?1, id FROM photos WHERE id = ?2",
                    params![id, photo],
                )?;
            }
            db.execute(
                "DELETE FROM exports WHERE id NOT IN (SELECT id FROM exports ORDER BY at DESC, id DESC LIMIT ?)",
                [KEPT],
            )?;
            Ok(())
        };
        note().map_err(|e| {
            Error::new(format!(
                "Guardada como {name}, pero no saldrá en el móvil: {e}"
            ))
        })?;
        Ok(name)
    }

    /// Últimas tandas, de la más reciente a la más antigua. Lo que ya no está en su carpeta no sale.
    pub fn exports(&self) -> Result<Value> {
        let db = self.db();
        let mut photos: HashMap<i64, Vec<String>> = HashMap::new();
        for r in db
            .prepare("SELECT export, photo FROM export_photos ORDER BY rowid")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        {
            let (export, photo) = r?;
            photos.entry(export).or_default().push(photo);
        }
        let rows: Vec<(i64, String, i64, String)> = db
            .prepare("SELECT id, file, at, lot FROM exports ORDER BY at, id")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<std::result::Result<_, _>>()?;
        let mut lots: Vec<(String, i64, Vec<Value>)> = Vec::new();
        for (id, file, at, lot) in rows {
            let file = PathBuf::from(file);
            let Ok(m) = file.metadata() else { continue };
            let name = file.file_name().unwrap_or_default().to_string_lossy();
            let item = json!({ "id": id, "name": name, "version": mtime_ms(&m).round() as i64,
                "photos": photos.remove(&id).unwrap_or_default() });
            match lots.iter_mut().find(|l| l.0 == lot) {
                Some(l) => {
                    l.1 = at;
                    l.2.push(item);
                }
                None => lots.push((lot, at, vec![item])),
            }
        }
        lots.sort_by_key(|l| std::cmp::Reverse(l.1));
        lots.truncate(SHOWN);
        Ok(json!(
            lots.into_iter()
                .map(|(_, at, items)| json!({ "at": at, "items": items }))
                .collect::<Vec<_>>()
        ))
    }

    /// Lo que se pone siempre al final del texto para publicar, como las etiquetas.
    pub fn caption(&self) -> Result<Value> {
        Ok(json!({ "tail": self.setting("caption")?.unwrap_or_default() }))
    }
    pub fn save_caption(&self, b: &Value) -> Result<Value> {
        let tail = b["tail"].as_str().unwrap_or("").trim();
        self.set_setting("caption", &tail.chars().take(TAIL).collect::<String>())?;
        self.caption()
    }

    /// Dónde quedó algo exportado, si sigue ahí.
    pub fn export_file(&self, id: &str) -> Result<PathBuf> {
        let gone = || Error::status(404, "Ese JPEG ya no está en su carpeta");
        let file: PathBuf = self
            .db()
            .query_row("SELECT file FROM exports WHERE id = ?", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .ok_or_else(gone)?
            .into();
        if file.is_file() {
            Ok(file)
        } else {
            Err(gone())
        }
    }
    /// El JPEG de algo exportado, tal cual o en pequeño.
    pub fn exported(&self, id: &str, small: bool) -> Result<Vec<u8>> {
        let file = self.export_file(id)?;
        let m = file.metadata()?;
        if !small {
            return Ok(fs::read(&file)?);
        }
        let out = self
            .cache
            .join(format!("exported{id}-{}.jpg", mtime_ms(&m).round() as i64));
        if let Ok(d) = fs::read(&out) {
            return Ok(d);
        }
        let data = develop::develop(&fs::read(&file)?, None, 480)?.jpeg(82, false, None)?;
        write_atomic(&out, &data)?;
        Ok(data)
    }
}
