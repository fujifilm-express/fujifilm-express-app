//! Los códigos de C1–C7 en la cámara: cómo se escribe cada ajuste de una receta y cómo se lee. Aquí no se habla con ella.
//! Salen de la documentación de FujiKit (MIT), como cuenta `presets.rs`.
use crate::{
    error::{Error, Result, err},
    recipe::{self, Recipe, is_mono, number, text},
};

pub(crate) const GET_INFO: u16 = 0x1001;
pub(crate) const GET: u16 = 0x1015;
pub(crate) const SET: u16 = 0x1016;
pub(crate) const OK: u16 = 0x2001;

pub(crate) const CURSOR: u16 = 0xD18C;
pub(crate) const NAME: u16 = 0xD18D;
pub(crate) const RANGE: u16 = 0xD190;
pub(crate) const PRIORITY: u16 = 0xD191;
pub(crate) const FILM: u16 = 0xD192;
pub(crate) const TINT_WARM: u16 = 0xD193;
pub(crate) const TINT_GREEN: u16 = 0xD194;
pub(crate) const GRAIN: u16 = 0xD195;
pub(crate) const CHROME: u16 = 0xD196;
pub(crate) const CHROME_BLUE: u16 = 0xD197;
pub(crate) const WB: u16 = 0xD199;
pub(crate) const WB_RED: u16 = 0xD19A;
pub(crate) const WB_BLUE: u16 = 0xD19B;
pub(crate) const KELVIN: u16 = 0xD19C;
pub(crate) const HIGHLIGHT: u16 = 0xD19D;
pub(crate) const SHADOW: u16 = 0xD19E;
pub(crate) const COLOR: u16 = 0xD19F;
pub(crate) const SHARPNESS: u16 = 0xD1A0;
pub(crate) const NOISE: u16 = 0xD1A1;
pub(crate) const CLARITY: u16 = 0xD1A2;
/// Todo lo que guarda una posición. D1A5 ya no es de la posición, sino de la cámara.
pub(crate) const BLOCK: std::ops::RangeInclusive<u16> = 0xD18E..=0xD1A4;
/// Lo que la app escribe: si una posición no lo da al leer, no se podría deshacer.
pub(crate) const NEEDED: [u16; 17] = [
    RANGE,
    PRIORITY,
    FILM,
    GRAIN,
    CHROME,
    CHROME_BLUE,
    WB,
    WB_RED,
    WB_BLUE,
    KELVIN,
    HIGHLIGHT,
    SHADOW,
    COLOR,
    SHARPNESS,
    NOISE,
    CLARITY,
    NAME,
];
pub(crate) const BY_KELVIN: u16 = 0x8007;
pub(crate) const PROVIA: u16 = 1;

pub(crate) const FILMS: [(&str, u16, &str); 18] = [
    ("Provia", PROVIA, "PRO"),
    ("Velvia", 2, "VEL"),
    ("Astia", 3, "AST"),
    ("Pro Neg. Hi", 4, "PNH"),
    ("Pro Neg. Std", 5, "PNS"),
    ("Monochrome", 6, "MON"),
    ("Monochrome+Ye", 7, "MON+Ye"),
    ("Monochrome+R", 8, "MON+R"),
    ("Monochrome+G", 9, "MON+G"),
    ("Sepia", 10, "SEP"),
    ("Classic Chrome", 11, "CC"),
    ("Acros", 12, "ACR"),
    ("Acros+Ye", 13, "ACR+Ye"),
    ("Acros+R", 14, "ACR+R"),
    ("Acros+G", 15, "ACR+G"),
    ("Eterna", 16, "ETE"),
    ("Classic Negative", 17, "CN"),
    ("Eterna Bleach Bypass", 18, "EBB"),
];
pub(crate) const WHITES: [(&str, u16); 10] = [
    ("Auto", 0x0002),
    ("Auto (white priority)", 0x8020),
    ("Auto (ambiance priority)", 0x8021),
    ("Daylight", 0x0004),
    ("Cloudy", 0x8006),
    ("Daylight Fluorescent", 0x8001),
    ("Day White Fluorescent", 0x8002),
    ("White Fluorescent", 0x8003),
    ("Incandescent", 0x0006),
    ("Underwater", 0x0008),
];
pub(crate) const GRAINS: [(&str, u16); 5] = [
    ("Off", 1),
    ("Weak Small", 2),
    ("Strong Small", 3),
    ("Weak Large", 4),
    ("Strong Large", 5),
];
pub(crate) const LEVELS: [(&str, u16); 3] = [("Off", 1), ("Weak", 2), ("Strong", 3)];
/// De −4 a +4.
pub(crate) const NOISES: [u16; 9] = [
    0x8000, 0x7000, 0x4000, 0x3000, 0x2000, 0x1000, 0x0000, 0x6000, 0x5000,
];

pub(crate) fn code(table: &[(&str, u16)], key: &str) -> Option<u16> {
    table.iter().find(|t| t.0 == key).map(|t| t.1)
}
pub(crate) fn word(table: &[(&'static str, u16)], v: u16) -> Option<&'static str> {
    table.iter().find(|t| t.1 == v).map(|t| t.0)
}
/// Código de una simulación, si la cámara la tiene.
pub(crate) fn film_code(sim: &str) -> Option<u16> {
    FILMS.iter().find(|f| f.0 == sim).map(|f| f.1)
}
/// Los negativos viajan en complemento a dos.
pub(crate) fn tenths(v: f64) -> u16 {
    (v * 10.).round() as i16 as u16
}

/// Valores de una receta, en el orden en que los acepta la cámara. Falla si algún ajuste no se puede pasar tal cual.
pub fn encode(r: &Recipe) -> Result<Vec<(u16, u16)>> {
    let (sim, range, white) = (
        text(r, "simulation"),
        text(r, "dynamicRange"),
        text(r, "whiteBalance"),
    );
    let film = FILMS
        .iter()
        .find(|f| f.0 == sim)
        .ok_or_else(|| Error::new(format!("la X-T4 no tiene esa simulación ({sim})")))?
        .1;
    let range = match range {
        "DR100" => 100,
        "DR200" => 200,
        "DR400" => 400,
        o => {
            return err(format!(
                "el rango dinámico «{o}» hay que ponerlo a mano: elige DR100, DR200 o DR400"
            ));
        }
    };
    if number(r, "monoWarmCool") != 0. || number(r, "monoMagentaGreen") != 0. {
        return err("el tinte de blanco y negro hay que ponerlo a mano");
    }
    let kelvin: Option<u16> = white.strip_suffix('K').and_then(|k| k.parse().ok());
    let wb = match kelvin {
        Some(k) if (2500..=10000).contains(&k) => BY_KELVIN,
        Some(_) => return err("la temperatura no es válida"),
        None => code(&WHITES, white).ok_or_else(|| {
            Error::new(format!(
                "ese balance de blancos hay que ponerlo a mano ({white})"
            ))
        })?,
    };
    let known = |table: &[(&str, u16)], key: &str| {
        code(table, text(r, key)).ok_or_else(|| Error::new("tiene un valor que no conozco"))
    };
    let noise = NOISES
        .get((number(r, "noiseReduction") + 4.) as usize)
        .ok_or_else(|| Error::new("la reducción de ruido no es válida"))?;
    let mut out = vec![
        (FILM, film),
        (PRIORITY, 0), // si no, la cámara no acepta rango ni tonos
        (RANGE, range),
        (GRAIN, known(&GRAINS, "grain")?),
        (CHROME, known(&LEVELS, "colorChrome")?),
        (CHROME_BLUE, known(&LEVELS, "colorChromeBlue")?),
        (WB, wb),
    ];
    out.extend(kelvin.map(|k| (KELVIN, k)));
    out.extend([
        (WB_RED, number(r, "wbRed") as i16 as u16),
        (WB_BLUE, number(r, "wbBlue") as i16 as u16),
        (HIGHLIGHT, tenths(number(r, "highlight"))),
        (SHADOW, tenths(number(r, "shadow"))),
    ]);
    if !is_mono(sim) {
        out.push((COLOR, tenths(number(r, "color")))); // en blanco y negro la rechaza
    }
    out.extend([
        (SHARPNESS, tenths(number(r, "sharpness"))),
        (NOISE, *noise),
        (CLARITY, tenths(number(r, "clarity"))),
    ]);
    Ok(out)
}

/// Texto PTP: número de caracteres, contando el nulo final, y UTF-16.
pub(crate) fn ptp_text(s: &str) -> Vec<u8> {
    let units: Vec<u16> = s.encode_utf16().chain([0]).collect();
    let mut out = vec![units.len() as u8];
    out.extend(units.iter().flat_map(|u| u.to_le_bytes()));
    out
}
pub(crate) fn read_text(b: &[u8]) -> String {
    let units: Vec<u16> = b
        .get(1..)
        .unwrap_or(&[])
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .take(b.first().map_or(0, |n| *n as usize))
        .take_while(|u| *u != 0)
        .collect();
    String::from_utf16_lossy(&units)
}
/// Nombre para la pantalla de la cámara: hasta 14 caracteres sin acentos. Sin nombre propio, la simulación abreviada.
pub fn camera_name(name: &str, r: &Recipe) -> String {
    let short = |s: &str| {
        s.trim()
            .chars()
            .take(14)
            .collect::<String>()
            .trim_end()
            .to_owned()
    };
    let auto = || {
        let film = text(r, "simulation");
        let film = FILMS.iter().find(|f| f.0 == film).map_or(film, |f| f.2);
        let (red, blue) = (number(r, "wbRed"), number(r, "wbBlue"));
        short(&if red == 0. && blue == 0. {
            film.to_owned()
        } else {
            format!("{film} R{red:+} B{blue:+}")
        })
    };
    if name == recipe::default_name(r) {
        return auto();
    }
    let plain: String = name
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' => 'a',
            'é' | 'è' | 'ë' => 'e',
            'í' | 'ì' | 'ï' => 'i',
            'ó' | 'ò' | 'ö' => 'o',
            'ú' | 'ù' | 'ü' => 'u',
            'ñ' => 'n',
            'Á' => 'A',
            'É' => 'E',
            'Í' => 'I',
            'Ó' => 'O',
            'Ú' => 'U',
            'Ñ' => 'N',
            '−' | '–' => '-',
            c if c.is_ascii_graphic() => c,
            _ => ' ',
        })
        .collect();
    let plain = short(&plain.split_whitespace().collect::<Vec<_>>().join(" "));
    if plain.is_empty() { auto() } else { plain }
}

/// Nombre para guardar en la app una receta de la cámara. Los que puso la app vuelven a su forma completa, que en la
/// cámara no cabe; así una receta retocada allí queda como otra versión de la que ya había.
pub(crate) fn title(name: &str, r: &Recipe, known: &[(String, String)]) -> String {
    let name = name.trim();
    let auto = recipe::default_name(r);
    if name.is_empty() || name == camera_name(&auto, r) {
        return auto;
    }
    known
        .iter()
        .filter_map(|(sig, full)| Some((recipe::from_signature(sig).ok()?, full)))
        .find(|(k, full)| **full != recipe::default_name(k) && camera_name(full, k) == name)
        .map_or_else(|| name.to_owned(), |(_, full)| full.clone())
}
