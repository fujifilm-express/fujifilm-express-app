//! Todo lo que genera ficheros: vistas previas, retoques, JPEG exportados y puntuaciones en XMP.
use super::{
    Library, Ready, edit_tag,
    layouts::title,
    list::{keywords, recipe_names},
};
use crate::{
    canvas::{self, Canvas},
    darkroom::{self, Darkroom},
    detail,
    develop::{self, Edit},
    editors,
    error::{Error, Result, err},
    exif,
    masks::{self, Maps},
    paths,
    raw::{self, Negative},
    raw_layers,
    rgb::{self, Rgb},
    segment::{self, Map},
    util::{lock, write_atomic},
    xmp,
};
use rayon::prelude::*;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

/// El lado largo de las vistas previas grandes.
const SCREEN: usize = 2400;
/// En cuántas franjas va a la pantalla la foto revelada del RAF.
const STRIPS: usize = 8;
/// Cuántos RAF leídos se guardan: cada uno ocupa unos 50 MB.
const NEGATIVES: usize = 3;
const NO_RAF: &str = "No encuentro el RAF de esta foto, y su retoque parte de él";

impl Library {
    /// Escribe en NOMBRE.xmp, junto al RAF, las estrellas y las palabras clave (etiquetas y receta). El RAF no se toca.
    /// Sin `only`, las fotos con cambios pendientes; con `only`, esas aunque no tengan estrellas.
    pub fn export_xmp(&self, root: &Path, only: Option<&[String]>) -> Result<Value> {
        let list = self.list(Some(root))?;
        let names = recipe_names(&list);
        let (mut written, mut errors) = (0, Vec::new());
        for p in list["photos"].as_array().into_iter().flatten() {
            let id = p["id"].as_str().unwrap_or("");
            let chosen = only.map_or(p["pending"] == true, |o| o.iter().any(|x| x == id));
            if !chosen {
                continue;
            }
            match self.write_xmp(id, &keywords(p, &names)) {
                Ok(w) => written += w as i64,
                Err(e) => errors.push(format!("{}: {e}", p["name"].as_str().unwrap_or(""))),
            }
        }
        Ok(json!({ "written": written, "errors": errors }))
    }
    fn write_xmp(&self, id: &str, wanted: &[String]) -> Result<bool> {
        let (stem, rating, raf): (String, Option<i64>, bool) = self.db().query_row(
            "SELECT stem, rating, raf IS NOT NULL FROM photos WHERE id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        if !raf {
            return Ok(false);
        }
        let mine: Vec<String> = self
            .db()
            .query_row("SELECT added FROM keywords WHERE photo = ?", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .and_then(|a| serde_json::from_str(&a).ok())
            .unwrap_or_default();
        // Solo se quitan palabras que puso la app; las del editor se respetan.
        let (kept, remove): (Vec<_>, Vec<_>) = mine.into_iter().partition(|w| wanted.contains(w));
        let file = PathBuf::from(format!("{stem}.xmp"));
        let write = rating.unwrap_or(0) != 0 || !wanted.is_empty() || file.exists();
        let mut added = Vec::new();
        if write {
            added = xmp::write(&file, rating, wanted, &remove)?;
        }
        for k in kept {
            if !added.contains(&k) {
                added.push(k);
            }
        }
        let db = self.db();
        db.execute(
            "UPDATE photos SET exported = rating WHERE id = ? AND rating IS ?",
            params![id, rating],
        )?;
        db.execute(
            "INSERT INTO keywords VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET wanted = excluded.wanted, added = excluded.added",
            params![id, json!(wanted).to_string(), json!(added).to_string()],
        )?;
        Ok(write)
    }
    /// Abre fotos en Lightroom o Capture One. Si se pide, antes guarda sus estrellas y palabras clave.
    pub fn send(&self, root: &Path, b: &Value) -> Result<Value> {
        let ids: Vec<String> = serde_json::from_value(b["photos"].clone())?;
        let editor = editors::get(b["editor"].as_str().unwrap_or(""))?;
        let files = ids
            .iter()
            .map(|id| self.file(id))
            .collect::<Result<Vec<_>>>()?;
        editors::check(&files)?;
        let xmp = if b["xmp"] == true {
            self.export_xmp(root, Some(&ids))?
        } else {
            json!({ "written": 0, "errors": [] })
        };
        // El editor lee el XMP al importar: si falta alguno, mejor que se decida antes de abrirlo.
        if xmp["errors"].as_array().is_none_or(Vec::is_empty) {
            editor.open(&files)?;
            return Ok(json!({ "sent": files.len(), "written": xmp["written"], "errors": [] }));
        }
        Ok(json!({ "sent": 0, "written": xmp["written"], "errors": xmp["errors"] }))
    }

    /// Lo que cubre una selección automática, `sky`, `subject` o un objeto señalado, para la vista previa del retoque.
    /// Con `object` solo mira la foto, para que señalar después sea inmediato.
    pub fn selection(&self, id: &str, what: &str) -> Result<Vec<u8>> {
        let (file, stamp) = self.picture(id, true)?;
        let jpeg = exif::read_jpeg(&file)?;
        if what == "object" {
            return self.look(id, &stamp, &jpeg).map(|_| Vec::new());
        }
        let map = self.found_in(id, &jpeg, what)?;
        if !map.found(what) {
            return err(match what {
                "sky" => "No encuentro cielo en esta foto",
                "subject" => "No encuentro un sujeto claro en esta foto",
                _ => "No encuentro un objeto ahí. Prueba a rodearlo con un recuadro",
            });
        }
        Ok(map.bytes())
    }

    /// Mira una foto para señalar objetos. Si dos lo piden a la vez, el segundo espera al primero.
    fn look(&self, id: &str, stamp: &str, jpeg: &[u8]) -> Result<super::Seen> {
        let key = format!("{id}-{stamp}");
        let mut last = lock(&self.seen);
        if let Some((k, seen)) = last.as_ref()
            && *k == key
        {
            return Ok(seen.clone());
        }
        let img = develop::search_view(jpeg)?;
        let look = segment::look(&img)?;
        let seen = Arc::new((img, look));
        *last = Some((key, seen.clone()));
        Ok(seen)
    }
    /// Lo que la app encuentra en una foto. No depende del retoque, así que se guarda con las vistas previas.
    fn found_in(&self, id: &str, jpeg: &[u8], what: &str) -> Result<Map> {
        let (_, stamp) = self.picture(id, true)?;
        // El número cambia con los modelos y con cómo se ajusta el borde.
        let out = self.cache.join(format!("{id}-{stamp}-{what}2.map"));
        if let Some(map) = fs::read(&out).ok().and_then(|d| Map::unpack(&d)) {
            return Ok(map);
        }
        let map = match segment::spot(what) {
            Some(at) => {
                let seen = self.look(id, &stamp, jpeg)?;
                segment::pick(&seen.1, &seen.0, &at)?
            }
            None => develop::selection(jpeg, what)?,
        };
        write_atomic(&out, &map.pack())?;
        Ok(map)
    }
    /// Revela una foto de la biblioteca, sin buscar otra vez el cielo o el sujeto.
    pub(super) fn develop(
        &self,
        id: &str,
        jpeg: &[u8],
        edit: Option<&Edit>,
        max: usize,
    ) -> Result<Rgb> {
        let mut maps = Maps::new();
        for what in edit.into_iter().flat_map(masks::wanted) {
            if !maps.contains_key(what) {
                maps.insert(what.to_owned(), self.found_in(id, jpeg, what)?);
            }
        }
        let second = edit.map(|e| self.overlay(e)).transpose()?.flatten();
        let o = exif::orientation(jpeg);
        let Some(e) = edit.filter(|e| e.contains_key("raw")) else {
            let photo = (Rgb::from_jpeg(jpeg)?, o);
            return develop::develop_with(photo, edit, max, maps, second.as_deref());
        };
        maps.retain(|what, map| map.found(what));
        let lit = raw_layers::lit(e);
        let (print, tones) = self.print_raw(id, jpeg, e, (&lit, &maps), raw::side(e, max))?;
        let rest = raw_layers::after(e, &tones);
        maps.extend(
            tones
                .into_iter()
                .map(|(i, map)| (format!("{}{i}", raw_layers::TONES), map)),
        );
        develop::develop_with((print, 1), Some(&rest), max, maps, second.as_deref())
    }
    /// El RAF de una foto, ya derecho, con la luz de su retoque y de sus capas.
    fn print_raw(
        &self,
        id: &str,
        jpeg: &[u8],
        e: &Edit,
        (lit, maps): (&[(usize, Value)], &Maps),
        side: usize,
    ) -> Result<(Rgb, Vec<(usize, Map)>)> {
        let ready = self.negative(id, jpeg, side)?;
        ready.0.print_layers(&ready.1, e, lit, maps)
    }
    /// El RAF de una foto, ya derecho, y cómo la imprime la cámara. Guarda los últimos que se leen para la pantalla.
    fn negative(&self, id: &str, jpeg: &[u8], side: usize) -> Result<Ready> {
        let key = format!("{id}-{}", self.picture(id, true)?.1);
        let known = || {
            let mut all = lock(&self.negatives);
            let at = all.iter().position(|(k, _)| side <= SCREEN && *k == key)?;
            let last = all.remove(at);
            let ready = last.1.clone();
            all.push(last);
            Some(ready)
        };
        if let Some(ready) = known() {
            return Ok(ready);
        }
        let _one = lock(&self.reading);
        // Puede que se estuviera leyendo justo este.
        if let Some(ready) = known() {
            return Ok(ready);
        }
        let file = self.raf(id).ok().filter(|f| f.is_file());
        let file = file.ok_or_else(|| Error::new(NO_RAF))?;
        let negative = Negative::read(&fs::read(file)?, side)?;
        let look = negative.look(&Rgb::from_jpeg(jpeg)?)?;
        let ready = Arc::new((negative.oriented(exif::orientation(jpeg)), look));
        if side == SCREEN {
            let mut all = lock(&self.negatives);
            if all.len() >= NEGATIVES {
                all.remove(0);
            }
            all.push((key, ready.clone()));
        }
        Ok(ready)
    }
    /// Lee el RAF de la foto que se va a retocar después, para que al llegar a ella no haya que esperar.
    pub fn raw_ahead(&self, id: &str) -> Result<()> {
        let jpeg = exif::read_jpeg(&self.picture(id, true)?.0)?;
        self.negative(id, &jpeg, SCREEN).map(|_| ())
    }
    /// La foto que se retoca cuando se parte del RAF, con su luz y la de sus capas ya puestas, y a qué tonos afecta cada capa.
    /// Con `whole` sale al tamaño que basta para verla entera.
    /// Va en franjas, que se comprimen y se leen a la vez: el tamaño de la cabecera en cuatro bytes, la cabecera y los trozos seguidos.
    pub fn raw_base(&self, id: &str, light: &Value, whole: bool) -> Result<Vec<u8>> {
        let mut all = light.clone();
        let list = all.get_mut("masks").map(Value::take).unwrap_or_default();
        let (e, lit) = (
            develop::clean(&all)?.unwrap_or_default(),
            raw_layers::asked(&list)?,
        );
        let jpeg = exif::read_jpeg(&self.picture(id, true)?.0)?;
        let mut maps = Maps::new();
        for what in lit.iter().flat_map(|(_, m)| masks::sought(m)) {
            if !maps.contains_key(what) {
                maps.insert(what.to_owned(), self.found_in(id, &jpeg, what)?);
            }
        }
        maps.retain(|what, map| map.found(what));
        let ready = self.negative(id, &jpeg, SCREEN)?;
        let negative = if whole { ready.0.whole() } else { &ready.0 };
        let (print, tones) = negative.print_layers(&ready.1, &e, &lit, &maps)?;
        // Un múltiplo de 16 filas, que es lo que comprime junto un JPEG: así no se nota dónde se unen.
        let rows = print.h.div_ceil(STRIPS).next_multiple_of(16);
        let strips: Vec<Vec<u8>> = (0..print.h.div_ceil(rows))
            .into_par_iter()
            .map(|i| {
                let y = i * rows;
                let strip = print.part((0, y, print.w, rows.min(print.h - y)));
                strip.jpeg(92, false, None)
            })
            .collect::<Result<_>>()?;
        let tones: Vec<(usize, Vec<u8>)> = tones.iter().map(|(i, map)| (*i, map.bytes())).collect();
        let head = json!({
            "w": print.w, "h": print.h, "rows": rows,
            "strips": strips.iter().map(Vec::len).collect::<Vec<_>>(),
            "tones": tones.iter().map(|(i, map)| [*i, map.len()]).collect::<Vec<_>>(),
        })
        .to_string();
        let mut out = (head.len() as u32).to_le_bytes().to_vec();
        out.extend(head.as_bytes());
        for part in strips.iter().chain(tones.iter().map(|t| &t.1)) {
            out.extend(part);
        }
        Ok(out)
    }
    /// Quita de un retoque lo que no se puede enseñar ahora: la segunda foto o el RAF, si faltan. Cierto si faltaba algo.
    fn without_missing(&self, id: &str, e: &mut Edit) -> bool {
        let double = self.overlay(e).is_err() && e.remove("double").is_some();
        let raw = e.contains_key("raw") && !self.raf(id).is_ok_and(|f| f.is_file());
        if raw {
            e.remove("raw");
        }
        double || raw
    }
    /// El JPEG de la segunda foto de una doble exposición. Va como salió de la cámara, sin su retoque.
    fn overlay(&self, edit: &Edit) -> Result<Option<Vec<u8>>> {
        let Some(id) = edit.get("double").and_then(|d| d["photo"].as_str()) else {
            return Ok(None);
        };
        self.picture(id, true)
            .and_then(|(file, _)| exif::read_jpeg(&file))
            .map(Some)
            .map_err(|_| Error::new("Falta la segunda foto de la doble exposición"))
    }

    fn edit_of(&self, id: &str) -> Result<Option<String>> {
        Ok(self
            .db()
            .query_row("SELECT settings FROM edits WHERE photo = ?", [id], |r| {
                r.get(0)
            })
            .optional()?)
    }
    pub(super) fn edit(&self, id: &str) -> Result<Option<Edit>> {
        Ok(self
            .edit_of(id)?
            .and_then(|e| serde_json::from_str(&e).ok()))
    }
    /// Guarda el retoque de una foto (null lo quita). El original no cambia: son solo ajustes.
    pub fn save_edit(&self, id: &str, input: &Value) -> Result<Value> {
        self.file(id)?;
        let edit = develop::clean(input)?;
        let text = edit.as_ref().map(|e| Value::Object(e.clone()).to_string());
        match &text {
            Some(t) => self.db().execute("INSERT INTO edits VALUES (?, ?) ON CONFLICT DO UPDATE SET settings = excluded.settings", [id, t])?,
            None => self.db().execute("DELETE FROM edits WHERE photo = ?", [id])?,
        };
        // Las vistas de retoques anteriores ya no sirven.
        let keep = edit_tag(text.as_deref());
        for f in fs::read_dir(&self.cache)?.flatten() {
            let n = f.file_name().to_string_lossy().into_owned();
            if n.starts_with(&format!("{id}-"))
                && n.contains("-e")
                && (keep.is_empty() || !n.contains(&format!("{keep}-")))
            {
                let _ = fs::remove_file(f.path());
            }
        }
        Ok(json!({ "edit": edit }))
    }
    /// Aplica la luz, el color y las máscaras automáticas de un retoque a varias fotos, respetando lo propio de cada una.
    /// Devuelve cómo estaban, para poder deshacerlo.
    pub fn paste_look(&self, b: &Value) -> Result<Value> {
        let photos = b["photos"]
            .as_array()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| Error::new("Elige alguna foto"))?;
        let look = develop::portable(develop::clean(&b["edit"])?.unwrap_or_default());
        // Se prepara todo antes de guardar nada: si una foto falla, las demás no cambian.
        let mut ready = Vec::new();
        for p in photos {
            let id = p.as_str().unwrap_or("");
            self.file(id)?;
            let own = self.edit(id)?;
            let mut mixed = develop::restyle(own.clone().unwrap_or_default(), &look);
            // Una foto que solo tiene RAF parte de él, como al abrirla para retocar.
            let alone = own.is_none() && exif::is_raf(&self.picture(id, false)?.0);
            if alone || b["edit"]["raw"] == true && self.raf(id).is_ok() {
                mixed.insert("raw".into(), json!(true));
            }
            let mixed = Value::Object(mixed);
            develop::clean(&mixed)?;
            ready.push((id, own, mixed));
        }
        let mut before = Vec::new();
        for (id, own, mixed) in ready {
            self.save_edit(id, &mixed)?;
            before.push(json!({ "id": id, "edit": own }));
        }
        Ok(json!({ "changed": before.len(), "before": before }))
    }

    /// Retoques guardados con nombre.
    pub fn looks(&self) -> Result<Value> {
        let db = self.db();
        let mut q =
            db.prepare("SELECT id, name, settings FROM looks ORDER BY name COLLATE NOCASE, id")?;
        let rows = q.query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        let mut looks = Vec::new();
        for row in rows {
            let (id, name, settings) = row?;
            let edit: Value = serde_json::from_str(&settings).unwrap_or_default();
            looks.push(
                json!({ "id": id, "name": name, "edit": edit, "mark": edit_tag(Some(&settings)) }),
            );
        }
        Ok(json!({ "looks": looks }))
    }
    /// Cuál de los estilos lleva una foto: su número, 0 si no lleva ninguno o null si tiene un retoque propio.
    pub fn look_of(&self, id: &str) -> Result<Value> {
        self.file(id)?;
        let own = develop::portable(self.edit(id)?.unwrap_or_default());
        if own.is_empty() {
            return Ok(json!({ "look": 0 }));
        }
        let own = Value::Object(own);
        let all = self.looks()?;
        let same = all["looks"]
            .as_array()
            .and_then(|l| l.iter().find(|l| l["edit"] == own));
        Ok(json!({ "look": same.map(|l| &l["id"]) }))
    }
    /// Cómo quedaría una foto con un estilo, en pequeño y sin cambiarla. El 0 le quita el que tenga.
    pub fn look_preview(&self, id: &str, look: i64) -> Result<Vec<u8>> {
        let look: Edit = if look == 0 {
            Edit::new()
        } else {
            let settings: Option<String> = self
                .db()
                .query_row("SELECT settings FROM looks WHERE id = ?", [look], |r| {
                    r.get(0)
                })
                .optional()?;
            let settings = settings.ok_or_else(|| Error::status(404, "Ese estilo ya no existe"))?;
            serde_json::from_str(&settings)?
        };
        let edit = develop::restyle(self.edit(id)?.unwrap_or_default(), &look);
        // El cielo y el sujeto se buscan en la foto entera, como al exportar; el resto sale de una vista reducida.
        let mut maps = Maps::new();
        for what in masks::wanted(&edit) {
            if !maps.contains_key(what) {
                let jpeg = exif::read_jpeg(&self.picture(id, true)?.0)?;
                maps.insert(what.to_owned(), self.found_in(id, &jpeg, what)?);
            }
        }
        let base = self
            .preview(id, "base")?
            .ok_or_else(|| Error::status(404, "No existe"))?;
        // Si falta, se ve sin ella: aquí solo se compara el color.
        let second = self.overlay(&edit).ok().flatten();
        let base = (Rgb::from_jpeg(&base)?, exif::orientation(&base));
        develop::develop_with(base, Some(&edit), 320, maps, second.as_deref())?
            .jpeg(80, false, None)
    }
    /// Guarda un retoque con nombre. Solo cambia uno que ya exista si `replaces` lo señala.
    pub fn save_look(&self, b: &Value) -> Result<Value> {
        let name = title(b)?;
        let look = develop::portable(develop::clean(&b["edit"])?.unwrap_or_default());
        if look.is_empty() {
            return err("Este retoque no tiene luz ni color que guardar");
        }
        let text = Value::Object(look).to_string();
        let db = self.db();
        if let Some(id) = b["replaces"].as_i64() {
            if db.execute(
                "UPDATE looks SET name = ?, settings = ? WHERE id = ?",
                params![name, text, id],
            )? == 0
            {
                return err("Ese estilo ya no existe");
            }
            return Ok(json!({ "id": id }));
        }
        db.execute(
            "INSERT INTO looks (name, settings) VALUES (?, ?)",
            params![name, text],
        )?;
        Ok(json!({ "id": db.last_insert_rowid() }))
    }
    /// Olvida un estilo. Las fotos en las que se usó no cambian.
    pub fn delete_look(&self, b: &Value) -> Result<Value> {
        if self
            .db()
            .execute("DELETE FROM looks WHERE id = ?", [b["id"].as_i64()])?
            == 0
        {
            return err("Ese estilo ya no existe");
        }
        Ok(json!({ "ok": true }))
    }
    /// Exporta un JPEG con el retoque aplicado y los datos de la toma. `box` lo encaja en una medida sin recortar,
    /// `paper` y `fit` lo ponen en una hoja a 300 ppp y `crisp` lo afina al tamaño final. Si el nombre existe, añade _2, _3…
    pub fn export_photo(&self, b: &Value) -> Result<Value> {
        let id = b["id"].as_str().unwrap_or("");
        let (file, _) = self.picture(id, true)?;
        let quality = b
            .get("quality")
            .map_or(Some(92), Value::as_i64)
            .filter(|q| (50..=100).contains(q))
            .ok_or_else(|| Error::new("Calidad no válida"))? as u8;
        let max = match b.get("maxSize") {
            None | Some(Value::Null) => usize::MAX,
            Some(v) => v
                .as_u64()
                .filter(|m| (200..=20000).contains(m))
                .ok_or_else(|| Error::new("Tamaño no válido"))? as usize,
        };
        let folder = export_folder(b)?;
        let jpeg = exif::read_jpeg(&file)?;
        let edit = self.edit(id)?;
        let mut img = self.develop(id, &jpeg, edit.as_ref(), max)?;
        let long = |v: &Value| {
            v.as_array()?
                .iter()
                .filter_map(Value::as_f64)
                .reduce(f64::max)
        };
        let wanted = match (long(&b["paper"]), long(&b["box"])) {
            (Some(mm), _) => (mm / 25.4 * f64::from(rgb::DPI)) as usize,
            (_, Some(side)) => side as usize,
            _ => max,
        };
        // El JPEG de dentro del RAF tiene la mitad de puntos. Si no llega y el RAF se puede revelar, sale de él.
        let mut out = json!({});
        if edit.is_none() && exif::is_raf(&file) && img.w.max(img.h) < wanted {
            match self.develop(id, &jpeg, Some(&from_raw()), max) {
                Ok(whole) => img = whole,
                Err(_) => out["embedded"] = json!(true),
            }
        }
        if !b["paper"].is_null() {
            let sheet = Canvas::sheet(b, img.w > img.h)?;
            let hole = sheet.cells()[0];
            let (from, to) = sheet.place(img.w, img.h, hole, (0.5, 0.5));
            // Los píxeles de la foto que de verdad hay en cada pulgada: por debajo de 150 se nota.
            out["ppi"] = json!((from.2 as f64 / to.2 as f64 * f64::from(rgb::DPI)).round() as u32);
            let mut page = sheet.backdrop(&img)?;
            sheet.paste(&mut page, &img, hole, (0.5, 0.5))?;
            img = page;
        } else if !b["box"].is_null() {
            let side = |i: usize| {
                b["box"][i]
                    .as_u64()
                    .filter(|n| (200..=20000).contains(n))
                    .ok_or_else(|| Error::new("Tamaño no válido"))
            };
            let s = (side(0)? as f64 / img.w as f64).min(side(1)? as f64 / img.h as f64);
            if s < 1. {
                let fit = |n: usize| ((n as f64 * s).round() as usize).max(1);
                let (w, h) = (fit(img.w), fit(img.h));
                img = img.resized(w, h)?;
            }
        }
        if b["crisp"] == json!(true) {
            detail::crisp(&mut img);
        }
        let data = img.jpeg(
            quality,
            true,
            exif::exif_for_export(&jpeg, img.w as u32, img.h as u32).as_deref(),
        )?;
        let name = self.publish(&folder, &stem_of(&file), false, &data, &b["lot"], [id])?;
        self.mark_out([id])?;
        for (k, v) in [
            ("name", json!(name)),
            ("width", json!(img.w)),
            ("height", json!(img.h)),
        ] {
            out[k] = v;
        }
        Ok(out)
    }
    /// Guarda la foto revelada por la cámara, con la conversión definitiva. No lleva el retoque de la app.
    pub fn save_developed(&self, room: &Darkroom, b: &Value) -> Result<Value> {
        let id = b["id"].as_str().unwrap_or("");
        let file = self.raf(id)?;
        let folder = export_folder(b)?;
        let mut out = room.render(id, b, true, |sim, jpeg| {
            Ok(json!(self.publish(
                &folder,
                &darkroom::stem(&file, sim),
                false,
                jpeg,
                &Value::Null,
                [id],
            )?))
        })?;
        // El JPEG ya está guardado: si no se puede leer, se cuenta, pero no es un fallo del revelado.
        let name = out["saved"].as_str().unwrap_or("").to_owned();
        match self.adopt(&folder.join(name), id) {
            Ok(new) => out["photo"] = json!(new),
            Err(e) => {
                if let Some(notes) = out["notes"].as_array_mut() {
                    notes.push(json!(format!(
                        "no la he podido añadir a la biblioteca: {e}"
                    )));
                }
            }
        }
        Ok(out)
    }
    /// Guarda un lienzo para redes con una o varias fotos.
    pub fn export_canvas(&self, b: &Value) -> Result<Value> {
        let folder = export_folder(b)?;
        let (stem, data) = self.canvas_jpeg(b)?;
        let name = self.publish(&folder, &stem, false, &data, &b["lot"], Canvas::photos(b))?;
        self.mark_out(Canvas::photos(b))?;
        Ok(json!({ "name": name }))
    }
    /// El JPEG de un lienzo, con el retoque de cada foto, y su nombre sin extensión. No escribe nada en el disco.
    pub fn canvas_jpeg(&self, b: &Value) -> Result<(String, Vec<u8>)> {
        let canvas = Canvas::read(&b["canvas"])?;
        let cells = canvas.cells();
        let photos = b["photos"]
            .as_array()
            .filter(|p| p.len() == cells.len())
            .ok_or_else(|| Error::new("El número de fotos no encaja con la disposición"))?
            .iter()
            .map(|p| {
                let id = p["id"].as_str().unwrap_or("");
                Ok((id, self.picture(id, true)?.0, Canvas::spot(p)?))
            })
            .collect::<Result<Vec<_>>>()?;
        let (mut out, mut exif) = (None, None);
        // De una en una: cada foto a tamaño completo ocupa bastante memoria.
        for ((id, file, at), cell) in photos.iter().zip(cells) {
            let jpeg = exif::read_jpeg(file)?;
            let img = self.develop(id, &jpeg, self.edit(id)?.as_ref(), usize::MAX)?;
            let mut base = match out.take() {
                Some(o) => o,
                None => canvas.backdrop(&img)?,
            };
            canvas.paste(&mut base, &img, cell, *at)?;
            out = Some(base);
            // Los datos de la toma solo describen el lienzo si lleva una sola foto.
            if photos.len() == 1 {
                exif = exif::exif_for_export(&jpeg, canvas.w as u32, canvas.h as u32);
            }
        }
        let (Some(img), Some(first)) = (out, photos.first()) else {
            return err("Elige alguna foto");
        };
        let several = match photos.len() {
            1 => String::new(),
            n => format!("_{n}fotos"),
        };
        let name = format!("{}{several}_{}x{}", stem_of(&first.1), img.w, img.h);
        Ok((name, img.jpeg(canvas::QUALITY, true, exif.as_deref())?))
    }

    /// Dónde enfocó la cámara, de 0 a 1 en la foto derecha y sin retocar, y lo que mide. Un objeto vacío si no lo apunta.
    pub fn focus(&self, id: &str) -> Result<Value> {
        let (tags, turn) = exif::read_turned(&self.picture(id, true)?.0)?;
        let Some((at, (w, h))) = tags.focus().zip(tags.size) else {
            return Ok(json!({}));
        };
        let side = |(a, b): (f64, f64)| if turn > 4 { (b, a) } else { (a, b) };
        let (w, h) = side((w, h));
        Ok(
            json!({ "at": exif::upright(at, turn), "w": w, "h": h, "zone": tags.focus_zone().map(side) }),
        )
    }

    /// Miniatura o vista grande, generada una vez y guardada en la caché propia.
    pub fn preview(&self, id: &str, kind: &str) -> Result<Option<Vec<u8>>> {
        let max = match kind {
            "thumb" => 480,
            "medium" => 1200, // los layouts en el móvil, con muchas fotos a la vez
            "large" | "base" => SCREEN,
            "full" | "untouched" => usize::MAX, // para ampliar, con el retoque o sin él
            _ => return Ok(None),
        };
        let known = self
            .db()
            .prepare_cached("SELECT 1 FROM photos WHERE id = ?")?
            .exists([id])?;
        if !known {
            return Ok(None);
        }
        let settings = self
            .edit_of(id)?
            .filter(|_| !matches!(kind, "base" | "untouched"));
        // Entera ocupa mucho para guardarla en la caché. Sin retoque es el JPEG de la cámara tal cual.
        if max == usize::MAX {
            let jpeg = exif::read_jpeg(&self.picture(id, true)?.0)?;
            let Some(mut edit) = settings.and_then(|s| serde_json::from_str::<Edit>(&s).ok())
            else {
                return Ok(Some(jpeg));
            };
            self.without_missing(id, &mut edit);
            let full = self.develop(id, &jpeg, Some(&edit), max)?;
            return full.jpeg(92, false, None).map(Some);
        }
        let kept = |stamp: &str| {
            self.cache.join(format!(
                "{id}-{stamp}{}-{kind}.jpg",
                edit_tag(settings.as_deref())
            ))
        };
        // Lo guardado se enseña sin tocar el disco de las fotos, que puede ser lento o no estar.
        if let Ok(d) = fs::read(kept(&self.picture(id, false)?.1)) {
            return Ok(Some(d));
        }
        let (file, stamp) = self.picture(id, true)?;
        let out = kept(&stamp);
        // Si dos peticiones quieren la misma vista, la segunda espera a la primera.
        let turn = lock(&self.rendering)
            .entry(out.clone())
            .or_default()
            .clone();
        let result = (|| {
            let _one = lock(&turn);
            if let Ok(d) = fs::read(&out) {
                return Ok(d);
            }
            let mut edit: Option<Edit> = settings.and_then(|s| serde_json::from_str(&s).ok());
            // Si falta la segunda foto o el RAF se enseña sin ellos, sin guardarla: pueden volver. Al exportar sí es un error.
            let alone = edit.as_mut().is_some_and(|e| self.without_missing(id, e));
            let data = self
                .develop(id, &exif::read_jpeg(&file)?, edit.as_ref(), max)?
                .jpeg(if kind == "base" { 92 } else { 82 }, false, None)?;
            if !alone {
                write_atomic(&out, &data)?;
            }
            Ok(data)
        })();
        lock(&self.rendering).remove(&out);
        result.map(Some)
    }
}

/// Un retoque que no cambia nada, salvo que parte del RAF.
fn from_raw() -> Edit {
    Edit::from_iter([("raw".to_owned(), json!(true))])
}
fn stem_of(file: &Path) -> String {
    file.file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}
/// Carpeta de exportación, creada si hace falta. No puede estar dentro de la colección.
pub(super) fn export_folder(b: &Value) -> Result<PathBuf> {
    let dest = b["dest"]
        .as_str()
        .filter(|d| !d.trim().is_empty())
        .ok_or_else(|| Error::new("Indica la carpeta de exportación"))?;
    let wanted = paths::root(dest);
    let mut folder = paths::require_folder(
        &wanted.parent().map(paths::show).unwrap_or_default(),
        "la carpeta que contendrá la exportación",
    )?;
    folder.push(
        wanted
            .file_name()
            .ok_or_else(|| Error::new("Indica la carpeta de exportación"))?,
    );
    if let Some(root) = b["root"].as_str()
        && paths::lower(&folder).starts_with(paths::lower(&paths::real(&paths::root(root))?))
    {
        return err(
            "Exporta fuera de la carpeta de tu colección: si no, las copias aparecerían como fotos nuevas",
        );
    }
    fs::create_dir_all(&folder)?;
    Ok(folder)
}
/// Escribe un JPEG con ese nombre o, si ya existe, con _2, _3… Nunca pisa un fichero.
pub(super) fn write_new(folder: &Path, stem: &str, data: &[u8]) -> Result<String> {
    let mut n = 1;
    loop {
        let name = if n == 1 {
            format!("{stem}.jpg")
        } else {
            format!("{stem}_{n}.jpg")
        };
        let target = folder.join(&name);
        match fs::File::options()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(mut f) => {
                std::io::Write::write_all(&mut f, data).inspect_err(|_| {
                    let _ = fs::remove_file(&target);
                })?;
                return Ok(name);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => n += 1,
            Err(e) => return Err(e.into()),
        }
    }
}
