//! Recetas: ajustes de la cámara normalizados. La firma (JSON ordenado) es la clave en la biblioteca y no puede cambiar.
use crate::{
    error::{Result, err},
    exif::Maker,
};
use serde_json::{Map, Value, json};
use std::collections::HashSet;

pub type Recipe = Map<String, Value>;

/// Los enteros se guardan sin decimales, igual que los escribe JavaScript.
pub fn num(v: f64) -> Value {
    if v.fract() == 0. {
        json!(v as i64)
    } else {
        json!(v)
    }
}
pub fn text<'a>(r: &'a Recipe, k: &str) -> &'a str {
    r.get(k).and_then(Value::as_str).unwrap_or("")
}
pub fn number(r: &Recipe, k: &str) -> f64 {
    r.get(k).and_then(Value::as_f64).unwrap_or(0.)
}
pub fn is_mono(sim: &str) -> bool {
    ["Acros", "Monochrome", "Sepia"]
        .iter()
        .any(|p| sim.starts_with(p))
}
fn is_priority(dr: &str) -> bool {
    dr.starts_with("Prioridad")
}

fn pick<T: Copy>(v: Option<i64>, table: &[(i64, T)]) -> Option<T> {
    let v = v?;
    table.iter().find(|(k, _)| *k == v).map(|(_, t)| *t)
}

// Lo que escribe la cámara en cada campo de Fuji.
/// `Saturation` (0x1003): también dice si es en blanco y negro.
const MONO: &[(i64, &str)] = &[
    (0x300, "Monochrome"),
    (0x301, "Monochrome+R"),
    (0x302, "Monochrome+Ye"),
    (0x303, "Monochrome+G"),
    (0x310, "Sepia"),
    (0x500, "Acros"),
    (0x501, "Acros+R"),
    (0x502, "Acros+Ye"),
    (0x503, "Acros+G"),
];
/// `FilmMode` (0x1401).
const FILM: &[(i64, &str)] = &[
    (0, "Provia"),
    (0x100, "F1/Studio Portrait"),
    (0x110, "F1a/Studio Portrait Enhanced Saturation"),
    (0x120, "Astia"),
    (0x130, "F1c/Studio Portrait Increased Sharpness"),
    (0x200, "Velvia"),
    (0x300, "F3/Studio Portrait Ex"),
    (0x400, "Velvia"),
    (0x500, "Pro Neg. Std"),
    (0x501, "Pro Neg. Hi"),
    (0x600, "Classic Chrome"),
    (0x700, "Eterna"),
    (0x800, "Classic Negative"),
    (0x900, "Eterna Bleach Bypass"),
    (0xa00, "Nostalgic Neg"),
    (0xb00, "Reala ACE"),
    (0xc00, "Forte Chrome"),
];
/// `WhiteBalance` (0x1002).
const WHITE: &[(i64, &str)] = &[
    (0, "Auto"),
    (1, "Auto (white priority)"),
    (2, "Auto (ambiance priority)"),
    (0x100, "Daylight"),
    (0x200, "Cloudy"),
    (0x300, "Daylight Fluorescent"),
    (0x301, "Day White Fluorescent"),
    (0x302, "White Fluorescent"),
    (0x303, "Warm White Fluorescent"),
    (0x304, "Living Room Warm White Fluorescent"),
    (0x400, "Incandescent"),
    (0x500, "Flash"),
    (0x600, "Underwater"),
    (0xf00, "Custom"),
    (0xf01, "Custom2"),
    (0xf02, "Custom3"),
    (0xf03, "Custom4"),
    (0xf04, "Custom5"),
    (0xff0, "Kelvin"),
];
/// `GrainEffectRoughness` (0x1047).
const GRAIN: &[(i64, &str)] = &[
    (16, "Weak/Small"),
    (32, "Weak"),
    (48, "Strong/Small"),
    (64, "Strong"),
];
/// `Saturation` (0x1003), en color.
const COLOR: &[(i64, i64)] = &[
    (0, 0),
    (0x80, 1),
    (0x100, 2),
    (0xc0, 3),
    (0xe0, 4),
    (0x180, -1),
    (0x400, -2),
    (0x4c0, -3),
    (0x4e0, -4),
];
/// `Sharpness` (0x1001).
const SHARP: &[(i64, i64)] = &[
    (0, -4),
    (1, -3),
    (2, -2),
    (3, 0),
    (4, 2),
    (5, 3),
    (6, 4),
    (0x82, -1),
    (0x84, 1),
];
/// `NoiseReduction` (0x100e).
const NOISE: &[(i64, i64)] = &[
    (0, 0),
    (0x100, 2),
    (0x180, 1),
    (0x1c0, 3),
    (0x1e0, 4),
    (0x200, -2),
    (0x280, -1),
    (0x2c0, -3),
    (0x2e0, -4),
];

/// Valores según las tablas de ExifTool para las notas de Fujifilm.
pub fn from_maker(m: &Maker) -> Option<Recipe> {
    let get = |tag: u16| m.get(&tag).and_then(|v| v.first()).copied();
    let mono = pick(get(0x1003), MONO);
    let film = pick(get(0x1401), FILM)
        .map(str::to_owned)
        .or_else(|| get(0x1401).map(|v| format!("Unknown (0x{v:x})")));
    let sim = mono.map(str::to_owned).or(film)?;
    let is_mono = is_mono(&sim);

    let range = if let Some(p) = get(0x1443) {
        let fixed = pick(get(0x1445), &[(1, "Weak"), (2, "Strong")]).or(pick(
            get(0x1444),
            &[(1, "Weak"), (2, "Strong"), (3, "Plus")],
        ));
        Some(if p == 0 {
            "Prioridad Auto".into()
        } else {
            format!("Prioridad {}", fixed.unwrap_or("fija"))
        })
    } else if get(0x1402) == Some(0) {
        Some("Auto".into())
    } else {
        get(0x1403)
            .filter(|v| *v != 0)
            .or(pick(
                get(0x1402),
                &[(0x100, 100), (0x200, 230), (0x201, 400)],
            ))
            .map(|v| format!("DR{v}"))
    };
    let priority = range.as_deref().is_some_and(is_priority);

    let level = |v: Option<f64>| v.map_or(Value::Null, num);
    let tone = |tag| {
        if priority {
            Value::Null
        } else {
            level(get(tag).map(|v| -v as f64 / 16.))
        }
    };
    let shift = |i: usize| {
        num(m
            .get(&0x100a)
            .and_then(|v| v.get(i))
            .map_or(0., |v| *v as f64 / 20.))
    };
    let strength =
        |tag| pick(get(tag), &[(0, "Off"), (32, "Weak"), (64, "Strong")]).unwrap_or("Off");
    let wb = pick(get(0x1002), WHITE)
        .map(str::to_owned)
        .or_else(|| get(0x1002).map(|v| format!("Unknown (0x{v:x})")));
    let grain = match pick(get(0x1047), GRAIN) {
        None => "Off".to_owned(),
        Some(rough) => [
            Some(rough),
            pick(get(0x104c), &[(16, "Small"), (32, "Large")]),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" "),
    };
    let r = json!({
        "simulation": sim, "dynamicRange": range,
        "whiteBalance": get(0x1005).filter(|k| *k != 0).map(|k| format!("{k}K")).or(wb),
        "wbRed": shift(0), "wbBlue": shift(1), "highlight": tone(0x1041), "shadow": tone(0x1040),
        "color": if is_mono { None } else { pick(get(0x1003), COLOR) },
        "sharpness": pick(get(0x1001), SHARP),
        "noiseReduction": pick(get(0x100e), NOISE)
            .or(if get(0x100b) == Some(0x80) { Some(0) } else { None }),
        "clarity": get(0x100f).filter(|v| v % 1000 == 0 && v.abs() <= 5000).map(|v| v / 1000),
        "grain": grain, "colorChrome": strength(0x1048), "colorChromeBlue": strength(0x104e),
        "monoWarmCool": if is_mono { get(0x1049) } else { None }, "monoMagentaGreen": if is_mono { get(0x104b) } else { None },
    });
    match r {
        Value::Object(m) => Some(m),
        _ => None,
    }
}

/// Dos fotos con los mismos ajustes comparten firma. El mapa ya está ordenado por clave.
pub fn signature(r: &Recipe) -> String {
    Value::Array(r.iter().map(|(k, v)| json!([k, v])).collect()).to_string()
}
pub fn from_signature(sig: &str) -> Result<Recipe> {
    let v: Vec<(String, Value)> = serde_json::from_str(sig)?;
    Ok(v.into_iter().collect())
}

/// DR200 y DR400 necesitan ISO 320 y 640. Por debajo la cámara graba un rango menor: devuelve la receta conocida que lo explica.
pub fn intended_signature(r: &Recipe, iso: Option<i64>, known: &HashSet<String>) -> String {
    let own = text(r, "dynamicRange");
    for (range, min) in [("DR400", 640), ("DR200", 320)] {
        if !matches!(own, "DR100" | "DR200")
            || own >= range
            || iso.is_none_or(|i| i == 0 || i >= min)
        {
            continue;
        }
        let mut wider = r.clone();
        wider.insert("dynamicRange".into(), json!(range));
        let s = signature(&wider);
        if known.contains(&s) {
            return s;
        }
    }
    signature(r)
}

fn signed(v: f64) -> String {
    let t = num(v).to_string();
    if v > 0. {
        format!("+{t}")
    } else {
        t.replace('-', "−")
    }
}
pub fn default_name(r: &Recipe) -> String {
    let (red, blue) = (number(r, "wbRed"), number(r, "wbBlue"));
    if red != 0. || blue != 0. {
        format!(
            "{} · R{} B{}",
            text(r, "simulation"),
            signed(red),
            signed(blue)
        )
    } else {
        text(r, "simulation").into()
    }
}
const LABELS: [(&str, &str); 15] = [
    ("dynamicRange", "rango"),
    ("whiteBalance", "WB"),
    ("wbRed", "R"),
    ("wbBlue", "B"),
    ("highlight", "altas luces"),
    ("shadow", "sombras"),
    ("color", "color"),
    ("sharpness", "nitidez"),
    ("noiseReduction", "ruido"),
    ("clarity", "claridad"),
    ("grain", "grano"),
    ("colorChrome", "Chrome"),
    ("colorChromeBlue", "Chrome azul"),
    ("monoWarmCool", "cálido/frío"),
    ("monoMagentaGreen", "magenta/verde"),
];
fn changed(a: &Recipe, b: &Recipe) -> Vec<(&'static str, &'static str)> {
    LABELS
        .into_iter()
        .filter(|(k, _)| a.get(*k) != b.get(*k))
        .collect()
}
/// Misma simulación y un único ajuste distinto.
pub fn almost_equal(a: &Recipe, b: &Recipe) -> bool {
    a.get("simulation") == b.get("simulation") && changed(a, b).len() == 1
}
/// Resume en qué se diferencia una receta de otra: «sombras +1, grano no».
pub fn difference(r: &Recipe, base: &Recipe) -> String {
    let word = |w: &str| {
        match w {
            "Off" => "no",
            "Weak" => "débil",
            "Strong" => "fuerte",
            "Small" => "pequeño",
            "Large" => "grande",
            o => o,
        }
        .to_owned()
    };
    changed(r, base)
        .iter()
        .map(|(k, label)| {
            format!(
                "{label} {}",
                match r.get(*k) {
                    Some(Value::Number(n)) => signed(n.as_f64().unwrap_or(0.)),
                    Some(Value::String(s)) => s.split(' ').map(word).collect::<Vec<_>>().join(" "),
                    _ => "–".into(),
                }
            )
        })
        .collect::<Vec<_>>()
        .join(", ")
}

enum Kind {
    One(&'static [&'static str]),
    Range(f64, f64, f64),
}
const STRENGTH: Kind = Kind::One(&["Off", "Weak", "Strong"]);
/// Mismos valores que FIELDS en public/options.js.
const FIELDS: [(&str, &str, Kind, &str); 16] = [
    (
        "simulation",
        "Simulación",
        Kind::One(&[
            "Provia",
            "Astia",
            "Velvia",
            "Classic Chrome",
            "Classic Negative",
            "Eterna Bleach Bypass",
            "Eterna",
            "Pro Neg. Hi",
            "Pro Neg. Std",
            "Acros",
            "Acros+Ye",
            "Acros+R",
            "Acros+G",
            "Monochrome",
            "Monochrome+Ye",
            "Monochrome+R",
            "Monochrome+G",
            "Sepia",
        ]),
        "",
    ),
    (
        "monoWarmCool",
        "Mono: cálido (+) / frío (−)",
        Kind::Range(-18., 18., 1.),
        "mono",
    ),
    (
        "monoMagentaGreen",
        "Mono: verde (+) / magenta (−)",
        Kind::Range(-18., 18., 1.),
        "mono",
    ),
    (
        "grain",
        "Grano",
        Kind::One(&[
            "Off",
            "Weak Small",
            "Weak Large",
            "Strong Small",
            "Strong Large",
        ]),
        "",
    ),
    ("colorChrome", "Color Chrome", STRENGTH, ""),
    ("colorChromeBlue", "Color Chrome azul", STRENGTH, ""),
    (
        "whiteBalance",
        "Balance de blancos",
        Kind::One(&[
            "Auto",
            "Auto (white priority)",
            "Auto (ambiance priority)",
            "Daylight",
            "Cloudy",
            "Daylight Fluorescent",
            "Day White Fluorescent",
            "White Fluorescent",
            "Incandescent",
            "Underwater",
        ]),
        "",
    ),
    ("wbRed", "Ajuste WB rojo", Kind::Range(-9., 9., 1.), ""),
    ("wbBlue", "Ajuste WB azul", Kind::Range(-9., 9., 1.), ""),
    (
        "dynamicRange",
        "Rango dinámico",
        Kind::One(&[
            "Auto",
            "DR100",
            "DR200",
            "DR400",
            "Prioridad Auto",
            "Prioridad Weak",
            "Prioridad Strong",
        ]),
        "",
    ),
    (
        "highlight",
        "Altas luces",
        Kind::Range(-2., 4., 0.5),
        "tone",
    ),
    ("shadow", "Sombras", Kind::Range(-2., 4., 0.5), "tone"),
    ("color", "Color", Kind::Range(-4., 4., 1.), "color"),
    ("sharpness", "Nitidez", Kind::Range(-4., 4., 1.), ""),
    (
        "noiseReduction",
        "Reducción de ruido",
        Kind::Range(-4., 4., 1.),
        "",
    ),
    ("clarity", "Claridad", Kind::Range(-5., 5., 1.), ""),
];
/// Valida los datos de un formulario y devuelve la receta normalizada.
pub fn build(input: &Value) -> Result<Recipe> {
    let get = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
    let (mono, priority) = (is_mono(get("simulation")), is_priority(get("dynamicRange")));
    let mut out = Recipe::new();
    for (key, label, kind, only) in &FIELDS {
        let applies = match *only {
            "mono" => mono,
            "color" => !mono,
            "tone" => !priority,
            _ => true,
        };
        let v = match kind {
            _ if !applies => Value::Null,
            Kind::Range(min, max, step) => match input.get(*key).and_then(Value::as_f64) {
                Some(n) if n >= *min && n <= *max && (n / step).fract() == 0. => num(n),
                _ => return err(format!("{label}: valor no válido")),
            },
            Kind::One(options) => {
                let s = get(key);
                let kelvin = s.strip_suffix('K').filter(|n| {
                    *key == "whiteBalance" && !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())
                });
                if let Some(k) = kelvin {
                    let k: u32 = k.parse().unwrap_or(0);
                    if !(2500..=10000).contains(&k) || !k.is_multiple_of(10) {
                        return err("La temperatura debe estar entre 2500 y 10000 K, de 10 en 10");
                    }
                    json!(format!("{k}K"))
                } else if options.contains(&s) {
                    json!(s)
                } else {
                    return err(format!("{label}: valor no válido"));
                }
            }
        };
        out.insert((*key).into(), v);
    }
    Ok(out)
}
