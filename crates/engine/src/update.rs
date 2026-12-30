//! Actualización desde las Releases públicas del proyecto en GitHub.
//!
//! Solo se instala lo que el proyecto ha firmado: `SHA256SUMS.txt` debe llevar una firma de la clave de
//! `packaging/minisign.pub`, que va dentro del ejecutable, para esa versión exacta, y el instalador
//! descargado debe tener la huella que figura ahí. La petición solo lleva el nombre y la versión de la app.
use crate::{
    error::{Error, Result, err},
    util::hex,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

pub const CURRENT: &str = env!("CARGO_PKG_VERSION");
const REPO: &str = "fujifilm-express/fujifilm-express-app";
const KEY: &str = include_str!("../../../packaging/minisign.pub");
const MAX_TEXT: u64 = 4 << 20;
const MAX_SETUP: u64 = 200 << 20;

/// Solo x.y.z: las versiones preliminares no se ofrecen.
fn parse(v: &str) -> Option<[u32; 3]> {
    let mut parts = v.split('.').map(|p| {
        (p.bytes().all(|b| b.is_ascii_digit()))
            .then(|| p.parse().ok())
            .flatten()
    });
    let out = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(out)
}
pub fn is_newer(candidate: &str, current: &str) -> bool {
    let (base, preliminary) = current
        .split_once('-')
        .map_or((current, false), |(b, _)| (b, true));
    match (parse(candidate), parse(base)) {
        (Some(new), Some(now)) => new > now || (preliminary && new == now),
        _ => false,
    }
}
/// Versión publicada según la respuesta de GitHub.
pub fn latest(answer: &str) -> Option<String> {
    let r: Value = serde_json::from_str(answer).ok()?;
    if r["draft"] != false || r["prerelease"] != false {
        return None;
    }
    let version = r["tag_name"].as_str()?.strip_prefix('v')?;
    parse(version).map(|_| version.to_owned())
}
pub fn setup_name(version: &str) -> String {
    format!("fujifilm-express-{version}-windows-x64-setup.exe")
}
pub fn release_page(version: &str) -> String {
    format!("https://github.com/{REPO}/releases/tag/v{version}")
}

/// Huella del fichero, si la lista está firmada por `key` para esa versión.
pub fn signed_checksum(
    sums: &str,
    signature: &str,
    key: &str,
    version: &str,
    file: &str,
) -> Result<String> {
    let bad = |_| Error::new("La firma de la actualización no es válida. No se ha instalado nada");
    let key = minisign_verify::PublicKey::decode(key.trim()).map_err(bad)?;
    let signature = minisign_verify::Signature::decode(signature.trim()).map_err(bad)?;
    key.verify(sums.as_bytes(), &signature, false)
        .map_err(bad)?;
    // Las versiones hasta la 0.31.0 solo aceptan el nombre antiguo de la app, así que se sigue firmando con él.
    // El comentario impide hacer pasar una versión antigua, también firmada, por la nueva.
    if !["fuji-companion", "fujifilm-express"]
        .iter()
        .any(|app| signature.trusted_comment() == format!("{app} {version} SHA256SUMS.txt"))
    {
        return err("La firma es de otra versión. No se ha instalado nada");
    }
    sums.lines()
        .filter_map(|l| l.split_once(char::is_whitespace))
        .find(|(_, name)| name.trim_start().trim_start_matches('*') == file)
        .map(|(sum, _)| sum.to_ascii_lowercase())
        .ok_or_else(|| Error::new("El instalador no figura en la lista firmada"))
}

/// El curl de Windows (en System32, para no ejecutar otro que esté junto a la app). Solo https.
fn curl(url: &str, max: u64, seconds: u32, out: Option<&Path>) -> Result<Vec<u8>> {
    let program = match std::env::var_os("SystemRoot") {
        Some(root) if cfg!(windows) => Path::new(&root).join("System32").join("curl.exe"),
        _ => PathBuf::from("curl"),
    };
    let mut c = Command::new(program);
    c.args(["--disable", "--fail", "--silent", "--location"]);
    c.args(["--proto", "=https", "--proto-redir", "=https"]);
    c.args(["--max-time", &seconds.to_string()]);
    c.args(["--max-filesize", &max.to_string()]);
    c.args(["--user-agent", &format!("fujifilm-express/{CURRENT}")]);
    if let Some(f) = out {
        c.arg("--output").arg(f);
    }
    c.arg(url);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut c, 0x0800_0000); // sin ventana de consola
    let done = c
        .output()
        .map_err(|_| Error::new("No encuentro curl en este equipo"))?;
    if !done.status.success() {
        return err("No he podido conectar con GitHub. Inténtalo más tarde");
    }
    Ok(done.stdout)
}
fn text(url: &str) -> Result<String> {
    Ok(String::from_utf8_lossy(&curl(url, MAX_TEXT, 20, None)?).into_owned())
}

pub fn check() -> Result<Value> {
    let answer = text(&format!(
        "https://api.github.com/repos/{REPO}/releases/latest"
    ))?;
    let version = latest(&answer)
        .ok_or_else(|| Error::new("GitHub ha dado una respuesta que no entiendo"))?;
    Ok(json!({ "latest": version, "newer": is_newer(&version, CURRENT) }))
}
/// Descarga el instalador de una versión y lo da por bueno solo si está firmado.
pub fn download(version: &str, folder: &Path) -> Result<PathBuf> {
    if parse(version).is_none() {
        return err("Versión no válida");
    }
    let base = format!("https://github.com/{REPO}/releases/download/v{version}");
    let name = setup_name(version);
    let want = signed_checksum(
        &text(&format!("{base}/SHA256SUMS.txt"))?,
        &text(&format!("{base}/SHA256SUMS.txt.minisig"))?,
        KEY,
        version,
        &name,
    )?;
    // Se vacía antes: así no se acumulan instaladores antiguos.
    let _ = fs::remove_dir_all(folder);
    fs::create_dir_all(folder)?;
    let part = folder.join("descarga.part");
    curl(&format!("{base}/{name}"), MAX_SETUP, 600, Some(&part))?;
    if hex(&Sha256::digest(fs::read(&part)?)) != want {
        let _ = fs::remove_file(&part);
        return err("La descarga no coincide con la versión firmada. No se ha instalado nada");
    }
    let file = folder.join(name);
    fs::rename(&part, &file)?;
    Ok(file)
}

/// Carpeta donde el instalador puso esta copia; None si es la portable.
pub fn installed_in() -> Option<PathBuf> {
    let folder = std::env::current_exe().ok()?.parent()?.to_path_buf();
    (cfg!(windows) && folder.join("Desinstalar.exe").exists()).then_some(folder)
}
/// Arranca el instalador sin ventanas. Él espera a que la app se cierre y la vuelve a abrir.
#[cfg(windows)]
pub fn launch(setup: &Path, folder: &Path) -> Result<()> {
    use std::os::windows::process::CommandExt;
    // NSIS quiere /D al final y sin comillas, aunque la ruta lleve espacios.
    Command::new(setup)
        .raw_arg(format!("/S /ABRIR /D={}", folder.display()))
        .spawn()?;
    Ok(())
}
#[cfg(not(windows))]
pub fn launch(_: &Path, _: &Path) -> Result<()> {
    err("Solo se puede actualizar en Windows")
}
