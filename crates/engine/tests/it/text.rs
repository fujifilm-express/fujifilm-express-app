use fuji_engine::{
    develop::Rgb,
    layout::Layout,
    text::{BASE, LINE, Text},
};
use serde_json::{Value, json};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../../ui/tests/fixtures/text.json")).unwrap()
}
fn text(words: &str, font: &str, size: f64, align: &str) -> Value {
    json!({ "x": 0, "y": 0, "w": 300, "h": 200, "fx": 0.5, "fy": 0.5, "zoom": 1, "text": words, "font": font, "size": size, "color": "#000000", "align": align })
}
fn white(w: usize, h: usize) -> Rgb {
    let px = vec![255; w * h * 3];
    Rgb { w, h, px }
}
/// Caja de lo dibujado: izquierda, arriba, derecha y abajo.
fn ink(img: &Rgb) -> Option<[usize; 4]> {
    let mut b: Option<[usize; 4]> = None;
    for (i, p) in img.px.chunks(3).enumerate().filter(|(_, p)| p[0] < 128) {
        let (x, y) = (i % img.w, i / img.w);
        assert_eq!(p[0], p[1]);
        b = Some(b.map_or([x, y, x, y], |[l, t, r, d]| {
            [l.min(x), t.min(y), r.max(x), d.max(y)]
        }));
    }
    b
}
fn drawn(v: &Value) -> [usize; 4] {
    let mut out = white(300, 200);
    let t = Text::read(v).unwrap().unwrap();
    t.draw(&mut out, 0., 0., 300.).unwrap();
    ink(&out).unwrap()
}

#[test]
fn every_font_has_every_letter_the_interface_lets_through() {
    let f = fixture();
    assert_eq!(f["line"], json!(LINE));
    let mut all: Vec<char> = f["more"].as_str().unwrap().chars().collect();
    for r in f["ranges"].as_array().unwrap() {
        let n = |i: usize| r[i].as_u64().unwrap() as u32;
        all.extend((n(0)..=n(1)).filter_map(char::from_u32));
    }
    let mut missing = Vec::new();
    for font in f["fonts"].as_array().unwrap() {
        for c in &all {
            let t = Text::read(&text(&c.to_string(), font.as_str().unwrap(), 20., "left"));
            if t.unwrap()
                .unwrap()
                .draw(&mut white(40, 40), 0., 0., 40.)
                .is_err()
            {
                missing.push(format!("{font} {:x} {c}", *c as u32));
            }
        }
    }
    assert!(missing.is_empty(), "{missing:?}");
}
#[test]
fn a_text_sits_on_its_line_and_side() {
    let size = 60.;
    let [l, top, r, base] = drawn(&text("H", "modern", size, "left"));
    assert!((base as f64 - BASE * size).abs() <= 1.5 && top > 0);
    let wide = r - l;
    let c = drawn(&text("H", "modern", size, "center"));
    assert!((c[0] + c[2]).abs_diff(300) <= 2 && (c[2] - c[0]).abs_diff(wide) <= 1);
    let e = drawn(&text("H", "modern", size, "right"));
    assert!((300 - e[2]).abs_diff(l) <= 2);
    let two = drawn(&text("H\nH", "modern", size, "left"));
    assert!((two[3] as f64 - (BASE + LINE) * size).abs() <= 1.5);
}
#[test]
fn a_text_goes_on_in_the_next_page_and_over_the_photos() {
    let mut i = text("MMM", "heavy", 80., "center");
    (i["x"], i["y"]) = (json!(250), json!(-20));
    let l = Layout::read(
        &json!({ "w": 400, "h": 500, "pages": 2, "background": "#ffffff", "items": [i] }),
    )
    .unwrap();
    let page = |n| {
        let mut out = l.blank();
        for i in l.on_page(n) {
            l.write(&mut out, i.text.as_ref().unwrap(), i, n).unwrap();
        }
        ink(&out).unwrap()
    };
    let (a, b) = (page(0), page(1));
    assert!(a[2] == 399 && b[0] == 0, "{a:?} {b:?}");
    // Lo guardado vuelve igual.
    let again = Layout::read(&l.json()).unwrap();
    assert_eq!(again.json(), l.json());
    assert_eq!(l.json()["items"][0]["text"], "MMM");
    assert_eq!(l.json()["items"][0]["align"], "center");
}
#[test]
fn odd_texts_are_refused() {
    let read = |k: &str, v: Value| {
        let mut t = text("a", "modern", 20., "left");
        t[k] = v;
        Text::read(&t)
    };
    for (k, v) in [
        ("font", json!("Arial")),
        ("size", json!(0)),
        ("color", json!("red")),
        ("align", json!("top")),
        ("text", json!(3)),
        ("text", json!("a".repeat(501))),
    ] {
        assert!(read(k, v.clone()).is_err(), "{k} {v}");
    }
    let t = read("text", json!("a😀")).unwrap().unwrap();
    let e = t.draw(&mut white(50, 50), 0., 0., 50.).unwrap_err();
    assert!(e.message.contains('😀'));
    let mut both = text("a", "modern", 20., "left");
    both["photo"] = json!("x");
    let doc = json!({ "w": 400, "h": 500, "pages": 1, "background": "#ffffff", "items": [both] });
    assert!(Layout::read(&doc).is_err());
}
#[test]
fn a_shadow_goes_around_the_text_and_into_the_next_page() {
    let mut v = text("H", "heavy", 100., "center");
    (v["color"], v["shadow"]) = (json!("#ffffff"), json!(true));
    let draw = |v: &Value| {
        let mut out = white(300, 200);
        let t = Text::read(v).unwrap().unwrap();
        t.draw(&mut out, 0., 0., 300.).unwrap();
        out
    };
    let out = draw(&v);
    let at = |x: usize, y: usize| out.px[(y * 300 + x) * 3];
    // Negra y suave entre los palos de la H, y nada lejos.
    assert!((60..230).contains(&at(150, 30)), "{}", at(150, 30));
    assert_eq!((at(2, 100), at(297, 100)), (255, 255));
    v["shadow"] = json!(false);
    assert!(draw(&v).px.iter().all(|p| *p == 255));
    // La caja termina justo en el borde de la página: solo pasa la sombra.
    v["shadow"] = json!(true);
    (v["x"], v["w"]) = (json!(310), json!(90));
    let l = Layout::read(
        &json!({ "w": 400, "h": 500, "pages": 2, "background": "#ffffff", "items": [v] }),
    )
    .unwrap();
    assert_eq!(l.on_page(1).count(), 1);
    assert_eq!(Layout::read(&l.json()).unwrap().json(), l.json());
    assert_eq!(l.json()["items"][0]["shadow"], true);
}
