//! Convierte recetas en perfiles .FP1 de FUJIFILM X RAW STUDIO. El programa oficial habla con la cámara; aquí solo se escriben archivos.
//! Formato según petabyt/fp (MIT) y perfiles reales. Los datos de la cámara salen de un perfil creado por el propio programa.
use crate::{
    error::{Error, Result, err},
    paths,
    recipe::{Recipe, num, number, text},
    util::write_atomic,
};
use regex::{NoExpand, Regex};
use serde_json::{Value, json};
use std::{collections::HashSet, fs, path::PathBuf};

const MODEL: &str = "X-T4";
const PREFIX: &str = "FujifilmExpress_"; // solo se reescriben archivos que empiezan así
const PROGRAM: &str = r"C:\Program Files\FUJIFILM X RAW STUDIO\FUJIFILM_X_RAW_STUDIO.exe";
const FILM: [(&str, &str); 18] = [
    ("Provia", "Provia"),
    ("Velvia", "Velvia"),
    ("Astia", "Astia"),
    ("Classic Chrome", "Classic"),
    ("Classic Negative", "ClassicNEGA"),
    ("Pro Neg. Hi", "NEGAhi"),
    ("Pro Neg. Std", "NEGAStd"),
    ("Eterna", "Eterna"),
    ("Eterna Bleach Bypass", "BleachBypass"),
    ("Acros", "Acros"),
    ("Acros+Ye", "AcrosYe"),
    ("Acros+R", "AcrosR"),
    ("Acros+G", "AcrosG"),
    ("Monochrome", "BW"),
    ("Monochrome+Ye", "BYe"),
    ("Monochrome+R", "BR"),
    ("Monochrome+G", "BG"),
    ("Sepia", "Sepia"),
];
const WB: [(&str, &str); 10] = [
    ("Auto", "Auto"),
    ("Auto (white priority)", "Auto_White"),
    ("Auto (ambiance priority)", "Auto_Ambience"),
    ("Daylight", "Daylight"),
    ("Cloudy", "Shade"),
    ("Daylight Fluorescent", "FLight1"),
    ("Day White Fluorescent", "FLight2"),
    ("White Fluorescent", "FLight3"),
    ("Incandescent", "Incand"),
    ("Underwater", "UWater"),
];

type Values = Vec<(&'static str, String)>;
/// Valores del perfil para una receta, con avisos sobre lo que no se traduce tal cual.
pub fn values(r: &Recipe) -> Result<(Values, Vec<&'static str>)> {
    let find = |t: &[(&str, &'static str)], k: &str| t.iter().find(|x| x.0 == k).map(|x| x.1);
    let (sim, white, range) = (
        text(r, "simulation"),
        text(r, "whiteBalance"),
        text(r, "dynamicRange"),
    );
    let mut notes = Vec::new();
    let film =
        find(&FILM, sim).ok_or_else(|| Error::new(format!("simulación no compatible ({sim})")))?;
    let kelvin = white
        .strip_suffix('K')
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    let wb = if kelvin {
        "Temperature"
    } else {
        find(&WB, white)
            .ok_or_else(|| Error::new(format!("balance de blancos no compatible ({white})")))?
    };
    if range.starts_with("Prioridad") {
        return err("la prioridad de rango dinámico no se puede pasar a un perfil");
    }
    let dr = match range {
        "DR100" | "DR200" | "DR400" => &range[2..],
        _ => {
            notes.push("rango dinámico Auto: va como DR100");
            "100"
        }
    };
    if number(r, "monoMagentaGreen") != 0. {
        notes.push("comprueba el tono magenta/verde en el programa");
    }
    let grain = text(r, "grain").to_uppercase();
    let (rough, size) = grain.split_once(' ').unwrap_or((&grain, "SMALL"));
    let n = |k: &str| num(number(r, k)).to_string();
    Ok((
        vec![
            ("ExposureBias", "0".into()),
            ("DynamicRange", dr.into()),
            ("WideDRange", "0".into()),
            ("FilmSimulation", film.into()),
            ("BlackImageTone", n("monoWarmCool")),
            ("MonochromaticColor_RG", n("monoMagentaGreen")),
            ("GrainEffect", rough.into()),
            ("GrainEffectSize", size.into()),
            ("ChromeEffect", text(r, "colorChrome").to_uppercase()),
            ("ColorChromeBlue", text(r, "colorChromeBlue").to_uppercase()),
            ("WBShootCond", "OFF".into()),
            ("WhiteBalance", wb.into()),
            ("WBShiftR", n("wbRed")),
            ("WBShiftB", n("wbBlue")),
            (
                "WBColorTemp",
                if kelvin { white.into() } else { "0K".into() },
            ),
            ("HighlightTone", n("highlight")),
            ("ShadowTone", n("shadow")),
            ("Color", n("color")),
            ("Sharpness", n("sharpness")),
            ("NoisReduction", n("noiseReduction")),
            ("Clarity", n("clarity")),
        ],
        notes,
    ))
}
/// Las expresiones son literales de este fichero: un fallo solo puede ser de programación.
#[expect(clippy::expect_used)]
fn re(s: &str) -> Regex {
    Regex::new(s).expect("expresión fija")
}
/// Cambia en la plantilla solo el nombre y los ajustes de la receta; todo lo demás queda como lo escribió el programa.
pub fn build(template: &str, name: &str, r: &Recipe) -> Result<(String, Vec<&'static str>)> {
    let (values, notes) = values(r)?;
    let label = re(r#"(<PropertyGroup\b[^>]*\blabel=")[^"]*"#);
    let safe = name
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;");
    if !label.is_match(template) {
        return err("el perfil de partida no tiene nombre");
    }
    let mut xml = label
        .replace(template, |c: &regex::Captures| format!("{}{safe}", &c[1]))
        .into_owned();
    for (tag, v) in values {
        let x = re(&format!(r"<{tag}\s*/>|<{tag}>[^<]*</{tag}>"));
        if !x.is_match(&xml) {
            return err(format!("el perfil de partida no tiene {tag}"));
        }
        xml = x
            .replace(&xml, NoExpand(&format!("<{tag}>{v}</{tag}>")))
            .into_owned();
    }
    xml = re("<SourceFileName>[^<]*</SourceFileName>")
        .replace(&xml, "<SourceFileName/>")
        .into_owned();
    Ok((xml, notes))
}
fn is_template(xml: &str) -> bool {
    xml.contains("<ConversionProfile")
        && re(&format!(r#"<PropertyGroup\b[^>]*\bdevice="{MODEL}""#)).is_match(xml)
        && re(r"<SerialNumber>[^<\s][^<]*</SerialNumber>").is_match(xml)
        && re(r"<IOPCode>[^<\s]+</IOPCode>").is_match(xml)
}
fn folder() -> Option<PathBuf> {
    if let Some(f) = std::env::var_os("FUJI_XRAW") {
        return Some(f.into());
    }
    let base = if cfg!(target_os = "macos") {
        PathBuf::from(std::env::var_os("HOME")?).join("Library/Application Support")
    } else {
        std::env::var_os("LOCALAPPDATA")?.into()
    };
    Some(base.join("com.fujifilm.denji").join("X_RAW_STUDIO"))
}
fn template(dir: &PathBuf) -> Result<Option<(String, String)>> {
    let mut files: Vec<_> = fs::read_dir(dir)?
        .flatten()
        .filter(|e| {
            e.path()
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("fp1"))
        })
        .map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            (
                name.starts_with(PREFIX),
                std::cmp::Reverse(e.metadata().and_then(|m| m.modified()).ok()),
                name,
                e.path(),
            )
        })
        .collect();
    // Mejor uno hecho por el programa; si ya se borró, sirve cualquiera de los generados a partir de él.
    files.sort();
    Ok(files.into_iter().find_map(|(_, _, name, p)| {
        fs::read_to_string(p)
            .ok()
            .filter(|x| is_template(x))
            .map(|x| (name, x))
    }))
}
pub fn status() -> Result<Value> {
    let dir = folder().filter(|d| d.is_dir());
    let t = match &dir {
        Some(d) => template(d)?.map(|t| t.0),
        None => None,
    };
    Ok(
        json!({ "installed": dir.is_some(), "template": t, "canLaunch": cfg!(windows) && PathBuf::from(PROGRAM).exists() }),
    )
}
/// Escribe un perfil por receta. Los que no se puedan traducir se devuelven en skipped con el motivo.
pub fn send(recipes: &[(String, Recipe)]) -> Result<Value> {
    if recipes.is_empty() {
        return err("Elige alguna receta");
    }
    let dir = folder()
        .filter(|d| d.is_dir())
        .ok_or_else(|| Error::new("No encuentro la carpeta de perfiles de X RAW Studio"))?;
    let (_, base) = template(&dir)?.ok_or_else(|| {
        Error::new(format!(
            "Falta un perfil de tu {MODEL} creado con X RAW Studio"
        ))
    })?;
    let (mut written, mut skipped, mut used) = (Vec::new(), Vec::new(), HashSet::new());
    for (name, settings) in recipes {
        let mut one = || -> Result<Vec<&str>> {
            let (xml, notes) = build(&base, name, settings)?;
            let clean: String = name
                .replace('−', "-")
                .chars()
                .filter(|c| c.is_alphanumeric() || " ._+-".contains(*c))
                .collect();
            let short: String = clean
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(60)
                .collect();
            let short = short.trim_end_matches(['.', ' ']);
            let stem = format!(
                "{PREFIX}{}",
                if short.is_empty() { "Receta" } else { short }
            );
            let file = (1..)
                .map(|n| {
                    if n == 1 {
                        stem.clone()
                    } else {
                        format!("{stem}_{n}")
                    }
                })
                .find(|f| used.insert(f.to_lowercase()))
                .unwrap_or_default();
            write_atomic(&dir.join(format!("{file}.FP1")), xml.as_bytes())?;
            Ok(notes)
        };
        match one() {
            Ok(notes) => written.push(json!({ "name": name, "notes": notes })),
            Err(e) => skipped.push(json!({ "name": name, "reason": e.message })),
        }
    }
    Ok(json!({ "written": written, "skipped": skipped }))
}
pub fn launch() -> Result<()> {
    if cfg!(windows) {
        paths::open(&PathBuf::from(PROGRAM))
    } else {
        err("Ábrelo desde el menú de inicio")
    }
}
