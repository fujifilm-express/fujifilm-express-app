//! Selección automática del sujeto y del cielo, con dos redes U²-Net pequeñas, y del objeto que se señale,
//! con EfficientSAM. Van incluidas en el programa:
//! no usa la red ni envía las fotos a ningún sitio. Su procedencia está en `assets/models/README.md`.
use crate::{
    error::{Error, Result, err},
    rgb::Rgb,
};
use rayon::prelude::*;
use rten::{Model, NodeId, Value, ValueOrView, ValueView};
use std::sync::OnceLock;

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
    /// Hay algo seleccionado: al menos una parte de cada 500 de la foto, o de cada 10 000 si se ha señalado.
    pub fn found(&self, what: &str) -> bool {
        let least = if spot(what).is_some() { 10_000 } else { 500 };
        self.v.iter().filter(|v| **v > 127).count() * least >= self.v.len()
    }
}

fn failed() -> Error {
    Error::new("La selección automática ha fallado")
}

/// Lo señalado en `object-x-y` o `object-x0-y0-x1-y1`, en diezmilésimas de la foto derecha y sin recortar.
/// Es también su nombre en el retoque y en la caché, así que solo vale una forma de escribirlo.
pub fn spot(what: &str) -> Option<Vec<f32>> {
    let list: Option<Vec<f32>> = what
        .strip_prefix("object-")?
        .split('-')
        .map(|n| {
            let v: u16 = n.parse().ok()?;
            (v <= 10_000 && v.to_string() == n).then(|| f32::from(v) / 10_000.)
        })
        .collect();
    list.filter(|v| v.len() == 2 || (v.len() == 4 && v[0] < v[2] && v[1] < v[3]))
}

/// Lado de la entrada de la red de objetos y de lo que responde.
const LOOK: usize = 1024;
const ROUGH: usize = 256;

/// Lo que la red ha visto en una foto. Es lo que tarda: después, señalar cada objeto es casi inmediato.
pub struct Look(Vec<f32>);

/// Mira una foto derecha para poder señalar objetos en ella.
pub fn look(img: &Rgb) -> Result<Look> {
    let small = img.shrunk(LOOK, LOOK)?;
    let mut input = vec![0f32; 3 * LOOK * LOOK];
    for (n, p) in small.px.as_chunks::<3>().0.iter().enumerate() {
        for c in 0..3 {
            input[c * LOOK * LOOK + n] = f32::from(p[c]) / 255.;
        }
    }
    let input = Value::from_shape([1, 3, LOOK, LOOK], input).map_err(|_| failed())?;
    let model = Model::load_static_slice(include_bytes!("../../../assets/models/object-look.onnx"))
        .map_err(|_| failed())?;
    let out = model
        .run_one(ValueView::from(&input).into(), None)
        .map_err(|_| failed())?
        .into_tensor::<f32>()
        .ok_or_else(failed)?;
    Ok(Look(out.into_data().to_vec()))
}

/// El objeto señalado con un punto o con un recuadro.
pub fn pick(seen: &Look, img: &Rgb, at: &[f32]) -> Result<Map> {
    static MODEL: OnceLock<Option<Model>> = OnceLock::new();
    let model = MODEL
        .get_or_init(|| {
            Model::load_static_slice(include_bytes!("../../../assets/models/object-pick.onnx")).ok()
        })
        .as_ref()
        .ok_or_else(failed)?;
    // La red espera dos puntos: con uno solo, el segundo no cuenta.
    let side = LOOK as f32;
    let (points, labels) = match *at {
        [x, y] => ([x * side, y * side, -1., -1.], [1f32, -1.]),
        [x0, y0, x1, y1] => ([x0 * side, y0 * side, x1 * side, y1 * side], [2., 3.]),
        _ => return Err(failed()),
    };
    let id = |name: &str| model.find_node(name).ok_or_else(failed);
    let value =
        |shape: &[usize], data: Vec<f32>| Value::from_shape(shape, data).map_err(|_| failed());
    let inputs: Vec<(NodeId, ValueOrView)> = vec![
        (
            id("image_embeddings")?,
            value(&[1, 256, 64, 64], seen.0.clone())?.into(),
        ),
        (
            id("batched_point_coords")?,
            value(&[1, 1, 2, 2], points.to_vec())?.into(),
        ),
        (
            id("batched_point_labels")?,
            value(&[1, 1, 2], labels.to_vec())?.into(),
        ),
    ];
    let mut out = model
        .run(inputs, model.output_ids(), None)
        .map_err(|_| failed())?
        .into_iter()
        .filter_map(|v| v.into_tensor::<f32>())
        .map(|t| t.into_data().to_vec());
    let (Some(masks), Some(scores)) = (out.next(), out.next()) else {
        return Err(failed());
    };
    let (all, []) = masks.as_chunks::<{ ROUGH * ROUGH }>() else {
        return Err(failed());
    };
    // Propone tres, de más pequeña a más grande o al revés, y dice cuánto se fía de cada una.
    let best = all
        .iter()
        .zip(&scores)
        .max_by(|a, b| a.1.total_cmp(b.1))
        .ok_or_else(failed)?
        .0;
    // El borde se suaviza después de ampliar: antes saldría a escalones.
    let rough = enlarged(best, ROUGH, img.w, img.h)
        .into_iter()
        .map(|v| 1. / (1. + (-v).exp()))
        .collect::<Vec<_>>();
    Ok(finished(&rough, img, EDGE))
}
/// Hasta dónde se busca el borde de la foto, en partes de su lado largo: el sujeto y el cielo llegan más borrosos.
const EDGE: usize = 250;

/// El modelo de cada selección, el lado de su entrada y cómo se llama.
fn model(what: &str) -> Result<(&'static [u8], usize)> {
    match what {
        "sky" => Ok((include_bytes!("../../../assets/models/sky.onnx"), 384)),
        "subject" => Ok((include_bytes!("../../../assets/models/subject.onnx"), 320)),
        _ => err("Máscara no válida"),
    }
}
/// Busca el cielo (`sky`), el sujeto (`subject`) o un objeto (`spot`) en una foto derecha de como mucho `SIDE` píxeles de lado.
pub fn find(what: &str, img: &Rgb) -> Result<Map> {
    if let Some(at) = spot(what) {
        return pick(&look(img)?, img, &at);
    }
    let (data, side) = model(what)?;
    let bad = failed;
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
    Ok(finished(&enlarged(&out, side, img.w, img.h), img, 100))
}

/// Un cuadrado de `side` puntos, hasta el tamaño de la foto, entre puntos vecinos.
fn enlarged(small: &[f32], side: usize, w: usize, h: usize) -> Vec<f32> {
    let at = |n: usize, len: usize| {
        let u = ((n as f32 + 0.5) * side as f32 / len as f32 - 0.5).clamp(0., side as f32 - 1.);
        (u as usize, (u as usize + 1).min(side - 1), u.fract())
    };
    let mut out = Vec::with_capacity(w * h);
    for y in 0..h {
        let (j, j1, b) = at(y, h);
        for x in 0..w {
            let (i, i1, a) = at(x, w);
            let row = |j: usize| small[j * side + i] * (1. - a) + small[j * side + i1] * a;
            out.push(row(j) * (1. - b) + row(j1) * b);
        }
    }
    out
}
/// El mapa con el borde ajustado al de la foto.
fn finished(rough: &[f32], img: &Rgb, reach: usize) -> Map {
    let (w, h) = (img.w, img.h);
    let v = snap(rough, img, (w.max(h) / reach).max(1))
        .into_iter()
        .map(|v| match (v.clamp(0., 1.) * 255. + 0.5) as u8 {
            0..3 => 0, // lo que casi no entra o entra casi del todo es ruido de la red
            253.. => 255,
            v => v,
        })
        .collect();
    Map { w, h, v }
}

/// Variación de color (al cuadrado, de 0 a 1) que ya cuenta como un borde.
const FLAT: f32 = 0.001;
/// Ajusta el borde, que la red da borroso, al de la foto: filtro guiado (He, Sun y Tang, 2010) por sus tres colores.
/// Solo con la luz, un cielo entre un pelo oscuro y una camisa blanca se quedaba a medias y salía un halo.
fn snap(mask: &[f32], img: &Rgb, r: usize) -> Vec<f32> {
    let (w, h, px) = (img.w, img.h, img.px.as_chunks::<3>().0);
    let mean = |f: &(dyn Fn(usize) -> f32 + Sync)| {
        let v: Vec<f32> = (0..w * h).into_par_iter().map(f).collect();
        blur(&v, w, h, r)
    };
    let at = |n: usize, c: usize| f32::from(px[n][c]) / 255.;
    // Las medias: cada color, cada pareja de colores, y el mapa solo y con cada color.
    let pairs = [(0, 0), (0, 1), (0, 2), (1, 1), (1, 2), (2, 2)];
    let all: Vec<Vec<f32>> = (0..13)
        .into_par_iter()
        .map(|k| match k {
            0..3 => mean(&|n| at(n, k)),
            3..9 => mean(&|n| at(n, pairs[k - 3].0) * at(n, pairs[k - 3].1)),
            9 => mean(&|n| mask[n]),
            _ => mean(&|n| mask[n] * at(n, k - 10)),
        })
        .collect();
    // En cada punto, el plano que mejor lleva del color al mapa.
    let planes: Vec<[f32; 4]> = (0..w * h)
        .into_par_iter()
        .map(|n| {
            let m = [all[0][n], all[1][n], all[2][n]];
            let [a, b, c, d, e, f] = std::array::from_fn(|k| {
                let (i, j) = pairs[k];
                all[3 + k][n] - m[i] * m[j] + if i == j { FLAT } else { 0. }
            });
            let t: [f32; 3] = std::array::from_fn(|i| all[10 + i][n] - all[9][n] * m[i]);
            let (x, y, z) = (d * f - e * e, c * e - b * f, b * e - c * d);
            let (u, v, o) = (a * f - c * c, b * c - a * e, a * d - b * b);
            let whole = a * x + b * y + c * z;
            let k = [
                (x * t[0] + y * t[1] + z * t[2]) / whole,
                (y * t[0] + u * t[1] + v * t[2]) / whole,
                (z * t[0] + v * t[1] + o * t[2]) / whole,
            ];
            let rest = all[9][n] - k[0] * m[0] - k[1] * m[1] - k[2] * m[2];
            [k[0], k[1], k[2], rest]
        })
        .collect();
    let soft: Vec<Vec<f32>> = (0..4)
        .into_par_iter()
        .map(|k| mean(&|n| planes[n][k]))
        .collect();
    (0..w * h)
        .map(|n| (0..3).map(|c| soft[c][n] * at(n, c)).sum::<f32>() + soft[3][n])
        .collect()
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
        assert!(m.found("sky"));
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
    /// Un cielo, con una luz intermedia, junto a algo oscuro y blanco a la vez, como un pelo y una camisa.
    #[test]
    fn the_edge_follows_color_and_not_only_light() {
        let (w, h) = (200usize, 120usize);
        let away = |n: usize| (n % w).abs_diff(100);
        let px = (0..w * h).flat_map(|n| match (away(n) >= 30, n / w / 6 % 2) {
            (true, _) => [20, 110, 170],
            (_, 0) => [25, 20, 18],
            _ => [240, 238, 235],
        });
        let img = Rgb {
            w,
            h,
            px: px.collect(),
        };
        let sharp: Vec<f32> = (0..w * h).map(|n| f32::from(away(n) >= 30)).collect();
        let got = snap(&blur(&sharp, w, h, 5), &img, 10);
        // El cerco: lo que le falta al cielo en los diez puntos pegados a la figura. Solo con la luz es 0,3.
        let near: Vec<f32> = (0..w * h)
            .filter(|n| (30..40).contains(&away(*n)))
            .map(|n| 1. - got[n])
            .collect();
        let halo = near.iter().sum::<f32>() / near.len() as f32;
        assert!(halo < 0.15, "{halo}");
    }
    #[test]
    fn a_plain_wall_has_neither() {
        let img = Rgb {
            w: 90,
            h: 60,
            px: vec![70; 90 * 60 * 3],
        };
        assert!(!find("subject", &img).unwrap().found("subject"));
        assert!(find("otra", &img).is_err());
    }
    /// Una pelota roja y una caja azul sobre una mesa.
    fn table() -> Rgb {
        let (w, h) = (300usize, 200usize);
        let px = (0..w * h)
            .flat_map(|n| {
                let (x, y) = (n % w, n / w);
                let far = x.abs_diff(80).pow(2) + y.abs_diff(100).pow(2);
                if far < 40 * 40 {
                    [200, 40 + (far / 40) as u8, 40]
                } else if (180..260).contains(&x) && (70..150).contains(&y) {
                    [40, 60, 180]
                } else {
                    [205, 200, 190]
                }
            })
            .collect();
        Rgb { w, h, px }
    }
    #[test]
    fn a_pointed_object_is_selected_alone() {
        let img = table();
        let seen = look(&img).unwrap();
        for what in ["object-2667-5000", "object-1000-2500-4300-7500"] {
            let m = pick(&seen, &img, &spot(what).unwrap()).unwrap();
            let at = |x: usize, y: usize| m.v[y * 300 + x];
            assert!(m.found(what), "{what}");
            assert!(at(80, 100) > 200 && at(55, 100) > 200, "{what}: la pelota");
            assert!(at(220, 110) < 50 && at(150, 20) < 50, "{what}: lo demás");
        }
        let m = find("object-7333-5500", &img).unwrap();
        assert!(m.v[110 * 300 + 220] > 200 && m.v[100 * 300 + 80] < 50);
    }
    #[test]
    fn a_spot_is_written_in_one_way() {
        assert_eq!(spot("object-0-10000"), Some(vec![0., 1.]));
        assert_eq!(spot("object-0-0-5000-2500"), Some(vec![0., 0., 0.5, 0.25]));
        for bad in [
            "object",
            "object-",
            "object-1",
            "object-1-2-3",
            "object-01-2",
            "object-1-10001",
            "object-5-5-5-9",
            "object-9-0-1-5",
            "object--1-2",
            "object-1-2-3-4-5",
            "sky",
            "object-1-../x",
        ] {
            assert!(spot(bad).is_none(), "{bad}");
        }
    }
}
