//! Suaviza a qué tonos afecta una capa: sin esto, el borde entre algo oscuro y algo claro pasa por los tonos elegidos y sale
//! un contorno. Es un filtro guiado por la luz de la foto, que no se sale de los bordes: mismas cuentas que `ui/tone-soft.js`.
use crate::{masks::Tones, maths::js_round, rgb::Rgb};
use rayon::prelude::*;

/// Lado de una celda respecto al lado largo, celdas vecinas que cuentan y contraste que ya es un borde.
const SIDE: f64 = 0.0025;
const NEAR: usize = 2;
const FLAT: f64 = 0.0025;

/// Lado en píxeles de cada celda, para una foto de `long` píxeles de largo.
pub(crate) fn cell_of(long: usize) -> usize {
    (js_round(long as f64 * SIDE) as usize).max(1)
}
/// Entre qué celdas cae el punto `i` y cuánto pesa la segunda.
pub(crate) fn between(i: usize, cell: usize, cells: usize) -> (usize, usize, f64) {
    let t = (i as f64 + 0.5) / cell as f64 - 0.5;
    let j = t.floor();
    (
        j.max(0.) as usize,
        ((j + 1.) as usize).min(cells - 1),
        t - j,
    )
}
/// El peso de cada tono en cada sitio: una recta por celda, `a · luz + b`.
pub(crate) struct Soft {
    cell: usize,
    w: usize,
    h: usize,
    lines: Vec<[f64; 2]>,
}
/// La media de cada celda con sus vecinas.
pub(crate) fn mean<const N: usize>(v: &[[f64; N]], w: usize, h: usize) -> Vec<[f64; N]> {
    let side = (2 * NEAR + 1) as f64;
    let pass = |v: &[[f64; N]], down: bool| -> Vec<[f64; N]> {
        (0..v.len())
            .into_par_iter()
            .map(|g| {
                let (x, y) = (g % w, g / w);
                let mut s = [0.; N];
                for d in 0..=2 * NEAR {
                    let near = |i: usize, n: usize| (i + d).saturating_sub(NEAR).min(n - 1);
                    let from = if down {
                        near(y, h) * w + x
                    } else {
                        y * w + near(x, w)
                    };
                    for (s, v) in s.iter_mut().zip(v[from]) {
                        *s += v;
                    }
                }
                s.map(|s| s / side)
            })
            .collect()
    };
    pass(&pass(v, false), true)
}
impl Soft {
    /// `long` es el lado largo de la foto entera. Sin rango no hay nada que suavizar.
    pub(crate) fn new(img: &Rgb, tones: &Tones, long: usize) -> Option<Soft> {
        if matches!(tones, Tones::All) || img.w == 0 || img.h == 0 {
            return None;
        }
        let cell = cell_of(long);
        let (w, h) = (img.w.div_ceil(cell), img.h.div_ceil(cell));
        let sums: Vec<[f64; 4]> = img
            .px
            .par_chunks(img.w * 3 * cell)
            .flat_map_iter(|rows| {
                let mut line = vec![[0.; 4]; w];
                for row in rows.chunks(img.w * 3) {
                    for (s, part) in line.iter_mut().zip(row.chunks(cell * 3)) {
                        for p in part.as_chunks::<3>().0 {
                            let l = luma(p.map(f64::from));
                            let k = tones.weight(l);
                            for (s, v) in
                                s.iter_mut()
                                    .zip([l / 255., k, l * l / 65025., l * k / 255.])
                            {
                                *s += v;
                            }
                        }
                    }
                }
                let rows = rows.len() / (img.w * 3);
                line.into_iter().enumerate().map(move |(x, s)| {
                    let n = (rows * cell.min(img.w - x * cell)) as f64;
                    s.map(|s| s / n)
                })
            })
            .collect();
        let lines: Vec<[f64; 2]> = mean(&sums, w, h)
            .into_iter()
            .map(|[l, p, ll, lp]| {
                let a = (lp - l * p) / ((ll - l * l).max(0.) + FLAT);
                [a, p - a * l]
            })
            .collect();
        let lines = mean(&lines, w, h);
        Some(Soft { cell, w, h, lines })
    }
    /// El peso del punto (`x`, `y`), que tiene la luz `l`.
    pub(crate) fn weight(&self, x: usize, y: usize, l: f64) -> f64 {
        let (c, d, t) = between(x, self.cell, self.w);
        let (a, b, f) = between(y, self.cell, self.h);
        let at = |x: usize, y: usize| self.lines[y * self.w + x];
        let mix =
            |p: [f64; 2], q: [f64; 2], f: f64| [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
        let [k, more] = mix(mix(at(c, a), at(c, b), f), mix(at(d, a), at(d, b), f), t);
        (k * l / 255. + more).clamp(0., 1.)
    }
}
fn luma(p: [f64; 3]) -> f64 {
    0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// La vista previa la calcula `ui/tone-soft.js`: ambos se comparan con los mismos valores.
    #[test]
    fn soft_weights_match_the_preview() {
        let f: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/soft.json")).unwrap();
        for case in f.as_array().unwrap() {
            let n = |k: &str| case[k].as_u64().unwrap() as usize;
            let (w, h) = (n("w"), n("h"));
            let px = case["grey"].as_array().unwrap().iter();
            let px = px.flat_map(|v| [v.as_u64().unwrap() as u8; 3]).collect();
            let img = Rgb { w, h, px };
            let soft = Soft::new(&img, &Tones::new(&case["range"]), n("long")).unwrap();
            for (i, want) in case["weights"].as_array().unwrap().iter().enumerate() {
                let got = soft.weight(i % w, i / w, f64::from(img.px[i * 3]));
                assert!(
                    (got - want.as_f64().unwrap()).abs() < 0.002,
                    "{i}: {got} {want}"
                );
            }
        }
    }
}
