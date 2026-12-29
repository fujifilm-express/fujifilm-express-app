//! Layouts: páginas seguidas, como las de un carrusel, con marcos que pueden estar vacíos o seguir en la página siguiente.
//! `ui/layout.js` encuadra igual en la pantalla; `layout.json`, en `ui/tests/fixtures`, compara las dos cuentas.
use crate::{
    canvas::{self, Rect, color, cover, side},
    develop::Rgb,
    error::{Error, Result, err},
};
use serde_json::{Value, json};

const MAX_PAGES: usize = 20; // lo que admite un carrusel de Instagram
const MAX_ITEMS: usize = 200;

pub struct Item {
    pub photo: Option<String>,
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
            x: whole("x", -200_000, 200_000)?,
            y: whole("y", -20_000, 20_000)?,
            w: whole("w", 8, 100_000)? as usize,
            h: whole("h", 8, 10_000)? as usize,
            at: (real("fx", 0., 1.)?, real("fy", 0., 1.)?),
            zoom: real("zoom", 1., 8.)?,
        };
        // El marco se dibuja entero en memoria antes de repartirlo por páginas.
        if item.w * item.h > 100_000_000 {
            return err("Hay un marco demasiado grande");
        }
        Ok(item)
    }
    /// Parte de una foto de w × h que se ve en el marco.
    pub fn part(&self, w: usize, h: usize) -> Rect {
        cover(w, h, self.w, self.h, self.at, self.zoom)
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
            items: items.iter().map(Item::read).collect::<Result<_>>()?,
        })
    }
    /// Lo que se guarda, sin las fotos: van en su tabla para seguirlas si se mueven.
    pub fn json(&self) -> Value {
        let [r, g, b] = self.background;
        let items: Vec<Value> = self
            .items
            .iter()
            .map(|i| json!({ "x": i.x, "y": i.y, "w": i.w, "h": i.h, "fx": i.at.0, "fy": i.at.1, "zoom": i.zoom }))
            .collect();
        json!({ "w": self.w, "h": self.h, "pages": self.pages, "background": format!("#{r:02x}{g:02x}{b:02x}"), "items": items })
    }
    /// Marcos que se ven en una página, contada desde 0, de atrás adelante.
    pub fn on_page(&self, page: usize) -> impl Iterator<Item = &Item> {
        let (from, to) = ((page * self.w) as i64, ((page + 1) * self.w) as i64);
        self.items.iter().filter(move |i| {
            i.x < to && i.x + i.w as i64 > from && i.y < self.h as i64 && i.y + i.h as i64 > 0
        })
    }
    pub fn blank(&self) -> Rgb {
        canvas::plain(self.w, self.h, self.background)
    }
    /// Dibuja en una página la parte de la foto que le toca. Se reduce entera, para que siga sin saltos en la siguiente.
    pub fn paste(&self, out: &mut Rgb, photo: &Rgb, item: &Item, page: usize) -> Result<()> {
        let photo = photo
            .part(item.part(photo.w, photo.h))
            .resized(item.w, item.h)?;
        let left = item.x - (page * self.w) as i64;
        let (x0, x1) = (left.max(0), (left + item.w as i64).min(self.w as i64));
        let (y0, y1) = (item.y.max(0), (item.y + item.h as i64).min(self.h as i64));
        if x0 >= x1 {
            return Ok(());
        }
        let n = (x1 - x0) as usize * 3;
        for y in y0..y1 {
            let from = ((y - item.y) as usize * item.w + (x0 - left) as usize) * 3;
            let to = (y as usize * self.w + x0 as usize) * 3;
            out.px[to..to + n].copy_from_slice(&photo.px[from..from + n]);
        }
        Ok(())
    }
}
