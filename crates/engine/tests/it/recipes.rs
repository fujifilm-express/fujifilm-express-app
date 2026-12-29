use crate::support::*;
use fuji_engine::{exif, recipe};
use serde_json::{Value, json};
use std::collections::HashSet;

#[test]
fn recipe_signature_matches_existing_libraries() {
    let r = recipe::build(&settings()).unwrap();
    assert_eq!(
        recipe::signature(&r),
        r#"[["clarity",0],["color",4],["colorChrome","Strong"],["colorChromeBlue","Off"],["dynamicRange","DR400"],["grain","Weak Small"],["highlight",-1.5],["monoMagentaGreen",null],["monoWarmCool",null],["noiseReduction",-4],["shadow",0],["sharpness",0],["simulation","Classic Chrome"],["wbBlue",-5],["wbRed",1],["whiteBalance","5200K"]]"#
    );
    for (k, v) in [
        ("whiteBalance", json!("99K")),
        ("color", json!(9)),
        ("grain", json!("Medio")),
        ("highlight", json!(0.3)),
    ] {
        let mut s = settings();
        s[k] = v;
        assert!(recipe::build(&s).is_err(), "{k}");
    }
}

/// `ui/tests/options.test.js` usa el mismo fichero: una receta pegada en la interfaz debe reconocer las fotos de la cámara.
#[test]
fn a_pasted_recipe_is_the_one_the_camera_writes() {
    let f: Value =
        serde_json::from_str(include_str!("../../../../ui/tests/fixtures/recipe.json")).unwrap();
    let pasted = recipe::build(&f["settings"]).unwrap();
    let jpeg = quadrants(Some(&exif(
        "2026:11:02 10:00:00",
        640,
        1,
        &classic_chrome(),
    )));
    let camera = recipe::from_maker(&exif::parse(&jpeg).maker.unwrap()).unwrap();
    assert_eq!(recipe::signature(&pasted), recipe::signature(&camera));
    assert_eq!(recipe::default_name(&camera), "Classic Chrome · R+1 B−5");
}
#[test]
fn black_and_white_comes_from_another_tag() {
    let notes = vec![(0x1003, 3, vec![0x501]), (0x1401, 3, vec![0])];
    let read = |n| exif::parse(&quadrants(Some(&exif("2026:11:02 10:00:00", 640, 1, n)))).maker;
    let r = recipe::from_maker(&read(&notes).unwrap()).unwrap();
    assert_eq!(
        (&r["simulation"], &r["color"]),
        (&json!("Acros+R"), &Value::Null)
    );
    assert!(exif::parse(&quadrants(None)).maker.is_none());
}
#[test]
fn a_range_lowered_by_iso_belongs_to_its_recipe() {
    let full = recipe::build(&settings()).unwrap();
    let mut low = full.clone();
    low.insert("dynamicRange".into(), json!("DR100"));
    let known = HashSet::from([recipe::signature(&full)]);
    assert_eq!(
        recipe::intended_signature(&low, Some(160), &known),
        recipe::signature(&full)
    );
    // Con ISO suficiente fue una elección, y sin receta conocida no se inventa.
    assert_eq!(
        recipe::intended_signature(&low, Some(640), &known),
        recipe::signature(&low)
    );
    assert_eq!(
        recipe::intended_signature(&low, Some(160), &HashSet::new()),
        recipe::signature(&low)
    );
}
#[test]
fn recipes_are_saved_edited_and_deleted() {
    let (d, app) = setup();
    let with = |k: &str, v: Value| {
        let mut s = settings();
        s[k] = v;
        s
    };
    let save = |name: &str, s: Value, replaces: Option<&str>| {
        call(
            &app,
            "POST",
            "/api/recipes",
            json!({ "name": name, "settings": s, "replaces": replaces }),
        )
    };
    let sig = |r: (u16, Value)| {
        assert_eq!(r.0, 200, "{}", r.1);
        r.1["signature"].as_str().unwrap().to_owned()
    };
    let one = sig(save("Uno", settings(), None));
    assert_eq!(save("Dos", settings(), None).0, 400, "mismos ajustes");
    assert_eq!(
        save(" ", with("color", json!(1)), None).0,
        400,
        "sin nombre"
    );
    call(
        &app,
        "POST",
        "/api/slot",
        json!({ "slot": 6, "signature": one }),
    );
    let two = sig(save("Uno b", with("color", json!(2)), Some(&one)));
    let slots = call(&app, "GET", "/api/slots", json!(null)).1;
    assert_eq!(
        (
            slots.as_array().unwrap().len(),
            &slots[0]["signature"],
            &slots[0]["name"]
        ),
        (1, &json!(two), &json!("Uno b"))
    );
    // Con fotos ya no se puede cambiar.
    let root = d.path().join("fotos");
    put(
        &root.join("A.RAF"),
        &raf(&quadrants(Some(&exif(
            "2026:11:02 10:00:00",
            640,
            1,
            &classic_chrome(),
        )))),
    );
    let v = scan(&app, &root);
    let used = v["recipes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["count"] == 1)
        .unwrap()["signature"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(save("x", with("color", json!(0)), Some(&used)).0, 400);
    // Sin nombre ni fotos deja de existir, también en C1–C7.
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/recipe",
            json!({ "signature": two, "name": "" })
        )
        .0,
        200
    );
    assert_eq!(call(&app, "GET", "/api/slots", json!(null)).1, json!([]));
}
#[test]
fn slots_fill_swap_and_warn() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    let near = {
        let mut n = classic_chrome();
        n[0].2 = vec![3];
        n
    }; // solo cambia la nitidez
    let other = vec![(0x1401, 3, vec![0x200])];
    for (i, n) in [
        &classic_chrome(),
        &classic_chrome(),
        &classic_chrome(),
        &near,
        &near,
        &other,
    ]
    .iter()
    .enumerate()
    {
        put(
            &root.join(format!("F{i}.RAF")),
            &raf(&quadrants(Some(&exif("2026:11:02 10:00:00", 640, 1, n)))),
        );
    }
    let v = scan(&app, &root);
    let sig = |count: i64| {
        v["recipes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["count"] == count)
            .unwrap()["signature"]
            .clone()
    };
    let (a, a2, b) = (sig(3), sig(2), sig(1));
    let set = |slot: i64, s: &Value| {
        call(
            &app,
            "POST",
            "/api/slot",
            json!({ "slot": slot, "signature": s }),
        )
    };
    let layout = |v: &Value| {
        v.as_array()
            .unwrap()
            .iter()
            .map(|s| (s["slot"].as_i64().unwrap(), s["signature"].clone()))
            .collect::<Vec<_>>()
    };
    let v = call(&app, "POST", "/api/slots/fill", json!({ "root": root })).1;
    assert_eq!(
        layout(&v),
        [(1, a.clone()), (2, b.clone())],
        "se salta la casi igual"
    );
    assert_eq!(
        layout(&set(1, &b).1),
        [(1, b.clone()), (2, a.clone())],
        "se intercambian"
    );
    assert_eq!(layout(&set(5, &b).1), [(2, a.clone()), (5, b.clone())]);
    let v = set(3, &a2).1;
    assert_eq!(v[1]["similar"], "Casi igual que C2: solo cambia nitidez 0");
    assert_eq!(layout(&set(2, &Value::Null).1), [(3, a2), (5, b)]);
    assert_eq!((set(8, &a).0, set(1, &json!("inventada")).0), (400, 400));
}
