//! Dispositivos portátiles de Windows (WPD): lo que usa el Explorador para enseñar una cámara o un móvil.
use std::cell::OnceCell;

use crate::{
    camera::{Device, Object, ole_date},
    error::{Error, Result, err},
    presets::Link,
};
use std::io::Read;
use windows::{
    Win32::{
        Devices::PortableDevices::*,
        Foundation::{E_ACCESSDENIED, GENERIC_READ, GENERIC_WRITE, PROPERTYKEY},
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                CoTaskMemFree, IStream, STGM_READ, StructuredStorage::PROPVARIANT,
            },
            Variant::VT_DATE,
        },
    },
    core::{GUID, HSTRING, Interface, PWSTR},
};

/// Un RAF y su JPEG viajan por trozos.
const CHUNK: usize = 1 << 20;
const FUJIFILM: &str = "vid_04cb";

type Win<T> = windows::core::Result<T>;
fn lost(e: windows::core::Error) -> Error {
    if e.code() == E_ACCESSDENIED {
        return Error::new(
            "La cámara enseña las fotos, pero no deja copiarlas. Ponla en modo USB CARD READER, apágala y vuelve a encenderla",
        );
    }
    Error::new(format!(
        "No puedo leer la cámara. Comprueba que está encendida y en modo USB CARD READER ({})",
        e.message()
    ))
}

/// COM se inicia una vez por hilo; que ya lo estuviera no es un error.
fn create<T: Interface>(class: &GUID) -> Win<T> {
    thread_local!(static COM: () = {
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    });
    COM.with(|_| unsafe { CoCreateInstance(class, None, CLSCTX_INPROC_SERVER) })
}
/// Copia un texto que ha reservado Windows y lo libera.
fn take(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    unsafe {
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as _));
        s
    }
}

pub fn list() -> Result<Vec<(String, String)>> {
    let ids = || -> Win<Vec<(String, String)>> {
        let m: IPortableDeviceManager = create(&PortableDeviceManager)?;
        let mut n = 0;
        unsafe {
            m.RefreshDeviceList()?;
            m.GetDevices(std::ptr::null_mut(), &mut n)?;
        }
        if n == 0 {
            return Ok(Vec::new());
        }
        let mut raw = vec![PWSTR::null(); n as usize];
        unsafe { m.GetDevices(raw.as_mut_ptr(), &mut n)? };
        let ids: Vec<String> = raw.into_iter().map(take).collect();
        Ok(ids
            .into_iter()
            .filter(|id| id.to_lowercase().contains(FUJIFILM))
            .map(|id| {
                let (mut name, mut n) = ([0u16; 128], 128);
                let ok = unsafe {
                    m.GetDeviceFriendlyName(&HSTRING::from(&id), PWSTR(name.as_mut_ptr()), &mut n)
                };
                let text = name.split(|c| *c == 0).next().unwrap_or(&[]);
                let text = String::from_utf16_lossy(text);
                let known = ok.is_ok() && !text.is_empty();
                (
                    if known {
                        text
                    } else {
                        "Cámara Fujifilm".into()
                    },
                    id,
                )
            })
            .collect())
    };
    ids().map_err(lost)
}

struct Camera {
    content: IPortableDeviceContent,
    properties: IPortableDeviceProperties,
    resources: IPortableDeviceResources,
    keys: IPortableDeviceKeyCollection,
    _device: IPortableDevice,
    id: String,
    /// Aparte y solo para `start`; `None` dentro si no se ha podido abrir.
    direct: OnceCell<Option<Ptp>>,
}
pub fn connect(id: &str) -> Result<Box<dyn Device>> {
    if !id.to_lowercase().contains(FUJIFILM) {
        return err("No es una cámara Fujifilm");
    }
    let open = || -> Win<Camera> {
        let device: IPortableDevice = create(&PortableDeviceFTM)?;
        let client: IPortableDeviceValues = create(&PortableDeviceValues)?;
        let keys: IPortableDeviceKeyCollection = create(&PortableDeviceKeyCollection)?;
        unsafe {
            client.SetStringValue(&WPD_CLIENT_NAME, &HSTRING::from("Fujifilm Express"))?;
            client.SetUnsignedIntegerValue(&WPD_CLIENT_DESIRED_ACCESS, GENERIC_READ.0)?;
            device.Open(&HSTRING::from(id), &client)?;
            for k in [
                &WPD_OBJECT_CONTENT_TYPE,
                &WPD_OBJECT_ORIGINAL_FILE_NAME,
                &WPD_OBJECT_NAME,
                &WPD_OBJECT_SIZE,
                &WPD_OBJECT_DATE_AUTHORED,
                &WPD_OBJECT_DATE_CREATED,
                &WPD_OBJECT_DATE_MODIFIED,
            ] {
                keys.Add(k)?;
            }
            let content = device.Content()?;
            Ok(Camera {
                properties: content.Properties()?,
                resources: content.Transfer()?,
                content,
                keys,
                _device: device,
                id: id.to_owned(),
                direct: OnceCell::new(),
            })
        }
    };
    Ok(Box::new(open().map_err(lost)?))
}

impl Camera {
    fn children(&self, parent: &str) -> Win<Vec<String>> {
        let mut out = Vec::new();
        unsafe {
            let all = self.content.EnumObjects(0, &HSTRING::from(parent), None)?;
            loop {
                let (mut ids, mut n) = ([PWSTR::null(); 64], 0);
                let more = all.Next(&mut ids, &mut n);
                more.ok()?;
                out.extend(ids.into_iter().take(n as usize).map(take));
                // S_FALSE: han venido menos de los pedidos, no hay más.
                if n == 0 || more.0 != 0 {
                    return Ok(out);
                }
            }
        }
    }
    fn describe(&self, id: &str) -> Win<(bool, Object)> {
        unsafe {
            let v = self.properties.GetValues(&HSTRING::from(id), &self.keys)?;
            let text = |k: &PROPERTYKEY| v.GetStringValue(k).map(take).ok();
            let date = |k: &PROPERTYKEY| {
                let p = v.GetValue(k).ok()?;
                let inner = &p.Anonymous.Anonymous;
                (inner.vt == VT_DATE)
                    .then(|| ole_date(inner.Anonymous.date))
                    .flatten()
            };
            let kind = v.GetGuidValue(&WPD_OBJECT_CONTENT_TYPE).unwrap_or_default();
            let folder =
                kind == WPD_CONTENT_TYPE_FOLDER || kind == WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT;
            let object = Object {
                id: id.into(),
                name: text(&WPD_OBJECT_ORIGINAL_FILE_NAME)
                    .filter(|n| !n.is_empty())
                    .or_else(|| text(&WPD_OBJECT_NAME))
                    .unwrap_or_default(),
                folder: String::new(),
                size: v
                    .GetUnsignedLargeIntegerValue(&WPD_OBJECT_SIZE)
                    .unwrap_or(0),
                date: date(&WPD_OBJECT_DATE_AUTHORED)
                    .or_else(|| date(&WPD_OBJECT_DATE_CREATED))
                    .or_else(|| date(&WPD_OBJECT_DATE_MODIFIED)),
            };
            Ok((folder, object))
        }
    }
}
impl Device for Camera {
    fn objects(&self, seen: &mut dyn FnMut() -> bool) -> Result<Vec<Object>> {
        let (mut out, mut pending) = (Vec::new(), vec![("DEVICE".to_owned(), String::new())]);
        while let Some((parent, folder)) = pending.pop() {
            for id in self.children(&parent).map_err(lost)? {
                let (is_folder, mut o) = self.describe(&id).map_err(lost)?;
                if is_folder {
                    pending.push((o.id, o.name));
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
        let (mut size, mut stream) = (0, None);
        unsafe {
            self.resources.GetStream(
                &HSTRING::from(id),
                &WPD_RESOURCE_DEFAULT,
                STGM_READ.0,
                &mut size,
                &mut stream,
            )
        }
        .map_err(lost)?;
        match stream {
            Some(s) => Ok(Box::new(Stream(s))),
            None => err("La cámara no ha enviado la foto"),
        }
    }
    /// Con la orden de leer un trozo, que la cámara completa: no es una lectura cortada, que la bloquearía.
    fn start(&self, id: &str, bytes: u32) -> Result<Option<Vec<u8>>> {
        // Windows llama «o1A2B» al archivo que la cámara conoce por ese número.
        let Some(handle) = id
            .strip_prefix('o')
            .and_then(|h| u32::from_str_radix(h, 16).ok())
        else {
            return Ok(None);
        };
        // Si no conoce la orden, las fotos se leen como siempre; un cable suelto se verá en la siguiente lectura.
        let Some(direct) = self.direct.get_or_init(|| direct(&self.id).ok()) else {
            return Ok(None);
        };
        let answer = direct.exchange(GET_PART, &[handle, 0, bytes], None);
        Ok(match answer {
            Ok((DONE, data)) if !data.is_empty() => Some(data),
            _ => None,
        })
    }
}
struct Stream(IStream);
impl Read for Stream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut n = 0;
        let size = u32::try_from(buf.len()).unwrap_or(u32::MAX);
        unsafe { self.0.Read(buf.as_mut_ptr().cast(), size, Some(&mut n)) }
            .ok()
            .map_err(std::io::Error::other)?;
        Ok(n as usize)
    }
}

/// GetPartialObject y la respuesta «hecho» del protocolo PTP.
const GET_PART: u16 = 0x101B;
const DONE: u16 = 0x2001;
/// Órdenes PTP directas, a través de las extensiones MTP de Windows. Con `link` las usan solo `presets.rs` y `darkroom.rs`:
/// es lo único de la app que abre la cámara para escribir. La importación, con `start`, solo pide el principio de las fotos.
struct Ptp(IPortableDevice);
// `PortableDeviceFTM` se puede usar desde cualquier hilo multihebra, y `create` inicia así cada hilo antes de cada orden.
unsafe impl Send for Ptp {}
pub fn link() -> Result<Option<Box<dyn Link>>> {
    let Some((_, id)) = list()?.into_iter().next() else {
        return Ok(None);
    };
    Ok(Some(Box::new(direct(&id).map_err(cut)?)))
}
/// Windows no deja enviar órdenes, tampoco las que solo leen, sin permiso para escribir.
fn direct(id: &str) -> Win<Ptp> {
    let device: IPortableDevice = create(&PortableDeviceFTM)?;
    let client: IPortableDeviceValues = create(&PortableDeviceValues)?;
    unsafe {
        client.SetStringValue(&WPD_CLIENT_NAME, &HSTRING::from("Fujifilm Express"))?;
        let access = GENERIC_READ.0 | GENERIC_WRITE.0;
        client.SetUnsignedIntegerValue(&WPD_CLIENT_DESIRED_ACCESS, access)?;
        device.Open(&HSTRING::from(id), &client)?;
    }
    Ok(Ptp(device))
}
fn cut(e: windows::core::Error) -> Error {
    Error::new(format!(
        "Se ha perdido la conexión con la cámara ({})",
        e.message()
    ))
}
impl Ptp {
    fn send(
        &self,
        command: &PROPERTYKEY,
        fill: impl FnOnce(&IPortableDeviceValues) -> Win<()>,
    ) -> Win<IPortableDeviceValues> {
        let v: IPortableDeviceValues = create(&PortableDeviceValues)?;
        unsafe {
            v.SetGuidValue(&WPD_PROPERTY_COMMON_COMMAND_CATEGORY, &command.fmtid)?;
            v.SetUnsignedIntegerValue(&WPD_PROPERTY_COMMON_COMMAND_ID, command.pid)?;
            fill(&v)?;
            let out = self.0.SendCommand(0, &v)?;
            // Que Windows acepte la llamada no significa que el controlador la haya completado.
            out.GetErrorValue(&WPD_PROPERTY_COMMON_HRESULT)?.ok()?;
            Ok(out)
        }
    }
    fn exchange(&self, op: u16, params: &[u32], data: Option<&[u8]>) -> Win<(u16, Vec<u8>)> {
        let list: IPortableDevicePropVariantCollection =
            create(&PortableDevicePropVariantCollection)?;
        for p in params {
            unsafe { list.Add(&PROPVARIANT::from(*p))? };
        }
        let start = match data {
            Some(_) => &WPD_COMMAND_MTP_EXT_EXECUTE_COMMAND_WITH_DATA_TO_WRITE,
            None => &WPD_COMMAND_MTP_EXT_EXECUTE_COMMAND_WITH_DATA_TO_READ,
        };
        let begun = self.send(start, |v| unsafe {
            v.SetUnsignedIntegerValue(&WPD_PROPERTY_MTP_EXT_OPERATION_CODE, op.into())?;
            v.SetIPortableDevicePropVariantCollectionValue(
                &WPD_PROPERTY_MTP_EXT_OPERATION_PARAMS,
                &list,
            )?;
            if let Some(d) = data {
                v.SetUnsignedLargeIntegerValue(
                    &WPD_PROPERTY_MTP_EXT_TRANSFER_TOTAL_DATA_SIZE,
                    d.len() as u64,
                )?;
            }
            Ok(())
        })?;
        let context = HSTRING::from(
            unsafe { begun.GetStringValue(&WPD_PROPERTY_MTP_EXT_TRANSFER_CONTEXT) }.map(take)?,
        );
        let moved = match data {
            Some(d) => d
                .chunks(CHUNK)
                .try_for_each(|part| self.upload(&context, part))
                .map(|()| Vec::new()),
            None => {
                let k = &WPD_PROPERTY_MTP_EXT_TRANSFER_TOTAL_DATA_SIZE;
                let size = unsafe {
                    begun
                        .GetUnsignedLargeIntegerValue(k)
                        .or_else(|_| begun.GetUnsignedIntegerValue(k).map(u64::from))
                };
                self.download(&context, size.unwrap_or(0))
            }
        };
        // Se cierra siempre, aunque los datos hayan fallado: si no, la cámara se queda esperando.
        let end = self.send(&WPD_COMMAND_MTP_EXT_END_DATA_TRANSFER, |v| unsafe {
            v.SetStringValue(&WPD_PROPERTY_MTP_EXT_TRANSFER_CONTEXT, &context)
        });
        let data = moved?;
        let answer = unsafe { end?.GetUnsignedIntegerValue(&WPD_PROPERTY_MTP_EXT_RESPONSE_CODE)? };
        Ok((answer as u16, data))
    }
    fn upload(&self, context: &HSTRING, data: &[u8]) -> Win<()> {
        self.send(&WPD_COMMAND_MTP_EXT_WRITE_DATA, |v| unsafe {
            v.SetStringValue(&WPD_PROPERTY_MTP_EXT_TRANSFER_CONTEXT, context)?;
            v.SetUnsignedIntegerValue(
                &WPD_PROPERTY_MTP_EXT_TRANSFER_NUM_BYTES_TO_WRITE,
                data.len() as u32,
            )?;
            v.SetBufferValue(&WPD_PROPERTY_MTP_EXT_TRANSFER_DATA, data)
        })
        .map(|_| ())
    }
    fn download(&self, context: &HSTRING, size: u64) -> Win<Vec<u8>> {
        // Lo más grande que se pide es un JPEG entero.
        let size = size.min(256 << 20) as usize;
        let mut out = Vec::new();
        while out.len() < size {
            let room = vec![0; (size - out.len()).min(CHUNK)];
            let got = self.send(&WPD_COMMAND_MTP_EXT_READ_DATA, |v| unsafe {
                v.SetStringValue(&WPD_PROPERTY_MTP_EXT_TRANSFER_CONTEXT, context)?;
                v.SetUnsignedIntegerValue(
                    &WPD_PROPERTY_MTP_EXT_TRANSFER_NUM_BYTES_TO_READ,
                    room.len() as u32,
                )?;
                v.SetBufferValue(&WPD_PROPERTY_MTP_EXT_TRANSFER_DATA, &room)
            })?;
            let (mut p, mut n) = (std::ptr::null_mut(), 0);
            unsafe {
                let read =
                    got.GetUnsignedIntegerValue(&WPD_PROPERTY_MTP_EXT_TRANSFER_NUM_BYTES_READ)?;
                got.GetBufferValue(&WPD_PROPERTY_MTP_EXT_TRANSFER_DATA, &mut p, &mut n)?;
                if !p.is_null() {
                    out.extend_from_slice(std::slice::from_raw_parts(p, n.min(read) as usize));
                    CoTaskMemFree(Some(p as _));
                }
                if p.is_null() || n.min(read) == 0 {
                    break;
                }
            }
        }
        Ok(out)
    }
}
impl Link for Ptp {
    fn command(&mut self, op: u16, params: &[u32], data: Option<&[u8]>) -> Result<(u16, Vec<u8>)> {
        self.exchange(op, params, data).map_err(cut)
    }
}

#[cfg(test)]
mod tests {
    /// En la CI no hay cámaras, y Windows Server puede no traer WPD: comprueba que se puede preguntar sin fallos.
    #[test]
    fn asking_without_a_camera_is_harmless() {
        for _ in 0..3 {
            let _ = super::list();
        }
        assert!(super::list().is_err() || matches!(super::link(), Ok(None)));
        assert!(super::connect("otra cosa").is_err());
        assert!(super::connect(r"\\?\usb#vid_04cb&pid_0000#no-existe").is_err());
    }
}
