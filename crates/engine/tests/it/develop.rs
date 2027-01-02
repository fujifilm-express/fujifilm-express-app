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
    let j = fuji_engine::rgb::Rgb { w: 300, h: 200, px }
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
fn at(img: &fuji_engine::rgb::Rgb, fx: f64, fy: f64) -> (String, usize, usize) {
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
    let white = fuji_engine::rgb::Rgb {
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
fn a_lone_raf_starts_from_its_sensor_when_a_look_is_pasted() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    let jpeg = quadrants(Some(&exif(
        "2026:11:02 10:00:00",
        640,
        1,
        &classic_chrome(),
    )));
    put(&root.join("A.RAF"), &raf(&jpeg));
    put(&root.join("B.JPG"), &jpeg);
    let v = scan(&app, &root);
    let id = |n| find(&v, n).unwrap()["id"].clone();
    let body = json!({ "photos": [id("A"), id("B")], "edit": { "exposure": 0.5 } });
    assert_eq!(call(&app, "POST", "/api/edit/paste", body).0, 200);
    let now = scan(&app, &root);
    assert_eq!(
        find(&now, "A").unwrap()["edit"],
        json!({ "exposure": 0.5, "raw": true })
    );
    assert_eq!(find(&now, "B").unwrap()["edit"], json!({ "exposure": 0.5 }));
}
#[test]
fn an_export_fits_the_networks_or_the_paper() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    put(&root.join("A.jpg"), &quadrants(None)); // 300 × 200
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    let go = |mut extra: Value| {
        extra["id"] = id.clone();
        extra["dest"] = json!(out);
        extra["root"] = json!(root);
        call(&app, "POST", "/api/export-jpeg", extra)
    };
    let size = |v: &Value| (v["width"].as_u64().unwrap(), v["height"].as_u64().unwrap());
    let (_, small) = go(json!({ "box": [240, 1000], "crisp": true }));
    assert_eq!(size(&small), (240, 160));
    let (_, same) = go(json!({ "box": [1080, 1440] }));
    assert_eq!(size(&same), (300, 200), "nunca amplía");

    // 10 × 15 a 300 ppp, apaisado como la foto; el mismo papel da igual cómo se escriba.
    for paper in [json!([100, 150]), json!([150, 100])] {
        let (_, r) = go(json!({ "paper": paper, "fit": "cover" }));
        assert_eq!((size(&r), &r["ppi"]), ((1772, 1181), &json!(51)));
    }
    let (_, r) = go(json!({ "paper": [150, 150], "fit": "whole" }));
    let copy = fs::read(out.join(r["name"].as_str().unwrap())).unwrap();
    assert_eq!(copy[13..18], [1, 1, 44, 1, 44], "300 puntos por pulgada");
    let img = develop::develop(&copy, None, usize::MAX).unwrap();
    assert_eq!((img.w, img.h), (1772, 1772));
    assert!(img.px[..3].iter().all(|v| *v > 250), "lo que sobra, blanco");
    for bad in [
        json!({ "paper": [100, 1500], "fit": "cover" }),
        json!({ "paper": [100, 150] }),
        json!({ "box": [10, 10] }),
    ] {
        assert_eq!(go(bad).0, 400);
    }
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
    let view = |kind: &str| {
        let r = app.desktop_request(&fuji_engine::api::Request {
            method: "GET".into(),
            path: format!("/img/{kind}/{}", id.as_str().unwrap()),
            ..Default::default()
        });
        assert_eq!(r.status, 200);
        r.body.to_vec()
    };
    let full = || view("full");
    assert_eq!(full(), jpeg);
    let edit = json!({ "id": id, "edit": { "turns": 1 } });
    assert_eq!(call(&app, "POST", "/api/edit", edit).0, 200);
    let turned = develop::develop(&full(), None, usize::MAX).unwrap();
    assert_eq!((turned.w, turned.h), (200, 300));
    assert_eq!(view("untouched"), jpeg, "sin el retoque");
}

#[test]
fn el_punto_de_enfoque_gira_con_la_foto() {
    let d = tempfile::tempdir().unwrap();
    let (root, app) = (
        d.path().join("fotos"),
        fuji_engine::api::App::new(&d.path().join("datos"), 0, None).unwrap(),
    );
    let photo = |turn, notes: &crate::support::Notes| {
        raf(&quadrants(Some(&crate::support::exif(
            "2026:01:01 10:00:00",
            160,
            turn,
            notes,
        ))))
    };
    let at = vec![(0x1023, 3, vec![60, 150])];
    let zone = vec![
        (0x1022, 3, vec![256]),
        (0x1023, 3, vec![60, 150]),
        (0x102d, 9, vec![2 << 5 << 16 | 4 << 16 | 274]),
    ];
    put(&root.join("recta.RAF"), &photo(1, &at));
    put(&root.join("de-pie.RAF"), &photo(8, &zone));
    put(
        &root.join("nada.RAF"),
        &photo(1, &vec![(0x1023, 3, vec![0, 0])]),
    );
    put(
        &root.join("manual.RAF"),
        &photo(1, &vec![(0x1021, 3, vec![1]), (0x1023, 3, vec![60, 150])]),
    );
    let seen = scan(&app, &root);
    let focus = |name: &str| {
        let id = crate::support::find(&seen, name).unwrap()["id"]
            .as_str()
            .unwrap();
        let r = app.desktop_request(&fuji_engine::api::Request {
            method: "GET".into(),
            path: "/api/focus".into(),
            query: format!("photo={id}"),
            ..Default::default()
        });
        assert_eq!(r.status, 200);
        serde_json::from_slice::<Value>(&r.body).unwrap()
    };
    assert_eq!(
        focus("recta"),
        json!({ "at": [0.2, 0.75], "w": 300., "h": 200., "zone": null })
    );
    let tall = focus("de-pie"); // cuatro puntos por dos, con la foto girada
    assert_eq!(tall["at"], json!([0.75, 0.8]));
    let size = |i: usize| (tall["zone"][i].as_f64().unwrap() * 1000.).round();
    assert_eq!((size(0), size(1)), (210., 280.));
    assert_eq!((focus("nada"), focus("manual")), (json!({}), json!({})));
}

#[test]
fn a_mask_follows_the_photo_and_only_changes_its_area() {
    let j = fuji_engine::rgb::Rgb {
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
    let light = |i: &fuji_engine::rgb::Rgb, x: usize, y: usize| i.px[(y * i.w + x) * 3] > 130;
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

#[test]
fn a_style_changes_light_and_found_masks_but_keeps_what_is_own() {
    let cases: Value =
        serde_json::from_str(include_str!("../../../../ui/tests/fixtures/looks.json")).unwrap();
    for c in cases.as_array().unwrap() {
        let own = develop::clean(&c["own"]).unwrap().unwrap_or_default();
        let look = develop::portable(develop::clean(&c["look"]).unwrap().unwrap_or_default());
        let mixed = Value::Object(develop::restyle(own, &look));
        let got = develop::clean(&mixed).unwrap().unwrap_or_default();
        assert_eq!(Value::Object(got), c["want"]);
    }
}
#[test]
fn styles_are_saved_applied_to_many_photos_and_undone() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    for n in ["A.JPG", "B.JPG"] {
        put(&root.join(n), &quadrants(None));
    }
    let v = scan(&app, &root);
    let (a, b) = (
        find(&v, "A").unwrap()["id"].clone(),
        find(&v, "B").unwrap()["id"].clone(),
    );
    let post = |path: &str, body: Value| call(&app, "POST", path, body);
    let sky = json!({ "type": "auto", "what": "sky", "strokes": [], "tone": { "exposure": -1 } });
    let look = json!({ "exposure": 0.5, "turns": 1, "masks": [sky] });
    assert_eq!(
        post(
            "/api/looks",
            json!({ "name": "Nada", "edit": { "turns": 1 } })
        )
        .0,
        400
    );
    assert_eq!(
        post("/api/looks", json!({ "name": " ", "edit": look })).0,
        400
    );
    let id = post(
        "/api/looks",
        json!({ "name": " Playa  suave ", "edit": look }),
    )
    .1["id"]
        .clone();
    let all = || call(&app, "GET", "/api/looks", Value::Null).1["looks"].clone();
    let kept = json!({ "exposure": 0.5, "masks": [sky] });
    assert_eq!(
        all(),
        json!([{ "id": id, "name": "Playa suave", "edit": kept, "mark": "-eb8d259004a" }])
    );

    post(
        "/api/edit",
        json!({ "id": b, "edit": { "contrast": 20, "turns": 2 } }),
    );
    // Con una foto que no existe no cambia ninguna.
    assert_eq!(
        post(
            "/api/edit/paste",
            json!({ "photos": [a, "otra"], "edit": kept })
        )
        .0,
        400
    );
    assert!(find(&scan(&app, &root), "A").unwrap()["edit"].is_null());
    let r = post("/api/edit/paste", json!({ "photos": [a, b], "edit": kept })).1;
    assert_eq!(r["changed"], 2);
    let now = scan(&app, &root);
    assert_eq!(find(&now, "A").unwrap()["edit"], kept);
    assert_eq!(
        find(&now, "B").unwrap()["edit"],
        json!({ "exposure": 0.5, "turns": 2, "masks": [sky] })
    );
    for e in r["before"].as_array().unwrap() {
        assert_eq!(post("/api/edit", e.clone()).0, 200);
    }
    let now = scan(&app, &root);
    assert!(find(&now, "A").unwrap()["edit"].is_null());
    assert_eq!(
        find(&now, "B").unwrap()["edit"],
        json!({ "contrast": 20, "turns": 2 })
    );

    let other = json!({ "name": "Playa", "edit": { "tint": 5 }, "replaces": id });
    assert_eq!(post("/api/looks", other.clone()).0, 200);
    assert_eq!(
        all(),
        json!([{ "id": id, "name": "Playa", "edit": { "tint": 5 }, "mark": "-ef8f22fef86" }])
    );
    assert_eq!(post("/api/looks/delete", json!({ "id": id })).0, 200);
    assert_eq!(post("/api/looks/delete", json!({ "id": id })).0, 400);
    assert_eq!(post("/api/looks", other).0, 400);
    assert_eq!(all(), json!([]));
}
#[test]
fn a_photo_without_sky_ignores_its_sky_mask() {
    let gray = fuji_engine::rgb::Rgb {
        w: 300,
        h: 200,
        px: vec![90; 300 * 200 * 3],
    };
    let (img, plain) = (gray.jpeg(90, true, None).unwrap(), json!({ "contrast": 1 }));
    let draw = |e: &Value| {
        let e = develop::clean(e).unwrap();
        develop::develop(&img, e.as_ref(), 400).unwrap().px
    };
    let mut masked = plain.clone();
    masked["masks"] = json!([{ "type": "auto", "what": "sky", "invert": true, "strokes": [], "tone": { "exposure": 1 } }]);
    assert!(draw(&plain) == draw(&masked));
}
#[test]
fn a_photo_knows_when_it_went_out() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    for n in 1..=4 {
        photo(&root.join(format!("{n}.jpg")), n);
    }
    let v = scan(&app, &root);
    let id = |n: usize| {
        let name = json!(n.to_string());
        let all = v["photos"].as_array().unwrap();
        all.iter().find(|p| p["name"] == name).unwrap()["id"].clone()
    };
    let gone = || {
        let v = scan(&app, &root);
        let mut names: Vec<String> = v["photos"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|p| p["out"].is_i64())
            .map(|p| p["name"].as_str().unwrap().to_owned())
            .collect();
        names.sort();
        names.concat()
    };
    assert_eq!(gone(), "");
    let post = |path: &str, mut b: Value| {
        b["dest"] = json!(out);
        b["root"] = json!(root);
        call(&app, "POST", path, b)
    };
    assert_eq!(post("/api/export-jpeg", json!({ "id": id(1) })).0, 200);
    assert_eq!(gone(), "1");
    // Una exportación que falla no cuenta.
    assert_eq!(
        post("/api/export-jpeg", json!({ "id": id(2), "quality": 5 })).0,
        400
    );
    assert_eq!(gone(), "1");
    // De un layout, solo las fotos de la página que sale.
    let item = |n: usize, x: i64| json!({ "photo": id(n), "x": x, "y": 0, "w": 300, "h": 300, "fx": 0.5, "fy": 0.5, "zoom": 1 });
    let doc = json!({ "w": 400, "h": 500, "pages": 2, "background": "#ffffff", "items": [item(3, 10), item(4, 450)] });
    let made = call(
        &app,
        "POST",
        "/api/layouts",
        json!({ "name": "L", "doc": doc }),
    );
    assert_eq!(made.0, 200, "{}", made.1);
    let page = json!({ "id": made.1["id"], "page": 1 });
    let r = post("/api/export-layout", page);
    assert_eq!(r.0, 200, "{}", r.1);
    assert_eq!(gone(), "14");
}
