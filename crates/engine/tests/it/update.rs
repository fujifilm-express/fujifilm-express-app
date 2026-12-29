use fuji_engine::update::{is_newer, latest, setup_name, signed_checksum};
use serde_json::json;

const SUMS: &str = include_str!("../fixtures/update/SHA256SUMS.txt");
const GOOD: &str = include_str!("../fixtures/update/good.minisig");
const KEY: &str = include_str!("../fixtures/update/test.pub");

#[test]
fn versions_compare_by_number() {
    for (new, old) in [
        ("0.10.0", "0.9.0"),
        ("1.0.0", "0.99.9"),
        ("0.4.0", "0.4.0-rc.1"),
    ] {
        assert!(is_newer(new, old), "{new} > {old}");
        assert!(!is_newer(old, new), "{old} < {new}");
    }
    for odd in [
        "",
        "latest",
        "1.2",
        "1.2.3.4",
        "1.2.x",
        "+1.2.3",
        "9.9.9-rc.1",
        "../9.9.9",
    ] {
        assert!(!is_newer(odd, "0.1.0"), "{odd}");
    }
    assert!(!is_newer("0.4.0", "0.4.0"));
}
#[test]
fn the_installer_has_the_new_name() {
    assert_eq!(
        setup_name("0.7.0"),
        "fujifilm-express-0.7.0-windows-x64-setup.exe"
    );
}
#[test]
fn only_published_versions_are_offered() {
    let answer = |tag: &str, draft: bool, pre: bool| {
        latest(&json!({ "tag_name": tag, "draft": draft, "prerelease": pre }).to_string())
    };
    assert_eq!(answer("v0.4.0", false, false).as_deref(), Some("0.4.0"));
    assert_eq!(answer("v0.4.0", true, false), None);
    assert_eq!(answer("v0.4.0", false, true), None);
    assert_eq!(answer("otra", false, false), None);
    assert_eq!(latest("<html>"), None);
}
#[test]
fn only_what_the_project_signed_for_that_version_is_trusted() {
    // La lista y las firmas de prueba son de cuando la app se llamaba Fuji Companion.
    let name = "fuji-companion-9.9.9-windows-x64-setup.exe";
    let check = |sums: &str, sig: &str, version: &str, file: &str| {
        signed_checksum(sums, sig, KEY, version, file).map_err(|e| e.message)
    };
    assert_eq!(check(SUMS, GOOD, "9.9.9", name).unwrap(), SUMS[..64]);
    let changed = format!(
        "{}{}",
        if SUMS.starts_with('0') { "1" } else { "0" },
        &SUMS[1..]
    );
    let other_key = include_str!("../fixtures/update/other-key.minisig");
    let other_version = include_str!("../fixtures/update/other-version.minisig");
    assert!(
        check(&changed, GOOD, "9.9.9", name).is_err(),
        "lista alterada"
    );
    assert!(check(SUMS, other_key, "9.9.9", name).is_err(), "otra clave");
    assert!(
        check(SUMS, other_version, "9.9.9", name).is_err(),
        "otra versión"
    );
    assert!(check(SUMS, GOOD, "9.9.8", name).is_err(), "versión antigua");
    assert!(check(SUMS, "", "9.9.9", name).is_err(), "sin firma");
    assert!(check(SUMS, GOOD, "9.9.9", "otro.exe").is_err(), "no figura");
}
/// Descarga de verdad la última versión publicada: `cargo test -- --ignored`.
#[test]
#[ignore = "usa la red"]
fn the_published_release_can_be_downloaded_and_verified() {
    let d = tempfile::tempdir().unwrap();
    let v = fuji_engine::update::check().unwrap();
    let file = fuji_engine::update::download(v["latest"].as_str().unwrap(), &d.path().join("u"));
    assert!(file.unwrap().metadata().unwrap().len() > 1_000_000);
}
