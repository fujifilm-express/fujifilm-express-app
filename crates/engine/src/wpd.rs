//! Dispositivos portátiles de Windows (WPD): lo que usa el Explorador para enseñar una cámara o un móvil.
use crate::{
    camera::{Device, Object, ole_date},
    error::{Error, Result, err},
};
use std::io::Read;
use windows::{
    Win32::{
        Devices::PortableDevices::*,
        Foundation::{GENERIC_READ, PROPERTYKEY},
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                CoTaskMemFree, IStream, STGM_READ,
            },
            Variant::VT_DATE,
        },
    },
    core::{GUID, HSTRING, Interface, PWSTR},
};

const FUJIFILM: &str = "vid_04cb";

type Win<T> = windows::core::Result<T>;
fn lost(e: windows::core::Error) -> Error {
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

#[cfg(test)]
mod tests {
    /// En la CI no hay cámaras, y Windows Server puede no traer WPD: comprueba que se puede preguntar sin fallos.
    #[test]
    fn asking_without_a_camera_is_harmless() {
        for _ in 0..3 {
            let _ = super::list();
        }
        assert!(super::connect("otra cosa").is_err());
        assert!(super::connect(r"\\?\usb#vid_04cb&pid_0000#no-existe").is_err());
    }
}
