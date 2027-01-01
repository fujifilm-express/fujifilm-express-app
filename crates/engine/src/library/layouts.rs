//! Layouts guardados en la biblioteca y su exportación.
use super::{Library, output::export_folder, version};
use crate::{
    canvas,
    error::{Error, Result, err},
    exif,
    layout::Layout,
    paths,
};
use rusqlite::params;
use serde_json::{Map, Value, json};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

const MAX_PICKS: usize = 500; // el mismo tope que `layouts-view.js`

/// Cada foto va en su fila: si se mueve de carpeta, su marco la sigue; si desaparece de la biblioteca, queda vacío.
pub const SCHEMA: &str = "
  CREATE TABLE IF NOT EXISTS layouts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, updated INTEGER NOT NULL, doc TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS layout_photos (
    layout INTEGER NOT NULL REFERENCES layouts(id) ON DELETE CASCADE, item INTEGER NOT NULL,
    photo TEXT REFERENCES photos(id) ON DELETE SET NULL ON UPDATE CASCADE, PRIMARY KEY (layout, item));
  CREATE TABLE IF NOT EXISTS layout_picks (
    layout INTEGER NOT NULL REFERENCES layouts(id) ON DELETE CASCADE, place INTEGER NOT NULL,
    photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE, PRIMARY KEY (layout, place));
  CREATE TABLE IF NOT EXISTS templates (id INTEGER PRIMARY KEY, name TEXT NOT NULL, doc TEXT NOT NULL);";

impl Library {
    pub fn layouts(&self) -> Result<Value> {
        let db = self.db();
        let mut layouts = Vec::new();
        let mut q = db.prepare(
            "SELECT id, name, updated, doc, rev FROM layouts ORDER BY updated DESC, id DESC",
        )?;
        let rows = q.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })?;
        let mut held = db.prepare(
            "SELECT item, photo FROM layout_photos WHERE layout = ? AND photo IS NOT NULL",
        )?;
        let mut picked =
            db.prepare("SELECT photo FROM layout_picks WHERE layout = ? ORDER BY place")?;
        for row in rows {
            let (id, name, updated, doc, rev) = row?;
            let picks = picked
                .query_map([id], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut doc: Value = serde_json::from_str(&doc)?;
            for p in held.query_map([id], |r| {
                Ok((r.get::<_, i64>(0)? as usize, r.get::<_, String>(1)?))
            })? {
                let (n, photo) = p?;
                if let Some(i) = doc["items"].get_mut(n) {
                    i["photo"] = json!(photo);
                }
            }
            layouts.push(
                json!({ "id": id, "name": name, "updated": updated, "rev": rev, "doc": doc, "picks": picks }),
            );
        }
        // Pueden ser de otra carpeta que la abierta, así que sus datos van aparte.
        let mut photos = Map::new();
        let mut q = db.prepare("SELECT p.id, p.stem, p.size, p.mtime, p.missing, e.settings, p.jpg_at FROM photos p LEFT JOIN edits e ON e.photo = p.id WHERE p.id IN (SELECT photo FROM layout_photos UNION SELECT photo FROM layout_picks)")?;
        let rows = q.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, f64>(3)?,
                r.get::<_, bool>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })?;
        for row in rows {
            let (id, stem, size, mtime, missing, edit, jpg_at) = row?;
            let name = Path::new(&stem)
                .file_name()
                .unwrap_or_default()
                .to_string_lossy();
            let v = json!({ "id": id, "name": name, "version": version(size, mtime, jpg_at, edit.as_deref()), "missing": missing,
                "edit": edit.and_then(|e| serde_json::from_str::<Value>(&e).ok()) });
            photos.insert(id, v);
        }
        let mut templates = Vec::new();
        let mut q = db.prepare("SELECT id, name, doc FROM templates ORDER BY id")?;
        let rows = q.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            let (id, name, doc) = row?;
            templates.push(
                json!({ "id": id, "name": name, "doc": serde_json::from_str::<Value>(&doc)? }),
            );
        }
        Ok(json!({ "layouts": layouts, "photos": photos, "templates": templates }))
    }

    /// Guarda un layout nuevo o, con `id`, los cambios de uno que ya existe. `rev` es la revisión de la que parten:
    /// si el ordenador y el móvil editan a la vez, ninguno pisa lo del otro. `picks`, solo al crearlo, son las fotos elegidas para él.
    pub fn save_layout(&self, b: &Value) -> Result<Value> {
        let name = title(b)?;
        let layout = Layout::read(&b["doc"])?;
        let doc = layout.json().to_string();
        let mut db = self.db();
        let tx = db.transaction()?;
        let id = match b.get("id").filter(|i| !i.is_null()) {
            None => {
                tx.execute(
                    "INSERT INTO layouts (name, updated, doc) VALUES (?, unixepoch(), ?)",
                    params![name, doc],
                )?;
                let id = tx.last_insert_rowid();
                let picks = b["picks"].as_array().map_or(&[][..], Vec::as_slice);
                if picks.len() > MAX_PICKS {
                    return err("Hay demasiadas fotos elegidas");
                }
                // La que ya no esté en la biblioteca no se enseña, sin más: no llega a usarse en el layout.
                for (n, photo) in picks.iter().filter_map(Value::as_str).enumerate() {
                    tx.execute(
                        "INSERT INTO layout_picks SELECT ?, ?, id FROM photos WHERE id = ?",
                        params![id, n as i64, photo],
                    )?;
                }
                id
            }
            Some(id) => {
                let id = id
                    .as_i64()
                    .ok_or_else(|| Error::new("Layout desconocido"))?;
                if tx.execute(
                    "UPDATE layouts SET name = ?, updated = unixepoch(), doc = ?, rev = rev + 1 WHERE id = ? AND rev = ?",
                    params![name, doc, id, b["rev"].as_i64()],
                )? == 0
                {
                    return Err(Error::status(
                        409,
                        "Este layout se ha cambiado o borrado en otro dispositivo",
                    ));
                }
                tx.execute("DELETE FROM layout_photos WHERE layout = ?", [id])?;
                id
            }
        };
        for (n, item) in layout.items.iter().enumerate() {
            let Some(photo) = &item.photo else { continue };
            // Se guarda solo si la foto sigue en la biblioteca.
            if tx.execute(
                "INSERT INTO layout_photos SELECT ?, ?, id FROM photos WHERE id = ?",
                params![id, n as i64, photo],
            )? == 0
            {
                return err("Una de las fotos ya no está en la biblioteca");
            }
        }
        let rev: i64 = tx.query_row("SELECT rev FROM layouts WHERE id = ?", [id], |r| r.get(0))?;
        tx.commit()?;
        Ok(json!({ "id": id, "rev": rev }))
    }
    pub fn delete_layout(&self, b: &Value) -> Result<Value> {
        if self
            .db()
            .execute("DELETE FROM layouts WHERE id = ?", [b["id"].as_i64()])?
            == 0
        {
            return err("Ese layout ya no existe");
        }
        Ok(json!({ "ok": true }))
    }

    /// Guarda los marcos de una o varias páginas para usarlos en otros layouts. Las fotos no se guardan.
    pub fn save_template(&self, b: &Value) -> Result<Value> {
        let name = title(b)?;
        let layout = Layout::read(&b["doc"])?;
        if layout.items.is_empty() {
            return err("Una plantilla necesita algún marco");
        }
        let db = self.db();
        db.execute(
            "INSERT INTO templates (name, doc) VALUES (?, ?)",
            params![name, layout.json().to_string()],
        )?;
        Ok(json!({ "id": db.last_insert_rowid() }))
    }
    pub fn delete_template(&self, b: &Value) -> Result<Value> {
        if self
            .db()
            .execute("DELETE FROM templates WHERE id = ?", [b["id"].as_i64()])?
            == 0
        {
            return err("Esa plantilla ya no existe");
        }
        Ok(json!({ "ok": true }))
    }

    /// El JPEG de una página, contada desde 0, con el retoque de cada foto. No escribe nada en el disco.
    pub fn layout_page(
        &self,
        id: &Value,
        page: &Value,
    ) -> Result<(Layout, String, usize, Vec<u8>)> {
        let all = self.layouts()?;
        let saved = all["layouts"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|l| l["id"] == *id)
            .ok_or_else(|| Error::new("Ese layout ya no existe"))?;
        let layout = Layout::read(&saved["doc"])?;
        let page = page
            .as_u64()
            .map(|p| p as usize)
            .filter(|p| *p < layout.pages)
            .ok_or_else(|| Error::new("Esa página no existe"))?;
        let mut out = layout.blank();
        // De una en una: cada foto a tamaño completo ocupa bastante memoria.
        for item in layout.on_page(page) {
            if let Some(t) = &item.text {
                layout.write(&mut out, t, item, page)?;
            }
            let Some(id) = &item.photo else { continue };
            let name = || {
                all["photos"][id]["name"]
                    .as_str()
                    .unwrap_or("una foto")
                    .to_owned()
            };
            let jpeg = self
                .picture(id, true)
                .and_then(|(file, _)| exif::read_jpeg(&file))
                .map_err(|e| Error::new(format!("{}: {e}", name())))?;
            let photo = self
                .develop(id, &jpeg, self.edit(id)?.as_ref(), usize::MAX)
                .map_err(|e| Error::new(format!("{}: {e}", name())))?;
            layout.paste(&mut out, &photo, item, page)?;
        }
        let data = out.jpeg(canvas::QUALITY, true, None)?;
        let name = saved["name"].as_str().unwrap_or("").to_owned();
        Ok((layout, name, page, data))
    }
    /// Exporta una página a la carpeta del layout. La primera crea una que no existía; las demás la reciben en `folder`.
    pub fn export_layout(&self, b: &Value) -> Result<Value> {
        let (layout, name, page, data) = self.layout_page(&b["id"], &b["page"])?;
        let dest = export_folder(b)?;
        let (folder, stem) = match b["folder"].as_str() {
            Some(s) => {
                let stem = file_name(s);
                let inside = json!({ "dest": paths::show(&dest.join(&stem)), "root": b["root"] });
                (export_folder(&inside)?, stem)
            }
            None => new_folder(&dest, &file_name(&name))?,
        };
        let file = if layout.pages == 1 {
            stem.clone()
        } else {
            format!("{stem}_{:02}", page + 1)
        };
        let name = self
            .publish(&folder, &file, &data, &b["lot"], layout.photos_on(page))
            .inspect_err(|_| drop(fs::remove_dir(&folder)))?; // solo borra la carpeta si está vacía
        self.mark_out(layout.photos_on(page))?;
        Ok(json!({ "name": name, "folder": stem, "path": paths::show(&folder) }))
    }
}

/// Crea una carpeta con ese nombre o, si ya existe, con 2, 3… detrás.
fn new_folder(dest: &Path, base: &str) -> Result<(PathBuf, String)> {
    let (mut name, mut n) = (base.to_owned(), 2);
    loop {
        let folder = dest.join(&name);
        match fs::create_dir(&folder) {
            Ok(()) => return Ok((folder, name)),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                name = format!("{base} {n}");
                n += 1;
            }
            Err(e) => return Err(e.into()),
        }
    }
}
/// El nombre que se ha escrito, sin espacios de más.
pub(super) fn title(b: &Value) -> Result<String> {
    let words: Vec<&str> = b["name"]
        .as_str()
        .unwrap_or("")
        .split_whitespace()
        .collect();
    if words.is_empty() {
        return err("Escribe un nombre");
    }
    Ok(words.join(" ").chars().take(80).collect())
}
/// Un nombre que Windows admite como archivo.
fn file_name(s: &str) -> String {
    let clean: String = s
        .chars()
        .map(|c| {
            if c.is_control() || r#"\/:*?"<>|"#.contains(c) {
                '-'
            } else {
                c
            }
        })
        .collect();
    let clean = clean.trim_matches([' ', '.']);
    let device = clean.split('.').next().unwrap_or("").to_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&device.as_str())
        || (device.len() == 4
            && (device.starts_with("COM") || device.starts_with("LPT"))
            && device.ends_with(|c: char| c.is_ascii_digit()));
    if clean.is_empty() || reserved {
        format!("Layout {clean}").trim_end().to_owned()
    } else {
        clean.to_owned()
    }
}
