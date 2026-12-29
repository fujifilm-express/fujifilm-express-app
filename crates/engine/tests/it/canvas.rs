use crate::support::*;
use fuji_engine::{api::Request, canvas::Canvas, develop::Rgb, exif};
use serde_json::{Value, json};
use std::fs;

fn canvas(extra: Value) -> Value {
    let mut c = json!({ "w": 1080, "h": 1350, "fit": "whole", "margin": 5, "background": "#ff8000", "x": 0.5, "y": 0.5 });
    for (k, v) in extra.as_object().unwrap() {
        c[k] = v.clone();
    }
    c
}
fn pixel(img: &Rgb, x: usize, y: usize) -> [u8; 3] {
    let i = (y * img.w + x) * 3;
    [img.px[i], img.px[i + 1], img.px[i + 2]]
}
fn near(a: [u8; 3], b: [u8; 3]) -> bool {
    a.iter().zip(b).all(|(a, b)| a.abs_diff(b) < 12)
}

#[test]
fn a_photo_goes_where_the_preview_shows_it() {
    let cases: Value =
        serde_json::from_str(include_str!("../../../../ui/tests/fixtures/canvas.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let n = |k: &str, i: usize| case[k][i].as_u64().unwrap() as usize;
        let rect = |k| (n(k, 0), n(k, 1), n(k, 2), n(k, 3));
        let c = Canvas::read(&case["canvas"]).unwrap();
        let at = Canvas::spot(&case["canvas"]).unwrap();
        let got = c.place(n("photo", 0), n("photo", 1), c.cells()[0], at);
        assert_eq!(got, (rect("from"), rect("to")), "{case}");
    }
}
#[test]
fn every_layout_has_the_same_holes_as_the_preview() {
    let cases: Value =
        serde_json::from_str(include_str!("../../../../ui/tests/fixtures/cells.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let got = Canvas::read(&case["canvas"]).unwrap().cells();
        assert_eq!(json!(got), case["cells"], "{case}");
    }
}
#[test]
fn frame_background_and_photo_are_drawn() {
    let photo = || Rgb {
        w: 300,
        h: 200,
        px: [0, 0, 250].repeat(300 * 200),
    };
    let draw = |c: Value| {
        let c = Canvas::read(&canvas(c)).unwrap();
        let mut out = c.backdrop(&photo()).unwrap();
        c.paste(&mut out, &photo(), c.cells()[0], (0.5, 0.5))
            .unwrap();
        out
    };
    let whole = draw(json!({}));
    assert_eq!((whole.w, whole.h), (1080, 1350));
    assert_eq!(
        (pixel(&whole, 0, 0), pixel(&whole, 53, 675)),
        ([255, 128, 0], [255, 128, 0])
    );
    assert!(
        near(pixel(&whole, 54, 675), [0, 0, 250]) && near(pixel(&whole, 540, 675), [0, 0, 250])
    );
    let cover = draw(json!({ "fit": "cover", "margin": 0 }));
    assert!(near(pixel(&cover, 0, 0), [0, 0, 250]) && near(pixel(&cover, 1079, 1349), [0, 0, 250]));
    let blur = draw(json!({ "background": "blur" }));
    assert!(
        near(pixel(&blur, 0, 0), [0, 0, 187]),
        "más oscura que la foto"
    );
}
#[test]
fn odd_settings_are_refused() {
    for bad in [
        json!({ "w": 100 }),
        json!({ "h": 9000 }),
        json!({ "margin": 60 }),
        json!({ "margin": -1 }),
        json!({ "layout": "otra" }),
        json!({ "layout": null }),
        json!({ "gap": 11 }),
        json!({ "fit": "otra" }),
        json!({ "background": "#12345" }),
        json!({ "background": "#+12345" }),
        json!({ "background": "rojo" }),
    ] {
        assert!(Canvas::read(&canvas(bad.clone())).is_err(), "{bad}");
    }
    for bad in [
        json!({}),
        json!({ "x": 2, "y": 0 }),
        json!({ "x": 0, "y": -1 }),
    ] {
        assert!(Canvas::spot(&bad).is_err(), "{bad}");
    }
}
#[test]
fn a_canvas_is_saved_with_the_edit_and_never_overwrites() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    let original = raf(&quadrants(Some(&exif(
        "2026:11:02 10:00:00",
        640,
        6,
        &classic_chrome(),
    ))));
    put(&root.join("A.RAF"), &original);
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    // Vertical por la cámara y girada a la izquierda en el retoque: horizontal otra vez.
    call(
        &app,
        "POST",
        "/api/edit",
        json!({ "id": id, "edit": { "turns": 3 } }),
    );
    let go = |dest: &std::path::Path| {
        call(
            &app,
            "POST",
            "/api/export-canvas",
            json!({ "photos": [{ "id": id, "x": 0.5, "y": 0.5 }], "dest": dest, "root": root, "canvas": canvas(json!({})) }),
        )
    };
    assert_eq!(go(&out).1, json!({ "name": "A_1080x1350.jpg" }));
    assert_eq!(go(&out).1, json!({ "name": "A_1080x1350_2.jpg" }));
    assert_eq!(go(&root.join("dentro")).0, 400);
    let jpeg = fs::read(out.join("A_1080x1350.jpg")).unwrap();
    let img = fuji_engine::develop::develop(&jpeg, None, 9999).unwrap();
    assert_eq!((img.w, img.h, exif::orientation(&jpeg)), (1080, 1350, 1));
    assert!(
        near(pixel(&img, 100, 400), [250, 0, 0]) && near(pixel(&img, 980, 900), [250, 250, 250])
    );
    assert!(
        near(pixel(&img, 540, 100), [255, 128, 0]),
        "arriba queda el fondo"
    );
    assert_eq!(fs::read(root.join("A.RAF")).unwrap(), original);
}
#[test]
fn a_paired_phone_gets_the_canvas_and_nothing_is_written() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    photo(&root.join("A.JPG"), 0);
    let id = scan(&app, &root)["photos"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let get = |id: &str, canvas: &str, cookie: &str| {
        let make = format!(r#"{{"photos":[{{"id":"{id}","x":0.5,"y":0.5}}],"canvas":{canvas}}}"#);
        app.mobile_request(&Request {
            method: "GET".into(),
            path: "/canvas".into(),
            query: format!("v=1&make={}", make.replace('#', "%23")),
            cookie: cookie.into(),
            host: "192.168.1.5:4171".into(),
            ..Default::default()
        })
    };
    let good = canvas(json!({})).to_string();
    let code = app.mobile.power(&app, true).unwrap()["code"]["value"].clone();
    assert_eq!(get(&id, &good, "").status, 401, "sin emparejar");
    let cookie = app
        .mobile
        .pair(&app.lib, code.as_str().unwrap(), "Android")
        .unwrap();
    let r = get(&id, &good, &cookie);
    assert_eq!((r.status, r.kind), (200, "image/jpeg"));
    let img = fuji_engine::develop::develop(&r.body, None, 9999).unwrap();
    assert_eq!((img.w, img.h), (1080, 1350));
    assert!(near(pixel(&img, 5, 5), [255, 128, 0]));
    for bad in ["", "{}", &canvas(json!({ "w": 99999 })).to_string()] {
        assert_eq!(get(&id, bad, &cookie).status, 400, "{bad}");
    }
    assert_ne!(get("otra", &good, &cookie).status, 200);
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
}
#[test]
fn several_photos_share_a_canvas() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    for (name, colour) in [("A", [250, 0, 0]), ("B", [0, 0, 250])] {
        let px = colour.repeat(300 * 200);
        let shot = exif("2026:11:02 10:00:00", 640, 1, &classic_chrome());
        let jpeg = Rgb { w: 300, h: 200, px }.jpeg(95, true, Some(&shot));
        put(&root.join(format!("{name}.JPG")), &jpeg.unwrap());
    }
    let list = scan(&app, &root);
    let id = |name: &str| {
        let mut all = list["photos"].as_array().unwrap().iter();
        all.find(|p| p["name"] == name).unwrap()["id"].clone()
    };
    let go = |ids: &[Value]| {
        let photos: Vec<_> = ids
            .iter()
            .map(|id| json!({ "id": id, "x": 0.5, "y": 0.5 }))
            .collect();
        let c = canvas(json!({ "fit": "cover", "layout": "stack2", "gap": 4 }));
        let body = json!({ "photos": photos, "dest": out, "root": root, "canvas": c });
        call(&app, "POST", "/api/export-canvas", body)
    };
    assert_eq!(
        go(&[id("B"), id("A")]).1,
        json!({ "name": "B_2fotos_1080x1350.jpg" })
    );
    let jpeg = fs::read(out.join("B_2fotos_1080x1350.jpg")).unwrap();
    let img = fuji_engine::develop::develop(&jpeg, None, 9999).unwrap();
    assert!(
        near(pixel(&img, 540, 300), [0, 0, 250]),
        "la primera, arriba"
    );
    assert!(near(pixel(&img, 540, 1000), [250, 0, 0]));
    assert!(near(pixel(&img, 540, 675), [255, 128, 0]), "separación");
    assert!(
        !jpeg.windows(10).any(|w| w == b"2026:11:02"),
        "sin los datos de una sola toma"
    );
    assert_eq!(go(&[id("A")]).0, 400, "falta una foto");
    assert_eq!(go(&[id("A"), id("B"), id("A")]).0, 400, "sobra una foto");
}
