//! Lo que ve la galería: fotos, recetas agrupadas, álbumes y posiciones.
use super::{
    Library, column, edited_folder, pairs,
    slots::{Slot, slot_list},
    under, version, versions,
};
use crate::{
    collection,
    error::Result,
    paths,
    recipe::{self, Recipe},
    util::sha,
};
use rusqlite::OptionalExtension;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

struct Row {
    id: String,
    stem: String,
    raf: bool,
    jpg: bool,
    size: i64,
    mtime: f64,
    jpg_at: i64,
    taken: Option<String>,
    camera: Option<String>,
    lens: Option<String>,
    iso: Option<i64>,
    aperture: Option<f64>,
    shutter: Option<String>,
    focal: Option<f64>,
    warnings: String,
    recipe: Option<String>,
    signature: Option<String>,
    rating: Option<i64>,
    exported: Option<i64>,
    /// Es la versión de otra: `developed` si la reveló la cámara y `edited` si la dejó un editor en su carpeta.
    kind: Option<&'static str>,
}
/// Los JPEG que la cámara reveló de un RAF ya hecho, con el id de su RAF. Llevan otro número, pero la fecha de la toma
/// es la del original y conservan los datos de Fuji. Si hay dos RAF del mismo segundo, no se puede saber de cuál es.
fn in_camera(rows: &[Row]) -> Vec<(String, String)> {
    let place = |p: &Row| {
        let folder = Path::new(&p.stem).parent()?.to_owned();
        Some((folder, p.camera.clone()?, p.taken.clone()?))
    };
    let mut raws: HashMap<_, Vec<&str>> = HashMap::new();
    for p in rows.iter().filter(|p| p.kind.is_none() && p.raf && !p.jpg) {
        if let Some(at) = place(p) {
            raws.entry(at).or_default().push(&p.id);
        }
    }
    rows.iter()
        .filter(|p| p.kind.is_none() && p.jpg && !p.raf && p.recipe.is_some())
        .filter_map(|p| match raws.get(&place(p)?)?.as_slice() {
            [one] => Some((p.id.clone(), (*one).to_owned())),
            _ => None,
        })
        .collect()
}
const COLUMNS: &str = "id, stem, raf IS NOT NULL, jpg IS NOT NULL, size, mtime, taken, camera, lens, iso, aperture, shutter, focal, warnings, recipe, signature, rating, exported, jpg_at";
fn row(r: &rusqlite::Row) -> rusqlite::Result<Row> {
    Ok(Row {
        id: r.get(0)?,
        stem: r.get(1)?,
        raf: r.get(2)?,
        jpg: r.get(3)?,
        size: r.get(4)?,
        mtime: r.get(5)?,
        taken: r.get(6)?,
        camera: r.get(7)?,
        lens: r.get(8)?,
        iso: r.get(9)?,
        aperture: r.get(10)?,
        shutter: r.get(11)?,
        focal: r.get(12)?,
        warnings: r.get(13)?,
        recipe: r.get(14)?,
        signature: r.get(15)?,
        rating: r.get(16)?,
        exported: r.get(17)?,
        jpg_at: r.get(18)?,
        kind: None,
    })
}

/// Palabras clave de una foto para los editores: sus etiquetas y el nombre de su receta.
/// Sin comas ni barras, que Lightroom y Capture One usan para separar.
pub fn keywords(photo: &Value, recipes: &HashMap<&str, &str>) -> Vec<String> {
    let mut out: Vec<String> = photo["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .chain(
            photo["recipe"]
                .as_str()
                .and_then(|r| recipes.get(r).copied()),
        )
        .map(|w| {
            w.replace([',', ';', '|'], " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|w| !w.is_empty())
        .collect();
    out.sort();
    out.dedup();
    out
}
pub fn recipe_names(list: &Value) -> HashMap<&str, &str> {
    list["recipes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| Some((r["id"].as_str()?, r["name"].as_str()?)))
        .collect()
}

impl Library {
    /// Fotos bajo root (None si aún no hay carpeta) y todas las recetas: las vistas ahí y las que tienen nombre.
    pub fn list(&self, root: Option<&Path>) -> Result<Value> {
        let db = self.db();
        let names = pairs(&db, "SELECT signature, name FROM recipes")?;
        let totals: HashSet<String> = column(
            &db,
            "SELECT DISTINCT signature FROM photos WHERE signature IS NOT NULL",
        )?
        .into_iter()
        .collect();
        let slots = slot_list(&db)?;
        let mut chosen: HashSet<String> = names.iter().map(|(s, _)| s.clone()).collect();
        chosen.extend(slots.iter().map(|s| s.signature.clone()));
        let mut rows = match root {
            None => Vec::new(),
            Some(r) => under(&db, r, COLUMNS, false, row)?,
        };
        let edited = edited_folder(&db)?;
        if let (Some(folder), Some(r)) = (&edited, root) {
            if let Some(folder) = paths::within(folder, r) {
                for p in &mut rows {
                    p.kind = Path::new(&p.stem).starts_with(&folder).then_some("edited");
                }
            } else {
                rows.extend(
                    under(&db, folder, COLUMNS, false, row)?
                        .into_iter()
                        .map(|p| Row {
                            kind: Some("edited"),
                            ..p
                        }),
                );
            }
        }
        let mut developed = match root {
            None => HashMap::new(),
            Some(r) => versions::developed(&db, r)?,
        };
        let here: HashSet<String> = rows.iter().map(|p| p.id.clone()).collect();
        let mut one = db.prepare(&format!(
            "SELECT {COLUMNS} FROM photos WHERE id = ? AND missing = 0"
        ))?;
        for id in developed.keys().filter(|id| !here.contains(*id)) {
            rows.extend(one.query_row([id], row).optional()?);
        }
        drop(one);
        for p in rows.iter_mut().filter(|p| developed.contains_key(&p.id)) {
            p.kind = Some("developed");
        }
        let written: HashMap<String, Vec<String>> =
            pairs(&db, "SELECT photo, wanted FROM keywords")?
                .into_iter()
                .filter_map(|(p, w)| Some((p, serde_json::from_str(&w).ok()?)))
                .collect();
        let mut albums: HashMap<String, Vec<i64>> = HashMap::new();
        for r in db
            .prepare("SELECT photo, album FROM album_photos")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        {
            let (p, a): (String, i64) = r?;
            albums.entry(p).or_default().push(a);
        }
        let mut tags: HashMap<String, Vec<String>> = HashMap::new();
        for (p, t) in pairs(&db, "SELECT photo, tag FROM photo_tags ORDER BY tag")? {
            tags.entry(p).or_default().push(t);
        }
        let edits: HashMap<String, String> = pairs(&db, "SELECT photo, settings FROM edits")?
            .into_iter()
            .collect();
        let out: HashMap<String, i64> = db
            .prepare("SELECT photo, at FROM outputs")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let collections = collection::albums(&db)?;
        drop(db);

        struct Group {
            id: String,
            sig: String,
            name: String,
            named: bool,
            settings: Recipe,
            count: usize,
            manual: bool,
        }
        let by_name: HashMap<&str, &str> = names
            .iter()
            .map(|(s, n)| (s.as_str(), n.as_str()))
            .collect();
        let known: HashSet<String> = chosen
            .iter()
            .cloned()
            .chain(rows.iter().filter_map(|r| r.signature.clone()))
            .collect();
        let (mut groups, mut at): (Vec<Group>, HashMap<String, usize>) = Default::default();
        let mut group = |groups: &mut Vec<Group>, sig: &str| -> Result<usize> {
            if let Some(i) = at.get(sig) {
                return Ok(*i);
            }
            let settings = recipe::from_signature(sig)?;
            groups.push(Group {
                id: sha(sig, 12),
                sig: sig.into(),
                name: by_name
                    .get(sig)
                    .map_or_else(|| recipe::default_name(&settings), |n| (*n).into()),
                named: by_name.contains_key(sig),
                settings,
                count: 0,
                manual: !totals.contains(sig),
            });
            at.insert(sig.into(), groups.len() - 1);
            Ok(groups.len() - 1)
        };
        for (sig, _) in &names {
            group(&mut groups, sig)?;
        }
        let mut photos = Vec::with_capacity(rows.len());
        // Los editores quitan los datos de Fuji: una editada toma la receta de su original.
        let mut originals = versions::Originals::default();
        for (jpg, raf) in in_camera(&rows) {
            if let Some(p) = rows.iter_mut().find(|p| p.id == jpg) {
                p.kind = Some("developed");
                developed.insert(jpg, Some(raf));
            }
        }
        rows.sort_by_key(|p| p.kind.is_some());
        for p in rows {
            let own: Option<Recipe> = p
                .recipe
                .as_deref()
                .and_then(|r| serde_json::from_str(r).ok());
            let sig = match (&own, p.signature) {
                (Some(_), Some(s)) if chosen.contains(&s) => Some(s),
                (Some(o), _) => Some(recipe::intended_signature(o, p.iso, &known)),
                _ => None,
            };
            let base = Path::new(&p.stem)
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let (mut of, mut sig) = (developed.remove(&p.id).flatten(), sig);
            if let Some(t) = &p.taken {
                if p.kind.is_none() {
                    originals.add(t, &base, &p.id, sig.as_ref());
                } else if let Some((id, s)) = originals.of(t, &base) {
                    of = of.or_else(|| Some(id.to_owned()));
                    sig = sig.or_else(|| s.cloned());
                }
            }
            let g = match &sig {
                Some(s) => {
                    let i = group(&mut groups, s)?;
                    groups[i].count += 1;
                    Some(&groups[i])
                }
                None => None,
            };
            let reduced = own
                .as_ref()
                .filter(|o| sig.as_ref().is_some_and(|s| *s != recipe::signature(o)))
                .and_then(|o| o.get("dynamicRange").cloned());
            let (stem, edit) = (Path::new(&p.stem), edits.get(&p.id));
            let folder = root
                .and_then(|r| stem.parent()?.strip_prefix(r).ok())
                .map(|f| paths::show(f).replace('\\', "/"))
                .unwrap_or_default();
            let formats: Vec<&str> = [(p.raf, "RAF"), (p.jpg, "JPG")]
                .into_iter()
                .filter(|f| f.0)
                .map(|f| f.1)
                .collect();
            photos.push(json!({
                "id": p.id, "name": base, "folder": folder, "edited": p.kind.is_some(), "kind": p.kind, "of": of,
                "version": version(p.size, p.mtime, p.jpg_at, edit.map(String::as_str)), "formats": formats,
                "taken": p.taken, "camera": p.camera, "lens": p.lens, "iso": p.iso, "aperture": p.aperture.map(recipe::num), "shutter": p.shutter, "focal": p.focal.map(recipe::num),
                "warnings": serde_json::from_str::<Value>(&p.warnings).unwrap_or_else(|_| json!([])), "recipe": g.map(|g| &g.id),
                "edit": edit.and_then(|e| serde_json::from_str::<Value>(e).ok()), "albums": albums.remove(&p.id).unwrap_or_default(), "tags": tags.remove(&p.id).unwrap_or_default(),
                "reducedRange": reduced, "rating": p.rating.unwrap_or(0), "ratingPending": p.raf && p.rating.is_some() && p.rating != p.exported,
            }));
        }
        // Exportar una versión cuenta para todo el disparo: vale la fecha más reciente de todas.
        let shot = |p: &Value| {
            p["of"]
                .as_str()
                .or(p["id"].as_str())
                .unwrap_or("")
                .to_owned()
        };
        let mut last: HashMap<String, i64> = HashMap::new();
        for p in &photos {
            if let Some(at) = p["id"].as_str().and_then(|id| out.get(id)) {
                let seen = last.entry(shot(p)).or_insert(*at);
                *seen = (*seen).max(*at);
            }
        }
        for p in &mut photos {
            p["out"] = json!(last.get(&shot(p)));
        }
        groups.sort_by_key(|g| std::cmp::Reverse(g.count));
        // Dos recetas sin nombre pueden coincidir en simulación y WB: aclara la diferencia.
        let mut first: HashMap<String, Recipe> = HashMap::new();
        for g in groups.iter_mut().filter(|g| !g.named) {
            if let Some(base) = first.get(&g.name) {
                g.name = format!("{} ({})", g.name, recipe::difference(&g.settings, base));
            } else {
                first.insert(g.name.clone(), g.settings.clone());
            }
        }
        let names: HashMap<&str, &str> = groups
            .iter()
            .map(|g| (g.id.as_str(), g.name.as_str()))
            .collect();
        for p in &mut photos {
            // Sin estrellas ni etiquetas no hay nada que guardar: la receta sola no cuenta como cambio.
            let rating = p["ratingPending"] == true;
            let old = p["id"].as_str().and_then(|id| written.get(id));
            let touched = p["rating"] != 0
                || p["tags"].as_array().is_some_and(|t| !t.is_empty())
                || old.is_some();
            let raf = p["formats"]
                .as_array()
                .is_some_and(|f| f.contains(&json!("RAF")));
            let words = raf && touched && old.map_or(&[][..], Vec::as_slice) != keywords(p, &names);
            p["pending"] = json!(rating || words);
        }
        let recipes: Vec<Value> = groups.into_iter().map(|g| json!({ "id": g.id, "signature": g.sig, "name": g.name, "named": g.named, "settings": g.settings, "count": g.count, "manual": g.manual })).collect();
        Ok(
            json!({ "root": root.map(paths::show), "edited": edited.as_deref().map(paths::show), "photos": photos, "recipes": recipes, "slots": slots.iter().map(Slot::json).collect::<Vec<_>>(), "albums": collections }),
        )
    }
}
