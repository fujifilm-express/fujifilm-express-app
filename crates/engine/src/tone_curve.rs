//! Curva de tonos: entre 2 y 8 puntos `[entrada, salida]` de 0 a 255. `ui/tone-curve.js` hace lo mismo en la vista previa.
use crate::error::{Error, Result};
use serde_json::{Value, json};

const MOST: usize = 8;

/// Valida una curva: ordenada y siempre creciente, para que no pueda invertir tonos. `None` si no cambia nada.
pub fn clean(input: Option<&Value>) -> Result<Option<Value>> {
    let Some(input) = input.filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let bad = || Error::new("Curva no válida");
    let list = input
        .as_array()
        .filter(|l| l.len() <= MOST)
        .ok_or_else(bad)?;
    let mut points = Vec::new();
    for p in list {
        let [x, y] = p.as_array().map(Vec::as_slice).ok_or_else(bad)? else {
            return Err(bad());
        };
        let whole = |v: &Value| {
            v.as_f64()
                .filter(|n| n.is_finite())
                .map(|n| crate::develop::js_round(n).clamp(0., 255.) as i64)
                .ok_or_else(bad)
        };
        points.push((whole(x)?, whole(y)?));
    }
    points.sort_by_key(|p| p.0);
    let mut out: Vec<(i64, i64)> = Vec::new();
    for (x, y) in points {
        match out.last() {
            Some(last) if x <= last.0 => {}
            last => {
                let low = last.map_or(0, |l| l.1);
                out.push((x, y.max(low)));
            }
        }
    }
    let ends = out.first().is_some_and(|p| p.0 == 0) && out.last().is_some_and(|p| p.0 == 255);
    if out.len() < 2 || (ends && out.iter().all(|(x, y)| x == y)) {
        return Ok(None);
    }
    Ok(Some(json!(out)))
}

/// Una curva ya validada, lista para aplicar.
pub struct Curve {
    points: Vec<(f64, f64)>,
    lean: Vec<f64>,
}
impl Curve {
    pub fn new(value: &Value) -> Option<Self> {
        let points: Vec<(f64, f64)> = value
            .as_array()?
            .iter()
            .filter_map(|p| Some((p.get(0)?.as_f64()?, p.get(1)?.as_f64()?)))
            .collect();
        let slope: Vec<f64> = points
            .windows(2)
            .map(|p| (p[1].1 - p[0].1) / (p[1].0 - p[0].0))
            .collect();
        let mut lean = vec![*slope.first()?];
        lean.extend(slope.windows(2).map(|s| {
            if s[0] > 0. && s[1] > 0. {
                2. * s[0] * s[1] / (s[0] + s[1])
            } else {
                0.
            }
        }));
        lean.push(*slope.last()?);
        Some(Self { points, lean })
    }
    /// Pasa por los puntos sin pasarse de ellos, y es plana antes del primero y después del último.
    pub fn at(&self, v: f64) -> f64 {
        let first = self.points[0];
        if v <= first.0 {
            return first.1;
        }
        for (p, m) in self.points.windows(2).zip(self.lean.windows(2)) {
            let ((x, y), (x1, y1)) = (p[0], p[1]);
            if v < x1 {
                let w = x1 - x;
                let t = (v - x) / w;
                let u = 1. - t;
                return y * (1. + 2. * t) * u * u
                    + y1 * t * t * (3. - 2. * t)
                    + w * t * u * (m[0] * u - m[1] * t);
            }
        }
        self.points[self.points.len() - 1].1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_curve_is_sorted_growing_and_optional() {
        let ok = |v: Value| clean(Some(&v)).unwrap();
        assert_eq!(ok(json!([[0, 0], [100, 100], [255, 255]])), None);
        assert_eq!(ok(json!([[9, 9]])), None);
        assert_eq!(clean(None).unwrap(), None);
        assert_eq!(
            ok(json!([
                [255, 200],
                [0, 40.4],
                [128, 20],
                [128, 90],
                [300, 9]
            ])),
            Some(json!([[0, 40], [128, 40], [255, 200]]))
        );
        for bad in [
            json!("x"),
            json!([[0, 0], [1]]),
            json!([[0, "a"], [1, 2]]),
            json!(vec![[0, 0]; 9]),
        ] {
            assert!(clean(Some(&bad)).is_err(), "{bad}");
        }
    }
}
