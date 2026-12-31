use crate::error::{Error, Result, err};
use serde_json::Value;
#[cfg(windows)]
use serde_json::json;
use std::path::{Path, PathBuf};

/// Limpia una ruta escrita a mano. Fuera de Windows (desarrollo en WSL) traduce C:\… a /mnt/c/….
fn normalize(input: &str) -> PathBuf {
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

/// Windows escribe las rutas de red reales como `\\?\UNC\NAS\Fotos`. Si es corta, vale `\\NAS\Fotos`, que entienden todos los programas.
fn plain(p: PathBuf) -> PathBuf {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\UNC\")) {
        Some(rest) if rest.len() < 240 => PathBuf::from(format!(r"\\{rest}")),
        _ => p,
    }
}
/// La ruta real de algo que existe: sin enlaces ni letras de unidades de red.
pub fn real(p: &Path) -> std::io::Result<PathBuf> {
    dunce::canonicalize(p).map(plain)
}
/// Si dos rutas llevan al mismo archivo.
pub fn same(a: &Path, b: &Path) -> bool {
    matches!((real(a), real(b)), (Ok(a), Ok(b)) if lower(&a) == lower(&b))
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
    Ok(real(&p)?)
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

/// Cuántas cosas hay en la papelera del disco de un archivo.
#[cfg(windows)]
fn held(f: &Path) -> Result<i64> {
    use windows_sys::Win32::{
        Storage::FileSystem::GetDriveTypeW,
        UI::Shell::{SHQUERYRBINFO, SHQueryRecycleBinW},
    };
    let name = show(f);
    let drive: String = name.chars().take(3).collect();
    let none = || {
        Error::new(
            "Ese disco no tiene papelera y se borrarían para siempre. Hazlo desde el Explorador si es lo que quieres",
        )
    };
    if !drive.ends_with(":\\") {
        return Err(none());
    }
    let root = wide(&drive);
    let mut info = SHQUERYRBINFO {
        cbSize: size_of::<SHQUERYRBINFO>() as u32,
        i64Size: 0,
        i64NumItems: 0,
    };
    // SAFETY: `root` acaba en cero e `info` lleva su tamaño. 3 = DRIVE_FIXED.
    let ok = unsafe {
        GetDriveTypeW(root.as_ptr()) == 3 && SHQueryRecycleBinW(root.as_ptr(), &mut info) == 0
    };
    if ok {
        Ok(info.i64NumItems)
    } else {
        Err(none())
    }
}
/// Falla si alguno no puede ir a la papelera: en red y en las tarjetas no la hay.
#[cfg(windows)]
pub fn recyclable(files: &[PathBuf]) -> Result<()> {
    for (i, f) in files.iter().enumerate() {
        // Casi siempre están todos en el mismo disco: se pregunta una vez por cada uno.
        if i == 0 || show(f).get(..3) != show(&files[i - 1]).get(..3) {
            held(f)?;
        }
        if f.as_os_str().len() >= 260 {
            return err("La ruta es demasiado larga para la papelera de Windows");
        }
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn recyclable(_: &[PathBuf]) -> Result<()> {
    Ok(())
}

/// Manda archivos a la papelera. Si su disco no tiene, no los toca: borrarlos sería para siempre.
#[cfg(windows)]
pub fn recycle(files: &[PathBuf]) -> Result<()> {
    use windows_sys::Win32::UI::{
        Shell::{
            FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
            FOF_WANTNUKEWARNING, SHFILEOPSTRUCTW, SHFileOperationW,
        },
        WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
    };
    let Some(first) = files.first() else {
        return Ok(());
    };
    recyclable(files)?;
    let before = held(first)?;
    // Rutas separadas por un cero y otro más al final.
    let from: Vec<u16> = files
        .iter()
        .flat_map(|f| wide(&show(f)))
        .chain([0])
        .collect();
    // SAFETY: `from` vive hasta el final de la llamada y la ventana, si hay, es de este programa.
    let (code, aborted) = unsafe {
        let mut owner = GetForegroundWindow();
        let mut pid = 0;
        GetWindowThreadProcessId(owner, &mut pid);
        if pid != std::process::id() {
            owner = std::ptr::null_mut();
        }
        let mut op: SHFILEOPSTRUCTW = std::mem::zeroed();
        op.hwnd = owner;
        op.wFunc = FO_DELETE;
        op.pFrom = from.as_ptr();
        // Si no cupiera en la papelera, Windows pregunta antes de borrar para siempre.
        op.fFlags =
            (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI | FOF_WANTNUKEWARNING)
                as u16;
        let code = SHFileOperationW(&mut op);
        (code, op.fAnyOperationsAborted != 0)
    };
    if code != 0 || aborted {
        return err("Windows no ha podido borrarlas. Puede que otro programa las tenga abiertas");
    }
    if held(first)? <= before {
        return err("Windows las ha borrado sin pasar por la papelera. No sigo con las demás");
    }
    Ok(())
}
/// Fuera de Windows solo sirve para las pruebas, con una carpeta que haga de papelera.
#[cfg(not(windows))]
pub fn recycle(files: &[PathBuf]) -> Result<()> {
    let Some(bin) = std::env::var_os("FUJI_TRASH").map(PathBuf::from) else {
        return err("Borrar fotos solo funciona en Windows");
    };
    for f in files {
        std::fs::rename(f, bin.join(f.file_name().unwrap_or_default()))?;
    }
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
    let known = |x: &Path| real(x).unwrap_or_else(|_| x.into());
    let (p, r) = (known(p), known(root));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn network_paths_are_written_plainly() {
        let to = |p: &str| show(&plain(p.into()));
        assert_eq!(to(r"\\?\UNC\NAS\Fotos\2025"), r"\\NAS\Fotos\2025");
        assert_eq!(to(r"C:\Fotos"), r"C:\Fotos");
        let long = format!(r"\\?\UNC\NAS\{}", "a".repeat(300));
        assert_eq!(to(&long), long);
    }
}
