//! El color de la cámara: se aprende de la misma foto en RAF y en JPEG, y dice qué color impreso da cada color del sensor.
use crate::maths::smooth;
use rayon::prelude::*;

/// Puntos por eje de la tabla de color y la luz más alta que cubre.
const N: usize = 25;
const TOP: f32 = 8.;
/// El gris medio de la foto ya impresa.
const MIDDLE: f32 = 0.5;

pub(crate) type Px = [f32; 3];
/// Luz de un punto en el color del sensor.
pub(crate) fn luma(p: Px) -> f32 {
    0.25 * p[0] + 0.5 * p[1] + 0.25 * p[2]
}
pub(crate) fn to_linear(v: f32) -> f32 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}
pub(crate) fn to_gamma(v: f32) -> f32 {
    if v <= 0.0031308 {
        v.max(0.) * 12.92
    } else {
        1.055 * v.powf(1. / 2.4) - 0.055
    }
}
/// Sitio de una luz en la tabla, de 0 a N − 1.
fn place(v: f32) -> f32 {
    let full = (64. * TOP + 1.).log2();
    ((v.max(0.) * 64. + 1.).log2() / full).min(1.) * (N - 1) as f32
}
fn unplace(i: f32) -> f32 {
    let full = (64. * TOP + 1.).log2();
    ((i / (N - 1) as f32 * full).exp2() - 1.) / 64.
}
/// Los ocho puntos de la tabla que rodean a un color, con su peso.
fn corners(p: Px) -> [(usize, f32); 8] {
    let at = p.map(place);
    let i = at.map(|v| (v as usize).min(N - 2));
    let f: [f32; 3] = std::array::from_fn(|c| at[c] - i[c] as f32);
    std::array::from_fn(|k| {
        let d = [k >> 2 & 1, k >> 1 & 1, k & 1];
        let mut weight = 1.;
        for c in 0..3 {
            weight *= if d[c] == 1 { f[c] } else { 1. - f[c] };
        }
        let cell = ((i[0] + d[0]) * N + i[1] + d[1]) * N + i[2] + d[2];
        (cell, weight)
    })
}

/// Cómo imprime la cámara: qué color del JPEG da cada color del sensor.
pub struct Look {
    table: Vec<Px>,
    /// Luz del sensor que sale en gris medio.
    pub(crate) middle: f32,
}
/// Un color del sensor, repartido entre las casillas de la tabla que lo rodean, y cómo lo imprime la cámara.
type Seen = ([(usize, f32); 8], Px);
impl Look {
    pub(crate) fn color(&self, p: Px) -> Px {
        let mut out = [0.; 3];
        for (cell, weight) in corners(p) {
            for (o, t) in out.iter_mut().zip(self.table[cell]) {
                *o += t * weight;
            }
        }
        out
    }
    /// Aprende de la misma foto en los dos formatos, ya reducida al mismo tamaño.
    pub(crate) fn learn(raw: &[Px], jpeg: &[Px]) -> Self {
        let curve = Curve::learn(raw, jpeg);
        // Lo visto en la foto, y lo mismo con más y menos luz para los colores que no salen en ella.
        let both = || raw.par_iter().zip(jpeg);
        let mut seen: Vec<Seen> = both().map(|(r, j)| (corners(*r), *j)).collect();
        let real = seen.len();
        seen.par_extend(both().step_by(7).flat_map_iter(|(r, j)| {
            [-3f32, -2., -1., 1., 2., 3., 4.].into_iter().map(|stops| {
                let k = stops.exp2();
                (corners(r.map(|v| v * k)), curve.moved(luma(*r), k, *j))
            })
        }));
        // Se parte de la curva de la foto en los grises y se corrige por vueltas, extendiendo cada corrección a lo de al lado.
        let mut table: Vec<Px> = (0..N * N * N)
            .map(|i| {
                [i / N / N, i / N % N, i % N]
                    .map(|c| curve.at(unplace(c as f32)))
                    .map(to_gamma)
            })
            .collect();
        let spread = raw.len() as f32 * 1e-5;
        // Trozos siempre iguales y sumados en orden: el color no depende de cuántos núcleos haya.
        let size = seen.len().div_ceil(16).max(1);
        for _ in 0..16 {
            let part = |(i, seen): (usize, &[Seen])| {
                let mut sum = vec![[0f32; 4]; N * N * N];
                for (n, (at, want)) in seen.iter().enumerate() {
                    let trust = if i * size + n < real { 1. } else { 0.02 };
                    let mut now = [0.; 3];
                    for (cell, weight) in at {
                        for (v, t) in now.iter_mut().zip(table[*cell]) {
                            *v += t * weight;
                        }
                    }
                    for (cell, weight) in at {
                        let s = &mut sum[*cell];
                        for c in 0..3 {
                            s[c] += weight * trust * (want[c] - now[c]);
                        }
                        s[3] += weight * trust;
                    }
                }
                sum
            };
            let parts: Vec<_> = seen.par_chunks(size).enumerate().map(part).collect();
            let mut sum = vec![[0f32; 4]; N * N * N];
            for part in &parts {
                for (s, v) in sum.iter_mut().zip(part) {
                    for c in 0..4 {
                        s[c] += v[c];
                    }
                }
            }
            let fix = settle(&sum, spread);
            for (t, f) in table.iter_mut().zip(fix) {
                for c in 0..3 {
                    t[c] = (t[c] + 0.8 * f[c]).clamp(0., 1.);
                }
            }
        }
        Self {
            table,
            middle: curve.reaching(to_linear(MIDDLE)),
        }
    }
}
/// Reparte las correcciones por la tabla: manda lo visto y el resto sigue a sus vecinos.
fn settle(sum: &[[f32; 4]], spread: f32) -> Vec<Px> {
    // Por filas y en un solo núcleo: son pocas casillas, y repartirlas costaba más que la cuenta.
    let (mut now, mut next) = (vec![[0f32; 4]; sum.len()], vec![[0f32; 4]; sum.len()]);
    for _ in 0..40 {
        for (row, out) in next.as_chunks_mut::<N>().0.iter_mut().enumerate() {
            let (a, b, start) = (row / N, row % N, row * N);
            let line = |a: usize, b: usize| &now[(a * N + b) * N..][..N];
            let here = line(a, b);
            let across = (line(a.saturating_sub(1), b), line((a + 1).min(N - 1), b));
            let along = (line(a, b.saturating_sub(1)), line(a, (b + 1).min(N - 1)));
            for (i, (o, s)) in out.iter_mut().zip(&sum[start..]).enumerate() {
                let beside = (here[i.saturating_sub(1)], here[(i + 1).min(N - 1)]);
                let all = s[3] + spread;
                // De cuatro en cuatro, aunque el último no se use: así lo hace el procesador de una vez.
                *o = std::array::from_fn(|c| {
                    let near = (across.0[i][c] + across.1[i][c]) / 6.
                        + (along.0[i][c] + along.1[i][c]) / 6.
                        + (beside.0[c] + beside.1[c]) / 6.;
                    (s[c] + spread * near) / all
                });
            }
        }
        std::mem::swap(&mut now, &mut next);
    }
    now.into_iter().map(|[r, g, b, _]| [r, g, b]).collect()
}

/// La curva de la cámara en luz: cuánta sale en el JPEG, en lineal, para la que llega al sensor.
struct Curve {
    /// Por pasos de un cuarto de diafragma desde `FIRST`.
    steps: Vec<f32>,
}
const FIRST: f32 = -14.;
impl Curve {
    fn learn(raw: &[Px], jpeg: &[Px]) -> Self {
        let count = ((TOP.log2() - FIRST) * 4.) as usize + 1;
        let mut found = vec![Vec::new(); count];
        for (r, j) in raw.iter().zip(jpeg) {
            let at = ((luma(*r).max(1e-6).log2() - FIRST) * 4.).round();
            if at >= 0. && (at as usize) < count {
                let out = j.map(to_linear);
                found[at as usize].push(0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2]);
            }
        }
        let enough = (raw.len() / 4000).max(4);
        let known: Vec<(usize, f32)> = found
            .iter_mut()
            .enumerate()
            .filter(|(_, v)| v.len() >= enough)
            .map(|(i, v)| {
                let half = v.len() / 2;
                (i, *v.select_nth_unstable_by(half, f32::total_cmp).1)
            })
            .collect();
        let mut steps = vec![0.; count];
        let (Some(&first), Some(&last)) = (known.first(), known.last()) else {
            return Self {
                steps: (0..count)
                    .map(|i| (FIRST + i as f32 / 4.).exp2().min(1.))
                    .collect(),
            };
        };
        for (i, s) in steps.iter_mut().enumerate() {
            *s = if i <= first.0 {
                first.1 * ((i as f32 - first.0 as f32) / 4.).exp2()
            } else if i >= last.0 {
                // Más allá de lo visto se acerca al blanco sin cortarse.
                let more = ((i - last.0) as f32 / 4.).exp2();
                let left = (1. - last.1).max(0.);
                1. - left * (-(more - 1.) * last.1 / left.max(0.02)).exp()
            } else {
                let n = known.partition_point(|k| k.0 <= i);
                let (a, b) = (known[n - 1], known[n]);
                a.1 + (b.1 - a.1) * (i - a.0) as f32 / (b.0 - a.0) as f32
            };
        }
        for i in 1..count {
            steps[i] = steps[i].max(steps[i - 1]);
        }
        Self { steps }
    }
    fn at(&self, light: f32) -> f32 {
        let at = ((light.max(1e-6).log2() - FIRST) * 4.).clamp(0., self.steps.len() as f32 - 1.001);
        let (i, f) = (at as usize, at.fract());
        self.steps[i] + (self.steps[i + 1] - self.steps[i]) * f
    }
    fn reaching(&self, out: f32) -> f32 {
        let i = self.steps.partition_point(|s| *s < out);
        (FIRST + i.min(self.steps.len() - 1) as f32 / 4.).exp2()
    }
    /// Cómo saldría un color con `k` veces más luz: el mismo tono, que se va al blanco al acercarse a él.
    fn moved(&self, light: f32, k: f32, jpeg: Px) -> Px {
        let (from, to) = (self.at(light).max(1e-5), self.at(light * k));
        let color = jpeg.map(|v| to_linear(v) * to / from);
        let most = color.into_iter().fold(0., f32::max);
        let pale = if most > 1. {
            smooth(((to as f64 - 0.3) / 0.7).clamp(0., 1.)) as f32
        } else {
            0.
        };
        let fit = if most > 1. { 1. / most } else { 1. };
        // Al cortarse, un color vira hacia el amarillo o el cian, como en la película; si solo palidece, acaba en rosa.
        let burnt = |v: f32| 0.4 * v * fit + 0.6 * v.min(1.);
        color.map(|v| to_gamma((burnt(v) * (1. - pale) + pale).min(1.)))
    }
}
