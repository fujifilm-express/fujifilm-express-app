use crate::error::{Error, Result, err};
use serde_json::Value;
#[cfg(windows)]
use serde_json::json;
use std::path::{Path, PathBuf};

/// Limpia una ruta escrita a mano. Fuera de Windows (desarrollo en WSL) traduce C:\… a /mnt/c/….
pub fn normalize(input: &str) -> PathBuf {
    let clean = input.trim().trim_matches('"');
    if cfg!(windows) {
        // «E:» a secas es la carpeta actual de esa unidad, no su raíz.
        let fixed = clean.replace('/', "\\");
        return PathBuf::from(if fixed.len() == 2 && fixed.ends_with(':') {
            fixed + "\\"
        } else {
            fixed
        });
    }
    let b = clean.as_bytes();
    if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
        return Path::new("/mnt")
            .join((b[0] as char).to_ascii_lowercase().to_string())
            .join(
                clean[2..]
                    .trim_start_matches(['\\', '/'])
                    .replace('\\', "/"),
            );
    }
    PathBuf::from(clean)
}
/// Quita la barra final para que las rutas se puedan comparar.
pub fn root(input: &str) -> PathBuf {
    normalize(input).components().collect()
}
/// Si el sistema está en español. Fuera de la ventana no se conoce el idioma elegido en la app.
#[cfg(windows)]
pub fn spanish() -> bool {
    // SAFETY: no recibe nada y devuelve un número.
    let id = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
    id & 0x3ff == 0x0a
}
#[cfg(not(windows))]
pub fn spanish() -> bool {
    std::env::var("LANG").is_ok_and(|l| l.starts_with("es"))
}
pub fn show(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

pub fn require_folder(input: &str, label: &str) -> Result<PathBuf> {
    if input.trim().is_empty() {
        return err(format!("Indica {label}"));
    }
    let p = normalize(input);
    if !p.is_absolute() {
        return err(format!("Escribe la ruta completa de {label}"));
    }
    let m = p.metadata().map_err(|e| {
        Error::new(if e.kind() == std::io::ErrorKind::NotFound {
            format!("No encuentro {label}: {input}")
        } else {
            format!("No puedo leer {label}: {e}")
        })
    })?;
    if !m.is_dir() {
        return err(format!("No es una carpeta: {input}"));
    }
    Ok(dunce::canonicalize(p)?)
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

/// Mientras vive, el equipo no se suspende solo. La pantalla sí se puede apagar. Vale para el hilo que lo crea.
pub struct Awake(std::marker::PhantomData<*const ()>);
impl Awake {
    pub fn hold() -> Self {
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Power::{
                ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
            };
            // SAFETY: solo recibe opciones y afecta a este hilo.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
        }
        Self(std::marker::PhantomData)
    }
}
impl Drop for Awake {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Power::{ES_CONTINUOUS, SetThreadExecutionState};
            // SAFETY: deshace lo anterior en el mismo hilo.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        }
    }
}

/// Unidades extraíbles conectadas.
#[cfg(windows)]
pub fn removable_drives() -> Vec<Value> {
    use windows_sys::Win32::Storage::FileSystem::{
        GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
    };
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8).filter(|i| mask & (1 << i) != 0).filter_map(|i| {
        let root = format!("{}:\\", (b'A' + i) as char);
        let w = wide(&root);
        let mut name = [0u16; 261];
        // 2 = DRIVE_REMOVABLE. Un lector sin tarjeta también lo es, pero no tiene volumen.
        let ok = unsafe { GetDriveTypeW(w.as_ptr()) == 2 && GetVolumeInformationW(w.as_ptr(), name.as_mut_ptr(), 261, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), 0) != 0 };
        if !ok { return None; }
        let name = String::from_utf16_lossy(name.split(|c| *c == 0).next().unwrap_or(&[]));
        Some(json!({ "path": root, "name": if name.is_empty() { "Sin nombre" } else { &name }, "size": fs4::total_space(&root).unwrap_or(0) }))
    }).collect()
}
#[cfg(not(windows))]
pub fn removable_drives() -> Vec<Value> {
    Vec::new()
}

/// Da a la ventana el icono grande del ejecutable, guardado con el número `id`. Sin él, la barra de tareas enseña el que Windows
/// tenga guardado, que tras una actualización puede ser el anterior.
#[cfg(windows)]
pub fn taskbar_icon(window: isize, id: u16) {
    use windows_sys::Win32::{
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::{
            GetSystemMetrics, ICON_BIG, IMAGE_ICON, LR_SHARED, LoadImageW, SM_CXICON, SM_CYICON,
            SendMessageW, WM_SETICON,
        },
    };
    unsafe {
        let icon = LoadImageW(
            GetModuleHandleW(std::ptr::null()),
            id as usize as *const u16,
            IMAGE_ICON,
            GetSystemMetrics(SM_CXICON),
            GetSystemMetrics(SM_CYICON),
            LR_SHARED,
        );
        if !icon.is_null() {
            SendMessageW(window as _, WM_SETICON, ICON_BIG as usize, icon as isize);
        }
    }
}

/// Abre un fichero con el programa que el sistema le tiene asignado, o arranca un ejecutable.
#[cfg(windows)]
pub fn open(file: &Path) -> Result<()> {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    file.metadata()?;
    let (verb, f) = (wide("open"), wide(&show(file)));
    let r = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            f.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    } as isize;
    if r > 32 {
        Ok(())
    } else {
        err(
            "Windows no ha podido abrirlo. Comprueba qué programa tiene asignado ese tipo de fichero",
        )
    }
}
#[cfg(not(windows))]
pub fn open(file: &Path) -> Result<()> {
    file.metadata()?;
    std::process::Command::new(if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    })
    .arg(file)
    .spawn()
    .map_err(|_| Error::new("No he podido abrirlo"))?;
    Ok(())
}

/// En Windows las rutas no distinguen mayúsculas.
pub fn lower(p: &Path) -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(show(p).to_lowercase())
    } else {
        p.into()
    }
}

/// Si `p` está dentro de `root`, su ruta escrita a partir de `root`. Compara las carpetas reales: en Windows una
/// misma ruta se puede escribir con otras mayúsculas o con nombres cortos.
pub fn within(p: &Path, root: &Path) -> Option<PathBuf> {
    let real = |x: &Path| dunce::canonicalize(x).unwrap_or_else(|_| x.into());
    let (p, r) = (real(p), real(root));
    lower(&p).starts_with(lower(&r)).then(|| {
        root.components()
            .chain(p.components().skip(r.components().count()))
            .collect()
    })
}

/// Carpeta de la biblioteca. Hasta la 0.6 la app se llamaba Fuji Companion: la primera vez se le cambia el nombre.
/// Si no se puede, porque algo la tiene abierta, se sigue usando la antigua y se intenta en el próximo arranque.
pub fn data_folder(base: &Path) -> PathBuf {
    let (new, old) = (base.join("Fujifilm Express"), base.join("Fuji Companion"));
    let library = |p: &Path| p.join("library.db").exists();
    if library(&new) || !library(&old) {
        return new;
    }
    // Vacía no estorba; con algo dentro, `remove_dir` falla y no se pierde nada.
    let _ = std::fs::remove_dir(&new);
    // Tras actualizar, el instalador aún puede estar cerrándose, y está dentro de esa carpeta.
    for wait in [0, 200, 500, 1000, 1500] {
        std::thread::sleep(std::time::Duration::from_millis(wait));
        if std::fs::rename(&old, &new).is_ok() {
            return new;
        }
    }
    old
}
