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
use rusqlite::{Connection, OptionalExtension};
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

/// De qué foto es cada versión revelada en la cámara, si se sabe.
type Developed = HashMap<String, Option<String>>;

/// Las fotos bajo `root` y sus versiones, con los originales delante.
fn rows(db: &Connection, root: &Path, edited: Option<&Path>) -> Result<(Vec<Row>, Developed)> {
    let mut rows = under(db, root, COLUMNS, false, row)?;
    if let Some(folder) = edited {
        if let Some(folder) = paths::within(folder, root) {
            for p in &mut rows {
                p.kind = Path::new(&p.stem).starts_with(&folder).then_some("edited");
            }
        } else {
            let outside = under(db, folder, COLUMNS, false, row)?;
            rows.extend(outside.into_iter().map(|p| Row {
                kind: Some("edited"),
                ..p
            }));
        }
    }
    let mut developed = versions::developed(db, root)?;
    let here: HashSet<String> = rows.iter().map(|p| p.id.clone()).collect();
    let mut one = db.prepare(&format!(
        "SELECT {COLUMNS} FROM photos WHERE id = ? AND missing = 0"
    ))?;
    for id in developed.keys().filter(|id| !here.contains(*id)) {
        rows.extend(one.query_row([id], row).optional()?);
    }
    for p in rows.iter_mut().filter(|p| developed.contains_key(&p.id)) {
        p.kind = Some("developed");
    }
    for (jpg, raf) in in_camera(&rows) {
        if let Some(p) = rows.iter_mut().find(|p| p.id == jpg) {
            p.kind = Some("developed");
            developed.insert(jpg, Some(raf));
        }
    }
    rows.sort_by_key(|p| p.kind.is_some());
    Ok((rows, developed))
}

/// Lo que guarda la biblioteca de cada foto, por su id.
struct Kept {
    /// Palabras clave ya escritas en su `.xmp`.
    written: HashMap<String, Vec<String>>,
    albums: HashMap<String, Vec<i64>>,
    tags: HashMap<String, Vec<String>>,
    edits: HashMap<String, String>,
    /// Cuándo se exportó por última vez.
    out: HashMap<String, i64>,
}
impl Kept {
    fn read(db: &Connection) -> Result<Self> {
        let numbers = |sql: &str| -> Result<Vec<(String, i64)>> {
            Ok(db
                .prepare(sql)?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?)
        };
        let mut albums: HashMap<String, Vec<i64>> = HashMap::new();
        for (p, a) in numbers("SELECT photo, album FROM album_photos")? {
            albums.entry(p).or_default().push(a);
        }
        let mut tags: HashMap<String, Vec<String>> = HashMap::new();
        for (p, t) in pairs(db, "SELECT photo, tag FROM photo_tags ORDER BY tag")? {
            tags.entry(p).or_default().push(t);
        }
        Ok(Self {
            written: pairs(db, "SELECT photo, wanted FROM keywords")?
                .into_iter()
                .filter_map(|(p, w)| Some((p, serde_json::from_str(&w).ok()?)))
                .collect(),
            albums,
            tags,
            edits: pairs(db, "SELECT photo, settings FROM edits")?
                .into_iter()
                .collect(),
            out: numbers("SELECT photo, at FROM outputs")?
                .into_iter()
                .collect(),
        })
    }
}

struct Group {
    id: String,
    sig: String,
    name: String,
    named: bool,
    settings: Recipe,
    count: usize,
    /// No la lleva ninguna foto: se creó a mano o vino de la cámara.
    manual: bool,
}
/// Las recetas que salen en la lista, en el orden en que aparecen.
struct Groups {
    list: Vec<Group>,
    at: HashMap<String, usize>,
    names: HashMap<String, String>,
    /// Las que lleva alguna foto de la biblioteca, esté o no bajo la carpeta abierta.
    seen: HashSet<String>,
}
impl Groups {
    /// Empieza con las que tienen nombre.
    fn new(names: Vec<(String, String)>, seen: HashSet<String>) -> Result<Self> {
        let mut all = Self {
            list: Vec::new(),
            at: HashMap::new(),
            names: names.iter().cloned().collect(),
            seen,
        };
        for (sig, _) in &names {
            all.of(sig)?;
        }
        Ok(all)
    }
    fn of(&mut self, sig: &str) -> Result<&mut Group> {
        let i = match self.at.get(sig) {
            Some(i) => *i,
            None => {
                let settings = recipe::from_signature(sig)?;
                let name = self.names.get(sig);
                self.list.push(Group {
                    id: sha(sig, 12),
                    sig: sig.into(),
                    named: name.is_some(),
                    name: name
                        .cloned()
                        .unwrap_or_else(|| recipe::default_name(&settings)),
                    settings,
                    count: 0,
                    manual: !self.seen.contains(sig),
                });
                self.at.insert(sig.into(), self.list.len() - 1);
                self.list.len() - 1
            }
        };
        Ok(&mut self.list[i])
    }
    /// Las más usadas primero. Dos sin nombre pueden coincidir en simulación y WB: aclara la diferencia.
    fn finish(mut self) -> Vec<Group> {
        self.list.sort_by_key(|g| std::cmp::Reverse(g.count));
        let mut first: HashMap<String, Recipe> = HashMap::new();
        for g in self.list.iter_mut().filter(|g| !g.named) {
            if let Some(base) = first.get(&g.name) {
                g.name = format!("{} ({})", g.name, recipe::difference(&g.settings, base));
            } else {
                first.insert(g.name.clone(), g.settings.clone());
            }
        }
        self.list
    }
}

/// Exportar una versión cuenta para todo el disparo: vale la fecha más reciente de todas.
fn mark_exported(photos: &mut [Value], out: &HashMap<String, i64>) {
    let shot = |p: &Value| {
        p["of"]
            .as_str()
            .or(p["id"].as_str())
            .unwrap_or("")
            .to_owned()
    };
    let mut last: HashMap<String, i64> = HashMap::new();
    for p in photos.iter() {
        if let Some(at) = p["id"].as_str().and_then(|id| out.get(id)) {
            let seen = last.entry(shot(p)).or_insert(*at);
            *seen = (*seen).max(*at);
        }
    }
    for p in photos {
        p["out"] = json!(last.get(&shot(p)));
    }
}
/// Las que tienen estrellas o palabras clave sin guardar en su `.xmp`.
fn mark_pending(photos: &mut [Value], groups: &[Group], written: &HashMap<String, Vec<String>>) {
    let names: HashMap<&str, &str> = groups
        .iter()
        .map(|g| (g.id.as_str(), g.name.as_str()))
        .collect();
    for p in photos {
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
}

impl Library {
    /// Fotos bajo root (None si aún no hay carpeta) y todas las recetas: las vistas ahí y las que tienen nombre.
    pub fn list(&self, root: Option<&Path>) -> Result<Value> {
        let db = self.db();
        let names = pairs(&db, "SELECT signature, name FROM recipes")?;
        let seen: HashSet<String> = column(
            &db,
            "SELECT DISTINCT signature FROM photos WHERE signature IS NOT NULL",
        )?
        .into_iter()
        .collect();
        let slots = slot_list(&db)?;
        let edited = edited_folder(&db)?;
        let (rows, mut developed) = match root {
            None => Default::default(),
            Some(r) => rows(&db, r, edited.as_deref())?,
        };
        let mut kept = Kept::read(&db)?;
        let albums = collection::albums(&db)?;
        drop(db);

        // Las elegidas por el usuario mandan sobre la que se deduce de la foto.
        let chosen: HashSet<String> = names
            .iter()
            .map(|(s, _)| s.clone())
            .chain(slots.iter().map(|s| s.signature.clone()))
            .collect();
        let known: HashSet<String> = chosen
            .iter()
            .cloned()
            .chain(rows.iter().filter_map(|r| r.signature.clone()))
            .collect();
        let mut groups = Groups::new(names, seen)?;
        let mut photos = Vec::with_capacity(rows.len());
        // Los editores quitan los datos de Fuji: una editada toma la receta de su original.
        let mut originals = versions::Originals::default();
        for p in rows {
            let own: Option<Recipe> = p
                .recipe
                .as_deref()
                .and_then(|r| serde_json::from_str(r).ok());
            let mut sig = match (&own, p.signature) {
                (Some(_), Some(s)) if chosen.contains(&s) => Some(s),
                (Some(o), _) => Some(recipe::intended_signature(o, p.iso, &known)),
                _ => None,
            };
            let stem = Path::new(&p.stem);
            let base = stem
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let mut of = developed.remove(&p.id).flatten();
            if let Some(t) = &p.taken {
                if p.kind.is_none() {
                    originals.add(t, &base, &p.id, sig.as_ref());
                } else if let Some((id, s)) = originals.of(t, &base) {
                    of = of.or_else(|| Some(id.to_owned()));
                    sig = sig.or_else(|| s.cloned());
                }
            }
            let group = match &sig {
                Some(s) => {
                    let g = groups.of(s)?;
                    g.count += 1;
                    Some(g.id.clone())
                }
                None => None,
            };
            let reduced = own
                .as_ref()
                .filter(|o| sig.as_ref().is_some_and(|s| *s != recipe::signature(o)))
                .and_then(|o| o.get("dynamicRange").cloned());
            let edit = kept.edits.get(&p.id);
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
                "warnings": serde_json::from_str::<Value>(&p.warnings).unwrap_or_else(|_| json!([])), "recipe": group,
                "edit": edit.and_then(|e| serde_json::from_str::<Value>(e).ok()),
                "albums": kept.albums.remove(&p.id).unwrap_or_default(), "tags": kept.tags.remove(&p.id).unwrap_or_default(),
                "reducedRange": reduced, "rating": p.rating.unwrap_or(0), "ratingPending": p.raf && p.rating.is_some() && p.rating != p.exported,
            }));
        }
        let groups = groups.finish();
        mark_exported(&mut photos, &kept.out);
        mark_pending(&mut photos, &groups, &kept.written);
        let recipes: Vec<Value> = groups.into_iter().map(|g| json!({ "id": g.id, "signature": g.sig, "name": g.name, "named": g.named, "settings": g.settings, "count": g.count, "manual": g.manual })).collect();
        Ok(json!({
            "root": root.map(paths::show), "edited": edited.as_deref().map(paths::show), "photos": photos, "recipes": recipes,
            "slots": slots.iter().map(Slot::json).collect::<Vec<_>>(), "albums": albums,
        }))
    }
}
