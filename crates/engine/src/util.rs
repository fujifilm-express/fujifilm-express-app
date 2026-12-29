//! Piezas pequeñas que usan varios módulos.
use crate::error::Result;
use sha1::{Digest, Sha1};
use std::{
    fs,
    path::Path,
    sync::{Mutex, MutexGuard},
    time::UNIX_EPOCH,
};

/// Un fallo en otro hilo no debe dejar la app inservible: se sigue con los datos que haya.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
pub fn sha(s: &str, n: usize) -> String {
    hex(&Sha1::digest(s.as_bytes()))[..n].to_owned()
}
/// Escribe en un temporal y lo renombra, para no dejar nunca un fichero a medias.
pub fn write_atomic(target: &Path, data: &[u8]) -> Result<()> {
    let tmp = target.with_file_name(format!(
        "{}.tmp",
        target.file_name().unwrap_or_default().to_string_lossy()
    ));
    fs::write(&tmp, data)
        .and_then(|_| fs::rename(&tmp, target))
        .inspect_err(|_| {
            let _ = fs::remove_file(&tmp);
        })?;
    Ok(())
}
pub fn mtime_ms(m: &fs::Metadata) -> f64 {
    m.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0., |d| d.as_secs_f64() * 1000.)
}
