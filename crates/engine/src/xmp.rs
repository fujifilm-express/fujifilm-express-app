//! El XMP que acompaña a un RAF: puntuación y palabras clave. Lo demás que contenga no se toca.
use crate::{
    error::{Result, err},
    util::write_atomic,
};
use regex::{Captures, Regex};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::LazyLock,
};

static RATING: LazyLock<Regex> =
    LazyLock::new(|| fixed(r#"(xmp:Rating(?:\s*=\s*["']|>)\s*)(-?\d+(?:\.\d+)?)"#));
/// Etiqueta de apertura completa: un atributo puede contener «>».
static DESCRIPTION: LazyLock<Regex> =
    LazyLock::new(|| fixed(r#"<rdf:Description\b(?:[^>"']|"[^"]*"|'[^']*')*>"#));
static SUBJECT: LazyLock<Regex> = LazyLock::new(|| {
    fixed(
        r"(?s)(<dc:subject\b[^>]*>\s*<rdf:(?:Bag|Seq)\b[^>]*>)(.*?)(\s*</rdf:(?:Bag|Seq)>\s*</dc:subject>)",
    )
});
/// Lightroom repite aquí las palabras clave, con su jerarquía.
static HIERARCHY: LazyLock<Regex> = LazyLock::new(|| {
    fixed(r"(?s)(<lr:hierarchicalSubject\b[^>]*>)(.*?)(</lr:hierarchicalSubject>)")
});
static ITEM: LazyLock<Regex> = LazyLock::new(|| fixed(r"(?s)\s*<rdf:li\b[^>]*>(.*?)</rdf:li>"));

const EMPTY: &str = "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>
<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">
 <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">
  <rdf:Description rdf:about=\"\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\"/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end=\"w\"?>
";

/// Las expresiones son literales de este fichero: un fallo solo puede ser de programación.
#[expect(clippy::expect_used)]
fn fixed(s: &str) -> Regex {
    Regex::new(s).expect("expresión fija")
}
fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
fn unescape(s: &str) -> String {
    s.trim()
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}
fn items(block: &str) -> Vec<String> {
    ITEM.captures_iter(block).map(|c| unescape(&c[1])).collect()
}
/// Los programas no distinguen «Playa» de «playa».
fn has(list: &[String], word: &str) -> bool {
    list.iter().any(|x| x.to_lowercase() == word.to_lowercase())
}

pub fn read_rating(file: &Path) -> Option<i64> {
    let text = fs::read_to_string(file).ok()?;
    RATING.captures(&text)?[2]
        .parse::<f64>()
        .ok()
        .map(|v| v as i64)
        .filter(|v| (-1..=5).contains(v))
}
pub fn read_keywords(file: &Path) -> Vec<String> {
    fs::read_to_string(file)
        .ok()
        .and_then(|t| SUBJECT.captures(&t).map(|c| items(&c[2])))
        .unwrap_or_default()
}

fn set_rating(old: &str, rating: i64) -> Result<String> {
    if RATING.is_match(old) {
        return Ok(RATING.replace(old, format!("${{1}}{rating}")).into_owned());
    }
    if !DESCRIPTION.is_match(old) {
        return err("el XMP que ya existe no tiene un formato reconocible");
    }
    let ns = if old.contains("xmlns:xmp=") {
        ""
    } else {
        " xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\""
    };
    Ok(DESCRIPTION
        .replace(old, |c: &Captures| {
            c[0].replacen(
                "<rdf:Description",
                &format!("<rdf:Description{ns} xmp:Rating=\"{rating}\""),
                1,
            )
        })
        .into_owned())
}
/// Añade y quita palabras clave. Devuelve también las que no estaban y ha tenido que añadir.
fn set_keywords(old: &str, add: &[String], remove: &[String]) -> Result<(String, Vec<String>)> {
    let drop = |block: &str| {
        ITEM.replace_all(block, |c: &Captures| {
            if has(remove, &unescape(&c[1])) {
                String::new()
            } else {
                c[0].to_owned()
            }
        })
        .into_owned()
    };
    let text = HIERARCHY.replace(old, |c: &Captures| {
        format!("{}{}{}", &c[1], drop(&c[2]), &c[3])
    });
    let li = |words: &[String]| -> String {
        words
            .iter()
            .map(|w| format!("\n     <rdf:li>{}</rdf:li>", escape(w)))
            .collect()
    };
    if let Some(c) = SUBJECT.captures(&text) {
        let kept = drop(&c[2]);
        let present = items(&kept);
        let new: Vec<String> = add.iter().filter(|w| !has(&present, w)).cloned().collect();
        let block = format!("{}{kept}{}{}", &c[1], li(&new), &c[3]);
        return Ok((text.replacen(&c[0], &block, 1), new));
    }
    if add.is_empty() {
        return Ok((text.into_owned(), Vec::new()));
    }
    let Some(open) = DESCRIPTION
        .find(&text)
        .filter(|_| !text.contains("dc:subject"))
    else {
        return err("el XMP que ya existe no tiene un formato reconocible");
    };
    let block = format!(
        "\n   <dc:subject xmlns:dc=\"http://purl.org/dc/elements/1.1/\">\n    <rdf:Bag>{}\n    </rdf:Bag>\n   </dc:subject>",
        li(add)
    );
    let (before, tag, after) = (&text[..open.start()], open.as_str(), &text[open.end()..]);
    let out = match tag.strip_suffix("/>") {
        Some(t) => format!("{before}{t}>{block}\n  </rdf:Description>{after}"),
        None => format!("{before}{tag}{block}{after}"),
    };
    Ok((out, add.to_vec()))
}

/// Crea el XMP o cambia solo esos datos si ya existe, dejando una copia *_original la primera vez.
/// Devuelve las palabras clave que ha añadido: las que ya estaban son del usuario y no se quitarán nunca.
pub fn write(
    file: &Path,
    rating: Option<i64>,
    add: &[String],
    remove: &[String],
) -> Result<Vec<String>> {
    let old = match fs::read_to_string(file) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let mut text = old.clone().unwrap_or_else(|| EMPTY.to_owned());
    if let Some(r) = rating {
        text = set_rating(&text, r)?;
    }
    let (text, added) = set_keywords(&text, add, remove)?;
    match old {
        None => fs::File::options()
            .write(true)
            .create_new(true)
            .open(file)?
            .write_all(text.as_bytes())?,
        Some(o) if o == text => {}
        Some(_) => {
            let backup = file.with_file_name(format!(
                "{}_original",
                file.file_name().unwrap_or_default().to_string_lossy()
            ));
            if !backup.exists() {
                fs::copy(file, backup)?;
            }
            write_atomic(file, text.as_bytes())?;
        }
    }
    Ok(added)
}
