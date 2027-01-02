//! Máscaras del retoque: misma matemática que `ui/masks.js`, que dibuja la vista previa.
//! Los puntos van de 0 a 1 sobre la foto sin girar ni recortar; los radios, en partes de su lado largo.
use crate::{
    develop::{Edit, Place, clean_tone, get, lively, tables},
    error::{Error, Result, err},
    focus,
    maths::{js_round, limited, smooth},
    recipe::num,
    rgb::Rgb,
    segment::{self, Map},
    soft::Soft,
};
use rayon::prelude::*;
use serde_json::{Value, json};
use std::collections::HashMap;

/// Lo que la app ha encontrado en la foto: `sky`, `subject` y los objetos señalados (`segment::spot`).
pub type Maps = HashMap<String, Map>;

/// Selecciones automáticas que usa un retoque.
pub fn wanted(e: &Edit) -> impl Iterator<Item = &str> {
    let list = e.get("masks").and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .filter(|m| m["off"] != true)
        .flat_map(sought)
}
/// Las que usa una capa.
pub(crate) fn sought(m: &Value) -> impl Iterator<Item = &str> {
    std::iter::once(m)
        .chain(zones(m))
        .filter_map(|m| m["what"].as_str())
}

/// Lo que se suma o se resta a la primera zona de una capa.
fn zones(m: &Value) -> impl Iterator<Item = &Value> {
    m["zones"].as_array().into_iter().flatten()
}

const MAX_MASKS: usize = 12;
const MAX_ZONES: usize = 8;
const MAX_POINTS: usize = 8000;
/// Lado largo de la rejilla en la que se pinta el pincel.
const GRID: f64 = 1280.;

fn bad() -> Error {
    Error::new("Máscara no válida")
}
fn number(v: &Value, min: f64, max: f64) -> Result<Value> {
    limited(v, min, max, 1e4).map(num).ok_or_else(bad)
}

/// La forma de una zona, sin su ajuste.
fn shape(m: &Value, points: &mut usize) -> Result<Edit> {
    let mut c = Edit::new();
    c.insert("type".into(), m["type"].clone());
    let mut put = |k: &str, min, max| -> Result<()> {
        c.insert(k.into(), number(&m[k], min, max)?);
        Ok(())
    };
    match m["type"].as_str() {
        Some("linear") => {
            for k in ["x0", "y0", "x1", "y1"] {
                put(k, -1., 2.)?;
            }
        }
        Some("radial") => {
            for k in ["x", "y"] {
                put(k, -1., 2.)?;
            }
            for k in ["rx", "ry"] {
                put(k, 0.01, 2.)?;
            }
            put("angle", -360., 360.)?;
            put("feather", 0., 1.)?;
        }
        Some(kind @ ("brush" | "auto")) => {
            if kind == "auto" {
                let known = |w| matches!(w, "sky" | "subject") || segment::spot(w).is_some();
                if !m["what"].as_str().is_some_and(known) {
                    return Err(bad());
                }
                c.insert("what".into(), m["what"].clone());
            }
            let mut strokes = Vec::new();
            for s in m["strokes"].as_array().ok_or_else(bad)? {
                let p = s["p"].as_array().ok_or_else(bad)?;
                if p.is_empty() || p.len() % 2 == 1 {
                    return Err(bad());
                }
                *points += p.len() / 2;
                let p = p
                    .iter()
                    .map(|v| number(v, -1., 2.))
                    .collect::<Result<Vec<_>>>()?;
                let mut one = json!({ "r": number(&s["r"], 0.003, 0.5)?, "soft": number(&s["soft"], 0., 1.)?, "p": p });
                if s["erase"] == true {
                    one["erase"] = json!(true);
                }
                if let Some(f) = s.get("flow").filter(|f| !f.is_null()) {
                    let f = limited(f, 0.01, 1., 1e4).ok_or_else(bad)?;
                    if f < 1. {
                        one["flow"] = num(f);
                    }
                }
                strokes.push(one);
            }
            c.insert("strokes".into(), json!(strokes));
        }
        Some("tones") => {} // la foto entera: solo elige el rango de tonos
        _ => return Err(bad()),
    }
    Ok(c)
}
/// Un pincel sin trazos no cubre nada.
fn blank(c: &Edit) -> bool {
    c["type"] == "brush" && c["strokes"].as_array().is_some_and(Vec::is_empty)
}

/// Valida las máscaras. Las que no cambian nada se quitan.
pub fn clean(input: Option<&Value>) -> Result<Vec<Value>> {
    let list = match input {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(v) => v.as_array().ok_or_else(bad)?,
    };
    let (mut out, mut points) = (Vec::new(), 0);
    for m in list {
        let tone = clean_tone(&m["tone"])?;
        let mut c = shape(m, &mut points)?;
        let mut zones = Vec::new();
        if let Some(list) = m.get("zones").filter(|z| !z.is_null()) {
            for z in list.as_array().ok_or_else(bad)? {
                let mut own = shape(z, &mut points)?;
                if z["invert"] == true {
                    own.insert("invert".into(), json!(true));
                } else if blank(&own) {
                    continue;
                }
                if z["less"] == true {
                    own.insert("less".into(), json!(true));
                }
                zones.push(Value::Object(own));
            }
        }
        if zones.len() > MAX_ZONES {
            return err(format!("Caben {MAX_ZONES} zonas por capa"));
        }
        let empty = blank(&c) && m["invert"] != true && zones.is_empty();
        if !zones.is_empty() {
            c.insert("zones".into(), Value::Array(zones));
        }
        if m["invert"] == true {
            c.insert("invert".into(), json!(true));
        }
        if m["off"] == true {
            c.insert("off".into(), json!(true));
        }
        let name = m["name"].as_str().unwrap_or_default();
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        let name = name.chars().take(40).collect::<String>();
        if !name.is_empty() {
            c.insert("name".into(), json!(name.trim_end()));
        }
        if let Some(a) = m.get("amount").filter(|a| !a.is_null()) {
            let a = limited(a, 0., 1., 1e4).ok_or_else(bad)?;
            if a < 1. {
                c.insert("amount".into(), num(a));
            }
        }
        if let Some(r) = m.get("range").filter(|r| !r.is_null())
            && let Some(r) = clean_range(r).ok_or_else(bad)?
        {
            c.insert("range".into(), r);
        }
        if tone.is_empty() || empty {
            continue;
        }
        c.insert("tone".into(), Value::Object(tone));
        out.push(Value::Object(c));
    }
    if out.len() > MAX_MASKS {
        return err(format!("Caben {MAX_MASKS} máscaras por foto"));
    }
    if points > MAX_POINTS {
        return err("Demasiados trazos: usa un pincel más grande");
    }
    Ok(out)
}

enum Area {
    Linear {
        from: [f64; 2],
        by: [f64; 2],
        len: f64,
    },
    Radial {
        at: [f64; 2],
        r: [f64; 2],
        sin: f64,
        cos: f64,
        soft: f64,
    },
    Whole,
    Brush {
        w: usize,
        h: usize,
        k: f64,
        grid: Vec<f32>,
    },
}
pub(crate) struct Mask {
    area: Area,
    /// Las demás zonas, en orden: si restan y si van invertidas.
    zones: Vec<(Area, bool, bool)>,
    invert: bool,
}
impl Mask {
    pub(crate) fn new(m: &Value, w: f64, h: f64, maps: &Maps) -> Self {
        // Una zona automática sin nada encontrado no suma ni resta.
        let known = |z: &&Value| z["what"].as_str().is_none_or(|k| maps.contains_key(k));
        Self {
            area: Area::new(m, w, h, maps),
            zones: zones(m)
                .filter(known)
                .map(|z| {
                    let area = Area::new(z, w, h, maps);
                    (area, z["less"] == true, z["invert"] == true)
                })
                .collect(),
            invert: m["invert"] == true,
        }
    }
    /// Peso de 0 a 1 en un punto de la foto, sin contar el tono.
    pub(crate) fn weight(&self, x: f64, y: f64) -> f64 {
        // Cada zona se invierte por su lado, antes de sumar o restar: así restar siempre quita.
        let one = |area: &Area, invert: bool| {
            let w = area.weight(x, y);
            if invert { 1. - w } else { w }
        };
        let first = one(&self.area, self.invert);
        self.zones.iter().fold(first, |v, (area, less, invert)| {
            let w = one(area, *invert);
            if *less { v * (1. - w) } else { v.max(w) }
        })
    }
}
impl Area {
    fn new(m: &Value, w: f64, h: f64, maps: &Maps) -> Self {
        let n = |k: &str| m[k].as_f64().unwrap_or(0.);
        let long = w.max(h);
        match m["type"].as_str() {
            Some("tones") => Area::Whole,
            Some("linear") => {
                let from = [n("x0") * w, n("y0") * h];
                let by = [n("x1") * w - from[0], n("y1") * h - from[1]];
                Area::Linear {
                    from,
                    by,
                    len: (by[0] * by[0] + by[1] * by[1]).max(1e-9),
                }
            }
            Some("radial") => {
                let (sin, cos) = n("angle").to_radians().sin_cos();
                Area::Radial {
                    at: [n("x") * w, n("y") * h],
                    r: [n("rx") * long, n("ry") * long],
                    sin,
                    cos,
                    soft: n("feather").max(0.001),
                }
            }
            _ => brush(
                &m["strokes"],
                w / long,
                h / long,
                long,
                m["what"].as_str().and_then(|k| maps.get(k)),
            ),
        }
    }
    fn weight(&self, x: f64, y: f64) -> f64 {
        match self {
            Area::Whole => 1.,
            Area::Linear { from, by, len } => {
                1. - smooth(((x - from[0]) * by[0] + (y - from[1]) * by[1]) / len)
            }
            Area::Radial {
                at,
                r,
                sin,
                cos,
                soft,
            } => {
                let (dx, dy) = (x - at[0], y - at[1]);
                let d = ((cos * dx + sin * dy) / r[0]).hypot((cos * dy - sin * dx) / r[1]);
                1. - smooth((d - 1. + soft) / soft)
            }
            Area::Brush { w, h, k, grid } => {
                let (u, v) = (
                    (x * k - 0.5).clamp(0., *w as f64 - 1.),
                    (y * k - 0.5).clamp(0., *h as f64 - 1.),
                );
                let (i, j) = (u as usize, v as usize);
                let (i1, j1) = ((i + 1).min(w - 1), (j + 1).min(h - 1));
                let (a, b) = (u - i as f64, v - j as f64);
                let g = |i: usize, j: usize| f64::from(grid[j * w + i]);
                (g(i, j) * (1. - a) + g(i1, j) * a) * (1. - b)
                    + (g(i, j1) * (1. - a) + g(i1, j1) * a) * b
            }
        }
    }
}

/// Filas de la rejilla de un trazo que calcula cada núcleo de una vez.
const BAND: usize = 16;
/// Cuánto cubre un trazo cada punto de la rejilla. Al pintar se pide con cada movimiento, así que se reparte entre los núcleos.
fn cover(p: &[[f64; 2]], r: f64, inner: f64, w: usize, h: usize) -> Vec<f32> {
    let mut cover = vec![0f32; w * h];
    // Lo que está claramente fuera o dentro se sabe sin la raíz. El margen deja los bordes para la cuenta exacta.
    let (out, full) = (r * r * (1. + 1e-9), inner * inner * (1. - 1e-9));
    let fill = |(band, rows): (usize, &mut [f32])| {
        let (top, end) = (band * BAND, band * BAND + rows.len() / w);
        for (n, b) in p.iter().enumerate() {
            let a = p[n.saturating_sub(1)];
            let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
            let len = dx * dx + dy * dy;
            let low = |c: usize| (a[c].min(b[c]) - r).floor().max(0.) as usize;
            let high = |c: usize, n: usize| (a[c].max(b[c]) + r).ceil().min(n as f64 - 1.);
            let (right, bottom) = (high(0, w), high(1, h));
            if right < 0. || bottom < 0. {
                continue;
            }
            for y in low(1).max(top)..(bottom as usize + 1).min(end) {
                for x in low(0)..=right as usize {
                    let c = &mut rows[(y - top) * w + x];
                    if *c >= 1. {
                        continue;
                    }
                    let (px, py) = (x as f64 + 0.5 - a[0], y as f64 + 0.5 - a[1]);
                    let t = if len > 0. {
                        ((px * dx + py * dy) / len).clamp(0., 1.)
                    } else {
                        0.
                    };
                    let (ex, ey) = (px - t * dx, py - t * dy);
                    let far = ex * ex + ey * ey;
                    if far > out {
                        continue;
                    }
                    let d = if far < full { 0. } else { ex.hypot(ey) };
                    let v = if d >= r {
                        0.
                    } else if d <= inner {
                        1.
                    } else {
                        1. - smooth((d - inner) / (r - inner))
                    } as f32;
                    *c = c.max(v);
                }
            }
        }
    };
    cover.par_chunks_mut(w * BAND).enumerate().for_each(fill);
    cover
}

/// Los trazos, sobre lo que ha encontrado la app si la máscara es automática.
fn brush(strokes: &Value, ax: f64, ay: f64, long: f64, map: Option<&Map>) -> Area {
    let size = map.map_or(GRID, |m| m.w.max(m.h) as f64);
    let side = |a: f64| (js_round(a * GRID) as usize).max(1);
    let (w, h) = map.map_or((side(ax), side(ay)), |m| (m.w, m.h));
    let k = size / long;
    let mut grid = map.map_or(vec![0f32; w * h], |m| {
        m.v.iter().map(|v| f32::from(*v) / 255.).collect()
    });
    for s in strokes.as_array().into_iter().flatten() {
        let r = s["r"].as_f64().unwrap_or(0.) * size;
        let inner = r * (1. - s["soft"].as_f64().unwrap_or(0.));
        let p: Vec<f64> = s["p"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_f64)
            .collect();
        let p: Vec<[f64; 2]> = p
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| [c[0] * ax * size, c[1] * ay * size])
            .collect();
        let cover = cover(&p, r, inner, w, h);
        // Con menos fuerza, cada pasada suma sobre la anterior.
        let (erase, flow) = (s["erase"] == true, s["flow"].as_f64().unwrap_or(1.) as f32);
        for (g, c) in grid.iter_mut().zip(cover) {
            *g = if erase {
                *g * (1. - c * flow)
            } else if flow < 1. {
                *g + (1. - *g) * c * flow
            } else {
                g.max(c)
            };
        }
    }
    Area::Brush { w, h, k, grid }
}

/// Los tonos a los que afecta una capa: un nombre, como en versiones anteriores, o cuatro puntos que no se cruzan.
/// `Some(None)` si son todos y `None` si no vale.
fn clean_range(r: &Value) -> Option<Option<Value>> {
    if matches!(r.as_str(), Some("lights" | "mids" | "darks")) {
        return Some(Some(r.clone()));
    }
    let p = r.as_array().filter(|p| p.len() == 4)?;
    let p: Vec<i64> = p
        .iter()
        .map(|v| limited(v, 0., 255., 1.).map(|v| v as i64))
        .collect::<Option<_>>()?;
    if !p.is_sorted() {
        return None;
    }
    Some((p[1] != 0 || p[2] != 255).then(|| json!(p)))
}

/// Cuánto entra un tono (0–255) en el rango de una capa.
pub(crate) enum Tones {
    All,
    /// Crece del primer punto al segundo y mengua del tercero al cuarto.
    Points([f64; 4]),
    /// Los medios de versiones anteriores: lo que no es ni luces ni sombras.
    Mids,
}
const LIGHTS: [f64; 4] = [0.45 * 255., 0.8 * 255., 255., 255.];
const DARKS: [f64; 4] = [0., 0., 0.2 * 255., 0.55 * 255.];
impl Tones {
    pub(crate) fn new(range: &Value) -> Self {
        match range.as_str() {
            Some("lights") => Tones::Points(LIGHTS),
            Some("darks") => Tones::Points(DARKS),
            Some(_) => Tones::Mids,
            None => match range.as_array() {
                Some(p) if p.len() == 4 => {
                    Tones::Points(std::array::from_fn(|i| p[i].as_f64().unwrap_or(0.)))
                }
                _ => Tones::All,
            },
        }
    }
    pub(crate) fn weight(&self, l: f64) -> f64 {
        let x = l.min(255.);
        let inside = |[a, b, c, d]: [f64; 4]| {
            let up = if b > a {
                smooth((x - a) / (b - a))
            } else {
                f64::from(x >= a)
            };
            let down = if d > c {
                1. - smooth((x - c) / (d - c))
            } else {
                f64::from(x <= c)
            };
            up * down
        };
        match self {
            Tones::All => 1.,
            Tones::Points(p) => inside(*p),
            Tones::Mids => 1. - inside(LIGHTS).max(inside(DARKS)),
        }
    }
}

/// Aplica las máscaras, en orden, a una imagen ya girada y recortada. `base` es la foto sin girar, a la misma escala.
pub(crate) fn apply(
    img: &mut Rgb,
    e: &Edit,
    maps: &Maps,
    base: (usize, usize),
    place: &Place,
    crop: (usize, usize, usize, usize),
) {
    let (bw, bh) = (base.0 as f64, base.1 as f64);
    for m in e
        .get("masks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if m["off"] == true {
            continue;
        }
        let amount = m["amount"].as_f64().unwrap_or(1.);
        // Sin cielo o sujeto en la foto no hay nada que ajustar: invertida, la máscara la cubriría entera.
        if m["what"].as_str().is_some_and(|k| !maps.contains_key(k)) {
            continue;
        }
        let (mask, range) = (Mask::new(m, bw, bh, maps), Tones::new(&m["range"]));
        let Some(tone) = m["tone"].as_object() else {
            continue;
        };
        if tone.keys().all(|k| focus::KEYS.contains(&k.as_str())) {
            continue; // ya se ha hecho, antes que la luz
        }
        // Cada color va por su lado: se calcula la capa entera y luego se mezcla.
        let full = tone.contains_key("mix").then(|| {
            let mut full = img.part((0, 0, img.w, img.h));
            full.tone(tone, base.0.max(base.1));
            full.px
        });
        let soft = Soft::new(img, &range, base.0.max(base.1));
        let (t, sat) = (tables(tone), 1. + get(tone, "saturation") / 100.);
        let vib = get(tone, "vibrance") / 100.;
        let w = img.w;
        img.px
            .par_chunks_mut(w * 3)
            .enumerate()
            .for_each(|(y, row)| {
                for (x, p) in row.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                    let (bx, by) = place.base((x + crop.0) as f64 + 0.5, (y + crop.1) as f64 + 0.5);
                    let mut k = mask.weight(bx, by);
                    if k <= 0. {
                        continue;
                    }
                    let luma = |v: [f64; 3]| 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
                    let old = p.map(f64::from);
                    k *= amount * soft.as_ref().map_or(1., |s| s.weight(x, y, luma(old)));
                    if let Some(full) = &full {
                        let n = (y * w + x) * 3;
                        for c in 0..3 {
                            p[c] = (old[c] + (f64::from(full[n + c]) - old[c]) * k + 0.5) as u8;
                        }
                        continue;
                    }
                    let new: [f64; 3] = std::array::from_fn(|c| f64::from(t[c][p[c] as usize]));
                    let l = luma(new);
                    let sat = sat * lively(vib, new);
                    for c in 0..3 {
                        let v = (l + (new[c] - l) * sat).clamp(0., 255.);
                        p[c] = (old[c] + (v - old[c]) * k + 0.5) as u8;
                    }
                }
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La vista previa la calcula `ui/masks.js`: ambos se comparan con los mismos valores.
    #[test]
    fn weights_match_the_preview() {
        let f: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/masks.json")).unwrap();
        for case in f["areas"].as_array().unwrap() {
            let (w, h) = (case["w"].as_f64().unwrap(), case["h"].as_f64().unwrap());
            let mut maps = Maps::new();
            if let Some(v) = case["map"]["v"].as_array() {
                let n = |k: &str| case["map"][k].as_u64().unwrap() as usize;
                let v = v.iter().map(|v| v.as_u64().unwrap() as u8).collect();
                let map = Map {
                    w: n("w"),
                    h: n("h"),
                    v,
                };
                maps.insert(case["mask"]["what"].as_str().unwrap().into(), map);
            }
            let m = Mask::new(&case["mask"], w, h, &maps);
            for p in case["points"].as_array().unwrap() {
                let n = |i: usize| p[i].as_f64().unwrap();
                let got = m.weight(n(0), n(1));
                assert!(
                    (got - n(2)).abs() < 0.002,
                    "{} {p}: {got}",
                    case["mask"]["type"]
                );
            }
        }
        for t in f["tones"].as_array().unwrap() {
            let got = Tones::new(&t[0]).weight(t[1].as_f64().unwrap());
            assert!((got - t[2].as_f64().unwrap()).abs() < 0.002, "{t}: {got}");
        }
    }
    #[test]
    fn a_tone_range_has_four_points_in_order() {
        assert_eq!(
            clean_range(&json!([70, 120.4, 200, 230])),
            Some(Some(json!([70, 120, 200, 230])))
        );
        assert_eq!(clean_range(&json!([0, 0, 255, 255])), Some(None));
        assert_eq!(clean_range(&json!("mids")), Some(Some(json!("mids"))));
        for bad in [
            json!([9, 2, 30, 40]),
            json!([1, 2, 3]),
            json!("x"),
            json!({}),
        ] {
            assert_eq!(clean_range(&bad), None, "{bad}");
        }
    }
    #[test]
    fn a_layer_keeps_its_name_and_each_zone_its_side() {
        let round = json!({ "type": "radial", "x": 0.5, "y": 0.5, "rx": 0.1, "ry": 0.1, "angle": 0, "feather": 0 });
        let mut layer = round.clone();
        layer["zones"] = json!([round]);
        layer["zones"][0]["invert"] = json!(true);
        layer["tone"] = json!({ "blur": 20, "curve": [[0, 30], [255, 255]], "grain": 40 });
        layer["name"] = json!("  Cara   de Ana ");
        let out = clean(Some(&json!([layer]))).unwrap();
        assert_eq!(out[0]["name"], "Cara de Ana");
        assert_eq!(out[0]["zones"][0]["invert"], true);
        assert_eq!(
            out[0]["tone"],
            json!({ "blur": 20, "curve": [[0, 30], [255, 255]] })
        );
    }
    #[test]
    fn hidden_and_faint_layers() {
        let run = |extra: Value| {
            let mut m = json!({ "type": "linear", "x0": 0.5, "y0": 0.2, "x1": 0.5, "y1": 0.8, "tone": { "exposure": 1 } });
            for (k, v) in extra.as_object().unwrap() {
                m[k] = v.clone();
            }
            let e: Edit = json!({ "masks": clean(Some(&json!([m]))).unwrap() })
                .as_object()
                .unwrap()
                .clone();
            let mut img = Rgb {
                w: 4,
                h: 20,
                px: vec![100; 4 * 20 * 3],
            };
            let crop = (0, 0, 4, 20);
            let place = Place::new((4, 20), 0., (4, 20), (0., 0.), false);
            apply(&mut img, &e, &Maps::new(), (4, 20), &place, crop);
            i32::from(img.px[0])
        };
        let full = run(json!({}));
        assert!(full > 110);
        assert_eq!(run(json!({ "off": true })), 100);
        assert_eq!(run(json!({ "amount": 0 })), 100);
        let half = run(json!({ "amount": 0.5 }));
        assert!((half - 100 - (full - 100) / 2).abs() <= 1, "{half} {full}");
        let sky = json!({ "masks": [{ "type": "auto", "what": "sky", "off": true }] });
        assert_eq!(wanted(sky.as_object().unwrap()).count(), 0);
    }
}
