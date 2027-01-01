use crate::support::*;
use fuji_engine::{
    develop,
    layout::{Item, Layout},
    rgb::Rgb,
};
use serde_json::{Value, json};
use std::fs;

fn item(photo: &Value, x: i64, y: i64, w: i64, h: i64) -> Value {
    json!({ "photo": photo, "x": x, "y": y, "w": w, "h": h, "fx": 0.5, "fy": 0.5, "zoom": 1 })
}
fn doc(pages: usize, items: Value) -> Value {
    json!({ "w": 400, "h": 500, "pages": pages, "background": "#ff8000", "items": items })
}
fn pixel(img: &Rgb, x: usize, y: usize) -> [u8; 3] {
    let i = (y * img.w + x) * 3;
    [img.px[i], img.px[i + 1], img.px[i + 2]]
}
fn near(a: [u8; 3], b: [u8; 3]) -> bool {
    a.iter().zip(b).all(|(a, b)| a.abs_diff(b) < 14)
}

#[test]
fn a_frame_shows_what_the_preview_shows() {
    let cases: Value =
        serde_json::from_str(include_str!("../../../../ui/tests/fixtures/layout.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let n = |i: usize| case["photo"][i].as_u64().unwrap() as usize;
        let got = Item::read(&case["item"]).unwrap().part(n(0), n(1));
        assert_eq!(json!(got), json!([case["part"], case["to"]]), "{case}");
    }
}
#[test]
fn a_photo_goes_on_in_the_next_page() {
    // Degradado horizontal: en el corte, las dos páginas deben enseñar casi el mismo tono.
    let px = (0..200 * 600)
        .flat_map(|i| [(i % 600 * 255 / 599) as u8; 3])
        .collect();
    let photo = Rgb { w: 600, h: 200, px };
    let l = Layout::read(&doc(2, json!([item(&json!("a"), 100, 50, 600, 200)]))).unwrap();
    let draw = |page| {
        let mut out = l.blank();
        for i in l.on_page(page) {
            l.paste(&mut out, &photo, i, page).unwrap();
        }
        out
    };
    let (a, b) = (draw(0), draw(1));
    assert_eq!((a.w, a.h), (400, 500));
    assert_eq!(pixel(&a, 99, 100), [255, 128, 0]);
    assert_eq!(pixel(&b, 300, 100), [255, 128, 0]);
    assert_eq!(pixel(&b, 100, 250), [255, 128, 0]);
    assert!(near(pixel(&a, 100, 100), [0; 3]) && near(pixel(&b, 299, 100), [255; 3]));
    assert!(pixel(&b, 0, 100)[0].abs_diff(pixel(&a, 399, 100)[0]) <= 2);
    // Un marco que se sale por arriba y por la izquierda se recorta.
    let l = Layout::read(&doc(1, json!([item(&json!("a"), -300, -100, 600, 200)]))).unwrap();
    let mut out = l.blank();
    l.paste(&mut out, &photo, &l.items[0], 0).unwrap();
    assert!(near(pixel(&out, 0, 0), [127; 3]) && pixel(&out, 0, 100) == [255, 128, 0]);
}
#[test]
fn a_photo_smaller_than_its_frame_lets_the_background_show() {
    let photo = Rgb {
        w: 600,
        h: 200,
        px: vec![0; 600 * 200 * 3],
    };
    let mut i = item(&json!("a"), 100, 100, 200, 200);
    i["zoom"] = json!(0.25); // 150 × 50, pegada abajo a la derecha
    (i["fx"], i["fy"]) = (json!(1), json!(1));
    let l = Layout::read(&doc(1, json!([i]))).unwrap();
    let mut out = l.blank();
    l.paste(&mut out, &photo, &l.items[0], 0).unwrap();
    for (x, y, want) in [
        (150, 250, [0; 3]),
        (299, 299, [0; 3]),
        (149, 275, [255, 128, 0]),
        (200, 249, [255, 128, 0]),
        (300, 299, [255, 128, 0]),
    ] {
        assert_eq!(pixel(&out, x, y), want, "{x},{y}");
    }
}
#[test]
fn odd_layouts_are_refused() {
    let bad = |k: &str, v: Value| {
        let mut i = item(&Value::Null, 0, 0, 100, 100);
        i[k] = v;
        Layout::read(&doc(1, json!([i]))).is_err()
    };
    assert!(bad("w", json!(0)) && bad("h", json!(1.5)) && bad("zoom", json!(0.05)));
    assert!(bad("fx", json!(1.1)) && bad("photo", json!(3)) && bad("x", Value::Null));
    assert!(Layout::read(&doc(0, json!([]))).is_err());
    assert!(Layout::read(&doc(21, json!([]))).is_err());
    assert!(Layout::read(&doc(1, json!([item(&Value::Null, 0, 0, 50_000, 9_000)]))).is_err());
}
#[test]
fn layouts_are_kept_and_follow_their_photos() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    put(
        &root.join("A.RAF"),
        &raf(&quadrants(Some(&exif(
            "2026:11:02 10:00:00",
            640,
            6,
            &classic_chrome(),
        )))),
    );
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    let list = || call(&app, "GET", "/api/layouts", json!(null)).1;
    let save = |b: Value| call(&app, "POST", "/api/layouts", b);
    let items = json!([
        item(&Value::Null, 0, 0, 100, 100),
        item(&id, 10, 20, 300, 200)
    ]);
    let (status, saved) = save(json!({ "name": "  Mi   viaje ", "doc": doc(2, items.clone()) }));
    assert_eq!(status, 200, "{saved}");
    // Llevan su retoque: sin él, retocarlas desde el layout lo borraría.
    let edit = json!({ "exposure": 2 });
    let photo = || list()["photos"][id.as_str().unwrap()]["edit"].clone();
    assert_eq!(photo(), Value::Null);
    call(&app, "POST", "/api/edit", json!({ "id": id, "edit": edit }));
    assert_eq!(photo(), edit);
    call(&app, "POST", "/api/edit", json!({ "id": id, "edit": {} }));
    let l = list();
    assert_eq!(l["layouts"][0]["name"], "Mi viaje");
    assert_eq!(l["layouts"][0]["doc"]["items"][1]["photo"], id);
    assert_eq!(l["layouts"][0]["doc"]["items"][0].get("photo"), None);
    assert_eq!(l["photos"][id.as_str().unwrap()]["name"], "A");

    // La foto cambia de carpeta: su identificador también, y el marco la conserva.
    fs::create_dir_all(root.join("otra")).unwrap();
    fs::rename(root.join("A.RAF"), root.join("otra/A.RAF")).unwrap();
    let moved = scan(&app, &root)["photos"][0]["id"].clone();
    assert_ne!(moved, id);
    assert_eq!(list()["layouts"][0]["doc"]["items"][1]["photo"], moved);
    // Si no está (un disco sin conectar, por ejemplo), el marco la recuerda.
    fs::rename(root.join("otra/A.RAF"), d.path().join("A.RAF")).unwrap();
    assert_eq!(scan(&app, &root)["photos"], json!([]));
    let l = list();
    assert_eq!(l["layouts"][0]["doc"]["items"][1]["photo"], moved);
    assert_eq!(l["photos"][moved.as_str().unwrap()]["missing"], true);

    let (_, again) =
        save(json!({ "id": saved["id"], "rev": 1, "name": "Otro", "doc": doc(1, json!([])) }));
    assert_eq!(again["id"], saved["id"]);
    assert_eq!(list()["layouts"].as_array().unwrap().len(), 1);
    assert_eq!(list()["photos"], json!({}));
    // Con una foto que no existe no se guarda nada a medias.
    let unknown = doc(1, json!([item(&json!("nadie"), 0, 0, 100, 100)]));
    assert_eq!(
        save(json!({ "id": saved["id"], "rev": 2, "name": "Roto", "doc": unknown })).0,
        400
    );
    assert_eq!(list()["layouts"][0]["name"], "Otro");
    assert_eq!(
        save(json!({ "name": " ", "doc": doc(1, json!([])) })).0,
        400
    );
    assert_eq!(
        save(json!({ "id": 999, "rev": 1, "name": "x", "doc": doc(1, json!([])) })).0,
        409
    );
    let gone = json!({ "id": saved["id"] });
    assert_eq!(
        call(&app, "POST", "/api/layouts/delete", gone.clone()).0,
        200
    );
    assert_eq!(call(&app, "POST", "/api/layouts/delete", gone).0, 400);
    assert_eq!(list()["layouts"], json!([]));
}
#[test]
fn every_page_is_exported_in_its_own_folder() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    photo(&root.join("A.jpg"), 0);
    let original = fs::read(root.join("A.jpg")).unwrap();
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    let items = json!([
        item(&id, 200, 100, 400, 200),
        item(&Value::Null, 0, 0, 50, 50)
    ]);
    let (_, saved) = call(
        &app,
        "POST",
        "/api/layouts",
        json!({ "name": "Playa: 1/2", "doc": doc(2, items) }),
    );
    let go = |page: usize, dest: &std::path::Path, folder: &Value| {
        call(
            &app,
            "POST",
            "/api/export-layout",
            json!({ "id": saved["id"], "page": page, "dest": dest, "root": root, "folder": folder }),
        )
    };
    let (status, first) = go(0, &out, &Value::Null);
    assert_eq!(
        (status, &first["name"]),
        (200, &json!("Playa- 1-2_01.jpg")),
        "{first}"
    );
    assert_eq!(go(1, &out, &first["folder"]).1["name"], "Playa- 1-2_02.jpg");
    // Otra vez el mismo layout sustituye sus páginas, sin otra carpeta.
    fs::write(out.join("Playa- 1-2/Playa- 1-2_01.jpg"), "vieja").unwrap();
    let (_, second) = go(0, &out, &Value::Null);
    assert_eq!(second["name"], "Playa- 1-2_01.jpg");
    let inside = |folder: &str| fs::read_dir(out.join(folder)).unwrap().count();
    assert_eq!(inside("Playa- 1-2"), 2);
    assert!(
        fs::read(out.join("Playa- 1-2/Playa- 1-2_01.jpg"))
            .unwrap()
            .len()
            > 100
    );
    assert_eq!(fs::read_dir(&out).unwrap().count(), 1);
    assert!(first["path"].as_str().unwrap().ends_with("Playa- 1-2"));
    let img = develop::develop(
        &fs::read(out.join("Playa- 1-2/Playa- 1-2_02.jpg")).unwrap(),
        None,
        9999,
    )
    .unwrap();
    assert_eq!((img.w, img.h), (400, 500));
    assert!(near(pixel(&img, 390, 490), [255, 128, 0]));
    assert!(
        !near(pixel(&img, 5, 200), [255, 128, 0]),
        "la foto sigue en la segunda página"
    );
    assert_eq!(go(2, &out, &Value::Null).0, 400);
    assert_eq!(go(0, &root.join("dentro"), &Value::Null).0, 400);
    assert_eq!(fs::read(root.join("A.jpg")).unwrap(), original);
    // Si falta el archivo, se dice cuál y no se escribe la página.
    fs::remove_file(root.join("A.jpg")).unwrap();
    let (status, e) = go(0, &d.path().join("nueva"), &Value::Null);
    assert!(
        status >= 400 && e["error"].as_str().unwrap().contains('A'),
        "{e}"
    );
    assert!(!d.path().join("nueva").exists());
}
#[test]
fn exporting_again_only_replaces_its_own_files() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    photo(&root.join("A.jpg"), 0);
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    let save = |b: Value| call(&app, "POST", "/api/layouts", b).1;
    let items = || json!([item(&id, 0, 0, 400, 200)]);
    let go = |l: &Value, page: usize, folder: &Value| {
        let b = json!({ "id": l["id"], "page": page, "dest": out, "root": root, "folder": folder });
        let (status, r) = call(&app, "POST", "/api/export-layout", b);
        assert_eq!(status, 200, "{r}");
        r
    };
    // Una carpeta del usuario que se llama igual no se toca.
    fs::create_dir_all(out.join("Viaje")).unwrap();
    fs::write(out.join("Viaje/Viaje_01.jpg"), "mía").unwrap();
    let one = save(json!({ "name": "Viaje", "doc": doc(3, items()) }));
    let first = go(&one, 0, &Value::Null);
    assert_eq!(first["folder"], "Viaje 2");
    for page in [1, 2] {
        go(&one, page, &first["folder"]);
    }
    assert_eq!(go(&one, 0, &Value::Null)["folder"], "Viaje 2");
    // Tampoco la de otro layout con el mismo nombre.
    let two = save(json!({ "name": "Viaje", "doc": doc(1, items()) }));
    assert_eq!(go(&two, 0, &Value::Null)["folder"], "Viaje 3");
    // Lo que el usuario añada a la carpeta se queda, y se avisa de las páginas que sobran.
    fs::write(out.join("Viaje 2/Viaje 2_04.jpg"), "mía").unwrap();
    save(json!({ "id": one["id"], "rev": 1, "name": "Viaje", "doc": doc(2, items()) }));
    assert_eq!(go(&one, 0, &Value::Null)["old"], 1);
    save(json!({ "id": one["id"], "rev": 2, "name": "Viaje", "doc": doc(4, items()) }));
    let last = go(&one, 3, &json!("Viaje 2"));
    assert_eq!(
        (&last["name"], &last["old"]),
        (&json!("Viaje 2_04_2.jpg"), &json!(0))
    );
    for mine in ["Viaje/Viaje_01.jpg", "Viaje 2/Viaje 2_04.jpg"] {
        assert_eq!(
            fs::read(out.join(mine)).unwrap(),
            "mía".as_bytes(),
            "{mine}"
        );
    }
}
#[test]
fn folders_from_earlier_versions_are_reused() {
    let (d, app) = setup();
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    photo(&root.join("A.jpg"), 0);
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    let doc = doc(1, json!([item(&id, 0, 0, 400, 200)]));
    let l = call(
        &app,
        "POST",
        "/api/layouts",
        json!({ "name": "Viaje", "doc": doc }),
    )
    .1;
    let go = || {
        let b = json!({ "id": l["id"], "page": 0, "dest": out, "root": root });
        call(&app, "POST", "/api/export-layout", b).1["folder"].clone()
    };
    let forget = || {
        rusqlite::Connection::open(d.path().join("datos/library.db"))
            .unwrap()
            .execute("DELETE FROM layout_files", [])
            .unwrap();
    };
    assert_eq!(go(), "Viaje");
    forget();
    assert_eq!(go(), "Viaje", "todo lo que hay lo exportó la app");
    forget();
    fs::write(out.join("Viaje/nota.txt"), "mía").unwrap();
    assert_eq!(go(), "Viaje 2", "hay algo más en la carpeta");
}
#[test]
fn two_devices_do_not_overwrite_each_other() {
    let (_d, app) = setup();
    let save = |b: Value| call(&app, "POST", "/api/layouts", b);
    let (_, l) = save(json!({ "name": "Uno", "doc": doc(1, json!([])) }));
    assert_eq!(l["rev"], 1);
    let change = |name: &str, rev: Value| {
        save(json!({ "id": l["id"], "rev": rev, "name": name, "doc": doc(2, json!([])) }))
    };
    assert_eq!(change("Ordenador", json!(1)).1["rev"], 2);
    assert_eq!(change("Móvil", json!(1)).0, 409);
    assert_eq!(change("Sin revisión", Value::Null).0, 409);
    let saved = call(&app, "GET", "/api/layouts", json!(null)).1;
    assert_eq!(saved["layouts"][0]["name"], "Ordenador");
    assert_eq!(change("Móvil", json!(2)).1["rev"], 3);
}
#[test]
fn layouts_from_the_first_version_still_open() {
    let d = tempfile::tempdir().unwrap();
    let old = rusqlite::Connection::open(d.path().join("library.db")).unwrap();
    old.execute_batch("CREATE TABLE layouts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, updated INTEGER NOT NULL, doc TEXT NOT NULL)").unwrap();
    old.execute(
        "INSERT INTO layouts VALUES (7, 'Viejo', 1, ?)",
        [doc(2, json!([])).to_string()],
    )
    .unwrap();
    drop(old);
    let app = fuji_engine::api::App::new(d.path(), 0, None).unwrap();
    let l = call(&app, "GET", "/api/layouts", json!(null)).1["layouts"][0].clone();
    assert_eq!(
        (&l["id"], &l["name"], &l["rev"]),
        (&json!(7), &json!("Viejo"), &json!(1))
    );
}
#[test]
fn own_templates_are_kept_without_photos() {
    let (_d, app) = setup();
    let list = || call(&app, "GET", "/api/layouts", json!(null)).1["templates"].clone();
    let save = |b: Value| call(&app, "POST", "/api/templates", b);
    let mut page = doc(2, json!([item(&json!("una foto"), 40, 40, 700, 300)]));
    (page["margin"], page["gap"]) = (json!(7.5), json!(0));
    let (status, t) = save(json!({ "name": "  Mi   portada ", "doc": page }));
    assert_eq!(status, 200, "{t}");
    let saved = list()[0].clone();
    assert_eq!(
        (&saved["id"], &saved["name"]),
        (&t["id"], &json!("Mi portada"))
    );
    assert_eq!(
        (&saved["doc"]["margin"], &saved["doc"]["pages"]),
        (&json!(7.5), &json!(2))
    );
    assert_eq!(saved["doc"]["items"][0]["w"], 700);
    assert!(!saved.to_string().contains("una foto"));
    for bad in [
        json!({ "name": " ", "doc": page }),
        json!({ "name": "Vacía", "doc": doc(1, json!([])) }),
        json!({ "name": "Rota", "doc": {} }),
    ] {
        assert_eq!(save(bad).0, 400);
    }
    let gone = json!({ "id": t["id"] });
    assert_eq!(
        call(&app, "POST", "/api/templates/delete", gone.clone()).0,
        200
    );
    assert_eq!(call(&app, "POST", "/api/templates/delete", gone).0, 400);
    assert_eq!(list(), json!([]));
}
#[test]
fn a_layout_remembers_the_photos_chosen_for_it() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    for (name, day) in [("A", "01"), ("B", "02")] {
        put(
            &root.join(format!("{name}.RAF")),
            &raf(&quadrants(Some(&exif(
                &format!("2026:11:{day} 10:00:00"),
                640,
                6,
                &classic_chrome(),
            )))),
        );
    }
    let photos = scan(&app, &root)["photos"].clone();
    let (a, b) = (photos[0]["id"].clone(), photos[1]["id"].clone());
    let list = || call(&app, "GET", "/api/layouts", json!(null)).1;
    let save = |b: Value| call(&app, "POST", "/api/layouts", b);
    let empty = doc(3, json!([]));
    let (status, saved) =
        save(json!({ "name": "Playa", "doc": empty, "picks": [b, "no-existe", a] }));
    assert_eq!(status, 200, "{saved}");
    let l = list();
    assert_eq!(l["layouts"][0]["picks"], json!([b, a]));
    // Sus datos llegan aunque todavía no estén en ningún marco.
    assert!(l["photos"][a.as_str().unwrap()]["name"].is_string());
    // Guardar cambios, también desde una versión que no las conoce, no las pierde.
    let again = json!({ "id": saved["id"], "rev": saved["rev"], "name": "Playa", "doc": empty });
    assert_eq!(save(again).0, 200);
    assert_eq!(list()["layouts"][0]["picks"], json!([b, a]));
    // Un layout de antes no tiene ninguna.
    save(json!({ "name": "Otro", "doc": empty }));
    assert_eq!(list()["layouts"][0]["picks"], json!([]));
    let many: Vec<Value> = vec![a; 501];
    assert_eq!(
        save(json!({ "name": "Muchas", "doc": empty, "picks": many })).0,
        400
    );
    assert_eq!(list()["layouts"].as_array().unwrap().len(), 2);
}
