//! Lee y escribe C1–C7 en la cámara, en modo «USB RAW CONV./BACKUP RESTORE».
//!
//! Fujifilm no publica este protocolo. Los códigos y el orden salen de la documentación de FujiKit (MIT), que los
//! comprobó en una X-T4 con firmware 2.12: docs/FUJIFILM-PROTOCOL.md de github.com/maam00/fujikit.
//! Antes de escribir se guarda una copia de las siete posiciones; después se relee todo y, si algo no coincide,
//! la posición vuelve a como estaba.
use crate::{
    error::{Error, Result, err},
    library::Library,
    recipe::{self, Recipe, is_mono, number, text},
    util::{hex, lock},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::PathBuf,
    sync::atomic::{AtomicU8, Ordering},
    sync::{Mutex, TryLockError},
    thread::sleep,
    time::Duration,
};

/// Canal con una cámara: envía una orden PTP y devuelve su respuesta y sus datos. Un error es que se ha cortado.
pub trait Link: Send {
    fn command(&mut self, op: u16, params: &[u32], data: Option<&[u8]>) -> Result<(u16, Vec<u8>)>;
}
pub trait Port: Send + Sync {
    /// La primera cámara Fujifilm conectada, si hay alguna.
    fn open(&self) -> Result<Option<Box<dyn Link>>>;
}
/// Las cámaras que ve Windows.
pub struct System;
impl Port for System {
    #[cfg(windows)]
    fn open(&self) -> Result<Option<Box<dyn Link>>> {
        crate::wpd::link()
    }
    #[cfg(not(windows))]
    fn open(&self) -> Result<Option<Box<dyn Link>>> {
        err("La cámara por cable solo funciona, por ahora, en Windows")
    }
}

const MODEL: &str = "X-T4";
const VERIFIED: &[&str] = &["2.12"];

pub(crate) const GET_INFO: u16 = 0x1001;
pub(crate) const GET: u16 = 0x1015;
pub(crate) const SET: u16 = 0x1016;
pub(crate) const OK: u16 = 0x2001;

const CURSOR: u16 = 0xD18C;
const NAME: u16 = 0xD18D;
pub(crate) const RANGE: u16 = 0xD190;
pub(crate) const PRIORITY: u16 = 0xD191;
pub(crate) const FILM: u16 = 0xD192;
const TINT_WARM: u16 = 0xD193;
const TINT_GREEN: u16 = 0xD194;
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
const BLOCK: std::ops::RangeInclusive<u16> = 0xD18E..=0xD1A4;
/// Lo que la app escribe: si una posición no lo da al leer, no se podría deshacer.
const NEEDED: [u16; 17] = [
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
const BY_KELVIN: u16 = 0x8007;
const PROVIA: u16 = 1;

const FILMS: [(&str, u16, &str); 18] = [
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
const WHITES: [(&str, u16); 10] = [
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
const GRAINS: [(&str, u16); 5] = [
    ("Off", 1),
    ("Weak Small", 2),
    ("Strong Small", 3),
    ("Weak Large", 4),
    ("Strong Large", 5),
];
const LEVELS: [(&str, u16); 3] = [("Off", 1), ("Weak", 2), ("Strong", 3)];
/// De −4 a +4.
const NOISES: [u16; 9] = [
    0x8000, 0x7000, 0x4000, 0x3000, 0x2000, 0x1000, 0x0000, 0x6000, 0x5000,
];

fn code(table: &[(&str, u16)], key: &str) -> Option<u16> {
    table.iter().find(|t| t.0 == key).map(|t| t.1)
}
fn word(table: &[(&'static str, u16)], v: u16) -> Option<&'static str> {
    table.iter().find(|t| t.1 == v).map(|t| t.0)
}
/// Código de una simulación, si la cámara la tiene.
pub(crate) fn film_code(sim: &str) -> Option<u16> {
    FILMS.iter().find(|f| f.0 == sim).map(|f| f.1)
}
/// Los negativos viajan en complemento a dos.
fn tenths(v: f64) -> u16 {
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
fn read_text(b: &[u8]) -> String {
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
fn title(name: &str, r: &Recipe, known: &[(String, String)]) -> String {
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

/// Una posición tal como la da la cámara.
#[derive(Clone, PartialEq, Debug)]
pub struct Snapshot {
    pub slot: u8,
    pub props: BTreeMap<u16, Vec<u8>>,
}
impl Snapshot {
    pub fn name(&self) -> String {
        self.props
            .get(&NAME)
            .map_or(String::new(), |b| read_text(b))
    }
    fn value(&self, prop: u16) -> Option<u16> {
        match self.props.get(&prop)?.as_slice() {
            [a, b] => Some(u16::from_le_bytes([*a, *b])),
            _ => None,
        }
    }
    /// Su receta, o None si tiene algo que la app no sabe expresar.
    pub fn recipe(&self) -> Option<Recipe> {
        let v = |p| self.value(p);
        let ten = |p| v(p).map(|x| x as i16 as f64 / 10.);
        // Sin tinte hay cámaras que dan FFFF.
        let tint = |p| {
            v(p).filter(|x| *x != 0xFFFF)
                .map_or(0., |x| x as i16 as f64 / 10.)
        };
        let film = FILMS.iter().find(|f| Some(f.1) == v(FILM))?.0;
        let white = match v(WB)? {
            BY_KELVIN => format!("{}K", v(KELVIN)?),
            w => word(&WHITES, w)?.to_owned(),
        };
        let range = match (v(PRIORITY).unwrap_or(0), v(RANGE)?) {
            (0, 0xFFFF) => "Auto".to_owned(),
            (0, r) => format!("DR{r}"),
            (1, _) => "Prioridad Weak".into(),
            (2, _) => "Prioridad Strong".into(),
            _ => "Prioridad Auto".into(),
        };
        let grain = match v(GRAIN)? {
            6 | 7 => "Off",
            g => word(&GRAINS, g)?,
        };
        let noise = NOISES.iter().position(|n| Some(*n) == v(NOISE))? as i64 - 4;
        recipe::build(&json!({
            "simulation": film, "dynamicRange": range, "whiteBalance": white, "grain": grain,
            "wbRed": v(WB_RED)? as i16, "wbBlue": v(WB_BLUE)? as i16,
            "colorChrome": word(&LEVELS, v(CHROME)?)?, "colorChromeBlue": word(&LEVELS, v(CHROME_BLUE)?)?,
            "highlight": ten(HIGHLIGHT), "shadow": ten(SHADOW), "color": ten(COLOR),
            "sharpness": ten(SHARPNESS), "clarity": ten(CLARITY), "noiseReduction": noise,
            "monoWarmCool": tint(TINT_WARM), "monoMagentaGreen": tint(TINT_GREEN),
        }))
        .ok()
    }
    /// Ya tiene estos valores.
    fn holds(&self, writes: &[(u16, u16)]) -> bool {
        writes.iter().all(|(p, v)| {
            self.props
                .get(p)
                .is_some_and(|b| same(*p, &v.to_le_bytes(), b))
        })
    }
    fn tinted(&self) -> bool {
        [TINT_WARM, TINT_GREEN]
            .iter()
            .any(|p| !matches!(self.value(*p), None | Some(0 | 0xFFFF)))
    }
    /// Ajustes que nadie ha comprobado que se puedan volver a escribir.
    fn hard_to_restore(&self) -> bool {
        self.value(RANGE) == Some(0xFFFF) || self.value(PRIORITY).unwrap_or(0) != 0 || self.tinted()
    }
    fn json(&self) -> Value {
        let props: BTreeMap<String, String> = self
            .props
            .iter()
            .map(|(p, b)| (format!("{p:04X}"), hex(b)))
            .collect();
        json!({ "slot": self.slot, "name": self.name(), "props": props })
    }
    fn from_json(v: &Value) -> Option<Self> {
        let bytes = |s: &str| {
            (0..s.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok())
                .collect::<Option<Vec<u8>>>()
        };
        Some(Self {
            slot: v["slot"].as_u64().filter(|s| (1..=7).contains(s))? as u8,
            props: v["props"]
                .as_object()?
                .iter()
                .map(|(p, b)| Some((u16::from_str_radix(p, 16).ok()?, bytes(b.as_str()?)?)))
                .collect::<Option<_>>()?,
        })
    }
}
/// El grano desactivado se escribe como 1 y se lee como 1, 6 o 7, según el tamaño que tuviera antes. Un nombre vacío
/// también tiene dos formas.
fn same(prop: u16, a: &[u8], b: &[u8]) -> bool {
    let off = |x: &[u8]| matches!(x, [1 | 6 | 7, 0]);
    match prop {
        GRAIN => a == b || (off(a) && off(b)),
        NAME => read_text(a) == read_text(b),
        _ => a == b,
    }
}

#[derive(Clone)]
pub(crate) struct Info {
    pub model: String,
    pub firmware: String,
}
/// Bloque DeviceInfo de PTP. El número de serie va después y no se lee.
pub(crate) fn device_info(b: &[u8]) -> Option<Info> {
    let mut at = 8; // versión y extensión
    let text = |at: &mut usize| -> Option<String> {
        let n = *b.get(*at)? as usize;
        let part = b.get(*at..*at + 1 + n * 2)?;
        *at += part.len();
        Some(read_text(part))
    };
    text(&mut at)?;
    at += 2;
    for _ in 0..5 {
        let n = u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?) as usize;
        at = at.checked_add(4)?.checked_add(n.checked_mul(2)?)?;
    }
    text(&mut at)?; // fabricante
    let model = text(&mut at)?;
    let firmware = text(&mut at)?;
    Some(Info {
        model: model.trim_start_matches("FUJIFILM").trim().to_owned(),
        firmware: firmware.trim().to_owned(),
    })
}

/// Sesión con una cámara ya identificada.
struct Session {
    link: Box<dyn Link>,
    info: Info,
    pause: Duration,
}
impl Session {
    fn open(port: &dyn Port, pause: Duration) -> Result<Self> {
        let mode =
            "Ponla en modo «USB RAW CONV./BACKUP RESTORE», cierra X RAW Studio y vuelve a probar";
        let Some(mut link) = port.open()? else {
            return err(format!(
                "No encuentro la cámara. Conéctala por USB y enciéndela. {mode}"
            ));
        };
        let (answer, data) = link.command(GET_INFO, &[], None)?;
        let info = device_info(&data)
            .filter(|_| answer == OK)
            .ok_or_else(|| Error::new(format!("La cámara no responde como esperaba. {mode}")))?;
        let mut s = Self { link, info, pause };
        if s.get(CURSOR)?.is_none() {
            return err(format!("La cámara no deja ver C1–C7. {mode}"));
        }
        Ok(s)
    }
    fn get(&mut self, prop: u16) -> Result<Option<Vec<u8>>> {
        let (answer, data) = self.link.command(GET, &[prop.into()], None)?;
        Ok((answer == OK && !data.is_empty()).then_some(data))
    }
    /// Devuelve si la cámara lo acepta. Que lo acepte no prueba que lo aplique: hay que releer.
    fn set(&mut self, prop: u16, data: &[u8]) -> Result<bool> {
        let (answer, _) = self.link.command(SET, &[prop.into()], Some(data))?;
        sleep(self.pause / 5);
        Ok(answer == OK)
    }
    /// Elige la posición que se lee y se escribe. No cambia la que usa la cámara para disparar.
    fn select(&mut self, slot: u8) -> Result<()> {
        let wanted = u16::from(slot).to_le_bytes();
        let accepted = self.set(CURSOR, &wanted)?;
        sleep(self.pause);
        if !accepted || self.get(CURSOR)?.as_deref() != Some(&wanted) {
            return err(format!("La cámara no ha cambiado a C{slot}"));
        }
        Ok(())
    }
    fn read(&mut self, slot: u8) -> Result<Snapshot> {
        self.select(slot)?;
        let mut props = BTreeMap::new();
        for p in std::iter::once(NAME).chain(BLOCK) {
            if let Some(b) = self.get(p)? {
                props.insert(p, b);
            }
        }
        // Un valor de otro tamaño sería de un protocolo distinto del que conozco.
        let known = |p: &u16| {
            props
                .get(p)
                .is_some_and(|b: &Vec<u8>| *p == NAME || b.len() == 2)
        };
        if !NEEDED.iter().all(known) {
            return err(format!("La cámara no ha dado todos los ajustes de C{slot}"));
        }
        Ok(Snapshot { slot, props })
    }
    fn read_all(&mut self) -> Result<Vec<Snapshot>> {
        (1..=7).map(|n| self.read(n)).collect()
    }
    /// Escribe una receta y comprueba el resultado. El error dice qué ha fallado; no deshace nada.
    fn write(&mut self, before: &Snapshot, name: &str, writes: &[(u16, u16)]) -> Result<()> {
        self.select(before.slot)?;
        let title = ptp_text(name);
        if !self.set(NAME, &title)? {
            return err("la cámara ha rechazado el nombre");
        }
        for (p, v) in writes {
            if !self.set(*p, &v.to_le_bytes())? {
                return err(format!("la cámara ha rechazado un ajuste ({p:04X})"));
            }
        }
        let after = self.read(before.slot)?;
        let mut wanted = before.props.clone();
        wanted.insert(NAME, title);
        wanted.extend(writes.iter().map(|(p, v)| (*p, v.to_le_bytes().to_vec())));
        match different(&wanted, &after.props) {
            Some(p) => err(format!("al releerla, un ajuste no coincide ({p:04X})")),
            None => Ok(()),
        }
    }
    /// Deja una posición como en la copia. Sigue aunque rechace algo: lo que cuenta es la comparación final.
    fn put_back(&mut self, old: &Snapshot) -> Result<()> {
        self.select(old.slot)?;
        let film = old.value(FILM).unwrap_or(PROVIA);
        let mut steps: Vec<(u16, Vec<u8>)> = Vec::new();
        let mut put = |p: u16, v: Option<u16>| {
            if let Some(v) = v {
                steps.push((p, v.to_le_bytes().to_vec()));
            }
        };
        // El color solo se acepta con una simulación en color; el rango y los tonos, sin prioridad.
        put(PRIORITY, Some(0));
        put(FILM, Some(PROVIA));
        put(RANGE, old.value(RANGE));
        put(GRAIN, old.value(GRAIN).map(|g| if g > 5 { 1 } else { g }));
        put(CHROME, old.value(CHROME));
        put(CHROME_BLUE, old.value(CHROME_BLUE));
        // La temperatura solo se puede cambiar con el balance en Kelvin.
        if let Some(k) = old.value(KELVIN).filter(|k| (2500..=10000).contains(k)) {
            put(WB, Some(BY_KELVIN));
            put(KELVIN, Some(k));
        }
        for p in [
            WB, WB_RED, WB_BLUE, HIGHLIGHT, SHADOW, COLOR, SHARPNESS, NOISE, CLARITY,
        ] {
            put(p, old.value(p));
        }
        put(FILM, Some(film));
        if old.tinted() {
            put(TINT_WARM, old.value(TINT_WARM));
            put(TINT_GREEN, old.value(TINT_GREEN));
        }
        put(PRIORITY, old.value(PRIORITY).filter(|p| *p != 0));
        if let Some(n) = old.props.get(&NAME) {
            steps.push((NAME, n.clone()));
        }
        for (p, b) in steps {
            self.set(p, &b)?;
        }
        let now = self.read(old.slot)?;
        let mut wanted = old.props.clone();
        // Sin balance en Kelvin la temperatura no se usa, y la cámara no admite volver a escribir una fuera de rango.
        let idle = old.value(WB) != Some(BY_KELVIN)
            && !old
                .value(KELVIN)
                .is_some_and(|k| (2500..=10000).contains(&k));
        if let Some(k) = now.props.get(&KELVIN).filter(|_| idle) {
            wanted.insert(KELVIN, k.clone());
        }
        match different(&wanted, &now.props) {
            Some(p) => err(format!("un ajuste no ha vuelto a su valor ({p:04X})")),
            None => Ok(()),
        }
    }
}
fn different(a: &BTreeMap<u16, Vec<u8>>, b: &BTreeMap<u16, Vec<u8>>) -> Option<u16> {
    a.keys()
        .chain(b.keys())
        .find(|p| !matches!((a.get(p), b.get(p)), (Some(x), Some(y)) if same(**p, x, y)))
        .copied()
}

struct Planned {
    slot: u8,
    name: String,
    /// El nombre que tiene la receta en la app.
    title: String,
    writes: Result<Vec<(u16, u16)>>,
}
fn planned(lib: &Library) -> Result<Vec<Planned>> {
    let slots = lib.slots()?;
    Ok(slots
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let settings = s["settings"].as_object()?;
            let title = s["name"].as_str()?;
            Some(Planned {
                slot: s["slot"].as_u64()? as u8,
                name: camera_name(title, settings),
                title: title.to_owned(),
                writes: encode(settings),
            })
        })
        .collect())
}

pub struct Presets {
    port: Box<dyn Port>,
    folder: PathBuf,
    pause: Duration,
    turn: Mutex<()>,
    /// Lo último leído, para compararlo con el planificador sin volver a molestar a la cámara.
    seen: Mutex<Option<(Info, Vec<Snapshot>)>>,
    /// Posición que se está leyendo; 0 si ninguna.
    at: AtomicU8,
}
/// Ajuste de la biblioteca: la app ya ha escrito bien una posición con este firmware.
const PROVEN: &str = "camera-proven";

impl Presets {
    /// `pause`: lo que se espera tras elegir una posición. Entre ajuste y ajuste, una quinta parte.
    pub fn new(port: Box<dyn Port>, folder: PathBuf, pause: Duration) -> Self {
        Self {
            port,
            folder,
            pause,
            turn: Mutex::default(),
            seen: Mutex::default(),
            at: AtomicU8::new(0),
        }
    }
    pub fn busy(&self) -> bool {
        matches!(self.turn.try_lock(), Err(TryLockError::WouldBlock))
    }
    fn session(&self) -> Result<Session> {
        Session::open(&*self.port, self.pause)
    }
    /// Por qué no se puede escribir en esta cámara, si es el caso.
    fn refusal(info: &Info) -> Option<String> {
        if info.model != MODEL {
            return Some(format!(
                "Solo sé escribir en una {MODEL}, y esta es una {}",
                info.model
            ));
        }
        (!VERIFIED.contains(&info.firmware.as_str())).then(|| {
            format!(
                "Tu {MODEL} tiene el firmware {} y esto solo está comprobado con el {}. No escribiré nada",
                info.firmware,
                VERIFIED.join(" y el ")
            )
        })
    }
    /// Lo que hay en la cámara junto a lo planificado. No cambia ningún ajuste.
    pub fn read(&self, lib: &Library) -> Result<Value> {
        let _turn = lock(&self.turn);
        *lock(&self.seen) = None;
        let mut s = self.session()?;
        let now = (1..=7)
            .map(|n| {
                self.at.store(n, Ordering::Relaxed);
                s.read(n)
            })
            .collect::<Result<Vec<_>>>();
        self.at.store(0, Ordering::Relaxed);
        *lock(&self.seen) = Some((s.info.clone(), now?));
        self.compare(lib)
    }
    /// Por qué posición va la lectura; 0 si no se está leyendo.
    pub fn progress(&self) -> Value {
        json!({ "slot": self.at.load(Ordering::Relaxed) })
    }
    /// Lo último leído junto a lo planificado ahora, sin hablar con la cámara. Nulo si aún no se ha leído.
    pub fn compare(&self, lib: &Library) -> Result<Value> {
        let seen = lock(&self.seen);
        let Some((info, now)) = &*seen else {
            return Ok(Value::Null);
        };
        let plan = planned(lib)?;
        let names = lib.recipe_names()?;
        let slots: Vec<Value> = now
            .iter()
            .map(|c| {
                let want = plan.iter().find(|p| p.slot == c.slot).map(|p| {
                    let (same, reason) = match &p.writes {
                        Ok(w) => (c.holds(w) && c.name() == p.name && !mono_tint(c, w), tint_reason(c, w)),
                        Err(e) => (false, Some(e.message.clone())),
                    };
                    json!({ "name": p.name, "recipe": p.title, "same": same, "reason": reason })
                });
                let settings = c.recipe();
                let known = settings.as_ref().and_then(|r| {
                    let sig = recipe::signature(r);
                    names.iter().find(|n| n.0 == sig).map(|n| &n.1)
                });
                let title = settings.as_ref().map(|r| title(&c.name(), r, &names));
                json!({
                    "slot": c.slot, "name": c.name(), "settings": settings, "risky": c.hard_to_restore(), "plan": want,
                    "known": known, "title": title
                })
            })
            .collect();
        Ok(json!({
            "model": info.model, "firmware": info.firmware, "refusal": Self::refusal(info),
            "first": lib.setting(PROVEN)?.as_deref() != Some(&info.firmware), "slots": slots,
            "names": names.iter().map(|n| &n.1).collect::<Vec<_>>()
        }))
    }
    /// Escribe las posiciones elegidas del planificador.
    pub fn write(&self, lib: &Library, wanted: &Value) -> Result<Value> {
        let wanted = numbers(wanted)?;
        let _turn = lock(&self.turn);
        let plan = planned(lib)?;
        let mut jobs = Vec::new();
        for n in &wanted {
            let p = plan
                .iter()
                .find(|p| p.slot == *n)
                .ok_or_else(|| Error::new(format!("C{n} está vacía en la tabla")))?;
            let w = p
                .writes
                .as_ref()
                .map_err(|e| Error::new(format!("C{n}: {e}")))?;
            jobs.push((*n, p.name.as_str(), w));
        }
        let mut s = self.session()?;
        if let Some(why) = Self::refusal(&s.info) {
            return err(why);
        }
        if jobs.len() > 1 && lib.setting(PROVEN)?.as_deref() != Some(&s.info.firmware) {
            return err("La primera vez escribe una sola posición y compruébala en la cámara");
        }
        *lock(&self.seen) = None; // lo que hay en la cámara va a cambiar
        let before = s.read_all()?;
        let old = |n: u8| &before[n as usize - 1];
        for (n, _, w) in &jobs {
            if let Some(why) = tint_reason(old(*n), w) {
                return err(format!("C{n}: {why}"));
            }
        }
        let backup = self.save(&s.info, &before)?;
        let (mut written, mut problem) = (Vec::new(), None);
        for (n, name, w) in jobs {
            let Err(e) = s.write(old(n), name, w) else {
                written.push(n);
                continue;
            };
            let undone = s.put_back(old(n));
            problem = Some(match undone {
                Ok(()) => format!("C{n}: {e}. La he dejado como estaba."),
                Err(u) => format!(
                    "C{n}: {e}. No he podido dejarla como estaba: {u}. Revísala en la cámara; tienes la copia {backup}."
                ),
            });
            break;
        }
        // Las demás posiciones no deben haberse movido.
        if problem.is_none() {
            for o in before.iter().filter(|o| !written.contains(&o.slot)) {
                let moved = match s.read(o.slot) {
                    Ok(now) => different(&o.props, &now.props).is_some(),
                    Err(_) => true,
                };
                if moved {
                    problem = Some(format!(
                        "No puedo asegurar que C{} siga igual. Revísala en la cámara; tienes la copia {backup}.",
                        o.slot
                    ));
                    break;
                }
            }
        }
        if problem.is_none() {
            lib.set_setting(PROVEN, &s.info.firmware)?;
        }
        Ok(json!({ "written": written, "problem": problem, "backup": backup }))
    }

    /// Guarda las siete posiciones en un archivo nuevo. Sin copia no se escribe nada.
    fn save(&self, info: &Info, slots: &[Snapshot]) -> Result<String> {
        fs::create_dir_all(&self.folder)?;
        let stamp = chrono::Local::now().format("%Y-%m-%d %H.%M.%S").to_string();
        let body = json!({
            "version": 1, "model": info.model, "firmware": info.firmware,
            "slots": slots.iter().map(Snapshot::json).collect::<Vec<_>>()
        });
        let data = serde_json::to_vec_pretty(&body)?;
        for n in 1.. {
            let name = match n {
                1 => format!("{stamp}.json"),
                n => format!("{stamp}_{n}.json"),
            };
            let file = fs::File::options()
                .write(true)
                .create_new(true)
                .open(self.folder.join(&name));
            match file {
                Ok(mut f) => {
                    f.write_all(&data)?;
                    f.sync_all()?;
                    return Ok(name);
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.into()),
            }
        }
        err("No he podido guardar la copia de la cámara")
    }
    /// Copias guardadas, la más reciente primero.
    pub fn backups(&self) -> Result<Value> {
        let mut names: Vec<String> = match fs::read_dir(&self.folder) {
            Ok(d) => d
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n.ends_with(".json"))
                .collect(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.into()),
        };
        names.sort_by(|a, b| b.cmp(a));
        Ok(json!(names))
    }
    fn load(&self, name: &str) -> Result<(String, Vec<Snapshot>)> {
        // Solo archivos de esa carpeta.
        if !self
            .backups()?
            .as_array()
            .is_some_and(|l| l.contains(&json!(name)))
        {
            return err("No encuentro esa copia");
        }
        let v: Value = serde_json::from_slice(&fs::read(self.folder.join(name))?)?;
        let slots: Option<Vec<Snapshot>> = v["slots"]
            .as_array()
            .and_then(|s| s.iter().map(Snapshot::from_json).collect());
        match (v["model"].as_str(), slots) {
            (Some(m), Some(s)) if v["version"] == 1 && s.len() == 7 => Ok((m.to_owned(), s)),
            _ => err("Esa copia está dañada"),
        }
    }
    /// Devuelve a la cámara las posiciones de una copia que hayan cambiado. Antes guarda otra copia.
    pub fn restore(&self, name: &str) -> Result<Value> {
        let _turn = lock(&self.turn);
        let (model, old) = self.load(name)?;
        let mut s = self.session()?;
        if let Some(why) = Self::refusal(&s.info) {
            return err(why);
        }
        if model != s.info.model {
            return err("Esa copia es de otra cámara");
        }
        *lock(&self.seen) = None;
        let now = s.read_all()?;
        let changed: Vec<&Snapshot> = old
            .iter()
            .filter(|o| {
                now.iter()
                    .any(|n| n.slot == o.slot && different(&o.props, &n.props).is_some())
            })
            .collect();
        if changed.is_empty() {
            return Ok(json!({ "written": [], "problem": null }));
        }
        let backup = self.save(&s.info, &now)?;
        let (mut written, mut problem) = (Vec::new(), None);
        for o in changed {
            if let Err(e) = s.put_back(o) {
                problem = Some(format!("C{}: {e}. Revísala en la cámara.", o.slot));
                break;
            }
            written.push(o.slot);
        }
        Ok(json!({ "written": written, "problem": problem, "backup": backup }))
    }
}
/// Una receta sin tinte sobre una posición que lo tiene: la app no lo escribe, así que se quedaría puesto.
fn mono_tint(now: &Snapshot, writes: &[(u16, u16)]) -> bool {
    let film = writes.iter().find(|w| w.0 == FILM).map(|w| w.1);
    now.tinted() && FILMS.iter().any(|f| Some(f.1) == film && is_mono(f.0))
}
fn tint_reason(now: &Snapshot, writes: &[(u16, u16)]) -> Option<String> {
    mono_tint(now, writes).then(|| {
        "esa posición tiene un tinte de blanco y negro. Ponlo a 0 en la cámara antes de escribir".into()
    })
}
fn numbers(v: &Value) -> Result<Vec<u8>> {
    let mut out: Vec<u8> = v
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_u64)
        .filter(|n| (1..=7).contains(n))
        .map(|n| n as u8)
        .collect();
    out.sort_unstable();
    out.dedup();
    if out.is_empty() {
        return err("Elige alguna posición");
    }
    Ok(out)
}
