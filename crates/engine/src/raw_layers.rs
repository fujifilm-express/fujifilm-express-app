//! La luz de las capas, calculada sobre el sensor: oscurecer un cielo recupera lo que en el JPEG ya es blanco.
//! El resto de cada capa va después, sobre la foto ya impresa, en `masks.rs` y en la vista previa.
use crate::{
    develop::{Edit, get},
    error::Result,
    haze,
    masks::{self, Maps, Mask, Tones},
    maths::js_round,
    raw::{LIGHT, Zone, gains},
    raw_fine::FINE,
    rgb::Rgb,
    segment::Map,
    soft::Soft,
};
use rayon::prelude::*;
use serde_json::{Value, json};
use std::sync::Arc;

/// Lado largo del mapa que dice a qué tonos afecta cada capa.
const SIDE: usize = 1280;
/// Cómo se llama en `Maps` el mapa de tonos de una capa. Siempre cuenta, aunque no cubra casi nada.
pub(crate) const TONES: &str = "tones-";

fn is_light(k: &str) -> bool {
    LIGHT.contains(&k)
}
fn has_light(m: &Value) -> bool {
    m["off"] != true && LIGHT.iter().any(|k| !m["tone"][k].is_null())
}
/// Las capas a la vista que cambian la luz, con el sitio que ocupan.
pub(crate) fn lit(e: &Edit) -> Vec<(usize, Value)> {
    let list = e.get("masks").and_then(Value::as_array);
    let list = list.into_iter().flatten().enumerate();
    list.filter(|(_, m)| has_light(m))
        .map(|(i, m)| (i, m.clone()))
        .collect()
}
/// Lo mismo, de lo que manda la vista previa. Se valida cada una por su lado: quitar una no cambia el sitio de las demás.
pub(crate) fn asked(list: &Value) -> Result<Vec<(usize, Value)>> {
    let mut out = Vec::new();
    for (i, m) in list.as_array().into_iter().flatten().enumerate() {
        let one = masks::clean(Some(&json!([m])))?.pop();
        out.extend(one.filter(has_light).map(|m| (i, m)));
    }
    Ok(out)
}
/// Lo que queda por hacer sobre la foto ya impresa. Una capa con tonos elegidos usa los que se miraron antes de cambiar
/// su luz: medidos después, lo oscurecido ya no estaría entre las luces.
pub(crate) fn after(e: &Edit, tones: &[(usize, Map)]) -> Edit {
    let mut out = e.clone();
    out.retain(|k, _| !is_light(k) && !FINE.contains(&k.as_str()));
    let list = out.get_mut("masks").and_then(Value::as_array_mut);
    for (i, m) in list.into_iter().flatten().enumerate() {
        if let Some(tone) = m.get_mut("tone").and_then(Value::as_object_mut) {
            tone.retain(|k, _| !is_light(k));
        }
        if !tones.iter().any(|t| t.0 == i) {
            continue;
        }
        let Some(m) = m.as_object_mut() else { continue };
        m.remove("range");
        // Restar lo de fuera es quedarse con lo de dentro.
        let inside = json!({ "type": "auto", "what": format!("{TONES}{i}"), "strokes": [], "less": true, "invert": true });
        match m.get_mut("zones").and_then(Value::as_array_mut) {
            Some(zones) => zones.push(inside),
            None => {
                m.insert("zones".into(), json!([inside]));
            }
        }
    }
    out
}

struct Layer {
    mask: Mask,
    amount: f32,
    soft: Option<Soft>,
    /// Lo que multiplica cada color con la capa entera, en diafragmas.
    gains: [f32; 3],
    exposure: f32,
    /// Cuánta bruma quita.
    haze: f64,
    high: f32,
    low: f32,
}
/// La foto sin la luz de las capas, ya con el contraste y el color del retoque: en ella se mira a qué tonos afecta cada una.
pub(crate) struct Plain {
    img: Rgb,
    small: Rgb,
}
impl Plain {
    pub(crate) fn new(img: Rgb) -> Result<Self> {
        let small = small(&img)?;
        Ok(Self { img, small })
    }
}
/// Las capas listas para preguntarles por cada punto.
#[derive(Default)]
pub(crate) struct Layers {
    list: Vec<Layer>,
    /// Solo si alguna elige tonos.
    plain: Option<Arc<Plain>>,
}
impl Layers {
    /// Devuelve también los tonos de cada capa. `plain` solo se pide si alguna los elige.
    pub(crate) fn new(
        lit: &[(usize, Value)],
        maps: &Maps,
        (w, h): (usize, usize),
        plain: impl FnOnce() -> Result<Arc<Plain>>,
    ) -> Result<(Self, Vec<(usize, Map)>)> {
        // Sin cielo o sujeto en la foto no hay nada que ajustar.
        let lit: Vec<_> = lit
            .iter()
            .filter(|(_, m)| m["what"].as_str().is_none_or(|k| maps.contains_key(k)))
            .collect();
        let plain = lit.iter().any(|(_, m)| !m["range"].is_null()).then(plain);
        let plain = plain.transpose()?;
        let (mut list, mut tones) = (Vec::new(), Vec::new());
        for (i, m) in lit {
            let Some(tone) = m["tone"].as_object() else {
                continue;
            };
            let range = Tones::new(&m["range"]);
            let soft = plain
                .as_ref()
                .and_then(|p| Soft::new(&p.img, &range, w.max(h)));
            if let Some(map) = plain.as_ref().and_then(|p| chosen(&p.small, &range)) {
                tones.push((*i, map));
            }
            list.push(Layer {
                mask: Mask::new(m, w as f64, h as f64, maps),
                amount: m["amount"].as_f64().unwrap_or(1.) as f32,
                soft,
                gains: gains(tone).map(f32::log2),
                exposure: get(tone, "exposure") as f32,
                haze: haze::part(tone),
                high: get(tone, "highlights") as f32 / 100.,
                low: get(tone, "shadows") as f32 / 100.,
            });
        }
        Ok((Self { list, plain }, tones))
    }
    /// Si alguna mira la luz de alrededor.
    pub(crate) fn zoned(lit: &[(usize, Value)]) -> bool {
        lit.iter()
            .any(|(_, m)| !m["tone"]["highlights"].is_null() || !m["tone"]["shadows"].is_null())
    }
    /// Si alguna quita bruma.
    pub(crate) fn clears(&self) -> bool {
        self.list.iter().any(|l| l.haze > 0.)
    }
    /// Cuánta bruma quita cada una en un punto.
    pub(crate) fn hazes(&self, x: usize, y: usize) -> impl Iterator<Item = f64> {
        let list = self.list.iter().filter(|l| l.haze > 0.);
        list.map(move |l| l.haze * f64::from(self.weight(l, x, y)))
            .filter(|part| *part > 0.)
    }
    /// Cuánto cuenta una capa en un punto.
    fn weight(&self, l: &Layer, x: usize, y: usize) -> f32 {
        let k = l.mask.weight(x as f64 + 0.5, y as f64 + 0.5) as f32 * l.amount;
        match (&l.soft, &self.plain) {
            (Some(soft), Some(plain)) if k > 0. => {
                k * soft.weight(x, y, grey(plain.img.at(x, y))) as f32
            }
            _ => k,
        }
    }
    pub(crate) fn is_empty(&self) -> bool {
        self.list.is_empty()
    }
    /// Diafragmas que cambia cada color de un punto. `zone` es la luz de su zona, `done` lo que ya ha cambiado la foto entera.
    pub(crate) fn at(&self, x: usize, y: usize, zone: f32, done: f32) -> [f32; 3] {
        let (mut out, mut moved) = ([0.; 3], done);
        for l in &self.list {
            let k = self.weight(l, x, y);
            if k <= 0. {
                continue;
            }
            let zone = zone + moved + l.exposure * k;
            let change = Zone::change(zone, l.high, l.low);
            for (o, g) in out.iter_mut().zip(l.gains) {
                *o += (g + change) * k;
            }
            moved += (l.exposure + change) * k;
        }
        out
    }
}
fn grey(p: [u8; 3]) -> f64 {
    let p = p.map(f64::from);
    0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
}
fn small(img: &Rgb) -> Result<Rgb> {
    let k = (SIDE as f64 / img.w.max(img.h) as f64).min(1.);
    let fit = |n: usize| (js_round(n as f64 * k) as usize).max(1);
    img.shrunk(fit(img.w), fit(img.h))
}
/// Cuánto entra cada punto en el rango de una capa. Nada si no elige tonos.
fn chosen(img: &Rgb, range: &Tones) -> Option<Map> {
    let (w, h) = (img.w, img.h);
    let soft = Soft::new(img, range, w.max(h))?;
    let weight = |i| (soft.weight(i % w, i / w, grey(img.at(i % w, i / w))) * 255. + 0.5) as u8;
    let v = (0..w * h).into_par_iter().map(weight).collect();
    Some(Map { w, h, v })
}
