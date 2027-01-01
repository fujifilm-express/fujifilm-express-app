//! Layouts: páginas seguidas, como las de un carrusel, con marcos que pueden estar vacíos o seguir en la página siguiente.
//! `ui/layout.js` encuadra igual en la pantalla; `layout.json`, en `ui/tests/fixtures`, compara las dos cuentas.
use crate::{
    canvas::{self, Rect, color, cover, side},
    error::{Error, Result, err},
    maths::js_round,
    rgb::Rgb,
    text::Text,
};
use serde_json::{Value, json};

const MAX_PAGES: usize = 20; // lo que admite un carrusel de Instagram
const MAX_ITEMS: usize = 200;

pub struct Item {
    pub photo: Option<String>,
    /// Un marco es para una foto o para un texto.
    pub text: Option<Text>,
    /// Esquina superior izquierda, contada desde el principio de la primera página. Puede quedar fuera.
    pub x: i64,
    pub y: i64,
    pub w: usize,
    pub h: usize,
    /// Qué parte de la foto se ve: 0 es izquierda o arriba y 1, derecha o abajo.
    at: (f64, f64),
    zoom: f64,
}
pub struct Layout {
    pub w: usize,
    pub h: usize,
    pub pages: usize,
    background: [u8; 3],
    /// Margen y separación en tanto por ciento. Solo los usa la interfaz; las versiones 0.12 no los guardaban.
    spacing: [Option<f64>; 2],
    pub items: Vec<Item>,
}

fn bad() -> Error {
    Error::new("Layout no válido")
}
impl Item {
    pub fn read(v: &Value) -> Result<Self> {
        let whole = |k: &str, min: i64, max: i64| {
            v[k].as_i64()
                .filter(|n| (min..=max).contains(n))
                .ok_or_else(bad)
        };
        let real = |k: &str, min: f64, max: f64| {
            v[k].as_f64()
                .filter(|n| (min..=max).contains(n))
                .ok_or_else(bad)
        };
        let item = Self {
            photo: match &v["photo"] {
                Value::Null => None,
                Value::String(s) => Some(s.clone()),
                _ => return Err(bad()),
            },
            text: Text::read(v)?,
            x: whole("x", -200_000, 200_000)?,
            y: whole("y", -20_000, 20_000)?,
            w: whole("w", 8, 100_000)? as usize,
            h: whole("h", 8, 10_000)? as usize,
            at: (real("fx", 0., 1.)?, real("fy", 0., 1.)?),
            zoom: real("zoom", 0.1, 8.)?,
        };
        if item.text.is_some() && item.photo.is_some() {
            return Err(bad());
        }
        // El marco se dibuja entero en memoria antes de repartirlo por páginas.
        if item.text.is_none() && item.w * item.h > 100_000_000 {
            return err("Hay un marco demasiado grande");
        }
        Ok(item)
    }
    /// Qué parte de una foto de w × h se ve y en qué parte del marco. Con menos de 1 no lo llena y asoma el fondo.
    pub fn part(&self, w: usize, h: usize) -> (Rect, Rect) {
        let s = (self.w as f64 / w as f64).max(self.h as f64 / h as f64) * self.zoom;
        let tw = (js_round(w as f64 * s) as usize).clamp(1, self.w);
        let th = (js_round(h as f64 * s) as usize).clamp(1, self.h);
        let to = (
            js_round((self.w - tw) as f64 * self.at.0) as usize,
            js_round((self.h - th) as f64 * self.at.1) as usize,
            tw,
            th,
        );
        (cover(w, h, self.w, self.h, self.at, self.zoom), to)
    }
}

impl Layout {
    pub fn read(v: &Value) -> Result<Self> {
        let items = v["items"]
            .as_array()
            .filter(|i| i.len() <= MAX_ITEMS)
            .ok_or_else(bad)?;
        Ok(Self {
            w: side(v, "w")?,
            h: side(v, "h")?,
            pages: v["pages"]
                .as_u64()
                .map(|n| n as usize)
                .filter(|n| (1..=MAX_PAGES).contains(n))
                .ok_or_else(|| Error::new("Un layout tiene entre 1 y 20 páginas"))?,
            background: color(v["background"].as_str().unwrap_or(""))?,
            spacing: ["margin", "gap"].map(|k| v[k].as_f64().filter(|n| (0. ..=50.).contains(n))),
            items: items.iter().map(Item::read).collect::<Result<_>>()?,
        })
    }
    /// Lo que se guarda, sin las fotos: van en su tabla para seguirlas si se mueven.
    pub fn json(&self) -> Value {
        let [r, g, b] = self.background;
        let items: Vec<Value> = self
            .items
            .iter()
            .map(|i| {
                let mut v = json!({ "x": i.x, "y": i.y, "w": i.w, "h": i.h, "fx": i.at.0, "fy": i.at.1, "zoom": i.zoom });
                if let Some(t) = &i.text {
                    t.write(&mut v);
                }
                v
            })
            .collect();
        json!({ "w": self.w, "h": self.h, "pages": self.pages, "background": format!("#{r:02x}{g:02x}{b:02x}"), "margin": self.spacing[0], "gap": self.spacing[1], "items": items })
    }
    /// Marcos que se ven en una página, contada desde 0, de atrás adelante.
    pub fn on_page(&self, page: usize) -> impl Iterator<Item = &Item> {
        let (from, to) = ((page * self.w) as i64, ((page + 1) * self.w) as i64);
        self.items.iter().filter(move |i| {
            // La sombra de un texto puede asomar en la página de al lado.
            let r = i.text.as_ref().map_or(0, |t| t.reach().ceil() as i64);
            i.x - r < to
                && i.x + i.w as i64 + r > from
                && i.y - r < self.h as i64
                && i.y + i.h as i64 + r > 0
        })
    }
    pub fn photos_on(&self, page: usize) -> impl Iterator<Item = &str> {
        self.on_page(page).filter_map(|i| i.photo.as_deref())
    }
    pub fn blank(&self) -> Rgb {
        canvas::plain(self.w, self.h, self.background)
    }
    /// Escribe en una página la parte del texto que le toca.
    pub fn write(&self, out: &mut Rgb, text: &Text, item: &Item, page: usize) -> Result<()> {
        let left = item.x - (page * self.w) as i64;
        text.draw(out, left as f64, item.y as f64, item.w as f64)
    }
    /// Dibuja en una página la parte de la foto que le toca. Se reduce entera, para que siga sin saltos en la siguiente.
    pub fn paste(&self, out: &mut Rgb, photo: &Rgb, item: &Item, page: usize) -> Result<()> {
        let (from, (x, y, w, h)) = item.part(photo.w, photo.h);
        let photo = canvas::fitted(photo, from, (w, h))?;
        let left = item.x + x as i64 - (page * self.w) as i64;
        let top = item.y + y as i64;
        let (x0, x1) = (left.max(0), (left + w as i64).min(self.w as i64));
        let (y0, y1) = (top.max(0), (top + h as i64).min(self.h as i64));
        if x0 >= x1 {
            return Ok(());
        }
        let n = (x1 - x0) as usize * 3;
        for y in y0..y1 {
            let from = ((y - top) as usize * w + (x0 - left) as usize) * 3;
            let to = (y as usize * self.w + x0 as usize) * 3;
            out.px[to..to + n].copy_from_slice(&photo.px[from..from + n]);
        }
        Ok(())
    }
}
