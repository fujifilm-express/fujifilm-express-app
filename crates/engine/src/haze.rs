//! Quita la bruma: mismas cuentas que `ui/haze.js`, que dibuja la vista previa del JPEG. En RAW se hace sobre el sensor.
//!
//! Sigue el artículo de He, Sun y Tang, «Single Image Haze Removal Using Dark Channel Prior» (2011): en una zona limpia
//! siempre hay algo casi negro en algún color, así que lo que le falta para serlo es la bruma que tiene delante.
use crate::{
    develop::{Edit, get},
    maths::smooth,
    rgb::Rgb,
};
use rayon::prelude::*;
use serde_json::Value;

/// El ajuste, de toda la foto o de una capa.
pub(crate) const KEY: &str = "dehaze";
/// Lado largo de la cuadrícula en la que se busca la bruma.
pub(crate) const SIDE: usize = 320;
/// Casillas de alrededor en las que se busca lo más oscuro y en las que se ajusta a los bordes.
const PATCH: usize = 2;
const AROUND: usize = 16;
/// Lo que puede variar la luz dentro de una zona sin que sea un borde.
const FLAT: f64 = 1e-3;
/// La parte de la bruma que se quita con el control al máximo: sin nada, lo lejano no parece lejano.
const MOST: f64 = 0.65;
/// Cuánto sube el color al quitarla: entero, los cielos quedan irreales.
const COLOR: f64 = 0.5;
/// Con menos bruma que esta, se quita cada vez menos.
const NEAR: f64 = 0.7;
/// Lo deprisa que deja de cambiar lo que brilla más que la bruma.
const FRONT: f64 = 10.;
/// De qué parte de la foto, la más cubierta, sale el color de la bruma.
const THICK: usize = 200;
/// Con menos luz que esta no hay bruma que quitar.
const DARK: f64 = 0.1;

type Px = [f64; 3];

fn luma(p: Px) -> f64 {
    0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
}
fn least(p: Px) -> f64 {
    p[0].min(p[1]).min(p[2])
}

/// Cuánta bruma hay que quitar, de 0 a 1.
pub(crate) fn part(e: &Edit) -> f64 {
    get(e, KEY) / 100. * MOST
}

/// La bruma de una foto: su color y cuánta hay en cada sitio. Solo depende de la foto.
pub(crate) struct Haze {
    w: usize,
    h: usize,
    /// Lo que ocupa la foto, en casillas: la última puede ir a medias.
    across: f64,
    down: f64,
    air: Px,
    /// Recta que da la bruma desde la luz de cada punto.
    fit: Vec<[f64; 2]>,
}
impl Haze {
    /// `cells`: la foto en una cuadrícula, con sus valores como se ven y no en lineal. None si no hay nada que quitar.
    pub(crate) fn new(cells: &[Px], w: usize, h: usize) -> Option<Self> {
        let dark: Vec<f64> = cells.iter().map(|p| least(*p)).collect();
        let dark = lowest(&dark, w, h);
        let mut order: Vec<usize> = (0..cells.len()).collect();
        order.sort_by(|a, b| dark[*b].total_cmp(&dark[*a]).then(a.cmp(b)));
        let top = &order[..cells.len().div_ceil(THICK)];
        let air: Px = std::array::from_fn(|c| {
            top.iter().map(|i| cells[*i][c]).sum::<f64>() / top.len() as f64
        });
        if least(air) < DARK {
            return None;
        }
        let share: Vec<f64> = cells
            .iter()
            .map(|p| least(std::array::from_fn(|c| p[c] / air[c])).min(1.))
            .collect();
        // Lo cercano casi no tiene: lo que se mide ahí es su propia luz, y quitarla apagaría las caras.
        let veil: Vec<f64> = lowest(&share, w, h)
            .into_iter()
            .map(|v| v * smooth(v / NEAR))
            .collect();
        let fit = follow(cells, &veil, w, h);
        Some(Self {
            w,
            h,
            across: w as f64,
            down: h as f64,
            air,
            fit,
        })
    }
    /// Un punto sin `part` de su bruma. `x` e `y`, en partes de la foto.
    pub(crate) fn clear(&self, x: f64, y: f64, p: Px, part: f64) -> Px {
        let (x, y) = (x * self.across, y * self.down);
        let side = |v: f64, n: usize| {
            let v = (v - 0.5).clamp(0., (n - 1) as f64);
            (v as usize, (v as usize + 1).min(n - 1), v.fract())
        };
        let ((i, i1, a), (j, j1, b)) = (side(x, self.w), side(y, self.h));
        let line = |c: usize| {
            let row = |j: usize| {
                let at = |i: usize| self.fit[j * self.w + i][c];
                at(i) * (1. - a) + at(i1) * a
            };
            row(j) * (1. - b) + row(j1) * b
        };
        let light = luma(p);
        // Nunca más de la que cabe en el punto: así nada baja de negro.
        let own = least(std::array::from_fn(|c| p[c] / self.air[c])).clamp(0., 1.);
        let haze = (line(0) * light + line(1)).clamp(0., own);
        // Lo que brilla más que la bruma está delante de ella. Cambia cada vez menos, sin invertir dos tonos.
        let air = luma(self.air);
        let over = (light / air - 1.).max(0.);
        let more = 1. + (1. / (1. - part * haze) - 1.) / (1. + FRONT * over);
        let grey = (air + (light - air) * more) / light.max(1e-6);
        std::array::from_fn(|c| {
            let own = self.air[c] + (p[c] - self.air[c]) * more;
            p[c] * grey + (own - p[c] * grey) * COLOR
        })
    }
}
/// Lo más bajo de alrededor de cada casilla.
fn lowest(src: &[f64], w: usize, h: usize) -> Vec<f64> {
    let near = |i: usize, n: usize| i.saturating_sub(PATCH)..(i + PATCH + 1).min(n);
    let low = |v: &mut dyn Iterator<Item = f64>| v.fold(f64::INFINITY, f64::min);
    let mid: Vec<f64> = (0..w * h)
        .map(|n| low(&mut near(n % w, w).map(|i| src[n / w * w + i])))
        .collect();
    (0..w * h)
        .map(|n| low(&mut near(n / w, h).map(|j| mid[j * w + n % w])))
        .collect()
}
/// Media de alrededor de cada casilla.
fn mean(src: &[f64], w: usize, h: usize) -> Vec<f64> {
    let near = |i: usize, n: usize| i.saturating_sub(AROUND)..(i + AROUND + 1).min(n);
    let mid: Vec<f64> = (0..w * h)
        .map(|n| {
            let r = near(n % w, w);
            let count = r.len() as f64;
            r.map(|i| src[n / w * w + i]).sum::<f64>() / count
        })
        .collect();
    (0..w * h)
        .map(|n| {
            let r = near(n / w, h);
            let count = r.len() as f64;
            r.map(|j| mid[j * w + n % w]).sum::<f64>() / count
        })
        .collect()
}
/// Ajusta `v`, que va a bloques, a los bordes de la foto: en cada casilla, la recta que lo da desde la luz.
fn follow(cells: &[Px], v: &[f64], w: usize, h: usize) -> Vec<[f64; 2]> {
    let light: Vec<f64> = cells.iter().map(|p| luma(*p)).collect();
    let mul = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(a, b)| a * b).collect::<Vec<_>>();
    let (ml, mv) = (mean(&light, w, h), mean(v, w, h));
    let (ll, lv) = (
        mean(&mul(&light, &light), w, h),
        mean(&mul(&light, v), w, h),
    );
    let lines = (0..w * h).map(|i| {
        let a = (lv[i] - ml[i] * mv[i]) / (ll[i] - ml[i] * ml[i] + FLAT);
        (a, mv[i] - a * ml[i])
    });
    let (a, b): (Vec<f64>, Vec<f64>) = lines.unzip();
    let (a, b) = (mean(&a, w, h), mean(&b, w, h));
    a.into_iter().zip(b).map(|(a, b)| [a, b]).collect()
}

/// La bruma de un JPEG entero y derecho, si el retoque la quita de algún sitio.
pub(crate) fn of(img: &Rgb, e: &Edit) -> Option<Haze> {
    let layers = e.get("masks").and_then(Value::as_array);
    let asked = |m: &Value| m["off"] != true && !m["tone"][KEY].is_null();
    if !e.contains_key(KEY) && !layers.into_iter().flatten().any(asked) {
        return None;
    }
    let f = img.w.max(img.h).div_ceil(SIDE);
    let (w, h) = (img.w.div_ceil(f), img.h.div_ceil(f));
    let cells: Vec<Px> = (0..w * h)
        .into_par_iter()
        .map(|n| {
            let (x, y) = (n % w * f, n / w * f);
            let (x1, y1) = ((x + f).min(img.w), (y + f).min(img.h));
            let mut sum = [0u32; 3];
            for j in y..y1 {
                for i in x..x1 {
                    for (s, v) in sum.iter_mut().zip(img.at(i, j)) {
                        *s += u32::from(v);
                    }
                }
            }
            sum.map(|s| f64::from(s) / ((x1 - x) * (y1 - y)) as f64 / 255.)
        })
        .collect();
    Some(Haze {
        across: img.w as f64 / f as f64,
        down: img.h as f64 / f as f64,
        ..Haze::new(&cells, w, h)?
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{develop::Place, focus, masks::Maps};
    use serde_json::json;

    /// La misma ladera con bruma que `ui/tests/haze.test.js`.
    fn scene(w: usize, h: usize) -> Rgb {
        Rgb::build(w, h, |x, y| {
            let (far, own) = ((h - y) * 190 / h, (x * 7 + y * 13) % 41);
            [10 + far + own, 20 + far + own / 2, 30 + far].map(|v| v as u8)
        })
    }
    fn develop(img: Rgb, edit: &Value, crop: (usize, usize, usize, usize)) -> Rgb {
        let e = crate::develop::clean(edit).unwrap().unwrap();
        let (base, haze) = ((img.w, img.h), of(&img, &e));
        let place = Place::new(base, 0., base, (0., 0.), false);
        let mut img = img.cropped(crop);
        let source = Some(img.part((0, 0, img.w, img.h)));
        focus::apply(&mut img, &e, &Maps::new(), base, &place, crop, source, haze);
        img
    }
    #[test]
    fn the_preview_and_the_export_remove_the_same_haze() {
        let cases: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/haze.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let n = |v: &Value| v.as_u64().unwrap() as usize;
            let (w, h, c) = (n(&case["w"]), n(&case["h"]), &case["crop"]);
            let crop = (n(&c["x"]), n(&c["y"]), n(&c["w"]), n(&c["h"]));
            let img = develop(scene(w, h), &case["edit"], crop);
            for p in case["points"].as_array().unwrap() {
                let got = img.at(n(&p[0]), n(&p[1]));
                assert_eq!(json!(got), json!([p[2], p[3], p[4]]), "{p}");
            }
        }
    }
    #[test]
    fn brighter_points_never_end_up_darker() {
        let img = scene(120, 90);
        let cells = img.px.as_chunks::<3>().0.iter();
        let cells: Vec<Px> = cells.map(|p| p.map(|v| f64::from(v) / 255.)).collect();
        let haze = Haze::new(&cells, 120, 90).unwrap();
        let mut last = 0.;
        for i in 0..=400 {
            let out = luma(haze.clear(60., 20., [f64::from(i) / 200.; 3], MOST));
            assert!(out >= last - 0.02, "{i}: {last} {out}");
            last = out;
        }
    }
    #[test]
    fn only_what_asks_for_it_is_measured() {
        let (img, edit) = (scene(60, 40), |v: Value| v.as_object().unwrap().clone());
        assert!(of(&img, &edit(json!({ "clarity": 5 }))).is_none());
        let layer = |off: bool| json!({ "masks": [{ "type": "tones", "off": off, "tone": { "dehaze": 9 } }] });
        assert!(of(&img, &edit(layer(false))).is_some());
        assert!(of(&img, &edit(layer(true))).is_none());
        let dark = Rgb::build(40, 30, |_, _| [20; 3]);
        assert!(of(&dark, &edit(json!({ "dehaze": 100 }))).is_none());
    }
}
