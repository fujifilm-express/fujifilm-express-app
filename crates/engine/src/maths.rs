//! Cuentas que usan varios módulos. En la vista previa las hacen `ui/num.js` y `Math.round`.
use serde_json::Value;

/// Redondea como `Math.round`: los medios, siempre hacia arriba.
pub(crate) fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}
/// Paso suave de 0 a 1.
pub(crate) fn smooth(t: f64) -> f64 {
    let v = t.clamp(0., 1.);
    v * v * (3. - 2. * v)
}
/// Un número de la interfaz entre `min` y `max`, con `unit` pasos por unidad. `None` si no es un número.
pub(crate) fn limited(v: &Value, min: f64, max: f64, unit: f64) -> Option<f64> {
    let n = v.as_f64().filter(|n| n.is_finite())?;
    Some((n.clamp(min, max) * unit).round() / unit)
}
