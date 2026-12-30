use crate::support::*;
use fuji_engine::{
    api::Request,
    develop::develop,
    library::{Library, convert_wsl_paths},
    rgb::Rgb,
    xmp,
};
use serde_json::{Value, json};
use std::fs;

#[test]
fn library_keeps_annotations_when_files_move() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    photo(&root.join("2026/a.jpg"), 1);
    photo(&root.join("b.jpg"), 2);
    let v = scan(&app, &root);
    let id = |v: &Value, n: &str| {
        v["photos"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == n)
            .map(|p| p["id"].as_str().unwrap().to_owned())
    };
    let (a, b) = (id(&v, "a").unwrap(), id(&v, "b").unwrap());
    assert_eq!(
        call(&app, "POST", "/api/rate", json!({ "id": b, "rating": 4 })).0,
        200
    );
    assert_eq!(
        call(&app, "POST", "/api/rate", json!({ "id": b, "rating": 9 })).0,
        400
    );
    let (_, album) = call(&app, "POST", "/api/albums", json!({ "name": "Playa" }));
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/albums/photos",
            json!({ "id": album["id"], "photos": [a, b], "add": true })
        )
        .1["changed"],
        2
    );
    assert_eq!(
        call(&app, "POST", "/api/albums", json!({ "name": "playa" })).0,
        400
    );
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/tags",
            json!({ "photos": [b], "tag": " Sol  y mar ", "add": true })
        )
        .0,
        200
    );
    fs::rename(root.join("b.jpg"), root.join("c.txt")).unwrap();
    assert!(id(&scan(&app, &root), "b").is_none());
    fs::rename(root.join("c.txt"), root.join("b.jpg")).unwrap();
    let v = scan(&app, &root);
    let p = v["photos"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == "b")
        .unwrap();
    assert_eq!(
        (
            &p["rating"],
            &p["tags"],
            p["albums"].as_array().unwrap().len()
        ),
        (&json!(4), &json!(["Sol y mar"]), 1)
    );
    let img = app.desktop_request(&Request {
        method: "GET".into(),
        path: format!("/img/thumb/{a}"),
        ..Default::default()
    });
    assert_eq!((img.status, &img.body[..2]), (200, &[0xff, 0xd8][..]));
}
#[test]
fn sidecar_keeps_other_data() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("a.xmp");
    xmp::write(&f, Some(3), &[], &[]).unwrap();
    assert_eq!(xmp::read_rating(&f), Some(3));
    fs::write(&f, r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="r"><rdf:Description rdf:about="" xmlns:crs="c" crs:Exposure="+1"/></rdf:RDF></x:xmpmeta>"#).unwrap();
    xmp::write(&f, Some(5), &[], &[]).unwrap();
    let t = fs::read_to_string(&f).unwrap();
    assert!(
        t.contains(r#"crs:Exposure="+1""#)
            && xmp::read_rating(&f) == Some(5)
            && d.path().join("a.xmp_original").exists()
    );
    xmp::write(&f, Some(-1), &[], &[]).unwrap();
    assert_eq!(xmp::read_rating(&f), Some(-1));
    fs::write(&f, "otra cosa").unwrap();
    assert!(xmp::write(&f, Some(2), &[], &[]).is_err());
    assert_eq!(fs::read_to_string(&f).unwrap(), "otra cosa");
}
#[test]
fn wsl_library_is_converted_without_losing_annotations() {
    let d = tempfile::tempdir().unwrap();
    let lib = Library::open(d.path()).unwrap();
    let db = lib.db();
    db.execute_batch("INSERT INTO photos (id, stem, file, raf, size, mtime, warnings, rating) VALUES ('viejo', '/mnt/c/Fotos/2026/A', '/mnt/c/Fotos/2026/A.RAF', '/mnt/c/Fotos/2026/A.RAF', 1, 1, '[]', 5);
      INSERT INTO albums (id, name) VALUES (1, 'x'); INSERT INTO album_photos VALUES (1, 'viejo'); INSERT INTO photo_tags VALUES ('viejo', 't'); INSERT INTO edits VALUES ('viejo', '{}');").unwrap();
    assert_eq!(convert_wsl_paths(&db).unwrap(), 1);
    let row: (String, String, i64) = db.query_row("SELECT stem, raf, rating FROM photos p JOIN album_photos a ON a.photo = p.id JOIN photo_tags t ON t.photo = p.id JOIN edits e ON e.photo = p.id", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
    assert_eq!(
        row,
        (r"C:\Fotos\2026\A".into(), r"C:\Fotos\2026\A.RAF".into(), 5)
    );
    assert_eq!(convert_wsl_paths(&db).unwrap(), 0);
}

#[test]
fn a_photo_moved_to_another_folder_keeps_its_data() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    let shot = |hour: u32| {
        raf(&quadrants(Some(&exif(
            &format!("2026:11:02 {hour}:00:00"),
            640,
            1,
            &classic_chrome(),
        ))))
    };
    put(&root.join("a/F1.RAF"), &shot(10));
    put(&root.join("b/F2.RAF"), &shot(11));
    let id = find(&scan(&app, &root), "F1").unwrap()["id"].clone();
    call(&app, "POST", "/api/rate", json!({ "id": id, "rating": 4 }));
    call(
        &app,
        "POST",
        "/api/tags",
        json!({ "photos": [id], "tag": "Playa", "add": true }),
    );
    fs::rename(root.join("a/F1.RAF"), root.join("b/F1.RAF")).unwrap();
    let v = scan(&app, &root);
    let p = find(&v, "F1").unwrap();
    assert_eq!(
        (&p["folder"], &p["rating"], &p["tags"]),
        (&json!("b"), &json!(4), &json!(["Playa"]))
    );
    // Otra foto con el mismo nombre en la ruta antigua no hereda nada.
    put(&root.join("a/F1.RAF"), &shot(12));
    let v = scan(&app, &root);
    let mut ratings: Vec<_> = v["photos"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| p["name"] == "F1")
        .map(|p| (p["folder"].as_str().unwrap(), p["rating"].as_i64().unwrap()))
        .collect();
    ratings.sort_unstable();
    assert_eq!(ratings, [("a", 0), ("b", 4)]);
}
#[test]
fn ratings_reach_the_sidecar_only_beside_a_raf() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    let jpeg = quadrants(None);
    put(&root.join("A.RAF"), &raf(&jpeg));
    put(&root.join("A.JPG"), &jpeg);
    put(&root.join("C.jpg"), &jpeg);
    put(&root.join("roto.RAF"), b"no es un RAF");
    let v = scan(&app, &root);
    assert_eq!(find(&v, "A").unwrap()["formats"], json!(["RAF", "JPG"]));
    assert_eq!(
        call(&app, "GET", "/api/status", json!(null)).1["errors"]
            .as_array()
            .unwrap()
            .len(),
        1,
        "avisa del dañado y sigue"
    );
    for n in ["A", "C"] {
        call(
            &app,
            "POST",
            "/api/rate",
            json!({ "id": find(&v, n).unwrap()["id"], "rating": 5 }),
        );
    }
    let export = || call(&app, "POST", "/api/export", json!({ "root": root })).1;
    assert_eq!(export(), json!({ "written": 1, "errors": [] }));
    assert_eq!(
        (
            xmp::read_rating(&root.join("A.xmp")),
            root.join("C.xmp").exists()
        ),
        (Some(5), false)
    );
    assert_eq!(export()["written"], 0, "ya está al día");
    assert_eq!(fs::read(root.join("A.RAF")).unwrap(), raf(&jpeg));
}
#[test]
fn smart_albums_accept_only_known_filters() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    put(&root.join("a.jpg"), &quadrants(None));
    let v = scan(&app, &root);
    let auto = call(
        &app,
        "POST",
        "/api/albums",
        json!({ "name": "Auto", "rule": { "rating": "4", "format": "RAF", "otra": "x", "warn": false } }),
    )
    .1["id"]
        .clone();
    let albums = scan(&app, &root)["albums"].clone();
    assert_eq!(albums[0]["rule"], json!({ "rating": "4", "format": "RAF" }));
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/albums/photos",
            json!({ "id": auto, "photos": [v["photos"][0]["id"]], "add": true })
        )
        .0,
        400
    );
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/albums",
            json!({ "name": "Vacío", "rule": {} })
        )
        .0,
        400
    );
}

#[test]
fn the_library_follows_the_new_name_of_the_app() {
    let d = tempfile::tempdir().unwrap();
    let (old, new) = (
        d.path().join("Fuji Companion"),
        d.path().join("Fujifilm Express"),
    );
    let folder = || fuji_engine::paths::data_folder(d.path());
    assert_eq!(folder(), new, "sin nada previo");
    assert!(!new.exists());
    put(&old.join("library.db"), b"antigua");
    put(&old.join("previews/a.jpg"), b"vista");
    std::fs::create_dir(&new).unwrap();
    put(&new.join("otra.txt"), b"x");
    assert_eq!(folder(), old, "si no se puede trasladar, se usa donde está");
    std::fs::remove_file(new.join("otra.txt")).unwrap();
    assert_eq!(folder(), new);
    assert_eq!(std::fs::read(new.join("library.db")).unwrap(), b"antigua");
    assert!(new.join("previews/a.jpg").exists() && !old.exists());
    put(&old.join("library.db"), b"de una copia vieja");
    assert_eq!(folder(), new, "la nueva manda");
    assert!(old.join("library.db").exists(), "y no se borra la otra");
}

#[test]
fn the_finished_jpeg_wins_over_the_one_inside_the_raf() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    let plain = |w: usize, h: usize, shade: u8| {
        let px = vec![shade; w * h * 3];
        Rgb { w, h, px }.jpeg(95, true, None).unwrap()
    };
    put(&root.join("A.RAF"), &raf(&plain(600, 400, 40)));
    put(&root.join("B.RAF"), &raf(&plain(600, 400, 40)));
    let v = scan(&app, &root);
    let (a, b) = (
        find(&v, "A").unwrap().clone(),
        find(&v, "B").unwrap().clone(),
    );
    let id = a["id"].as_str().unwrap().to_owned();
    let see = |id: &str| {
        let data = app.lib.preview(id, "full").unwrap().unwrap();
        let img = develop(&data, None, usize::MAX).unwrap();
        (img.w, img.px[0].abs_diff(200) < 4)
    };
    assert_eq!(see(&id), (600, false));
    // Aparece el JPEG acabado, más grande.
    put(&root.join("A.JPG"), &plain(900, 600, 200));
    let v = scan(&app, &root);
    let paired = find(&v, "A").unwrap().clone();
    assert_eq!(paired["formats"], json!(["RAF", "JPG"]));
    assert_ne!(
        paired["version"], a["version"],
        "la galería pide la imagen nueva"
    );
    assert_eq!(find(&v, "B").unwrap()["version"], b["version"]);
    assert_eq!(see(&id), (900, true));
    let out = d.path().join("salida");
    let (status, made) = call(
        &app,
        "POST",
        "/api/export-jpeg",
        json!({ "id": id, "dest": out }),
    );
    assert_eq!((status, &made["width"]), (200, &json!(900)), "{made}");
    // Lo que se manda al editor sigue siendo el RAF.
    assert!(app.lib.file(&id).unwrap().ends_with("A.RAF"));
    // Si cambia solo el JPEG, también se nota.
    put(&root.join("A.JPG"), &plain(1200, 800, 200));
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
    fs::File::options()
        .append(true)
        .open(root.join("A.JPG"))
        .unwrap()
        .set_modified(later)
        .unwrap();
    let v = scan(&app, &root);
    assert_ne!(find(&v, "A").unwrap()["version"], paired["version"]);
    // Y si desaparece antes de volver a leer la carpeta, queda el RAF.
    fs::remove_file(root.join("A.JPG")).unwrap();
    assert_eq!(see(&id), (600, false));
}
