use fuji_core::{api::{App, Request, Response}, develop, library::{Library, convert_wsl_paths}, recipe, xmp, xraw};
use serde_json::{Value, json};
use std::{fs, path::Path, sync::Arc, thread::sleep, time::Duration};

fn call(app: &Arc<App>, method: &str, path: &str, body: Value) -> (u16, Value) {
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let r = app.desktop_request(&Request { method: method.into(), path: path.into(), query: query.into(), body: body.to_string().into_bytes(), content_type: "application/json".into(), ..Default::default() });
    (r.status, serde_json::from_slice(&r.body).unwrap_or(Value::Null))
}
fn setup() -> (tempfile::TempDir, Arc<App>) { let d = tempfile::tempdir().unwrap(); let a = App::new(&d.path().join("datos"), 0, None).unwrap(); (d, a) }
fn photo(file: &Path, seed: u8) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let px: Vec<u8> = (0..300 * 200 * 3).map(|i| (i as u32 * 7 / 90) as u8 ^ seed).collect();
    fs::write(file, develop::Rgb { w: 300, h: 200, px }.jpeg(90, true, None).unwrap()).unwrap();
}
fn settle(app: &Arc<App>, path: &str, busy: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..500 { let v = call(app, "GET", path, json!(null)).1; if !busy(&v) { return v; } sleep(Duration::from_millis(10)); }
    panic!("no termina: {path}")
}
fn scan(app: &Arc<App>, root: &Path) -> Value {
    let r = root.to_str().unwrap();
    assert_eq!(call(app, "POST", "/api/scan", json!({ "path": r })).0, 200);
    settle(app, "/api/status", |v| v["running"] == true);
    let (_, v) = call(app, "GET", &format!("/api/photos?root={}", r.replace('\\', "%5C").replace(':', "%3A")), json!(null));
    v
}
fn settings() -> Value { json!({ "simulation": "Classic Chrome", "monoWarmCool": 0, "monoMagentaGreen": 0, "grain": "Weak Small", "colorChrome": "Strong", "colorChromeBlue": "Off", "whiteBalance": "5200K",
    "wbRed": 1, "wbBlue": -5, "dynamicRange": "DR400", "highlight": -1.5, "shadow": 0, "color": 4, "sharpness": 0, "noiseReduction": -4, "clarity": 0 }) }

#[test]
fn recipe_signature_matches_existing_libraries() {
    let r = recipe::build(&settings()).unwrap();
    assert_eq!(recipe::signature(&r), r#"[["clarity",0],["color",4],["colorChrome","Strong"],["colorChromeBlue","Off"],["dynamicRange","DR400"],["grain","Weak Small"],["highlight",-1.5],["monoMagentaGreen",null],["monoWarmCool",null],["noiseReduction",-4],["shadow",0],["sharpness",0],["simulation","Classic Chrome"],["wbBlue",-5],["wbRed",1],["whiteBalance","5200K"]]"#);
    for (k, v) in [("whiteBalance", json!("99K")), ("color", json!(9)), ("grain", json!("Medio")), ("highlight", json!(0.3))] { let mut s = settings(); s[k] = v; assert!(recipe::build(&s).is_err(), "{k}"); }
}
#[test]
fn edits_are_cleaned_and_applied() {
    assert_eq!(develop::clean(&json!({ "exposure": 0, "turns": 4 })).unwrap(), None);
    let e = develop::clean(&json!({ "exposure": 9, "angle": 1.04, "turns": -1, "crop": { "x": 0.9, "y": 0, "w": 0.5, "h": 0.5 } })).unwrap().unwrap();
    assert_eq!(Value::Object(e), json!({ "exposure": 2, "angle": 1, "turns": 3, "crop": { "x": 0.5, "y": 0, "w": 0.5, "h": 0.5 } }).as_object().cloned().map(Value::Object).unwrap());
    let px = vec![100u8; 300 * 200 * 3];
    let j = develop::Rgb { w: 300, h: 200, px }.jpeg(95, true, None).unwrap();
    let e = develop::clean(&json!({ "exposure": 1, "turns": 1, "crop": { "x": 0, "y": 0, "w": 0.5, "h": 0.5 } })).unwrap();
    let out = develop::develop(&j, e.as_ref(), 10_000).unwrap();
    assert_eq!((out.w, out.h), (100, 150));
    assert!(out.px[0] > 125, "la exposición aclara");
}
#[test]
fn library_keeps_annotations_when_files_move() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    photo(&root.join("2026/a.jpg"), 1); photo(&root.join("b.jpg"), 2);
    let v = scan(&app, &root);
    let id = |v: &Value, n: &str| v["photos"].as_array().unwrap().iter().find(|p| p["name"] == n).map(|p| p["id"].as_str().unwrap().to_owned());
    let (a, b) = (id(&v, "a").unwrap(), id(&v, "b").unwrap());
    assert_eq!(call(&app, "POST", "/api/rate", json!({ "id": b, "rating": 4 })).0, 200);
    assert_eq!(call(&app, "POST", "/api/rate", json!({ "id": b, "rating": 9 })).0, 400);
    let (_, album) = call(&app, "POST", "/api/albums", json!({ "name": "Playa" }));
    assert_eq!(call(&app, "POST", "/api/albums/photos", json!({ "id": album["id"], "photos": [a, b], "add": true })).1["changed"], 2);
    assert_eq!(call(&app, "POST", "/api/albums", json!({ "name": "playa" })).0, 400);
    assert_eq!(call(&app, "POST", "/api/tags", json!({ "photos": [b], "tag": " Sol  y mar ", "add": true })).0, 200);
    fs::rename(root.join("b.jpg"), root.join("c.txt")).unwrap();
    assert!(id(&scan(&app, &root), "b").is_none());
    fs::rename(root.join("c.txt"), root.join("b.jpg")).unwrap();
    let v = scan(&app, &root);
    let p = v["photos"].as_array().unwrap().iter().find(|p| p["name"] == "b").unwrap();
    assert_eq!((&p["rating"], &p["tags"], p["albums"].as_array().unwrap().len()), (&json!(4), &json!(["Sol y mar"]), 1));
    let img = app.desktop_request(&Request { method: "GET".into(), path: format!("/img/thumb/{a}"), ..Default::default() });
    assert_eq!((img.status, &img.body[..2]), (200, &[0xff, 0xd8][..]));
}
#[test]
fn export_never_overwrites_nor_enters_the_collection() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    photo(&root.join("a.jpg"), 1);
    let id = scan(&app, &root)["photos"][0]["id"].clone();
    let go = |dest: &Path| call(&app, "POST", "/api/export-jpeg", json!({ "id": id, "dest": dest, "root": root, "quality": 92, "maxSize": null }));
    assert_eq!((go(&d.path().join("sal")).1["name"].clone(), go(&d.path().join("sal")).1["name"].clone()), (json!("a.jpg"), json!("a_2.jpg")));
    assert_eq!(go(&root.join("dentro")).0, 400);
    assert!(!root.join("dentro").exists());
}
#[test]
fn sidecar_keeps_other_data() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join("a.xmp");
    xmp::write_rating(&f, 3).unwrap();
    assert_eq!(xmp::read_rating(&f), Some(3));
    fs::write(&f, r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="r"><rdf:Description rdf:about="" xmlns:crs="c" crs:Exposure="+1"/></rdf:RDF></x:xmpmeta>"#).unwrap();
    xmp::write_rating(&f, 5).unwrap();
    let t = fs::read_to_string(&f).unwrap();
    assert!(t.contains(r#"crs:Exposure="+1""#) && xmp::read_rating(&f) == Some(5) && d.path().join("a.xmp_original").exists());
    xmp::write_rating(&f, -1).unwrap();
    assert_eq!(xmp::read_rating(&f), Some(-1));
    fs::write(&f, "otra cosa").unwrap();
    assert!(xmp::write_rating(&f, 2).is_err());
    assert_eq!(fs::read_to_string(&f).unwrap(), "otra cosa");
}
#[test]
fn importer_verifies_skips_and_renames() {
    let (d, app) = setup();
    let (card, dest, backup) = (d.path().join("sd"), d.path().join("dst"), d.path().join("bak"));
    for p in [&dest, &backup] { fs::create_dir(p).unwrap(); }
    for (i, n) in ["DSCF1.JPG", "DSCF2.JPG", "DSCF3.JPG"].iter().enumerate() {
        photo(&card.join("DCIM/100_FUJI").join(n), i as u8);
        fs::File::options().write(true).open(card.join("DCIM/100_FUJI").join(n)).unwrap().set_modified(std::time::UNIX_EPOCH + Duration::from_secs(1_790_000_000)).unwrap();
    }
    fs::write(card.join("DCIM/100_FUJI/V.MOV"), "v").unwrap();
    let read = || { assert_eq!(call(&app, "POST", "/api/import/read", json!({ "source": card, "dest": dest, "backup": backup })).0, 200); settle(&app, "/api/import", |v| v["phase"] == "reading") };
    let s = read();
    assert_eq!((&s["phase"], &s["others"]["MOV"], &s["days"][0]["fresh"]), (&json!("ready"), &json!(1), &json!(3)));
    let day = s["days"][0]["day"].as_str().unwrap().to_owned();
    let folder = Path::new(&day[..4]).join(&day);
    fs::create_dir_all(dest.join(&folder)).unwrap();
    fs::write(dest.join(&folder).join("DSCF1.JPG"), "otra foto").unwrap(); // choque de nombre
    assert_eq!(read()["days"][0]["doubtful"], true);
    assert_eq!(call(&app, "POST", "/api/import/start", json!({ "days": [day] })).0, 200);
    let s = settle(&app, "/api/import", |v| v["phase"] == "copying");
    assert_eq!((&s["copied"], &s["errors"]), (&json!(3), &json!([])));
    assert_eq!(fs::read(dest.join(&folder).join("DSCF1_2.JPG")).unwrap(), fs::read(card.join("DCIM/100_FUJI/DSCF1.JPG")).unwrap());
    assert_eq!(fs::read_to_string(dest.join(&folder).join("DSCF1.JPG")).unwrap(), "otra foto");
    assert!(backup.join(&folder).join("DSCF3.JPG").exists());
    fs::remove_file(dest.join(&folder).join("DSCF2.JPG")).unwrap(); // un descarte no vuelve
    assert_eq!((&read()["days"][0]["fresh"], &read()["days"][0]["known"]), (&json!(0), &json!(3)));
    assert!(fs::read_dir(dest.join(&folder)).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().contains("fujipart")));
    assert_eq!(call(&app, "POST", "/api/import/read", json!({ "source": card, "dest": card.join("DCIM"), "backup": "" })).0, 400);
}
#[test]
fn phone_needs_pairing_and_has_few_routes() {
    let (_d, app) = setup();
    let ask = |method: &str, path: &str, body: Value, cookie: &str, host: &str| -> Response {
        app.mobile_request(&Request { method: method.into(), path: path.into(), body: body.to_string().into_bytes(), content_type: "application/json".into(), cookie: cookie.into(), host: host.into(), agent: "iPhone".into(), ..Default::default() })
    };
    let ip = "192.168.1.5:4171";
    assert_eq!(ask("GET", "/", json!(null), "", ip).status, 503, "apagado por defecto");
    let code = app.mobile.power(&app, true).unwrap()["code"]["value"].as_str().unwrap().to_owned();
    assert_eq!(ask("GET", "/", json!(null), "", ip).status, 200);
    for p in ["/api/photos", "/img/thumb/aaaaaaaaaaaaaaaaaaaa", "/api/nada"] { for h in [ip, "localhost", "127.0.0.1"] { assert_eq!(ask("GET", p, json!(null), "fuji_device=x", h).status, 401, "{p}"); } }
    assert_eq!(ask("GET", "/", json!(null), "", "malo.example").status, 403);
    let r = ask("POST", "/api/pair", json!({ "code": code }), "", ip);
    let cookie = r.cookie.unwrap();
    assert!(cookie.contains("HttpOnly; SameSite=Strict"));
    let cookie = cookie.split(';').next().unwrap();
    assert_eq!(ask("GET", "/api/photos", json!(null), cookie, ip).status, 200);
    assert_eq!(ask("POST", "/api/pair", json!({ "code": code }), "", ip).status, 403, "un solo uso");
    for p in ["/api/scan", "/api/open", "/api/export", "/api/export-jpeg", "/api/import/start", "/api/xraw/send", "/api/mobile/code", "/api/pick-folder"] { assert_eq!(ask("POST", p, json!({}), cookie, ip).status, 404, "{p}"); }
    app.mobile.new_code().unwrap();
    let good = app.mobile.status(&app.lib).unwrap()["code"]["value"].as_str().unwrap().to_owned();
    let bad = if good == "000000" { "111111" } else { "000000" };
    for _ in 0..5 { assert_eq!(ask("POST", "/api/pair", json!({ "code": bad }), "", ip).status, 403); }
    assert_eq!(ask("POST", "/api/pair", json!({ "code": good }), "", ip).status, 403, "bloqueado");
    let id = app.mobile.status(&app.lib).unwrap()["devices"][0]["id"].as_i64();
    app.mobile.forget(&app.lib, id).unwrap();
    assert_eq!(ask("GET", "/api/photos", json!(null), cookie, ip).status, 401);
    app.mobile.power(&app, false).unwrap();
}
#[test]
fn wsl_library_is_converted_without_losing_annotations() {
    let d = tempfile::tempdir().unwrap();
    let lib = Library::open(d.path()).unwrap();
    let db = lib.db();
    db.execute_batch("INSERT INTO photos (id, stem, file, raf, size, mtime, warnings, rating) VALUES ('viejo', '/mnt/c/Fotos/2026/A', '/mnt/c/Fotos/2026/A.RAF', '/mnt/c/Fotos/2026/A.RAF', 1, 1, '[]', 5);
      INSERT INTO albums (id, name) VALUES (1, 'x'); INSERT INTO album_photos VALUES (1, 'viejo'); INSERT INTO photo_tags VALUES ('viejo', 't'); INSERT INTO edits VALUES ('viejo', '{}');").unwrap();
    assert_eq!(convert_wsl_paths(&db).unwrap(), 1);
    let row: (String, String, i64) = db.query_row("SELECT stem, raf, rating FROM photos p JOIN album_photos a ON a.photo = p.id JOIN photo_tags t ON t.photo = p.id JOIN edits e ON e.photo = p.id", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
    assert_eq!(row, (r"C:\Fotos\2026\A".into(), r"C:\Fotos\2026\A.RAF".into(), 5));
    assert_eq!(convert_wsl_paths(&db).unwrap(), 0);
}
#[test]
fn xraw_profile_changes_only_the_recipe() {
    let r = recipe::build(&settings()).unwrap();
    let tags = xraw::values(&r).unwrap().0.iter().map(|(t, _)| format!("<{t}>x</{t}>\r\n")).collect::<String>().replace("<ColorChromeBlue>x</ColorChromeBlue>", "<ColorChromeBlue/>");
    let base = format!("\u{feff}<ConversionProfile><PropertyGroup device=\"X-T4\" label=\"p\">\r\n<SerialNumber>ABC</SerialNumber><IOPCode>FF</IOPCode><SourceFileName>D.RAF</SourceFileName>{tags}<HDR/></PropertyGroup></ConversionProfile>");
    let (xml, _) = xraw::build(&base, "Mar & \"sol\" $1", &r).unwrap();
    for want in ["label=\"Mar &amp; &quot;sol&quot; $1\"", "<SerialNumber>ABC</SerialNumber>", "<FilmSimulation>Classic</FilmSimulation>", "<WBColorTemp>5200K</WBColorTemp>", "<HighlightTone>-1.5</HighlightTone>", "<ColorChromeBlue>OFF</ColorChromeBlue>", "<DynamicRange>400</DynamicRange>", "<SourceFileName/>"] { assert!(xml.contains(want), "{want}"); }
    assert!(!xml.contains(">x<"));
    let mut p = settings(); p["dynamicRange"] = json!("Prioridad Auto");
    assert!(xraw::values(&recipe::build(&p).unwrap()).is_err());
}
