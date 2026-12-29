//! Texto de los layouts. Las fuentes van dentro del ejecutable y la interfaz usa las mismas, así que se ve igual en los dos sitios.
//! `ui/layout-text.js` y `ui/layout.css` llevan las mismas medidas; `text.json`, en `ui/tests/fixtures`, las comprueba.
use crate::{
    canvas::color,
    develop::Rgb,
    error::{Error, Result, err},
};
use ab_glyph_rasterizer::{Point, Rasterizer, point};
use rustybuzz::{
    Face, UnicodeBuffer,
    ttf_parser::{GlyphId, OutlineBuilder},
};
use serde_json::{Value, json};

const FONTS: &[(&str, &[u8])] = &[
    ("modern", include_bytes!("../../../ui/fonts/modern.ttf")),
    ("heavy", include_bytes!("../../../ui/fonts/heavy.ttf")),
    ("poster", include_bytes!("../../../ui/fonts/poster.ttf")),
    ("serif", include_bytes!("../../../ui/fonts/serif.ttf")),
    (
        "typewriter",
        include_bytes!("../../../ui/fonts/typewriter.ttf"),
    ),
    ("hand", include_bytes!("../../../ui/fonts/hand.ttf")),
];
/// Alto de línea y línea base, en partes del tamaño de letra. La hoja de estilos los fija para todas las fuentes.
pub const LINE: f64 = 1.15;
pub const BASE: f64 = 0.875;
/// Sombra, en partes del tamaño: cuánto baja y cuánto se difumina (sigma). También, lo que tapa.
const DROP: f64 = 0.04;
const SOFT: f64 = 0.12;
const DARK: f32 = 0.6;
const MAX_CHARS: usize = 500;

pub struct Text {
    pub words: String,
    font: &'static str,
    size: f64,
    color: [u8; 3],
    /// Reparto del hueco de cada línea: 0 a la izquierda, 0,5 centrada y 1 a la derecha.
    align: f64,
    shadow: bool,
}
const ALIGN: [(&str, f64); 3] = [("left", 0.), ("center", 0.5), ("right", 1.)];

fn bad() -> Error {
    Error::new("Texto no válido")
}
impl Text {
    /// Los marcos sin `text` son para fotos.
    pub fn read(v: &Value) -> Result<Option<Self>> {
        let words = match &v["text"] {
            Value::Null => return Ok(None),
            Value::String(s) => s.clone(),
            _ => return Err(bad()),
        };
        if words.chars().count() > MAX_CHARS {
            return err("Un texto tiene como mucho 500 letras");
        }
        let name = |k: &str| v[k].as_str().unwrap_or("");
        Ok(Some(Self {
            font: FONTS
                .iter()
                .find(|f| f.0 == name("font"))
                .ok_or_else(bad)?
                .0,
            size: v["size"]
                .as_f64()
                .filter(|s| (4. ..=4000.).contains(s))
                .ok_or_else(bad)?,
            color: color(name("color"))?,
            align: ALIGN
                .iter()
                .find(|a| a.0 == name("align"))
                .ok_or_else(bad)?
                .1,
            shadow: v["shadow"] == true,
            words,
        }))
    }
    pub fn write(&self, to: &mut Value) {
        let [r, g, b] = self.color;
        to["text"] = json!(self.words);
        to["font"] = json!(self.font);
        to["size"] = json!(self.size);
        to["color"] = json!(format!("#{r:02x}{g:02x}{b:02x}"));
        to["align"] = json!(ALIGN.iter().find(|a| a.1 == self.align).map(|a| a.0));
        if self.shadow {
            to["shadow"] = json!(true);
        }
    }
    /// Hasta dónde llega la sombra fuera de la caja.
    pub fn reach(&self) -> f64 {
        if self.shadow {
            (SOFT * 3. + DROP) * self.size
        } else {
            0.
        }
    }
    /// Negra si el texto es claro y blanca si es oscuro, con el mismo corte que la interfaz.
    fn shade(&self) -> [u8; 3] {
        let [r, g, b] = self.color.map(f64::from);
        if r * 0.3 + g * 0.59 + b * 0.11 > 140. {
            [0; 3]
        } else {
            [255; 3]
        }
    }
    fn face(&self) -> Result<Face<'static>> {
        FONTS
            .iter()
            .find(|f| f.0 == self.font)
            .and_then(|f| Face::from_slice(f.1, 0))
            .ok_or_else(|| Error::new("No puedo leer la fuente"))
    }
    /// Dibuja el texto en una caja de ancho `w` cuya esquina está en `left`, `top`, que puede quedar fuera de la imagen.
    pub fn draw(&self, out: &mut Rgb, left: f64, top: f64, w: f64) -> Result<()> {
        let face = self.face()?;
        let k = self.size / f64::from(face.units_per_em());
        let mut glyphs = Vec::new();
        for (n, line) in self.words.split('\n').enumerate() {
            let mut buffer = UnicodeBuffer::new();
            buffer.push_str(line);
            buffer.guess_segment_properties();
            let shaped = rustybuzz::shape(&face, &[], buffer);
            if let Some(g) = shaped.glyph_infos().iter().find(|g| g.glyph_id == 0) {
                let c = line
                    .get(g.cluster as usize..)
                    .and_then(|s| s.chars().next());
                return err(format!(
                    "La fuente del texto no tiene «{}»",
                    c.unwrap_or('?')
                ));
            }
            let at = shaped.glyph_positions();
            let wide: f64 = at.iter().map(|p| f64::from(p.x_advance) * k).sum();
            let mut x = left + (w - wide) * self.align;
            let y = top + (n as f64 * LINE + BASE) * self.size;
            for (g, p) in shaped.glyph_infos().iter().zip(at) {
                let id = GlyphId(u16::try_from(g.glyph_id).unwrap_or(0));
                let (dx, dy) = (f64::from(p.x_offset) * k, f64::from(p.y_offset) * k);
                glyphs.push((id, x + dx, y - dy));
                x += f64::from(p.x_advance) * k;
            }
        }
        if self.shadow {
            self.cast(out, &face, &glyphs, k);
        }
        let size = (out.w, out.h);
        for (id, x, y) in glyphs {
            glyph(size, &face, id, (x, y), k, &mut |i, cover| {
                tint(&mut out.px[i * 3..i * 3 + 3], self.color, cover);
            });
        }
        Ok(())
    }
    /// La sombra se calcula reducida cuando es grande: al ser difusa no se nota y cuesta mucho menos.
    fn cast(&self, out: &mut Rgb, face: &Face, glyphs: &[(GlyphId, f64, f64)], k: f64) {
        let sigma = SOFT * self.size;
        let f = (sigma / 4.).floor().max(1.);
        let pad = (sigma * 3.).ceil();
        let (w, h) = (
            ((out.w as f64 + pad * 2.) / f).ceil() as usize + 1,
            ((out.h as f64 + pad * 2.) / f).ceil() as usize + 1,
        );
        let mut mask = vec![0f32; w * h];
        for &(id, x, y) in glyphs {
            let at = ((x + pad) / f, (y + DROP * self.size + pad) / f);
            glyph((w, h), face, id, at, k / f, &mut |i, cover| {
                mask[i] += cover * (1. - mask[i]);
            });
        }
        let mask = soften(&soften(&mask, w, sigma / f), h, sigma / f);
        let shade = self.shade();
        for y in 0..out.h {
            let v = (y as f64 + 0.5 + pad) / f - 0.5;
            let (r, fy) = (v as usize, v.fract() as f32);
            for x in 0..out.w {
                let u = (x as f64 + 0.5 + pad) / f - 0.5;
                let (c, fx) = (u as usize, u.fract() as f32);
                let row = |r: usize| mask[r * w + c] * (1. - fx) + mask[r * w + c + 1] * fx;
                let cover = row(r) * (1. - fy) + row(r + 1) * fy;
                if cover > 0. {
                    let i = (y * out.w + x) * 3;
                    tint(&mut out.px[i..i + 3], shade, cover * DARK);
                }
            }
        }
    }
}

fn tint(px: &mut [u8], color: [u8; 3], cover: f32) {
    for (p, c) in px.iter_mut().zip(color) {
        *p = (f32::from(*p) + (f32::from(c) - f32::from(*p)) * cover).round() as u8;
    }
}
/// Desenfoque gaussiano por filas de ancho `w`. Devuelve la imagen girada, así que dos pasadas la dejan como estaba.
fn soften(from: &[f32], w: usize, sigma: f64) -> Vec<f32> {
    let n = (sigma * 3.).ceil() as usize;
    let mut kernel: Vec<f32> = (0..=n * 2)
        .map(|i| (-(i as f64 - n as f64).powi(2) / (2. * sigma * sigma)).exp() as f32)
        .collect();
    let sum: f32 = kernel.iter().sum();
    kernel.iter_mut().for_each(|k| *k /= sum);
    let h = from.len() / w;
    let mut out = vec![0f32; from.len()];
    for (y, row) in from.chunks_exact(w).enumerate() {
        for (x, v) in row.iter().enumerate().filter(|(_, v)| **v > 0.) {
            for (i, k) in kernel.iter().enumerate() {
                let to = x + i;
                if to >= n && to - n < w {
                    out[(to - n) * h + y] += v * k;
                }
            }
        }
    }
    out
}
/// Pasa a `put` cada punto de la letra que cae en una imagen de `size`, con cuánto lo cubre.
fn glyph(
    size: (usize, usize),
    face: &Face,
    id: GlyphId,
    (x, y): (f64, f64),
    k: f64,
    put: &mut dyn FnMut(usize, f32),
) {
    let Some(b) = face.glyph_bounding_box(id) else {
        return; // un espacio
    };
    let (l, t) = (
        (x + f64::from(b.x_min) * k).floor() - 1.,
        (y - f64::from(b.y_max) * k).floor() - 1.,
    );
    let w = (x + f64::from(b.x_max) * k).ceil() + 1. - l;
    let h = (y - f64::from(b.y_min) * k).ceil() + 1. - t;
    if l >= size.0 as f64 || t >= size.1 as f64 || l + w <= 0. || t + h <= 0. {
        return;
    }
    let mut pen = Pen {
        r: Rasterizer::new(w as usize, h as usize),
        from: (x - l, y - t),
        k,
        first: point(0., 0.),
        last: point(0., 0.),
    };
    face.outline_glyph(id, &mut pen);
    let (l, t) = (l as i64, t as i64);
    pen.r.for_each_pixel_2d(|px, py, cover| {
        let (x, y) = (l + i64::from(px), t + i64::from(py));
        if x < 0 || y < 0 || x >= size.0 as i64 || y >= size.1 as i64 {
            return;
        }
        put(y as usize * size.0 + x as usize, cover.clamp(0., 1.));
    });
}

/// Lleva el contorno de una letra, con la vertical hacia arriba, a su rejilla de puntos.
struct Pen {
    r: Rasterizer,
    from: (f64, f64),
    k: f64,
    first: Point,
    last: Point,
}
impl Pen {
    fn at(&self, x: f32, y: f32) -> Point {
        point(
            (self.from.0 + f64::from(x) * self.k) as f32,
            (self.from.1 - f64::from(y) * self.k) as f32,
        )
    }
}
impl OutlineBuilder for Pen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.first = self.at(x, y);
        self.last = self.first;
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let to = self.at(x, y);
        self.r.draw_line(self.last, to);
        self.last = to;
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let to = self.at(x, y);
        self.r.draw_quad(self.last, self.at(x1, y1), to);
        self.last = to;
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let to = self.at(x, y);
        self.r
            .draw_cubic(self.last, self.at(x1, y1), self.at(x2, y2), to);
        self.last = to;
    }
    fn close(&mut self) {
        self.r.draw_line(self.last, self.first);
        self.last = self.first;
    }
}
