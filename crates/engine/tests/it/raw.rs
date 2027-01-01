//! Partir del RAF. Un RAF de verdad no cabe en el repositorio: aquí se prueba lo que pasa si falta o no se puede leer.
use crate::support::*;
use serde_json::{Value, json};
use std::fs;

#[test]
fn sin_el_raf_se_ve_el_jpeg_pero_no_se_exporta_como_si_nada() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    fs::create_dir_all(&out).unwrap();
    photo(&root.join("A.JPG"), 3);
    photo(&root.join("B.JPG"), 9);
    let v = scan(&app, &root);
    let id = |n: &str| find(&v, n).unwrap()["id"].as_str().unwrap().to_owned();
    let (a, b) = (id("A"), id("B"));
    let post = |path: &str, body: Value| call(&app, "POST", path, body);
    let plain = app.lib.preview(&a, "large").unwrap().unwrap();

    let edit = json!({ "raw": true });
    let (_, r) = post("/api/edit", json!({ "id": a, "edit": edit }));
    assert_eq!(r["edit"], edit);
    for kind in ["thumb", "large", "full"] {
        assert!(app.lib.preview(&a, kind).unwrap().is_some(), "{kind}");
    }
    assert_eq!(app.lib.preview(&a, "large").unwrap().unwrap(), plain);
    let (status, r) = post(
        "/api/export-jpeg",
        json!({ "id": a, "dest": out.to_str().unwrap() }),
    );
    assert_eq!(status, 400);
    assert!(r["error"].as_str().unwrap().contains("RAF"), "{r}");
    assert_eq!(fs::read_dir(&out).unwrap().count(), 0);
    let (status, r) = call(
        &app,
        "GET",
        &format!("/raw?id={a}&light=%7B%7D"),
        Value::Null,
    );
    assert_eq!(status, 400, "{r}");

    // Al copiarlo, una foto sin RAF se queda con su JPEG.
    let look = json!({ "raw": true, "exposure": 0.5 });
    let (_, r) = post("/api/edit/paste", json!({ "photos": [b], "edit": look }));
    assert_eq!(r["changed"], 1);
    let now = scan(&app, &root);
    assert_eq!(find(&now, "B").unwrap()["edit"], json!({ "exposure": 0.5 }));
}
