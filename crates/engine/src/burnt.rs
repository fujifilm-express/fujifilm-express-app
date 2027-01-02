//! Lo que el sensor no pudo medir: el sol, los reflejos y las nubes quemadas.
//!
//! Donde falta algún color, se deduce de los que quedan y de lo que hay alrededor. Donde faltan
//! los tres no hay nada que medir: se rellena con el tono del borde, que se va a blanco, y con
//! más luz cuanto más adentro. Así, al bajar las luces, el sol no queda como un disco gris.
use craft_develop::raster::Rgb32f;
use craft_develop::sensor::highlight;
use rayon::prelude::*;

use crate::{maths::smooth, mend};

/// Cuánto pesa lo de alrededor frente a lo de la propia casilla.
const NEAR: f32 = 20.;

type Px = [f32; 3];

/// El lado de cada casilla en la que se busca el tono del borde.
const CELL: usize = 8;
/// La luz más alta que se inventa, en veces el blanco.
const MOST: f32 = 8.;

/// Reconstruye lo quemado. `clip` es el nivel en el que el sensor deja de medir y `mask`, si la
/// hay, los colores que dependen de un punto quemado. Con `mended`, lo quemado en un solo color ya
/// trae su luz (`mend.rs`) y se respeta hasta donde es de fiar.
pub fn rebuild(img: &mut Rgb32f, white: Px, clip: f32, mask: Option<&[u8]>, mended: bool) {
    let singles = mended.then(|| singles(img, white, clip, mask));
    // Qué colores se quemaron en cada punto.
    let cut: Vec<u8> = img
        .data
        .par_iter()
        .map(|p| (0..3).fold(0, |m, c| m | u8::from(p[c] >= clip) << c))
        .collect();
    if mended {
        let data = img.data.par_iter_mut();
        data.for_each(|p| *p = p.map(|v| v.min(1.)));
    }
    let lost: Vec<u8> = img.data.par_iter().map(|p| lost(*p, clip)).collect();
    match mask {
        Some(mask) => highlight::reconstruct_masked(img, white, clip, [1.; 3], mask),
        None => highlight::reconstruct(img, white, clip),
    };
    if lost.par_iter().any(|l| *l == ALL) {
        fill(img, white, clip, &lost);
    }
    let Some(singles) = singles else {
        return;
    };
    for (i, own, sure) in &singles {
        let p = &mut img.data[*i];
        (0..3).for_each(|c| p[c] += (own[c] - p[c]) * sure);
    }
    carry(img, white, clip, &cut, &singles);
}
/// Lleva hacia dentro el color del borde en lo blanco que se quema en dos colores o en los tres: un plato
/// no toma el de la pared. Solo donde ese borde es de fiar; en un atardecer o en una luz de color, no.
fn carry(img: &mut Rgb32f, white: Px, clip: f32, cut: &[u8], singles: &[(usize, Px, f32)]) {
    let w = img.width;
    let (gw, gh) = (w.div_ceil(CELL), img.height.div_ceil(CELL));
    let mut tint = vec![[0f32; 4]; gw * gh];
    let mut good = vec![[0f32; 4]; gw * gh];
    let cell = |i: usize| i / w / CELL * gw + i % w / CELL;
    for (i, _, sure) in singles {
        let p: Px = std::array::from_fn(|c| img.data[*i][c] * white[c]);
        let sum = (p[0] + p[1] + p[2]).max(1e-6);
        let to = &mut tint[cell(*i)];
        (0..3).for_each(|c| to[c] += p[c] / sum * 3. * sure);
        to[3] += sure;
        good[cell(*i)][0] += sure;
    }
    for (i, n) in cut.iter().enumerate() {
        if n.count_ones() == 1 {
            good[cell(i)][3] += 1.;
        }
    }
    let tint = spread(tint, gw, gh);
    let good = spread_from(good, gw, gh, [0.; 3]);
    img.data.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (x, p) in row.iter_mut().enumerate() {
            let burnt = cut[y * w + x];
            if burnt.count_ones() < 2 {
                continue;
            }
            let at = Spot::new(x, y, gw, gh);
            let part = smooth((at.mix(|i| good[i][0]) as f64 - GOOD.0) / (GOOD.1 - GOOD.0)) as f32;
            if part <= 0. {
                continue;
            }
            let own: Px = std::array::from_fn(|c| at.mix(|i| tint[i][c]));
            let known: Px = std::array::from_fn(|c| p[c] * white[c]);
            // Lo medido manda; lo demás llega al menos a su tope.
            let least = (0..3).fold(0f32, |m, c| {
                let burnt = burnt >> c & 1 == 1;
                let v = if burnt { clip * white[c] } else { known[c] };
                m.max(v / own[c].max(0.05))
            });
            let light = if burnt.count_ones() == 2 {
                least
            } else {
                least.max((known[0] + known[1] + known[2]) / 3.)
            };
            for c in 0..3 {
                p[c] += (light * own[c] / white[c] - p[c]) * part;
            }
        }
    });
}
/// Qué parte de lo quemado en un color tiene que ser de fiar para usar su tono: desde cuánto y del todo.
const GOOD: (f64, f64) = (0.3, 0.6);
/// Los puntos quemados en un solo color, con lo que traen y cuánto es de fiar.
fn singles(img: &Rgb32f, white: Px, clip: f32, mask: Option<&[u8]>) -> Vec<(usize, Px, f32)> {
    let mask = mask.filter(|m| m.len() == img.data.len());
    let over = |i: usize, p: Px, c: usize| {
        p[c] >= clip || mask.is_some_and(|m| m[i] & (highlight::CLIPPED_R << c) != 0)
    };
    let all = img.data.par_iter().enumerate();
    all.filter_map(|(i, p)| {
        let mut burnt = (0..3).filter(|c| over(i, *p, *c));
        let c = burnt.next()?;
        if burnt.next().is_some() {
            return None;
        }
        let light = std::array::from_fn(|c| p[c] * white[c]);
        let sure = mend::sure(light, c, white, clip);
        (sure > 0.).then_some((i, *p, sure))
    })
    .collect()
}

/// A un punto no le falta ningún color.
const NONE: u8 = 0;
/// Le faltan los tres.
const ALL: u8 = 255;
/// Si le falta alguno, cuánto es de fiar su tono, de 1 a 201: al acercarse a quemarse el último, se va a gris.
fn lost(p: Px, clip: f32) -> u8 {
    match p.iter().filter(|v| **v >= clip).count() {
        0 => NONE,
        3 => ALL,
        _ => {
            let last = p.into_iter().fold(clip, f32::min);
            1 + (sure(last / clip) * 200.) as u8
        }
    }
}
fn sure(last: f32) -> f32 {
    smooth((0.6 - last) as f64 * 5.) as f32
}
fn trust(lost: u8) -> f32 {
    (lost - 1) as f32 / 200.
}

fn fill(img: &mut Rgb32f, white: Px, clip: f32, lost: &[u8]) {
    let w = img.width;
    let (gw, gh) = (w.div_ceil(CELL), img.height.div_ceil(CELL));
    // En cada casilla, el tono de lo quemado a medias y cuánto hay quemado del todo.
    let cells: Vec<(Px, f32, f32)> = (0..gw * gh)
        .into_par_iter()
        .map(|i| {
            let (x0, y0) = (i % gw * CELL, i / gw * CELL);
            let (mut tint, mut seen, mut gone, mut all) = ([0.; 3], 0., 0., 0.);
            for y in y0..(y0 + CELL).min(img.height) {
                for x in x0..(x0 + CELL).min(w) {
                    all += 1.;
                    match lost[y * w + x] {
                        NONE => {}
                        ALL => gone += 1.,
                        some => {
                            let p = img.data[y * w + x];
                            let p: Px = std::array::from_fn(|c| (p[c] * white[c]).max(0.));
                            let top = p[0].max(p[1]).max(p[2]).max(1e-6);
                            // Manda lo que más luz tiene: es lo que toca a lo quemado del todo.
                            let weight = top * top * top * (trust(some) + 0.0002);
                            (0..3).for_each(|c| tint[c] += p[c] / top * weight);
                            seen += weight;
                        }
                    }
                }
            }
            (tint, seen, gone / all)
        })
        .collect();
    let tints = spread(
        cells
            .iter()
            .map(|c| [c.0[0], c.0[1], c.0[2], c.1])
            .collect(),
        gw,
        gh,
    );
    let depth = blurred(cells.iter().map(|c| c.2).collect(), gw, gh);
    let limit = white.map(|v| v * clip);
    img.data.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (x, p) in row.iter_mut().enumerate() {
            let lost = lost[y * w + x];
            if lost == NONE {
                continue;
            }
            let at = Spot::new(x, y, gw, gh);
            let near = at.of(&depth);
            if lost != ALL && near < 0.02 {
                continue;
            }
            let deep = smooth(near as f64 * 2. - 1.) as f32;
            let tint: Px = std::array::from_fn(|c| {
                let t = at.mix(|i| tints[i][c]);
                t + (1. - t) * 0.4 * deep
            });
            // Cada color llega al menos a lo que midió el sensor.
            let known: Px = std::array::from_fn(|c| (p[c] * white[c]).min(limit[c]));
            let least = (0..3).fold(0f32, |m, c| m.max(known[c] / tint[c].max(0.05)));
            let light = (least * (1. + 2. * deep)).min(MOST);
            // Lo quemado a medias se acerca poco a poco, y del todo donde su tono ya no es de fiar: si no, queda un aro.
            let part = if lost == ALL {
                1.
            } else {
                let close = smooth(near as f64 * 4.) as f32;
                close.max((1. - trust(lost)) * smooth(near as f64 * 40.) as f32)
            };
            for c in 0..3 {
                let full = (light * tint[c] / white[c]).max(p[c].min(clip));
                p[c] += (full - p[c]) * part;
            }
        }
    });
}

/// Dónde cae un punto entre las cuatro casillas más cercanas.
struct Spot {
    near: [usize; 4],
    part: [f32; 4],
}
impl Spot {
    fn new(x: usize, y: usize, w: usize, h: usize) -> Self {
        let side = |v: usize, n: usize| {
            let v = ((v as f32 + 0.5) / CELL as f32 - 0.5).clamp(0., (n - 1) as f32);
            (v as usize, (v as usize + 1).min(n - 1), v.fract())
        };
        let ((x0, x1, fx), (y0, y1, fy)) = (side(x, w), side(y, h));
        Self {
            near: [y0 * w + x0, y0 * w + x1, y1 * w + x0, y1 * w + x1],
            part: [
                (1. - fx) * (1. - fy),
                fx * (1. - fy),
                (1. - fx) * fy,
                fx * fy,
            ],
        }
    }
    fn mix(&self, value: impl Fn(usize) -> f32) -> f32 {
        (0..4).map(|i| value(self.near[i]) * self.part[i]).sum()
    }
    fn of(&self, map: &[f32]) -> f32 {
        self.mix(|i| map[i])
    }
}

/// Lleva el tono de las casillas que lo tienen a las que no: cada una lo toma de una copia más
/// pequeña, que reúne lo que hay alrededor. Sin nada cerca, queda en blanco.
fn spread(cells: Vec<[f32; 4]>, w: usize, h: usize) -> Vec<Px> {
    spread_from(cells, w, h, [1.; 3])
}
fn spread_from(cells: Vec<[f32; 4]>, w: usize, h: usize, none: Px) -> Vec<Px> {
    let wide = if w * h == 1 {
        vec![none]
    } else {
        let (hw, hh) = (w.div_ceil(2), h.div_ceil(2));
        let mut half = vec![[0f32; 4]; hw * hh];
        for (i, c) in cells.iter().enumerate() {
            let to = &mut half[i / w / 2 * hw + i % w / 2];
            (0..4).for_each(|k| to[k] += c[k]);
        }
        spread_from(half, hw, hh, none)
    };
    let hw = w.div_ceil(2);
    let out = cells.iter().enumerate().map(|(i, c)| {
        let wide = wide[i / w / 2 * hw + i % w / 2];
        std::array::from_fn(|k| (c[k] + wide[k] * NEAR) / (c[3] + NEAR))
    });
    softened(out.collect(), w, h)
}
/// Cada casilla con sus vecinas, para que no se noten los saltos.
fn softened(cells: Vec<Px>, w: usize, h: usize) -> Vec<Px> {
    (0..w * h)
        .into_par_iter()
        .map(|i| {
            let (x, y) = (i % w, i / w);
            let (mut sum, mut n) = ([0f32; 3], 0.);
            for v in y.saturating_sub(1)..(y + 2).min(h) {
                for u in x.saturating_sub(1)..(x + 2).min(w) {
                    (0..3).for_each(|c| sum[c] += cells[v * w + u][c]);
                    n += 1.;
                }
            }
            sum.map(|v| v / n)
        })
        .collect()
}

/// Cuánto hay quemado alrededor de cada casilla: 0,5 en un borde recto y 1 bien adentro.
fn blurred(mut map: Vec<f32>, w: usize, h: usize) -> Vec<f32> {
    let reach = (w.max(h) / 80).max(1);
    for _ in 0..2 {
        map = averaged(&averaged(&map, w, h, reach), h, w, reach);
    }
    map
}
/// La media de cada fila, con el resultado tumbado: dos pasadas lo dejan como estaba.
fn averaged(map: &[f32], w: usize, h: usize, reach: usize) -> Vec<f32> {
    let mut out = vec![0.; w * h];
    for y in 0..h {
        let row = &map[y * w..(y + 1) * w];
        for x in 0..w {
            let near = &row[x.saturating_sub(reach)..(x + reach + 1).min(w)];
            out[x * h + y] = near.iter().sum::<f32>() / near.len() as f32;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    const WHITE: Px = [1.9, 1., 1.7];
    const SIDE: usize = 240;

    /// Un sol en el centro: su luz baja hacia fuera y el sensor la corta. Devuelve la foto ya con los blancos.
    fn sun(color: Px) -> Vec<Px> {
        let mut img = Rgb32f::new(SIDE, SIDE);
        for (i, p) in img.data.iter_mut().enumerate() {
            let (x, y) = ((i % SIDE) as f32 - 120., (i / SIDE) as f32 - 120.);
            let light = 12. * (-(x * x + y * y) / 2400.).exp() + 0.1;
            *p = std::array::from_fn(|c| (light * color[c] / WHITE[c]).min(1.));
        }
        rebuild(&mut img, WHITE, 0.98, None, false);
        let back = |p: &Px| std::array::from_fn(|c| p[c] * WHITE[c]);
        img.data.iter().map(back).collect()
    }
    fn at(px: &[Px], x: usize) -> Px {
        px[120 * SIDE + x]
    }

    #[test]
    fn a_sunset_sun_is_brighter_than_its_sky_and_stays_warm() {
        let px = sun([1., 0.55, 0.3]);
        let (middle, sky) = (at(&px, 120), at(&px, 175));
        assert!(middle[0] > 1.9 && middle[0] > sky[0], "{middle:?} {sky:?}");
        assert!(middle[0] > middle[1] && middle[1] > middle[2], "{middle:?}");
        // Sin un aro más oscuro entre el cielo y el sol.
        for x in 121..200 {
            let (a, b) = (at(&px, x), at(&px, x + 1));
            assert!(b[0] < a[0] * 1.12, "{x}: {a:?} {b:?}");
        }
    }
    #[test]
    fn the_edge_of_the_sun_has_no_grey_ring() {
        // Como en una foto real: el sensor se quema poco a poco, primero el rojo y el verde.
        let (w, color) = (480, [1., 0.52, 0.24]);
        let mut img = Rgb32f::new(w, w);
        for (i, p) in img.data.iter_mut().enumerate() {
            let (x, y) = ((i % w) as f32 - 240., (i / w) as f32 - 240.);
            let r = (x * x + y * y).sqrt();
            let light = 1.9 * (-(r - 60.).max(0.) / 100.).exp() + 30. * (-(r / 32.).powi(2)).exp();
            *p = std::array::from_fn(|c| (light * color[c] / WHITE[c]).min(1.));
        }
        rebuild(&mut img, WHITE, 0.98, None, false);
        let row = |x: usize| -> Px { std::array::from_fn(|c| img.data[240 * w + x][c] * WHITE[c]) };
        // Del cielo al sol, la luz nunca baja.
        let mut most = 0f32;
        for x in (241..380).rev() {
            let p = row(x);
            assert!(p[0] > most * 0.98, "{x}: {p:?} tras {most}");
            most = most.max(p[0]);
        }
    }
    #[test]
    fn a_white_cloud_does_not_turn_pink() {
        for p in sun([1.; 3]) {
            let (high, low) = (p[0].max(p[2]), p[1]);
            assert!(high <= low * 1.1, "{p:?}");
        }
    }
    /// Un plato de un color delante de una pared naranja, desde el sensor hasta el final. Devuelve el centro.
    fn plate(color: Px) -> Px {
        let scene = |x: usize, y: usize| -> Px {
            let (dx, dy) = (x as f32 - 120., y as f32 - 120.);
            let r = (dx * dx + dy * dy).sqrt();
            // Su borde está en sombra y el centro, al sol.
            let light = 0.3 + 2.2 * (-(r / 45.).powi(2)).exp();
            if r < 70. {
                color.map(|v| v * light)
            } else {
                [1.7, 0.85, 0.4]
            }
        };
        let mut raw = crate::xtrans::tests::sensor(SIDE, SIDE, scene);
        // Los mismos blancos con los que mide ese sensor.
        let white = [1.9, 1., 1.6];
        raw.data.iter_mut().for_each(|v| *v = v.min(1.));
        let mended = mend::mend(&mut raw, white, 0.98);
        let (mut img, _) = crate::xtrans::rebuild(&raw, white, 0.98).unwrap();
        rebuild(&mut img, white, 0.98, None, mended);
        let p = img.data[120 * SIDE + 120];
        std::array::from_fn(|c| p[c] * white[c])
    }
    #[test]
    fn a_white_plate_does_not_take_the_colour_of_the_wall() {
        let p = plate([1.; 3]);
        let (high, low) = (p[0].max(p[1]).max(p[2]), p[0].min(p[1]).min(p[2]));
        assert!(low > 1.8 && high < low * 1.1, "{p:?}");
    }
    #[test]
    fn an_orange_light_stays_orange() {
        let p = plate([1., 0.5, 0.25]);
        assert!(p[0] > p[1] * 1.1 && p[1] > p[2] * 1.1, "{p:?}");
    }
    #[test]
    fn what_was_measured_does_not_change() {
        let mut img = Rgb32f::new(40, 40);
        img.data.fill([0.3, 0.5, 0.2]);
        let before = img.data.clone();
        rebuild(&mut img, WHITE, 0.98, None, false);
        assert_eq!(img.data, before);
    }
}
