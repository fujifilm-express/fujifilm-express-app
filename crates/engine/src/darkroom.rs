//! Revelado en la cámara: se le envía un RAF por USB, se le dice con qué receta y devuelve el JPEG. El color es el suyo.
//! C1–C7 y las tarjetas no se tocan: el RAF y el resultado viven en su memoria, y el resultado se borra al recibirlo.
//!
//! Fujifilm no publica este protocolo. El orden y los códigos salen de FujiKit y FilmKit (MIT), que lo han comprobado
//! con otros modelos. Por eso el perfil que da la cámara se contrasta con la receta de la foto antes de cambiarlo.
use crate::{
    develop,
    error::{Error, Result, err},
    exif,
    presets::{self, Info, Link, OK, Port},
    recipe::{self, Recipe, number, text},
    util::{hex, lock},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs,
    path::Path,
    sync::{Arc, Mutex, TryLockError},
    thread::sleep,
    time::{Duration, Instant},
};

const HANDLES: u16 = 0x1007;
const OBJECT: u16 = 0x1009;
const DELETE: u16 = 0x100B;
const SEND_INFO: u16 = 0x900C;
const SEND_RAF: u16 = 0x900D;
const BUSY: u16 = 0x2019;

const USB_MODE: u16 = 0xD16E;
const START: u16 = 0xD183;
const PROFILE: u16 = 0xD185;

/// Posición de cada ajuste en el perfil. Los que no están aquí no se cambian nunca.
const CONDITION: usize = 1;
const QUALITY: usize = 4;
const EXPOSURE: usize = 5;
const RANGE: usize = 6;
const FILM: usize = 8;
const GRAIN: usize = 9;
const CHROME: usize = 10;
const WB_SOURCE: usize = 11;
const WB_RED: usize = 13;
const WB_BLUE: usize = 14;
const TONES: std::ops::RangeInclusive<usize> = 16..=19;
/// El ajuste del perfil que corresponde a cada código de C1–C7.
const FIELDS: [(u16, usize); 16] = [
    (presets::RANGE, RANGE),
    (presets::PRIORITY, 7),
    (presets::FILM, FILM),
    (presets::GRAIN, GRAIN),
    (presets::CHROME, CHROME),
    (presets::WB, 12),
    (presets::WB_RED, WB_RED),
    (presets::WB_BLUE, WB_BLUE),
    (presets::KELVIN, 15),
    (presets::HIGHLIGHT, 16),
    (presets::SHADOW, 17),
    (presets::COLOR, 18),
    (presets::SHARPNESS, 19),
    (presets::NOISE, 20),
    (presets::CHROME_BLUE, 25),
    (presets::CLARITY, 27),
];
/// Los códigos que corresponden a cada ajuste de una receta.
const KEYS: [(&str, &[u16]); 14] = [
    ("simulation", &[presets::FILM]),
    ("grain", &[presets::GRAIN]),
    ("colorChrome", &[presets::CHROME]),
    ("colorChromeBlue", &[presets::CHROME_BLUE]),
    ("whiteBalance", &[presets::WB, presets::KELVIN]),
    ("wbRed", &[presets::WB_RED]),
    ("wbBlue", &[presets::WB_BLUE]),
    ("dynamicRange", &[presets::RANGE, presets::PRIORITY]),
    ("highlight", &[presets::HIGHLIGHT]),
    ("shadow", &[presets::SHADOW]),
    ("color", &[presets::COLOR]),
    ("sharpness", &[presets::SHARPNESS]),
    ("noiseReduction", &[presets::NOISE]),
    ("clarity", &[presets::CLARITY]),
];
/// Los que pueden ser negativos.
const SIGNED: [u16; 7] = [
    presets::WB_RED,
    presets::WB_BLUE,
    presets::HIGHLIGHT,
    presets::SHADOW,
    presets::COLOR,
    presets::SHARPNESS,
    presets::CLARITY,
];
const SETUP: &str =
    "Ponla en modo «USB RAW CONV./BACKUP RESTORE», cierra X RAW Studio y vuelve a probar";
const STUCK: &str = "Apaga y enciende la cámara antes de volver a probar";

/// Perfil de revelado: una cabecera y una lista de enteros de 32 bits.
#[derive(Clone)]
struct Profile {
    bytes: Vec<u8>,
    /// Dónde estaría el ajuste 0.
    base: usize,
}
impl Profile {
    /// Da con los ajustes comprobando que el perfil dice lo mismo que la foto. Si no lo sé leer, no lo sé cambiar.
    fn read(bytes: Vec<u8>, shot: &Recipe) -> Option<Self> {
        let count = u16::from_le_bytes([*bytes.first()?, *bytes.get(1)?]) as usize;
        if !(28..=64).contains(&count) {
            return None;
        }
        // Al final en los modelos conocidos, que coincide con una posición fija. Por si otro añade algo detrás, las dos.
        let ends = bytes.len().checked_sub(count * 4);
        [ends, Some(0x1FD)]
            .into_iter()
            .flatten()
            .filter(|b| *b > 2 && b + count * 4 <= bytes.len())
            .map(|base| Self {
                bytes: bytes.clone(),
                base,
            })
            .find(|p| p.matches(shot))
    }
    fn get(&self, i: usize) -> i32 {
        let at = self.base + i * 4;
        self.bytes
            .get(at..at + 4)
            .and_then(|b| b.try_into().ok())
            .map_or(0, i32::from_le_bytes)
    }
    fn set(&mut self, i: usize, v: i32) {
        let at = self.base + i * 4;
        if let Some(b) = self.bytes.get_mut(at..at + 4) {
            b.copy_from_slice(&v.to_le_bytes());
        }
    }
    fn matches(&self, shot: &Recipe) -> bool {
        let film = presets::film_code(text(shot, "simulation"));
        let own = |i, key| [0, number(shot, key) as i32].contains(&self.get(i));
        film.is_some_and(|f| self.get(FILM) == i32::from(f))
            && [0, 100, 200, 400, 0xFFFF, -1].contains(&self.get(RANGE))
            && (0..=7).contains(&self.get(GRAIN))
            && (0..=3).contains(&self.get(CHROME))
            && own(WB_RED, "wbRed")
            && own(WB_BLUE, "wbBlue")
            && TONES.clone().all(|i| {
                let v = self.get(i);
                (-40..=40).contains(&v) && v % 5 == 0
            })
    }
    /// Los proyectos de referencia no coinciden en dónde va la exposición. Solo se usa si no cabe duda: aquí hay una
    /// exposición, en tercios de paso, y en la posición de al lado una calidad de imagen.
    fn exposes(&self) -> bool {
        let ev = self.get(EXPOSURE);
        (1..=5).contains(&self.get(QUALITY)) && (-9..=9).any(|n| thirds(n) == ev)
    }
    fn with(&self, changes: &[(u16, u16)], exposure: Option<i32>) -> Self {
        let mut p = self.clone();
        if let Some(n) = exposure {
            p.set(EXPOSURE, thirds(n));
        }
        for (code, v) in changes {
            if let Some((_, i)) = FIELDS.iter().find(|f| f.0 == *code) {
                let signed = SIGNED.contains(code);
                p.set(
                    *i,
                    if signed {
                        (*v as i16).into()
                    } else {
                        (*v).into()
                    },
                );
            }
        }
        // 1 es «como en la toma»: habría que pasarlo a 2 para que cuente lo que se ha cambiado.
        let whites = changes.iter().any(|c| c.0 == presets::WB);
        for i in [Some(CONDITION), whites.then_some(WB_SOURCE)]
            .into_iter()
            .flatten()
        {
            if p.get(i) == 1 {
                p.set(i, 2);
            }
        }
        p
    }
}

/// Tercios de paso en milésimas, como los escribe la cámara: 333, 667, 1000…
fn thirds(n: i32) -> i32 {
    (f64::from(n) * 1000. / 3.).round() as i32
}
/// La exposición que se pide, en tercios. Los límites son los del menú de la cámara.
fn exposure(b: &Value) -> Result<Option<i32>> {
    match &b["exposure"] {
        Value::Null => Ok(None),
        v => v
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .filter(|n| (-3..=9).contains(n))
            .map(Some)
            .ok_or_else(|| Error::new("Exposición no válida")),
    }
}
/// Rango dinámico de una receta, si es un número.
fn stops(r: &Recipe) -> Option<u32> {
    text(r, "dynamicRange").strip_prefix("DR")?.parse().ok()
}
/// Simulación, lo que hay que cambiar en el perfil y avisos de lo que no se puede pasar tal cual.
type Plan = (String, Vec<(u16, u16)>, Vec<String>);
/// `settings` es una receta entera y `adjust`, solo lo que cambia respecto a la toma: lo demás no se toca.
fn changes(b: &Value, shot: &Recipe) -> Result<Plan> {
    let adjust = b["adjust"].as_object();
    let mut r = match adjust {
        None => recipe::build(&b["settings"])?,
        Some(own) => {
            let mut full = json!({
                "simulation": text(shot, "simulation"), "monoWarmCool": 0, "monoMagentaGreen": 0, "grain": "Off",
                "colorChrome": "Off", "colorChromeBlue": "Off", "whiteBalance": "Auto", "wbRed": shot.get("wbRed"),
                "wbBlue": shot.get("wbBlue"), "dynamicRange": "DR100", "highlight": 0, "shadow": 0, "color": 0,
                "sharpness": 0, "noiseReduction": 0, "clarity": 0
            });
            for (k, v) in own {
                if !KEYS.iter().any(|x| x.0 == k) {
                    return err("Ajuste no válido");
                }
                full[k] = v.clone();
            }
            recipe::build(&full)?
        }
    };
    let mut notes = Vec::new();
    // El sensor ya captó lo que captó: no se puede revelar con más rango del que tenía la toma.
    let had = stops(shot).unwrap_or(100);
    let asked = text(&r, "dynamicRange").to_owned();
    if stops(&r).is_none_or(|w| w > had) {
        r.insert("dynamicRange".into(), json!(format!("DR{had}")));
        notes.push(format!("va con DR{had}, el de la toma, en vez de {asked}"));
    }
    for tint in ["monoWarmCool", "monoMagentaGreen"] {
        if number(&r, tint) != 0. {
            r.insert(tint.into(), json!(0));
            notes.push("va sin el tinte de blanco y negro".into());
        }
    }
    notes.dedup();
    let sim = text(&r, "simulation").to_owned();
    let mut wanted = presets::encode(&r)?;
    if let Some(own) = adjust {
        // Con otro balance de blancos hay que repetir el desplazamiento: el perfil puede no llevar el de la toma.
        let whites = own.contains_key("whiteBalance");
        wanted.retain(|(code, _)| {
            KEYS.iter().any(|(k, codes)| {
                codes.contains(code)
                    && (own.contains_key(*k) || whites && ["wbRed", "wbBlue"].contains(k))
            })
        });
    }
    Ok((sim, wanted, notes))
}

/// Sesión con un RAF ya cargado: se puede revelar tantas veces como haga falta sin volver a enviarlo.
struct Loaded {
    link: Box<dyn Link>,
    id: String,
    shot: Recipe,
    profile: Profile,
}
/// Lo que ha pasado al revelar.
enum Fault {
    /// La cámara ha dicho que no antes de empezar: se puede seguir.
    Refused(Error),
    /// No se sabe cómo ha quedado: hay que empezar de cero.
    Lost(Error),
}
impl From<Error> for Fault {
    fn from(e: Error) -> Self {
        Self::Lost(e)
    }
}

pub struct Darkroom {
    port: Box<dyn Port>,
    open: Mutex<Option<Loaded>>,
    /// Lo último que ha revelado, para enseñarlo.
    shown: Mutex<Arc<Vec<u8>>>,
    /// Para contar qué ha respondido una cámara que la app no entiende. Sin número de serie ni nombres de archivo.
    report: Mutex<String>,
    pause: Duration,
    limit: Duration,
}
impl Darkroom {
    /// `pause` entre consultas y `limit` para que aparezca el resultado.
    pub fn new(port: Box<dyn Port>, pause: Duration, limit: Duration) -> Self {
        Self {
            port,
            open: Mutex::default(),
            shown: Mutex::default(),
            report: Mutex::default(),
            pause,
            limit,
        }
    }
    pub fn busy(&self) -> bool {
        matches!(self.open.try_lock(), Err(TryLockError::WouldBlock))
    }
    /// Suelta la cámara, para que la puedan usar C1–C7 u otro programa.
    pub fn close(&self) {
        *lock(&self.open) = None;
        *lock(&self.shown) = Arc::default();
    }
    pub fn shown(&self) -> Arc<Vec<u8>> {
        lock(&self.shown).clone()
    }
    /// Si sigue habiendo una foto cargada y lo que respondió la cámara.
    pub fn report(&self) -> Value {
        json!({ "loaded": lock(&self.open).is_some(), "report": *lock(&self.report) })
    }

    /// Envía un RAF a la cámara y comprueba que sé leer el perfil con el que lo revelaría.
    pub fn load(&self, id: &str, file: &Path) -> Result<Value> {
        let mut open = lock(&self.open);
        if let Some(l) = open.as_mut().filter(|l| l.id == id)
            && self.ready(&mut *l.link).is_ok()
        {
            return Ok(json!({ "settings": l.shot, "exposure": l.profile.exposes() }));
        }
        *open = None;
        *lock(&self.shown) = Arc::default();
        lock(&self.report).clear();
        if !exif::is_raf(file) {
            return err("Para revelarla en la cámara hace falta el RAF");
        }
        let shot = exif::read_tags(file)?
            .maker
            .as_ref()
            .and_then(recipe::from_maker)
            .ok_or_else(|| Error::new("No sé con qué ajustes se hizo esta foto"))?;
        let raf = fs::read(file)?;
        let made = raf
            .get(28..60)
            .filter(|_| raf.starts_with(b"FUJIFILMCCD-RAW"))
            .map(|m| m.split(|b| *b == 0).next().unwrap_or(m))
            .map(|m| String::from_utf8_lossy(m).trim().to_owned())
            .ok_or_else(|| Error::new("Ese archivo no parece un RAF"))?;

        let Some(mut link) = self.port.open()? else {
            return err(format!(
                "No encuentro la cámara. Conéctala por USB y enciéndela. {SETUP}"
            ));
        };
        let (answer, data) = link.command(presets::GET_INFO, &[], None)?;
        let info = presets::device_info(&data)
            .filter(|_| answer == OK)
            .ok_or_else(|| Error::new(format!("La cámara no responde como esperaba. {SETUP}")))?;
        self.ready(&mut *link)?;
        if !info.model.eq_ignore_ascii_case(&made) {
            return err(format!(
                "Esta foto es de una {made} y la cámara conectada es una {}: solo puede revelar las suyas",
                info.model
            ));
        }
        self.send(&mut *link, &raf)?;
        let bytes = self.get(&mut *link, PROFILE)?.ok_or_else(|| {
            Error::new(format!(
                "La cámara no ha dado los ajustes de revelado. {STUCK}"
            ))
        })?;
        *lock(&self.report) = summary(&info, &bytes, &shot);
        let profile = Profile::read(bytes, &shot).ok_or_else(|| {
            Error::new("Tu cámara describe el revelado de una forma que la app aún no conoce. No he cambiado nada")
        })?;
        let out = json!({ "settings": shot, "exposure": profile.exposes() });
        *open = Some(Loaded {
            link,
            id: id.to_owned(),
            shot,
            profile,
        });
        Ok(out)
    }

    /// Revela la foto cargada. `keep` recibe el JPEG ya comprobado antes de borrarlo de la cámara.
    /// `full` pide la conversión definitiva; si no, la que la cámara usa para enseñarla.
    pub fn render(
        &self,
        id: &str,
        b: &Value,
        full: bool,
        keep: impl FnOnce(&str, &[u8]) -> Result<Value>,
    ) -> Result<Value> {
        let mut open = lock(&self.open);
        let Some(l) = open.as_mut().filter(|l| l.id == id) else {
            return err("La foto ya no está en la cámara. Vuelve a enviarla");
        };
        let (sim, wanted, mut notes) = changes(b, &l.shot)?;
        let exposure = exposure(b)?;
        if exposure.is_some() && !l.profile.exposes() {
            return err("No sé cambiar la exposición con esta cámara");
        }
        let patched = l.profile.with(&wanted, exposure);
        let mut kept = None;
        let done = self.convert(&mut *l.link, &patched, full, |jpeg| {
            // La propia foto dice con qué se ha revelado.
            let got = exif::parse(jpeg)
                .maker
                .as_ref()
                .and_then(recipe::from_maker)
                .map(|r| text(&r, "simulation").to_owned());
            match got {
                Some(g) if g != sim => {
                    return err(format!("La cámara la ha revelado en {g} y no en {sim}"));
                }
                Some(_) => {}
                None => notes.push("no he podido comprobar la simulación en el JPEG".into()),
            }
            kept = Some(keep(&sim, jpeg)?);
            Ok(())
        });
        match done {
            Ok(jpeg) => {
                *lock(&self.shown) = Arc::new(jpeg);
                Ok(json!({ "notes": notes, "saved": kept }))
            }
            Err(Fault::Refused(e)) => Err(e),
            Err(Fault::Lost(e)) => {
                *open = None;
                Err(e)
            }
        }
    }

    /// Está en el modo que hace falta.
    fn ready(&self, link: &mut dyn Link) -> Result<()> {
        match self.get(link, USB_MODE)?.as_deref() {
            Some([6, 0]) => Ok(()),
            _ => err(format!("La cámara no está en el modo de revelado. {SETUP}")),
        }
    }
    /// Una consulta se puede repetir si la cámara está ocupada; nada más se repite.
    fn ask(&self, link: &mut dyn Link, op: u16, params: &[u32]) -> Result<Option<Vec<u8>>> {
        for _ in 0..4 {
            let (answer, data) = link.command(op, params, None)?;
            match answer {
                OK => return Ok(Some(data)),
                BUSY => sleep(self.pause * 2),
                _ => return Ok(None),
            }
        }
        Ok(None)
    }
    fn get(&self, link: &mut dyn Link, prop: u16) -> Result<Option<Vec<u8>>> {
        Ok(self
            .ask(link, presets::GET, &[prop.into()])?
            .filter(|d| !d.is_empty()))
    }
    fn send(&self, link: &mut dyn Link, raf: &[u8]) -> Result<()> {
        let size =
            u32::try_from(raf.len()).map_err(|_| Error::new("Ese RAF es demasiado grande"))?;
        let (answer, _) = link.command(SEND_INFO, &[0, 0, 0], Some(&object_info(size)))?;
        if answer != OK {
            return err(format!(
                "La cámara no acepta el RAF ({answer:04X}). {SETUP}"
            ));
        }
        let (answer, _) = link.command(SEND_RAF, &[], Some(raf))?;
        if answer != OK {
            return err(format!(
                "La cámara ha rechazado el RAF ({answer:04X}). {STUCK}"
            ));
        }
        Ok(())
    }
    fn handles(&self, link: &mut dyn Link) -> Result<BTreeSet<u32>> {
        let odd = || Error::new(format!("La lista de la cámara no se entiende. {STUCK}"));
        let d = self
            .ask(link, HANDLES, &[u32::MAX, 0, 0])?
            .ok_or_else(odd)?;
        let all: Vec<u32> = d
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| u32::from_le_bytes(*c))
            .collect();
        let (n, list) = all.split_first().ok_or_else(odd)?;
        let set: BTreeSet<u32> = list.iter().copied().collect();
        // 0 y FFFFFFFF significan «todos» en algunas órdenes: no pueden ser un objeto.
        if *n as usize != set.len()
            || list.len() != set.len()
            || set.contains(&0)
            || set.contains(&u32::MAX)
        {
            return Err(odd());
        }
        Ok(set)
    }
    fn convert(
        &self,
        link: &mut dyn Link,
        profile: &Profile,
        full: bool,
        keep: impl FnOnce(&[u8]) -> Result<()>,
    ) -> std::result::Result<Vec<u8>, Fault> {
        self.ready(link)?;
        let before = self.handles(link)?;
        let (answer, _) = link.command(presets::SET, &[PROFILE.into()], Some(&profile.bytes))?;
        if answer != OK {
            return Err(Fault::Refused(Error::new(format!(
                "La cámara no admite ese revelado para esta foto ({answer:04X})"
            ))));
        }
        let start = u16::from(full).to_le_bytes();
        let (answer, _) = link.command(presets::SET, &[START.into()], Some(&start))?;
        if answer != OK {
            return Err(Error::new(format!(
                "La cámara no ha empezado a revelar ({answer:04X}). {STUCK}"
            ))
            .into());
        }
        let since = Instant::now();
        let new = loop {
            let now = self.handles(link)?;
            let mut added = now.difference(&before);
            match (added.next(), added.next()) {
                (Some(h), None) if before.is_subset(&now) => break *h,
                (None, _) if since.elapsed() < self.limit => sleep(self.pause),
                (None, _) => {
                    return Err(Error::new(format!(
                        "La cámara no ha terminado de revelar. {STUCK}"
                    ))
                    .into());
                }
                _ => {
                    return Err(Error::new(format!(
                        "Ha aparecido algo inesperado en la cámara y no lo he tocado. {STUCK}"
                    ))
                    .into());
                }
            }
        };
        let jpeg = self
            .ask(link, OBJECT, &[new])?
            .ok_or_else(|| Error::new(format!("La cámara no ha entregado la foto. {STUCK}")))?;
        let end = jpeg.iter().rposition(|b| *b != 0).map_or(0, |i| i + 1);
        if !jpeg[..end].ends_with(&[0xFF, 0xD9]) || develop::develop(&jpeg, None, 64).is_err() {
            return Err(Error::new(format!("La foto ha llegado incompleta. {STUCK}")).into());
        }
        // Si no se puede guardar, la cámara está bien: se borra igual y el error se cuenta después.
        let kept = keep(&jpeg);
        let mut expected = before;
        expected.insert(new);
        self.ready(link)?;
        if self.handles(link)? != expected {
            return Err(Error::new(format!(
                "La cámara ha cambiado mientras tanto y no he borrado nada. {STUCK}"
            ))
            .into());
        }
        // Si no lo borra, se queda en su memoria hasta que se apague; la siguiente vez se descuenta.
        link.command(DELETE, &[new], None)?;
        kept.map_err(Fault::Refused)?;
        Ok(jpeg)
    }
}

/// Ficha del envío: solo dice el tipo y el tamaño, con el nombre que espera la cámara.
fn object_info(size: u32) -> Vec<u8> {
    let mut d = vec![0; 52];
    d[4..6].copy_from_slice(&0xF802u16.to_le_bytes());
    d[8..12].copy_from_slice(&size.to_le_bytes());
    d.extend(presets::ptp_text("FUP_FILE.dat"));
    d.extend([0; 3]);
    d
}
fn summary(info: &Info, profile: &[u8], shot: &Recipe) -> String {
    format!(
        "Fujifilm Express {}\n{} {}\nPerfil: {} bytes\n{}\nReceta: {}",
        env!("CARGO_PKG_VERSION"),
        info.model,
        info.firmware,
        profile.len(),
        hex(profile),
        recipe::signature(shot)
    )
}
/// Nombre sin extensión para guardar un revelado: el de la foto y la simulación.
pub fn stem(file: &Path, sim: &str) -> String {
    let sim: String = sim
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '+')
        .collect();
    format!(
        "{}_{sim}",
        file.file_stem().unwrap_or_default().to_string_lossy()
    )
}
