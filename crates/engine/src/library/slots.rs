//! Recetas con nombre y posiciones C1–C7.
use super::Library;
use crate::{
    error::{Error, Result, err},
    recipe::{self, Recipe},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::path::Path;

impl Library {
    /// Crea una receta escrita a mano o, con replaces, modifica una que aún no tiene fotos.
    pub fn save_recipe(
        &self,
        name: &Value,
        settings: &Value,
        replaces: Option<&str>,
    ) -> Result<Value> {
        let name = name
            .as_str()
            .filter(|n| !n.trim().is_empty())
            .ok_or_else(|| Error::new("Ponle un nombre a la receta"))?;
        let sig = recipe::signature(&recipe::build(settings)?);
        let replaces_other = replaces.filter(|r| *r != sig);
        let mut db = self.db();
        let existing: Option<String> = db
            .query_row(
                "SELECT name FROM recipes WHERE signature = ?",
                [&sig],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(n) = existing
            && replaces != Some(&sig)
        {
            return err(format!("Ya tienes una receta con estos ajustes: {n}"));
        }
        if let Some(old) = replaces_other
            && has_photos(&db, old)?
        {
            return err("Esa receta ya tiene fotos: guárdala como nueva");
        }
        let tx = db.transaction()?;
        if let Some(old) = replaces_other {
            tx.execute(
                "UPDATE OR IGNORE slots SET signature = ? WHERE signature = ?",
                [&sig, old],
            )?;
            tx.execute("DELETE FROM slots WHERE signature = ?", [old])?;
            tx.execute("DELETE FROM recipes WHERE signature = ?", [old])?;
        }
        name_recipe(&tx, &sig, name)?;
        tx.commit()?;
        Ok(json!({ "signature": sig }))
    }
    /// Firma y nombre de las recetas con nombre.
    pub fn recipe_names(&self) -> Result<Vec<(String, String)>> {
        let db = self.db();
        let mut q = db.prepare("SELECT signature, name FROM recipes ORDER BY name")?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }
    /// Guarda recetas leídas de la cámara, todas o ninguna. Las que ya tienen nombre lo conservan. Con `plan`, además
    /// ocupan en el planificador la posición que tienen en la cámara.
    pub fn take_recipes(&self, b: &Value) -> Result<Value> {
        let list = b["recipes"]
            .as_array()
            .filter(|l| (1..=7).contains(&l.len()))
            .ok_or_else(|| Error::new("Elige alguna receta"))?;
        let (mut saved, mut repeated, mut placed) = (vec![], vec![], vec![]);
        let mut db = self.db();
        let tx = db.transaction()?;
        for r in list {
            let slot = r["slot"]
                .as_i64()
                .filter(|s| (1..=7).contains(s))
                .ok_or_else(|| Error::new("Posición no válida"))?;
            let settings =
                recipe::build(&r["settings"]).map_err(|e| Error::new(format!("C{slot}: {e}")))?;
            let sig = recipe::signature(&settings);
            let known = tx
                .prepare("SELECT 1 FROM recipes WHERE signature = ?")?
                .exists([&sig])?;
            if !known {
                let name = r["name"]
                    .as_str()
                    .filter(|n| !n.trim().is_empty())
                    .ok_or_else(|| Error::new(format!("Ponle un nombre a la receta de C{slot}")))?;
                name_recipe(&tx, &sig, name)?;
                saved.push(slot);
            }
            if b["plan"] == true {
                // En el planificador cada receta ocupa una sola posición.
                if placed.contains(&sig) {
                    repeated.push(slot);
                } else {
                    place(&tx, slot, Some(&sig))?;
                    placed.push(sig);
                }
            }
        }
        tx.commit()?;
        Ok(json!({ "saved": saved, "repeated": repeated }))
    }
    pub fn name_recipe(&self, b: &Value) -> Result<Value> {
        let (Some(sig), Some(name)) = (b["signature"].as_str(), b["name"].as_str()) else {
            return err("Datos no válidos");
        };
        recipe::from_signature(sig)?;
        name_recipe(&self.db(), sig, name)?;
        Ok(json!({ "ok": true }))
    }
    pub fn slots(&self) -> Result<Value> {
        slots_json(&self.db())
    }
    pub fn set_slot(&self, b: &Value) -> Result<Value> {
        let slot = b["slot"]
            .as_i64()
            .filter(|s| (1..=7).contains(s))
            .ok_or_else(|| Error::new("Posición no válida"))?;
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
        for s in slot_list(&db)? {
            free.retain(|n| *n != s.slot);
            placed.push(s.settings);
        }
        for r in list["recipes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|r| r["count"] != 0)
        {
            let Some(settings) = r["settings"].as_object() else {
                continue;
            };
            if placed
                .iter()
                .any(|p| p == settings || recipe::almost_equal(p, settings))
            {
                continue;
            }
            let Some(slot) = free.pop() else { break };
            set_slot(&mut db, slot, r["signature"].as_str())?;
            placed.push(settings.clone());
        }
        slots_json(&db)
    }
}

fn has_photos(db: &Connection, sig: &str) -> Result<bool> {
    Ok(db
        .prepare("SELECT 1 FROM photos WHERE signature = ? LIMIT 1")?
        .exists([sig])?)
}
fn name_recipe(db: &Connection, sig: &str, name: &str) -> Result<()> {
    let name: String = name.trim().chars().take(80).collect();
    if !name.is_empty() {
        db.execute(
            "INSERT INTO recipes VALUES (?, ?) ON CONFLICT DO UPDATE SET name = excluded.name",
            [sig, &name],
        )?;
        return Ok(());
    }
    db.execute("DELETE FROM recipes WHERE signature = ?", [sig])?;
    // Sin nombre ni fotos la receta deja de existir, también en C1-C7.
    if !has_photos(db, sig)? {
        db.execute("DELETE FROM slots WHERE signature = ?", [sig])?;
    }
    Ok(())
}
pub struct Slot {
    slot: i64,
    pub signature: String,
    name: String,
    settings: Recipe,
    similar: Option<String>,
}
impl Slot {
    pub fn json(&self) -> Value {
        json!({ "slot": self.slot, "signature": self.signature, "name": self.name, "settings": self.settings, "similar": self.similar })
    }
}
/// Recetas asignadas a C1-C7. La firma contiene todos los ajustes, así que no dependen de la carpeta abierta.
pub fn slot_list(db: &Connection) -> Result<Vec<Slot>> {
    let rows: Vec<(i64, String, Option<String>)> = db.prepare("SELECT s.slot, s.signature, r.name FROM slots s LEFT JOIN recipes r USING (signature) ORDER BY s.slot")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<std::result::Result<_, _>>()?;
    let mut out: Vec<Slot> = Vec::new();
    for (slot, signature, name) in rows {
        let settings = recipe::from_signature(&signature)?;
        let similar = out
            .iter()
            .find(|o| recipe::almost_equal(&settings, &o.settings))
            .map(|o| {
                format!(
                    "Casi igual que C{}: solo cambia {}",
                    o.slot,
                    recipe::difference(&settings, &o.settings)
                )
            });
        out.push(Slot {
            slot,
            signature,
            name: name.unwrap_or_else(|| recipe::default_name(&settings)),
            settings,
            similar,
        });
    }
    Ok(out)
}
fn slots_json(db: &Connection) -> Result<Value> {
    Ok(slot_list(db)?.iter().map(Slot::json).collect())
}
/// Asigna o vacía (None) una posición. Si la receta ya estaba en otra, se intercambian.
fn set_slot(db: &mut Connection, slot: i64, sig: Option<&str>) -> Result<()> {
    let tx = db.transaction()?;
    place(&tx, slot, sig)?;
    Ok(tx.commit()?)
}
/// Lo mismo, dentro de una transacción de quien llama.
fn place(db: &Connection, slot: i64, sig: Option<&str>) -> Result<()> {
    let at: Option<String> = db
        .query_row("SELECT signature FROM slots WHERE slot = ?", [slot], |r| {
            r.get(0)
        })
        .optional()?;
    if at.as_deref() == sig {
        return Ok(());
    }
    let from: Option<i64> = match sig {
        Some(s) => db
            .query_row("SELECT slot FROM slots WHERE signature = ?", [s], |r| {
                r.get(0)
            })
            .optional()?,
        None => None,
    };
    if let Some(s) = sig
        && from.is_none()
        && !has_photos(db, s)?
        && !db
            .prepare("SELECT 1 FROM recipes WHERE signature = ?")?
            .exists([s])?
    {
        return err("Receta desconocida");
    }
    db.execute(
        "DELETE FROM slots WHERE slot IN (?, ?)",
        [slot, from.unwrap_or(slot)],
    )?;
    if let Some(s) = sig {
        db.execute("INSERT INTO slots VALUES (?, ?)", params![slot, s])?;
    }
    if let (Some(f), Some(a)) = (from, at) {
        db.execute("INSERT INTO slots VALUES (?, ?)", params![f, a])?;
    }
    Ok(())
}
