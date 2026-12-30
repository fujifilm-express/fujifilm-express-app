use crate::support::*;
use fuji_engine::{develop, exif};
use serde_json::{Value, json};
use std::{fs, path::Path};

#[test]
fn edits_are_cleaned_and_applied() {
    assert_eq!(
        develop::clean(&json!({ "exposure": 0, "turns": 4 })).unwrap(),
        None
    );
    let e = develop::clean(&json!({ "exposure": 9, "angle": 1.04, "turns": -1, "crop": { "x": 0.9, "y": 0, "w": 0.5, "h": 0.5 } })).unwrap().unwrap();
    assert_eq!(Value::Object(e), json!({ "exposure": 2, "angle": 1, "turns": 3, "crop": { "x": 0.5, "y": 0, "w": 0.5, "h": 0.5 } }).as_object().cloned().map(Value::Object).unwrap());
    let px = vec![100u8; 300 * 200 * 3];
    let j = develop::Rgb { w: 300, h: 200, px }
        .jpeg(95, true, None)
        .unwrap();
    let e = develop::clean(
        &json!({ "exposure": 1, "turns": 1, "crop": { "x": 0, "y": 0, "w": 0.5, "h": 0.5 } }),
    )
    .unwrap();
    let out = develop::develop(&j, e.as_ref(), 10_000).unwrap();
    assert_eq!((out.w, out.h), (100, 150));
    assert!(out.px[0] > 125, "la exposición aclara");
}
#[test]
fn export_never_overwrites_nor_enters_the_collection() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    photo(&root.join("a.jpg"), 1);
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    let go = |dest: &Path| {
        call(
            &app,
            "POST",
            "/api/export-jpeg",
            json!({ "id": id, "dest": dest, "root": root, "quality": 92, "maxSize": null }),
        )
    };
    assert_eq!(
        (
            go(&d.path().join("sal")).1["name"].clone(),
            go(&d.path().join("sal")).1["name"].clone()
        ),
        (json!("a.jpg"), json!("a_2.jpg"))
    );
    assert_eq!(go(&root.join("dentro")).0, 400);
    assert!(!root.join("dentro").exists());
}

/// Color dominante en un punto (0–1) y tamaño de la imagen.
fn at(img: &develop::Rgb, fx: f64, fy: f64) -> (String, usize, usize) {
    let i = ((fy * img.h as f64) as usize * img.w + (fx * img.w as f64) as usize) * 3;
    (
        "RGB"
            .chars()
            .zip(&img.px[i..i + 3])
            .filter(|(_, v)| **v > 128)
            .map(|(c, _)| c)
            .collect(),
        img.w,
        img.h,
    )
}
#[test]
fn turns_crops_and_straightens() {
    let run = |jpeg: &[u8], e: Value, max| {
        develop::develop(jpeg, develop::clean(&e).unwrap().as_ref(), max).unwrap()
    };
    let j = quadrants(None);
    assert_eq!(
        at(&run(&j, json!({ "turns": 1 }), 9999), 0.75, 0.25),
        ("R".into(), 200, 300),
        "a la derecha: el rojo pasa arriba a la derecha"
    );
    assert_eq!(
        at(
            &run(
                &j,
                json!({ "crop": { "x": 0, "y": 0.5, "w": 0.5, "h": 0.5 } }),
                9999
            ),
            0.5,
            0.5
        ),
        ("B".into(), 150, 100)
    );
    let white = develop::Rgb {
        w: 300,
        h: 200,
        px: vec![255; 300 * 200 * 3],
    }
    .jpeg(95, true, None)
    .unwrap();
    assert!(
        run(&white, json!({ "angle": -15 }), 9999)
            .px
            .iter()
            .all(|v| *v > 245),
        "sin esquinas negras"
    );
    // Orientación de la cámara: la foto vertical se guarda tumbada.
    let upright = quadrants(Some(&exif("2026:11:02 10:00:00", 640, 6, &vec![])));
    assert_eq!(
        at(&run(&upright, json!({ "exposure": 0.1 }), 150), 0.75, 0.25),
        ("R".into(), 100, 150)
    );
}
#[test]
fn an_export_keeps_the_shot_data_and_the_original() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    let original = raf(&quadrants(Some(&exif(
        "2026:11:02 10:00:00",
        640,
        6,
        &classic_chrome(),
    ))));
    for n in ["A.RAF", "B.RAF"] {
        put(&root.join(n), &original);
    }
    let v = scan(&app, &root);
    let id = |n| find(&v, n).unwrap()["id"].clone();
    let (a, b) = (id("A"), id("B"));
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/edit",
            json!({ "id": b, "edit": { "turns": 1 } })
        )
        .0,
        200
    );
    assert_eq!(call(&app, "POST", "/api/edit", json!({ "id": a, "edit": { "exposure": 1, "crop": { "x": 0, "y": 0, "w": 1, "h": 0.5 } } })).0, 200);
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/edit/paste",
            json!({ "photos": [b], "edit": { "exposure": 0.5, "turns": 3 } })
        )
        .0,
        200
    );
    let now = scan(&app, &root);
    assert_eq!(
        find(&now, "B").unwrap()["edit"],
        json!({ "exposure": 0.5, "turns": 1 }),
        "conserva su encuadre"
    );
    assert_ne!(
        find(&now, "A").unwrap()["version"],
        find(&v, "A").unwrap()["version"]
    );
    let r = call(
        &app,
        "POST",
        "/api/export-jpeg",
        json!({ "id": a, "dest": out, "root": root }),
    )
    .1;
    assert_eq!(r, json!({ "name": "A.jpg", "width": 200, "height": 150 }));
    let copy = fs::read(out.join("A.jpg")).unwrap();
    let t = exif::parse(&copy);
    assert_eq!(
        (
            t.camera.as_deref(),
            t.taken.as_deref(),
            exif::orientation(&copy)
        ),
        (Some("X-T4"), Some("2026:11:02 10:00:00"), 1)
    );
    assert!(t.maker.is_some());
    assert_eq!(fs::read(root.join("A.RAF")).unwrap(), original);
}
#[test]
fn the_full_view_is_the_camera_jpeg_or_its_edit() {
    let d = tempfile::tempdir().unwrap();
    let (root, app) = (
        d.path().join("fotos"),
        fuji_engine::api::App::new(&d.path().join("datos"), 0, None).unwrap(),
    );
    let jpeg = quadrants(None);
    put(&root.join("A.RAF"), &raf(&jpeg));
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    let full = || {
        let r = app.desktop_request(&fuji_engine::api::Request {
            method: "GET".into(),
            path: format!("/img/full/{}", id.as_str().unwrap()),
            ..Default::default()
        });
        assert_eq!(r.status, 200);
        r.body.to_vec()
    };
    assert_eq!(full(), jpeg);
    let edit = json!({ "id": id, "edit": { "turns": 1 } });
    assert_eq!(call(&app, "POST", "/api/edit", edit).0, 200);
    let turned = develop::develop(&full(), None, usize::MAX).unwrap();
    assert_eq!((turned.w, turned.h), (200, 300));
}

#[test]
fn a_mask_follows_the_photo_and_only_changes_its_area() {
    let j = develop::Rgb {
        w: 300,
        h: 200,
        px: vec![100u8; 300 * 200 * 3],
    }
    .jpeg(95, true, None)
    .unwrap();
    // Aclara la mitad izquierda de la foto sin girar.
    let mask = json!({ "type": "linear", "x0": 0.4, "y0": 0.5, "x1": 0.6, "y1": 0.5, "tone": { "exposure": 1.5 } });
    let run = |mut e: Value| {
        e["masks"] = json!([mask]);
        develop::develop(&j, develop::clean(&e).unwrap().as_ref(), 9999).unwrap()
    };
    let light = |i: &develop::Rgb, x: usize, y: usize| i.px[(y * i.w + x) * 3] > 130;
    let plain = run(json!({}));
    assert!(light(&plain, 20, 100) && !light(&plain, 280, 100));
    let turned = run(json!({ "turns": 1 }));
    assert_eq!((turned.w, turned.h), (200, 300));
    assert!(light(&turned, 100, 20) && !light(&turned, 100, 280));
    let part = run(json!({ "crop": { "x": 0.5, "y": 0, "w": 0.5, "h": 1 } }));
    assert!(!light(&part, 75, 100));
    // Lo que no es válido se rechaza y lo que no cambia nada no se guarda.
    assert!(develop::clean(&json!({ "masks": [{ "type": "otra", "tone": {} }] })).is_err());
    let idle = json!({ "masks": [{ "type": "brush", "strokes": [], "tone": { "exposure": 1 } }] });
    assert_eq!(develop::clean(&idle).unwrap(), None);
}
