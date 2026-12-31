//! Borrar fotos: sus archivos van a la papelera de Windows. En la biblioteca la foto solo se oculta, como cuando falta su disco:
//! si se restaura, vuelve con sus estrellas, álbumes y retoque.
use super::Library;
use crate::{
    error::{Error, Result, err},
    paths,
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

/// Los archivos de una foto que siguen en el disco: RAF, JPEG y el XMP que va con ellos.
fn files(stem: &str, known: [Option<String>; 3]) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let beside = ["RAF", "JPG", "JPEG", "xmp"].map(|e| format!("{stem}.{e}"));
    known
        .into_iter()
        .flatten()
        .chain(beside)
        .map(PathBuf::from)
        .filter(|p| p.is_file() && seen.insert(paths::lower(p)))
        .collect()
}
fn is(p: &Path, kinds: &[&str]) -> bool {
    p.extension()
        .is_some_and(|e| kinds.iter().any(|k| e.eq_ignore_ascii_case(k)))
}

struct Doomed {
    id: String,
    name: String,
    files: Vec<PathBuf>,
}

impl Library {
    /// Con `check` solo cuenta lo que se borraría. `recycle` manda archivos a la papelera.
    pub fn trash(
        &self,
        b: &Value,
        recyclable: impl Fn(&[PathBuf]) -> Result<()>,
        recycle: impl Fn(&[PathBuf]) -> Result<()>,
    ) -> Result<Value> {
        let ids: HashSet<&str> = b["photos"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        if ids.is_empty() {
            return err("Elige alguna foto");
        }
        let (mut photos, mut layouts) = (Vec::new(), HashSet::new());
        {
            let db = self.db();
            let mut used =
                db.prepare("SELECT DISTINCT layout FROM layout_photos WHERE photo = ?")?;
            for id in ids {
                let (stem, known): (String, _) = db
                    .query_row(
                        "SELECT stem, file, raf, jpg FROM photos WHERE id = ?",
                        [id],
                        |r| Ok((r.get(0)?, [r.get(1)?, r.get(2)?, r.get(3)?])),
                    )
                    .optional()?
                    .ok_or_else(|| Error::new("Foto desconocida"))?;
                for l in used.query_map([id], |r| r.get::<_, i64>(0))? {
                    layouts.insert(l?);
                }
                let files = files(&stem, known);
                if files.is_empty() && !Path::new(&stem).parent().is_some_and(Path::is_dir) {
                    return err(
                        "No encuentro la carpeta de esas fotos. Conecta su disco para poder borrarlas",
                    );
                }
                photos.push(Doomed {
                    id: id.into(),
                    name: Path::new(&stem)
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into(),
                    files,
                });
            }
        }
        photos.sort_by(|a, b| a.name.cmp(&b.name));
        if b["check"] == true {
            // Si no va a poder ser, se dice antes de preguntar.
            let all: Vec<PathBuf> = photos.iter().flat_map(|p| p.files.clone()).collect();
            recyclable(&all)?;
            let count = |kinds: &[&str]| {
                photos
                    .iter()
                    .flat_map(|p| &p.files)
                    .filter(|f| is(f, kinds))
                    .count()
            };
            return Ok(
                json!({ "raf": count(&["raf"]), "jpg": count(&["jpg", "jpeg"]), "layouts": layouts.len() }),
            );
        }
        // La primera va sola: si algo no cuadra con la papelera, no llega al resto.
        let (first, rest) = photos.split_at(1);
        let mut problem = None;
        for part in [first, rest] {
            let all: Vec<PathBuf> = part.iter().flat_map(|p| p.files.clone()).collect();
            if !all.is_empty()
                && let Err(e) = recycle(&all)
            {
                problem = Some(e.to_string());
                break;
            }
        }
        // Manda lo que ha quedado en el disco, no lo que diga Windows.
        let (mut deleted, mut kept) = (0, Vec::new());
        for p in &photos {
            if p.files.iter().any(|f| f.exists()) {
                kept.push(p.name.clone());
            } else {
                self.db()
                    .execute("UPDATE photos SET missing = 1 WHERE id = ?", params![p.id])?;
                deleted += 1;
            }
        }
        if !kept.is_empty() && problem.is_none() {
            problem = Some(
                "Windows no ha podido borrarlas. Puede que otro programa las tenga abiertas".into(),
            );
        }
        Ok(json!({ "deleted": deleted, "kept": kept, "problem": problem }))
    }
}
