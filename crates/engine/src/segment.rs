//! Selección automática del sujeto y del cielo. Dos redes U²-Net pequeñas, incluidas en el programa:
//! no usa la red ni envía las fotos a ningún sitio. Su procedencia está en `assets/models/README.md`.
use crate::{
    develop::Rgb,
    error::{Error, Result, err},
};
use rten::{Model, Value, ValueView};

/// Lado largo del mapa.
pub(crate) const SIDE: usize = 1024;

/// Cuánto entra cada punto de la foto derecha y sin recortar, de 0 a 255.
pub struct Map {
    pub w: usize,
    pub h: usize,
    pub v: Vec<u8>,
}
impl Map {
    /// Ancho y alto en dos bytes cada uno y los valores por filas. Así lo lee también `ui/masks.js`.
    pub fn bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(4 + self.v.len());
        out.extend((self.w as u16).to_le_bytes());
        out.extend((self.h as u16).to_le_bytes());
        out.extend(&self.v);
        out
    }
    pub fn read(b: &[u8]) -> Option<Self> {
        let (&[a, b, c, d], v) = b.split_first_chunk::<4>()?;
        let (w, h) = (
            u16::from_le_bytes([a, b]).into(),
            u16::from_le_bytes([c, d]).into(),
        );
        (w > 0 && h > 0 && v.len() == w * h).then(|| Self { w, h, v: v.into() })
    }
    /// Para guardarlo: ancho, alto y tiradas de puntos iguales, que en un mapa son casi todas largas.
    pub fn pack(&self) -> Vec<u8> {
        let mut out = self.bytes();
        out.truncate(4);
        for run in self.v.chunk_by(|a, b| a == b) {
            for part in run.chunks(255) {
                out.extend([part.len() as u8, part[0]]);
            }
        }
        out
    }
    pub fn unpack(b: &[u8]) -> Option<Self> {
        let (size, runs) = b.split_at_checked(4)?;
        let (pairs, rest) = runs.as_chunks::<2>();
        let v = pairs
            .iter()
            .flat_map(|&[n, v]| std::iter::repeat_n(v, n.into()));
        let all: Vec<u8> = size.iter().copied().chain(v).collect();
        rest.is_empty().then(|| Self::read(&all)).flatten()
    }
    /// Hay algo seleccionado: al menos una parte de cada 500 de la foto.
    pub fn found(&self) -> bool {
        self.v.iter().filter(|v| **v > 127).count() * 500 >= self.v.len()
    }
}

/// El modelo de cada selección, el lado de su entrada y cómo se llama.
fn model(what: &str) -> Result<(&'static [u8], usize)> {
    match what {
        "sky" => Ok((include_bytes!("../../../assets/models/sky.onnx"), 384)),
        "subject" => Ok((include_bytes!("../../../assets/models/subject.onnx"), 320)),
        _ => err("Máscara no válida"),
    }
}
/// Busca el cielo (`sky`) o el sujeto (`subject`) en una foto derecha de como mucho `SIDE` píxeles de lado.
pub fn find(what: &str, img: &Rgb) -> Result<Map> {
    let (data, side) = model(what)?;
    let bad = || Error::new("La selección automática ha fallado");
    let small = img.shrunk(side, side)?;
    let mut input = vec![0f32; 3 * side * side];
    for (n, p) in small.px.as_chunks::<3>().0.iter().enumerate() {
        for (c, (mean, dev)) in [(0.485, 0.229), (0.456, 0.224), (0.406, 0.225)]
            .into_iter()
            .enumerate()
        {
            input[c * side * side + n] = (f32::from(p[c]) / 255. - mean) / dev;
        }
    }
    let input = Value::from_shape([1, 3, side, side], input).map_err(|_| bad())?;
    let out = Model::load_static_slice(data)
        .map_err(|_| bad())?
        .run_one(ValueView::from(&input).into(), None)
        .map_err(|_| bad())?
        .into_tensor::<f32>()
        .ok_or_else(bad)?
        .into_data()
        .to_vec();
    if out.len() != side * side {
        return Err(bad());
    }
    // Hasta el tamaño de la foto, entre puntos vecinos.
    let (w, h) = (img.w, img.h);
    let at = |n: usize, len: usize| {
        let u = ((n as f32 + 0.5) * side as f32 / len as f32 - 0.5).clamp(0., side as f32 - 1.);
        (u as usize, (u as usize + 1).min(side - 1), u.fract())
    };
    let mut rough = Vec::with_capacity(w * h);
    for y in 0..h {
        let (j, j1, b) = at(y, h);
        for x in 0..w {
            let (i, i1, a) = at(x, w);
            let row = |j: usize| out[j * side + i] * (1. - a) + out[j * side + i1] * a;
            rough.push(row(j) * (1. - b) + row(j1) * b);
        }
    }
    let luma: Vec<f32> = img
        .px
        .as_chunks::<3>()
        .0
        .iter()
        .map(|p| {
            (0.2126 * f32::from(p[0]) + 0.7152 * f32::from(p[1]) + 0.0722 * f32::from(p[2])) / 255.
        })
        .collect();
    let v = snap(&rough, &luma, w, h)
        .into_iter()
        .map(|v| match (v.clamp(0., 1.) * 255. + 0.5) as u8 {
            0..3 => 0, // lo que casi no entra o entra casi del todo es ruido de la red
            253.. => 255,
            v => v,
        })
        .collect();
    Ok(Map { w, h, v })
}

/// Ajusta el borde, que la red da borroso, al de la foto: filtro guiado (He, Sun y Tang, 2010).
fn snap(mask: &[f32], guide: &[f32], w: usize, h: usize) -> Vec<f32> {
    let r = w.max(h) / 100;
    let mean = |v: &[f32]| blur(v, w, h, r);
    let times = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(a, b)| a * b).collect::<Vec<_>>();
    let (mi, mp) = (mean(guide), mean(mask));
    let (ii, ip) = (mean(&times(guide, guide)), mean(&times(guide, mask)));
    let a: Vec<f32> = (0..w * h)
        .map(|n| (ip[n] - mi[n] * mp[n]) / (ii[n] - mi[n] * mi[n] + 0.001))
        .collect();
    let b: Vec<f32> = (0..w * h).map(|n| mp[n] - a[n] * mi[n]).collect();
    let (a, b) = (mean(&a), mean(&b));
    (0..w * h).map(|n| a[n] * guide[n] + b[n]).collect()
}
/// Media de los vecinos hasta `r`, primero por filas y luego por columnas.
fn blur(v: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    let pass = |v: &[f32], w: usize, h: usize| {
        // Devuelve el resultado traspuesto: dos pasadas lo dejan como estaba.
        let mut out = vec![0f32; w * h];
        for y in 0..h {
            let row = &v[y * w..(y + 1) * w];
            let mut sum: f64 = row[..r.min(w)].iter().map(|v| f64::from(*v)).sum();
            for x in 0..w {
                if x + r < w {
                    sum += f64::from(row[x + r]);
                }
                if x > r {
                    sum -= f64::from(row[x - r - 1]);
                }
                let n = (x + r).min(w - 1) - x.saturating_sub(r) + 1;
                out[x * h + y] = (sum / n as f64) as f32;
            }
        }
        out
    };
    pass(&pass(v, w, h), h, w)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_map_comes_back_the_same() {
        let v: Vec<u8> = (0..40 * 20)
            .map(|n| if n < 600 { 255 } else { n as u8 })
            .collect();
        let (map, damaged) = (Map { w: 40, h: 20, v }, [40, 0, 20, 0, 3, 1]);
        let back = Map::unpack(&map.pack()).unwrap();
        assert!((back.w, back.h) == (40, 20) && back.v == map.v);
        assert!(Map::unpack(&damaged).is_none() && Map::unpack(&[1]).is_none());
    }
    #[test]
    fn a_blue_sky_over_dark_ground_is_found() {
        let (w, h) = (240, 160);
        let px = (0..w * h)
            .flat_map(|n| {
                let (x, y) = (n % w, n / w);
                if y < 80 {
                    [90, 140 + (y / 4) as u8, 220]
                } else {
                    [60 + (x * 7 % 13) as u8, 50 + (y * 5 % 11) as u8, 30]
                }
            })
            .collect();
        let m = find("sky", &Rgb { w, h, px }).unwrap();
        assert!(m.found());
        assert!(m.v[20 * w + 120] > 200 && m.v[140 * w + 120] < 50);
        let copy = Map::read(&m.bytes()).unwrap();
        assert_eq!((copy.w, copy.h, copy.v), (m.w, m.h, m.v));
        assert!(Map::read(&[9, 0, 9, 0, 1]).is_none());
    }
    #[test]
    fn an_automatic_mask_only_changes_what_it_found() {
        let (w, h) = (240, 160);
        let px = (0..w * h).flat_map(|n| {
            if n / w < 80 {
                [90, 150, 220]
            } else {
                [60, 50, 30]
            }
        });
        let photo = Rgb {
            w,
            h,
            px: px.collect(),
        }
        .jpeg(95, true, None)
        .unwrap();
        let mask = |what: &str| serde_json::json!({ "masks": [{ "type": "auto", "what": what, "strokes": [], "tone": { "exposure": -1.5 } }] });
        let edit = crate::develop::clean(&mask("sky")).unwrap();
        let out = crate::develop::develop(&photo, edit.as_ref(), 9999).unwrap();
        let blue = |y: usize| out.px[(y * w + 120) * 3 + 2];
        assert!(blue(20) < 170, "{}", blue(20));
        assert!(blue(140).abs_diff(30) < 8, "{}", blue(140));
        assert!(crate::develop::clean(&mask("otra")).is_err());
    }
    #[test]
    fn a_plain_wall_has_neither() {
        let img = Rgb {
            w: 90,
            h: 60,
            px: vec![70; 90 * 60 * 3],
        };
        assert!(!find("subject", &img).unwrap().found());
        assert!(find("otra", &img).is_err());
    }
}
