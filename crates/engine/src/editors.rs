//! Editores instalados y envío de fotos a ellos. Reciben la lista de archivos como argumentos, igual que al
//! soltarlos sobre su icono: ninguno de los dos documenta otra forma.
use crate::error::{Error, Result, err};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

pub struct Editor {
    pub id: &'static str,
    pub name: &'static str,
    pub exe: PathBuf,
}
/// Windows no admite órdenes de más de 32 767 caracteres.
const LIMIT: usize = 30_000;

/// Busca en las carpetas de programas (`%ProgramFiles%`).
pub fn find(programs: &Path) -> Vec<Editor> {
    let mut found = Vec::new();
    let lightroom = programs.join("Adobe/Adobe Lightroom Classic/Lightroom.exe");
    if lightroom.is_file() {
        found.push(Editor {
            id: "lightroom",
            name: "Lightroom Classic",
            exe: lightroom,
        });
    }
    // La carpeta interior lleva el número de versión en algunas instalaciones: gana la última.
    let mut versions: Vec<PathBuf> = fs::read_dir(programs.join("Capture One"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path().join("CaptureOne.exe"))
        .filter(|p| p.is_file())
        .collect();
    versions.sort();
    if let Some(exe) = versions.pop() {
        found.push(Editor {
            id: "captureone",
            name: "Capture One",
            exe,
        });
    }
    found
}
/// En macOS, las apps de `/Applications`. Capture One lleva a veces el año en el nombre: gana la última.
pub fn find_apps(applications: &Path) -> Vec<Editor> {
    let mut found = Vec::new();
    let lightroom = applications.join("Adobe Lightroom Classic/Adobe Lightroom Classic.app");
    if lightroom.is_dir() {
        found.push(Editor {
            id: "lightroom",
            name: "Lightroom Classic",
            exe: lightroom,
        });
    }
    let mut versions: Vec<PathBuf> = fs::read_dir(applications)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let name = p.file_name().unwrap_or_default().to_string_lossy();
            name.starts_with("Capture One") && name.ends_with(".app")
        })
        .collect();
    versions.sort();
    if let Some(exe) = versions.pop() {
        found.push(Editor {
            id: "captureone",
            name: "Capture One",
            exe,
        });
    }
    found
}
pub fn installed() -> Vec<Editor> {
    if cfg!(target_os = "macos") {
        return find_apps(Path::new("/Applications"));
    }
    std::env::var_os("ProgramFiles")
        .map(|p| find(Path::new(&p)))
        .unwrap_or_default()
}
pub fn get(id: &str) -> Result<Editor> {
    installed()
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| Error::new("No encuentro ese editor en este ordenador"))
}
/// Se comprueba antes de escribir nada.
pub fn check(files: &[PathBuf]) -> Result<()> {
    if files.is_empty() {
        return err("Elige alguna foto");
    }
    for f in files {
        f.metadata().map_err(|e| {
            Error::new(format!(
                "{}: {e}",
                f.file_name().unwrap_or_default().to_string_lossy()
            ))
        })?;
    }
    let length: usize = files
        .iter()
        .map(|f| f.to_string_lossy().encode_utf16().count() + 3)
        .sum();
    if length > LIMIT {
        return err("Son demasiadas fotos para enviarlas de una vez. Prueba con menos");
    }
    Ok(())
}
impl Editor {
    pub fn open(&self, files: &[PathBuf]) -> Result<()> {
        // Una app de macOS es una carpeta: la abre el sistema.
        let mut c = if self.exe.is_dir() {
            let mut c = Command::new("/usr/bin/open");
            c.arg("-a").arg(&self.exe);
            c
        } else {
            Command::new(&self.exe)
        };
        c.args(files)
            .spawn()
            .map_err(|e| Error::new(format!("No he podido abrir {}: {e}", self.name)))?;
        Ok(())
    }
}
