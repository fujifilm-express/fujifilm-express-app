//! Biblioteca temporal y fotos de mentira con los mismos metadatos que escribe una X-T4.
use fuji_engine::{
    api::{App, Request},
    rgb::Rgb,
};
use serde_json::{Value, json};
use std::{fs, path::Path, sync::Arc, thread::sleep, time::Duration};

pub fn call(app: &Arc<App>, method: &str, path: &str, body: Value) -> (u16, Value) {
    let (path, query) = path.split_once('?').unwrap_or((path, ""));
    let r = app.desktop_request(&Request {
        method: method.into(),
        path: path.into(),
        query: query.into(),
        body: body.to_string().into_bytes(),
        content_type: "application/json".into(),
        ..Default::default()
    });
    (
        r.status,
        serde_json::from_slice(&r.body).unwrap_or(Value::Null),
    )
}
pub fn setup() -> (tempfile::TempDir, Arc<App>) {
    let d = tempfile::tempdir().unwrap();
    let a = App::new(&d.path().join("datos"), 0, None).unwrap();
    (d, a)
}
pub fn photo(file: &Path, seed: u8) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let px: Vec<u8> = (0..300 * 200 * 3)
        .map(|i| (i as u32 * 7 / 90) as u8 ^ seed)
        .collect();
    fs::write(
        file,
        Rgb { w: 300, h: 200, px }.jpeg(90, true, None).unwrap(),
    )
    .unwrap();
}
pub fn settle(app: &Arc<App>, path: &str, busy: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..500 {
        let v = call(app, "GET", path, json!(null)).1;
        if !busy(&v) {
            return v;
        }
        sleep(Duration::from_millis(10));
    }
    panic!("no termina: {path}")
}
pub fn scan(app: &Arc<App>, root: &Path) -> Value {
    let r = root.to_str().unwrap();
    assert_eq!(call(app, "POST", "/api/scan", json!({ "path": r })).0, 200);
    settle(app, "/api/status", |v| v["running"] == true);
    let (_, v) = call(
        app,
        "GET",
        &format!(
            "/api/photos?root={}",
            r.replace('\\', "%5C").replace(':', "%3A")
        ),
        json!(null),
    );
    v
}
pub fn settings() -> Value {
    json!({ "simulation": "Classic Chrome", "monoWarmCool": 0, "monoMagentaGreen": 0, "grain": "Weak Small", "colorChrome": "Strong", "colorChromeBlue": "Off", "whiteBalance": "5200K",
    "wbRed": 1, "wbBlue": -5, "dynamicRange": "DR400", "highlight": -1.5, "shadow": 0, "color": 4, "sharpness": 0, "noiseReduction": -4, "clarity": 0 })
}

/// Notas de Fujifilm: etiqueta y valores (tipo 8 = enteros de 16 bits con signo, 9 = de 32).
pub type Notes = Vec<(u16, u16, Vec<i32>)>;
/// Classic Chrome · DR400 · 5200K · R+1 B−5, tal como lo graba la cámara.
pub fn classic_chrome() -> Notes {
    vec![
        (0x1001, 3, vec![2]),
        (0x1002, 3, vec![0xff0]),
        (0x1003, 3, vec![0xc0]),
        (0x1005, 3, vec![5200]),
        (0x100a, 9, vec![20, -100]),
        (0x100e, 3, vec![0x2e0]),
        (0x100f, 9, vec![0]),
        (0x1040, 9, vec![0]),
        (0x1041, 9, vec![-16]),
        (0x1047, 9, vec![64]),
        (0x1048, 9, vec![64]),
        (0x104c, 3, vec![32]),
        (0x104e, 9, vec![32]),
        (0x1401, 3, vec![0x600]),
        (0x1402, 3, vec![1]),
        (0x1403, 3, vec![400]),
    ]
}
fn ifd(base: usize, entries: &[(u16, u16, u32, Vec<u8>)]) -> Vec<u8> {
    let mut out = (entries.len() as u16).to_le_bytes().to_vec();
    let (mut extra, after) = (Vec::<u8>::new(), base + 2 + entries.len() * 12 + 4);
    for (tag, kind, count, data) in entries {
        out.extend(tag.to_le_bytes());
        out.extend(kind.to_le_bytes());
        out.extend(count.to_le_bytes());
        if data.len() <= 4 {
            let mut d = data.clone();
            d.resize(4, 0);
            out.extend(d);
        } else {
            out.extend(((after + extra.len()) as u32).to_le_bytes());
            extra.extend(data);
        }
    }
    out.extend([0; 4]);
    out.extend(extra);
    out
}
/// Bloque EXIF con fecha, ISO, orientación y notas de Fujifilm.
pub fn exif(taken: &str, iso: u16, orientation: u16, notes: &Notes) -> Vec<u8> {
    let notes: Vec<_> = notes
        .iter()
        .map(|(tag, kind, v)| {
            let data = v
                .iter()
                .flat_map(|n| {
                    if *kind == 9 {
                        n.to_le_bytes().to_vec()
                    } else {
                        (*n as u16).to_le_bytes().to_vec()
                    }
                })
                .collect();
            (*tag, *kind, v.len() as u32, data)
        })
        .collect();
    let mut maker = b"FUJIFILM\x0c\0\0\0".to_vec();
    maker.extend(ifd(12, &notes));
    let ascii = |s: &str| (s.len() as u32 + 1, [s.as_bytes(), &[0]].concat());
    let ((dn, date), (mn, model)) = (ascii(taken), ascii("X-T4"));
    let main = |sub: u32| {
        ifd(
            8,
            &[
                (0x110, 2, mn, model.clone()),
                (0x112, 3, 1, orientation.to_le_bytes().to_vec()),
                (0x8769, 4, 1, sub.to_le_bytes().to_vec()),
            ],
        )
    };
    let at = 8 + main(0).len();
    let sub = ifd(
        at,
        &[
            (0x8827, 3, 1, iso.to_le_bytes().to_vec()),
            (0x9003, 2, dn, date),
            (0x927c, 7, maker.len() as u32, maker),
            (0xa002, 3, 1, 300u16.to_le_bytes().to_vec()),
            (0xa003, 3, 1, 200u16.to_le_bytes().to_vec()),
        ],
    );
    [b"Exif\0\0II*\0\x08\0\0\0".to_vec(), main(at as u32), sub].concat()
}
/// Un color por cuadrante: rojo y verde arriba, azul y blanco abajo.
pub fn quadrants(exif: Option<&[u8]>) -> Vec<u8> {
    let px = (0..200 * 300)
        .flat_map(|i| match (i / 300 < 100, i % 300 < 150) {
            (true, true) => [250, 0, 0],
            (true, false) => [0, 250, 0],
            (false, true) => [0, 0, 250],
            _ => [250; 3],
        })
        .collect();
    Rgb { w: 300, h: 200, px }.jpeg(98, true, exif).unwrap()
}
/// Un RAF mínimo: la cabecera de la cámara y su JPEG incrustado.
pub fn raf(jpeg: &[u8]) -> Vec<u8> {
    let mut head = vec![0; 160];
    head[..32].copy_from_slice(b"FUJIFILMCCD-RAW 0201FF159505X-T4");
    head[84..88].copy_from_slice(&160u32.to_be_bytes());
    head[88..92].copy_from_slice(&(jpeg.len() as u32).to_be_bytes());
    [head, jpeg.to_vec()].concat()
}
pub fn put(file: &Path, data: &[u8]) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, data).unwrap();
}
pub fn find<'a>(v: &'a Value, name: &str) -> Option<&'a Value> {
    v["photos"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] == name)
}
