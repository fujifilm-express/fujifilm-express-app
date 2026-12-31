use crate::support::*;
use fuji_engine::error::{Error, Result};
use serde_json::json;
use std::{fs, path::PathBuf};

/// Hace de papelera: mueve los archivos a `bin`.
fn to(bin: PathBuf) -> impl Fn(&[PathBuf]) -> Result<()> {
    fs::create_dir_all(&bin).unwrap();
    move |files| {
        for f in files {
            fs::rename(f, bin.join(f.file_name().unwrap()))?;
        }
        Ok(())
    }
}

/// Un disco con papelera.
fn any(_: &[PathBuf]) -> Result<()> {
    Ok(())
}

#[test]
fn borrar_se_lleva_todos_sus_archivos_y_al_restaurar_vuelve_lo_anotado() {
    let (d, app) = setup();
    let (root, bin) = (d.path().join("fotos"), d.path().join("papelera"));
    for (i, n) in ["DSCF1", "DSCF10", "DSCF2"].iter().enumerate() {
        photo(&root.join(format!("{n}.JPG")), i as u8);
    }
    put(
        &root.join("DSCF1.RAF"),
        &raf(&fs::read(root.join("DSCF1.JPG")).unwrap()),
    );
    put(&root.join("DSCF1.xmp"), b"<x/>");
    let v = scan(&app, &root);
    let id = find(&v, "DSCF1").unwrap()["id"].clone();
    assert_eq!(
        call(&app, "POST", "/api/rate", json!({ "id": id, "rating": 4 })).0,
        200
    );

    let ask = json!({ "photos": [id], "check": true });
    let recycle = to(bin.clone());
    assert_eq!(
        app.lib.trash(&ask, any, &recycle).unwrap(),
        json!({ "raf": 1, "jpg": 1, "layouts": 0 })
    );
    // En un disco sin papelera se dice ya al preguntar.
    let no = |f: &[PathBuf]| {
        assert_eq!(f.len(), 3, "RAF, JPG y XMP");
        Err(Error::new("sin papelera"))
    };
    let r = app.lib.trash(&ask, no, &recycle);
    assert_eq!(r.unwrap_err().message, "sin papelera");
    assert!(root.join("DSCF1.RAF").exists(), "preguntar no borra");

    let r = app
        .lib
        .trash(&json!({ "photos": [id] }), any, &recycle)
        .unwrap();
    assert_eq!(r, json!({ "deleted": 1, "kept": [], "problem": null }));
    let left = |p: &PathBuf| {
        let mut n: Vec<_> = fs::read_dir(p)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        n.sort();
        n
    };
    assert_eq!(left(&bin), ["DSCF1.JPG", "DSCF1.RAF", "DSCF1.xmp"]);
    assert_eq!(left(&root), ["DSCF10.JPG", "DSCF2.JPG"]);
    let v = scan(&app, &root);
    assert!(find(&v, "DSCF1").is_none());

    for n in left(&bin) {
        fs::rename(bin.join(&n), root.join(&n)).unwrap();
    }
    let v = scan(&app, &root);
    assert_eq!(find(&v, "DSCF1").unwrap()["rating"], 4);
}

#[test]
fn si_la_papelera_falla_no_sigue_y_lo_cuenta() {
    let (d, app) = setup();
    let root = d.path().join("fotos");
    for (i, n) in ["A", "B", "C"].iter().enumerate() {
        photo(&root.join(format!("{n}.JPG")), i as u8);
    }
    let v = scan(&app, &root);
    let ids: Vec<_> = ["A", "B", "C"]
        .map(|n| find(&v, n).unwrap()["id"].clone())
        .into();
    let tried = std::cell::Cell::new(0);
    let r = app
        .lib
        .trash(&json!({ "photos": ids }), any, |f: &[PathBuf]| {
            tried.set(tried.get() + f.len());
            Err(Error::new("sin papelera"))
        })
        .unwrap();
    assert_eq!(tried.get(), 1, "la primera va sola");
    assert_eq!(
        r,
        json!({ "deleted": 0, "kept": ["A", "B", "C"], "problem": "sin papelera" })
    );
    assert_eq!(scan(&app, &root)["photos"].as_array().unwrap().len(), 3);
    let none = |_: &[PathBuf]| -> Result<()> { panic!("no debe llegar") };
    assert!(app.lib.trash(&json!({ "photos": [] }), any, none).is_err());
    assert!(
        app.lib
            .trash(&json!({ "photos": ["nada"] }), any, none)
            .is_err()
    );
}
