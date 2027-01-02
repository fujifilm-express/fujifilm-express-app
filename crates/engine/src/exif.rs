//! Lectura directa de los metadatos que usa la app: EXIF básico y notas de Fujifilm. Solo abre los ficheros en lectura.
use crate::error::{Error, Result, err};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    ops::Range,
    path::Path,
};

/// Posición y tamaño del JPEG que la cámara incrusta en el RAF.
fn embedded(f: &mut File) -> Result<(u64, u64)> {
    let mut head = [0u8; 92];
    f.read_exact(&mut head)
        .map_err(|_| Error::new("No es un RAF válido"))?;
    if &head[..15] != b"FUJIFILMCCD-RAW" {
        return err("No es un RAF válido");
    }
    let at = |i: usize| {
        u64::from(u32::from_be_bytes([
            head[i],
            head[i + 1],
            head[i + 2],
            head[i + 3],
        ]))
    };
    let (offset, length) = (at(84), at(88));
    if length == 0 || offset + length > f.metadata()?.len() {
        return err("RAF truncado o sin vista previa");
    }
    Ok((offset, length))
}
pub fn is_raf(file: &Path) -> bool {
    file.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("raf"))
}

/// JPEG completo de una foto: el incrustado si es un RAF.
pub fn read_jpeg(file: &Path) -> Result<Vec<u8>> {
    let mut f = File::open(file)?;
    if !is_raf(file) {
        let mut v = Vec::new();
        f.read_to_end(&mut v)?;
        return Ok(v);
    }
    let (offset, length) = embedded(&mut f)?;
    let mut v = vec![0; length as usize];
    f.seek(SeekFrom::Start(offset))?;
    f.read_exact(&mut v)?;
    Ok(v)
}
/// Solo el principio del JPEG, donde está el EXIF.
fn read_head(file: &Path) -> Result<Vec<u8>> {
    let mut f = File::open(file)?;
    let mut limit = 256 * 1024;
    if is_raf(file) {
        let (offset, length) = embedded(&mut f)?;
        f.seek(SeekFrom::Start(offset))?;
        limit = limit.min(length);
    }
    let mut v = Vec::new();
    f.take(limit).read_to_end(&mut v)?;
    Ok(v)
}

/// Bloque TIFF del segmento EXIF dentro de un JPEG.
pub fn exif_range(jpeg: &[u8]) -> Option<Range<usize>> {
    let mut i = 2;
    if jpeg.get(..2)? != [0xff, 0xd8] {
        return None;
    }
    loop {
        let h = jpeg.get(i..i + 4)?;
        if h[0] != 0xff || h[1] == 0xda {
            return None;
        }
        let len = u16::from_be_bytes([h[2], h[3]]) as usize;
        if h[1] == 0xe1 && jpeg.get(i + 4..i + 10) == Some(b"Exif\0\0") {
            return (i + 2 + len <= jpeg.len()).then_some(i + 10..i + 2 + len);
        }
        i += 2 + len;
    }
}

#[derive(Clone, Copy)]
pub struct Tiff<'a> {
    pub d: &'a [u8],
    pub le: bool,
}
#[derive(Clone, Copy, Debug)]
pub struct Entry {
    pub at: usize,
    pub kind: u16,
    pub count: usize,
    pub data: usize,
}

impl<'a> Tiff<'a> {
    pub fn new(d: &'a [u8]) -> Option<Self> {
        match d.get(..2)? {
            b"II" => Some(Self { d, le: true }),
            b"MM" => Some(Self { d, le: false }),
            _ => None,
        }
    }
    pub fn u16(&self, i: usize) -> Option<u16> {
        let b = self.d.get(i..i.checked_add(2)?)?.try_into().ok()?;
        Some(if self.le {
            u16::from_le_bytes(b)
        } else {
            u16::from_be_bytes(b)
        })
    }
    pub fn u32(&self, i: usize) -> Option<u32> {
        let b = self.d.get(i..i.checked_add(4)?)?.try_into().ok()?;
        Some(if self.le {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        })
    }
    pub fn ifd(&self, offset: usize) -> HashMap<u16, Entry> {
        let mut out = HashMap::new();
        for n in 0..self.u16(offset).unwrap_or(0) as usize {
            let at = offset + 2 + n * 12;
            let (Some(tag), Some(kind), Some(count)) =
                (self.u16(at), self.u16(at + 2), self.u32(at + 4))
            else {
                break;
            };
            let size = match kind {
                1 | 2 | 6 | 7 => 1,
                3 | 8 => 2,
                4 | 9 | 11 | 13 => 4,
                5 | 10 | 12 => 8,
                _ => continue,
            };
            let Some(bytes) = (count as usize).checked_mul(size) else {
                continue;
            };
            let data = if bytes <= 4 {
                at + 8
            } else {
                self.u32(at + 8).unwrap_or(u32::MAX) as usize
            };
            if data
                .checked_add(bytes)
                .is_some_and(|end| end <= self.d.len())
            {
                out.insert(
                    tag,
                    Entry {
                        at,
                        kind,
                        count: count as usize,
                        data,
                    },
                );
            }
        }
        out
    }
    pub fn int(&self, e: &Entry, i: usize) -> Option<i64> {
        if i >= e.count {
            return None;
        }
        match e.kind {
            1 | 7 => self.d.get(e.data + i).map(|&v| v as i64),
            6 => self.d.get(e.data + i).map(|&v| v as i8 as i64),
            3 => self.u16(e.data + i * 2).map(|v| v as i64),
            8 => self.u16(e.data + i * 2).map(|v| v as i16 as i64),
            4 | 13 => self.u32(e.data + i * 4).map(|v| v as i64),
            9 => self.u32(e.data + i * 4).map(|v| v as i32 as i64),
            _ => None,
        }
    }
    fn text(&self, e: &Entry) -> Option<String> {
        let b = self.d.get(e.data..e.data + e.count)?;
        let s = String::from_utf8_lossy(b.split(|&c| c == 0).next()?).into_owned();
        (e.kind == 2 && !s.is_empty()).then_some(s)
    }
    pub fn ratio(&self, e: &Entry, i: usize) -> Option<f64> {
        if i >= e.count {
            return None;
        }
        let at = e.data + i * 8;
        let (a, b) = (self.u32(at)?, self.u32(at + 4)?);
        match e.kind {
            _ if b == 0 => None,
            5 => Some(f64::from(a) / f64::from(b)),
            10 => Some(f64::from(a as i32) / f64::from(b as i32)),
            _ => None,
        }
    }
}

/// De un punto de enfoque al siguiente, en partes del ancho de la foto. Medido en la X-T4.
const GRID: f64 = 0.07;
/// Notas de Fujifilm: etiqueta -> valores enteros.
pub type Maker = HashMap<u16, Vec<i64>>;
#[derive(Default, Debug)]
pub struct Tags {
    pub taken: Option<String>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub iso: Option<i64>,
    pub aperture: Option<f64>,
    pub shutter: Option<String>,
    pub focal: Option<f64>,
    pub maker: Option<Maker>,
    /// Tamaño que apunta la cámara, sin girar.
    pub size: Option<(f64, f64)>,
}
impl Tags {
    /// Dónde enfocó la cámara, de 0 a 1 en la foto sin girar. Con enfoque manual no lo sabe.
    pub fn focus(&self) -> Option<(f64, f64)> {
        let notes = self.maker.as_ref()?;
        if notes.get(&0x1021).and_then(|v| v.first()) == Some(&1) {
            return None;
        }
        let (w, h) = self.size?;
        let at = notes.get(&0x1023).filter(|v| v.len() == 2)?;
        let (x, y) = (at[0] as f64 / w, at[1] as f64 / h);
        // Sin enfocar apunta 0, 0.
        (x > 0. && x < 1. && y > 0. && y < 1.).then_some((x, y))
    }
    /// Ancho y alto de la zona de enfoque, de 0 a 1 en la foto sin girar. Nada si se enfocó con un punto o siguiendo al sujeto.
    pub fn focus_zone(&self) -> Option<(f64, f64)> {
        let notes = self.maker.as_ref()?;
        let first = |tag| notes.get(&tag).and_then(|v: &Vec<i64>| v.first()).copied();
        if first(0x1022)? != 0x100 {
            return None;
        }
        // Cuántos puntos mide la zona, en una rejilla que cabe unas catorce veces en el ancho.
        let (n, (w, h)) = (first(0x102d)? >> 16, self.size?);
        let (across, down) = ((n & 31) as f64, (n >> 5 & 31) as f64);
        (across > 0. && down > 0.).then_some((across * GRID, down * GRID * w / h))
    }
}

fn shutter(s: f64) -> String {
    if s > 0. && s < 0.25001 {
        return format!("1/{}", (0.5 + 1. / s) as i64);
    }
    let t = format!("{s:.1}");
    t.strip_suffix(".0").map(str::to_owned).unwrap_or(t)
}
fn maker(d: &[u8]) -> Option<Maker> {
    if d.get(..8)? != b"FUJIFILM" {
        return None;
    }
    let t = Tiff { d, le: true }; // siempre en este orden y con posiciones relativas a la nota
    let ifd = t.ifd(t.u32(8)? as usize);
    Some(
        ifd.iter()
            .map(|(&tag, e)| {
                (
                    tag,
                    match tag {
                        0x1049 | 0x104b => {
                            d.get(e.data).map(|&b| b as i8 as i64).into_iter().collect()
                        }
                        _ => (0..e.count.min(8)).filter_map(|i| t.int(e, i)).collect(),
                    },
                )
            })
            .collect(),
    )
}
pub fn parse(jpeg: &[u8]) -> Tags {
    let mut out = Tags::default();
    let Some(t) = exif_range(jpeg).and_then(|r| Tiff::new(&jpeg[r])) else {
        return out;
    };
    let main = t.ifd(t.u32(4).unwrap_or(0) as usize);
    out.camera = main
        .get(&0x110)
        .and_then(|e| t.text(e))
        .map(|s| s.trim_end().to_owned());
    let Some(sub) = main.get(&0x8769).and_then(|e| t.int(e, 0)) else {
        return out;
    };
    let x = t.ifd(sub as usize);
    let round = |v: f64, n: f64| (v * n).round() / n;
    out.taken = x.get(&0x9003).and_then(|e| t.text(e));
    out.lens = x.get(&0xa434).and_then(|e| t.text(e));
    out.iso = x.get(&0x8827).and_then(|e| t.int(e, 0));
    out.shutter = x.get(&0x829a).and_then(|e| t.ratio(e, 0)).map(shutter);
    out.aperture = x
        .get(&0x829d)
        .and_then(|e| t.ratio(e, 0))
        .map(|v| round(v, if v < 1. { 100. } else { 10. }));
    out.focal = x
        .get(&0x920a)
        .and_then(|e| t.ratio(e, 0))
        .map(|v| round(v, 10.));
    let side = |tag| {
        x.get(&tag)
            .and_then(|e| t.int(e, 0))
            .filter(|&v| v > 0)
            .map(|v| v as f64)
    };
    out.size = side(0xa002).zip(side(0xa003));
    out.maker = x
        .get(&0x927c)
        .and_then(|e| t.d.get(e.data..e.data + e.count))
        .and_then(maker);
    out
}
pub fn read_tags(file: &Path) -> Result<Tags> {
    Ok(parse(&read_head(file)?))
}
/// Los datos y la orientación de una foto.
pub fn read_turned(file: &Path) -> Result<(Tags, u8)> {
    let head = read_head(file)?;
    Ok((parse(&head), orientation(&head)))
}
/// Lo mismo a partir de los primeros bytes del fichero, para no traer entera una foto que está en la cámara.
pub fn parse_start(start: &[u8], raf: bool) -> Option<Tags> {
    if !raf {
        return Some(parse(start));
    }
    if !start.starts_with(b"FUJIFILMCCD-RAW") {
        return None;
    }
    let at: [u8; 4] = start.get(84..88)?.try_into().ok()?;
    Some(parse(start.get(u32::from_be_bytes(at) as usize..)?))
}
/// Orientación EXIF (1-8).
pub fn orientation(jpeg: &[u8]) -> u8 {
    let v = exif_range(jpeg)
        .and_then(|r| Tiff::new(&jpeg[r]))
        .and_then(|t| {
            let i = t.ifd(t.u32(4)? as usize);
            t.int(i.get(&0x112)?, 0)
        });
    v.filter(|v| (1..=8).contains(v)).unwrap_or(1) as u8
}

/// Un punto de la foto sin girar, de 0 a 1, en la foto ya girada.
pub fn upright((x, y): (f64, f64), orientation: u8) -> (f64, f64) {
    match orientation {
        2 => (1. - x, y),
        3 => (1. - x, 1. - y),
        4 => (x, 1. - y),
        5 => (y, x),
        6 => (1. - y, x),
        7 => (1. - y, 1. - x),
        8 => (y, 1. - x),
        _ => (x, y),
    }
}

/// Segmento EXIF listo para una copia revelada: conserva los datos de la toma y de Fuji, sin giro ni miniatura y con el tamaño nuevo.
pub fn exif_for_export(jpeg: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    let mut d = jpeg[exif_range(jpeg)?].to_vec();
    let (le, first, mut puts) = {
        let t = Tiff::new(&d)?;
        (t.le, t.u32(4)? as usize, Vec::new())
    };
    {
        let t = Tiff { d: &d, le };
        let main = t.ifd(first);
        if let Some(e) = main.get(&0x112) {
            puts.push((e.at + 8, 1u32, e.kind));
        }
        // Los programas de impresión calculan con esto a qué tamaño sale.
        for tag in [0x11a, 0x11b] {
            if let Some(at) = main
                .get(&tag)
                .filter(|e| e.kind == 5)
                .and_then(|e| t.u32(e.at + 8))
            {
                puts.push((at as usize, crate::rgb::DPI, 4));
                puts.push((at as usize + 4, 1, 4));
            }
        }
        if let Some(e) = main.get(&0x128) {
            puts.push((e.at + 8, 2, e.kind));
        }
        if let Some(sub) = main.get(&0x8769).and_then(|e| t.int(e, 0)) {
            let x = t.ifd(sub as usize);
            for (tag, v) in [(0xa002, width), (0xa003, height)] {
                if let Some(e) = x.get(&tag) {
                    puts.push((e.at + 8, v, e.kind));
                }
            }
        }
        puts.push((first + 2 + t.u16(first)? as usize * 12, 0, 4)); // sin segundo IFD: la miniatura es de la foto sin retocar
    }
    for (at, v, kind) in puts {
        let (a, b) = if le {
            (v.to_le_bytes(), (v as u16).to_le_bytes())
        } else {
            (v.to_be_bytes(), (v as u16).to_be_bytes())
        };
        if kind == 3 {
            d.get_mut(at..at + 2)?.copy_from_slice(&b)
        } else {
            d.get_mut(at..at + 4)?.copy_from_slice(&a)
        }
    }
    let mut out = b"Exif\0\0".to_vec();
    out.extend(d);
    Some(out)
}
