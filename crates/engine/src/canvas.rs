//! Lienzos para redes: coloca de una a cuatro fotos en un tamaño fijo, con marco y fondo.
//! `ui/canvas.js` hace la misma cuenta para la vista previa; `canvas.json` y `cells.json`, en `ui/tests/fixtures`, las comparan.
use crate::{
    detail,
    error::{Error, Result, err},
    maths::js_round,
    rgb::{DPI, Rgb},
};
use serde_json::Value;

/// Calidad del JPEG de lienzos y layouts. Las redes vuelven a comprimirlo: cuanto más limpio llegue, menos se nota.
pub const QUALITY: u8 = 98;

pub type Rect = (usize, usize, usize, usize);
type Cell = (usize, usize, usize, usize);
/// Disposiciones: nombre, columnas, filas y qué ocupa cada foto en esa cuadrícula (columna, fila, ancho y alto).
const LAYOUTS: &[(&str, usize, usize, &[Cell])] = &[
    ("one", 1, 1, &[(0, 0, 1, 1)]),
    ("stack2", 1, 2, &[(0, 0, 1, 1), (0, 1, 1, 1)]),
    ("side2", 2, 1, &[(0, 0, 1, 1), (1, 0, 1, 1)]),
    ("stack3", 1, 3, &[(0, 0, 1, 1), (0, 1, 1, 1), (0, 2, 1, 1)]),
    ("side3", 3, 1, &[(0, 0, 1, 1), (1, 0, 1, 1), (2, 0, 1, 1)]),
    ("top3", 2, 2, &[(0, 0, 2, 1), (0, 1, 1, 1), (1, 1, 1, 1)]),
    ("left3", 2, 2, &[(0, 0, 1, 2), (1, 0, 1, 1), (1, 1, 1, 1)]),
    (
        "grid4",
        2,
        2,
        &[(0, 0, 1, 1), (1, 0, 1, 1), (0, 1, 1, 1), (1, 1, 1, 1)],
    ),
    (
        "stack4",
        1,
        4,
        &[(0, 0, 1, 1), (0, 1, 1, 1), (0, 2, 1, 1), (0, 3, 1, 1)],
    ),
    (
        "top4",
        3,
        3,
        &[(0, 0, 3, 2), (0, 2, 1, 1), (1, 2, 1, 1), (2, 2, 1, 1)],
    ),
    (
        "left4",
        3,
        3,
        &[(0, 0, 2, 3), (2, 0, 1, 1), (2, 1, 1, 1), (2, 2, 1, 1)],
    ),
];
enum Background {
    Color([u8; 3]),
    /// La primera foto, ampliada, muy desenfocada y algo más oscura.
    Blur,
}
pub struct Canvas {
    pub w: usize,
    pub h: usize,
    cover: bool,
    /// Marco, en tanto por ciento del lado corto.
    margin: f64,
    background: Background,
    /// Separación entre fotos, en tanto por ciento del lado corto.
    gap: f64,
    layout: &'static (&'static str, usize, usize, &'static [Cell]),
}

/// La parte de la foto que se ve en su hueco, al tamaño final. Reducirla la ablanda: se afina como al exportar una foto sola.
pub fn fitted(photo: &Rgb, from: Rect, (w, h): (usize, usize)) -> Result<Rgb> {
    let mut out = photo.part(from).resized(w, h)?;
    if w < from.2 {
        detail::crisp(&mut out);
    }
    Ok(out)
}

impl Canvas {
    /// Las fotos que pide un lienzo.
    pub fn photos(b: &Value) -> impl Iterator<Item = &str> {
        let all = b["photos"].as_array().into_iter().flatten();
        all.filter_map(|p| p["id"].as_str())
    }
    pub fn read(v: &Value) -> Result<Self> {
        let layout = match v.get("layout") {
            None => LAYOUTS.first(),
            Some(id) => LAYOUTS.iter().find(|l| Some(l.0) == id.as_str()),
        }
        .ok_or_else(|| Error::new("Ajustes del lienzo no válidos"))?;
        let cover = match v["fit"].as_str() {
            Some("whole") => false,
            Some("cover") => true,
            _ => return err("Ajustes del lienzo no válidos"),
        };
        let background = match v["background"].as_str().unwrap_or("") {
            "blur" => Background::Blur,
            c => Background::Color(color(c)?),
        };
        Ok(Self {
            w: side(v, "w")?,
            h: side(v, "h")?,
            cover,
            margin: within(v, "margin", 30.)?,
            gap: v.get("gap").map_or(Ok(0.), |_| within(v, "gap", 10.))?,
            background,
            layout,
        })
    }
    /// Una hoja para imprimir, en milímetros, puesta como la foto. Sin llenarla, el papel que sobra queda blanco.
    pub fn sheet(b: &Value, landscape: bool) -> Result<Self> {
        let mm = |i: usize| {
            b["paper"][i]
                .as_f64()
                .filter(|n| (50. ..=450.).contains(n))
                .ok_or_else(|| Error::new("Papel no válido"))
        };
        let px = |mm: f64| js_round(mm / 25.4 * f64::from(DPI)) as usize;
        let (a, z) = (px(mm(0)?), px(mm(1)?));
        let (short, long) = (a.min(z), a.max(z));
        let (cover, margin) = match b["fit"].as_str() {
            Some("whole") => (false, 0.),
            Some("frame") => (false, 5.),
            Some("cover") => (true, 0.),
            _ => return err("Papel no válido"),
        };
        Ok(Self {
            w: if landscape { long } else { short },
            h: if landscape { short } else { long },
            cover,
            margin,
            gap: 0.,
            background: Background::Color([255; 3]),
            layout: &LAYOUTS[0],
        })
    }
    /// Posición de una foto en su hueco: 0 es izquierda o arriba y 1, derecha o abajo.
    pub fn spot(v: &Value) -> Result<(f64, f64)> {
        Ok((within(v, "x", 1.)?, within(v, "y", 1.)?))
    }

    /// El hueco de cada foto en el lienzo.
    pub fn cells(&self) -> Vec<Rect> {
        let short = self.w.min(self.h) as f64;
        let m = js_round(short * self.margin / 100.) as usize;
        let gap = js_round(short * self.gap / 100.);
        let (_, cols, rows, cells) = self.layout;
        // Paso de la cuadrícula: lo que mide una casilla más la separación.
        let step = |side: usize, n: usize| ((side - 2 * m) as f64 + gap) / n as f64;
        let (sx, sy) = (step(self.w, *cols), step(self.h, *rows));
        let span = |at: usize, n: usize, step: f64| {
            let from = js_round(at as f64 * step);
            (
                from as usize,
                (js_round((at + n) as f64 * step - gap) - from) as usize,
            )
        };
        cells
            .iter()
            .map(|&(x, y, w, h)| {
                let ((x, w), (y, h)) = (span(x, w, sx), span(y, h, sy));
                (m + x, m + y, w, h)
            })
            .collect()
    }

    /// Qué trozo de la foto se usa y dónde va en el lienzo.
    pub fn place(&self, w: usize, h: usize, hole: Rect, at: (f64, f64)) -> (Rect, Rect) {
        let (sx, sy) = (hole.2 as f64 / w as f64, hole.3 as f64 / h as f64);
        let size = |n: f64, max: usize| (js_round(n) as usize).clamp(1, max);
        let shift = |free: usize, at: f64| js_round(free as f64 * at) as usize;
        if self.cover {
            return (cover(w, h, hole.2, hole.3, at, 1.), hole);
        }
        let s = sx.min(sy);
        let (dw, dh) = (size(w as f64 * s, hole.2), size(h as f64 * s, hole.3));
        let (x, y) = (
            hole.0 + shift(hole.2 - dw, at.0),
            hole.1 + shift(hole.3 - dh, at.1),
        );
        ((0, 0, w, h), (x, y, dw, dh))
    }

    /// El lienzo sin fotos. El fondo difuminado sale de la primera.
    pub fn backdrop(&self, first: &Rgb) -> Result<Rgb> {
        Ok(match self.background {
            Background::Color(c) => plain(self.w, self.h, c),
            Background::Blur => {
                let part = first.part(cover(first.w, first.h, self.w, self.h, (0.5, 0.5), 1.));
                let mut b = part.blurred(self.w, self.h)?;
                b.px.iter_mut()
                    .for_each(|v| *v = (u16::from(*v) * 3 / 4) as u8);
                b
            }
        })
    }
    pub fn paste(&self, out: &mut Rgb, photo: &Rgb, hole: Rect, at: (f64, f64)) -> Result<()> {
        let (from, to) = self.place(photo.w, photo.h, hole, at);
        let photo = fitted(photo, from, (to.2, to.3))?;
        for (y, row) in photo.px.chunks_exact(to.2 * 3).enumerate() {
            let i = ((to.1 + y) * out.w + to.0) * 3;
            out.px[i..i + row.len()].copy_from_slice(row);
        }
        Ok(())
    }
}
fn within(v: &Value, k: &str, max: f64) -> Result<f64> {
    v[k].as_f64()
        .filter(|n| (0. ..=max).contains(n))
        .ok_or_else(|| Error::new("Ajustes del lienzo no válidos"))
}
pub(crate) fn side(v: &Value, k: &str) -> Result<usize> {
    v[k].as_u64()
        .filter(|n| (320..=4096).contains(n))
        .map(|n| n as usize)
        .ok_or_else(|| Error::new("El lienzo debe medir entre 320 y 4096 px por lado"))
}
pub(crate) fn color(c: &str) -> Result<[u8; 3]> {
    let n = c
        .strip_prefix('#')
        .filter(|h| h.len() == 6 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        .and_then(|h| u32::from_str_radix(h, 16).ok())
        .ok_or_else(|| Error::new("Color de fondo no válido"))?;
    Ok([(n >> 16) as u8, (n >> 8) as u8, n as u8])
}
pub(crate) fn plain(w: usize, h: usize, color: [u8; 3]) -> Rgb {
    Rgb {
        w,
        h,
        px: color.repeat(w * h),
    }
}
/// Parte de una imagen de w × h que llena por completo un hueco, ampliada `zoom` veces.
pub(crate) fn cover(
    w: usize,
    h: usize,
    hole_w: usize,
    hole_h: usize,
    at: (f64, f64),
    zoom: f64,
) -> Rect {
    let s = (hole_w as f64 / w as f64).max(hole_h as f64 / h as f64) * zoom;
    let size = |n: usize, max: usize| (js_round(n as f64 / s) as usize).clamp(1, max);
    let (cw, ch) = (size(hole_w, w), size(hole_h, h));
    (
        js_round((w - cw) as f64 * at.0) as usize,
        js_round((h - ch) as f64 * at.1) as usize,
        cw,
        ch,
    )
}
