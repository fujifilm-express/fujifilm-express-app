//! Ajuste por color: mismas cuentas que `ui/color-mix.js`, que dibuja la vista previa.
use crate::{
    develop::{Edit, gain, vivid},
    error::{Error, Result},
    maths::js_round,
    soft::{between, cell_of, mean},
};
use rayon::prelude::*;
use serde_json::{Value, json};

/// Cada color y dónde está su centro en la rueda, de 0 a 6.
const COLORS: [(&str, f64); 8] = [
    ("red", 0.),
    ("orange", 0.5),
    ("yellow", 1.),
    ("green", 2.),
    ("aqua", 3.),
    ("blue", 3.9),
    ("purple", 4.6),
    ("magenta", 5.3),
];
/// Tonos distintos: 256 en cada sexto de la rueda.
const STEPS: usize = 1536;

/// Valida los ajustes: por color, [tono, saturación, luz] de −100 a 100. None si no cambia nada.
pub fn clean(input: Option<&Value>) -> Result<Option<Value>> {
    let Some(input) = input.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let bad = || Error::new("Retoque no válido");
    let input = input.as_object().ok_or_else(bad)?;
    let mut out = Edit::new();
    for (key, _) in COLORS {
        let Some(v) = input.get(key).filter(|v| !v.is_null()) else {
            continue;
        };
        let v = v.as_array().filter(|v| v.len() == 3).ok_or_else(bad)?;
        let v = v
            .iter()
            .map(|n| Ok(js_round(n.as_f64().ok_or_else(bad)?.clamp(-100., 100.)) as i64))
            .collect::<Result<Vec<_>>>()?;
        if v.iter().any(|n| *n != 0) {
            out.insert(key.into(), json!(v));
        }
    }
    Ok((!out.is_empty()).then_some(Value::Object(out)))
}

/// Para cada tono, cuánto gira (en sextos de rueda), cuánta saturación suma y por cuánto multiplica la luz.
fn curves(mix: &Value) -> Vec<[f64; 3]> {
    let value = |key: &str| std::array::from_fn(|i| mix[key][i].as_f64().unwrap_or(0.));
    let mut at: Vec<(f64, [f64; 3])> = COLORS.iter().map(|(k, h)| (*h, value(k))).collect();
    at.push((6., value("red")));
    let mut k = 0;
    (0..STEPS)
        .map(|n| {
            let h = (n as f64 + 0.5) / 256.;
            while h >= at[k + 1].0 {
                k += 1;
            }
            let ((h0, a), (h1, b)) = (at[k], at[k + 1]);
            let t = (h - h0) / (h1 - h0);
            let s = t * t * (3. - 2. * t);
            let v: [f64; 3] = std::array::from_fn(|i| (a[i] + (b[i] - a[i]) * s) / 100.);
            [v[0] * 0.5, v[1], v[2].exp2() - 1.]
        })
        .collect()
}
/// Variación de color (al cuadrado, de 0 a 1) que ya cuenta como un borde.
const FLAT: f64 = 0.0003;
/// De una celda grande basta mirar uno de cada dos puntos, a lo ancho y a lo alto.
fn step_of(cell: usize) -> usize {
    if cell < 4 { 1 } else { 2 }
}

fn luma([r, g, b]: [f64; 3]) -> f64 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}
/// Dónde cae un color en la rueda, de 0 a 6.
fn hue([r, g, b]: [f64; 3], mx: f64, c: f64) -> f64 {
    let h = if mx == r {
        (g - b) / c
    } else if mx == g {
        (b - r) / c + 2.
    } else {
        (r - g) / c + 4.
    };
    if h < 0. { h + 6. } else { h }
}
/// Lo que toca a un color suelto: a los grises, nada, y a los colores apagados, poco.
fn share(p: [f64; 3], curves: &[[f64; 3]]) -> [f64; 3] {
    let mx = p[0].max(p[1]).max(p[2]);
    let c = mx - p[0].min(p[1]).min(p[2]);
    if c < 2. {
        return [0.; 3];
    }
    let k = (4. * c / mx).min(1.) * (c / 16.).min(1.);
    curves[((hue(p, mx, c) * 256.) as usize).min(STEPS - 1)].map(|v| v * k)
}
/// Lo que el rojo y el azul se apartan de la luz.
fn tint(p: [f64; 3]) -> [f64; 2] {
    let l = luma(p);
    [(p[0] - l) / 255., (p[2] - l) / 255.]
}
/// Aplica el ajuste a píxeles RGB. `long` es el lado largo de la foto entera.
///
/// En un cielo el tono baila de un punto a otro, y con él lo que le toca: salían cuadros y escalones. Aquí sale de un filtro
/// guiado por el color: una recta por celda desde `tint`. Alisa lo liso y no se sale de los bordes.
pub fn apply(px: &mut [u8], width: usize, long: usize, mix: &Value) {
    if width == 0 || px.is_empty() {
        return;
    }
    let curves = curves(mix);
    let ends: [(f64, f64); 3] = std::array::from_fn(|j| {
        let all = curves.iter().map(|v| v[j]);
        all.fold((0., 0.), |(a, b): (f64, f64), v| (a.min(v), b.max(v)))
    });
    let cell = cell_of(long);
    let step = step_of(cell);
    let (w, h) = (width.div_ceil(cell), (px.len() / 3 / width).div_ceil(cell));
    // Por celda: el color, sus cuadrados, lo que toca y lo que toca por el color.
    let sums: Vec<[f64; 14]> = px
        .par_chunks(width * 3 * cell)
        .flat_map_iter(|rows| {
            let mut line = vec![[0.; 14]; w];
            for row in rows.chunks(width * 3).step_by(step) {
                for (s, part) in line.iter_mut().zip(row.chunks(cell * 3)) {
                    for p in part.as_chunks::<3>().0.iter().step_by(step) {
                        let p = p.map(f64::from);
                        let ([u, v], t) = (tint(p), share(p, &curves));
                        for (s, v) in s.iter_mut().zip([u, v, u * u, u * v, v * v]) {
                            *s += v;
                        }
                        for (j, t) in t.iter().enumerate() {
                            s[5 + j] += t;
                            s[8 + j] += t * u;
                            s[11 + j] += t * v;
                        }
                    }
                }
            }
            let rows = (rows.len() / (width * 3)).div_ceil(step);
            line.into_iter().enumerate().map(move |(x, s)| {
                let n = (rows * cell.min(width - x * cell).div_ceil(step)) as f64;
                s.map(|s| s / n)
            })
        })
        .collect();
    let lines: Vec<[f64; 9]> = mean(&sums, w, h)
        .iter()
        .map(|m| {
            let (u, v) = (m[0], m[1]);
            let (a, b, d) = (m[2] - u * u + FLAT, m[3] - u * v, m[4] - v * v + FLAT);
            let mut out = [0.; 9];
            for j in 0..3 {
                let t = m[5 + j];
                let (p, q) = (m[8 + j] - t * u, m[11 + j] - t * v);
                let z = a * d - b * b;
                let (by_u, by_v) = ((p * d - q * b) / z, (q * a - p * b) / z);
                out[j * 3..j * 3 + 3].copy_from_slice(&[by_u, by_v, t - by_u * u - by_v * v]);
            }
            out
        })
        .collect();
    let lines = mean(&lines, w, h);
    px.par_chunks_mut(width * 3)
        .enumerate()
        .for_each(|(y, row)| {
            let (a, b, f) = between(y, cell, h);
            let line: Vec<[f64; 9]> = (0..w)
                .map(|x| blend(&lines[a * w + x], &lines[b * w + x], f))
                .collect();
            for (x, p) in row.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                let (c, d, t) = between(x, cell, w);
                let at = blend(&line[c], &line[d], t);
                let [u, v] = tint(p.map(f64::from));
                let k = std::array::from_fn(|j| {
                    let n = at[j * 3] * u + at[j * 3 + 1] * v + at[j * 3 + 2];
                    n.clamp(ends[j].0, ends[j].1)
                });
                *p = shift(*p, k);
            }
        });
}
fn blend(a: &[f64; 9], b: &[f64; 9], t: f64) -> [f64; 9] {
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
}
/// Gira, satura y aclara un punto. Lo que ya es muy vivo o muy claro cambia menos: así no se quema ni cambia de tono.
fn shift(p: [u8; 3], [turn, sat, light]: [f64; 3]) -> [u8; 3] {
    let old = p.map(f64::from);
    let [mut r, mut g, mut b] = old;
    let (mx, mn) = (r.max(g).max(b), r.min(g).min(b));
    let (c, l) = (mx - mn, luma(old));
    if turn != 0. && c >= 2. {
        let mut h = hue(old, mx, c) + turn;
        if h < 0. {
            h += 6.;
        } else if h >= 6. {
            h -= 6.;
        }
        let f = h.fract();
        let (up, down) = (mn + c * f, mx - c * f);
        (r, g, b) = match h as u8 {
            0 => (mx, up, mn),
            1 => (down, mx, mn),
            2 => (mn, mx, up),
            3 => (mn, down, mx),
            4 => (up, mn, mx),
            _ => (mx, mn, down),
        };
        // Girar el tono no debe cambiar la luz.
        let d = l - luma([r, g, b]);
        (r, g, b) = (r + d, g + d, b + d);
    }
    let sat = vivid(1. + sat, [r, g, b], l);
    let mut more = 1. + light;
    if light > 0. {
        let top = l + (r.max(g).max(b) - l) * sat;
        more = if top >= 255. {
            1.
        } else {
            255. * gain(top / 255., more) / top
        };
    }
    [r, g, b].map(|v| ((l + (v - l) * sat) * more + 0.5) as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_match_the_preview() {
        let cases: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/mix.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let mix = clean(Some(&case["mix"])).unwrap().unwrap();
            for pair in case["colors"].as_array().unwrap() {
                let rgb = |n: usize| -> [u8; 3] {
                    std::array::from_fn(|c| pair[n][c].as_u64().unwrap() as u8)
                };
                let mut px = rgb(0);
                apply(&mut px, 1, 1, &mix);
                let near = px.iter().zip(rgb(1)).all(|(a, b)| a.abs_diff(b) <= 1);
                assert!(near, "{mix} {pair}: {px:?}");
            }
        }
    }
    #[test]
    fn odd_values_are_refused() {
        for bad in [
            json!(3),
            json!({ "red": 5 }),
            json!({ "red": [1, 2] }),
            json!({ "blue": [1, "a", 0] }),
        ] {
            assert!(clean(Some(&bad)).is_err(), "{bad}");
        }
        let got = clean(Some(
            &json!({ "red": [0, 0, 0], "blue": [900, -0.2, 3.6], "otro": 1 }),
        ));
        assert_eq!(got.unwrap(), Some(json!({ "blue": [100, 0, 4] })));
        assert_eq!(clean(Some(&json!({}))).unwrap(), None);
    }
}
