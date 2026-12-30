use crate::support::*;
use fuji_engine::develop::Rgb;
use serde_json::{Value, json};
use std::{fs, path::Path};

fn flat(file: &Path, v: u8) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let px = vec![v; 300 * 200 * 3];
    fs::write(
        file,
        Rgb { w: 300, h: 200, px }.jpeg(95, true, None).unwrap(),
    )
    .unwrap();
}
/// El tono del centro de un JPEG gris.
fn middle(jpeg: &[u8]) -> u8 {
    let img = fuji_engine::develop::develop(jpeg, None, usize::MAX).unwrap();
    img.px[(img.h / 2 * img.w + img.w / 2) * 3]
}

#[test]
fn la_doble_exposicion_sale_igual_en_la_vista_y_al_exportar_y_sin_la_segunda_se_dice() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    fs::create_dir_all(&out).unwrap();
    flat(&root.join("A.JPG"), 100);
    flat(&root.join("B.JPG"), 200);
    let v = scan(&app, &root);
    let id = |n: &str| find(&v, n).unwrap()["id"].as_str().unwrap().to_owned();
    let (a, b) = (id("A"), id("B"));
    let double = |photo: &str| json!({ "photo": photo, "mode": "average", "amount": 100, "x": 0, "y": 0, "size": 1 });
    let save = |edit: Value| call(&app, "POST", "/api/edit", json!({ "id": a, "edit": edit })).0;
    assert_eq!(save(json!({ "double": double(&b) })), 200);
    // El retoque de la segunda no cuenta: va como salió de la cámara.
    let dark = json!({ "id": b, "edit": { "exposure": -2 } });
    assert_eq!(call(&app, "POST", "/api/edit", dark).0, 200);

    let view = |kind: &str| middle(&app.lib.preview(&a, kind).unwrap().unwrap());
    for kind in ["thumb", "large", "full"] {
        assert!(view(kind).abs_diff(150) <= 1, "{kind}: {}", view(kind));
    }
    assert!(view("base").abs_diff(100) <= 1);
    let export = || {
        call(
            &app,
            "POST",
            "/api/export-jpeg",
            json!({ "id": a, "dest": out.to_str().unwrap() }),
        )
    };
    let (status, r) = export();
    assert_eq!(status, 200, "{r}");
    let made = fs::read_dir(&out).unwrap().next().unwrap().unwrap().path();
    assert!(middle(&fs::read(made).unwrap()).abs_diff(150) <= 1);

    // Sin la segunda foto se sigue viendo la primera, pero no se exporta como si nada.
    fs::remove_file(root.join("B.JPG")).unwrap();
    assert_eq!(save(json!({ "double": double(&b), "contrast": 1 })), 200);
    assert!(view("thumb").abs_diff(100) <= 2);
    let (status, r) = export();
    assert_ne!(status, 200);
    assert_eq!(r["error"], "Falta la segunda foto de la doble exposición");
    assert_eq!(fs::read_dir(&out).unwrap().count(), 1);
}
