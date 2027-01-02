use std::{fmt, io};

/// Error con un mensaje para el usuario y el código HTTP con que se devuelve.
#[derive(Debug, Clone)]
pub struct Error {
    pub status: u16,
    pub message: String,
}
pub type Result<T> = std::result::Result<T, Error>;

pub fn err<T>(message: impl Into<String>) -> Result<T> {
    Err(Error::new(message))
}
impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            status: 400,
            message: message.into(),
        }
    }
    pub fn status(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Error {}
impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        Self::new(reason(&e))
    }
}
/// Por qué ha fallado el disco, dicho para el usuario: el sistema lo dice en su idioma y con códigos.
pub fn reason(e: &io::Error) -> String {
    match e.kind() {
        io::ErrorKind::NotFound => {
            "No encuentro ese archivo o carpeta. Comprueba que su disco está conectado"
        }
        io::ErrorKind::PermissionDenied => "No tengo permiso para leer o escribir ahí",
        io::ErrorKind::ReadOnlyFilesystem => "Ese disco no permite escribir",
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => "No queda espacio en el disco",
        _ => return format!("Ha fallado el disco: {e}"),
    }
    .into()
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Self::new(format!("Error de la biblioteca: {e}"))
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::new("Datos no válidos")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_fallo_del_disco_se_entiende() {
        for kind in [
            io::ErrorKind::NotFound,
            io::ErrorKind::PermissionDenied,
            io::ErrorKind::StorageFull,
        ] {
            let e = Error::from(io::Error::new(kind, "os error"));
            assert!(!e.message.contains("os error"), "{e}");
        }
        // Lo que no se reconoce se cuenta tal cual: sirve para buscarlo.
        let e = Error::from(io::Error::other("raro"));
        assert_eq!(e.message, "Ha fallado el disco: raro");
    }
}
