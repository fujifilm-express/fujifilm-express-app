//! Nitidez y ruido del retoque, calculados sobre el RAF en lineal. La luz se separa en capas de detalle, de lo más fino
//! a lo más grueso, y en cada una se mide cuánto ruido hay: lo que no destaca sobre él se quita y lo demás se afila.
use crate::{
    develop::{Edit, get},
    raw_look::luma,
};
use rayon::prelude::*;
use std::ops::Range;

type Px = [f32; 3];

/// Lo que se ajusta aquí y no después, sobre los 8 bits. Solo en toda la foto: en una capa sigue yendo después.
pub const FINE: [&str; 2] = ["sharpen", "denoise"];

/// Luz por debajo de la cual el ruido ya no baja: el del propio sensor.
const FLOOR: f32 = 0.002;
/// Capas de detalle que se miran como mucho y lo más grueso que llega a cada una, en puntos de la foto entera.
const LAYERS: usize = 4;
const WIDEST: f32 = 10.;
/// Ancho y alto del trozo que calcula de una vez cada núcleo: cabe en su memoria rápida y el margen pesa poco.
const TILE: (usize, usize) = (384, 128);
/// Trozos de la foto en los que se mide el ruido y lado de cada casilla.
const SAMPLES: usize = 16;
const CELL: usize = 16;
/// El ruido se mide aparte en lo oscuro y en lo claro: dónde cae cada medida, en la raíz de la luz.
const LIGHTS: [f32; 4] = [0.07, 0.13, 0.25, 0.5];
/// Casillas que hacen falta para fiarse de una medida.
const ENOUGH: usize = 24;
/// Pasos de la tabla que da el ruido de cada luz.
const STEPS: usize = 256;

/// Cuánto afilar y cuánto ruido quitar, de 0 a 1.
#[derive(Clone, Copy, PartialEq)]
pub(crate) struct Fine {
    sharpen: f32,
    denoise: f32,
}
impl Fine {
    /// None si el retoque no pide nada de esto.
    pub(crate) fn new(e: &Edit) -> Option<Self> {
        let [sharpen, denoise] = FINE.map(|k| get(e, k) as f32 / 100.);
        (sharpen > 0. || denoise > 0.).then_some(Self { sharpen, denoise })
    }
    /// La foto con ese detalle. `scale`: cuánto se ha reducido respecto a la entera.
    pub(crate) fn apply(self, px: &[Px], w: usize, h: usize, scale: f32, noise: &Noise) -> Vec<Px> {
        let layers = noise.len();
        // Lo fino es lo que se ve nítido: de ahí en adelante se afila cada vez menos.
        let gain: Vec<f32> = (0..layers)
            .map(|n| self.sharpen * 2.5 / (1. + (size(n, scale) / 2.2).powi(2)))
            .collect();
        let far = (1.5 + 1.5 * self.denoise).powi(2);
        // Por cuánto se multiplica lo que se mueve la luz para saber si destaca sobre el ruido.
        let limits: Vec<Vec<f32>> = noise
            .iter()
            .map(|noise| {
                let at = |i: usize| between(noise, i as f32 / STEPS as f32);
                (0..=STEPS)
                    .map(|i| 1. / (far * at(i) * at(i)).max(1e-14))
                    .collect()
            })
            .collect();
        // Una mota suelta nunca se afila, y se quita en cuanto se pide menos ruido.
        let specks = (self.denoise * 2.).min(1.);
        let mut out = vec![[0.; 3]; w * h];
        tiles(&mut out, w).into_par_iter().for_each(|tile| {
            let margin = margin(layers);
            let left = tile.left.saturating_sub(margin);
            let right = (tile.left + TILE.0 + margin).min(w);
            let Split {
                mut root,
                clean,
                split,
                soft,
            } = Split::new(px, (w, h), left..right, (tile.top, tile.rows.len()), layers);
            let wide = right - left;
            for (v, clean) in root.iter_mut().zip(&clean) {
                *v += (clean - *v) * specks;
            }
            // Lo que se quita y lo que se suma, por separado: los límites se miran ya sin ruido.
            let mut more = vec![0f32; root.len()];
            let mut calm = root;
            for (n, fine) in split.iter().enumerate() {
                let square: Vec<f32> = fine.iter().map(|v| v * v).collect();
                let busy = around(&square, wide);
                let limit = &limits[n];
                let each = calm
                    .iter_mut()
                    .zip(&mut more)
                    .zip(fine.iter().zip(&busy).zip(&soft));
                for ((calm, more), ((v, busy), soft)) in each {
                    // 1, solo ruido; 0, solo detalle.
                    let k = busy * limit[((soft * STEPS as f32) as usize).min(STEPS)];
                    let only = 1. / (1. + k * k);
                    *calm -= v * self.denoise * only;
                    *more += v * gain[n] * (1. - only);
                }
            }
            if self.sharpen > 0. {
                calm = limited(&calm, &more, wide, 0.2 + 0.4 * self.sharpen);
            }
            for (j, row) in tile.rows.into_iter().enumerate() {
                let light = calm[(margin + j) * wide + tile.left - left..].iter();
                let from = px[(tile.top + j) * w + tile.left..].iter();
                for ((o, p), v) in row.iter_mut().zip(from).zip(light) {
                    // El color acompaña a la luz.
                    let v = v.max(0.);
                    let k = (v * v).max(FLOOR * 0.5) / (luma(*p).max(0.) + FLOOR);
                    *o = p.map(|c| (c * k).max(0.));
                }
            }
        });
        out
    }
}

/// Un trozo de la foto: dónde empieza y sus filas.
struct Tile<'a> {
    left: usize,
    top: usize,
    rows: Vec<&'a mut [Px]>,
}
fn tiles(px: &mut [Px], w: usize) -> Vec<Tile<'_>> {
    let mut out = Vec::new();
    for (i, strip) in px.chunks_mut(w * TILE.1).enumerate() {
        let first = out.len();
        out.extend((0..w.div_ceil(TILE.0)).map(|n| Tile {
            left: n * TILE.0,
            top: i * TILE.1,
            rows: Vec::with_capacity(TILE.1),
        }));
        for row in strip.chunks_mut(w) {
            for (tile, part) in out[first..].iter_mut().zip(row.chunks_mut(TILE.0)) {
                tile.rows.push(part);
            }
        }
    }
    out
}

/// El ruido de cada capa de detalle, en cada luz.
pub(crate) type Noise = Vec<[f32; LIGHTS.len()]>;

/// Lo grueso que es el detalle de una capa, en puntos de la foto entera.
fn size(layer: usize, scale: f32) -> f32 {
    (1 << layer) as f32 / scale
}
/// Filas de más que hacen falta a cada lado de una franja.
fn margin(layers: usize) -> usize {
    2 * ((1 << layers) - 1) + 3
}
/// La luz de un trozo, en su raíz: entera, sin motas sueltas, en capas de detalle y lo que queda sin ellas.
struct Split {
    root: Vec<f32>,
    clean: Vec<f32>,
    split: Vec<Vec<f32>>,
    soft: Vec<f32>,
}
impl Split {
    /// Fuera de la foto se repite la fila del borde.
    fn new(
        px: &[Px],
        (full, h): (usize, usize),
        cols: Range<usize>,
        (top, rows): (usize, usize),
        layers: usize,
    ) -> Self {
        let margin = margin(layers);
        let w = cols.len();
        let mut root = vec![0f32; w * (rows + 2 * margin)];
        for (j, line) in root.chunks_mut(w).enumerate() {
            let y = (top + j).saturating_sub(margin).min(h - 1);
            // En la raíz de la luz, el ruido es casi igual de grande en lo claro y en lo oscuro.
            for (v, p) in line
                .iter_mut()
                .zip(&px[y * full + cols.start..y * full + cols.end])
            {
                *v = (luma(*p).max(0.) + FLOOR).sqrt();
            }
        }
        let clean = unspecked(&root, w);
        let mut soft = clean.clone();
        let split = (0..layers)
            .map(|n| {
                let next = softer(&soft, w, 1 << n);
                let fine = soft.iter().zip(&next).map(|(a, b)| a - b).collect();
                soft = next;
                fine
            })
            .collect();
        Self {
            root,
            clean,
            split,
            soft,
        }
    }
}
/// Ningún punto pasa del segundo más claro ni del segundo más oscuro de los ocho que lo rodean: una línea fina se queda,
/// una mota suelta no.
fn unspecked(src: &[f32], w: usize) -> Vec<f32> {
    let mut out = src.to_vec();
    if w < 3 {
        return out;
    }
    let n = w - 2;
    // Los dos más claros y los dos más oscuros, de toda una fila a la vez: así va mucho más deprisa.
    let (mut high, mut low) = (vec![[0f32; 2]; n], vec![[0f32; 2]; n]);
    for y in 1..(src.len() / w).saturating_sub(1) {
        high.fill([f32::MIN; 2]);
        low.fill([f32::MAX; 2]);
        for (j, i) in [
            (0, 0),
            (0, 1),
            (0, 2),
            (1, 0),
            (1, 2),
            (2, 0),
            (2, 1),
            (2, 2),
        ] {
            let from = (y + j - 1) * w + i;
            for ((v, h), l) in src[from..from + n].iter().zip(&mut high).zip(&mut low) {
                *h = [h[0].max(*v), h[1].max(h[0].min(*v))];
                *l = [l[0].min(*v), l[1].min(l[0].max(*v))];
            }
        }
        let row = &mut out[y * w + 1..y * w + 1 + n];
        for ((v, h), l) in row.iter_mut().zip(&high).zip(&low) {
            *v = v.min(h[1]).max(l[1]);
        }
    }
    out
}
/// El ruido de una luz, entre las dos medidas más cercanas.
fn between(noise: &[f32; LIGHTS.len()], light: f32) -> f32 {
    let i = LIGHTS
        .partition_point(|l| *l < light)
        .clamp(1, LIGHTS.len() - 1);
    let t = ((light - LIGHTS[i - 1]) / (LIGHTS[i] - LIGHTS[i - 1])).clamp(0., 1.);
    noise[i - 1] + (noise[i] - noise[i - 1]) * t
}
/// Cuánto ruido hay en cada capa y en cada luz: lo que se mueve en las casillas más lisas de la foto.
pub(crate) fn noise(px: &[Px], w: usize, h: usize, scale: f32) -> Noise {
    let layers = (1..=LAYERS).rev().find(|n| size(n - 1, scale) <= WIDEST);
    let layers = layers.unwrap_or(1);
    let rows = (CELL * 2).min(h);
    // De cada casilla, qué luz tiene y cuánto se mueve cada capa.
    let cells: Vec<(usize, Vec<f32>)> = (0..SAMPLES)
        .into_par_iter()
        .flat_map_iter(|i| {
            let top = (h - rows) * i / (SAMPLES - 1);
            let all = Split::new(px, (w, h), 0..w, (top, rows), layers);
            let skip = margin(layers);
            let mut out = Vec::new();
            for y in (0..rows / CELL).map(|n| skip + n * CELL) {
                for x in (0..w / CELL).map(|n| n * CELL) {
                    let mean = |v: &[f32], f: fn(f32) -> f32| {
                        let lines = (y..y + CELL).flat_map(|j| &v[j * w + x..j * w + x + CELL]);
                        lines.map(|v| f(*v)).sum::<f32>() / (CELL * CELL) as f32
                    };
                    // En lo negro y en lo quemado no hay ruido que medir.
                    let light = mean(&all.root, |v| v);
                    if !(0.05..0.95).contains(&light) {
                        continue;
                    }
                    let near = |i: &usize| (LIGHTS[*i] / light).ln().abs();
                    let own = (0..LIGHTS.len()).min_by(|a, b| near(a).total_cmp(&near(b)));
                    let moves = all.split.iter().map(|v| mean(v, |v| v * v).sqrt());
                    out.push((own.unwrap_or(0), moves.collect()));
                }
            }
            out
        })
        .collect();
    (0..layers)
        .map(|n| {
            let found: [Option<f32>; LIGHTS.len()] = std::array::from_fn(|i| {
                let own = cells.iter().filter(|c| c.0 == i);
                let mut own: Vec<f32> = own.map(|c| c.1[n]).collect();
                let at = own.len() / 8;
                (own.len() >= ENOUGH).then(|| *own.select_nth_unstable_by(at, f32::total_cmp).1)
            });
            // Sin casillas de una luz, vale la medida más cercana.
            std::array::from_fn(|i| {
                let near = (0..LIGHTS.len()).filter(|j| found[*j].is_some());
                let near = near.min_by_key(|j| j.abs_diff(i));
                near.and_then(|j| found[j]).unwrap_or(0.)
            })
        })
        .collect()
}
/// Suma el detalle sin halos: poco más allá de lo que ya hay alrededor.
fn limited(calm: &[f32], more: &[f32], w: usize, room: f32) -> Vec<f32> {
    let mut out = calm.to_vec();
    let (mut low, mut high) = (vec![0f32; w], vec![0f32; w]);
    for y in 1..(calm.len() / w).saturating_sub(1) {
        let line = |j: usize| &calm[j * w..(j + 1) * w];
        let rows = line(y - 1).iter().zip(line(y)).zip(line(y + 1));
        for (((a, b), c), (l, h)) in rows.zip(low.iter_mut().zip(&mut high)) {
            (*l, *h) = (a.min(*b).min(*c), a.max(*b).max(*c));
        }
        let wide = |v: &[f32], x: usize, f: fn(f32, f32) -> f32| {
            f(f(v[x.saturating_sub(1)], v[x]), v[(x + 1).min(w - 1)])
        };
        let row = out[y * w..(y + 1) * w].iter_mut().zip(&more[y * w..]);
        for (x, (v, more)) in row.enumerate() {
            let (low, high) = (wide(&low, x, f32::min), wide(&high, x, f32::max));
            let room = (high - low) * room;
            *v = (*v + more).clamp(low - room, high + room);
        }
    }
    out
}
/// Una copia más blanda, con los puntos de alrededor separados `step`.
fn softer(src: &[f32], w: usize, step: usize) -> Vec<f32> {
    lines(src, w, step, [0.375, 0.25, 0.0625])
}
/// La media de alrededor de cada punto.
fn around(src: &[f32], w: usize) -> Vec<f32> {
    lines(src, w, 1, [0.2; 3])
}
/// Media con los dos puntos de cada lado, primero a lo ancho y luego a lo alto.
fn lines(src: &[f32], w: usize, step: usize, k: [f32; 3]) -> Vec<f32> {
    let h = src.len() / w;
    let mut wide = vec![0f32; src.len()];
    let side = (2 * step).min(w);
    for (to, from) in wide.chunks_mut(w).zip(src.chunks(w)) {
        if w > 4 * step {
            let n = w - 4 * step;
            let at = |d: usize| &from[d * step..d * step + n];
            let (a, b, c, d, e) = (at(0), at(1), at(2), at(3), at(4));
            for (i, o) in to[2 * step..2 * step + n].iter_mut().enumerate() {
                *o = k[0] * c[i] + k[1] * (b[i] + d[i]) + k[2] * (a[i] + e[i]);
            }
        }
        for x in (0..side).chain(w - side..w) {
            let at = |d: usize| from[(x + d * step).saturating_sub(2 * step).min(w - 1)];
            to[x] = k[0] * at(2) + k[1] * (at(1) + at(3)) + k[2] * (at(0) + at(4));
        }
    }
    let mut out = vec![0f32; src.len()];
    for (y, to) in out.chunks_mut(w).enumerate() {
        let line = |d: usize| {
            let j = (y + d * step).saturating_sub(2 * step).min(h - 1);
            &wide[j * w..(j + 1) * w]
        };
        let (a, b, c, d, e) = (line(0), line(1), line(2), line(3), line(4));
        for (i, o) in to.iter_mut().enumerate() {
            *o = k[0] * c[i] + k[1] * (b[i] + d[i]) + k[2] * (a[i] + e[i]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const W: usize = 256;
    const H: usize = 192;

    /// Arriba, liso; abajo, rayas suaves. Todo con el mismo ruido, una mota y una línea fina.
    fn scene() -> Vec<Px> {
        let mut seed = 7u32;
        let mut grain = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as f32 / (1 << 24) as f32 - 0.5
        };
        let px = (0..W * H).map(|i| {
            let (x, y) = (i % W, i / W);
            let wave = if y < 96 {
                0.
            } else {
                (x as f32 * 0.9).sin() * 0.08
            };
            let extra = match (x, y) {
                (40, 40) => 0.2,
                (200, 20..70) => 0.15,
                _ => 0.,
            };
            let v = 0.5 + wave + extra + grain() * 0.02;
            [1.2, 1., 0.8].map(|c| c * v * v)
        });
        px.collect()
    }
    fn after(e: serde_json::Value) -> Vec<Px> {
        let px = scene();
        let fine = Fine::new(e.as_object().unwrap()).unwrap();
        fine.apply(&px, W, H, 1., &noise(&px, W, H, 1.))
    }
    /// Cuánto se mueve la luz en una zona.
    fn moves(px: &[Px], rows: std::ops::Range<usize>) -> f32 {
        let all: Vec<f32> = rows
            .flat_map(|y| (60..180).map(move |x| px[y * W + x][1]))
            .collect();
        let mean = all.iter().sum::<f32>() / all.len() as f32;
        (all.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / all.len() as f32).sqrt()
    }

    #[test]
    fn nothing_to_do_is_nothing() {
        assert!(Fine::new(json!({ "exposure": 1 }).as_object().unwrap()).is_none());
    }
    #[test]
    fn less_noise_keeps_the_detail() {
        let (old, new) = (scene(), after(json!({ "denoise": 80 })));
        assert!(moves(&new, 10..80) < moves(&old, 10..80) * 0.5);
        assert!(moves(&new, 110..180) > moves(&old, 110..180) * 0.9);
        let at = |px: &[Px], x: usize, y: usize| px[y * W + x][1];
        assert!(at(&old, 40, 40) > 0.4 && at(&new, 40, 40) < 0.3);
        assert!(at(&new, 200, 45) > at(&old, 200, 45) * 0.85);
        // El color no cambia.
        let p = new[150 * W + 100];
        assert!((p[0] / p[1] - 1.2).abs() < 0.01 && (p[2] / p[1] - 0.8).abs() < 0.01);
    }
    #[test]
    fn sharper_detail_without_more_noise() {
        let (old, new) = (scene(), after(json!({ "sharpen": 60 })));
        assert!(moves(&new, 110..180) > moves(&old, 110..180) * 1.1);
        assert!(moves(&new, 10..80) < moves(&old, 10..80) * 1.25);
    }
    #[test]
    fn a_tiny_or_black_photo_does_not_fail() {
        let e = json!({ "sharpen": 100, "denoise": 100 });
        let fine = Fine::new(e.as_object().unwrap()).unwrap();
        for (w, h) in [(1, 1), (3, 2), (2, 40), (40, 3)] {
            let px = vec![[0.; 3]; w * h];
            for scale in [1., 0.1] {
                let out = fine.apply(&px, w, h, scale, &noise(&px, w, h, scale));
                assert!(out.iter().flatten().all(|v| (0. ..0.01).contains(v)));
            }
        }
    }
}
