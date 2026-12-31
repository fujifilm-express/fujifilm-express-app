//! El puente con Lightroom y Capture One: palabras clave, envío y carpeta de fotos editadas.
use crate::support::*;
use fuji_engine::{editors, xmp};
use serde_json::json;
use std::{fs, path::Path};

fn words(w: &[&str]) -> Vec<String> {
    w.iter().map(|s| (*s).to_owned()).collect()
}
/// Cambia la fecha del archivo: la app espera a que un editor termine de escribir.
fn finished(file: &Path) {
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
    fs::File::options()
        .write(true)
        .open(file)
        .unwrap()
        .set_modified(old)
        .unwrap();
}

#[test]
fn keywords_respect_what_the_editor_wrote() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("a.xmp");
    let added = xmp::write(&f, None, &words(&["Sol & mar", "Verano"]), &[]).unwrap();
    assert_eq!(added, words(&["Sol & mar", "Verano"]));
    assert_eq!(
        (xmp::read_keywords(&f), xmp::read_rating(&f)),
        (added, None)
    );
    // Como lo guarda Lightroom: con sus ajustes, su jerarquía y un «>» dentro de un atributo.
    fs::write(&f, r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="r"><rdf:Description rdf:about="" xmlns:dc="d" crs:Name="a > b" xmp:Rating="2">
   <dc:subject>
    <rdf:Bag>
     <rdf:li>boda</rdf:li>
     <rdf:li>Verano</rdf:li>
    </rdf:Bag>
   </dc:subject>
   <lr:hierarchicalSubject><rdf:Bag><rdf:li>gente|boda</rdf:li><rdf:li>Verano</rdf:li></rdf:Bag></lr:hierarchicalSubject>
  </rdf:Description></rdf:RDF></x:xmpmeta>"#).unwrap();
    let added = xmp::write(
        &f,
        Some(4),
        &words(&["Boda", "Invierno"]),
        &words(&["Verano"]),
    )
    .unwrap();
    assert_eq!(added, words(&["Invierno"]), "«boda» ya estaba");
    assert_eq!(xmp::read_keywords(&f), words(&["boda", "Invierno"]));
    let t = fs::read_to_string(&f).unwrap();
    assert!(t.contains(r#"crs:Name="a > b""#) && t.contains("gente|boda") && !t.contains("Verano"));
    assert_eq!(xmp::read_rating(&f), Some(4));
    // Etiqueta sin cerrar y sin palabras clave: se añaden dentro.
    fs::write(&f, r#"<rdf:Description a="1>2"><otro/></rdf:Description>"#).unwrap();
    xmp::write(&f, None, &words(&["x"]), &[]).unwrap();
    let t = fs::read_to_string(&f).unwrap();
    assert!(
        t.starts_with(r#"<rdf:Description a="1>2">"#) && t.ends_with("<otro/></rdf:Description>")
    );
    assert_eq!(xmp::read_keywords(&f), words(&["x"]));
}

#[test]
fn tags_and_recipe_reach_the_sidecar_and_can_be_removed() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    let jpeg = quadrants(Some(&exif(
        "2026:11:28 10:00:00",
        640,
        1,
        &classic_chrome(),
    )));
    for n in ["A", "B"] {
        put(&root.join(format!("{n}.RAF")), &raf(&jpeg));
    }
    let v = scan(&app, &root);
    let a = find(&v, "A").unwrap();
    assert_eq!(a["pending"], false, "la receta sola no cuenta como cambio");
    let id = a["id"].clone();
    let recipe = v["recipes"][0].clone();
    call(
        &app,
        "POST",
        "/api/recipe",
        json!({ "signature": recipe["signature"], "name": "Verano, suave" }),
    );
    let tag = |add: bool| {
        call(
            &app,
            "POST",
            "/api/tags",
            json!({ "photos": [id], "tag": "Playa", "add": add }),
        )
    };
    let export = || call(&app, "POST", "/api/export", json!({ "root": root })).1;
    tag(true);
    assert_eq!(find(&scan(&app, &root), "A").unwrap()["pending"], true);
    assert_eq!(export(), json!({ "written": 1, "errors": [] }));
    assert_eq!(
        xmp::read_keywords(&root.join("A.xmp")),
        words(&["Playa", "Verano suave"])
    );
    assert_eq!(find(&scan(&app, &root), "A").unwrap()["pending"], false);
    assert_eq!(export()["written"], 0);
    // Una palabra puesta en el editor se queda; la que puso la app se va con la etiqueta.
    xmp::write(&root.join("A.xmp"), None, &words(&["del editor"]), &[]).unwrap();
    tag(false);
    assert_eq!(export()["written"], 1);
    assert_eq!(
        xmp::read_keywords(&root.join("A.xmp")),
        words(&["Verano suave", "del editor"])
    );
    assert!(!root.join("B.xmp").exists());
    assert_eq!(fs::read(root.join("A.RAF")).unwrap(), raf(&jpeg));
}

#[test]
fn finds_installed_editors_and_checks_before_sending() {
    let d = tempfile::tempdir().unwrap();
    assert!(editors::find(d.path()).is_empty());
    for f in [
        "Adobe/Adobe Lightroom Classic/Otro.exe",
        "Capture One/Capture One 22/CaptureOne.exe",
        "Capture One/Capture One 23/CaptureOne.exe",
    ] {
        put(&d.path().join(f), b"x");
    }
    let found = editors::find(d.path());
    assert_eq!(
        found.iter().map(|e| e.id).collect::<Vec<_>>(),
        ["captureone"],
        "la carpeta de Lightroom sin el programa no cuenta"
    );
    assert!(
        found[0]
            .exe
            .starts_with(d.path().join("Capture One/Capture One 23"))
    );
    let f = d.path().join("a.raf");
    assert!(editors::check(&[]).is_err());
    assert!(
        editors::check(std::slice::from_ref(&f)).is_err(),
        "no existe"
    );
    put(&f, b"x");
    assert!(editors::check(std::slice::from_ref(&f)).is_ok());
    assert!(editors::check(&vec![f; 30_000]).is_err(), "demasiadas");
}

#[test]
fn edited_photos_join_the_gallery_with_the_recipe_of_their_original() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("editadas"));
    let taken = "2026:11:28 10:00:00";
    let full = exif(taken, 640, 1, &classic_chrome());
    put(&root.join("DSCF1.RAF"), &raf(&quadrants(Some(&full))));
    fs::create_dir_all(&out).unwrap();
    let set = |p: &Path| call(&app, "POST", "/api/edited", json!({ "path": p }));
    let check = || call(&app, "POST", "/api/edited/check", json!({})).1;
    assert_eq!(check()["changed"], false, "sin carpeta no hace nada");
    scan(&app, &root);
    assert_eq!(set(d.path()).0, 400, "contiene la colección");
    assert_eq!(set(&d.path().join("no")).0, 400);
    assert_eq!(set(&out).0, 200);
    // El editor ha quitado los datos de Fuji, pero no la fecha.
    let done = out.join("DSCF1-Editar.jpg");
    put(&done, &quadrants(Some(&exif(taken, 640, 1, &vec![]))));
    assert_eq!(check()["changed"], false, "aún se está escribiendo");
    finished(&done);
    assert_eq!(check()["changed"], true);
    assert_eq!(check()["changed"], false);
    let list = || {
        let q = root
            .to_str()
            .unwrap()
            .replace('\\', "%5C")
            .replace(':', "%3A");
        call(&app, "GET", &format!("/api/photos?root={q}"), json!(null)).1
    };
    let v = list();
    let (e, o) = (
        find(&v, "DSCF1-Editar").unwrap(),
        find(&v, "DSCF1").unwrap(),
    );
    assert_eq!((&e["edited"], &o["edited"]), (&json!(true), &json!(false)));
    assert!(o["recipe"].is_string());
    assert_eq!(e["recipe"], o["recipe"]);
    assert_eq!((&e["kind"], &e["of"]), (&json!("edited"), &o["id"]));
    assert_eq!((&o["kind"], &o["of"]), (&json!(null), &json!(null)));
    // Al volver a leer la colección siguen ahí; si la carpeta desaparece, no se pierde lo anotado.
    call(
        &app,
        "POST",
        "/api/rate",
        json!({ "id": e["id"], "rating": 5 }),
    );
    assert_eq!(
        find(&scan(&app, &root), "DSCF1-Editar").unwrap()["rating"],
        5
    );
    fs::rename(&out, d.path().join("otra")).unwrap();
    assert_eq!(call(&app, "POST", "/api/edited/check", json!({})).0, 400);
    assert!(find(&list(), "DSCF1-Editar").is_some());
    assert_eq!(set(Path::new("")).0, 200);
    assert!(find(&list(), "DSCF1-Editar").is_none());
}

#[test]
fn an_edited_folder_inside_the_collection_does_not_repeat_photos() {
    let (d, app) = setup();
    let root = d.path().join("Fotos");
    photo(&root.join("a.jpg"), 1);
    photo(&root.join("Editadas/b.jpg"), 2);
    // Otra forma de escribir la misma carpeta.
    #[cfg(windows)]
    let other = d.path().join("FOTOS");
    #[cfg(unix)]
    let other = {
        let link = d.path().join("enlace");
        std::os::unix::fs::symlink(&root, &link).unwrap();
        link
    };
    scan(&app, &other);
    let set = |p: &Path| call(&app, "POST", "/api/edited", json!({ "path": p })).0;
    assert_eq!(set(&root), 400, "es la propia colección");
    assert_eq!(set(&root.join("Editadas")), 200);
    finished(&root.join("a.jpg"));
    photo(&root.join("Editadas/c.jpg"), 3);
    finished(&root.join("Editadas/c.jpg"));
    let changed = call(&app, "POST", "/api/edited/check", json!({})).1;
    assert_eq!(changed["changed"], true);
    let v = scan(&app, &other);
    let mut seen: Vec<_> = v["photos"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["name"].as_str().unwrap(), p["edited"] == true))
        .collect();
    seen.sort();
    assert_eq!(seen, [("a", false), ("b", true), ("c", true)]);
}

#[test]
fn capture_one_exports_are_suggested_next_to_the_collection() {
    let (d, app) = setup();
    let (root, exports) = (
        d.path().join("Originals"),
        d.path().join("Capture One/Exports"),
    );
    photo(&root.join("DSCF1.JPG"), 1);
    scan(&app, &root);
    let suggest = || call(&app, "GET", "/api/edited/suggest", json!(null)).1["path"].clone();
    assert_eq!(suggest(), json!(null));
    photo(&exports.join("DSCF1.jpg"), 2);
    let path = suggest();
    assert_eq!(
        call(&app, "POST", "/api/edited", json!({ "path": path })).0,
        200
    );
    let (code, e) = call(&app, "POST", "/api/edited", json!({ "path": d.path() }));
    assert_eq!(code, 400);
    assert!(e["error"].as_str().unwrap().contains("toda tu colección"));
}

#[test]
fn an_edited_photo_finds_its_original_by_time_and_name() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("editadas"));
    let at = |name: &str, taken: &str| {
        put(
            name.as_ref(),
            &quadrants(Some(&exif(taken, 640, 1, &vec![]))),
        );
    };
    let (one, two) = ("2026:11:28 10:00:00", "2026:11:28 10:00:09");
    let path = |p: &Path, n: &str| p.join(n).to_str().unwrap().to_owned();
    at(&path(&root, "DSCF1.jpg"), one);
    at(&path(&root, "DSCF12.jpg"), one);
    at(&path(&out, "DSCF1 1.jpg"), one);
    at(&path(&out, "DSCF12-2.jpg"), one);
    at(&path(&out, "DSCF123.jpg"), one);
    at(&path(&out, "DSCF1-tarde.jpg"), two);
    scan(&app, &root);
    call(&app, "POST", "/api/edited", json!({ "path": out }));
    let v = scan(&app, &root);
    let id = |n: &str| find(&v, n).unwrap()["id"].clone();
    let of = |n: &str| find(&v, n).unwrap()["of"].clone();
    assert_eq!(of("DSCF1 1"), id("DSCF1"));
    assert_eq!(of("DSCF12-2"), id("DSCF12"));
    assert_eq!(of("DSCF123"), json!(null), "es otro número");
    assert_eq!(of("DSCF1-tarde"), json!(null), "es otra hora");
}

#[test]
fn developed_photos_stay_beside_their_original() {
    let (d, app) = setup();
    let (root, other, out) = (
        d.path().join("fotos"),
        d.path().join("otras"),
        d.path().join("exportadas"),
    );
    let full = exif("2026:11:28 10:00:00", 640, 1, &classic_chrome());
    put(&root.join("DSCF1.RAF"), &raf(&quadrants(Some(&full))));
    photo(&other.join("x.jpg"), 1);
    let id = find(&scan(&app, &root), "DSCF1").unwrap()["id"].clone();
    let file = out.join("DSCF1_Velvia.jpg");
    put(&file, &quadrants(Some(&full)));
    let new = app.lib.adopt(&file, id.as_str().unwrap()).unwrap();
    let v = scan(&app, &root);
    let p = find(&v, "DSCF1_Velvia").unwrap();
    assert_eq!((&p["id"], &p["of"]), (&json!(new), &id));
    assert_eq!(
        (&p["kind"], &p["edited"]),
        (&json!("developed"), &json!(true))
    );
    call(&app, "POST", "/api/rate", json!({ "id": new, "rating": 4 }));
    // Solo sale con su colección.
    assert!(find(&scan(&app, &other), "DSCF1_Velvia").is_none());
    // Si la carpeta de lo exportado es también la del editor, no se repite.
    call(&app, "POST", "/api/edited", json!({ "path": out }));
    let v = scan(&app, &root);
    assert_eq!(v["photos"].as_array().unwrap().len(), 2);
    assert_eq!(find(&v, "DSCF1_Velvia").unwrap()["kind"], "developed");
    call(&app, "POST", "/api/edited", json!({ "path": "" }));
    // Con el disco desconectado se oculta, y al volver conserva sus estrellas.
    let away = d.path().join("fuera");
    fs::rename(&out, &away).unwrap();
    assert!(find(&scan(&app, &root), "DSCF1_Velvia").is_none());
    fs::rename(&away, &out).unwrap();
    assert_eq!(
        find(&scan(&app, &root), "DSCF1_Velvia").unwrap()["rating"],
        4
    );
    // Sin el original sigue en la biblioteca.
    fs::remove_file(root.join("DSCF1.RAF")).unwrap();
    let v = scan(&app, &root);
    assert_eq!(find(&v, "DSCF1_Velvia").unwrap()["of"], json!(null));
}

/// Al revelar un RAF en el menú de la cámara, el JPEG sale con el número siguiente y la hora del original.
#[test]
fn a_jpeg_developed_in_the_camera_menu_joins_its_raf() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    let shot = |s: u32, recipe: bool| {
        let data = if recipe { classic_chrome() } else { vec![] };
        quadrants(Some(&exif(
            &format!("2026:12:17 21:33:0{s}"),
            640,
            1,
            &data,
        )))
    };
    put(&root.join("DSCF1.RAF"), &raf(&shot(1, true)));
    put(&root.join("DSCF2.JPG"), &shot(1, true)); // el revelado
    put(&root.join("DSCF3.RAF"), &raf(&shot(2, true)));
    put(&root.join("DSCF3.JPG"), &shot(2, true)); // una pareja
    put(&root.join("DSCF4.JPG"), &shot(2, true)); // sin RAF suelto a esa hora
    put(&root.join("DSCF5.RAF"), &raf(&shot(3, true)));
    put(&root.join("DSCF6.RAF"), &raf(&shot(3, true)));
    put(&root.join("DSCF7.JPG"), &shot(3, true)); // de dos RAF posibles
    put(&root.join("DSCF8.RAF"), &raf(&shot(4, true)));
    put(&root.join("DSCF9.JPG"), &shot(4, false)); // no lo hizo la cámara
    let v = scan(&app, &root);
    let (raw, jpg) = (find(&v, "DSCF1").unwrap(), find(&v, "DSCF2").unwrap());
    assert_eq!(
        (&jpg["kind"], &jpg["of"], &jpg["edited"]),
        (&json!("developed"), &raw["id"], &json!(true))
    );
    assert!(jpg["recipe"].is_string());
    for n in [1, 3, 4, 5, 6, 7, 8, 9] {
        let p = find(&v, &format!("DSCF{n}")).unwrap();
        assert_eq!(
            (&p["kind"], &p["of"]),
            (&json!(null), &json!(null)),
            "DSCF{n}"
        );
    }
}

#[test]
fn finds_the_editors_of_a_mac() {
    let d = tempfile::tempdir().unwrap();
    assert!(editors::find_apps(d.path()).is_empty());
    for f in [
        "Adobe Lightroom Classic/Adobe Lightroom Classic.app",
        "Capture One 22.app",
        "Capture One 23.app",
        "Capture One Notas",
    ] {
        fs::create_dir_all(d.path().join(f)).unwrap();
    }
    let found = editors::find_apps(d.path());
    let seen: Vec<_> = found.iter().map(|e| (e.id, e.exe.clone())).collect();
    assert_eq!(
        seen,
        [
            (
                "lightroom",
                d.path()
                    .join("Adobe Lightroom Classic/Adobe Lightroom Classic.app")
            ),
            ("captureone", d.path().join("Capture One 23.app"))
        ]
    );
}
