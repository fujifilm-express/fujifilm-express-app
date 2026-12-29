use crate::{
    error::{Result, err},
    util::write_atomic,
};
use regex::Regex;
use std::{
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::LazyLock,
};

static RATING: LazyLock<Regex> =
    LazyLock::new(|| fixed(r#"(xmp:Rating(?:\s*=\s*["']|>)\s*)(-?\d+(?:\.\d+)?)"#));
static DESCRIPTION: LazyLock<Regex> = LazyLock::new(|| fixed(r"<rdf:Description\b"));

/// Las expresiones son literales de este fichero: un fallo solo puede ser de programación.
#[expect(clippy::expect_used)]
fn fixed(s: &str) -> Regex {
    Regex::new(s).expect("expresión fija")
}

pub fn read_rating(file: &Path) -> Option<i64> {
    let text = fs::read_to_string(file).ok()?;
    RATING.captures(&text)?[2]
        .parse::<f64>()
        .ok()
        .map(|v| v as i64)
        .filter(|v| (-1..=5).contains(v))
}
/// Crea el sidecar, o cambia solo la puntuación si ya existe (deja una copia *_original la primera vez).
pub fn write_rating(file: &Path, rating: i64) -> Result<()> {
    let new = format!("<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>
<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">
 <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">
  <rdf:Description rdf:about=\"\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" xmp:Rating=\"{rating}\"/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end=\"w\"?>
");
    match fs::File::options().write(true).create_new(true).open(file) {
        Ok(mut f) => return Ok(f.write_all(new.as_bytes())?),
        Err(e) if e.kind() != ErrorKind::AlreadyExists => return Err(e.into()),
        Err(_) => {}
    }
    let old = fs::read_to_string(file)?;
    let text = if RATING.is_match(&old) {
        RATING.replace(&old, format!("${{1}}{rating}")).into_owned()
    } else if DESCRIPTION.is_match(&old) {
        let ns = if old.contains("xmlns:xmp=") {
            ""
        } else {
            " xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\""
        };
        DESCRIPTION
            .replace(
                &old,
                format!("<rdf:Description{ns} xmp:Rating=\"{rating}\""),
            )
            .into_owned()
    } else {
        return err("el XMP que ya existe no tiene un formato reconocible");
    };
    let backup = file.with_file_name(format!(
        "{}_original",
        file.file_name().unwrap_or_default().to_string_lossy()
    ));
    if !backup.exists() {
        fs::copy(file, backup)?;
    }
    write_atomic(file, text.as_bytes())
}
