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
