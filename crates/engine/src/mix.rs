//! Ajuste por color: mismas cuentas que `ui/color-mix.js`, que dibuja la vista previa.
use crate::{
    develop::Edit,
    error::{Error, Result},
    maths::js_round,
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
/// Aplica el ajuste a píxeles RGB. Los grises no cambian y los colores apagados, poco.
pub fn apply(px: &mut [u8], width: usize, mix: &Value) {
    let curves = curves(mix);
    px.par_chunks_mut(width * 3).for_each(|row| {
        for p in row.as_chunks_mut::<3>().0 {
            *p = shift(*p, &curves);
        }
    });
}
fn shift(p: [u8; 3], curves: &[[f64; 3]]) -> [u8; 3] {
    let [mut r, mut g, mut b] = p.map(f64::from);
    let (mx, mn) = (r.max(g).max(b), r.min(g).min(b));
    let c = mx - mn;
    if c < 2. {
        return p;
    }
    let mut h = if mx == r {
        (g - b) / c
    } else if mx == g {
        (b - r) / c + 2.
    } else {
        (r - g) / c + 4.
    };
    if h < 0. {
        h += 6.;
    }
    let [turn, sat, light] = curves[((h * 256.) as usize).min(STEPS - 1)];
    if turn == 0. && sat == 0. && light == 0. {
        return p;
    }
    let k = (4. * c / mx).min(1.) * (c / 16.).min(1.);
    let luma = |r: f64, g: f64, b: f64| 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let l = luma(r, g, b);
    if turn != 0. {
        h += turn * k;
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
        let d = l - luma(r, g, b);
        (r, g, b) = (r + d, g + d, b + d);
    }
    let (s, m) = (1. + sat * k, 1. + light * k);
    [r, g, b].map(|v| ((l + (v - l) * s) * m + 0.5) as u8)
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
                apply(&mut px, 1, &mix);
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
