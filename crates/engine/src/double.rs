//! Doble exposición: misma cuenta que `ui/double.js`, que dibuja la vista previa con las mezclas del navegador.
use crate::{
    develop::{Rgb, js_round},
    error::{Error, Result},
    recipe::num,
};
use rayon::prelude::*;
use serde_json::{Value, json};

fn bad() -> Error {
    Error::new("Doble exposición no válida")
}

/// Validada: qué foto, modo, intensidad (0 a 100), centro respecto al de la primera, tamaño (1 la cubre), cuartos de vuelta y espejo.
pub fn clean(input: Option<&Value>) -> Result<Option<Value>> {
    let Some(d) = input.filter(|d| !d.is_null()) else {
        return Ok(None);
    };
    let photo = d["photo"]
        .as_str()
        .filter(|p| (1..=64).contains(&p.len()))
        .filter(|p| p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
        .ok_or_else(bad)?;
    let mode = d["mode"]
        .as_str()
        .filter(|m| matches!(*m, "additive" | "bright" | "dark" | "average"))
        .ok_or_else(bad)?;
    let at = |k: &str, min: f64, max: f64, unit: f64| {
        let v = d[k].as_f64().filter(|v| v.is_finite()).ok_or_else(bad)?;
        Ok::<_, Error>(num((v.clamp(min, max) * unit).round() / unit))
    };
    let mut out = json!({ "photo": photo, "mode": mode, "amount": at("amount", 0., 100., 1.)?,
        "x": at("x", -1., 1., 1e5)?, "y": at("y", -1., 1., 1e5)?, "size": at("size", 0.2, 5., 1e3)? });
    let turns = d["turns"].as_i64().unwrap_or(0).rem_euclid(4);
    if turns != 0 {
        out["turns"] = json!(turns);
    }
    if d["flip"] == true {
        out["flip"] = json!(true);
    }
    Ok(Some(out))
}

/// Dónde cae una segunda foto de `size` en una primera de `base`: esquina y medidas, en píxeles enteros.
fn place(base: (usize, usize), size: (usize, usize), d: &Value) -> (i64, i64, usize, usize) {
    let get = |k: &str| d[k].as_f64().unwrap_or(0.);
    let (bw, bh, w, h) = (base.0 as f64, base.1 as f64, size.0 as f64, size.1 as f64);
    let s = (bw / w).max(bh / h) * get("size");
    let (l, t) = (
        bw / 2. + get("x") * bw - w * s / 2.,
        bh / 2. + get("y") * bh - h * s / 2.,
    );
    let (left, top) = (js_round(l), js_round(t));
    let side = |from: f64, start: f64, n: f64| (js_round(from + n * s) - start).max(1.) as usize;
    (left as i64, top as i64, side(l, left, w), side(t, top, h))
}

/// `a` es la primera foto y `b`, la segunda.
fn blend(mode: &str, a: f64, b: f64) -> f64 {
    match mode {
        "bright" => a.max(b),
        "dark" => a.min(b),
        "average" => (a + b) / 2.,
        _ => a + b - a * b / 255.,
    }
}

/// Mezcla `second` con la foto, que va ya derecha y reducida, sin girar ni recortar. `second` también va derecha.
pub fn apply(img: &mut Rgb, second: Rgb, d: &Value) -> Result<()> {
    let mode = d["mode"].as_str().unwrap_or("");
    let amount = d["amount"].as_f64().unwrap_or(0.) / 100.;
    let mut over = second;
    if d["flip"] == true {
        over = over.oriented(2);
    }
    over = over.oriented([1, 6, 3, 8][d["turns"].as_u64().unwrap_or(0) as usize & 3]);
    let (left, top, w, h) = place((img.w, img.h), (over.w, over.h), d);
    // Al ampliarla no se hace entera: con mucho aumento no cabría en memoria.
    if w < over.w && h < over.h {
        over = over.resized(w, h)?;
    }
    let (kx, ky) = (over.w as f64 / w as f64, over.h as f64 / h as f64);
    let near = |v: f64, n: usize| {
        let v = v.clamp(0., (n - 1) as f64);
        let i = v as usize;
        (i, (i + 1).min(n - 1), v - i as f64)
    };
    let width = img.w;
    img.px
        .par_chunks_mut(width * 3)
        .enumerate()
        .for_each(|(y, row)| {
            let y = y as i64 - top;
            if y < 0 || y >= h as i64 {
                return;
            }
            let (y0, y1, fy) = near((y as f64 + 0.5) * ky - 0.5, over.h);
            for (x, p) in row.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                let x = x as i64 - left;
                if x < 0 || x >= w as i64 {
                    continue;
                }
                let (x0, x1, fx) = near((x as f64 + 0.5) * kx - 0.5, over.w);
                for (c, p) in p.iter_mut().enumerate() {
                    let at = |x: usize, y: usize| f64::from(over.px[(y * over.w + x) * 3 + c]);
                    let up = at(x0, y0) + (at(x1, y0) - at(x0, y0)) * fx;
                    let down = at(x0, y1) + (at(x1, y1) - at(x0, y1)) * fx;
                    let a = f64::from(*p);
                    let v = a + (blend(mode, a, up + (down - up) * fy) - a) * amount;
                    *p = (v + 0.5).clamp(0., 255.) as u8;
                }
            }
        });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La vista previa la sitúa `ui/double.js`: ambos se comparan con los mismos casos.
    #[test]
    fn placement_and_cleaning_match_the_preview() {
        let f: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/double.json")).unwrap();
        for c in f["place"].as_array().unwrap() {
            let n = |i: usize| c["sizes"][i].as_u64().unwrap() as usize;
            let odd = c["edit"]["turns"].as_u64().unwrap_or(0) % 2 == 1;
            let size = if odd { (n(3), n(2)) } else { (n(2), n(3)) };
            let (x, y, w, h) = place((n(0), n(1)), size, &c["edit"]);
            assert_eq!(json!([x, y, w, h]), c["at"], "{c}");
        }
        for c in f["clean"].as_array().unwrap() {
            assert_eq!(clean(Some(&c[0])).unwrap().unwrap(), c[1]);
        }
        for c in f["bad"].as_array().unwrap() {
            assert!(clean(Some(c)).is_err(), "{c}");
        }
        assert!(clean(None).unwrap().is_none());
    }
    #[test]
    fn each_mode_blends_as_the_camera_does() {
        let flat = |w, h, v: u8| Rgb {
            w,
            h,
            px: vec![v; w * h * 3],
        };
        let run = |mode: &str, amount: i32, size: f64| {
            let mut img = flat(8, 6, 100);
            let d = json!({ "photo": "a", "mode": mode, "amount": amount, "x": 0, "y": 0, "size": size });
            apply(&mut img, flat(16, 12, 200), &d).unwrap();
            (img.px[(3 * 8 + 4) * 3], img.px[0])
        };
        assert_eq!(run("additive", 100, 1.), (222, 222)); // 100 + 200 − 100·200/255
        assert_eq!(run("bright", 100, 1.), (200, 200));
        assert_eq!(run("dark", 100, 1.), (100, 100));
        assert_eq!(run("average", 100, 1.), (150, 150));
        assert_eq!(run("bright", 50, 3.), (150, 150));
        assert_eq!(run("bright", 0, 1.), (100, 100));
        // Más pequeña que la primera, fuera no toca nada.
        assert_eq!(run("bright", 100, 0.5), (200, 100));
    }
}
