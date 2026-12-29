//! Lo que ve la galería: fotos, recetas agrupadas, álbumes y posiciones.
use super::{
    Library, column, edit_tag, pairs,
    slots::{Slot, slot_list},
    under,
};
use crate::{
    collection,
    error::Result,
    paths,
    recipe::{self, Recipe},
    util::sha,
};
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
        let rows = match root {
            None => Vec::new(),
            Some(r) => under(
                &db,
                r,
                "id, stem, raf IS NOT NULL, jpg IS NOT NULL, size, mtime, taken, camera, lens, iso, aperture, shutter, focal, warnings, recipe, signature, rating, exported",
                false,
                |r| {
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
                    })
                },
            )?,
        };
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
                "id": p.id, "name": stem.file_name().unwrap_or_default().to_string_lossy(), "folder": folder,
                "version": format!("{}-{}{}", p.size, p.mtime.round() as i64, edit_tag(edit.map(String::as_str))), "formats": formats,
                "taken": p.taken, "camera": p.camera, "lens": p.lens, "iso": p.iso, "aperture": p.aperture.map(recipe::num), "shutter": p.shutter, "focal": p.focal.map(recipe::num),
                "warnings": serde_json::from_str::<Value>(&p.warnings).unwrap_or_else(|_| json!([])), "recipe": g.map(|g| &g.id),
                "edit": edit.and_then(|e| serde_json::from_str::<Value>(e).ok()), "albums": albums.remove(&p.id).unwrap_or_default(), "tags": tags.remove(&p.id).unwrap_or_default(),
                "reducedRange": reduced, "rating": p.rating.unwrap_or(0), "pending": p.raf && p.rating.is_some() && p.rating != p.exported,
            }));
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
        let recipes: Vec<Value> = groups.into_iter().map(|g| json!({ "id": g.id, "signature": g.sig, "name": g.name, "named": g.named, "settings": g.settings, "count": g.count, "manual": g.manual })).collect();
        Ok(
            json!({ "root": root.map(paths::show), "photos": photos, "recipes": recipes, "slots": slots.iter().map(Slot::json).collect::<Vec<_>>(), "albums": collections }),
        )
    }
}
