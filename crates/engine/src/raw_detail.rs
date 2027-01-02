//! El detalle fino del RAF, en lineal y antes de darle color: quita las motas y los flecos de color, y recupera la
//! nitidez que se pierde en la lente y en el sensor, sin subir el ruido.
use crate::raw_look::luma;
use rayon::prelude::*;

type Px = [f32; 3];
/// Cuánto se alejan del verde el rojo y el azul, y la luz que los acompaña.
type Tint = [f32; 3];

/// Luz por debajo de la cual el ruido ya no baja: el del propio sensor.
const FLOOR: f32 = 0.002;
/// Cuánto crece el detalle que destaca sobre el ruido, y qué parte del ruido del sensor llega hasta aquí.
const BOOST: f32 = 1.6;
const LEFT: f32 = 0.16;
/// Cuánto baila el color por el ruido, respecto a la luz.
const SHAKY: f32 = 1.3;
/// El desenfoque que se deshace: el centro y los dos puntos de cada lado.
const SOFT: [f32; 3] = [0.495, 0.229, 0.0235];
const REACH: usize = 2;
/// Filas que calcula de una vez cada núcleo.
const STRIP: usize = 32;

/// Limpia el color y afina la luz. `noise` es el ruido del sensor en la raíz de la luz.
pub(crate) fn refine(px: &mut [Px], w: usize, h: usize, noise: f32) {
    let small = tints(px, w, h, noise * SHAKY);
    let light = sharp(px, w, h, (noise * LEFT).powi(2));
    tinted(px, w, h, &small, |i, _| light[i]);
}
/// Solo limpia el color.
pub(crate) fn clean(px: &mut [Px], w: usize, h: usize, noise: f32) {
    let small = tints(px, w, h, noise * SHAKY);
    tinted(px, w, h, &small, |_, p| luma(p));
}
/// Pone en cada punto el color de `small`, que está a la mitad de tamaño, con la luz que se diga.
fn tinted(
    px: &mut [Px],
    w: usize,
    h: usize,
    small: &[Tint],
    light: impl Fn(usize, Px) -> f32 + Sync,
) {
    let (tw, th) = (w.div_ceil(2), h.div_ceil(2));
    px.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        // Cada punto está a un cuarto de su casilla.
        let rows = pair(y, th);
        for (x, p) in row.iter_mut().enumerate() {
            let cols = pair(x, tw);
            let at = |j: usize, i: usize, c: usize| small[rows[j] * tw + cols[i]][c];
            let [r, b, l] = std::array::from_fn(|c| {
                0.75 * (0.75 * at(0, 0, c) + 0.25 * at(0, 1, c))
                    + 0.25 * (0.75 * at(1, 0, c) + 0.25 * at(1, 1, c))
            });
            // En proporción a la luz del punto: una línea oscura entre claras no se tiñe.
            let light = light(y * w + x, *p).max(0.);
            let k = (light + FLOOR) / (l.max(0.) + FLOOR);
            let (r, b) = (r * k, b * k);
            let g = light - 0.25 * r - 0.25 * b;
            *p = [(g + r).max(0.), g.max(0.), (g + b).max(0.)];
        }
    });
}
/// Las dos casillas más cercanas a un punto, primero la suya.
fn pair(v: usize, n: usize) -> [usize; 2] {
    let own = v / 2;
    let next = if v.is_multiple_of(2) {
        own.saturating_sub(1)
    } else {
        (own + 1).min(n - 1)
    };
    [own, next]
}

/// La luz de cada punto, más nítida donde hay detalle de verdad.
fn sharp(px: &[Px], w: usize, h: usize, noise: f32) -> Vec<f32> {
    let mut out = vec![0.; w * h];
    let strips = out.par_chunks_mut(w * STRIP).enumerate();
    strips.for_each(|(n, strip)| {
        let (top, rows) = (n * STRIP, strip.len() / w);
        // Las filas con las que se cuenta, con las de alrededor; fuera de la foto se repite la del borde.
        let margin = 2 * REACH;
        let all = rows + 2 * margin;
        let source = |j: usize| (top + j).saturating_sub(margin).min(h - 1);
        // En la raíz de la luz, el ruido es igual de grande en lo claro y en lo oscuro.
        let mut root = vec![0f32; w * all];
        for (j, line) in root.chunks_mut(w).enumerate() {
            let from = &px[source(j) * w..(source(j) + 1) * w];
            for (v, p) in line.iter_mut().zip(from) {
                *v = (luma(*p).max(0.) + FLOOR).sqrt();
            }
        }
        let soft = near(&root, w, all, SOFT);
        let fine: Vec<f32> = root.iter().zip(&soft).map(|(a, b)| a - b).collect();
        let square: Vec<f32> = fine.iter().map(|v| v * v).collect();
        let busy = near(&square, w, all, [0.2; 3]);
        let (mut low, mut high) = (vec![0f32; w], vec![0f32; w]);
        for (y, row) in strip.chunks_mut(w).enumerate() {
            let at = (y + margin) * w;
            let line = |j: usize| &root[at + j * w - w..at + j * w];
            let (up, own, down) = (line(0), line(1), line(2));
            for x in 0..w {
                low[x] = up[x].min(own[x]).min(down[x]);
                high[x] = up[x].max(own[x]).max(down[x]);
            }
            for (x, o) in row.iter_mut().enumerate() {
                let i = at + x;
                // 0, solo ruido; 1, solo detalle.
                let sure = (1. - 2. * noise / busy[i].max(1e-12)).max(0.);
                let v = root[i] + fine[i] * BOOST * sure;
                // Sin halos: poco más allá de lo que ya hay alrededor.
                let (a, b) = (x.saturating_sub(1), (x + 1).min(w - 1));
                let low = low[a].min(low[x]).min(low[b]);
                let high = high[a].max(high[x]).max(high[b]);
                let more = (high - low) * 0.25;
                let v = v.max(low - more).min(high + more).max(0.);
                *o = (v * v - FLOOR).max(0.);
            }
        }
    });
    out
}
/// Media con los dos puntos de cada lado, primero a lo ancho y luego a lo alto.
fn near(src: &[f32], w: usize, h: usize, k: [f32; 3]) -> Vec<f32> {
    let mut wide = vec![0f32; src.len()];
    for (to, from) in wide.chunks_mut(w).zip(src.chunks(w)) {
        for (o, v) in to[REACH..].iter_mut().zip(from.windows(2 * REACH + 1)) {
            *o = k[0] * v[2] + k[1] * (v[1] + v[3]) + k[2] * (v[0] + v[4]);
        }
        for x in (0..REACH.min(w)).chain(w.saturating_sub(REACH)..w) {
            let at = |d: usize| from[(x + d).saturating_sub(REACH).min(w - 1)];
            to[x] = k[0] * at(2) + k[1] * (at(1) + at(3)) + k[2] * (at(0) + at(4));
        }
    }
    let mut out = vec![0f32; src.len()];
    for (y, to) in out.chunks_mut(w).enumerate() {
        let line = |d: usize| {
            let j = (y + d).saturating_sub(REACH).min(h - 1);
            &wide[j * w..(j + 1) * w]
        };
        let lines = [line(0), line(1), line(2), line(3), line(4)];
        for (x, o) in to.iter_mut().enumerate() {
            *o = k[0] * lines[2][x]
                + k[1] * (lines[1][x] + lines[3][x])
                + k[2] * (lines[0][x] + lines[4][x]);
        }
    }
    out
}

/// El color, a la mitad de tamaño, alisado con el de los puntos que se le parecen.
fn tints(px: &[Px], w: usize, h: usize, shaky: f32) -> Vec<Tint> {
    let (tw, th) = (w.div_ceil(2), h.div_ceil(2));
    let mut raw = vec![[0.; 3]; tw * th];
    raw.par_chunks_mut(tw).enumerate().for_each(|(y, row)| {
        for (x, o) in row.iter_mut().enumerate() {
            for (j, i) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
                let p = px[(y * 2 + j).min(h - 1) * w + (x * 2 + i).min(w - 1)];
                let own = [p[0] - p[1], p[2] - p[1], luma(p)];
                for c in 0..3 {
                    o[c] += own[c] / 4.;
                }
            }
        }
    });
    // Lo más común de alrededor, para que una mota suelta no cuente.
    let mut soft = around(&raw, tw, th);
    for step in [1, 2, 4, 8, 16] {
        soft = alike(&soft, tw, th, step, shaky);
    }
    soft
}
/// Media de los puntos de alrededor, separados `step`, que tienen el mismo color salvo por el ruido.
fn alike(src: &[Tint], w: usize, h: usize, step: usize, shaky: f32) -> Vec<Tint> {
    let mut out = vec![[0.; 3]; src.len()];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let near = |v: usize, n: usize| [v.saturating_sub(step), v, (v + step).min(n - 1)];
        let ys = near(y, h);
        for (x, o) in row.iter_mut().enumerate() {
            let own = src[y * w + x];
            // Lo que se mueve el color por el ruido: más cuanta más luz, pero menos en proporción.
            let far = 1. / (shaky * shaky * (own[2].max(0.) + FLOOR)).max(1e-12);
            let mut sum = [0f32; 4];
            for y in ys {
                for x in near(x, w) {
                    let v = src[y * w + x];
                    let away = ((v[0] - own[0]).powi(2) + (v[1] - own[1]).powi(2)) * far;
                    let weight = 1. / (1. + away * away);
                    for c in 0..3 {
                        sum[c] += v[c] * weight;
                    }
                    sum[3] += weight;
                }
            }
            *o = [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]];
        }
    });
    out
}
/// El color de en medio de los nueve que rodean a cada punto, con la luz media.
fn around(src: &[Tint], w: usize, h: usize) -> Vec<Tint> {
    let mut out = vec![[0.; 3]; src.len()];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let near = |v: usize, n: usize| [v.saturating_sub(1), v, (v + 1).min(n - 1)];
        let ys = near(y, h);
        for (x, o) in row.iter_mut().enumerate() {
            let xs = near(x, w);
            let all: [Tint; 9] = std::array::from_fn(|i| src[ys[i / 3] * w + xs[i % 3]]);
            let light = all.iter().map(|t| t[2]).sum::<f32>() / 9.;
            // En proporción a la luz de cada uno, para que lo claro no mande sobre lo oscuro.
            let middle = |c: usize| {
                let mut v = all.map(|t| t[c] / (t[2].max(0.) + FLOOR));
                *v.select_nth_unstable_by(4, f32::total_cmp).1 * (light + FLOOR)
            };
            *o = [middle(0), middle(1), light];
        }
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dark_lines_keep_the_color_around_them() {
        // Una tela rojiza con rayas finas mucho más oscuras: la raya es rojiza, no de otro color.
        let (w, h) = (60, 60);
        let light = |x: usize| if x % 6 < 2 { 0.05 } else { 0.5 };
        let cloth = |x: usize| [1.2, 1., 0.8].map(|c| c * light(x));
        let mut px: Vec<Px> = (0..w * h).map(|i| cloth(i % w)).collect();
        refine(&mut px, w, h, 0.003);
        for x in 12..48 {
            let [r, g, b] = px[30 * w + x];
            let (r, b) = (r / g, b / g);
            assert!(
                (r - 1.2).abs() < 0.12 && (b - 0.8).abs() < 0.12,
                "{x} {r} {b}"
            );
        }
    }
    #[test]
    fn edges_get_sharper_and_noise_does_not() {
        let (w, h, noise) = (120, 60, 0.01);
        // A la izquierda, solo ruido del que deja pasar el sensor; a la derecha, rayas blandas.
        let scene = |x: usize, y: usize| {
            let hash = ((x * 7919 + y * 104_729 + x * y * 31) as u32).wrapping_mul(2_654_435_761);
            let grain = ((hash >> 8) as f32 / (1 << 24) as f32 - 0.5) * noise * LEFT * 2.;
            let line = (x as f32 * 1.2).sin() * 0.1;
            let v: f32 = 0.5 + if x < 60 { grain } else { line };
            [v * v - FLOOR; 3]
        };
        let old: Vec<Px> = (0..w * h).map(|i| scene(i % w, i / w)).collect();
        let mut new = old.clone();
        refine(&mut new, w, h, noise);
        let change = |px: &[Px], from: usize| -> f32 {
            (from..from + 40)
                .map(|x| (px[30 * w + x][1] - px[30 * w + x + 1][1]).abs())
                .sum()
        };
        assert!(change(&new, 70) > change(&old, 70) * 1.15);
        assert!(change(&new, 10) < change(&old, 10) * 1.15);
    }
}
