//! C1–C7 por USB contra una X-T4 simulada con las rarezas documentadas: rechaza el color en blanco y negro, la
//! temperatura sin Kelvin y el rango dinámico con prioridad, y lee el grano desactivado como 7.
use fuji_engine::{
    error::{Result, err},
    library::Library,
    presets::{Link, Port, Presets, camera_name, encode},
    recipe,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

type Slot = BTreeMap<u16, Vec<u8>>;
struct Body {
    model: &'static str,
    firmware: &'static str,
    cursor: u16,
    slots: Vec<Slot>,
    /// Escrituras aceptadas, sin contar el cursor.
    writes: Vec<(u16, u16)>,
    /// Ajuste que rechaza siempre.
    reject: Option<u16>,
    /// Ajuste que dice aceptar y no cambia.
    ignore: Option<u16>,
    /// Se desconecta tras tantas escrituras.
    cut_after: Option<usize>,
    usb_mode: bool,
}
#[derive(Clone)]
struct Fake(Arc<Mutex<Body>>);

fn text(s: &str) -> Vec<u8> {
    let u: Vec<u16> = s.encode_utf16().chain([0]).collect();
    [
        vec![u.len() as u8],
        u.iter().flat_map(|c| c.to_le_bytes()).collect(),
    ]
    .concat()
}
fn camera() -> Fake {
    let slot = |n: u16| {
        let mut s: Slot = [
            (0xD190, 100),
            (0xD191, 0),
            (0xD192, 1),
            (0xD193, 0),
            (0xD194, 0),
            (0xD195, 6),
            (0xD196, 1),
            (0xD197, 1),
            (0xD199, 2),
            (0xD19A, n),
            (0xD19B, 0),
            (0xD19C, 5600),
            (0xD19D, 0),
            (0xD19E, 0),
            (0xD19F, 30),
            (0xD1A0, 0),
            (0xD1A1, 0x2000),
            (0xD1A2, 0u16),
        ]
        .into_iter()
        .map(|(p, v)| (p, v.to_le_bytes().to_vec()))
        .collect();
        s.insert(0xD18D, text(&format!("Vieja {n}")));
        s
    };
    Fake(Arc::new(Mutex::new(Body {
        model: "X-T4",
        firmware: "2.12",
        cursor: 1,
        slots: (1..=7).map(slot).collect(),
        writes: vec![],
        reject: None,
        ignore: None,
        cut_after: None,
        usb_mode: true,
    })))
}
impl Port for Fake {
    fn open(&self) -> Result<Option<Box<dyn Link>>> {
        Ok(Some(Box::new(self.clone())))
    }
}
struct Nobody;
impl Port for Nobody {
    fn open(&self) -> Result<Option<Box<dyn Link>>> {
        Ok(None)
    }
}
impl Link for Fake {
    fn command(&mut self, op: u16, params: &[u32], data: Option<&[u8]>) -> Result<(u16, Vec<u8>)> {
        let b = &mut *self.0.lock().unwrap();
        let (ok, no) = (0x2001, 0x200A);
        let p = params.first().copied().unwrap_or(0) as u16;
        let at = b.cursor as usize - 1;
        Ok(match (op, data) {
            (0x1001, None) => {
                let mut d = vec![0; 8];
                d.extend(text("ext"));
                d.extend([0; 2]);
                for n in [2u32, 0, 1, 0, 0] {
                    d.extend(n.to_le_bytes());
                    d.extend(vec![0; n as usize * 2]);
                }
                for t in ["FUJIFILM", b.model, b.firmware, "SERIE-SECRETA"] {
                    d.extend(text(t));
                }
                (ok, d)
            }
            (0x1015, None) if !b.usb_mode => (no, vec![]),
            (0x1015, None) if p == 0xD18C => (ok, b.cursor.to_le_bytes().to_vec()),
            (0x1015, None) => b.slots[at]
                .get(&p)
                .map_or((no, vec![]), |v| (ok, v.clone())),
            (0x1016, Some(d)) if p == 0xD18C => {
                b.cursor = u16::from_le_bytes([d[0], d[1]]);
                (ok, vec![])
            }
            (0x1016, Some(d)) => {
                if b.cut_after.is_some_and(|n| b.writes.len() >= n) {
                    return err("cable");
                }
                let v = if p == 0xD18D {
                    0
                } else {
                    u16::from_le_bytes([d[0], d[1]])
                };
                let s = &mut b.slots[at];
                let now = |p: u16| u16::from_le_bytes([s[&p][0], s[&p][1]]);
                let mono = matches!(now(0xD192), 6..=10 | 12..=15);
                let refused = b.reject == Some(p)
                    || !s.contains_key(&p)
                    || (p == 0xD19F && mono)
                    || (p == 0xD19C && now(0xD199) != 0x8007)
                    || (matches!(p, 0xD190 | 0xD19D | 0xD19E) && now(0xD191) != 0)
                    || (p == 0xD195 && !(1..=5).contains(&v));
                if refused {
                    return Ok((0x201C, vec![]));
                }
                b.writes.push((p, v));
                if b.ignore != Some(p) {
                    let kept = if (p, v) == (0xD195, 1) {
                        vec![7, 0]
                    } else {
                        d.to_vec()
                    };
                    s.insert(p, kept);
                }
                (ok, vec![])
            }
            _ => (0x2005, vec![]),
        })
    }
}

fn settings(change: Value) -> recipe::Recipe {
    let mut v = json!({
        "simulation": "Classic Chrome", "dynamicRange": "DR400", "whiteBalance": "5200K", "wbRed": 1, "wbBlue": -5,
        "grain": "Weak Small", "colorChrome": "Strong", "colorChromeBlue": "Weak", "highlight": -1.5, "shadow": -2,
        "color": 4, "sharpness": -2, "noiseReduction": -4, "clarity": -3, "monoWarmCool": 0, "monoMagentaGreen": 0
    });
    for (k, x) in change.as_object().unwrap() {
        v[k] = x.clone();
    }
    recipe::build(&v).unwrap()
}
/// Biblioteca con esas recetas planificadas, y la cámara.
fn desk(dir: &Path, cam: &Fake, plan: &[(u8, &str, Value)]) -> (Library, Presets) {
    let lib = Library::open(&dir.join("datos")).unwrap();
    for (slot, name, change) in plan {
        let r = settings(change.clone());
        let saved = lib.save_recipe(&json!(name), &json!(r), None).unwrap();
        lib.set_slot(&json!({ "slot": slot, "signature": saved["signature"] }))
            .unwrap();
    }
    let presets = Presets::new(Box::new(cam.clone()), dir.join("copias"), Duration::ZERO);
    (lib, presets)
}
fn slots(cam: &Fake) -> Vec<Slot> {
    cam.0.lock().unwrap().slots.clone()
}
fn value(s: &Slot, p: u16) -> i16 {
    i16::from_le_bytes([s[&p][0], s[&p][1]])
}

#[test]
fn a_recipe_becomes_the_documented_values() {
    let w: BTreeMap<u16, u16> = encode(&settings(json!({}))).unwrap().into_iter().collect();
    let expected = [
        (0xD192, 11),
        (0xD191, 0),
        (0xD190, 400),
        (0xD195, 2),
        (0xD196, 3),
        (0xD197, 2),
        (0xD199, 0x8007),
        (0xD19C, 5200),
        (0xD19A, 1),
        (0xD19B, 0xFFFB),
        (0xD19D, 0xFFF1),
        (0xD19E, 0xFFEC),
        (0xD19F, 40),
        (0xD1A0, 0xFFEC),
        (0xD1A1, 0x8000),
        (0xD1A2, 0xFFE2),
    ];
    assert_eq!(w, expected.into_iter().collect());
    for (n, code) in [
        (-3, 0x7000),
        (-2, 0x4000),
        (-1, 0x3000),
        (0, 0x2000),
        (1, 0x1000),
        (2, 0),
        (3, 0x6000),
        (4, 0x5000),
    ] {
        assert!(
            encode(&settings(json!({ "noiseReduction": n })))
                .unwrap()
                .contains(&(0xD1A1, code))
        );
    }
    for bad in [
        json!({ "dynamicRange": "Auto" }),
        json!({ "simulation": "Acros", "monoWarmCool": 2 }),
    ] {
        assert!(encode(&settings(bad)).is_err());
    }
}

#[test]
fn camera_names_fit_and_stay_distinct() {
    let r = settings(json!({}));
    assert_eq!(camera_name(&recipe::default_name(&r), &r), "CC R+1 B-5");
    assert_eq!(camera_name("Otoño en la montaña", &r), "Otono en la mo");
    assert_eq!(camera_name("日本", &r), "CC R+1 B-5");
}

#[test]
fn it_writes_only_the_chosen_slot_and_checks_it() {
    let (d, cam) = (tempfile::tempdir().unwrap(), camera());
    let (lib, p) = desk(
        d.path(),
        &cam,
        &[
            (6, "Calle", json!({})),
            (7, "Playa", json!({ "grain": "Off" })),
        ],
    );
    let before = slots(&cam);

    let seen = p.read(&lib).unwrap();
    assert_eq!(
        (&seen["refusal"], &seen["first"]),
        (&json!(null), &json!(true))
    );
    assert_eq!(seen["slots"][6]["settings"]["simulation"], "Provia");
    assert_eq!(seen["slots"][6]["plan"]["same"], false);
    assert_eq!(slots(&cam), before, "leer no cambia nada");
    assert_eq!(p.backups().unwrap(), json!([]));

    // Si cambia la tabla se vuelve a comparar con lo leído, sin la cámara.
    cam.0.lock().unwrap().usb_mode = false; // hablar con ella fallaría
    let kept = lib.slots().unwrap()[1]["signature"].clone();
    lib.set_slot(&json!({ "slot": 7, "signature": null }))
        .unwrap();
    assert_eq!(p.compare(&lib).unwrap()["slots"][6]["plan"], json!(null));
    lib.set_slot(&json!({ "slot": 7, "signature": kept }))
        .unwrap();
    assert_eq!(p.compare(&lib).unwrap(), seen);
    cam.0.lock().unwrap().usb_mode = true;
    assert_eq!(p.progress(), json!({ "slot": 0 }));

    // La primera vez, de una en una.
    assert!(p.write(&lib, &json!([6, 7])).is_err());
    assert!(cam.0.lock().unwrap().writes.is_empty());

    let r = p.write(&lib, &json!([7])).unwrap();
    assert_eq!((&r["written"], &r["problem"]), (&json!([7]), &json!(null)));
    assert_eq!(p.compare(&lib).unwrap(), json!(null), "lo leído ya no vale");
    let after = slots(&cam);
    assert_eq!(after[..6], before[..6]);
    assert_eq!(after[6][&0xD18D], text("Playa"));
    assert_eq!(
        (value(&after[6], 0xD192), value(&after[6], 0xD19B)),
        (11, -5)
    );
    assert_eq!(p.read(&lib).unwrap()["slots"][6]["plan"]["same"], true);

    let copy = std::fs::read_to_string(d.path().join("copias").join(r["backup"].as_str().unwrap()))
        .unwrap();
    assert!(
        !copy.contains("SECRETA"),
        "la copia no guarda el número de serie"
    );
    // Ya comprobada, admite varias.
    assert_eq!(
        p.write(&lib, &json!([6, 7])).unwrap()["written"],
        json!([6, 7])
    );

    // Volver a la primera copia deja la cámara como estaba. El grano desactivado se lee de varias formas.
    let r = p.restore(r["backup"].as_str().unwrap()).unwrap();
    assert_eq!(
        (&r["written"], &r["problem"]),
        (&json!([6, 7]), &json!(null))
    );
    let mut back = slots(&cam);
    for s in &mut back {
        s.insert(0xD195, vec![6, 0]);
    }
    assert_eq!(back, before);
    assert!(p.restore("../datos/library.db").is_err());
}

#[test]
fn monochrome_keeps_the_hidden_color_and_can_be_undone() {
    let (d, cam) = (tempfile::tempdir().unwrap(), camera());
    let (lib, p) = desk(
        d.path(),
        &cam,
        &[(
            7,
            "Noche",
            json!({ "simulation": "Acros+R", "whiteBalance": "Auto" }),
        )],
    );
    let r = p.write(&lib, &json!([7])).unwrap();
    assert_eq!(r["problem"], json!(null));
    assert_eq!(value(&slots(&cam)[6], 0xD19F), 30);
    let first = r["backup"].as_str().unwrap();
    p.restore(first).unwrap();
    // De color a blanco y negro: vuelve la simulación y el color que tenía escondido.
    let r = p
        .restore(p.backups().unwrap()[0].as_str().unwrap())
        .unwrap();
    assert_eq!(r["problem"], json!(null));
    assert_eq!(
        (
            value(&slots(&cam)[6], 0xD192),
            value(&slots(&cam)[6], 0xD19F)
        ),
        (14, 30)
    );
}

#[test]
fn a_refused_or_ignored_setting_puts_the_slot_back() {
    for silent in [false, true] {
        let (d, cam) = (tempfile::tempdir().unwrap(), camera());
        let (lib, p) = desk(d.path(), &cam, &[(7, "Playa", json!({}))]);
        let before = slots(&cam);
        {
            let mut b = cam.0.lock().unwrap();
            // Claridad: es lo último que se escribe.
            if silent {
                b.ignore = Some(0xD1A2)
            } else {
                b.reject = Some(0xD1A2)
            }
        }
        let r = p.write(&lib, &json!([7])).unwrap();
        assert_eq!(r["written"], json!([]));
        assert!(
            r["problem"].as_str().unwrap().contains("como estaba"),
            "{r}"
        );
        let mut now = slots(&cam);
        now[6].insert(0xD195, vec![6, 0]);
        assert_eq!(now, before);
        assert_eq!(
            p.read(&lib).unwrap()["first"],
            true,
            "un fallo no cuenta como comprobada"
        );
    }
}

#[test]
fn a_lost_cable_is_told_and_the_copy_recovers_it() {
    let (d, cam) = (tempfile::tempdir().unwrap(), camera());
    let (lib, p) = desk(d.path(), &cam, &[(7, "Playa", json!({}))]);
    let before = slots(&cam);
    cam.0.lock().unwrap().cut_after = Some(5);
    let r = p.write(&lib, &json!([7])).unwrap();
    assert_eq!(r["written"], json!([]));
    assert!(
        r["problem"]
            .as_str()
            .unwrap()
            .contains("No he podido dejarla"),
        "{r}"
    );
    cam.0.lock().unwrap().cut_after = None;
    assert_eq!(
        p.restore(r["backup"].as_str().unwrap()).unwrap()["written"],
        json!([7])
    );
    let mut now = slots(&cam);
    now[6].insert(0xD195, vec![6, 0]);
    assert_eq!(now, before);
}

#[test]
fn other_cameras_firmwares_and_modes_are_never_written() {
    for (model, firmware) in [("X-T5", "2.12"), ("X-T4", "2.20"), ("X-T4", "1.00")] {
        let (d, cam) = (tempfile::tempdir().unwrap(), camera());
        let (lib, p) = desk(d.path(), &cam, &[(7, "Playa", json!({}))]);
        {
            let mut b = cam.0.lock().unwrap();
            (b.model, b.firmware) = (model, firmware);
        }
        assert!(p.read(&lib).unwrap()["refusal"].is_string());
        assert!(p.write(&lib, &json!([7])).is_err());
        assert!(cam.0.lock().unwrap().writes.is_empty());
    }
    let (d, cam) = (tempfile::tempdir().unwrap(), camera());
    let (lib, p) = desk(d.path(), &cam, &[(7, "Playa", json!({}))]);
    cam.0.lock().unwrap().usb_mode = false;
    assert!(
        p.read(&lib)
            .unwrap_err()
            .to_string()
            .contains("BACKUP RESTORE")
    );
    assert!(
        p.write(&lib, &json!([1])).is_err(),
        "C1 no está planificada"
    );
    let none = Presets::new(Box::new(Nobody), d.path().join("copias"), Duration::ZERO);
    assert!(
        none.read(&lib)
            .unwrap_err()
            .to_string()
            .contains("No encuentro")
    );
}

#[test]
fn a_leftover_tint_blocks_a_monochrome_recipe() {
    let (d, cam) = (tempfile::tempdir().unwrap(), camera());
    let (lib, p) = desk(
        d.path(),
        &cam,
        &[(7, "Noche", json!({ "simulation": "Acros" }))],
    );
    cam.0.lock().unwrap().slots[6].insert(0xD193, vec![20, 0]);
    assert!(p.read(&lib).unwrap()["slots"][6]["plan"]["reason"].is_string());
    assert!(p.write(&lib, &json!([7])).is_err());
    assert!(cam.0.lock().unwrap().writes.is_empty());
}

#[test]
fn recipes_come_from_the_camera_to_the_library() {
    let (d, cam) = (tempfile::tempdir().unwrap(), camera());
    let (lib, p) = desk(
        d.path(),
        &cam,
        &[
            (1, "Otoño en la montaña", json!({})),
            (2, "Calle", json!({ "color": 0 })),
        ],
    );
    p.write(&lib, &json!([1])).unwrap();
    {
        let mut b = cam.0.lock().unwrap();
        b.slots[2] = b.slots[0].clone();
        b.slots[2].insert(0xD1A0, vec![0, 0]); // C3: la de C1, retocada en la cámara
        b.slots[3] = b.slots[2].clone(); // C4: igual que C3
        b.slots[4].insert(0xD18D, text("")); // C5: sin nombre, y sin tinte de la otra forma
        b.slots[4].insert(0xD193, vec![0xFF, 0xFF]);
        b.slots[5].insert(0xD192, vec![99, 0]); // C6: simulación desconocida
        // Aunque la cámara no sea la comprobada, leer no la cambia.
        b.firmware = "9.99";
        b.writes.clear();
    }
    let seen = p.read(&lib).unwrap();
    let s = |n: usize| &seen["slots"][n - 1];
    assert_eq!(s(1)["known"], "Otoño en la montaña");
    assert_eq!(
        (&s(3)["known"], &s(3)["title"]),
        (&Value::Null, &json!("Otoño en la montaña"))
    );
    assert_eq!(
        (&s(5)["name"], &s(5)["title"]),
        (&json!(""), &json!("Provia · R+5 B0"))
    );
    assert_eq!(s(7)["title"], "Vieja 7");
    assert!(s(6)["settings"].is_null() && s(6)["title"].is_null());

    let take = |n: usize| json!({ "slot": n, "name": s(n)["title"], "settings": s(n)["settings"] });
    let got = lib
        .take_recipes(&json!({ "recipes": [take(3), take(7)], "plan": false }))
        .unwrap();
    assert_eq!(got["saved"], json!([3, 7]));
    assert_eq!(lib.recipe_names().unwrap().len(), 4);
    assert_eq!(
        lib.slots().unwrap().as_array().unwrap().len(),
        2,
        "el planificador no se toca"
    );

    // Con el planificador: lo que ya se tiene no cambia de nombre y una repetida ocupa un solo sitio.
    let mut one = take(1);
    one["name"] = json!("Otro nombre");
    let got = lib
        .take_recipes(&json!({ "recipes": [one, take(3), take(4)], "plan": true }))
        .unwrap();
    assert_eq!(got, json!({ "saved": [], "repeated": [4] }));
    let plan = lib.slots().unwrap();
    let at: Vec<_> = plan
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (&s["slot"], &s["name"]))
        .collect();
    assert_eq!(at[0], (&json!(1), &json!("Otoño en la montaña")));
    assert!(
        at.contains(&(&json!(3), &json!("Otoño en la montaña"))),
        "{plan}"
    );

    // O todas o ninguna.
    let bad = json!({ "slot": 6, "name": "Rara", "settings": s(6)["settings"] });
    assert!(
        lib.take_recipes(&json!({ "recipes": [take(5), bad], "plan": true }))
            .is_err()
    );
    assert_eq!(lib.recipe_names().unwrap().len(), 4);
    assert_eq!(lib.slots().unwrap(), plan);
    assert!(lib.take_recipes(&json!({ "recipes": [] })).is_err());
    assert!(
        cam.0.lock().unwrap().writes.is_empty(),
        "traer no escribe en la cámara"
    );
}
