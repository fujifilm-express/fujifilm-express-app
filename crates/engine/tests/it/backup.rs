use crate::support::*;
use fuji_engine::{
    api::App,
    library::{Library, backup::surplus},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, path::Path, sync::Arc};

fn copies(folder: &Path) -> Vec<String> {
    let mut all: Vec<String> = fs::read_dir(folder)
        .map(|d| {
            d.flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    all.sort();
    all
}
fn stars(app: &Arc<App>, root: &Path) -> Value {
    scan(app, root)["photos"][0]["rating"].clone()
}
fn rate(app: &Arc<App>, id: &Value, rating: i64) {
    let b = json!({ "id": id, "rating": rating });
    assert_eq!(call(app, "POST", "/api/rate", b).0, 200);
}
fn execute(app: &Arc<App>, sql: &str) {
    app.lib.db().execute_batch(sql).unwrap();
}

#[test]
fn keeps_the_last_ones_and_one_per_month() {
    let mut all: Vec<String> = Vec::new();
    for month in 1..=12 {
        for day in 1..=20 {
            all.push(format!("library-2026-{month:02}-{day:02}-100000.db"));
        }
    }
    for month in 1..=12 {
        all.push(format!("library-2025-{month:02}-05-100000.db"));
    }
    all.sort_by(|a, b| b.cmp(a));
    let gone = surplus(&all);
    let kept: Vec<_> = all.iter().filter(|n| !gone.contains(n)).collect();
    // Las 14 últimas de diciembre y la última de los once meses anteriores.
    assert_eq!(kept.len(), 14 + 11);
    assert_eq!(kept[14], "library-2026-11-20-100000.db");
    assert_eq!(kept[24], "library-2026-01-20-100000.db");
    assert!(surplus(&all[..14]).is_empty());
}
#[test]
fn one_copy_a_day_and_another_for_a_new_version() {
    let d = tempfile::tempdir().unwrap();
    let folder = d.path().join("backups");
    drop(Library::open(d.path()).unwrap());
    assert!(copies(&folder).is_empty()); // recién creada no hay nada que copiar
    drop(Library::open(d.path()).unwrap());
    drop(Library::open(d.path()).unwrap());
    assert_eq!(copies(&folder).len(), 1);
    let lib = Library::open(d.path()).unwrap();
    lib.set_setting("app", "0.1.0").unwrap();
    drop(lib);
    drop(Library::open(d.path()).unwrap());
    assert_eq!(copies(&folder).len(), 2);
}
#[test]
fn going_back_recovers_the_library_but_not_forgotten_phones() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    photo(&root.join("a.jpg"), 1);
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    rate(&app, &id, 4);
    execute(
        &app,
        "INSERT INTO devices (token, name, created, seen) VALUES ('viejo', 'iPhone', 1, 1)",
    );
    let (status, made) = call(&app, "POST", "/api/backups", json!({}));
    assert_eq!(status, 200);
    rate(&app, &id, 1);
    execute(
        &app,
        "DELETE FROM devices; INSERT INTO imports VALUES ('foto', '2026-12-01', 'hoy')",
    );
    let go = |name: &Value| {
        call(
            &app,
            "POST",
            "/api/backups/restore",
            json!({ "name": name }),
        )
    };
    assert_eq!(go(&made["name"]).0, 200);
    assert_eq!(stars(&app, &root), 4);
    let count = |t: &str| -> i64 {
        app.lib
            .db()
            .query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get(0))
            .unwrap()
    };
    assert_eq!((count("devices"), count("imports")), (0, 1));
    let said = |k: &str| call(&app, "GET", "/api/backups/status", Value::Null).1[k].clone();
    assert!(said("notice").as_str().unwrap().contains("Has vuelto"));
    assert_eq!(said("notice"), Value::Null);
    // Lo de antes también quedó guardado: se puede deshacer.
    let list = call(&app, "GET", "/api/backups", Value::Null).1["list"].clone();
    assert_eq!(list.as_array().unwrap().len(), 2);
    assert_eq!(
        (&list[0]["stars"], &list[0]["photos"]),
        (&json!(1), &json!(1))
    );
    assert_eq!(go(&list[0]["name"]).0, 200);
    assert_eq!(stars(&app, &root), 1);
    // Ni otras rutas ni copias dañadas.
    assert_eq!(go(&json!("../library.db")).0, 400);
    let bad = "library-2020-01-01-000000.db";
    fs::write(d.path().join("datos/backups").join(bad), "nada").unwrap();
    assert_eq!(go(&json!(bad)).0, 400);
    assert_eq!(stars(&app, &root), 1);
}
#[test]
fn the_other_folder_gets_the_copies_and_only_loses_ours() {
    let (d, app) = setup();
    let other = d.path().join("otro disco");
    fs::create_dir_all(&other).unwrap();
    fs::write(other.join("library-mia.db"), "no tocar").unwrap();
    for day in 1..=20 {
        fs::write(
            other.join(format!("library-2020-01-{day:02}-000000.db")),
            "x",
        )
        .unwrap();
    }
    let set = |p: &Path| call(&app, "POST", "/api/backups/folder", json!({ "path": p }));
    assert_eq!(set(&d.path().join("datos/backups")).0, 400);
    assert_eq!(set(&d.path().join("no existe")).0, 400);
    let (status, v) = set(&other);
    assert_eq!((status, v["folder"].is_string()), (200, true));
    // La copia nueva y trece de las que había.
    assert_eq!(copies(&other).len(), 14 + 1);
    assert_eq!(fs::read(other.join("library-mia.db")).unwrap(), b"no tocar");
    // Si el disco no está, la copia de casa se hace igual y se avisa.
    fs::rename(&other, d.path().join("desconectado")).unwrap();
    let before = copies(&d.path().join("datos/backups")).len();
    let (status, e) = call(&app, "POST", "/api/backups", json!({}));
    assert_eq!(status, 400);
    assert!(e["error"].as_str().unwrap().contains("no está disponible"));
    assert_eq!(copies(&d.path().join("datos/backups")).len(), before + 1);
    let told = call(&app, "GET", "/api/backups/status", Value::Null).1;
    assert!(told["problem"].is_string());
}
#[test]
fn a_damaged_library_goes_back_to_the_last_good_copy() {
    let d = tempfile::tempdir().unwrap();
    let lib = Library::open(d.path()).unwrap();
    lib.set_setting("prueba", "sí").unwrap();
    lib.backup_now().unwrap();
    drop(lib);
    let file = d.path().join("library.db");
    fs::write(&file, vec![7u8; 9000]).unwrap();
    let lib = Library::open(d.path()).unwrap();
    assert_eq!(lib.setting("prueba").unwrap().as_deref(), Some("sí"));
    let notice = lib.backup_status()["notice"].as_str().unwrap().to_owned();
    assert!(notice.contains("dañada"));
    let aside = copies(d.path())
        .into_iter()
        .find(|n| n.starts_with("library-damaged-"))
        .unwrap();
    assert_eq!(fs::read(d.path().join(aside)).unwrap(), vec![7u8; 9000]);
    drop(lib);
    // Sin ninguna copia, el error de siempre y el archivo sin tocar.
    fs::remove_dir_all(d.path().join("backups")).unwrap();
    fs::write(&file, vec![7u8; 9000]).unwrap();
    for end in ["-wal", "-shm"] {
        let _ = fs::remove_file(d.path().join(format!("library.db{end}")));
    }
    assert!(Library::open(d.path()).is_err());
    assert_eq!(fs::read(&file).unwrap(), vec![7u8; 9000]);
}
#[test]
fn an_older_copy_is_brought_up_to_date() {
    let (d, app) = setup();
    let (_, made) = call(&app, "POST", "/api/backups", json!({}));
    let name = made["name"].as_str().unwrap();
    let old = Connection::open(d.path().join("datos/backups").join(name)).unwrap();
    old.execute_batch("ALTER TABLE photos DROP COLUMN missing; DROP TABLE keywords;")
        .unwrap();
    drop(old);
    let b = json!({ "name": name });
    assert_eq!(call(&app, "POST", "/api/backups/restore", b).0, 200);
    execute(
        &app,
        "SELECT missing FROM photos; SELECT wanted FROM keywords;",
    );
}
