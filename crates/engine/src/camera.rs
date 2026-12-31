//! Cámara conectada por cable en modo «USB CARD READER». No aparece como un disco: en Windows es un
//! dispositivo portátil (`wpd.rs`) y en Linux y macOS se le habla directamente (`usb.rs` y `ptp.rs`).
//! Se abre solo para leer.
use crate::{error::Result, exif};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use serde_json::Value;
use std::{collections::BTreeMap, io::Read, path::Path};

pub struct Object {
    pub id: String,
    pub name: String,
    pub folder: String,
    pub size: u64,
    pub date: Option<NaiveDateTime>,
}
pub trait Device {
    /// Todos los archivos de sus tarjetas. `seen` se llama con cada uno y devuelve false para dejarlo.
    fn objects(&self, seen: &mut dyn FnMut() -> bool) -> Result<Vec<Object>>;
    fn open(&self, id: &str) -> Result<Box<dyn Read>>;
    /// Los primeros bytes, sin traer el archivo entero. `None` si la cámara no sabe hacerlo.
    fn start(&self, _id: &str, _bytes: u32) -> Result<Option<Vec<u8>>> {
        Ok(None)
    }
}
pub trait Cameras: Send + Sync {
    /// Nombre e identificador de las que hay conectadas.
    fn list(&self) -> Vec<(String, String)>;
    fn connect(&self, id: &str) -> Result<Box<dyn Device>>;
}

/// Las cámaras conectadas por cable.
pub struct System;
#[cfg(not(windows))]
impl Cameras for System {
    fn list(&self) -> Vec<(String, String)> {
        crate::usb::list().unwrap_or_default()
    }
    fn connect(&self, id: &str) -> Result<Box<dyn Device>> {
        crate::usb::connect(id)
    }
}
#[cfg(windows)]
impl Cameras for System {
    fn list(&self) -> Vec<(String, String)> {
        crate::wpd::list().unwrap_or_default()
    }
    fn connect(&self, id: &str) -> Result<Box<dyn Device>> {
        crate::wpd::connect(id)
    }
}

pub fn json(cameras: &dyn Cameras) -> Vec<Value> {
    let entry = |(name, id): (String, String)| serde_json::json!({ "path": format!("{PREFIX}{id}"), "name": name, "camera": true });
    cameras.list().into_iter().map(entry).collect()
}
/// El EXIF está al principio y ocupa mucho menos.
const START: u32 = 128 << 10;
/// Lo que deja un Mac junto a una foto ocupa siempre menos.
const MAC_SIZE: u64 = 256 << 10;
const MAC_START: [u8; 4] = [0, 5, 0x16, 7];
/// Distingue una cámara de una carpeta en el origen de la importación.
pub const PREFIX: &str = "camara:";

/// Días desde el 30-12-1899, como guarda Windows las fechas. Se redondea al segundo.
pub fn ole_date(days: f64) -> Option<NaiveDateTime> {
    let zero = NaiveDate::from_ymd_opt(1899, 12, 30)?.and_hms_opt(0, 0, 0)?;
    // Antes de 1980 no hay fotos digitales: es un valor vacío.
    if !(29_221. ..200_000.).contains(&days) {
        return None;
    }
    zero.checked_add_signed(TimeDelta::seconds((days * 86_400.).round() as i64))
}
fn date_in(start: &[u8], o: &Object) -> Option<NaiveDateTime> {
    let tags = exif::parse_start(start, exif::is_raf(Path::new(&o.name)))?;
    parse_date(&tags.taken?)
}
/// Fecha del EXIF, si la lleva. Falla si la cámara no entrega la foto.
pub fn taken(o: &Object, device: &dyn Device) -> Result<Option<NaiveDateTime>> {
    // El EXIF está al principio.
    let mut start = Vec::new();
    let head = device.open(&o.id)?.take(512 * 1024);
    { head }.read_to_end(&mut start)?;
    Ok(date_in(&start, o))
}
pub fn parse_date(t: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(t, "%Y:%m:%d %H:%M:%S").ok()
}

/// Quita lo que un Mac deja en la tarjeta junto a cada foto. En una carpeta se ve por el punto del nombre, pero la cámara
/// lo cambia por otro: `._DSCF0177.JPG` llega como `_DSC~177.JPG`.
pub fn drop_mac_files(list: &mut Vec<Object>, device: &dyn Device) -> Result<()> {
    let mut mac = Vec::new();
    let odd = |o: &&Object| o.name.contains('~') || o.name.starts_with('.');
    for o in list.iter().filter(odd).filter(|o| o.size <= MAC_SIZE) {
        let start = match device.start(&o.id, 4)? {
            Some(start) => start,
            None => {
                let mut all = Vec::new();
                device.open(&o.id)?.read_to_end(&mut all)?;
                all
            }
        };
        if start.starts_with(&MAC_START) {
            mac.push(o.id.clone());
        }
    }
    list.retain(|o| !mac.contains(&o.id));
    Ok(())
}
/// Pone a cada foto la fecha de su EXIF, que es la de la toma: la que da Windows es la de cuando se guardó en la tarjeta.
/// Si la cámara no sabe dar solo el principio, las de Windows se ponen en hora comparándolas con el EXIF de una foto,
/// porque pueden ir desplazadas. Si no tienen nada que ver, se lee el EXIF de todas.
pub fn fix_dates(
    list: &mut [Object],
    device: &dyn Device,
    seen: &mut dyn FnMut() -> bool,
) -> Result<()> {
    // Las más pequeñas, porque se leen enteras. Si no las entrega, tampoco entregará las demás: mejor decirlo ya.
    let mut small: Vec<&Object> = list.iter().filter(|o| o.date.is_some()).collect();
    small.sort_by_key(|o| o.size);
    let mut sample = None;
    for o in small.into_iter().take(5) {
        // Un JPEG revelado en la cámara lleva la fecha de la toma y se guardó otro día: no sirve para comparar.
        sample = taken(o, device)?
            .zip(o.date)
            .map(|(real, d)| real - d)
            .filter(|d| d.num_hours().abs() <= 14);
        if sample.is_some() {
            break;
        }
    }
    let shift = sample;
    let mut quick = true;
    for o in list {
        if !seen() {
            return crate::error::err("Cancelado");
        }
        if quick {
            match device.start(&o.id, START)? {
                Some(start) => {
                    if let Some(d) = date_in(&start, o) {
                        o.date = Some(d);
                        continue;
                    }
                }
                None => quick = false,
            }
        }
        o.date = match (o.date, shift) {
            (Some(d), Some(s)) if s.num_seconds().abs() > 2 => d.checked_add_signed(s),
            (Some(d), Some(_)) => Some(d),
            // Sin EXIF legible, la fecha de Windows es lo único que hay.
            (d, _) => taken(o, device)?.or(d),
        };
    }
    Ok(())
}

/// Junta el RAF y el JPEG de cada disparo, aunque estén en tarjetas distintas, y quita las copias que la cámara guarda en la segunda.
pub fn shots(list: Vec<Object>) -> Vec<(String, Vec<Object>)> {
    let mut groups: BTreeMap<(String, Option<NaiveDateTime>, String), Vec<Object>> =
        BTreeMap::new();
    for o in list {
        let stem = Path::new(&o.name).file_stem().unwrap_or_default();
        let folder = if o.date.is_some() { "" } else { &o.folder };
        let key = (
            stem.to_string_lossy().to_uppercase(),
            o.date,
            folder.to_uppercase(),
        );
        groups.entry(key).or_default().push(o);
    }
    let mut out: Vec<(String, Vec<Object>)> = Vec::new();
    for (_, files) in groups {
        let mut sets: Vec<Vec<Object>> = Vec::new();
        for o in files {
            let same = |x: &Object| x.name.eq_ignore_ascii_case(&o.name);
            if sets.iter().flatten().any(|x| same(x) && x.size == o.size) {
                continue;
            }
            // Mismo nombre y distinto contenido: son dos fotos.
            match sets.iter_mut().find(|s| !s.iter().any(same)) {
                Some(s) => s.push(o),
                None => sets.push(vec![o]),
            }
        }
        for s in sets {
            let stem = Path::new(&s[0].name).file_stem().unwrap_or_default();
            out.push((stem.to_string_lossy().into_owned(), s));
        }
    }
    out
}
