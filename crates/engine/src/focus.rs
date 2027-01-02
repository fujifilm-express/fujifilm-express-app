//! Desenfoque, neblina, detalle y bruma por zonas, antes de la luz y el color: mismas cuentas que `ui/focus.js`, que dibuja la vista previa.
//! El desenfoque sube de nivel con el peso de la capa: en su borde suave desenfoca menos, como una lente, sin doble imagen.
use crate::{
    detail::{self, luma},
    develop::{Edit, Place, get},
    haze::{self, Haze},
    masks::{Maps, Mask, Tones},
    maths::smooth,
    rgb::Rgb,
    soft::Soft,
};
use rayon::prelude::*;
use serde_json::Value;
use std::collections::HashMap;

/// Los niveles del control, cada uno el doble del anterior, y el resplandor de la neblina.
const LEVELS: [f64; 5] = [0.001, 0.002, 0.004, 0.008, 0.016];
const GLOW: f64 = 0.03;
/// Lo que se calcula aquí y no con la luz y el color.
pub(crate) const KEYS: [&str; 8] = [
    "blur",
    "mist",
    "clarity",
    "sharpen",
    "denoise",
    haze::KEY,
    "shadows",
    "highlights",
];
/// De eso, lo que aquí también se hace en toda la foto. Lo demás va en `detail.rs`.
const WHOLE: [&str; 3] = ["blur", "mist", haze::KEY];

fn level(n: usize) -> f64 {
    LEVELS.get(n).copied().unwrap_or(GLOW)
}
/// Qué desenfoques pide un ajuste: los niveles de `LEVELS` y, detrás, el resplandor.
fn wanted(tone: &Edit) -> impl Iterator<Item = usize> {
    let top = (get(tone, "blur") / 100. * LEVELS.len() as f64).ceil() as usize;
    (0..top).chain((get(tone, "mist") != 0.).then_some(LEVELS.len()))
}
/// La luz y el color de un punto de una imagen ya desenfocada.
fn at(px: &[u8], n: usize) -> [f32; 3] {
    [px[n], px[n + 1], px[n + 2]].map(f32::from)
}

#[allow(clippy::too_many_arguments)]
/// Aplica lo de toda la foto y lo de cada capa, en orden, a una imagen ya girada y recortada.
pub(crate) fn apply(
    img: &mut Rgb,
    e: &Edit,
    maps: &Maps,
    base: (usize, usize),
    place: &Place,
    crop: (usize, usize, usize, usize),
    source: Option<Rgb>,
    haze: Option<Haze>,
) {
    let Some(source) = source else { return };
    let long = base.0.max(base.1);
    let (mut soft, mut fine) = (HashMap::new(), detail::Blurs::default());
    let mut run = |tone: &Edit, layer: Option<&Value>| {
        let mask = layer.map(|m| Mask::new(m, base.0 as f64, base.1 as f64, maps));
        let w = img.w;
        // Lo que la app ha encontrado tiene un borde claro: se desenfoca sin mezclarlo con lo de fuera.
        let found = mask
            .as_ref()
            .filter(|_| layer.is_some_and(|m| m["what"].is_string()) && get(tone, "blur") > 0.);
        let inside: Option<Vec<Vec<u8>>> = found.map(|m| {
            let own: Vec<f32> = (0..w * img.h)
                .into_par_iter()
                .map(|n| {
                    let (bx, by) =
                        place.base((n % w + crop.0) as f64 + 0.5, (n / w + crop.1) as f64 + 0.5);
                    m.weight(bx, by) as f32
                })
                .collect();
            wanted(tone)
                .filter(|n| *n < LEVELS.len())
                .map(|n| detail::blurred_inside(&source, long as f64 * level(n), &own))
                .collect()
        });
        for n in wanted(tone).filter(|n| inside.is_none() || *n == LEVELS.len()) {
            soft.entry(n)
                .or_insert_with(|| detail::blurred(&source, long as f64 * level(n)));
        }
        let edge = detail::Edge::new(tone, long);
        fine.prepare(&source, &edge, long);
        let top = (get(tone, "blur") / 100. * LEVELS.len() as f64) as f32;
        let mist = (get(tone, "mist") / 100.) as f32;
        let glow = soft.get(&LEVELS.len()).filter(|_| mist != 0.);
        let haze = haze
            .as_ref()
            .map(|z| (z, haze::part(tone)))
            .filter(|z| z.1 > 0.);
        let level_of = |n: usize| match &inside {
            Some(own) => own.get(n),
            None => soft.get(&n),
        };
        let part = layer.and_then(|m| m["amount"].as_f64()).unwrap_or(1.);
        let range = layer.map_or(Tones::All, |m| Tones::new(&m["range"]));
        let near = Soft::new(img, &range, long);
        img.px
            .par_chunks_mut(w * 3)
            .enumerate()
            .for_each(|(y, row)| {
                for (x, p) in row.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                    let mut v = p.map(f32::from);
                    let (bx, by) = if mask.is_some() || haze.is_some() {
                        place.base((x + crop.0) as f64 + 0.5, (y + crop.1) as f64 + 0.5)
                    } else {
                        (0., 0.)
                    };
                    let k = mask.as_ref().map_or(1., |m| m.weight(bx, by));
                    let tones = near
                        .as_ref()
                        .map_or(1., |s| s.weight(x, y, f64::from(luma(v))));
                    let k = (k * part * tones) as f32;
                    if k <= 0. {
                        continue;
                    }
                    let n = y * w + x;
                    let d = fine.delta(&edge, n) * k;
                    v = v.map(|c| c + d);
                    let m = 1. + (fine.lift(&edge, n, v) - 1.) * k;
                    v = v.map(|c| c * m);
                    let t = top * k;
                    let (j, f) = (t as usize, t.fract());
                    if let Some(a) = j.checked_sub(1).and_then(level_of) {
                        v = at(a, n * 3);
                    }
                    if let (true, Some(z)) = (f > 0., level_of(j).filter(|_| j < LEVELS.len())) {
                        let z = at(z, n * 3);
                        v = std::array::from_fn(|c| v[c] + (z[c] - v[c]) * f);
                    }
                    if let Some(g) = glow {
                        let g = at(g, n * 3);
                        let h = smooth((f64::from(luma(g)) / 255. - 0.1) / 0.6) as f32;
                        let m = mist * k * (0.1 + 0.65 * h) / 255.;
                        v = std::array::from_fn(|c| v[c] + (255. - v[c]) * g[c] * m);
                    }
                    if let Some((haze, part)) = haze {
                        let (x, y) = (bx / base.0 as f64, by / base.1 as f64);
                        let p = v.map(|c| f64::from((c + 0.5) as u8) / 255.);
                        v = haze
                            .clear(x, y, p, part * f64::from(k))
                            .map(|c| (c * 255.) as f32);
                    }
                    *p = v.map(|c| (c + 0.5) as u8);
                }
            });
    };
    let whole: Edit = e
        .iter()
        .filter(|(k, _)| WHOLE.contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if !whole.is_empty() {
        run(&whole, None);
    }
    for m in layers(e) {
        // Sin cielo o sujeto en la foto no hay nada que ajustar.
        let known = m["what"].as_str().is_none_or(|k| maps.contains_key(k));
        if let (true, Some(tone)) = (known, m["tone"].as_object()) {
            run(tone, Some(m));
        }
    }
}
/// Las capas a la vista que desenfocan o afinan.
fn layers(e: &Edit) -> impl Iterator<Item = &Value> {
    let list = e.get("masks").and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .filter(|m| m["off"] != true && KEYS.iter().any(|k| !m["tone"][k].is_null()))
}
/// Si hace falta guardar la foto como estaba antes del detalle: de ella salen los desenfoques.
pub(crate) fn needed(e: &Edit) -> bool {
    WHOLE.iter().any(|k| e.contains_key(*k)) || layers(e).next().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La vista previa la calcula `ui/focus.js`: ambos se comparan con los mismos píxeles.
    #[test]
    fn pixels_match_the_preview() {
        let f: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/focus.json")).unwrap();
        let bytes = |v: &Value| -> Vec<u8> {
            let list = v.as_array().unwrap().iter();
            list.map(|n| n.as_u64().unwrap() as u8).collect()
        };
        let n = |k: &str| f[k].as_u64().unwrap() as usize;
        let (w, h, base) = (n("w"), n("h"), (n("bw"), n("bh")));
        let crop = (n("x"), n("y"), w, h);
        for case in f["cases"].as_array().unwrap() {
            let px = bytes(&f["px"]);
            let mut img = Rgb { w, h, px };
            let e = crate::develop::clean(&case["edit"]).unwrap().unwrap();
            let place = Place::new(base, 0., base, (0., 0.), false);
            let mut maps = Maps::new();
            if let Some(what) = case["map"]["what"].as_str() {
                let n = |k: &str| case["map"][k].as_u64().unwrap() as usize;
                let map = crate::segment::Map {
                    w: n("w"),
                    h: n("h"),
                    v: bytes(&case["map"]["v"]),
                };
                maps.insert(what.into(), map);
            }
            let source = needed(&e).then(|| img.part((0, 0, w, h)));
            detail::apply(&mut img, &e, base.0.max(base.1));
            apply(&mut img, &e, &maps, base, &place, crop, source, None);
            img.tone(&e, base.0.max(base.1));
            crate::masks::apply(&mut img, &e, &maps, base, &place, crop);
            let want = bytes(&case["px"]);
            let worst = img.px.iter().zip(&want).map(|(a, b)| a.abs_diff(*b)).max();
            assert!(worst <= Some(2), "{}: {worst:?}", case["edit"]);
        }
    }
}
