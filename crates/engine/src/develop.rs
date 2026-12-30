//! Retoque: misma matemática que public/develop.js, que dibuja la vista previa.
use crate::{
    detail, double,
    error::{Error, Result, err},
    exif, focus, heal, masks, mix, segment, tone_curve,
};
use fast_image_resize::{
    FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer,
    images::{Image as Buf, ImageRef},
};
use rayon::prelude::*;
use serde_json::{Map, Value, json};
use zune_jpeg::{
    JpegDecoder,
    zune_core::{bytestream::ZCursor, colorspace::ColorSpace, options::DecoderOptions},
};

pub type Edit = Map<String, Value>;
const SLIDERS: [(&str, f64, f64, f64); 20] = [
    ("exposure", -2., 2., 0.05),
    ("contrast", -100., 100., 1.),
    ("highlights", -100., 100., 1.),
    ("shadows", -100., 100., 1.),
    ("temperature", -100., 100., 1.),
    ("tint", -100., 100., 1.),
    ("saturation", -100., 100., 1.),
    ("whites", -100., 100., 1.),
    ("blacks", -100., 100., 1.),
    ("vibrance", -100., 100., 1.),
    ("clarity", -100., 100., 1.),
    ("sharpen", 0., 100., 1.),
    ("denoise", 0., 100., 1.),
    ("blur", 0., 100., 1.),
    ("mist", 0., 100., 1.),
    ("vignette", -100., 100., 1.),
    ("grain", 0., 100., 1.),
    ("angle", -15., 15., 0.1),
    ("vertical", -100., 100., 1.),
    ("horizontal", -100., 100., 1.),
];
pub fn is_tone(k: &str) -> bool {
    matches!(k, "mix" | "curve")
        || (!matches!(k, "angle" | "vertical" | "horizontal") && SLIDERS.iter().any(|s| s.0 == k))
}
pub(crate) fn get(e: &Edit, k: &str) -> f64 {
    e.get(k).and_then(Value::as_f64).unwrap_or(0.)
}
pub(crate) fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// Una zona que se puede buscar en cualquier foto. Un objeto señalado es de la suya.
fn travels(m: &Value) -> bool {
    matches!(m["what"].as_str(), Some("sky" | "subject"))
}
/// Lo que un retoque puede llevar a otras fotos: luz, color y máscaras de sujeto o cielo, sin lo corregido a mano.
pub fn portable(e: Edit) -> Edit {
    let mut out = Edit::new();
    for (k, v) in e {
        if is_tone(&k) {
            out.insert(k, v);
        } else if let (true, Value::Array(mut list)) = (k == "masks", v) {
            list.retain(|m| travels(m) && m["off"] != true);
            for m in &mut list {
                m["strokes"] = json!([]);
                let Some(zones) = m.get_mut("zones").and_then(Value::as_array_mut) else {
                    continue;
                };
                zones.retain(travels);
                for z in zones {
                    z["strokes"] = json!([]);
                }
            }
            if !list.is_empty() {
                out.insert(k, Value::Array(list));
            }
        }
    }
    out
}
/// Un retoque con otra luz, color y máscaras automáticas. Conserva el encuadre y las máscaras puestas a mano.
pub fn restyle(own: Edit, look: &Edit) -> Edit {
    let mut out = look.clone();
    for (k, v) in own {
        if let ("masks", Value::Array(list)) = (k.as_str(), &v) {
            let hand = list.iter().filter(|m| !travels(m)).cloned();
            let mut all = match out.remove("masks") {
                Some(Value::Array(found)) => found,
                _ => Vec::new(),
            };
            all.extend(hand);
            if !all.is_empty() {
                out.insert(k, Value::Array(all));
            }
        } else if !is_tone(&k) {
            out.insert(k, v);
        }
    }
    out
}

fn number(v: &Value, m: &str) -> Result<f64> {
    v.as_f64()
        .filter(|n| n.is_finite())
        .ok_or_else(|| Error::new(m))
}
fn sliders(input: &Value, keep: impl Fn(&str) -> bool) -> Result<Edit> {
    let mut out = Edit::new();
    for (key, min, max, step) in SLIDERS.into_iter().filter(|s| keep(s.0)) {
        let Some(v) = input.get(key).filter(|v| !v.is_null()) else {
            continue;
        };
        let r = js_round(
            js_round(number(v, "Retoque no válido")?.clamp(min, max) / step) * step * 100.,
        ) / 100.;
        if r != 0. {
            out.insert(key.into(), crate::recipe::num(r));
        }
    }
    Ok(out)
}
/// El ajuste de una capa, validado. La viñeta y el grano son de toda la foto.
pub(crate) fn clean_tone(input: &Value) -> Result<Edit> {
    let mut out = sliders(input, |k| is_tone(k) && !matches!(k, "vignette" | "grain"))?;
    if let Some(mix) = mix::clean(input.get("mix"))? {
        out.insert("mix".into(), mix);
    }
    if let Some(bend) = tone_curve::clean(input.get("curve"))? {
        out.insert("curve".into(), bend);
    }
    Ok(out)
}
/// Valida y normaliza un retoque. None si no cambia nada.
pub fn clean(input: &Value) -> Result<Option<Edit>> {
    let mut out = sliders(input, |_| true)?;
    let turns = match input.get("turns") {
        None | Some(Value::Null) => 0,
        Some(v) => v.as_i64().ok_or_else(|| Error::new("Retoque no válido"))?,
    }
    .rem_euclid(4);
    if turns != 0 {
        out.insert("turns".into(), json!(turns));
    }
    if input.get("flip") == Some(&Value::Bool(true)) {
        out.insert("flip".into(), json!(true));
    }
    if let Some(c) = input.get("crop").filter(|c| !c.is_null()) {
        let at = |k: &str| {
            c.get(k)
                .ok_or_else(|| Error::new("Recorte no válido"))
                .and_then(|v| number(v, "Recorte no válido"))
        };
        let (x, y, w, h) = (
            at("x")?,
            at("y")?,
            at("w")?.clamp(0.05, 1.),
            at("h")?.clamp(0.05, 1.),
        );
        let r = |v: f64| (v * 1e5).round() / 1e5;
        let (cx, cy, w, h) = (r(x.clamp(0., 1. - w)), r(y.clamp(0., 1. - h)), r(w), r(h));
        if w < 0.9995 || h < 0.9995 {
            out.insert("crop".into(), {
                let n = crate::recipe::num;
                json!({ "x": n(cx), "y": n(cy), "w": n(w), "h": n(h) })
            });
        }
    }
    if let Some(mix) = mix::clean(input.get("mix"))? {
        out.insert("mix".into(), mix);
    }
    if let Some(bend) = tone_curve::clean(input.get("curve"))? {
        out.insert("curve".into(), bend);
    }
    let spots = heal::clean(input.get("spots"))?;
    if !spots.is_empty() {
        out.insert("spots".into(), Value::Array(spots));
    }
    if let Some(double) = double::clean(input.get("double"))? {
        out.insert("double".into(), double);
    }
    let masks = masks::clean(input.get("masks"))?;
    if !masks.is_empty() {
        out.insert("masks".into(), Value::Array(masks));
    }
    Ok((!out.is_empty()).then_some(out))
}

/// Mayor marco con la proporción original que cabe en la imagen girada, sin esquinas vacías.
fn frame_size(width: usize, height: usize, e: &Edit) -> (usize, usize) {
    let (w, h) = if get(e, "turns") as i64 % 2 == 1 {
        (height as f64, width as f64)
    } else {
        (width as f64, height as f64)
    };
    let (kx, ky) = bend(e, w.max(h));
    if (kx, ky) != (0., 0.) {
        let (sin, cos) = get(e, "angle").to_radians().sin_cos();
        let mut f = 1f64;
        // Cada esquina del marco debe caer dentro de la foto por los cuatro lados.
        for (sx, sy) in [(-1., -1.), (-1., 1.), (1., -1.), (1., 1.)] {
            let (x, y) = (sx * w / 2., sy * h / 2.);
            for (at, half) in [(cos * x + sin * y, w / 2.), (cos * y - sin * x, h / 2.)] {
                let need = at.abs() - half * (kx * x + ky * y);
                if need > 0. {
                    f = f.min(half / need);
                }
            }
        }
        let side = |n: f64| ((n * f).floor() as usize).max(1);
        return (side(w), side(h));
    }
    let a = get(e, "angle").abs().to_radians();
    let zoom = a.cos() + a.sin() * (w / h).max(h / w);
    (
        ((w / zoom).floor() as usize).max(1),
        ((h / zoom).floor() as usize).max(1),
    )
}
/// Corrección de la perspectiva: cuánto cambia la escala por píxel, a lo ancho y a lo alto.
fn bend(e: &Edit, long: f64) -> (f64, f64) {
    let k = 0.6 / 100. / long;
    (get(e, "horizontal") * k, 0. - get(e, "vertical") * k)
}
/// De un punto del marco al de la foto: misma cuenta que `placing` en `ui/masks.js`.
pub(crate) struct Place {
    base: (f64, f64),
    frame: (f64, f64),
    sin: f64,
    cos: f64,
    bend: (f64, f64),
    side: f64,
}
impl Place {
    pub(crate) fn new(
        base: (usize, usize),
        degrees: f64,
        frame: (usize, usize),
        bend: (f64, f64),
        flip: bool,
    ) -> Self {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let half = |(w, h): (usize, usize)| (w as f64 / 2., h as f64 / 2.);
        Self {
            base: half(base),
            frame: half(frame),
            sin,
            cos,
            bend,
            side: if flip { -1. } else { 1. },
        }
    }
    pub(crate) fn base(&self, x: f64, y: f64) -> (f64, f64) {
        let (dx, dy) = (x - self.frame.0, y - self.frame.1);
        let n = 1. + self.bend.0 * dx + self.bend.1 * dy;
        let (dx, dy) = (dx / n, dy / n);
        (
            self.side * (self.cos * dx + self.sin * dy) + self.base.0,
            self.cos * dy - self.sin * dx + self.base.1,
        )
    }
}
fn crop_pixels((fw, fh): (usize, usize), e: &Edit) -> (usize, usize, usize, usize) {
    let Some(c) = e.get("crop") else {
        return (0, 0, fw, fh);
    };
    let px = |k: &str, n: usize| {
        js_round(c.get(k).and_then(Value::as_f64).unwrap_or(0.) * n as f64) as usize
    };
    let (x, y) = (px("x", fw).min(fw - 1), px("y", fh).min(fh - 1));
    (
        x,
        y,
        px("w", fw).clamp(1, fw - x),
        px("h", fh).clamp(1, fh - y),
    )
}

fn curve(mut v: f64, e: &Edit) -> f64 {
    let (s, h, c) = (
        get(e, "shadows") / 100.,
        get(e, "highlights") / 100.,
        get(e, "contrast") / 100.,
    );
    v += s * if s > 0. { 2.2 } else { 0.9 } * v * (1. - v).powi(3);
    v += h * if h > 0. { 0.9 } else { 2.2 } * (1. - v) * v.powi(3);
    v += c * if c > 0. { 0.9 } else { 1.2 } * v * (1. - v) * (2. * v - 1.);
    let (w, b) = (get(e, "whites") / 100., get(e, "blacks") / 100.);
    v + w * 0.15 * v.powi(4) + b * 0.13 * (1. - v).powi(4)
}
/// Viveza: satura más lo apagado y respeta lo que ya tiene color.
pub(crate) fn lively(vib: f64, v: [f64; 3]) -> f64 {
    let (mx, mn) = (v[0].max(v[1]).max(v[2]), v[0].min(v[1]).min(v[2]));
    if vib == 0. || mx <= 0. {
        return 1.;
    }
    1. + vib * mn / mx
}
fn gain(x: f64, g: f64) -> f64 {
    if g <= 1. {
        return x * g;
    }
    let (k, v) = (1. - 0.5 * (1. - 1. / g), x * g);
    if v <= k {
        return v;
    }
    let (t, m) = ((v - k) / (g - k), (g - k) / (1. - k));
    k + (1. - k) * m * t / (1. + (m - 1.) * t)
}
pub(crate) fn tables(e: &Edit) -> [[f32; 256]; 3] {
    let (t, n) = (get(e, "temperature") / 100., get(e, "tint") / 100.);
    let g = [(0.35 * t).exp2(), (-0.25 * n).exp2(), (-0.35 * t).exp2()];
    let luma = 0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2];
    let bend = e.get("curve").and_then(tone_curve::Curve::new);
    g.map(|v| {
        let k = v / luma * get(e, "exposure").exp2();
        std::array::from_fn(|i| {
            let v = i as f64 / 255.;
            let lin = gain(
                if v <= 0.04045 {
                    v / 12.92
                } else {
                    ((v + 0.055) / 1.055).powf(2.4)
                },
                k,
            );
            let gam = if lin <= 0.0031308 {
                lin * 12.92
            } else {
                1.055 * lin.powf(1. / 2.4) - 0.055
            };
            let v = curve(gam, e).clamp(0., 1.) * 255.;
            bend.as_ref().map_or(v, |b| b.at(v)) as f32
        })
    })
}

/// Imagen RGB de 8 bits.
/// Los puntos por pulgada con que se imprime. En pantalla no cuentan.
pub(crate) const DPI: u32 = 300;
pub struct Rgb {
    pub w: usize,
    pub h: usize,
    pub px: Vec<u8>,
}
impl Rgb {
    fn build(w: usize, h: usize, f: impl Fn(usize, usize) -> [u8; 3] + Sync) -> Self {
        let mut px = vec![0; w * h * 3];
        px.par_chunks_mut(w * 3).enumerate().for_each(|(y, row)| {
            for (x, p) in row.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                *p = f(x, y);
            }
        });
        Self { w, h, px }
    }
    fn at(&self, x: usize, y: usize) -> [u8; 3] {
        let i = (y * self.w + x) * 3;
        [self.px[i], self.px[i + 1], self.px[i + 2]]
    }
    pub(crate) fn oriented(self, o: u8) -> Self {
        let (w, h) = (self.w, self.h);
        let (nw, nh) = if o >= 5 { (h, w) } else { (w, h) };
        match o {
            2 => Self::build(nw, nh, |x, y| self.at(w - 1 - x, y)),
            3 => Self::build(nw, nh, |x, y| self.at(w - 1 - x, h - 1 - y)),
            4 => Self::build(nw, nh, |x, y| self.at(x, h - 1 - y)),
            5 => Self::build(nw, nh, |x, y| self.at(y, x)),
            6 => Self::build(nw, nh, |x, y| self.at(y, h - 1 - x)),
            7 => Self::build(nw, nh, |x, y| self.at(w - 1 - y, h - 1 - x)),
            8 => Self::build(nw, nh, |x, y| self.at(w - 1 - y, x)),
            _ => self,
        }
    }
    pub(crate) fn resized(self, w: usize, h: usize) -> Result<Self> {
        self.scaled(w, h, FilterType::Lanczos3)
    }
    pub(crate) fn shrunk(&self, w: usize, h: usize) -> Result<Self> {
        self.scale(w, h, FilterType::Lanczos3)
    }
    /// Copia de una parte, muy reducida y vuelta a ampliar: un desenfoque amplio y barato.
    pub(crate) fn blurred(self, w: usize, h: usize) -> Result<Self> {
        let s = 24. / w.min(h) as f64;
        let small = |n: usize| js_round(n as f64 * s) as usize;
        self.resized(small(w), small(h))?
            .scaled(w, h, FilterType::Mitchell)
    }
    fn scaled(self, w: usize, h: usize, filter: FilterType) -> Result<Self> {
        if (w, h) == (self.w, self.h) {
            return Ok(self);
        }
        self.scale(w, h, filter)
    }
    fn scale(&self, w: usize, h: usize, filter: FilterType) -> Result<Self> {
        let bad = |_| Error::new("No he podido redimensionar la imagen");
        let src = ImageRef::new(self.w as u32, self.h as u32, &self.px, PixelType::U8x3)
            .map_err(|_| Error::new("Imagen no válida"))?;
        let mut dst = Buf::new(w as u32, h as u32, PixelType::U8x3);
        Resizer::new()
            .resize(
                &src,
                &mut dst,
                &ResizeOptions::new().resize_alg(ResizeAlg::Convolution(filter)),
            )
            .map_err(bad)?;
        Ok(Self {
            w,
            h,
            px: dst.into_vec(),
        })
    }
    /// Gira en el sentido del reloj alrededor del centro y se queda con el recorte (x, y, w, h) del marco fw × fh. Interpolación bicúbica.
    fn placed(&self, place: &Place, (cx, cy, cw, ch): (usize, usize, usize, usize)) -> Self {
        let weights = |t: f64| {
            [
                ((-0.5 * t + 1.) * t - 0.5) * t,
                (1.5 * t - 2.5) * t * t + 1.,
                ((-1.5 * t + 2.) * t + 0.5) * t,
                (0.5 * t - 0.5) * t * t,
            ]
        };
        Self::build(cw, ch, |x, y| {
            let (sx, sy) = place.base((x + cx) as f64 + 0.5, (y + cy) as f64 + 0.5);
            let (sx, sy) = (sx - 0.5, sy - 0.5);
            let (ix, iy) = (sx.floor(), sy.floor());
            let (kx, ky) = (weights(sx - ix), weights(sy - iy));
            let mut sum = [0.; 3];
            for (j, wy) in ky.iter().enumerate() {
                for (i, wx) in kx.iter().enumerate() {
                    let p = self.at(
                        (ix as i64 + i as i64 - 1).clamp(0, self.w as i64 - 1) as usize,
                        (iy as i64 + j as i64 - 1).clamp(0, self.h as i64 - 1) as usize,
                    );
                    for c in 0..3 {
                        sum[c] += p[c] as f64 * wx * wy;
                    }
                }
            }
            sum.map(|v| (v + 0.5).clamp(0., 255.) as u8)
        })
    }
    pub(crate) fn part(&self, (x, y, w, h): (usize, usize, usize, usize)) -> Self {
        Self::build(w, h, |i, j| self.at(x + i, y + j))
    }
    fn cropped(self, (x, y, w, h): (usize, usize, usize, usize)) -> Self {
        if (x, y, w, h) == (0, 0, self.w, self.h) {
            return self;
        }
        self.part((x, y, w, h))
    }
    pub(crate) fn tone(&mut self, e: &Edit) {
        if !e.keys().any(|k| is_tone(k)) {
            return;
        }
        let ([r, g, b], sat) = (tables(e), 1. + get(e, "saturation") as f32 / 100.);
        let vib = get(e, "vibrance") / 100.;
        self.px.par_chunks_mut(self.w * 3).for_each(|row| {
            for p in row.as_chunks_mut::<3>().0 {
                let v = [r[p[0] as usize], g[p[1] as usize], b[p[2] as usize]];
                let l = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
                let sat = sat * lively(vib, v.map(f64::from)) as f32;
                for c in 0..3 {
                    p[c] = ((if sat == 1. {
                        v[c]
                    } else {
                        l + (v[c] - l) * sat
                    }) + 0.5)
                        .clamp(0., 255.) as u8;
                }
            }
        });
        if let Some(mix) = e.get("mix") {
            mix::apply(&mut self.px, self.w, mix);
        }
    }
    pub fn jpeg(&self, quality: u8, full_chroma: bool, exif: Option<&[u8]>) -> Result<Vec<u8>> {
        let bad = |_| Error::new("No he podido guardar el JPEG");
        let mut out = Vec::new();
        let mut enc = jpeg_encoder::Encoder::new(&mut out, quality);
        enc.set_sampling_factor(if full_chroma {
            jpeg_encoder::SamplingFactor::F_1_1
        } else {
            jpeg_encoder::SamplingFactor::F_2_2
        });
        enc.set_density(jpeg_encoder::PixelDensity::dpi(DPI as u16));
        if let Some(x) = exif {
            enc.add_app_segment(1, x.to_vec()).map_err(bad)?;
        }
        enc.encode(
            &self.px,
            self.w as u16,
            self.h as u16,
            jpeg_encoder::ColorType::Rgb,
        )
        .map_err(bad)?;
        Ok(out)
    }
}

/// Decodifica, retoca y reduce un JPEG. max_side limita el lado largo del resultado; nunca amplía.
fn decode(jpeg: &[u8]) -> Result<Rgb> {
    let options = DecoderOptions::default()
        .jpeg_set_out_colorspace(ColorSpace::RGB)
        .set_max_width(30000)
        .set_max_height(30000);
    let mut dec = JpegDecoder::new_with_options(ZCursor::new(jpeg), options);
    let px = dec
        .decode()
        .map_err(|_| Error::new("No puedo leer el JPEG de esta foto"))?;
    let (w, h) = dec
        .dimensions()
        .ok_or_else(|| Error::new("JPEG no válido"))?;
    if px.len() != w * h * 3 {
        return err("JPEG no válido");
    }
    Ok(Rgb { w, h, px })
}
/// La foto entera y derecha, al tamaño en que se busca: el retoque no cambia lo que se encuentra.
fn searched(img: &Rgb, o: u8) -> Result<Rgb> {
    let scale = (segment::SIDE as f64 / img.w.max(img.h) as f64).min(1.);
    let fit = |n: usize| (js_round(n as f64 * scale) as usize).max(1);
    Ok(img.shrunk(fit(img.w), fit(img.h))?.oriented(o))
}
/// La foto en la que se buscan el cielo, el sujeto y los objetos.
pub fn search_view(jpeg: &[u8]) -> Result<Rgb> {
    searched(&decode(jpeg)?, exif::orientation(jpeg))
}
pub fn selection(jpeg: &[u8], what: &str) -> Result<segment::Map> {
    segment::find(what, &search_view(jpeg)?)
}
/// Revela el JPEG de la cámara con un retoque, reducido a `max_side` de lado largo.
pub fn develop(jpeg: &[u8], edit: Option<&Edit>, max_side: usize) -> Result<Rgb> {
    develop_with(jpeg, edit, max_side, masks::Maps::new(), None)
}
/// Como `develop`, con lo que ya se haya buscado en la foto y el JPEG de la segunda si lleva doble exposición.
/// Lo que falte en `maps` se busca ahora.
pub fn develop_with(
    jpeg: &[u8],
    edit: Option<&Edit>,
    max_side: usize,
    mut maps: masks::Maps,
    second: Option<&[u8]>,
) -> Result<Rgb> {
    let img = decode(jpeg)?;
    let (w, h) = (img.w, img.h);
    let o = exif::orientation(jpeg);
    let none = Edit::new();
    let e = edit.unwrap_or(&none);
    for what in masks::wanted(e) {
        if !maps.contains_key(what) {
            maps.insert(what.to_owned(), segment::find(what, &searched(&img, o)?)?);
        }
    }
    maps.retain(|what, map| map.found(what));
    let (ow, oh) = if o >= 5 { (h, w) } else { (w, h) };
    let full = crop_pixels(frame_size(ow, oh, e), e);
    let scale = (max_side as f64 / full.2.max(full.3) as f64).min(1.);
    let fit = |n: usize| (js_round(n as f64 * scale) as usize).max(1);
    // Reducir antes de girar: menos píxeles que mover.
    let mut img = img.resized(fit(w), fit(h))?.oriented(o);
    heal::apply(&mut img, e);
    if let (Some(d), Some(second)) = (e.get("double"), second) {
        let over = decode(second)?.oriented(exif::orientation(second));
        double::apply(&mut img, over, d)?;
    }
    let (base, frame) = ((img.w, img.h), frame_size(img.w, img.h, e));
    let (bend, flip) = (
        bend(e, base.0.max(base.1) as f64),
        e.get("flip") == Some(&Value::Bool(true)),
    );
    if flip {
        img = img.oriented(2);
    }
    img = img.oriented([1, 6, 3, 8][get(e, "turns") as usize & 3]);
    let crop = crop_pixels(frame, e);
    img = if get(e, "angle") != 0. || bend != (0., 0.) {
        let place = Place::new((img.w, img.h), get(e, "angle"), frame, bend, false);
        img.placed(&place, crop)
    } else {
        img.cropped(crop)
    };
    let long = base.0.max(base.1);
    let degrees = get(e, "turns") * 90. + get(e, "angle");
    let place = Place::new(base, degrees, frame, bend, flip);
    let source = focus::needed(e).then(|| img.part((0, 0, img.w, img.h)));
    detail::apply(&mut img, e, long);
    focus::apply(&mut img, e, &maps, base, &place, crop, source);
    img.tone(e);
    masks::apply(&mut img, e, &maps, base, &place, crop);
    detail::effects(&mut img, e, long, (crop.0, crop.1));
    Ok(img)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// El encuadre también se calcula dos veces: `ui/develop.js` y `ui/masks.js` para la vista previa.
    #[test]
    fn placement_matches_the_preview() {
        let cases: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/place.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let edit = clean(&case["edit"]).unwrap().unwrap_or_default();
            let n = |v: &Value| v.as_f64().unwrap();
            let size = (n(&case["w"]) as usize, n(&case["h"]) as usize);
            let frame = frame_size(size.0, size.1, &edit);
            assert_eq!(json!([frame.0, frame.1]), case["frame"], "{}", case["edit"]);
            let degrees = get(&edit, "turns") * 90. + get(&edit, "angle");
            let bend = bend(&edit, size.0.max(size.1) as f64);
            let place = Place::new(size, degrees, frame, bend, edit.contains_key("flip"));
            for p in case["points"].as_array().unwrap() {
                let (x, y) = place.base(n(&p[0]), n(&p[1]));
                assert!(
                    (x - n(&p[2])).abs() < 0.01 && (y - n(&p[3])).abs() < 0.01,
                    "{} {p}: {x} {y}",
                    case["edit"]
                );
            }
        }
    }

    /// La vista previa la calcula `ui/develop.js` y la exportación este módulo: ambos se comparan con los mismos valores.
    #[test]
    fn tone_curves_match_the_preview() {
        let cases: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/tone.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let edit = clean(&case["edit"]).unwrap().unwrap_or_default();
            for (c, table) in tables(&edit).iter().enumerate() {
                for (i, v) in table.iter().step_by(15).enumerate() {
                    let want = case["curves"][c][i].as_f64().unwrap();
                    assert!(
                        (f64::from(*v) - want).abs() < 0.05,
                        "{} {c} {i}: {v} != {want}",
                        case["edit"]
                    );
                }
            }
        }
    }
}
