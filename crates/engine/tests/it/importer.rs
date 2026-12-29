use crate::support::*;
use serde_json::json;
use std::{fs, path::Path, time::Duration};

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
    assert_eq!(read()["days"][0]["doubtful"], true);
    assert_eq!(
        call(&app, "POST", "/api/import/start", json!({ "days": [day] })).0,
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
        (&s["days"][0]["day"], &s["days"][0]["fresh"]),
        (&json!("2026-11-02"), &json!(2)),
        "el día sale de la fecha de captura"
    );
    assert_eq!(
        call(
            &app,
            "POST",
            "/api/import/start",
            json!({ "days": ["2026-11-02"] })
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
