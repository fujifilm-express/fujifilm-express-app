//! Lo que Windows da hecho y en Linux y macOS se pide de otra forma: papelera, tarjetas conectadas, idioma y que el
//! equipo no se duerma.
#[cfg(not(target_os = "macos"))]
use crate::error::err;
use crate::error::{Error, Result};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

/// El idioma del sistema. Una app de macOS no recibe `LANG`.
pub fn spanish() -> bool {
    #[cfg(target_os = "macos")]
    if let Ok(out) = Command::new("/usr/bin/defaults")
        .args(["read", "-g", "AppleLanguages"])
        .output()
        && out.status.success()
    {
        return first_language(&String::from_utf8_lossy(&out.stdout)).starts_with("es");
    }
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .find(|v| !v.is_empty())
        .is_some_and(|l| l.starts_with("es"))
}
/// `defaults` contesta con una lista entre paréntesis, un idioma por línea.
#[cfg(any(target_os = "macos", test))]
fn first_language(list: &str) -> &str {
    list.lines()
        .map(|l| l.trim().trim_end_matches(',').trim_matches('"'))
        .find(|l| !l.is_empty() && *l != "(" && *l != ")")
        .unwrap_or("")
}

/// Un proceso del sistema que evita la suspensión y termina con la app aunque esta se cierre mal.
pub fn hold_awake() -> Option<Child> {
    let me = std::process::id().to_string();
    let mut c;
    if cfg!(target_os = "macos") {
        c = Command::new("/usr/bin/caffeinate");
        c.args(["-i", "-w", &me]);
    } else {
        c = Command::new("systemd-inhibit");
        c.args([
            "--what=idle:sleep",
            "--who=Fujifilm Express",
            "--why=Copia en marcha",
        ]);
        c.args(["tail", &format!("--pid={me}"), "-f", "/dev/null"]);
    }
    c.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}

/// Tarjetas y discos externos montados.
pub fn removable_drives() -> Vec<Value> {
    mounted()
        .into_iter()
        .map(|p| {
            let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
            json!({ "path": p.to_string_lossy(), "name": name, "size": fs4::total_space(&p).unwrap_or(0) })
        })
        .collect()
}
/// En `/Volumes` está también el disco del sistema, como enlace a la raíz.
#[cfg(target_os = "macos")]
fn mounted() -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> = fs::read_dir("/Volumes")
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.path())
        .collect();
    all.sort();
    all
}
#[cfg(not(target_os = "macos"))]
fn mounted() -> Vec<PathBuf> {
    external(&fs::read_to_string("/proc/self/mounts").unwrap_or_default())
}
/// Los escritorios de Linux montan lo que se conecta en `/media` o en `/run/media`.
#[cfg(any(not(target_os = "macos"), test))]
fn external(mounts: &str) -> Vec<PathBuf> {
    mounts
        .lines()
        .filter_map(|l| l.split(' ').nth(1))
        // Los espacios de las rutas vienen en octal.
        .map(|p| {
            p.replace("\\040", " ")
                .replace("\\011", "\t")
                .replace("\\134", "\\")
        })
        .filter(|p| p.starts_with("/media/") || p.starts_with("/run/media/"))
        .map(PathBuf::from)
        .collect()
}

const NO_TRASH: &str = "Ese disco no tiene papelera y se borrarían para siempre. Hazlo desde el gestor de archivos si es lo que quieres";

/// La papelera de macOS, a través del sistema: guarda de dónde venía cada archivo.
#[cfg(target_os = "macos")]
fn discard(file: &Path) -> Result<()> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|e| {
            // NSFeatureUnsupportedError: el volumen no tiene papelera.
            Error::new(if e.code() == 3328 {
                NO_TRASH.to_owned()
            } else {
                format!("No he podido borrarlas: {}", e.localizedDescription())
            })
        })
}

/// La papelera de Linux, según la norma de freedesktop.org: la del usuario si el archivo está en su mismo disco y, si no,
/// la que cada disco lleva en su raíz.
#[cfg(not(target_os = "macos"))]
fn discard(file: &Path) -> Result<()> {
    let home = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(".local/share")))
        .ok_or_else(|| Error::new(NO_TRASH))?;
    let _ = fs::create_dir_all(&home);
    discard_in(file, &home.join("Trash"))
}
#[cfg(not(target_os = "macos"))]
fn discard_in(file: &Path, own: &Path) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    let disk = |p: &Path| fs::symlink_metadata(p).map(|m| m.dev());
    let of = disk(file)?;
    if own.parent().and_then(|p| disk(p).ok()) == Some(of) {
        return put(file, file, own);
    }
    // La raíz del disco es la carpeta más alta que sigue en él.
    let top = file
        .ancestors()
        .skip(1)
        .take_while(|p| disk(p).is_ok_and(|d| d == of))
        .last()
        .ok_or_else(|| Error::new(NO_TRASH))?;
    let me = fs::metadata("/proc/self")?.uid();
    let shared = top.join(".Trash");
    // La compartida solo vale si es una carpeta de verdad y nadie puede borrar lo de otro.
    let bin = if fs::symlink_metadata(&shared).is_ok_and(|m| m.is_dir() && m.mode() & 0o1000 != 0) {
        shared.join(me.to_string())
    } else {
        top.join(format!(".Trash-{me}"))
    };
    put(file, file.strip_prefix(top).unwrap_or(file), &bin)
}
/// Primero la ficha que dice de dónde venía y después el archivo. Si algo falla, el archivo se queda en su sitio.
#[cfg(not(target_os = "macos"))]
fn put(file: &Path, origin: &Path, bin: &Path) -> Result<()> {
    use std::{io::Write, os::unix::fs::DirBuilderExt};
    let (files, info) = (bin.join("files"), bin.join("info"));
    for f in [&files, &info] {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(f)
            .map_err(|_| Error::new(NO_TRASH))?;
    }
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    for n in 1..10_000 {
        let name = if n == 1 {
            name.to_string()
        } else {
            format!("{n}.{name}")
        };
        let card = info.join(format!("{name}.trashinfo"));
        let mut made = match fs::File::create_new(&card) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return err(NO_TRASH),
        };
        let to = files.join(&name);
        let written = write!(
            made,
            "[Trash Info]\nPath={}\nDeletionDate={}\n",
            escaped(origin),
            chrono::Local::now().format("%Y-%m-%dT%H:%M:%S")
        );
        // Un archivo sin ficha también ocupa el nombre: no se pisa.
        if written.is_ok() && fs::symlink_metadata(&to).is_ok() {
            let _ = fs::remove_file(&card);
            continue;
        }
        if let Err(e) = written.and_then(|()| fs::rename(file, &to)) {
            let _ = fs::remove_file(&card);
            return err(format!("No he podido borrarlas: {e}"));
        }
        return Ok(());
    }
    err("La papelera está llena de archivos con ese nombre")
}
#[cfg(not(target_os = "macos"))]
fn escaped(p: &Path) -> String {
    use std::os::unix::ffi::OsStrExt;
    p.as_os_str()
        .as_bytes()
        .iter()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => {
                (*b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Manda archivos a la papelera y para en el primero que falle. Las pruebas ponen la suya en `FUJI_TRASH`.
pub fn recycle(files: &[PathBuf]) -> Result<()> {
    let test = std::env::var_os("FUJI_TRASH").map(PathBuf::from);
    for f in files {
        match &test {
            Some(bin) => fs::rename(f, bin.join(f.file_name().unwrap_or_default()))?,
            None => discard(f)?,
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_what_the_desktop_has_mounted() {
        let mounts = "/dev/sda1 / ext4 rw 0 0\n/dev/sdb1 /media/ana/X-T4\\040SD exfat rw 0 0\n/dev/sdc1 /run/media/ana/DISCO vfat rw 0 0\ntmpfs /run tmpfs rw 0 0\n";
        assert_eq!(
            external(mounts),
            [
                PathBuf::from("/media/ana/X-T4 SD"),
                "/run/media/ana/DISCO".into()
            ]
        );
    }
    #[test]
    fn reads_the_first_language_of_macos() {
        assert_eq!(
            first_language("(\n    \"es-ES\",\n    \"en-US\"\n)\n"),
            "es-ES"
        );
        assert_eq!(first_language("(\n)\n"), "");
    }
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn the_trash_keeps_where_each_file_was_and_never_replaces() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let (photos, bin) = (dir.path().join("Fotos de año"), dir.path().join("Trash"));
        fs::create_dir(&photos)?;
        let file = photos.join("DSCF1.JPG");
        for text in ["una", "otra"] {
            fs::write(&file, text)?;
            discard_in(&file, &bin)?;
            assert!(!file.exists());
        }
        assert_eq!(fs::read_to_string(bin.join("files/DSCF1.JPG"))?, "una");
        assert_eq!(fs::read_to_string(bin.join("files/2.DSCF1.JPG"))?, "otra");
        let card = fs::read_to_string(bin.join("info/2.DSCF1.JPG.trashinfo"))?;
        assert!(card.starts_with("[Trash Info]\nPath=/"), "{card}");
        assert!(
            card.contains("/Fotos%20de%20a%C3%B1o/DSCF1.JPG\nDeletionDate=20"),
            "{card}"
        );
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn a_file_stays_if_there_is_no_trash() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let (file, bin) = (dir.path().join("a.jpg"), dir.path().join("Trash"));
        fs::write(&file, "a")?;
        fs::write(&bin, "esto no es una carpeta")?;
        assert!(discard_in(&file, &bin).is_err());
        assert!(file.exists());
        Ok(())
    }
}
