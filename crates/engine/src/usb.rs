//! El cable en Linux y macOS: encontrar la cámara, quedarse con ella y mover bytes. Lo que se dicen está en `ptp.rs`.
use crate::{
    camera::Device,
    error::{Error, Result, err},
    presets::Link,
    ptp::{CHUNK, Pipe, Reader, Wire},
};
use nusb::{
    DeviceInfo, Endpoint, ErrorKind, MaybeFuture,
    descriptors::TransferType,
    transfer::{Buffer, Bulk, Direction, In, Out, TransferError},
};
use std::{process::Command, thread::sleep, time::Duration};

const FUJIFILM: u16 = 0x04CB;
/// Clase USB de las cámaras. En modo de tarjeta normal serían un disco, y las impresoras instax tienen la suya.
const STILL_IMAGE: u8 = 6;
/// Menos que lo que espera la importación, para que el cable quede libre antes de que ella se rinda.
const PATIENCE: Duration = Duration::from_secs(25);
/// Cuánto se insiste si otro programa tiene la cámara.
const TRIES: u32 = 24;
const PAUSE: Duration = Duration::from_millis(200);

fn found() -> Result<Vec<DeviceInfo>> {
    let all = nusb::list_devices().wait().map_err(broken)?;
    Ok(all
        .filter(|d| d.vendor_id() == FUJIFILM)
        .filter(|d| d.interfaces().any(|i| i.class() == STILL_IMAGE))
        .collect())
}
fn id(d: &DeviceInfo) -> String {
    format!("{}-{}", d.bus_id(), d.device_address())
}
pub fn list() -> Result<Vec<(String, String)>> {
    let name = |d: &DeviceInfo| {
        d.product_string()
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or("Cámara Fujifilm")
            .to_owned()
    };
    Ok(found()?.iter().map(|d| (name(d), id(d))).collect())
}
pub fn connect(wanted: &str) -> Result<Box<dyn Device>> {
    match found()?.into_iter().find(|d| id(d) == wanted) {
        Some(d) => Ok(Box::new(Reader::new(open(&d)?)?)),
        None => err("La cámara ya no está conectada. Enciéndela y vuelve a buscar"),
    }
}
pub fn link() -> Result<Option<Box<dyn Link>>> {
    Ok(match found()?.first() {
        Some(d) => Some(Box::new(open(d)?)),
        None => None,
    })
}

fn broken(e: nusb::Error) -> Error {
    match e.kind() {
        ErrorKind::PermissionDenied if cfg!(target_os = "linux") => Error::new(
            "El sistema no deja que tu usuario hable con la cámara. Instala la app con el paquete .deb o .rpm, desconecta la cámara y vuelve a conectarla",
        ),
        ErrorKind::Busy => Error::new(
            "Otro programa está usando la cámara. Ciérralo, apaga la cámara y vuelve a encenderla",
        ),
        _ => Error::new(format!("Se ha perdido la conexión con la cámara ({e})")),
    }
}
/// El sistema se queda con la cámara nada más conectarla, para enseñarla en Fotos o en el explorador de archivos.
/// Se le pide que la suelte solo cuando el usuario va a usarla aquí; al reconectarla, la vuelve a coger.
fn release() {
    let (program, args): (&str, &[&str]) = if cfg!(target_os = "macos") {
        ("/usr/bin/killall", &["-9", "ptpcamerad"])
    } else {
        ("gio", &["mount", "-s", "gphoto2"])
    };
    // Si no está, no la tenía él.
    let _ = Command::new(program).args(args).output();
}
fn open(d: &DeviceInfo) -> Result<Wire> {
    let number = d
        .interfaces()
        .find(|i| i.class() == STILL_IMAGE)
        .map(nusb::InterfaceInfo::interface_number)
        .ok_or_else(|| Error::new("La cámara no está en un modo que la app conozca"))?;
    let device = d.open().wait().map_err(broken)?;
    let mut tries = 0;
    let interface = loop {
        match device.claim_interface(number).wait() {
            Ok(i) => break i,
            Err(e) if e.kind() == ErrorKind::Busy && tries < TRIES => {
                // macOS lo vuelve a arrancar enseguida: hay que adelantarse.
                if cfg!(target_os = "macos") || tries == 0 {
                    release();
                }
                tries += 1;
                sleep(PAUSE);
            }
            Err(e) => return Err(broken(e)),
        }
    };
    let ends: Vec<(Direction, u8)> = interface
        .descriptor()
        .iter()
        .flat_map(|i| i.endpoints())
        .filter(|e| e.transfer_type() == TransferType::Bulk)
        .map(|e| (e.direction(), e.address()))
        .collect();
    let end = |way: Direction| {
        ends.iter()
            .find(|e| e.0 == way)
            .map(|e| e.1)
            .ok_or_else(|| Error::new("La cámara no está en un modo que la app conozca"))
    };
    let cable = Cable {
        to: interface.endpoint(end(Direction::Out)?).map_err(broken)?,
        from: interface.endpoint(end(Direction::In)?).map_err(broken)?,
    };
    Wire::open(Box::new(cable))
}

struct Cable {
    to: Endpoint<Bulk, Out>,
    from: Endpoint<Bulk, In>,
}
fn cut(e: TransferError) -> Error {
    match e {
        TransferError::Cancelled => {
            Error::new("La cámara ha dejado de responder. Apágala, enciéndela y vuelve a buscar")
        }
        e => Error::new(format!("Se ha perdido la conexión con la cámara ({e})")),
    }
}
impl Cable {
    fn push(&mut self, part: Vec<u8>) -> Result<()> {
        let done = self.to.transfer_blocking(part.into(), PATIENCE);
        if done.status == Err(TransferError::Stall) {
            let _ = self.to.clear_halt().wait();
        }
        done.status.map_err(cut)
    }
}
impl Pipe for Cable {
    fn send(&mut self, head: &[u8], data: &[u8]) -> Result<()> {
        let packet = self.to.max_packet_size().max(1);
        let total = head.len() + data.len();
        // Trozos de paquetes enteros: uno corto antes de tiempo se tomaría por el final.
        let (first, rest) = data.split_at(data.len().min(CHUNK - head.len()));
        self.push([head, first].concat())?;
        for part in rest.chunks(CHUNK) {
            self.push(part.to_vec())?;
        }
        if total.is_multiple_of(packet) {
            self.push(Vec::new())?;
        }
        Ok(())
    }
    fn receive(&mut self, most: usize) -> Result<Vec<u8>> {
        let packet = self.from.max_packet_size().max(1);
        let room = Buffer::new(most.max(1).next_multiple_of(packet));
        let done = self.from.transfer_blocking(room, PATIENCE);
        if done.status == Err(TransferError::Stall) {
            let _ = self.from.clear_halt().wait();
        }
        done.status.map_err(cut)?;
        let mut data = done.buffer.into_vec();
        data.truncate(done.actual_len);
        Ok(data)
    }
}
