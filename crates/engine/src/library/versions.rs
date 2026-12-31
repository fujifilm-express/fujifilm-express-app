//! Versiones de una foto: los JPEG revelados en la cámara y los que devuelve un editor, junto a su original.
//! Lo revelado se guarda fuera de la colección, así que se apunta uno a uno; lo editado sale de su carpeta.
use super::{Library, photo_id};
use crate::{error::Result, paths};
use rusqlite::Connection;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

pub const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS developed (
    photo TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE,
    original TEXT REFERENCES photos(id) ON DELETE SET NULL ON UPDATE CASCADE);";

/// Cada foto revelada en la cámara y su original, si sigue en la biblioteca y está en `root`.
/// Las que no tienen original salen siempre: nada dice de qué colección eran.
pub fn developed(db: &Connection, root: &Path) -> Result<HashMap<String, Option<String>>> {
    let rows = db
        .prepare("SELECT d.photo, d.original, o.stem FROM developed d LEFT JOIN photos o ON o.id = d.original")?
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get::<_, Option<String>>(2)?))
        })?
        .collect::<std::result::Result<Vec<(String, Option<String>, Option<String>)>, _>>()?;
    Ok(rows
        .into_iter()
        .filter(|(_, _, stem)| stem.as_ref().is_none_or(|s| Path::new(s).starts_with(root)))
        .map(|(p, o, _)| (p, o))
        .collect())
}

/// Originales por fecha de la toma: nombre, id y receta.
#[derive(Default)]
pub struct Originals(HashMap<String, Vec<(String, String, Option<String>)>>);
impl Originals {
    pub fn add(&mut self, taken: &str, name: &str, id: &str, signature: Option<&String>) {
        self.0
            .entry(taken.into())
            .or_default()
            .push((name.into(), id.into(), signature.cloned()));
    }
    /// El original de una editada: la misma hora y un nombre que empieza igual, como `DSCF1-Editar` y `DSCF1`.
    pub fn of(&self, taken: &str, name: &str) -> Option<(&str, Option<&String>)> {
        self.0
            .get(taken)?
            .iter()
            .filter(|(n, ..)| {
                name.strip_prefix(n.as_str())
                    .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_digit()))
            })
            .max_by_key(|(n, ..)| n.len())
            .map(|(_, id, s)| (id.as_str(), s.as_ref()))
    }
}

impl Library {
    /// Añade a la biblioteca un JPEG que la app acaba de guardar, como versión de `original`. Devuelve su id.
    pub fn adopt(&self, file: &Path, original: &str) -> Result<String> {
        let file = paths::real(file)?;
        // Con la misma escritura que la colección: si no, al releerla saldría dos veces.
        let root = self.scan_state().root.clone();
        let file = root.and_then(|r| paths::within(&file, &r)).unwrap_or(file);
        self.index_jpeg(&file)?;
        let id = photo_id(&paths::show(&file.with_extension("")));
        self.db().execute(
            "INSERT INTO developed VALUES (?, ?) ON CONFLICT DO UPDATE SET original = excluded.original",
            [id.as_str(), original],
        )?;
        Ok(id)
    }

    /// Mira si las reveladas siguen en su sitio. La que falta se oculta, por si vuelve su disco, sin perder lo anotado.
    pub(super) fn check_developed(&self) -> Result<()> {
        let rows: Vec<(String, String, i64, f64)> = self
            .db()
            .prepare("SELECT id, file, size, mtime FROM photos JOIN developed ON photo = id")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<std::result::Result<_, _>>()?;
        for (id, file, size, mtime) in rows {
            let file = PathBuf::from(file);
            let found = file.metadata().ok().filter(|m| m.is_file());
            self.db().execute(
                "UPDATE photos SET missing = ? WHERE id = ?",
                rusqlite::params![found.is_none() as i64, id],
            )?;
            if found.is_some_and(|m| {
                m.len() as i64 != size || (crate::util::mtime_ms(&m) - mtime).abs() >= 2.
            }) {
                self.index_jpeg(&file)?;
            }
        }
        Ok(())
    }
}
