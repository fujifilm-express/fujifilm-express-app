use crate::support::*;
use fuji_engine::api::{Request, Response};
use serde_json::{Value, json};

#[test]
fn phone_needs_pairing_and_has_few_routes() {
    let (d, app) = setup();
    let ask = |method: &str, path: &str, body: Value, cookie: &str, host: &str| -> Response {
        app.mobile_request(&Request {
            method: method.into(),
            path: path.into(),
            body: body.to_string().into_bytes(),
            content_type: "application/json".into(),
            cookie: cookie.into(),
            host: host.into(),
            agent: "iPhone".into(),
            ..Default::default()
        })
    };
    let ip = "192.168.1.5:4171";
    assert_eq!(
        ask("GET", "/", json!(null), "", ip).status,
        503,
        "apagado por defecto"
    );
    let code = app.mobile.power(&app, true).unwrap()["code"]["value"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(ask("GET", "/", json!(null), "", ip).status, 200);
    for p in [
        "/api/photos",
        "/img/thumb/aaaaaaaaaaaaaaaaaaaa",
        "/api/nada",
    ] {
        for h in [ip, "localhost", "127.0.0.1"] {
            assert_eq!(
                ask("GET", p, json!(null), "fuji_device=x", h).status,
                401,
                "{p}"
            );
        }
    }
    assert_eq!(ask("GET", "/", json!(null), "", "malo.example").status, 403);
    let r = ask("POST", "/api/pair", json!({ "code": code }), "", ip);
    let cookie = r.cookie.unwrap();
    assert!(cookie.contains("HttpOnly; SameSite=Strict"));
    let cookie = cookie.split(';').next().unwrap();
    assert_eq!(
        ask("GET", "/api/photos", json!(null), cookie, ip).status,
        200
    );
    assert_eq!(
        ask("POST", "/api/pair", json!({ "code": code }), "", ip).status,
        403,
        "un solo uso"
    );
    for p in [
        "/api/scan",
        "/api/open",
        "/api/export",
        "/api/export-jpeg",
        "/api/export-canvas",
        "/api/export-layout",
        "/api/import/start",
        "/api/xraw/send",
        "/api/mobile/code",
        "/api/pick-folder",
        "/api/open-folder",
        "/api/exports/open",
        "/api/trash",
    ] {
        assert_eq!(ask("POST", p, json!({}), cookie, ip).status, 404, "{p}");
    }
    // Los layouts se editan desde el móvil, y sus páginas se le envían sin guardarlas en el ordenador.
    let doc = json!({ "w": 400, "h": 500, "pages": 1, "background": "#ffffff", "items": [] });
    let made = ask(
        "POST",
        "/api/layouts",
        json!({ "name": "Del móvil", "doc": doc }),
        cookie,
        ip,
    );
    assert_eq!(made.status, 200);
    let page = |query: &str, cookie: &str| {
        app.mobile_request(&Request {
            method: "GET".into(),
            path: "/layout".into(),
            query: query.into(),
            cookie: cookie.into(),
            host: ip.into(),
            ..Default::default()
        })
    };
    let jpeg = page("id=1&page=0", cookie);
    assert_eq!((jpeg.status, jpeg.kind), (200, "image/jpeg"));
    assert_eq!(page("id=1&page=1", cookie).status, 400);
    assert_eq!(page("id=1&page=0", "").status, 401);
    // Lo exportado se ve en el móvil por su número, junto lo de la misma tanda, y nada más del disco.
    let (root, out) = (d.path().join("fotos"), d.path().join("salida"));
    photo(&root.join("a.jpg"), 1);
    photo(&root.join("b.jpg"), 2);
    let v = scan(&app, &root);
    let export = |n: usize, lot: &str| {
        let b = json!({ "id": v["photos"][n]["id"], "dest": out, "root": root, "lot": lot });
        assert_eq!(call(&app, "POST", "/api/export-jpeg", b).0, 200);
    };
    export(0, "1");
    export(1, "1");
    export(0, "2");
    let sent = || -> Value {
        serde_json::from_slice(&ask("GET", "/api/exports", json!(null), cookie, ip).body).unwrap()
    };
    let names = |l: &Value| -> Vec<String> {
        l["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["name"].as_str().unwrap().to_owned())
            .collect()
    };
    let l = sent();
    assert_eq!(l.as_array().unwrap().len(), 2);
    assert_eq!(
        (names(&l[0]), names(&l[1])),
        (vec!["a_2.jpg".into()], vec!["a.jpg".into(), "b.jpg".into()])
    );
    assert!(!l.to_string().contains("salida"), "sin rutas");
    // Cada JPEG recuerda sus fotos, para poder escribir su texto con la receta.
    let first = &v["photos"][0]["id"];
    assert_eq!(l[0]["items"][0]["photos"], json!([first]));
    assert_eq!(l[1]["items"][1]["photos"], json!([v["photos"][1]["id"]]));
    let tail = ask(
        "POST",
        "/api/caption",
        json!({ "tail": " #fujifilm " }),
        cookie,
        ip,
    );
    assert_eq!(tail.status, 200);
    assert_eq!(app.lib.caption().unwrap(), json!({ "tail": "#fujifilm" }));
    let get = |query: &str, cookie: &str| {
        app.mobile_request(&Request {
            method: "GET".into(),
            path: "/export".into(),
            query: query.into(),
            cookie: cookie.into(),
            host: ip.into(),
            ..Default::default()
        })
    };
    let id = &l[0]["items"][0]["id"];
    let whole = get(&format!("id={id}"), cookie);
    assert_eq!(whole.body, std::fs::read(out.join("a_2.jpg")).unwrap());
    let small = get(&format!("id={id}&small=1"), cookie);
    assert_eq!((small.status, small.kind), (200, "image/jpeg"));
    assert_eq!(get(&format!("id={id}"), "").status, 401);
    assert_eq!(get("id=99", cookie).status, 404);
    std::fs::remove_file(out.join("a_2.jpg")).unwrap();
    assert_eq!(sent().as_array().unwrap().len(), 1);
    assert_eq!(get(&format!("id={id}"), cookie).status, 404);
    app.mobile.new_code().unwrap();
    let good = app.mobile.status(&app.lib).unwrap()["code"]["value"]
        .as_str()
        .unwrap()
        .to_owned();
    let bad = if good == "000000" { "111111" } else { "000000" };
    for _ in 0..5 {
        assert_eq!(
            ask("POST", "/api/pair", json!({ "code": bad }), "", ip).status,
            403
        );
    }
    assert_eq!(
        ask("POST", "/api/pair", json!({ "code": good }), "", ip).status,
        403,
        "bloqueado"
    );
    let id = app.mobile.status(&app.lib).unwrap()["devices"][0]["id"].as_i64();
    app.mobile.forget(&app.lib, id).unwrap();
    assert_eq!(
        ask("GET", "/api/photos", json!(null), cookie, ip).status,
        401
    );
    app.mobile.power(&app, false).unwrap();
}

#[test]
fn the_phone_tries_a_look_applies_it_and_goes_back() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    photo(&root.join("a.jpg"), 1);
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    let own = json!({ "exposure": 1, "turns": 1 });
    call(&app, "POST", "/api/edit", json!({ "id": id, "edit": own }));
    let look = json!({ "name": "Oscuro", "edit": { "exposure": -2 } });
    let look = call(&app, "POST", "/api/looks", look).1["id"].clone();
    let code = app.mobile.power(&app, true).unwrap()["code"]["value"].clone();
    let ask = |method: &str, path: &str, query: &str, body: Value, cookie: &str| {
        app.mobile_request(&Request {
            method: method.into(),
            path: path.into(),
            query: query.into(),
            body: body.to_string().into_bytes(),
            content_type: "application/json".into(),
            cookie: cookie.into(),
            host: "192.168.1.5:4171".into(),
            ..Default::default()
        })
    };
    let pair = ask("POST", "/api/pair", "", json!({ "code": code }), "");
    let cookie = pair.cookie.unwrap();
    let cookie = cookie.split(';').next().unwrap();
    let read = |r: Response| -> Value { serde_json::from_slice(&r.body).unwrap() };
    let photo = format!("photo={}", id.as_str().unwrap());
    let worn = || read(ask("GET", "/api/look", &photo, json!(null), cookie))["look"].clone();
    let view = |n: &Value| {
        ask(
            "GET",
            "/look",
            &format!("{photo}&look={n}"),
            json!(null),
            cookie,
        )
    };
    // El retoque hecho a mano no es ningún estilo, y probar no cambia nada.
    assert_eq!(worn(), json!(null));
    let light = |r: Response| {
        assert_eq!((r.status, r.kind), (200, "image/jpeg"));
        let img = fuji_engine::develop::develop(&r.body, None, 400).unwrap();
        img.px.iter().map(|&x| x as u64).sum::<u64>() / img.px.len() as u64
    };
    assert!(light(view(&look)) + 10 < light(view(&json!(0))));
    assert_eq!(worn(), json!(null));
    assert_eq!(view(&json!(99)).status, 404);
    assert_eq!(ask("GET", "/look", &photo, json!(null), "").status, 401);
    // Aplicarlo respeta el giro, y deshacer devuelve lo que había.
    let looks = read(ask("GET", "/api/looks", "", json!(null), cookie));
    let paste = json!({ "photos": [id], "edit": looks["looks"][0]["edit"] });
    let done = read(ask("POST", "/api/edit/paste", "", paste, cookie));
    assert_eq!(worn(), look);
    assert_eq!(done["before"][0]["edit"], own);
    let none = json!({ "photos": [id], "edit": {} });
    ask("POST", "/api/edit/paste", "", none, cookie);
    assert_eq!(worn(), json!(0));
    ask("POST", "/api/edit", "", done["before"][0].clone(), cookie);
    let list = read(ask("GET", "/api/photos", "", json!(null), cookie));
    assert_eq!(list["photos"][0]["edit"], own);
}
