//! Revelado en la cámara contra una simulada: acepta un RAF, da su perfil y devuelve un JPEG con la simulación pedida.
use crate::support::{classic_chrome, exif, quadrants, raf};
use fuji_engine::{
    darkroom::Darkroom,
    error::Result,
    presets::{Link, Port},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

const OK: u16 = 0x2001;
#[derive(Default)]
struct Body {
    model: &'static str,
    mode: u8,
    /// Ajustes del perfil que da al cargar el RAF.
    base: Vec<i32>,
    announced: bool,
    raf: Vec<u8>,
    uploads: usize,
    profile: Vec<u8>,
    objects: BTreeMap<u32, Vec<u8>>,
    starts: Vec<u16>,
    deleted: Vec<u32>,
    refuse: bool,
    silent: bool,
    broken: bool,
    /// Revela siempre con la simulación de la toma.
    stubborn: bool,
    intruder: bool,
}
#[derive(Clone)]
struct Fake(Arc<Mutex<Body>>);
impl Port for Fake {
    fn open(&self) -> Result<Option<Box<dyn Link>>> {
        Ok(Some(Box::new(self.clone())))
    }
}
fn text(s: &str) -> Vec<u8> {
    let u: Vec<u16> = s.encode_utf16().chain([0]).collect();
    let mut d = vec![u.len() as u8];
    d.extend(u.iter().flat_map(|c| c.to_le_bytes()));
    d
}
fn pack(v: &[i32]) -> Vec<u8> {
    let mut d = vec![0; 0x201];
    d[0] = v.len() as u8;
    d.truncate(0x1FD);
    d.extend(v.iter().flat_map(|x| x.to_le_bytes()));
    d
}
fn field(p: &[u8], i: usize) -> i32 {
    i32::from_le_bytes(p[0x1FD + i * 4..][..4].try_into().unwrap())
}
impl Link for Fake {
    fn command(&mut self, op: u16, params: &[u32], data: Option<&[u8]>) -> Result<(u16, Vec<u8>)> {
        let b = &mut *self.0.lock().unwrap();
        Ok(match (op, params, data) {
            (0x1001, [], None) => {
                let mut d = vec![0; 8];
                d.extend(text("ext"));
                d.extend([0; 2 + 5 * 4]);
                for t in ["FUJIFILM", b.model, "2.12", "SERIE-SECRETA"] {
                    d.extend(text(t));
                }
                (OK, d)
            }
            (0x1015, [0xD16E], None) => (OK, vec![b.mode, 0]),
            (0x1015, [0xD185], None) if !b.raf.is_empty() => {
                b.profile = pack(&b.base);
                (OK, b.profile.clone())
            }
            (0x900C, [0, 0, 0], Some(d)) => {
                assert_eq!((d.len(), &d[4..6]), (82, &[2, 0xF8][..]));
                b.announced = true;
                (OK, vec![])
            }
            (0x900D, [], Some(d)) if b.announced => {
                b.raf = d.to_vec();
                b.uploads += 1;
                (OK, vec![])
            }
            (0x1016, [0xD185], Some(d)) => {
                assert_eq!(d.len(), b.profile.len());
                if b.refuse {
                    return Ok((0x201C, vec![]));
                }
                b.profile = d.to_vec();
                (OK, vec![])
            }
            (0x1016, [0xD183], Some(d)) => {
                b.starts.push(d[0].into());
                if !b.silent {
                    let film = if b.stubborn { 11 } else { field(&b.profile, 8) };
                    let mut notes = classic_chrome();
                    let sim = match film {
                        11 => 0x600,
                        17 => 0x800,
                        f => panic!("simulación {f}"),
                    };
                    notes.iter_mut().find(|n| n.0 == 0x1401).unwrap().2 = vec![sim];
                    let mut jpeg = quadrants(Some(&exif("2026:12:30 10:00:00", 400, 1, &notes)));
                    if b.broken {
                        jpeg.truncate(jpeg.len() / 2);
                    }
                    let n = 100 + b.starts.len() as u32;
                    b.objects.insert(n, jpeg);
                    if b.intruder {
                        b.objects.insert(500, vec![1]);
                    }
                }
                (OK, vec![])
            }
            (0x1007, [u32::MAX, 0, 0], None) => {
                let mut d = (b.objects.len() as u32).to_le_bytes().to_vec();
                d.extend(b.objects.keys().flat_map(|h| h.to_le_bytes()));
                (OK, d)
            }
            (0x1009, [h], None) => (OK, b.objects[h].clone()),
            (0x100B, [h], None) => {
                b.objects.remove(h).unwrap();
                b.deleted.push(*h);
                (OK, vec![])
            }
            other => panic!("orden inesperada {:04X} {:?}", other.0, other.1),
        })
    }
}
/// Classic Chrome, DR400, 5200K, R+1 B−5: lo mismo que lleva el RAF de prueba.
fn base() -> Vec<i32> {
    let mut v = vec![0; 29];
    for (i, x) in [
        (1, 2),
        (2, 7),
        (3, 7),
        (4, 2),
        (6, 400),
        (8, 11),
        (9, 2),
        (10, 3),
        (11, 1),
        (13, 1),
        (14, -5),
        (16, -15),
        (18, 40),
        (20, 0x8000),
        (25, 1),
    ] {
        v[i] = x;
    }
    v
}
fn room(change: impl FnOnce(&mut Body)) -> (tempfile::TempDir, PathBuf, Fake, Darkroom) {
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join("DSCF0001.RAF");
    let shot = exif("2026:12:30 10:00:00", 400, 1, &classic_chrome());
    std::fs::write(&file, raf(&quadrants(Some(&shot)))).unwrap();
    let mut b = Body {
        model: "X-T4",
        mode: 6,
        base: base(),
        ..Default::default()
    };
    // Algo que ya estaba en la memoria de la cámara.
    b.objects.insert(7, vec![9]);
    change(&mut b);
    let cam = Fake(Arc::new(Mutex::new(b)));
    let dark = Darkroom::new(
        Box::new(cam.clone()),
        Duration::from_millis(1),
        Duration::from_millis(30),
    );
    (d, file, cam, dark)
}
fn look(r: &Darkroom, b: Value) -> Result<Value> {
    r.render("a", &b, false, |_, _| Ok(Value::Null))
}

#[test]
fn it_changes_only_the_simulation_and_cleans_up() {
    let (_d, file, cam, r) = room(|_| {});
    assert_eq!(
        r.load("a", &file).unwrap()["settings"]["simulation"],
        "Classic Chrome"
    );
    look(
        &r,
        json!({ "adjust": { "simulation": "Classic Negative" } }),
    )
    .unwrap();
    assert!(r.shown().starts_with(&[0xFF, 0xD8]));
    {
        let b = cam.0.lock().unwrap();
        let mut wanted = base();
        wanted[8] = 17;
        assert_eq!(b.profile, pack(&wanted), "lo demás sigue igual");
        assert_eq!(b.raf, std::fs::read(&file).unwrap());
        assert_eq!((&b.deleted, b.objects.len()), (&vec![101], 1));
    }
    // El RAF no se vuelve a enviar, y el perfil parte siempre del de la foto.
    r.load("a", &file).unwrap();
    look(&r, json!({ "adjust": { "simulation": "Classic Chrome" } })).unwrap();
    let b = cam.0.lock().unwrap();
    assert_eq!((b.uploads, &b.starts), (1, &vec![0, 0]));
    assert_eq!(b.profile, pack(&base()));
}

#[test]
fn a_whole_recipe_goes_in_and_the_limits_are_told() {
    let (_d, file, cam, r) = room(|b| b.base[6] = 100);
    r.load("a", &file).unwrap();
    let recipe = json!({
        "simulation": "Classic Negative", "dynamicRange": "Auto", "whiteBalance": "Daylight", "wbRed": -3, "wbBlue": 2,
        "grain": "Strong Large", "colorChrome": "Off", "colorChromeBlue": "Strong", "highlight": 1, "shadow": -2,
        "color": -4, "sharpness": 1, "noiseReduction": 0, "clarity": -5, "monoWarmCool": 0, "monoMagentaGreen": 0
    });
    let out = look(&r, json!({ "settings": recipe })).unwrap();
    assert_eq!(
        out["notes"],
        json!(["va con DR400, el de la toma, en vez de Auto"])
    );
    let p = cam.0.lock().unwrap().profile.clone();
    let got: Vec<i32> = [6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 18, 19, 20, 25, 27]
        .map(|i| field(&p, i))
        .to_vec();
    assert_eq!(
        got,
        [
            400, 0, 17, 5, 1, 2, 4, -3, 2, 10, -20, -40, 10, 0x2000, 3, -50
        ]
    );
}

#[test]
fn the_final_conversion_is_kept_before_deleting() {
    let (_d, file, cam, r) = room(|_| {});
    r.load("a", &file).unwrap();
    let watch = cam.clone();
    let b = json!({ "adjust": { "simulation": "Classic Negative" } });
    let out = r
        .render("a", &b, true, |sim, jpeg| {
            assert_eq!(sim, "Classic Negative");
            assert!(watch.0.lock().unwrap().deleted.is_empty());
            Ok(json!(jpeg.len()))
        })
        .unwrap();
    assert!(out["saved"].as_u64().unwrap() > 100);
    assert_eq!(cam.0.lock().unwrap().starts, [1]);
}

#[test]
fn an_unknown_profile_is_never_changed() {
    for change in [
        |b: &mut Body| b.base[8] = 3,
        |b: &mut Body| b.base[14] = 77,
        |b: &mut Body| b.base = vec![0; 29],
    ] {
        let (_d, file, cam, r) = room(change);
        let e = r.load("a", &file).unwrap_err();
        assert!(e.message.contains("No he cambiado nada"), "{e}");
        assert!(look(&r, json!({ "adjust": { "simulation": "Astia" } })).is_err());
        assert!(cam.0.lock().unwrap().starts.is_empty());
        assert_eq!(r.report()["loaded"], false);
        let report = r.report()["report"].as_str().unwrap().to_owned();
        assert!(report.contains("X-T4 2.12") && !report.contains("SECRETA"));
        assert!(!report.contains("DSCF"));
    }
}

#[test]
fn nothing_is_sent_to_the_wrong_camera_or_mode() {
    for change in [|b: &mut Body| b.model = "X-T5", |b: &mut Body| b.mode = 5] {
        let (_d, file, cam, r) = room(change);
        assert!(r.load("a", &file).is_err());
        assert_eq!(cam.0.lock().unwrap().uploads, 0);
    }
}

#[test]
fn a_refusal_can_be_followed_by_another_try() {
    let (_d, file, cam, r) = room(|b| b.refuse = true);
    r.load("a", &file).unwrap();
    let b = json!({ "adjust": { "simulation": "Classic Negative" } });
    assert!(look(&r, b.clone()).is_err());
    cam.0.lock().unwrap().refuse = false;
    look(&r, b.clone()).unwrap();
    // Dice que sí pero revela con otra: no se da por buena, y lo temporal se borra igual.
    cam.0.lock().unwrap().stubborn = true;
    let e = look(&r, b).unwrap_err();
    assert!(e.message.contains("Classic Chrome"), "{e}");
    assert_eq!(cam.0.lock().unwrap().objects.len(), 1);
}

#[test]
fn when_it_is_unclear_it_stops_and_deletes_nothing() {
    for change in [
        |b: &mut Body| b.silent = true,
        |b: &mut Body| b.broken = true,
        |b: &mut Body| b.intruder = true,
    ] {
        let (_d, file, cam, r) = room(change);
        r.load("a", &file).unwrap();
        let b = json!({ "adjust": { "simulation": "Classic Negative" } });
        let e = look(&r, b.clone()).unwrap_err();
        assert!(e.message.contains("Apaga y enciende"), "{e}");
        assert!(cam.0.lock().unwrap().deleted.is_empty());
        // Hay que volver a empezar.
        assert!(
            look(&r, b)
                .unwrap_err()
                .message
                .contains("Vuelve a enviarla")
        );
    }
}

#[test]
fn only_what_is_adjusted_changes() {
    let (_d, file, cam, r) = room(|_| {});
    assert_eq!(r.load("a", &file).unwrap()["exposure"], true);
    let changed = |b: Value| {
        look(&r, b).unwrap();
        let p = cam.0.lock().unwrap().profile.clone();
        let old = base();
        (0..old.len())
            .filter(|i| field(&p, *i) != old[*i])
            .map(|i| (i, field(&p, i)))
            .collect::<Vec<_>>()
    };
    assert_eq!(changed(json!({ "adjust": {}, "exposure": 2 })), [(5, 667)]);
    assert_eq!(
        changed(json!({ "adjust": { "shadow": 1.5 }, "exposure": -1 })),
        [(5, -333), (17, 15)]
    );
    assert_eq!(
        changed(json!({ "adjust": { "dynamicRange": "DR200" } })),
        [(6, 200)]
    );
    // Con otro balance de blancos, el desplazamiento de la toma se conserva.
    assert_eq!(
        changed(json!({ "adjust": { "whiteBalance": "6500K" } })),
        [(11, 2), (12, 0x8007), (15, 6500)]
    );
    for bad in [
        json!({ "adjust": { "shadow": 9 } }),
        json!({ "adjust": { "otra": 1 } }),
        json!({ "adjust": {}, "exposure": 10 }),
        json!({ "adjust": {}, "exposure": 0.5 }),
    ] {
        assert!(look(&r, bad).is_err());
    }
}

#[test]
fn exposure_is_left_alone_when_its_place_is_unclear() {
    for change in [
        |b: &mut Body| b.base[5] = 3,
        |b: &mut Body| (b.base[4], b.base[5]) = (333, 2),
    ] {
        let (_d, file, cam, r) = room(change);
        assert_eq!(r.load("a", &file).unwrap()["exposure"], false);
        assert!(look(&r, json!({ "adjust": {}, "exposure": 1 })).is_err());
        assert!(cam.0.lock().unwrap().starts.is_empty());
    }
}
