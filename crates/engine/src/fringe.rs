//! Los bordes de color de la lente. El rojo y el azul no caen donde el verde, y más cuanto más lejos del centro: la cámara
//! guarda con cada foto cuánto se separan.
//!
//! Esa cuenta no siempre acierta: con algunas lentes, aplicada entera, pone bordes donde no los hay. Por eso da la dirección,
//! y cuánto hay de verdad se mide en la propia foto.
//!
//! Se corrige en el sensor, antes de reconstruir los colores: después, el detalle de los tres ya está mezclado.
use crate::lens::{FRINGE, Table, measured, tables};
use craft_develop::sensor::{Normalized, RawImage};
use rayon::prelude::*;

/// Lado de las casillas en las que se mira el color. En un X-Trans, cada una tiene los tres.
const CELL: usize = 3;
/// Lo menos que se mueve un color, en píxeles, para que valga la pena corregirlo.
const LEAST: f64 = 0.1;

/// Cuánto se aleja del centro cada color respecto al verde, en partes de su distancia.
pub(crate) struct Fringe {
    red: Table,
    blue: Table,
}
impl Fringe {
    /// Solo en las cámaras en las que se ha medido.
    pub(crate) fn of(raf: &[u8], raw: &RawImage) -> Option<Self> {
        measured(raw).then(|| Self::read(raf))?
    }
    fn read(raf: &[u8]) -> Option<Self> {
        let [red, blue] = tables(raf, FRINGE)?;
        let possible = |t: &Table| t.values().iter().all(|v| v.abs() < 0.01);
        (possible(&red) && possible(&blue)).then_some(Self { red, blue })
    }
    /// Pone el rojo y el azul donde les toca. `white` son los blancos de la cámara y `clip`, desde dónde un punto está
    /// quemado: esos, y los de su lado, se dejan como están.
    pub(crate) fn correct(&self, raw: &mut Normalized, white: [f32; 3], clip: f32) {
        let (w, h) = (raw.width, raw.height);
        let Some(cfa) = raw.cfa.clone().filter(|_| raw.cpp == 1) else {
            return;
        };
        let long = (w as f64).hypot(h as f64) / 2.;
        let most = |t: &Table| t.values().iter().fold(0f64, |m, v| m.max(v.abs())) * long;
        if w < 4 * CELL || h < 4 * CELL || most(&self.red).max(most(&self.blue)) < LEAST {
            return;
        }
        let color = |x: usize, y: usize| cfa.color_at(x % 6, y % 6) as usize;
        let gains = white.map(|v| v / white[1]);
        let green = green(&raw.data, w, color);
        let mut steps = [steps(&self.red), steps(&self.blue)];
        let (cx, cy) = (w as f32 / 2. - 0.5, h as f32 / 2. - 0.5);
        // La tabla dice hacia dónde, pero no siempre acierta cuánto: depende de a qué distancia está lo que se ve.
        let (far, half) = (long as f32, [cx, cy]);
        for c in [0, 2] {
            let k = share(
                raw,
                &green,
                color,
                (c, gains[c], clip),
                &steps[c / 2],
                half,
                far,
            );
            steps[c / 2].iter_mut().for_each(|v| *v *= k);
        }
        if steps.iter().flatten().all(|v| *v == 0.) {
            return;
        }
        // Lo que se ha movido un color en un punto.
        let moved = |x: usize, y: usize, c: usize| {
            let (dx, dy) = (x as f32 - cx, y as f32 - cy);
            let at = (dx * dx + dy * dy).sqrt() / long as f32 * (STEPS - 1) as f32;
            let k = steps[c / 2][(at as usize).min(STEPS - 1)];
            (dx * k, dy * k)
        };
        // El color de cada casilla: lo que se aparta del verde que había en el mismo sitio de la escena.
        let (cw, ch) = (w / CELL, h / CELL);
        let mut cells = vec![[0f32; 2]; cw * ch];
        cells.par_chunks_mut(cw).enumerate().for_each(|(j, row)| {
            for (i, cell) in row.iter_mut().enumerate() {
                let mut n = [0f32; 2];
                for y in j * CELL..(j + 1) * CELL {
                    for x in i * CELL..(i + 1) * CELL {
                        let c = color(x, y);
                        if c == 1 {
                            continue;
                        }
                        let (dx, dy) = moved(x, y, c);
                        let g = between(&green, w, h, x as f32 - dx, y as f32 - dy);
                        cell[c / 2] += raw.data[y * w + x] * gains[c] - g;
                        n[c / 2] += 1.;
                    }
                }
                *cell = std::array::from_fn(|c| cell[c] / n[c].max(1.));
            }
        });
        let cells = soft(&cells, cw, ch);
        let tint = |x: f32, y: f32, c: usize| {
            let (u, v) = ((x + 0.5) / CELL as f32 - 0.5, (y + 0.5) / CELL as f32 - 0.5);
            let (i, j, fu, fv) = corner(u, v, cw, ch);
            let at = |i: usize, j: usize| cells[j * cw + i][c / 2];
            blend(
                at(i, j),
                at(i + 1, j),
                at(i, j + 1),
                at(i + 1, j + 1),
                fu,
                fv,
            )
        };
        raw.data.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
            for (x, v) in row.iter_mut().enumerate() {
                let c = color(x, y);
                if c == 1 || *v >= clip {
                    continue;
                }
                let (dx, dy) = moved(x, y, c);
                let (px, py) = (x as f32, y as f32);
                let (here, seen) = (green[y * w + x], between(&green, w, h, px - dx, py - dy));
                if here.max(seen) >= clip {
                    continue;
                }
                let change = here - seen + tint(px + dx, py + dy, c) - tint(px, py, c);
                *v = (*v + change / gains[c]).min(clip * 0.999);
            }
        });
    }
}

/// Lado de los trozos en los que se mide cuánto se separan los colores, y cada cuánto hay uno.
const WINDOW: usize = 12;
const EVERY: usize = 24;
/// Las partes de la tabla que se prueban.
const SHARES: [f32; 8] = [0., 0.2, 0.4, 0.6, 0.8, 1., 1.2, 1.4];
/// Qué parte de lo que dice la tabla se ha separado un color en esta foto: con la que más se parece su detalle al del verde.
fn share(
    raw: &Normalized,
    green: &[f32],
    color: impl Fn(usize, usize) -> usize + Sync,
    (c, gain, clip): (usize, f32, f32),
    steps: &[f32],
    [cx, cy]: [f32; 2],
    far: f32,
) -> f32 {
    let (w, h) = (raw.width, raw.height);
    let rows = (0..h.saturating_sub(WINDOW) / EVERY).into_par_iter();
    let one = |x0: usize, y0: usize| -> Option<[f32; SHARES.len()]> {
        let (mx, my) = ((x0 + WINDOW / 2) as f32 - cx, (y0 + WINDOW / 2) as f32 - cy);
        let at = (mx * mx + my * my).sqrt() / far * (STEPS - 1) as f32;
        let k = steps[(at as usize).min(STEPS - 1)];
        let mut gaps = [[0f32; SHARES.len()]; WINDOW * WINDOW];
        let (mut n, mut light) = (0, 0f32);
        for y in y0..y0 + WINDOW {
            for x in x0..x0 + WINDOW {
                if color(x, y) != c {
                    continue;
                }
                let (v, g) = (raw.data[y * w + x], green[y * w + x]);
                if v.max(g) >= clip {
                    return None;
                }
                light += g;
                for (gap, s) in gaps[n].iter_mut().zip(SHARES) {
                    let (dx, dy) = (mx * k * s, my * k * s);
                    *gap = v * gain - between(green, w, h, x as f32 - dx, y as f32 - dy);
                }
                n += 1;
            }
        }
        let size = light / n.max(1) as f32 + 0.01;
        Some(std::array::from_fn(|i| {
            let mean = gaps[..n].iter().map(|g| g[i]).sum::<f32>() / n.max(1) as f32;
            gaps[..n].iter().map(|g| (g[i] - mean).abs()).sum::<f32>() / size
        }))
    };
    let row = |j: usize| {
        let mut sum = [0f32; SHARES.len()];
        for i in 0..(w - WINDOW) / EVERY {
            for (s, v) in sum
                .iter_mut()
                .zip(one(i * EVERY, j * EVERY).unwrap_or_default())
            {
                *s += v;
            }
        }
        sum
    };
    let sum = rows.map(row).reduce(Default::default, |a, b| {
        std::array::from_fn(|i| a[i] + b[i])
    });
    let best = (0..SHARES.len()).fold(0, |b, i| if sum[i] < sum[b] { i } else { b });
    if best == 0 || best + 1 == SHARES.len() {
        return SHARES[best];
    }
    // Entre las tres mejores, el fondo de la curva.
    let (a, b, c) = (sum[best - 1], sum[best], sum[best + 1]);
    SHARES[best] + 0.2 * (a - c) / (2. * (a - 2. * b + c)).max(f32::MIN_POSITIVE)
}

const STEPS: usize = 2048;
/// La tabla, lista para buscar en ella por la distancia al centro.
fn steps(t: &Table) -> Vec<f32> {
    let at = |i: usize| t.flat(i as f64 / (STEPS - 1) as f64) as f32;
    (0..STEPS).map(at).collect()
}
/// El verde de todos los puntos: el medido y, donde no lo hay, el de alrededor.
fn green(px: &[f32], w: usize, color: impl Fn(usize, usize) -> usize + Sync) -> Vec<f32> {
    let h = px.len() / w;
    let mut out = vec![0f32; w * h];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (x, o) in row.iter_mut().enumerate() {
            if color(x, y) == 1 {
                *o = px[y * w + x];
                continue;
            }
            let (mut sum, mut n) = (0., 0.);
            for j in y.saturating_sub(1)..(y + 2).min(h) {
                for i in x.saturating_sub(1)..(x + 2).min(w) {
                    if color(i, j) == 1 {
                        let k = if i == x || j == y { 2. } else { 1. };
                        sum += px[j * w + i] * k;
                        n += k;
                    }
                }
            }
            *o = if n > 0. { sum / n } else { px[y * w + x] };
        }
    });
    out
}
/// Cada casilla con sus vecinas, para que no cuente dónde cae cada color dentro de la suya.
fn soft(src: &[[f32; 2]], w: usize, h: usize) -> Vec<[f32; 2]> {
    let at = |i: usize| {
        let (x, y) = (i % w, i / w);
        let (xs, ys) = (
            [x.saturating_sub(1), x, (x + 1).min(w - 1)],
            [y.saturating_sub(1), y, (y + 1).min(h - 1)],
        );
        let mut sum = [0f32; 2];
        for (y, ky) in ys.into_iter().zip([0.25, 0.5, 0.25]) {
            for (x, kx) in xs.into_iter().zip([0.25, 0.5, 0.25]) {
                for (s, v) in sum.iter_mut().zip(src[y * w + x]) {
                    *s += v * kx * ky;
                }
            }
        }
        sum
    };
    (0..w * h).into_par_iter().map(at).collect()
}
/// El punto de arriba a la izquierda de los cuatro más cercanos, y cuánto hay hasta él.
fn corner(x: f32, y: f32, w: usize, h: usize) -> (usize, usize, f32, f32) {
    let (x, y) = (x.clamp(0., w as f32 - 1.), y.clamp(0., h as f32 - 1.));
    let (i, j) = ((x as usize).min(w - 2), (y as usize).min(h - 2));
    (i, j, x - i as f32, y - j as f32)
}
fn blend(a: f32, b: f32, c: f32, d: f32, x: f32, y: f32) -> f32 {
    (a * (1. - x) + b * x) * (1. - y) + (c * (1. - x) + d * x) * y
}
fn between(px: &[f32], w: usize, h: usize, x: f32, y: f32) -> f32 {
    let (i, j, x, y) = corner(x, y, w, h);
    let o = j * w + i;
    blend(px[o], px[o + 1], px[o + w], px[o + w + 1], x, y)
}

#[cfg(test)]
mod tests {
    use super::*;
    use craft_develop::sensor::Cfa;

    const W: usize = 240;
    const H: usize = 180;
    const WHITE: [f32; 3] = [1.9, 1., 1.6];
    const PATTERN: &[u8; 36] = b"\x01\x01\x02\x01\x01\x00\x02\x00\x01\x00\x02\x01\x01\x01\x02\x01\x01\x00\x01\x01\x00\x01\x01\x02\x00\x02\x01\x02\x00\x01\x01\x01\x00\x01\x01\x02";

    fn fringe(red: f64, blue: f64) -> Fringe {
        let table = |v| Table::new(vec![0.3, 0.6, 1.], vec![v; 3]).unwrap();
        Fringe {
            red: table(red),
            blue: table(blue),
        }
    }
    /// Lo que mide el sensor de una escena gris, con el rojo y el azul separados del verde.
    fn seen(by: [f64; 3], scene: impl Fn(f64, f64) -> f64) -> Normalized {
        let (cx, cy) = (W as f64 / 2. - 0.5, H as f64 / 2. - 0.5);
        let data = (0..W * H).map(|i| {
            let (x, y) = ((i % W) as f64, (i / W) as f64);
            let c = PATTERN[i / W % 6 * 6 + i % W % 6] as usize;
            let (dx, dy) = ((x - cx) * by[c], (y - cy) * by[c]);
            scene(x - dx, y - dy) as f32 / WHITE[c]
        });
        Normalized {
            width: W,
            height: H,
            cpp: 1,
            data: data.collect(),
            cfa: Some(Cfa {
                width: 6,
                height: 6,
                pattern: PATTERN.to_vec(),
                origin_x: 0,
                origin_y: 0,
            }),
        }
    }
    /// Lo que se aparta de media de lo que se habría medido sin separación.
    fn off(a: &Normalized, b: &Normalized) -> f32 {
        let gap = a.data.iter().zip(&b.data).map(|(a, b)| (a - b).abs());
        gap.sum::<f32>() / a.data.len() as f32
    }

    #[test]
    fn colors_go_back_to_their_place() {
        let waves = |x: f64, y: f64| 0.3 + 0.2 * (x * 0.5 + y * 0.3).sin();
        let want = seen([0.; 3], waves);
        let mut raw = seen([-0.008, 0., 0.008], waves);
        let before = off(&raw, &want);
        fringe(-0.008, 0.008).correct(&mut raw, WHITE, 0.99);
        let after = off(&raw, &want);
        assert!(after < before * 0.35, "de {before} a {after}");
    }
    #[test]
    fn only_what_the_photo_shows_is_corrected() {
        let waves = |x: f64, y: f64| 0.3 + 0.2 * (x * 0.5 + y * 0.3).sin();
        // La tabla dice que se separan y en la foto no.
        let (want, mut raw) = (seen([0.; 3], waves), seen([0.; 3], waves));
        fringe(-0.008, 0.008).correct(&mut raw, WHITE, 0.99);
        assert_eq!(want.data, raw.data);
        // Se separan la mitad de lo que dice.
        let mut raw = seen([-0.004, 0., 0.004], waves);
        let before = off(&raw, &want);
        fringe(-0.008, 0.008).correct(&mut raw, WHITE, 0.99);
        let after = off(&raw, &want);
        assert!(after < before * 0.5, "de {before} a {after}");
    }
    #[test]
    fn a_plain_color_green_and_burnt_points_do_not_change() {
        let fringe = fringe(-0.008, 0.008);
        let plain = seen([0.; 3], |_, _| 0.4);
        let mut raw = seen([0.; 3], |_, _| 0.4);
        fringe.correct(&mut raw, WHITE, 0.99);
        assert!(off(&raw, &plain) < 1e-6);

        let edge = |x: f64, _: f64| if x < 60. { 2.5 } else { 0.2 };
        let (was, mut raw) = (seen([0.; 3], edge), seen([0.; 3], edge));
        fringe.correct(&mut raw, WHITE, 0.99);
        for (i, (a, b)) in was.data.iter().zip(&raw.data).enumerate() {
            let green = PATTERN[i / W % 6 * 6 + i % W % 6] == 1;
            assert!(*b < 0.99 || *a >= 0.99, "nada se quema al corregir");
            assert!(a == b || !(green || *a >= 0.99));
        }
    }
    #[test]
    fn without_separation_nothing_is_touched() {
        let scene = |x: f64, y: f64| 0.3 + 0.2 * (x + y).sin();
        let (was, mut raw) = (seen([0.; 3], scene), seen([0.; 3], scene));
        fringe(1e-6, 1e-6).correct(&mut raw, WHITE, 0.99);
        assert_eq!(was.data, raw.data);
        assert!(Fringe::read(&[0; 200]).is_none());
    }
}
