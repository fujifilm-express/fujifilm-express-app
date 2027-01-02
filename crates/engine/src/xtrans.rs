//! Reconstruye los tres colores de cada punto de un sensor X-Trans, que solo mide uno.
//!
//! Cada color sale de los 49 puntos de alrededor, con unos pesos calibrados (`assets/sensor`) que dependen del sitio
//! del punto en la rejilla del sensor, de hacia dónde van las líneas y de cuánto ruido tiene la foto.
use craft_develop::{
    raster::Rgb32f,
    sensor::{Cfa, Method, Normalized, demosaic},
};
use rayon::prelude::*;
use std::{ops::Range, sync::OnceLock};

use crate::maths::smooth;

/// La rejilla: 0 rojo, 1 verde, 2 azul.
const GRID: [[u8; 6]; 6] = [
    [1, 1, 2, 1, 1, 0],
    [2, 0, 1, 0, 2, 1],
    [1, 1, 2, 1, 1, 0],
    [1, 1, 0, 1, 1, 2],
    [0, 2, 1, 2, 0, 1],
    [1, 1, 0, 1, 1, 2],
];
/// Ruidos para los que hay pesos, en la raíz de la luz.
const NOISE: [f32; 4] = [0.0015, 0.005, 0.012, 0.03];
/// Sitios distintos (cada mitad de la rejilla es la otra con el rojo y el azul cambiados), clases y puntos.
const PLACES: usize = 18;
const KINDS: usize = 18;
const REACH: usize = 3;
const SIDE: usize = 2 * REACH + 1;
const POINTS: usize = SIDE * SIDE;
const FLOOR: f32 = 0.002;
/// Filas que calcula de una vez cada núcleo.
const STRIP: usize = 32;
/// Ancho de los trozos en los que se busca lo quemado, y columnas de más que necesita cada uno.
const PART: usize = 192;
const ASIDE: usize = 12;
/// Direcciones en las que se compara cada verde con el de al lado, y lo que se espera que cambie por la distancia.
const WAYS: [(isize, usize, f32); 4] = [(1, 0, 1.), (1, 1, 1.3), (0, 1, 1.), (-1, 1, 1.3)];

/// El ruido del ISO más alto.
const MOST: f32 = 0.025;

/// Una fila de puntos de alrededor. Le sobra uno, que no cuenta: así se suman de ocho en ocho.
type Line = [f32; SIDE + 1];
type Weights = [[Line; SIDE]; 3];

fn root(v: f32) -> f32 {
    let v = v + FLOOR;
    v.signum() * v.abs().sqrt()
}
fn unroot(v: f32) -> f32 {
    v * v.abs() - FLOOR
}

/// Dónde empieza la rejilla en la foto. `None` si el sensor es de otro tipo.
fn start(cfa: &Cfa) -> Option<(usize, usize)> {
    (0..36).map(|i| (i % 6, i / 6)).find(|(ox, oy)| {
        (0..36).all(|i| cfa.color_at(i % 6, i / 6) == GRID[(i / 6 + oy) % 6][(i % 6 + ox) % 6])
    })
}

/// Los pesos para el ruido de una foto, entre los dos calibrados más cercanos.
fn weights(noise: f32) -> Vec<Weights> {
    static ALL: OnceLock<Vec<f32>> = OnceLock::new();
    let all = ALL.get_or_init(|| {
        let bytes = include_bytes!("../../../assets/sensor/xtrans.bin");
        let pairs = bytes.as_chunks::<2>().0.iter();
        pairs
            .map(|b| f32::from(i16::from_le_bytes(*b)) / 16384.)
            .collect()
    });
    let noise = noise.clamp(NOISE[0], NOISE[3]);
    let i = NOISE.partition_point(|n| *n < noise).clamp(1, 3) - 1;
    let t = (noise / NOISE[i]).ln() / (NOISE[i + 1] / NOISE[i]).ln();
    let size = PLACES * KINDS * 3 * POINTS;
    (0..PLACES * KINDS)
        .map(|n| {
            std::array::from_fn(|c| {
                std::array::from_fn(|y| {
                    std::array::from_fn(|x| {
                        let at = i * size + (n * 3 + c) * POINTS + y * SIDE + x;
                        if x < SIDE {
                            all[at] * (1. - t) + all[at + size] * t
                        } else {
                            0.
                        }
                    })
                })
            })
        })
        .collect()
}

/// Lo que hay alrededor de cada punto: cuánto cambia el verde en las cuatro direcciones y cuánta luz tiene.
type Around = [f32; 5];
/// Niveles de luz en los que se mide el ruido: en lo oscuro no es como en lo claro, y cambia mucho más deprisa.
const LEVELS: usize = 11;
/// Los primeros, los de lo oscuro, son cuatro veces más estrechos.
const DARK: usize = 4;

struct Sensor<'a> {
    w: usize,
    h: usize,
    px: &'a [f32],
    /// Para cada fila de la rejilla, 1 donde cada medida existe y 0 donde no.
    there: Vec<[Vec<f32>; 5]>,
    /// Y uno entre las que hay alrededor de cada punto.
    part: Vec<[Vec<f32>; 5]>,
}
impl<'a> Sensor<'a> {
    fn new(px: &'a [f32], w: usize, h: usize, start: (usize, usize)) -> Self {
        let green = |x: isize, y: usize| {
            GRID[(y + start.1) % 6][(x + 6 + start.0 as isize) as usize % 6] == 1
        };
        let pair = |x: isize, y: usize, n: usize| {
            let (dx, dy, _) = WAYS.get(n).copied().unwrap_or((0, 0, 1.));
            green(x % 6, y) && green(x % 6 + dx, y + dy)
        };
        let rows = |of: &dyn Fn(usize, usize, usize) -> f32| -> Vec<[Vec<f32>; 5]> {
            let row = |y| {
                std::array::from_fn(|n| {
                    // Se repite cada seis puntos.
                    let six: [f32; 6] = std::array::from_fn(|x| of(x, y, n));
                    six.into_iter().cycle().take(w).collect()
                })
            };
            (0..6).map(row).collect()
        };
        let there = rows(&|x, y, n| {
            let far = WAYS.get(n).map_or(1., |way| way.2);
            f32::from(u8::from(pair(x as isize, y, n))) / far
        });
        let part = rows(&|x, y, n| {
            let near = (0..POINTS).filter(|i| {
                let x = x % 6 + 6 + i % SIDE - REACH;
                pair(x as isize, y + 6 + i / SIDE - REACH, n)
            });
            1. / near.count().max(1) as f32
        });
        Self {
            w,
            h,
            px,
            there,
            part,
        }
    }
    /// Lo que hay alrededor de cada punto de unas filas.
    fn around(&self, rows: Range<usize>) -> Vec<Around> {
        let (w, h) = (self.w, self.h);
        let first = rows.start.saturating_sub(REACH);
        let last = (rows.end + REACH).min(h);
        let mut out = vec![[0f32; 5]; w * rows.len()];
        let mut lines = vec![0f32; w * (last - first)];
        let (mut sum, mut all) = (vec![0f32; w + 2 * REACH], vec![0f32; w]);
        for n in 0..5 {
            let (dx, dy, _) = WAYS.get(n).copied().unwrap_or((0, 0, 1.));
            for (y, line) in (first..last).zip(lines.chunks_mut(w)) {
                let there = &self.there[y % 6][n];
                let own = &self.px[y * w..(y + 1) * w];
                if n == 4 {
                    for ((l, a), t) in line.iter_mut().zip(own).zip(there) {
                        *l = a * t;
                    }
                    continue;
                }
                line.fill(0.);
                if y + dy >= h {
                    continue;
                }
                let next = &self.px[(y + dy) * w..(y + dy + 1) * w];
                let (from, to) = (usize::from(dx < 0), usize::from(dx > 0));
                let own = own[from..].iter().zip(&there[from..]);
                for ((l, (a, t)), b) in line[from..].iter_mut().zip(own).zip(&next[to..]) {
                    *l = (a - b).abs() * t;
                }
            }
            for (i, y) in rows.clone().enumerate() {
                sum.fill(0.);
                for j in y.saturating_sub(REACH)..(y + REACH + 1).min(h) {
                    let line = &lines[(j - first) * w..(j - first + 1) * w];
                    for (s, l) in sum[REACH..].iter_mut().zip(line) {
                        *s += l;
                    }
                }
                all.copy_from_slice(&sum[..w]);
                for d in 1..SIDE {
                    for (a, s) in all.iter_mut().zip(&sum[d..]) {
                        *a += s;
                    }
                }
                let out = out[i * w..(i + 1) * w].iter_mut();
                for ((o, a), part) in out.zip(&all).zip(&self.part[y % 6][n]) {
                    o[n] = a * part;
                }
            }
        }
        out
    }
    /// El ruido de la foto en cada nivel de luz: lo que cambia el verde en sus zonas más lisas.
    fn noise(&self) -> [f32; LEVELS] {
        let step = (self.h / 90).max(1);
        let calm: Vec<(usize, f32)> = (0..self.h)
            .into_par_iter()
            .step_by(step)
            .flat_map_iter(|y| {
                let seen = self.around(y..y + 1).into_iter().step_by(7);
                seen.map(|a| (level(a[4]), busy(a))).collect::<Vec<_>>()
            })
            .collect();
        let mut found = [None; LEVELS];
        for (n, f) in found.iter_mut().enumerate() {
            let mut own: Vec<f32> = calm.iter().filter(|c| c.0 == n).map(|c| c.1).collect();
            if own.len() >= 300 {
                let low = own.len() / 10;
                *f = Some(*own.select_nth_unstable_by(low, f32::total_cmp).1);
            }
        }
        // Un nivel con pocas zonas lisas no puede tener mucho más ruido que los demás.
        let mut known: Vec<f32> = found.iter().flatten().copied().collect();
        known.sort_unstable_by(f32::total_cmp);
        let usual = known.get(known.len() / 2).copied().unwrap_or(NOISE[1]);
        // Más que esto no es ruido: es una foto sin nada liso.
        let usual = usual.min(MOST);
        found.map(|f| f.unwrap_or(usual).clamp(usual * 0.5, usual * 1.6))
    }
}
/// Cuánto cambia un sitio en todas las direcciones.
fn busy(a: Around) -> f32 {
    (a[0] + a[1] + a[2] + a[3]) / 4.
}
fn level(light: f32) -> usize {
    let wide = light.max(0.) * (LEVELS - DARK + 1) as f32;
    if wide < 1. {
        (wide * DARK as f32) as usize
    } else {
        (wide as usize + DARK - 1).min(LEVELS - 1)
    }
}
/// Cuánto se puede mover lo liso solo por el ruido, y desde cuánto es seguro que hay detalle.
const CALM: f32 = 1.5;
const SURE: f32 = 3.;
/// Parte del ruido que se limpia: del todo, la foto parece de plástico.
const CLEAN: f32 = 0.55;

/// La clase de un punto con detalle: 1 sin dirección clara, y ocho direcciones poco o muy marcadas. La 0 es lo liso.
fn kind(d: Around) -> usize {
    let mut way = 0;
    for i in 1..4 {
        if d[i] < d[way] {
            way = i;
        }
    }
    let high = d[..4].iter().fold(0f32, |a, b| a.max(*b));
    let sure = (high - d[way]) / (high + d[way] + 1e-9);
    let to = way * 2 + usize::from(d[(way + 1) % 4] < d[(way + 3) % 4]);
    match sure {
        v if v > 0.4 => 10 + to,
        v if v > 0.18 => 2 + to,
        _ => 1,
    }
}

/// El color de cada punto del sensor. `None` si no es X-Trans.
pub(crate) fn colors(raw: &Normalized) -> Option<impl Fn(usize, usize) -> usize + Sync + use<>> {
    let start = start(raw.cfa.as_ref().filter(|_| raw.cpp == 1)?)?;
    Some(move |x: usize, y: usize| GRID[(y + start.1) % 6][(x + start.0) % 6] as usize)
}

/// Los tres colores de cada punto, en la misma escala que el sensor, y el ruido de la foto. `white` son los blancos de
/// la cámara y `clip`, el nivel en el que un punto está quemado. `None` si el sensor no es X-Trans.
pub(crate) fn rebuild(raw: &Normalized, white: [f32; 3], clip: f32) -> Option<(Rgb32f, f32)> {
    let start = start(raw.cfa.as_ref().filter(|_| raw.cpp == 1)?)?;
    let (w, h) = (raw.width, raw.height);
    if w < 12 || h < 12 || white.iter().any(|v| !v.is_finite() || *v <= 0.) {
        return None;
    }
    let gains = white.map(|v| v / white[1]);
    let mut px = vec![0f32; w * h];
    px.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        for (x, v) in row.iter_mut().enumerate() {
            let c = GRID[(y + start.1) % 6][(x + start.0) % 6];
            *v = root(raw.data[y * w + x] * gains[c as usize]);
        }
    });
    let sensor = Sensor::new(&px, w, h, start);
    let noise = sensor.noise();
    let usual = noise[level(0.5)];
    // Con poco ruido no se toca nada: un punto suelto puede ser una estrella.
    let force = smooth((usual as f64 - 0.005) / 0.004) as f32;
    let calm = (force > 0.).then(|| steady(&px, w, h, start, &noise, force));
    let px = calm.unwrap_or(px);
    let sensor = Sensor::new(&px, w, h, start);
    let weights = noise.map(|n| weights(n * CLEAN));
    let mut out = Rgb32f::new(w, h);
    let strips = out.data.par_chunks_mut(w * STRIP).enumerate();
    strips.for_each(|(n, strip)| {
        let top = n * STRIP;
        let around = sensor.around(top..top + strip.len() / w);
        // Junto a lo quemado, unos pesos tan anchos mezclarían lo medido con lo que no.
        let burnt = near_burnt(raw, clip, top, strip.len() / w);
        let simple = burnt
            .contains(&true)
            .then(|| simple_near(raw, gains, top, &burnt));
        let mut edge = [[0f32; SIDE + 1]; SIDE];
        for (i, o) in strip.iter_mut().enumerate() {
            let (x, y) = (i % w, top + i / w);
            if let Some(simple) = simple.as_ref().filter(|_| burnt[i]) {
                *o = simple[i];
                continue;
            }
            let inside = x >= REACH && y >= REACH && x + REACH + 1 < w && y + REACH < h;
            if !inside {
                // En el borde, el sensor sigue como en un espejo de seis en seis, para no cambiar de color.
                let back = |v: usize, d: usize, n: usize| {
                    let v = v + d;
                    match v {
                        v if v < REACH => v + 6 - REACH,
                        v if v - REACH >= n => v - REACH - 6,
                        v => v - REACH,
                    }
                };
                for (j, line) in edge.iter_mut().enumerate() {
                    for (i, to) in line[..SIDE].iter_mut().enumerate() {
                        *to = px[back(y, j, h) * w + back(x, i, w)];
                    }
                }
            }
            let near: [&Line; SIDE] = std::array::from_fn(|j| {
                let line = inside.then(|| px[(y + j - REACH) * w + x - REACH..].first_chunk());
                line.flatten().unwrap_or(&edge[j])
            });
            let (gx, gy) = ((x + start.0) % 6, (y + start.1) % 6);
            let n = level(around[i][4]);
            let sets = &weights[n][(gy * 3 + gx % 3) * KINDS..][..KINDS];
            // Entre lo liso y lo que tiene detalle se pasa poco a poco, para no dibujar líneas en el ruido.
            let sure = (busy(around[i]) / noise[n] - CALM) / (SURE - CALM);
            let mut v = if sure <= 0. {
                mix(&near, &sets[0])
            } else {
                let fine = mix(&near, &sets[kind(around[i])]);
                if sure >= 1. {
                    fine
                } else {
                    let flat = mix(&near, &sets[0]);
                    std::array::from_fn(|c| flat[c] + (fine[c] - flat[c]) * sure)
                }
            };
            if gx >= 3 {
                v.swap(0, 2);
            }
            *o = std::array::from_fn(|c| unroot(v[c]) / gains[c]);
        }
    });
    Some((out, usual * white[1].sqrt()))
}
/// Lo visto alrededor de ocho puntos: los dos más claros, los dos más oscuros y la suma.
#[derive(Clone)]
struct Seen {
    high: [[f32; EIGHT]; 2],
    low: [[f32; EIGHT]; 2],
    sum: [f32; EIGHT],
}
const EIGHT: usize = 8;
impl Seen {
    const NONE: Self = Self {
        high: [[f32::MIN; EIGHT]; 2],
        low: [[f32::MAX; EIGHT]; 2],
        sum: [0.; EIGHT],
    };
    fn add(&mut self, v: &[f32; EIGHT]) {
        // Cada cuenta, con los ocho a la vez: juntas en un solo bucle van cinco veces más despacio.
        let less = both(&self.high[0], v, least);
        let more = both(&self.low[0], v, most);
        self.high[1] = both(&self.high[1], &less, most);
        self.low[1] = both(&self.low[1], &more, least);
        self.high[0] = both(&self.high[0], v, most);
        self.low[0] = both(&self.low[0], v, least);
        self.sum = both(&self.sum, v, |a, b| a + b);
    }
}
fn both(a: &[f32; EIGHT], b: &[f32; EIGHT], f: impl Fn(f32, f32) -> f32) -> [f32; EIGHT] {
    std::array::from_fn(|i| f(a[i], b[i]))
}
/// Como `min` y `max`, pero sin mirar si son números: el ordenador los hace de varios en varios.
fn least(a: f32, b: f32) -> f32 {
    if a < b { a } else { b }
}
fn most(a: f32, b: f32) -> f32 {
    if a > b { a } else { b }
}
/// Las medidas sin las que se disparan por el ruido: ninguna se aleja de las de su color que hay alrededor más que la
/// segunda más lejana, salvo lo que se mueve por el ruido. En lo más negro, un punto suelto acababa siendo una mota.
fn steady(
    px: &[f32],
    w: usize,
    h: usize,
    start: (usize, usize),
    noise: &[f32; LEVELS],
    force: f32,
) -> Vec<f32> {
    let color = |x: usize, y: usize| GRID[(y + start.1) % 6][(x + start.0) % 6];
    // Para cada sitio de la rejilla, dónde están los de su color: la fila y la columna, contadas desde `REACH` antes.
    let near: Vec<Vec<(usize, usize)>> = (0..36)
        .map(|i| {
            let (x, y) = (i % 6, i / 6);
            let all = (0..POINTS).map(|p| (p / SIDE, p % SIDE));
            all.filter(|(dy, dx)| {
                (*dy, *dx) != (REACH, REACH)
                    && color(x + 6 + dx - REACH, y + 6 + dy - REACH) == color(x, y)
            })
            .collect()
        })
        .collect();
    let long = w.div_ceil(6);
    let mut out = vec![0f32; px.len()];
    let strips = out.par_chunks_mut(w * STRIP).zip(px.par_chunks(w * STRIP));
    strips.enumerate().for_each(|(n, (strip, own))| {
        strip.copy_from_slice(own);
        let top = n * STRIP;
        let first = top.saturating_sub(REACH);
        let last = (top + strip.len() / w + REACH).min(h);
        // Cada fila, con los de un mismo sitio de la rejilla seguidos: así se miran ocho a la vez.
        let mut sorted = vec![0f32; (last - first) * 6 * long];
        for (to, from) in sorted.chunks_mut(6 * long).zip(px[first * w..].chunks(w)) {
            for (k, six) in from.chunks(6).enumerate() {
                for (place, v) in six.iter().enumerate() {
                    to[place * long + k] = *v;
                }
            }
        }
        let mut seen = vec![Seen::NONE; long.div_ceil(EIGHT)];
        for (j, row) in strip.chunks_mut(w).enumerate() {
            let y = top + j;
            if y < REACH || y + REACH >= h {
                continue;
            }
            for place in 0..6 {
                let near = &near[y % 6 * 6 + place];
                let from = usize::from(place < REACH);
                let to = (w - REACH - place).div_ceil(6);
                seen.fill(Seen::NONE);
                for (dy, dx) in near {
                    // Seis más, para no contar hacia atrás.
                    let at = place + 6 + dx - REACH;
                    let line = (y + dy - REACH - first) * 6 * long + at % 6 * long;
                    let src = &sorted[line + from + at / 6 - 1..line + to + at / 6 - 1];
                    let (eights, rest) = src.as_chunks();
                    for (seen, v) in seen.iter_mut().zip(eights) {
                        seen.add(v);
                    }
                    if let Some(seen) = seen.get_mut(eights.len()).filter(|_| !rest.is_empty()) {
                        let mut v = [0.; EIGHT];
                        v[..rest.len()].copy_from_slice(rest);
                        seen.add(&v);
                    }
                }
                for k in from..to {
                    let (seen, i) = (&seen[(k - from) / EIGHT], (k - from) % EIGHT);
                    let room = noise[level(seen.sum[i] / near.len() as f32)] * 0.5;
                    let o = &mut row[k * 6 + place];
                    let calm = o.min(seen.high[1][i] + room).max(seen.low[1][i] - room);
                    *o += (calm - *o) * force;
                }
            }
        }
    });
    out
}
/// Los tres colores, en la raíz de la luz, con unos pesos.
fn mix(near: &[&Line; SIDE], set: &Weights) -> [f32; 3] {
    set.each_ref().map(|k| {
        let mut sum = [0f32; SIDE + 1];
        for (a, b) in near.iter().zip(k) {
            for i in 0..=SIDE {
                sum[i] += a[i] * b[i];
            }
        }
        let half: [f32; 4] = std::array::from_fn(|i| sum[i] + sum[i + 4]);
        (half[0] + half[2]) + (half[1] + half[3])
    })
}
/// Como `simple`, pero solo en los trozos en los que hay algún punto de `wanted`: lo demás se queda a cero.
fn simple_near(raw: &Normalized, gains: [f32; 3], top: usize, wanted: &[bool]) -> Vec<[f32; 3]> {
    let w = raw.width;
    let mut out = vec![[0.; 3]; wanted.len()];
    let any = |n: usize| {
        let cols = n * PART..((n + 1) * PART).min(w);
        wanted
            .chunks(w)
            .any(|row| row[cols.clone()].contains(&true))
    };
    let parts = w.div_ceil(PART);
    let mut n = 0;
    while n < parts {
        if !any(n) {
            n += 1;
            continue;
        }
        // Los trozos seguidos van juntos.
        let last = (n..parts).find(|n| !any(*n)).unwrap_or(parts);
        let cols = n * PART..(last * PART).min(w);
        let part = simple(raw, gains, (top, wanted.len() / w), cols.clone());
        for (to, from) in out.chunks_mut(w).zip(part.chunks(cols.len())) {
            to[cols.clone()].copy_from_slice(from);
        }
        n = last;
    }
    out
}
/// Un trozo reconstruido solo con los puntos más cercanos de cada color.
fn simple(
    raw: &Normalized,
    gains: [f32; 3],
    (top, rows): (usize, usize),
    cols: Range<usize>,
) -> Vec<[f32; 3]> {
    let (from, to) = (top.saturating_sub(6), (top + rows + 6).min(raw.height));
    let (left, right) = (
        cols.start.saturating_sub(ASIDE),
        (cols.end + ASIDE).min(raw.width),
    );
    let w = right - left;
    let cfa = raw.cfa.as_ref().map(|c| c.shifted(left, from));
    let gain = |x: usize, y: usize| match &cfa {
        Some(c) => gains[c.color_at(x, y) as usize],
        None => 1.,
    };
    let data = (from..to).enumerate().flat_map(|(j, y)| {
        let row = &raw.data[y * raw.width + left..y * raw.width + right];
        row.iter().enumerate().map(move |(i, v)| (i, j, v))
    });
    let part = Normalized {
        width: w,
        height: to - from,
        cpp: 1,
        data: data.map(|(i, j, v)| v * gain(i, j)).collect(),
        cfa: cfa.clone(),
    };
    let img = demosaic(&part, Method::Ahd);
    let rows = img.data[(top - from) * w..].chunks(w).take(rows);
    rows.flat_map(|row| &row[cols.start - left..cols.end - left])
        .map(|p| std::array::from_fn(|c| p[c] / gains[c]))
        .collect()
}
/// Qué puntos de unas filas tienen cerca uno quemado.
fn near_burnt(raw: &Normalized, clip: f32, top: usize, rows: usize) -> Vec<bool> {
    let (w, h) = (raw.width, raw.height);
    let mut out = vec![false; w * rows];
    for j in top.saturating_sub(REACH)..(top + rows + REACH).min(h) {
        for x in 0..w {
            if raw.data[j * w + x] < clip {
                continue;
            }
            for y in j.saturating_sub(REACH).max(top)..(j + REACH + 1).min(top + rows) {
                let line = (y - top) * w;
                out[line + x.saturating_sub(REACH)..line + (x + REACH + 1).min(w)].fill(true);
            }
        }
    }
    out
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    const WHITE: [f32; 3] = [1.9, 1., 1.6];

    /// Lo que mediría el sensor de una escena con esos colores, con los blancos ya puestos.
    pub(crate) fn sensor(
        w: usize,
        h: usize,
        scene: impl Fn(usize, usize) -> [f32; 3],
    ) -> Normalized {
        let pattern: Vec<u8> = GRID.iter().flatten().copied().collect();
        let data = (0..w * h).map(|i| {
            let c = GRID[i / w % 6][i % w % 6] as usize;
            scene(i % w, i / w)[c] / WHITE[c]
        });
        Normalized {
            width: w,
            height: h,
            cpp: 1,
            data: data.collect(),
            cfa: Some(Cfa {
                width: 6,
                height: 6,
                pattern,
                origin_x: 0,
                origin_y: 0,
            }),
        }
    }
    /// Lo que más se aleja un punto de la escena, con los blancos puestos, sin contar un borde.
    fn worst(img: &Rgb32f, edge: usize, scene: impl Fn(usize, usize) -> [f32; 3]) -> f32 {
        let mut worst = 0f32;
        for y in edge..img.height - edge {
            for x in edge..img.width - edge {
                let (p, want) = (img.data[y * img.width + x], scene(x, y));
                for c in 0..3 {
                    worst = worst.max((p[c] * WHITE[c] - want[c]).abs());
                }
            }
        }
        worst
    }

    #[test]
    fn plain_colors_come_back_even_at_the_edges() {
        for color in [[0.4; 3], [0.02; 3], [0.5, 0.3, 0.2], [0.2, 0.3, 0.5]] {
            let raw = sensor(67, 50, |_, _| color);
            let (img, _) = rebuild(&raw, WHITE, 2.).unwrap();
            let away = worst(&img, 0, |_, _| color);
            assert!(away < 0.03, "{color:?} {away}");
        }
    }
    #[test]
    fn fine_lines_stay_sharp_and_grey() {
        // Rayas de cuatro puntos en varias direcciones, como las de una tela.
        for (dx, dy) in [(1., 0.), (0., 1.), (0.7, 0.7), (0.9, -0.4)] {
            let lines = |x: usize, y: usize, strong: f32| {
                let at = (x as f32 * dx + y as f32 * dy) * std::f32::consts::TAU / 4.5;
                // Abajo, un fondo liso, para que haya dónde medir el ruido.
                [0.3 + if y < 96 { strong * at.sin() } else { 0. }; 3]
            };
            let scene = |x, y| lines(x, y, 0.2);
            // Al sensor le llegan algo más flojas: la lente desenfoca medio punto.
            let soft = (-0.5 * (0.5 * std::f32::consts::TAU / 4.5f32).powi(2)).exp();
            let raw = sensor(96, 144, |x, y| lines(x, y, 0.2 * soft));
            let gains = WHITE;
            let (img, _) = rebuild(&raw, WHITE, 2.).unwrap();
            let rough = Rgb32f {
                width: 96,
                height: 144,
                data: simple(&raw, gains, (0, 144), 0..96),
            };
            let error = |img: &Rgb32f| {
                let sum: f32 = (8 * 96..88 * 96)
                    .map(|i| {
                        let want = scene(i % 96, i / 96)[0];
                        (0..3)
                            .map(|c| (img.data[i][c] * WHITE[c] - want).powi(2))
                            .sum::<f32>()
                    })
                    .sum();
                (sum / (80. * 96. * 3.)).sqrt()
            };
            let (new, old) = (error(&img), error(&rough));
            assert!(new < old * 0.7, "{dx} {dy}: {new} frente a {old}");
        }
    }
    #[test]
    fn noise_is_measured_and_goes_down() {
        // Ruido siempre igual, parejo en la raíz de la luz.
        let noisy = |x: usize, y: usize| {
            let hash = (x * 7919 + y * 104_729 + x * y * 31) as u32;
            let v = hash.wrapping_mul(2_654_435_761) >> 8;
            let noise = (v as f32 / (1 << 24) as f32 - 0.5) * 0.035; // 0,01 de desviación
            [unroot(root(0.25) + noise); 3]
        };
        let raw = sensor(240, 240, noisy);
        let (img, noise) = rebuild(&raw, WHITE, 2.).unwrap();
        assert!((0.007..0.013).contains(&noise), "{noise}");
        let spread = |v: Vec<f32>| {
            let mean = v.iter().sum::<f32>() / v.len() as f32;
            (v.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / v.len() as f32).sqrt()
        };
        let before = spread((0..240 * 240).map(|i| noisy(i % 240, i / 240)[1]).collect());
        let after = spread(img.data.iter().map(|p| p[1]).collect());
        assert!(after < before * 0.7, "{after} {before}");
    }
    #[test]
    fn stray_points_go_away_only_in_noisy_photos() {
        let bright = |noise: f32| {
            let scene = |x: usize, y: usize| {
                let hash = (x * 7919 + y * 104_729 + x * y * 31) as u32;
                let v = (hash.wrapping_mul(2_654_435_761) >> 8) as f32 / (1 << 24) as f32 - 0.5;
                let more = if (x, y) == (120, 120) { 0.25 } else { 0. };
                // Una línea fina tiene que quedarse.
                let line = if x == 60 { 0.1 } else { 0. };
                [unroot(0.3 + v * noise * 3.5 + more + line); 3]
            };
            let (img, _) = rebuild(&sensor(240, 240, scene), WHITE, 2.).unwrap();
            let light = |x: usize, y: usize| root(img.data[y * 240 + x][1]) - 0.3;
            let line = (80..160).map(|y| light(60, y)).sum::<f32>() / 80.;
            (light(120, 120), line)
        };
        let (clean, noisy) = (bright(0.001), bright(0.015));
        assert!(clean.0 > 0.08 && noisy.0 < 0.04, "{clean:?} {noisy:?}");
        assert!(noisy.1 > clean.1 * 0.55, "{clean:?} {noisy:?}");
    }
    #[test]
    fn dark_levels_are_narrower() {
        let all: Vec<usize> = (0..=1000).map(|i| level(i as f32 / 1000.)).collect();
        assert!(all.windows(2).all(|l| l[1] == l[0] || l[1] == l[0] + 1));
        assert_eq!((all[0], all[1000], level(0.12)), (0, LEVELS - 1, DARK - 1));
    }
    #[test]
    fn burnt_points_stay_burnt() {
        let scene = |x: usize, _: usize| [if x < 40 { 1.9 } else { 0.2 }; 3];
        let mut raw = sensor(80, 48, scene);
        raw.data.iter_mut().for_each(|v| *v = v.min(1.));
        let (img, _) = rebuild(&raw, WHITE, 0.98).unwrap();
        for x in 0..36 {
            let p = img.data[20 * 80 + x];
            assert!(p.iter().all(|v| *v >= 0.98), "{x} {p:?}");
        }
    }
    #[test]
    fn only_this_kind_of_sensor() {
        let mut raw = sensor(48, 48, |_, _| [0.3; 3]);
        // La rejilla puede empezar en otro sitio.
        let moved = raw.cfa.as_ref().map(|c| c.shifted(2, 5));
        assert!(start(moved.as_ref().unwrap()).is_some());
        raw.cfa = Some(Cfa {
            width: 2,
            height: 2,
            pattern: vec![0, 1, 1, 2],
            origin_x: 0,
            origin_y: 0,
        });
        assert!(rebuild(&raw, WHITE, 0.98).is_none());
    }
}
