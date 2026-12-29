use crate::support::*;
use fuji_engine::api::{Request, Response};
use serde_json::{Value, json};

#[test]
fn phone_needs_pairing_and_has_few_routes() {
    let (_d, app) = setup();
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
