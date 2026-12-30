//! Álbumes y etiquetas. Solo viven en la base de datos: los archivos no se mueven ni se tocan.
use crate::error::{Error, Result, err};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

pub const SCHEMA: &str = "
  CREATE TABLE IF NOT EXISTS albums (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, rule TEXT);
  CREATE TABLE IF NOT EXISTS album_photos (
    album INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE, PRIMARY KEY (album, photo));
  CREATE TABLE IF NOT EXISTS photo_tags (
    photo TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE ON UPDATE CASCADE,
    tag TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY (photo, tag));";

fn text(v: &Value, what: &str) -> Result<String> {
    let s = v
        .as_str()
        .unwrap_or("")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if s.is_empty() {
        err(format!("Escribe {what}"))
    } else {
        Ok(s.chars().take(80).collect())
    }
}
fn clean_rule(rule: &Value) -> Result<Value> {
    let texts = [
        "recipe", "version", "tag", "sim", "lens", "iso", "rating", "edited", "format", "out",
        "from", "to", "text",
    ];
    let out: Map<String, Value> = rule
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(k, v)| match v {
            Value::String(s) => {
                texts.contains(&k.as_str()) && !s.is_empty() && s.chars().count() <= 200
            }
            Value::Bool(b) => *b && k.as_str() == "warn",
            _ => false,
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if out.is_empty() {
        err("El filtro está vacío")
    } else {
        Ok(Value::Object(out))
    }
}

pub fn albums(db: &Connection) -> Result<Vec<Value>> {
    let mut q = db.prepare("SELECT id, name, rule FROM albums ORDER BY name")?;
    let rows = q.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
        ))
    })?;
    rows.map(|r| { let (id, name, rule) = r?; Ok(json!({ "id": id, "name": name, "rule": rule.and_then(|r| serde_json::from_str::<Value>(&r).ok()) })) }).collect()
}
pub fn save_album(db: &Connection, b: &Value) -> Result<Value> {
    let name = text(&b["name"], "un nombre para el álbum")?;
    let id = b["id"].as_i64();
    let twin: Option<i64> = db
        .query_row("SELECT id FROM albums WHERE name = ?", [&name], |r| {
            r.get(0)
        })
        .optional()?;
    if twin.is_some() && twin != id {
        return err(format!("Ya existe un álbum llamado {name}"));
    }
    if b.get("id").is_none() {
        let rule = b
            .get("rule")
            .filter(|r| !r.is_null())
            .map(clean_rule)
            .transpose()?
            .map(|r| r.to_string());
        db.execute(
            "INSERT INTO albums (name, rule) VALUES (?, ?)",
            params![name, rule],
        )?;
        return Ok(json!({ "id": db.last_insert_rowid() }));
    }
    if db.execute("UPDATE albums SET name = ? WHERE id = ?", params![name, id])? == 0 {
        return err("Álbum desconocido");
    }
    Ok(json!({ "id": id }))
}
pub fn delete_album(db: &Connection, b: &Value) -> Result<Value> {
    if db.execute("DELETE FROM albums WHERE id = ?", [b["id"].as_i64()])? == 0 {
        return err("Álbum desconocido");
    }
    Ok(json!({ "ok": true }))
}
pub fn set_album(db: &mut Connection, b: &Value) -> Result<Value> {
    let id = b["id"].as_i64();
    let rule: Option<Option<String>> = db
        .query_row("SELECT rule FROM albums WHERE id = ?", [id], |r| r.get(0))
        .optional()?;
    if rule
        .ok_or_else(|| Error::new("Álbum desconocido"))?
        .is_some()
    {
        return err("Un álbum automático se rellena solo");
    }
    let sql = if b["add"].as_bool() == Some(true) {
        "INSERT OR IGNORE INTO album_photos (photo, album) VALUES (?, ?)"
    } else {
        "DELETE FROM album_photos WHERE photo = ? AND album = ?"
    };
    each(db, &b["photos"], sql, id)
}
pub fn set_tag(db: &mut Connection, b: &Value) -> Result<Value> {
    let tag = text(&b["tag"], "una etiqueta")?;
    // «playa» y «Playa» son la misma.
    let tag = db
        .query_row(
            "SELECT tag FROM photo_tags WHERE tag = ? LIMIT 1",
            [&tag],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(tag);
    let sql = if b["add"].as_bool() == Some(true) {
        "INSERT OR IGNORE INTO photo_tags (photo, tag) VALUES (?, ?)"
    } else {
        "DELETE FROM photo_tags WHERE photo = ? AND tag = ?"
    };
    each(db, &b["photos"], sql, tag)
}
fn each(
    db: &mut Connection,
    photos: &Value,
    sql: &str,
    value: impl rusqlite::ToSql,
) -> Result<Value> {
    let ids: Option<Vec<&str>> = photos
        .as_array()
        .and_then(|l| l.iter().map(Value::as_str).collect());
    let ids = ids
        .filter(|l| !l.is_empty())
        .ok_or_else(|| Error::new("Elige alguna foto"))?;
    let tx = db.transaction()?;
    let mut changed = 0;
    for p in ids {
        changed += tx.execute(sql, params![p, value])?;
    }
    tx.commit()?;
    Ok(json!({ "changed": changed }))
}
