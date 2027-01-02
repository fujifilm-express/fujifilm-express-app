//! Lo que el sensor quema en un solo color, arreglado antes de reconstruir la foto.
//!
//! En casi todo lo que se quema (nubes, papel, una camisa) primero llega al tope el verde. Con ese
//! tope, el rojo y el azul de al lado salen mal al reconstruirlos. Los otros dos colores sí se
//! midieron: el que falta se les parece, con la diferencia que hay justo al lado de lo quemado. La
//! idea de arreglarlo aquí y partir de los otros dos es la de darktable; las cuentas son propias.
use craft_develop::sensor::Normalized;
use rayon::prelude::*;

use crate::{maths::smooth, xtrans::colors};

type Px = [f32; 3];
/// El lado de cada casilla en la que se mide esa diferencia. Múltiplo de seis, como la rejilla del sensor.
const CELL: usize = 12;
/// Cuánto pesa lo de más lejos frente a lo de la propia casilla.
const FAR: f32 = 4.;
/// Lo parecidos que son los otros dos colores para fiarse: desde cuánto y del todo. En una luz de color no vale.
const PLAIN: (f32, f32) = (0.5, 0.8);

/// Cuánto es de fiar el color `c` si sale de los otros dos. `light` ya lleva los blancos.
pub(crate) fn sure(light: Px, c: usize, white: Px, clip: f32) -> f32 {
    let (u, v) = ((c + 1) % 3, (c + 2) % 3);
    let alike = light[u].min(light[v]) / light[u].max(light[v]).max(1e-6);
    let alike = smooth(((alike - PLAIN.0) / (PLAIN.1 - PLAIN.0)) as f64) as f32;
    // Uno a punto de quemarse ya no sirve de medida.
    let last = (light[u] / white[u]).max(light[v] / white[v]) / clip;
    alike * smooth((1. - last) as f64 * 8.) as f32
}

/// Sube cada punto quemado hasta la luz que le toca. `false` si no había nada que arreglar.
pub(crate) fn mend(raw: &mut Normalized, white: Px, clip: f32) -> bool {
    let Some(color) = colors(raw) else {
        return false;
    };
    let (w, h) = (raw.width, raw.height);
    if !raw.data.par_iter().any(|v| *v >= clip) {
        return false;
    }
    let px = &raw.data;
    // La luz de cada color alrededor de un punto, con los blancos.
    let around = |x: usize, y: usize| -> Px {
        let (mut sum, mut n) = ([0f32; 3], [0f32; 3]);
        for j in y.saturating_sub(1)..(y + 2).min(h) {
            for i in x.saturating_sub(1)..(x + 2).min(w) {
                let c = color(i, j);
                sum[c] += px[j * w + i].max(0.);
                n[c] += 1.;
            }
        }
        std::array::from_fn(|c| sum[c] / n[c].max(1.) * white[c])
    };
    let (gw, gh) = (w.div_ceil(CELL), h.div_ceil(CELL));
    let spots = |i: usize| {
        let (x0, y0) = (i % gw * CELL, i / gw * CELL);
        (y0..(y0 + CELL).min(h)).flat_map(move |y| (x0..(x0 + CELL).min(w)).map(move |x| (x, y)))
    };
    let burnt: Vec<[bool; 3]> = (0..gw * gh)
        .into_par_iter()
        .map(|i| {
            let mut any = [false; 3];
            spots(i).for_each(|(x, y)| any[color(x, y)] |= px[y * w + x] >= clip);
            any
        })
        .collect();
    let beside = |i: usize| -> [bool; 3] {
        let (x, y) = (i % gw, i / gw);
        let mut any = [false; 3];
        for v in y.saturating_sub(1)..(y + 2).min(gh) {
            for u in x.saturating_sub(1)..(x + 2).min(gw) {
                (0..3).for_each(|c| any[c] |= burnt[v * gw + u][c]);
            }
        }
        any
    };
    // Lo que se aparta cada color de los otros dos en lo que casi se quema.
    let cells: Vec<[[f32; 2]; 3]> = (0..gw * gh)
        .into_par_iter()
        .map(|i| {
            let mut sums = [[0f32; 2]; 3];
            let beside = beside(i);
            if !beside.contains(&true) {
                return sums;
            }
            for (x, y) in spots(i) {
                let (c, v) = (color(x, y), px[y * w + x]);
                let weight = smooth((v / clip) as f64 * 3. - 1.5) as f32;
                if !beside[c] || v >= clip || weight <= 0. {
                    continue;
                }
                let near = around(x, y);
                let other = third(near, c);
                let sure = sure(near, c, white, clip);
                if other > 0. && near[c] < clip * white[c] * 0.97 {
                    sums[c][0] += weight * sure * (near[c] / other).clamp(0.25, 4.).ln();
                    sums[c][1] += weight * sure;
                }
            }
            sums
        })
        .collect();
    let maps: [Vec<f32>; 3] =
        std::array::from_fn(|c| spread(cells.iter().map(|s| s[c]).collect(), gw, gh));
    let mut out = px.clone();
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (x, v) in row.iter_mut().enumerate() {
            if *v < clip {
                continue;
            }
            let c = color(x, y);
            let near = around(x, y);
            let sure = sure(near, c, white, clip);
            if sure > 0. {
                let light = third(near, c) * between(&maps[c], x, y, gw, gh).exp() / white[c];
                *v += (light.max(*v) - *v) * sure;
            }
        }
    });
    raw.data = out;
    true
}
/// La luz a medio camino entre los otros dos colores.
fn third(q: Px, c: usize) -> f32 {
    let v = (q[(c + 1) % 3].cbrt() + q[(c + 2) % 3].cbrt()) / 2.;
    v * v * v
}
/// La media de cada casilla; donde hay poco que medir, la de alrededor, cada vez más lejos.
fn spread(cells: Vec<[f32; 2]>, w: usize, h: usize) -> Vec<f32> {
    let hw = w.div_ceil(2);
    let wide = if w * h == 1 {
        vec![0.]
    } else {
        let mut half = vec![[0f32; 2]; hw * h.div_ceil(2)];
        for (i, c) in cells.iter().enumerate() {
            let to = &mut half[i / w / 2 * hw + i % w / 2];
            (0..2).for_each(|k| to[k] += c[k]);
        }
        spread(half, hw, h.div_ceil(2))
    };
    let own = cells.iter().enumerate();
    own.map(|(i, c)| (c[0] + wide[i / w / 2 * hw + i % w / 2] * FAR) / (c[1] + FAR))
        .collect()
}
/// Lo que toca en un punto, entre las cuatro casillas más cercanas.
fn between(map: &[f32], x: usize, y: usize, w: usize, h: usize) -> f32 {
    let side = |v: usize, n: usize| {
        let v = ((v as f32 + 0.5) / CELL as f32 - 0.5).clamp(0., (n - 1) as f32);
        (v as usize, (v as usize + 1).min(n - 1), v.fract())
    };
    let ((x0, x1, a), (y0, y1, b)) = (side(x, w), side(y, h));
    let row = |y: usize| map[y * w + x0] * (1. - a) + map[y * w + x1] * a;
    row(y0) * (1. - b) + row(y1) * b
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xtrans::tests::sensor;

    const WHITE: Px = [1.9, 1., 1.6];
    const SIDE: usize = 96;

    /// Una mancha clara en el centro, del color que se pida: lo que mide el sensor, ya arreglado, y la escena.
    fn spot(color: Px) -> (Normalized, impl Fn(usize, usize) -> Px) {
        let scene = move |x: usize, y: usize| {
            let (dx, dy) = (x as f32 - 48., y as f32 - 48.);
            let light = 0.3 + 0.95 * (-(dx * dx + dy * dy) / 700.).exp();
            color.map(|v| v * light)
        };
        let mut raw = sensor(SIDE, SIDE, scene);
        raw.data.iter_mut().for_each(|v| *v = v.min(1.));
        assert!(mend(&mut raw, WHITE, 0.98));
        (raw, scene)
    }
    #[test]
    fn a_burnt_green_comes_back_from_the_other_two() {
        for color in [[1.; 3], [1., 0.95, 0.8]] {
            let (raw, scene) = spot(color);
            let of = colors(&raw).unwrap();
            let middle = (48..54).flat_map(|y| (48..54).map(move |x| (x, y)));
            for (x, y) in middle.filter(|(x, y)| of(*x, *y) == 1) {
                let (got, want) = (raw.data[y * SIDE + x], scene(x, y)[1]);
                assert!(want > 1.1 && (got / want - 1.).abs() < 0.06, "{got} {want}");
            }
        }
    }
    #[test]
    fn a_coloured_light_and_what_was_measured_stay() {
        // Una luz verde: los otros dos no dicen nada de ella.
        let (raw, scene) = spot([0.2, 1., 0.9]);
        let of = colors(&raw).unwrap();
        for (i, v) in raw.data.iter().enumerate() {
            let (x, y) = (i % SIDE, i / SIDE);
            let c = of(x, y);
            let want = (scene(x, y)[c] / WHITE[c]).min(1.);
            assert!((v - want).abs() < 1e-5, "{x},{y}: {v} {want}");
        }
    }
    #[test]
    fn nothing_burnt_is_nothing_to_mend() {
        let mut raw = sensor(40, 40, |_, _| [0.5; 3]);
        assert!(!mend(&mut raw, WHITE, 0.98));
    }
}
