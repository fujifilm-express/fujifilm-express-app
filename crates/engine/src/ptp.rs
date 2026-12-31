//! PTP por USB, el idioma de la cámara, para Linux y macOS. En Windows lo habla el sistema (`wpd.rs`).
//!
//! Cada orden es un bloque, a veces datos, y una respuesta. Si algo no cuadra se deja de hablar: seguir con una
//! conversación a medias bloquea la cámara hasta que se apaga.
use crate::{
    camera::{Device, Object},
    error::{Error, Result, err},
    presets::{Link, read_text},
    util::lock,
};
use chrono::NaiveDateTime;
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    io::Read,
    sync::{Arc, Mutex},
};

/// Los dos sentidos del cable.
pub trait Pipe: Send {
    /// Envía un bloque entero y marca su final.
    fn send(&mut self, head: &[u8], data: &[u8]) -> Result<()>;
    /// Recibe como mucho `most` bytes; menos si el bloque acaba antes. Vacío si solo ha llegado la marca de final.
    fn receive(&mut self, most: usize) -> Result<Vec<u8>>;
}

/// Un RAF y su JPEG viajan por trozos.
pub const CHUNK: usize = 1 << 20;
/// Lo más grande que se pide es un RAF entero.
const LIMIT: usize = 256 << 20;
const HEAD: usize = 12;

const COMMAND: u16 = 1;
const DATA: u16 = 2;
const RESPONSE: u16 = 3;

const GET_INFO: u16 = 0x1001;
const OPEN: u16 = 0x1002;
const CLOSE: u16 = 0x1003;
const STORAGES: u16 = 0x1004;
const HANDLES: u16 = 0x1007;
const OBJECT_INFO: u16 = 0x1008;
const OBJECT: u16 = 0x1009;
const PART: u16 = 0x101B;

const DONE: u16 = 0x2001;
/// La ranura no tiene tarjeta.
const NO_CARD: u16 = 0x2013;
const ALREADY_OPEN: u16 = 0x201E;
const FOLDER: u16 = 0x3001;
/// Al pedir una lista, lo que está en la raíz de la tarjeta.
const ROOT: u32 = u32::MAX;

fn odd() -> Error {
    Error::new(
        "La cámara ha respondido algo que no entiendo. Apágala, enciéndela y vuelve a probar",
    )
}
fn refused() -> Error {
    Error::new(
        "La cámara enseña las fotos, pero no deja copiarlas. Ponla en modo USB CARD READER, apágala y vuelve a encenderla",
    )
}
fn u16_at(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?))
}
fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

/// Una sesión abierta con la cámara.
pub struct Wire {
    pipe: Box<dyn Pipe>,
    turn: u32,
    open: bool,
    /// Se perdió el hilo una vez: no se le envía nada más.
    lost: bool,
}
impl Wire {
    pub fn open(pipe: Box<dyn Pipe>) -> Result<Self> {
        let mut w = Self {
            pipe,
            turn: 0,
            open: false,
            lost: false,
        };
        let mut answer = w.exchange(OPEN, &[1], None)?.0;
        if answer == ALREADY_OPEN {
            // Quedó de un programa que se cerró de golpe. El cable ya es nuestro: nadie más la está usando.
            w.exchange(CLOSE, &[], None)?;
            w.turn = 0;
            answer = w.exchange(OPEN, &[1], None)?.0;
        }
        if answer != DONE {
            return err(format!(
                "La cámara no quiere empezar a hablar ({answer:04X}). Apágala, enciéndela y vuelve a probar"
            ));
        }
        w.open = true;
        Ok(w)
    }
    pub fn exchange(
        &mut self,
        op: u16,
        params: &[u32],
        data: Option<&[u8]>,
    ) -> Result<(u16, Vec<u8>)> {
        if self.lost {
            return err("Se ha cortado la conexión con la cámara");
        }
        let done = self.talk(op, params, data);
        self.lost = done.is_err();
        done
    }
    fn talk(&mut self, op: u16, params: &[u32], data: Option<&[u8]>) -> Result<(u16, Vec<u8>)> {
        let id = self.turn;
        // 0 es de la apertura y FFFFFFFF no es un número válido.
        self.turn = if id >= u32::MAX - 1 { 1 } else { id + 1 };
        let words: Vec<u8> = params.iter().flat_map(|p| p.to_le_bytes()).collect();
        self.pipe
            .send(&head(COMMAND, op, id, words.len())?, &words)?;
        if let Some(d) = data {
            self.pipe.send(&head(DATA, op, id, d.len())?, d)?;
        }
        let (kind, code, whose, body) = self.block()?;
        let (kind, code, whose, body) = match kind {
            DATA if code == op && whose == id && data.is_none() => {
                let end = self.block()?;
                (end.0, end.1, end.2, body)
            }
            // Los parámetros de la respuesta no hacen falta.
            RESPONSE => (kind, code, whose, Vec::new()),
            _ => return Err(odd()),
        };
        if kind != RESPONSE || whose != id {
            return Err(odd());
        }
        Ok((code, body))
    }
    /// Un bloque entero, aunque llegue en varios trozos: la cabecera puede venir sola.
    fn block(&mut self) -> Result<(u16, u16, u32, Vec<u8>)> {
        let mut all = self.pipe.receive(CHUNK)?;
        if all.is_empty() {
            // Era la marca de final del bloque anterior.
            all = self.pipe.receive(CHUNK)?;
        }
        let len = u32_at(&all, 0).ok_or_else(odd)? as usize;
        if !(HEAD..=LIMIT).contains(&len) {
            return Err(odd());
        }
        while all.len() < len {
            let part = self.pipe.receive((len - all.len()).min(CHUNK))?;
            if part.is_empty() {
                return Err(odd());
            }
            all.extend(part);
        }
        let (Some(kind), Some(code), Some(id)) =
            (u16_at(&all, 4), u16_at(&all, 6), u32_at(&all, 8))
        else {
            return Err(odd());
        };
        if all.len() > len {
            return Err(odd());
        }
        all.drain(..HEAD);
        Ok((kind, code, id, all))
    }
}
impl Drop for Wire {
    fn drop(&mut self) {
        if self.open && !self.lost {
            let _ = self.exchange(CLOSE, &[], None);
        }
    }
}
impl Link for Wire {
    fn command(&mut self, op: u16, params: &[u32], data: Option<&[u8]>) -> Result<(u16, Vec<u8>)> {
        self.exchange(op, params, data)
    }
}
fn head(kind: u16, op: u16, id: u32, body: usize) -> Result<[u8; HEAD]> {
    let len = u32::try_from(body + HEAD)
        .map_err(|_| Error::new("Ese archivo es demasiado grande para la cámara"))?;
    let mut h = [0; HEAD];
    h[..4].copy_from_slice(&len.to_le_bytes());
    h[4..6].copy_from_slice(&kind.to_le_bytes());
    h[6..8].copy_from_slice(&op.to_le_bytes());
    h[8..].copy_from_slice(&id.to_le_bytes());
    Ok(h)
}

/// Las órdenes que dice entender la cámara.
fn operations(info: &[u8]) -> Option<Vec<u16>> {
    // Versión, extensión con su texto y modo.
    let at = 8 + 1 + usize::from(*info.get(8)?) * 2 + 2;
    let n = u32_at(info, at)? as usize;
    let list = info.get(at + 4..at.checked_add(4)?.checked_add(n.checked_mul(2)?)?)?;
    Some((0..n).filter_map(|i| u16_at(list, i * 2)).collect())
}
fn numbers(b: &[u8]) -> Option<Vec<u32>> {
    let n = u32_at(b, 0)? as usize;
    (b.len() == 4 + n.checked_mul(4)?)
        .then(|| (0..n).filter_map(|i| u32_at(b, 4 + i * 4)).collect())
}
/// `20261102T101500`, a veces con décimas o zona horaria detrás.
fn date(t: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(t.get(..15)?, "%Y%m%dT%H%M%S").ok()
}
/// Ficha de un archivo o de una carpeta.
fn describe(handle: u32, b: &[u8]) -> Option<(bool, Object)> {
    let mut at = 52;
    let mut text = || -> Option<String> {
        let part = b.get(at..at + 1 + usize::from(*b.get(at)?) * 2)?;
        at += part.len();
        Some(read_text(part))
    };
    let name = text()?;
    let taken = text().and_then(|t| date(&t));
    let object = Object {
        id: handle.to_string(),
        name,
        folder: String::new(),
        size: u32_at(b, 8)?.into(),
        date: taken.or_else(|| text().and_then(|t| date(&t))),
    };
    Some((u16_at(b, 4)? == FOLDER, object))
}

/// La cámara en modo «USB CARD READER». Aquí solo hay órdenes que leen.
pub struct Reader {
    wire: Arc<Mutex<Wire>>,
    /// Sabe dar un trozo de una foto.
    parts: bool,
    /// Tamaño de cada archivo del que ya se ha pedido la ficha: la cámara la quiere antes que el contenido.
    sizes: RefCell<HashMap<u32, u64>>,
}
impl Reader {
    pub fn new(mut wire: Wire) -> Result<Self> {
        let (answer, info) = wire.exchange(GET_INFO, &[], None)?;
        if answer != DONE {
            return Err(odd());
        }
        let known = operations(&info).ok_or_else(odd)?;
        Ok(Self {
            wire: Arc::new(Mutex::new(wire)),
            parts: known.contains(&PART),
            sizes: RefCell::default(),
        })
    }
    fn ask(&self, op: u16, params: &[u32]) -> Result<(u16, Vec<u8>)> {
        lock(&self.wire).exchange(op, params, None)
    }
    fn describe(&self, handle: u32) -> Result<(bool, Object)> {
        let (answer, data) = self.ask(OBJECT_INFO, &[handle])?;
        if answer != DONE {
            return Err(refused());
        }
        let (folder, o) = describe(handle, &data).ok_or_else(odd)?;
        self.sizes.borrow_mut().insert(handle, o.size);
        Ok((folder, o))
    }
    fn size(&self, id: &str) -> Result<(u32, u64)> {
        let handle = id
            .parse()
            .map_err(|_| Error::new("Esa foto no está en la cámara"))?;
        let known = self.sizes.borrow().get(&handle).copied();
        Ok(match known {
            Some(size) => (handle, size),
            None => (handle, self.describe(handle)?.1.size),
        })
    }
}
impl Device for Reader {
    fn objects(&self, seen: &mut dyn FnMut() -> bool) -> Result<Vec<Object>> {
        let (answer, data) = self.ask(STORAGES, &[])?;
        if answer != DONE {
            return Err(refused());
        }
        let mut pending: Vec<(u32, u32, String)> = numbers(&data)
            .ok_or_else(odd)?
            .into_iter()
            .map(|s| (s, ROOT, String::new()))
            .collect();
        let (mut out, mut known) = (Vec::new(), HashSet::new());
        while let Some((storage, parent, folder)) = pending.pop() {
            let (answer, data) = self.ask(HANDLES, &[storage, 0, parent])?;
            match answer {
                DONE => {}
                NO_CARD => continue,
                _ => return Err(refused()),
            }
            for h in numbers(&data).ok_or_else(odd)? {
                if !known.insert(h) {
                    continue;
                }
                let (is_folder, mut o) = self.describe(h)?;
                if is_folder {
                    pending.push((storage, h, o.name));
                    continue;
                }
                if !seen() {
                    return err("Cancelado");
                }
                o.folder.clone_from(&folder);
                out.push(o);
            }
        }
        Ok(out)
    }
    fn open(&self, id: &str) -> Result<Box<dyn Read>> {
        let (handle, size) = self.size(id)?;
        let mut whole = Vec::new();
        if !self.parts {
            let (answer, data) = self.ask(OBJECT, &[handle])?;
            if answer != DONE || data.len() as u64 != size {
                return Err(refused());
            }
            whole = data;
        }
        Ok(Box::new(Photo {
            wire: self.wire.clone(),
            handle,
            size,
            asked: whole.len() as u64,
            part: whole,
            at: 0,
        }))
    }
    fn start(&self, id: &str, bytes: u32) -> Result<Option<Vec<u8>>> {
        if !self.parts {
            return Ok(None);
        }
        let (handle, size) = self.size(id)?;
        let bytes = u64::from(bytes).min(size) as u32;
        let (answer, data) = self.ask(PART, &[handle, 0, bytes])?;
        Ok((answer == DONE && !data.is_empty()).then_some(data))
    }
}
/// Una foto que se pide por trozos completos: dejarla a medias no deja a la cámara esperando.
struct Photo {
    wire: Arc<Mutex<Wire>>,
    handle: u32,
    size: u64,
    asked: u64,
    part: Vec<u8>,
    at: usize,
}
impl Read for Photo {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at == self.part.len() && self.asked < self.size && !buf.is_empty() {
            let fail = |e: Error| std::io::Error::other(e.message);
            let want = (self.size - self.asked).min(CHUNK as u64) as u32;
            // PTP da la posición en 32 bits, como el tamaño.
            let from = u32::try_from(self.asked).map_err(|_| fail(odd()))?;
            let (answer, data) = lock(&self.wire)
                .exchange(PART, &[self.handle, from, want], None)
                .map_err(fail)?;
            if answer != DONE || data.is_empty() || data.len() > want as usize {
                return Err(fail(refused()));
            }
            self.asked += data.len() as u64;
            (self.part, self.at) = (data, 0);
        }
        let n = buf.len().min(self.part.len() - self.at);
        buf[..n].copy_from_slice(&self.part[self.at..self.at + n]);
        self.at += n;
        Ok(n)
    }
}

#[cfg(test)]
mod tests;
