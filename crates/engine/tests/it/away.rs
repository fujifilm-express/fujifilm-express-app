//! La colección en un disco externo o en red que no siempre está.
use crate::support::*;
use fuji_engine::api::{App, Request};
use serde_json::json;
use std::fs;

#[test]
fn without_its_disk_the_library_shows_what_it_knows() {
    let (d, app) = setup();
    let (root, off) = (d.path().join("fotos"), d.path().join("desconectado"));
    let jpg = quadrants(None);
    put(&root.join("DSCF1.JPG"), &jpg);
    put(&root.join("DSCF1.RAF"), &raf(&jpg));
    let v = scan(&app, &root);
    assert_eq!(v["photos"].as_array().unwrap().len(), 1);
    let id = v["photos"][0]["id"].as_str().unwrap().to_owned();
    let thumb = |app: &std::sync::Arc<App>| {
        app.desktop_request(&Request {
            method: "GET".into(),
            path: format!("/img/thumb/{id}"),
            ..Default::default()
        })
    };
    let seen = thumb(&app);
    assert_eq!(seen.status, 200);
    drop(app);

    fs::rename(&root, &off).unwrap();
    let app = App::new(&d.path().join("datos"), 0, None).unwrap();
    let path = json!({ "path": root.to_str().unwrap() });
    let (status, r) = call(&app, "POST", "/api/scan", path.clone());
    assert_eq!((status, &r["away"]), (200, &json!(true)));
    let v = scan(&app, &root);
    assert_eq!(find(&v, "DSCF1").unwrap()["id"], id.as_str());
    let kept = thumb(&app);
    assert!(kept.status == 200 && kept.body == seen.body);

    // Sin el disco no se puede borrar, y no se da por hecho.
    for check in [true, false] {
        let r = app.lib.trash(
            &json!({ "photos": [id], "check": check }),
            |_| Ok(()),
            |_| panic!("no hay nada que mandar a la papelera"),
        );
        assert!(r.unwrap_err().message.contains("Conecta su disco"));
    }
    // Una carpeta que la app no conoce sigue siendo un error.
    let other = json!({ "path": d.path().join("otra").to_str().unwrap() });
    assert_eq!(call(&app, "POST", "/api/scan", other).0, 400);

    fs::rename(&off, &root).unwrap();
    let (_, r) = call(&app, "POST", "/api/scan", path);
    assert_eq!(r["away"], json!(false));
    assert!(find(&scan(&app, &root), "DSCF1").is_some());
}

/// Como abrir la misma carpeta por `Z:` y por `\\NAS`.
#[cfg(unix)]
#[test]
fn the_same_folder_by_another_path_keeps_everything() {
    let (d, app) = setup();
    let (root, alias) = (d.path().join("fotos"), d.path().join("unidad"));
    let shot = quadrants(Some(&exif(
        "2025:11:28 10:00:00",
        400,
        1,
        &classic_chrome(),
    )));
    put(&root.join("DSCF1.JPG"), &shot);
    put(&root.join("copia/DSCF1.JPG"), &shot);
    put(&root.join("OTRA.JPG"), &shot);
    std::os::unix::fs::symlink(&root, &alias).unwrap();
    let v = scan(&app, &root);
    let id = v["photos"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["folder"] == "" && p["name"] == "DSCF1")
        .unwrap()["id"]
        .clone();
    call(&app, "POST", "/api/rate", json!({ "id": id, "rating": 4 }));
    let other = find(&v, "OTRA").unwrap()["id"].clone();
    let double =
        json!({ "photo": id, "mode": "additive", "amount": 50, "x": 0, "y": 0, "size": 1 });
    let edit = json!({ "id": other, "edit": { "double": double } });
    assert_eq!(call(&app, "POST", "/api/edit", edit).0, 200);
    for path in [&alias, &root] {
        let v = scan(&app, path);
        let rated: Vec<_> = v["photos"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| (p["folder"].as_str().unwrap(), p["rating"].as_i64().unwrap()))
            .collect();
        // La doble exposición sigue a su segunda foto.
        let second = &find(&v, "OTRA").unwrap()["edit"]["double"]["photo"];
        let mut photos = v["photos"].as_array().unwrap().iter();
        assert!(photos.any(|p| p["id"] == *second && p["rating"] == 4));
        assert_eq!(rated.len(), 3);
        assert!(rated.contains(&("", 4)) && rated.contains(&("copia", 0)));
    }
    // Lo que se guarda por la otra ruta no sale dos veces.
    let new = alias.join("REVELADA.JPG");
    put(&new, &shot);
    let original = find(&scan(&app, &root), "DSCF1").unwrap()["id"].clone();
    app.lib.adopt(&new, original.as_str().unwrap()).unwrap();
    let v = scan(&app, &root);
    let times = v["photos"].as_array().unwrap().iter();
    assert_eq!(times.filter(|p| p["name"] == "REVELADA").count(), 1);
    let v = scan(&app, &alias);
    let times = v["photos"].as_array().unwrap().iter();
    assert_eq!(times.filter(|p| p["name"] == "REVELADA").count(), 1);
}
