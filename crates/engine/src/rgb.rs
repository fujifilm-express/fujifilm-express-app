//! La imagen con la que trabaja el motor: leerla, girarla, recortarla, cambiarla de tamaño y guardarla en JPEG.
use crate::{
    error::{Error, Result, err},
    maths::js_round,
};
use fast_image_resize::{
    FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer,
    images::{Image as Buf, ImageRef},
};
use rayon::prelude::*;
use zune_jpeg::{
    JpegDecoder,
    zune_core::{bytestream::ZCursor, colorspace::ColorSpace, options::DecoderOptions},
};

/// Los puntos por pulgada con que se imprime. En pantalla no cuentan.
pub(crate) const DPI: u32 = 300;
/// Imagen RGB de 8 bits.
pub struct Rgb {
    pub w: usize,
    pub h: usize,
    pub px: Vec<u8>,
}
impl Rgb {
    pub(crate) fn from_jpeg(jpeg: &[u8]) -> Result<Self> {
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
        Ok(Self { w, h, px })
    }
    pub(crate) fn build(w: usize, h: usize, f: impl Fn(usize, usize) -> [u8; 3] + Sync) -> Self {
        let mut px = vec![0; w * h * 3];
        px.par_chunks_mut(w * 3).enumerate().for_each(|(y, row)| {
            for (x, p) in row.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                *p = f(x, y);
            }
        });
        Self { w, h, px }
    }
    pub(crate) fn at(&self, x: usize, y: usize) -> [u8; 3] {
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
    pub(crate) fn part(&self, (x, y, w, h): (usize, usize, usize, usize)) -> Self {
        Self::build(w, h, |i, j| self.at(x + i, y + j))
    }
    pub(crate) fn cropped(self, (x, y, w, h): (usize, usize, usize, usize)) -> Self {
        if (x, y, w, h) == (0, 0, self.w, self.h) {
            return self;
        }
        self.part((x, y, w, h))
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
