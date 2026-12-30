use crate::support::*;
use fuji_engine::{
    camera::{self, Cameras, Device, Object, fix_dates},
    error::{Result, err},
    importer::Importer,
};
use serde_json::{Value, json};
use std::{
    fs,
    io::Read,
    path::Path,
    sync::{Arc, Mutex},
    thread::sleep,
    time::Duration,
};

#[test]
fn importer_verifies_skips_and_renames() {
    let (d, app) = setup();
    let (card, dest, backup) = (
        d.path().join("sd"),
        d.path().join("dst"),
        d.path().join("bak"),
    );
    for p in [&dest, &backup] {
        fs::create_dir(p).unwrap();
    }
    for (i, n) in ["DSCF1.JPG", "DSCF2.JPG", "DSCF3.JPG"].iter().enumerate() {
        photo(&card.join("DCIM/100_FUJI").join(n), i as u8);
        fs::File::options()
            .write(true)
            .open(card.join("DCIM/100_FUJI").join(n))
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + Duration::from_secs(1_790_000_000))
            .unwrap();
    }
    fs::write(card.join("DCIM/100_FUJI/V.MOV"), "v").unwrap();
    let read = || {
        assert_eq!(
            call(
                &app,
                "POST",
                "/api/import/read",
                json!({ "source": card, "dest": dest, "backup": backup })
            )
            .0,
            200
        );
        settle(&app, "/api/import", |v| v["phase"] == "reading")
    };
    let s = read();
    assert_eq!(
        (&s["phase"], &s["others"]["MOV"], &s["days"][0]["fresh"]),
        (&json!("ready"), &json!(1), &json!(3))
    );
    let day = s["days"][0]["day"].as_str().unwrap().to_owned();
    let folder = Path::new(&day[..4]).join(&day);
    fs::create_dir_all(dest.join(&folder)).unwrap();
    fs::write(dest.join(&folder).join("DSCF1.JPG"), "otra foto").unwrap(); // choque de nombre
    assert_eq!(read()["days"][0]["gone"], 3);
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/import/start",
            json!({ "days": [day], "gone": true })
        )
        .0,
        200
    );
    let s = settle(&app, "/api/import", |v| v["phase"] == "copying");
    assert_eq!((&s["copied"], &s["errors"]), (&json!(3), &json!([])));
    assert_eq!(
        fs::read(dest.join(&folder).join("DSCF1_2.JPG")).unwrap(),
        fs::read(card.join("DCIM/100_FUJI/DSCF1.JPG")).unwrap()
    );
    assert_eq!(
        fs::read_to_string(dest.join(&folder).join("DSCF1.JPG")).unwrap(),
        "otra foto"
    );
    assert!(backup.join(&folder).join("DSCF3.JPG").exists());
    fs::remove_file(dest.join(&folder).join("DSCF2.JPG")).unwrap(); // un descarte no vuelve
    assert_eq!(
        (&read()["days"][0]["fresh"], &read()["days"][0]["known"]),
        (&json!(0), &json!(3))
    );
    assert!(
        fs::read_dir(dest.join(&folder))
            .unwrap()
            .flatten()
            .all(|e| !e.file_name().to_string_lossy().contains("fujipart"))
    );
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/import/read",
            json!({ "source": card, "dest": card.join("DCIM"), "backup": "" })
        )
        .0,
        400
    );
}

#[test]
fn raf_and_jpeg_share_the_suffix() {
    let (d, app) = setup();
    let (card, dest) = (d.path().join("sd"), d.path().join("dst"));
    let day = dest.join("2026/2026-11-02");
    let shot = |hour: u32| {
        quadrants(Some(&exif(
            &format!("2026:11:02 {hour}:00:00"),
            640,
            1,
            &vec![],
        )))
    };
    put(&day.join("DSCF1.JPG"), b"otra foto");
    put(&card.join("DCIM/100_FUJI/DSCF1.JPG"), &shot(10));
    put(&card.join("DCIM/100_FUJI/DSCF1.RAF"), &raf(&shot(10)));
    put(&card.join("DCIM/100_FUJI/DSCF2.RAF"), &raf(&shot(23)));
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/import/read",
            json!({ "source": card, "dest": dest, "backup": "" })
        )
        .0,
        200
    );
    let s = settle(&app, "/api/import", |v| v["phase"] == "reading");
    assert_eq!(
        (&s["days"][0]["day"], &s["days"][0]["gone"]),
        (&json!("2026-11-02"), &json!(2)),
        "el día sale de la fecha de captura"
    );
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/import/start",
            json!({ "days": ["2026-11-02"], "gone": true })
        )
        .0,
        200
    );
    settle(&app, "/api/import", |v| v["phase"] == "copying");
    let mut names: Vec<_> = fs::read_dir(&day)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    assert_eq!(
        names,
        ["DSCF1.JPG", "DSCF1_2.JPG", "DSCF1_2.RAF", "DSCF2.RAF"]
    );
}

/// Cámara de mentira. Las fechas van con el desfase que se pida, como si Windows las diera en otra zona horaria.
#[derive(Clone, Default)]
struct Fake(Arc<Mutex<State>>);
#[derive(Default)]
struct State {
    /// Carpeta, nombre, hora del 2 de noviembre de 2026 y contenido.
    files: Vec<(&'static str, &'static str, u32, Vec<u8>)>,
    shift: i64,
    dates: bool,
    /// Bytes que llegan antes de que se suelte el cable.
    cut: Option<usize>,
    opened: usize,
    /// Una lectura dejada a medias bloquea la cámara de verdad.
    stuck: bool,
    /// No contesta, pero tampoco da error.
    mute: bool,
    /// Sabe dar solo el principio de una foto.
    partial: bool,
}
struct Whole(Fake, std::io::Cursor<Vec<u8>>);
impl Read for Whole {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.1.read(buf)
    }
}
impl Drop for Whole {
    fn drop(&mut self) {
        if self.1.position() < self.1.get_ref().len() as u64 {
            self.0.0.lock().unwrap().stuck = true;
        }
    }
}
impl Cameras for Fake {
    fn list(&self) -> Vec<(String, String)> {
        vec![("X-T4".into(), "usb".into())]
    }
    fn connect(&self, id: &str) -> Result<Box<dyn Device>> {
        assert_eq!(id, "usb");
        Ok(Box::new(self.clone()))
    }
}
impl Device for Fake {
    fn objects(&self, seen: &mut dyn FnMut() -> bool) -> Result<Vec<Object>> {
        let s = self.0.lock().unwrap();
        let day = chrono::NaiveDate::from_ymd_opt(2026, 11, 2).unwrap();
        let list = s.files.iter().enumerate().map(|(i, f)| {
            assert!(seen());
            let date = day.and_hms_opt(f.2, 0, 0).unwrap() + chrono::TimeDelta::seconds(s.shift);
            Object {
                id: i.to_string(),
                name: f.1.into(),
                folder: f.0.into(),
                size: f.3.len() as u64,
                date: s.dates.then_some(date),
            }
        });
        Ok(list.collect())
    }
    fn open(&self, id: &str) -> Result<Box<dyn Read>> {
        let mut s = self.0.lock().unwrap();
        s.opened += 1;
        if s.stuck {
            return err("bloqueada");
        }
        if s.mute {
            drop(s);
            sleep(Duration::from_secs(3));
            return err("tarde");
        }
        let mut data = s.files[id.parse::<usize>().unwrap()].3.clone();
        match s.cut {
            Some(0) => return err("sin cámara"),
            Some(n) => data.truncate(n),
            None => {}
        }
        Ok(Box::new(Whole(self.clone(), std::io::Cursor::new(data))))
    }
    fn start(&self, id: &str, bytes: u32) -> Result<Option<Vec<u8>>> {
        let s = self.0.lock().unwrap();
        let data = &s.files[id.parse::<usize>().unwrap()].3;
        Ok(s.partial
            .then(|| data[..data.len().min(bytes as usize)].to_vec()))
    }
}
fn shot(hour: u32, iso: u16) -> Vec<u8> {
    let taken = format!("2026:11:02 {hour:02}:00:00");
    quadrants(Some(&exif(&taken, iso, 1, &vec![])))
}
fn wait(i: &Importer) -> Value {
    for _ in 0..500 {
        if !i.busy() {
            return i.state();
        }
        sleep(Duration::from_millis(10));
    }
    panic!("no termina")
}
fn names(dir: &Path) -> Vec<String> {
    let list = fs::read_dir(dir).unwrap();
    let mut out: Vec<_> = list
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    out.sort();
    out
}

#[test]
fn photos_come_from_the_camera_with_the_same_guarantees() {
    let (d, app) = setup();
    let (dest, backup, card) = (
        d.path().join("dst"),
        d.path().join("bak"),
        d.path().join("sd"),
    );
    for p in [&dest, &backup] {
        fs::create_dir(p).unwrap();
    }
    let (raw, jpeg) = (raf(&shot(10, 640)), shot(10, 640));
    let fake = Fake::default();
    *fake.0.lock().unwrap() = State {
        files: vec![
            // El RAF en una tarjeta y el JPEG en la otra, con copia de seguridad del JPEG.
            ("100_FUJI", "DSCF1.RAF", 10, raw.clone()),
            ("100_FUJI", "DSCF1.JPG", 10, jpeg.clone()),
            ("100_FUJI", "DSCF1.JPG", 10, jpeg.clone()),
            ("101_FUJI", "DSCF1.JPG", 12, shot(12, 800)), // otra foto con el mismo nombre
            ("100_FUJI", "V.MOV", 10, vec![1]),
        ],
        // Windows las da con una hora de diferencia.
        shift: 3600,
        dates: true,
        ..State::default()
    };
    let importer = Arc::new(Importer::with(Box::new(fake.clone())));
    assert_eq!(
        importer.sources()[0],
        json!({ "path": "camara:usb", "name": "X-T4", "camera": true })
    );
    let read = || {
        let b = json!({ "source": "camara:usb", "dest": dest, "backup": backup });
        importer.read(&app.lib, &b).unwrap();
        wait(&importer)
    };
    let s = read();
    assert_eq!(
        (
            &s["phase"],
            &s["days"][0]["day"],
            &s["days"][0]["fresh"],
            &s["found"],
            &s["others"]
        ),
        (
            &json!("ready"),
            &json!("2026-11-02"),
            &json!(2),
            &json!({ "raf": 1, "jpg": 2 }),
            &json!({ "MOV": 1 })
        ),
        "{s}"
    );
    assert_eq!(
        fake.0.lock().unwrap().opened,
        1,
        "solo lee una para las fechas"
    );
    importer
        .start(&app.lib, &json!(["2026-11-02"]), false, false)
        .unwrap();
    let s = wait(&importer);
    assert_eq!((&s["copied"], &s["errors"]), (&json!(3), &json!([])));
    assert_eq!(
        fake.0.lock().unwrap().opened,
        4,
        "la segunda copia no vuelve a la cámara"
    );
    let day = "2026/2026-11-02";
    for folder in [&dest, &backup] {
        let folder = folder.join(day);
        assert_eq!(names(&folder), ["DSCF1.JPG", "DSCF1.RAF", "DSCF1_2.JPG"]);
        assert_eq!(fs::read(folder.join("DSCF1.RAF")).unwrap(), raw);
        assert_eq!(fs::read(folder.join("DSCF1.JPG")).unwrap(), jpeg);
    }
    // Lo borrado no vuelve, ni por cable ni con un lector.
    fs::remove_file(dest.join(day).join("DSCF1.RAF")).unwrap();
    let s = read();
    assert_eq!(
        (&s["days"][0]["fresh"], &s["days"][0]["known"]),
        (&json!(0), &json!(2))
    );
    assert_eq!(
        s["found"],
        json!({ "raf": 1, "jpg": 2 }),
        "también las que ya están"
    );
    put(&card.join("DCIM/100_FUJI/DSCF1.RAF"), &raw);
    let b = json!({ "source": card, "dest": dest });
    importer.read(&app.lib, &b).unwrap();
    assert_eq!(wait(&importer)["days"][0]["known"], 1);
}

#[test]
fn a_loose_cable_never_leaves_half_a_photo() {
    let (d, app) = setup();
    let dest = d.path().join("dst");
    fs::create_dir(&dest).unwrap();
    let fake = Fake::default();
    let files = ["A1.JPG", "A2.JPG", "A3.JPG", "A4.JPG"];
    fake.0.lock().unwrap().files = files
        .iter()
        .zip(10..)
        .map(|(n, h)| ("100_FUJI", *n, h, shot(h, 640)))
        .collect();
    let importer = Arc::new(Importer::with(Box::new(fake.clone())));
    let b = json!({ "source": "camara:usb", "dest": dest });
    importer.read(&app.lib, &b).unwrap();
    // Sin fechas de Windows, el día sale del EXIF.
    assert_eq!(wait(&importer)["days"][0]["day"], "2026-11-02");
    fake.0.lock().unwrap().cut = Some(100);
    importer
        .start(&app.lib, &json!(["2026-11-02"]), false, false)
        .unwrap();
    let s = wait(&importer);
    assert_eq!(
        (&s["copied"], &s["pending"], &s["aborted"]),
        (&json!(0), &json!(4), &json!(true))
    );
    assert!(
        s["errors"][0]
            .as_str()
            .unwrap()
            .starts_with("A1.JPG: ha llegado incompleta")
    );
    assert!(names(&dest.join("2026/2026-11-02")).is_empty());
    // Al volver a conectarla, sigue donde lo dejó.
    fake.0.lock().unwrap().cut = None;
    importer.read(&app.lib, &b).unwrap();
    assert_eq!(wait(&importer)["days"][0]["fresh"], 4);
    fake.0.lock().unwrap().files.clear();
    importer.read(&app.lib, &b).unwrap();
    assert!(
        wait(&importer)["error"]
            .as_str()
            .unwrap()
            .contains("USB CARD READER")
    );
}

/// Un RAF de verdad ocupa mucho más que lo que hace falta para saber su fecha.
fn large(hour: u32) -> Vec<u8> {
    let mut data = shot(hour, 640);
    data.resize(6 << 20, 7);
    data
}
#[test]
fn a_photo_is_never_left_half_read_not_even_when_cancelling() {
    let (d, app) = setup();
    let dest = d.path().join("dst");
    fs::create_dir(&dest).unwrap();
    let fake = Fake::default();
    let names = ["A1.JPG", "A2.JPG", "A3.JPG", "A4.JPG"];
    *fake.0.lock().unwrap() = State {
        files: (names.iter().zip(10..))
            .map(|(n, h)| ("100_FUJI", *n, h, large(h)))
            .collect(),
        dates: true,
        ..State::default()
    };
    let importer = Arc::new(Importer::with(Box::new(fake.clone())));
    let b = json!({ "source": "camara:usb", "dest": dest });
    let days = json!(["2026-11-02"]);
    importer.read(&app.lib, &b).unwrap();
    assert_eq!(wait(&importer)["days"][0]["fresh"], 4);
    importer.start(&app.lib, &days, false, false).unwrap();
    importer.cancel();
    assert_eq!(wait(&importer)["cancelled"], true);
    importer.read(&app.lib, &b).unwrap();
    let left = wait(&importer)["days"][0]["fresh"].as_u64().unwrap();
    importer.start(&app.lib, &days, false, false).unwrap();
    let s = wait(&importer);
    assert_eq!((&s["copied"], &s["errors"]), (&json!(left), &json!([])));
    assert!(!fake.0.lock().unwrap().stuck);
}
#[test]
fn a_camera_that_does_not_answer_or_refuses_is_told_at_once() {
    let (d, app) = setup();
    let fake = Fake::default();
    *fake.0.lock().unwrap() = State {
        files: vec![("100_FUJI", "A1.JPG", 10, shot(10, 640))],
        dates: true,
        cut: Some(0),
        ..State::default()
    };
    let patience = Duration::from_millis(300);
    let importer = Arc::new(Importer::patient(Box::new(fake.clone()), patience));
    let read = || {
        let b = json!({ "source": "camara:usb", "dest": d.path() });
        importer.read(&app.lib, &b).unwrap();
    };
    read();
    let s = wait(&importer);
    assert_eq!(
        (&s["phase"], &s["error"]),
        (&json!("failed"), &json!("sin cámara"))
    );
    fake.0.lock().unwrap().mute = true;
    read();
    let s = wait(&importer);
    assert!(
        s["error"]
            .as_str()
            .unwrap()
            .contains("ha dejado de responder"),
        "{s}"
    );
    // Cancelar no espera a la cámara.
    read();
    let started = std::time::Instant::now();
    importer.cancel();
    assert_eq!(wait(&importer)["phase"], "idle");
    assert!(started.elapsed() < Duration::from_secs(1));
}

#[test]
fn windows_dates_are_read_to_the_second() {
    let show = |d: f64| camera::ole_date(d).map(|t| t.to_string());
    assert_eq!(show(46_328.5).as_deref(), Some("2026-11-02 12:00:00"));
    assert_eq!(
        show(46_328. + 37_845.0 / 86_400.).as_deref(),
        Some("2026-11-02 10:30:45")
    );
    assert_eq!((show(0.), show(f64::NAN)), (None, None));
}

/// Lo que le pasó a un usuario: las fotos ya estaban en su colección y quiso traerlas de la cámara a otra carpeta.
#[test]
fn photos_already_imported_can_go_to_another_folder() {
    let (d, app) = setup();
    let (dest, other) = (d.path().join("dst"), d.path().join("otra"));
    fs::create_dir(&other).unwrap();
    let day = "2026/2026-11-02";
    let fake = Fake::default();
    fake.0.lock().unwrap().files = vec![
        ("100_FUJI", "A1.JPG", 10, shot(10, 640)),
        ("100_FUJI", "A2.JPG", 11, shot(11, 640)),
    ];
    for f in &fake.0.lock().unwrap().files {
        put(&dest.join(day).join(f.1), &f.3);
    }
    let importer = Arc::new(Importer::with(Box::new(fake.clone())));
    let read = |to: &Path| {
        let b = json!({ "source": "camara:usb", "dest": to });
        importer.read(&app.lib, &b).unwrap();
        wait(&importer)["days"][0].clone()
    };
    // Al buscar en su colección se apuntan como importadas.
    read(&dest);
    let s = read(&dest);
    assert_eq!((&s["fresh"], &s["again"]), (&json!(0), &json!(0)));
    // Una foto nueva se copia sin arrastrar las otras.
    let new = ("100_FUJI", "A3.JPG", 12, shot(12, 640));
    fake.0.lock().unwrap().files.push(new);
    let s = read(&other);
    assert_eq!(
        (&s["fresh"], &s["known"], &s["again"]),
        (&json!(1), &json!(2), &json!(2))
    );
    let days = json!(["2026-11-02"]);
    importer.start(&app.lib, &days, false, false).unwrap();
    let end = wait(&importer);
    assert_eq!((&end["copied"], &end["left"]), (&json!(1), &json!(0)));
    assert_eq!(end["shots"], json!([format!("{day}/A3")]));
    assert_eq!(names(&other.join(day)), ["A3.JPG"]);
    // Sin pedirlo no se repiten; al pedirlo, sí.
    read(&other);
    assert!(importer.start(&app.lib, &days, false, false).is_err());
    importer.start(&app.lib, &days, true, false).unwrap();
    assert_eq!(wait(&importer)["copied"], 2);
    assert_eq!(names(&other.join(day)), ["A1.JPG", "A2.JPG", "A3.JPG"]);
    assert_eq!(read(&other)["again"], 0);
}

#[test]
fn it_tells_what_was_copied_and_what_is_left() {
    let (d, app) = setup();
    let dest = d.path().join("dst");
    fs::create_dir(&dest).unwrap();
    let card = d.path().join("sd");
    for (i, n) in ["B1.JPG", "B2.JPG"].iter().enumerate() {
        photo(&card.join("DCIM/100_FUJI").join(n), i as u8);
    }
    let fake = Fake::default();
    fake.0.lock().unwrap().files = vec![
        ("100_FUJI", "A1.JPG", 10, shot(10, 640)),
        ("100_FUJI", "A1.RAF", 10, raf(&shot(10, 640))),
    ];
    let importer = Arc::new(Importer::with(Box::new(fake)));
    let read = |source: Value| {
        let b = json!({ "source": source, "dest": dest });
        importer.read(&app.lib, &b).unwrap();
        let s = wait(&importer);
        assert_eq!(s["phase"], "ready", "{s}");
        s["days"].clone()
    };
    // El RAF y el JPG de un disparo son una sola foto.
    read(json!("camara:usb"));
    importer
        .start(&app.lib, &json!(["2026-11-02"]), false, false)
        .unwrap();
    let end = wait(&importer);
    assert_eq!((&end["copied"], &end["left"]), (&json!(2), &json!(0)));
    assert_eq!(end["shots"], json!(["2026/2026-11-02/A1"]));
    // Lo que se deja sin marcar se cuenta.
    let extra = card.join("DCIM/100_FUJI/C1.JPG");
    fs::write(&extra, shot(12, 200)).unwrap();
    let days = read(json!(card));
    assert_eq!(days.as_array().unwrap().len(), 2, "{days}");
    importer
        .start(&app.lib, &json!(["2026-11-02"]), false, false)
        .unwrap();
    let end = wait(&importer);
    assert_eq!((&end["copied"], &end["left"]), (&json!(1), &json!(2)));
}

#[test]
fn finding_photos_does_not_bring_them_whole() {
    let list = |fake: &Fake| {
        let mut all = fake.objects(&mut || true).unwrap();
        fix_dates(&mut all, fake, &mut || true).unwrap();
        let hours: Vec<_> = all
            .iter()
            .map(|o| o.date.unwrap().format("%H:%M:%S").to_string())
            .collect();
        (hours, fake.0.lock().unwrap().opened)
    };
    let fake = Fake::default();
    {
        let mut s = fake.0.lock().unwrap();
        s.dates = true;
        // Windows da la hora en que se guardó, nueve segundos después de la toma.
        s.shift = 9;
        for (n, hour) in [("A.JPG", 9), ("A.RAF", 9), ("B.JPG", 10), ("C.JPG", 11)] {
            s.files.push(("100", n, hour, shot(hour, 200)));
        }
        s.partial = true;
    }
    // Solo se abre una, para saber si la cámara las entrega.
    let real = ["09:00:00", "09:00:00", "10:00:00", "11:00:00"].map(String::from);
    let (hours, opened) = list(&fake);
    assert_eq!((&hours[0], &hours[2..], opened), (&real[0], &real[2..], 1));

    // Sin esa orden, una foto revelada otro día en la cámara no obliga a traerlas todas.
    let old = Fake::default();
    {
        let mut s = old.0.lock().unwrap();
        s.dates = true;
        s.files.push(("100", "A.JPG", 9, {
            let taken = exif("2026:01:01 08:00:00", 200, 1, &vec![]);
            quadrants(Some(&taken))
        }));
        for (n, hour) in [("B.JPG", 10), ("C.JPG", 11), ("D.JPG", 12)] {
            let mut data = shot(hour, 200);
            data.extend([0; 64]);
            s.files.push(("100", n, hour, data));
        }
    }
    let (hours, opened) = list(&old);
    assert_eq!(hours[1..], ["10:00:00", "11:00:00", "12:00:00"]);
    assert_eq!(opened, 2);
}

#[test]
fn files_left_by_a_mac_are_not_photos() {
    for partial in [true, false] {
        let fake = Fake::default();
        {
            let mut s = fake.0.lock().unwrap();
            (s.dates, s.partial) = (true, partial);
            s.files.push(("100", "DSCF0177.JPG", 9, shot(9, 200)));
            let left = [&[0, 5, 0x16, 7][..], &[0; 4092]].concat();
            s.files.push(("100", "_DSC~177.JPG", 9, left));
        }
        let mut all = fake.objects(&mut || true).unwrap();
        camera::drop_mac_files(&mut all, &fake).unwrap();
        let names: Vec<_> = all.iter().map(|o| o.name.as_str()).collect();
        assert_eq!(names, ["DSCF0177.JPG"]);
    }
}

/// Quien solo trajo los RAF y borró algunos quiere después los JPG de los que conserva, no los borrados.
#[test]
fn completing_a_folder_does_not_bring_back_what_was_deleted() {
    let (d, app) = setup();
    let (card, dest) = (d.path().join("sd"), d.path().join("dst"));
    let day = dest.join("2026/2026-11-02");
    for n in 1..=3 {
        let shot = quadrants(Some(&exif(
            &format!("2026:11:02 10:0{n}:00"),
            640,
            1,
            &vec![],
        )));
        put(&card.join(format!("DCIM/100_FUJI/DSCF{n}.JPG")), &shot);
        put(
            &card.join(format!("DCIM/100_FUJI/DSCF{n}.RAF")),
            &raf(&shot),
        );
        // La 2 se borró de la carpeta.
        if n != 2 {
            put(&day.join(format!("DSCF{n}.RAF")), &raf(&shot));
        }
    }
    let read = || {
        let body = json!({ "source": card, "dest": dest, "backup": "" });
        assert_eq!(call(&app, "POST", "/api/import/read", body).0, 200);
        settle(&app, "/api/import", |v| v["phase"] == "reading")["days"][0].clone()
    };
    let start = |gone: bool| {
        let body = json!({ "days": ["2026-11-02"], "gone": gone });
        assert_eq!(call(&app, "POST", "/api/import/start", body).0, 200);
        settle(&app, "/api/import", |v| v["phase"] == "copying")["copied"].clone()
    };
    // Buscar dos veces no cambia lo que se propone.
    for _ in 0..2 {
        let s = read();
        assert_eq!(
            (&s["fresh"], &s["pairs"], &s["gone"]),
            (&json!(2), &json!(2), &json!(1))
        );
    }
    assert_eq!(start(false), 2);
    assert!(day.join("DSCF1.JPG").exists() && day.join("DSCF3.JPG").exists());
    assert!(!day.join("DSCF2.JPG").exists() && !day.join("DSCF2.RAF").exists());
    let s = read();
    assert_eq!(
        (&s["fresh"], &s["gone"]),
        (&json!(0), &json!(1)),
        "sigue siendo un descarte"
    );
    assert_eq!(start(true), 2);
    assert!(day.join("DSCF2.JPG").exists() && day.join("DSCF2.RAF").exists());
    // Una que trajo la app y se borró tampoco vuelve por tener un JPG nuevo.
    fs::remove_file(day.join("DSCF2.JPG")).unwrap();
    fs::remove_file(day.join("DSCF2.RAF")).unwrap();
    let s = read();
    assert_eq!(
        (&s["fresh"], &s["gone"], &s["known"]),
        (&json!(0), &json!(0), &json!(3))
    );
}
