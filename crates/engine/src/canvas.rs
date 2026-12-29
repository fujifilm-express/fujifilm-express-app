//! Lienzos para redes: coloca una foto en un tamaño fijo, con marco y fondo.
//! `ui/canvas.js` hace la misma cuenta para la vista previa; `ui/tests/fixtures/canvas.json` las compara.
use crate::{
    develop::{Rgb, js_round},
    error::{Error, Result, err},
};
use serde_json::Value;

pub type Rect = (usize, usize, usize, usize);
enum Background {
    Color([u8; 3]),
    /// La propia foto, ampliada, muy desenfocada y algo más oscura.
    Blur,
}
pub struct Canvas {
    pub w: usize,
    pub h: usize,
    cover: bool,
    /// Marco, en tanto por ciento del lado corto.
    margin: f64,
    background: Background,
    /// Posición de la foto en el hueco: 0 es izquierda o arriba y 1, derecha o abajo.
    at: (f64, f64),
}

impl Canvas {
    pub fn read(v: &Value) -> Result<Self> {
        let side = |k: &str| {
            v[k].as_u64()
                .filter(|n| (320..=4096).contains(n))
                .map(|n| n as usize)
                .ok_or_else(|| Error::new("El lienzo debe medir entre 320 y 4096 px por lado"))
        };
        let within = |k: &str, max: f64| {
            v[k].as_f64()
                .filter(|n| (0. ..=max).contains(n))
                .ok_or_else(|| Error::new("Ajustes del lienzo no válidos"))
        };
        let cover = match v["fit"].as_str() {
            Some("whole") => false,
            Some("cover") => true,
            _ => return err("Ajustes del lienzo no válidos"),
        };
        let background = match v["background"].as_str().unwrap_or("") {
            "blur" => Background::Blur,
            c => {
                let n = c
                    .strip_prefix('#')
                    .filter(|h| h.len() == 6 && h.bytes().all(|b| b.is_ascii_hexdigit()))
                    .and_then(|h| u32::from_str_radix(h, 16).ok())
                    .ok_or_else(|| Error::new("Color de fondo no válido"))?;
                Background::Color([(n >> 16) as u8, (n >> 8) as u8, n as u8])
            }
        };
        Ok(Self {
            w: side("w")?,
            h: side("h")?,
            cover,
            margin: within("margin", 30.)?,
            background,
            at: (within("x", 1.)?, within("y", 1.)?),
        })
    }

    /// Qué trozo de la foto se usa y dónde va en el lienzo.
    pub fn place(&self, w: usize, h: usize) -> (Rect, Rect) {
        let m = js_round(self.w.min(self.h) as f64 * self.margin / 100.) as usize;
        let hole = (m, m, self.w - 2 * m, self.h - 2 * m);
        let (sx, sy) = (hole.2 as f64 / w as f64, hole.3 as f64 / h as f64);
        let size = |n: f64, max: usize| (js_round(n) as usize).clamp(1, max);
        let shift = |free: usize, at: f64| js_round(free as f64 * at) as usize;
        if self.cover {
            return (cover(w, h, hole.2, hole.3, self.at), hole);
        }
        let s = sx.min(sy);
        let (dw, dh) = (size(w as f64 * s, hole.2), size(h as f64 * s, hole.3));
        let (x, y) = (
            m + shift(hole.2 - dw, self.at.0),
            m + shift(hole.3 - dh, self.at.1),
        );
        ((0, 0, w, h), (x, y, dw, dh))
    }

    pub fn draw(&self, photo: Rgb) -> Result<Rgb> {
        let (from, to) = self.place(photo.w, photo.h);
        let mut out = match self.background {
            Background::Color(c) => Rgb {
                w: self.w,
                h: self.h,
                px: c.repeat(self.w * self.h),
            },
            Background::Blur => {
                let part = photo.part(cover(photo.w, photo.h, self.w, self.h, (0.5, 0.5)));
                let mut b = part.blurred(self.w, self.h)?;
                b.px.iter_mut()
                    .for_each(|v| *v = (u16::from(*v) * 3 / 4) as u8);
                b
            }
        };
        let photo = photo.part(from).resized(to.2, to.3)?;
        for (y, row) in photo.px.chunks_exact(to.2 * 3).enumerate() {
            let i = ((to.1 + y) * out.w + to.0) * 3;
            out.px[i..i + row.len()].copy_from_slice(row);
        }
        Ok(out)
    }
}
/// Parte de una imagen de w × h que llena por completo un hueco.
fn cover(w: usize, h: usize, hole_w: usize, hole_h: usize, at: (f64, f64)) -> Rect {
    let s = (hole_w as f64 / w as f64).max(hole_h as f64 / h as f64);
    let size = |n: usize, max: usize| (js_round(n as f64 / s) as usize).clamp(1, max);
    let (cw, ch) = (size(hole_w, w), size(hole_h, h));
    (
        js_round((w - cw) as f64 * at.0) as usize,
        js_round((h - ch) as f64 * at.1) as usize,
        cw,
        ch,
    )
}
