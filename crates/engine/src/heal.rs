//! Corrector de manchas: misma matemática que `ui/heal.js`, que dibuja la vista previa.
use crate::{
    develop::{Edit, Rgb},
    error::{Error, Result},
    recipe::num,
};
use rayon::prelude::*;
use serde_json::{Value, json};

const MAX: usize = 100;
fn bad() -> Error {
    Error::new("Corrección no válida")
}

/// Manchas validadas: centro, radio (en partes del lado largo) y centro del trozo que la tapa.
pub fn clean(input: Option<&Value>) -> Result<Vec<Value>> {
    let list = match input {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(v) => v.as_array().filter(|l| l.len() <= MAX).ok_or_else(bad)?,
    };
    list.iter()
        .map(|s| {
            let at = |k: &str, min: f64, max: f64| {
                let v = s[k].as_f64().filter(|v| v.is_finite()).ok_or_else(bad)?;
                Ok::<_, Error>(num((v.clamp(min, max) * 1e5).round() / 1e5))
            };
            Ok(
                json!({ "x": at("x", 0., 1.)?, "y": at("y", 0., 1.)?, "r": at("r", 0.002, 0.08)?,
                "fx": at("fx", 0., 1.)?, "fy": at("fy", 0., 1.)? }),
            )
        })
        .collect()
}

fn pixel(img: &Rgb, x: i64, y: i64) -> usize {
    let (x, y) = (x.clamp(0, img.w as i64 - 1), y.clamp(0, img.h as i64 - 1));
    (y as usize * img.w + x as usize) * 3
}
fn average(img: &Rgb, x: i64, y: i64, half: i64) -> [f64; 3] {
    let (mut sum, n) = ([0.; 3], ((2 * half + 1) * (2 * half + 1)) as f64);
    for j in -half..=half {
        for i in -half..=half {
            let o = pixel(img, x + i, y + j);
            for (s, v) in sum.iter_mut().zip(&img.px[o..o + 3]) {
                *s += f64::from(*v);
            }
        }
    }
    sum.map(|v| v / n)
}

/// Tapa las manchas una tras otra. La foto va ya derecha y reducida, sin girar ni recortar.
pub fn apply(img: &mut Rgb, e: &Edit) {
    let Some(spots) = e.get("spots").and_then(Value::as_array) else {
        return;
    };
    let (w, h, long) = (img.w as f64, img.h as f64, img.w.max(img.h) as f64);
    let round: [(f64, f64); 32] = std::array::from_fn(|i| {
        let (s, c) = (i as f64 * std::f64::consts::PI / 16.).sin_cos();
        (c, s)
    });
    for s in spots {
        let get = |k: &str| s[k].as_f64().unwrap_or(0.);
        let (cx, cy, r) = (get("x") * w, get("y") * h, (get("r") * long).max(1.5));
        let dx = ((get("fx") - get("x")) * w + 0.5).floor() as i64;
        let dy = ((get("fy") - get("y")) * h + 0.5).floor() as i64;
        let half = ((r * 0.12 + 0.5).floor() as i64).min(8);
        // Lo que hay que sumar al trozo para que su borde coincida con el de la mancha.
        let rim = round.map(|(c, s)| {
            let (x, y) = ((cx + c * r).floor() as i64, (cy + s * r).floor() as i64);
            let (a, b) = (average(img, x, y, half), average(img, x + dx, y + dy, half));
            [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
        });
        let span = |c: f64, n: usize| {
            let end = ((c + r).floor() as i64).min(n as i64 - 1);
            ((c - r).floor() as i64).max(0)..end + 1
        };
        let src = &*img;
        // Se calcula entero antes de escribir: el trozo puede pisar la mancha.
        let out: Vec<(usize, [u8; 3])> = span(cy, img.h)
            .into_par_iter()
            .flat_map_iter(|y| {
                let rim = &rim;
                let round = &round;
                span(cx, src.w).filter_map(move |x| {
                    let (ux, uy) = ((x as f64 + 0.5 - cx) / r, (y as f64 + 0.5 - cy) / r);
                    let d = (ux * ux + uy * uy).sqrt();
                    if d >= 1. {
                        return None;
                    }
                    let (mut sum, mut add) = (0., [0.; 3]);
                    for ((c, s), t) in round.iter().zip(rim) {
                        let (ex, ey) = (ux - c, uy - s);
                        let k = 1. / (ex * ex + ey * ey + 1e-4);
                        sum += k;
                        for (a, t) in add.iter_mut().zip(t) {
                            *a += k * t;
                        }
                    }
                    let t = ((1. - d) / 0.2).min(1.);
                    let mix = t * t * (3. - 2. * t);
                    let (o, from) = (pixel(src, x, y), pixel(src, x + dx, y + dy));
                    let px = std::array::from_fn(|c| {
                        let (was, new) = (f64::from(src.px[o + c]), f64::from(src.px[from + c]));
                        let v = was + (new + add[c] / sum - was) * mix;
                        (v.clamp(0., 255.) + 0.5) as u8
                    });
                    Some((o, px))
                })
            })
            .collect();
        for (o, px) in out {
            img.px[o..o + 3].copy_from_slice(&px);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La vista previa la calcula `ui/heal.js`: ambos se comparan con los mismos píxeles.
    #[test]
    fn pixels_match_the_preview() {
        let f: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/heal.json")).unwrap();
        let bytes = |v: &Value| -> Vec<u8> {
            let list = v.as_array().unwrap().iter();
            list.map(|n| n.as_u64().unwrap() as u8).collect()
        };
        for case in f["cases"].as_array().unwrap() {
            let n = |k: &str| f[k].as_u64().unwrap() as usize;
            let mut img = Rgb {
                w: n("w"),
                h: n("h"),
                px: bytes(&f["px"]),
            };
            apply(&mut img, case["edit"].as_object().unwrap());
            let want = bytes(&case["px"]);
            let worst = img.px.iter().zip(&want).map(|(a, b)| a.abs_diff(*b)).max();
            assert!(worst <= Some(1), "{}: {worst:?}", case["edit"]);
        }
    }
    #[test]
    fn spots_are_checked() {
        let spot = json!({ "x": 0.5, "y": -3, "r": 9, "fx": 0.123456789, "fy": 1 });
        let got = clean(Some(&json!([spot]))).unwrap();
        assert_eq!(
            got,
            [json!({ "x": 0.5, "y": 0, "r": 0.08, "fx": 0.12346, "fy": 1 })]
        );
        assert!(clean(Some(&json!([{ "x": 0.5 }]))).is_err());
        assert!(clean(Some(&json!(vec![spot; MAX + 1]))).is_err());
    }
}
