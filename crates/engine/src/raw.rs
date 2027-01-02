//! Revelado del RAF. Lo lee, aprende del JPEG de la cámara cómo es su color y lo imprime con la luz que se pida,
//! en lineal: lo que en el JPEG ya está quemado o empastado aquí todavía tiene detalle.
use crate::{
    burnt,
    develop::{self, Edit, get},
    error::{Error, Result, err},
    fringe::Fringe,
    haze::{self, Haze},
    lens,
    masks::Maps,
    maths::{js_round, smooth},
    mend::mend,
    raw_detail,
    raw_fine::{self, Fine, Noise},
    raw_layers::{self, Layers, Plain},
    rgb::Rgb,
    segment::Map,
    util::lock,
    xtrans,
};
use craft_develop::{
    raster::Rgb32f,
    sensor::{Method, RawDevelopExt, RawImage, clip_mask},
};
use rayon::prelude::*;
use serde_json::Value;
use std::sync::{Arc, Mutex, OnceLock};

/// Lo que se ajusta aquí y no después, sobre los 8 bits.
pub const LIGHT: [&str; 6] = [
    "exposure",
    "highlights",
    "shadows",
    "temperature",
    "tint",
    "dehaze",
];
/// Lado largo con el que hay que leer el RAF para que la foto, ya recortada, llegue a `max`.
pub fn side(e: &Edit, max: usize) -> usize {
    let part = e.get("crop").map_or(1., |c| {
        let n = |k: &str| c[k].as_f64().unwrap_or(1.);
        n("w").min(n("h")).clamp(0.05, 1.)
    });
    let bent = ["angle", "vertical", "horizontal"]
        .iter()
        .any(|k| e.contains_key(*k));
    let need = max as f64 / part * if bent { 1.6 } else { 1. };
    [1040, 2400]
        .into_iter()
        .find(|s| need <= *s as f64)
        .unwrap_or(usize::MAX)
}
/// Desde dónde se da por quemado un punto del sensor. El azul se queda un poco antes que los demás.
const CLIP: f32 = 0.98;
/// Lado largo con el que se aprende el color y se mira la luz de cada zona.
const SMALL: usize = 520;
/// Lado largo que basta para ver la foto entera en la pantalla. El mismo que `WHOLE` en `ui/retouch-view.js`.
const WHOLE: usize = 1500;
/// Puntos por eje de la tabla de color y la luz más alta que cubre.
const N: usize = 25;
const TOP: f32 = 8.;
/// El gris medio de la foto ya impresa.
const MIDDLE: f32 = 0.5;

type Px = [f32; 3];

/// Imagen lineal, con los blancos de la cámara.
struct Linear {
    w: usize,
    h: usize,
    px: Vec<Px>,
}
impl Linear {
    /// Reduce promediando la luz.
    fn reduced(&self, w: usize, h: usize) -> Self {
        let (w, h) = (w.min(self.w).max(1), h.min(self.h).max(1));
        let (sx, sy) = (self.w as f32 / w as f32, self.h as f32 / h as f32);
        let mut px = vec![[0.; 3]; w * h];
        px.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
            let (y0, y1) = (y as f32 * sy, (y + 1) as f32 * sy);
            let mut sum = vec![[0f32; 4]; w];
            for j in y0 as usize..(y1.ceil() as usize).min(self.h) {
                let wy = (y1.min(j as f32 + 1.) - y0.max(j as f32)).max(0.);
                for (x, s) in sum.iter_mut().enumerate() {
                    let (x0, x1) = (x as f32 * sx, (x + 1) as f32 * sx);
                    for i in x0 as usize..(x1.ceil() as usize).min(self.w) {
                        let k = wy * (x1.min(i as f32 + 1.) - x0.max(i as f32)).max(0.);
                        let p = self.px[j * self.w + i];
                        for c in 0..3 {
                            s[c] += p[c] * k;
                        }
                        s[3] += k;
                    }
                }
            }
            for (p, s) in row.iter_mut().zip(sum) {
                *p = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
            }
        });
        Self { w, h, px }
    }
    /// Sin su bruma.
    fn without(&self, haze: (&Haze, f64)) -> Self {
        let (w, h) = (self.w, self.h);
        let px = self.px.par_iter().enumerate();
        let px = px.map(|(i, p)| clear(haze, *p, (i % w, w), (i / w, h)));
        Self {
            w,
            h,
            px: px.collect(),
        }
    }
    /// La gira como dice la orientación de la foto.
    fn oriented(self, o: u8) -> Self {
        if !(2..=8).contains(&o) {
            return self;
        }
        let (w, h) = (self.w, self.h);
        let (nw, nh) = if o >= 5 { (h, w) } else { (w, h) };
        let mut px = vec![[0.; 3]; w * h];
        px.par_chunks_mut(nw).enumerate().for_each(|(y, row)| {
            for (x, p) in row.iter_mut().enumerate() {
                let (i, j) = match o {
                    2 => (w - 1 - x, y),
                    3 => (w - 1 - x, h - 1 - y),
                    4 => (x, h - 1 - y),
                    5 => (y, x),
                    6 => (y, h - 1 - x),
                    7 => (w - 1 - y, h - 1 - x),
                    _ => (w - 1 - y, x),
                };
                *p = self.px[j * w + i];
            }
        });
        Self { w: nw, h: nh, px }
    }
    fn within(&self, side: usize) -> Self {
        let k = (side as f64 / self.w.max(self.h) as f64).min(1.);
        let fit = |n: usize| js_round(n as f64 * k) as usize;
        self.reduced(fit(self.w), fit(self.h))
    }
}

/// Luz de un punto en el color del sensor.
/// La luz del sensor, más o menos como se ve: la bruma se mide así.
fn seen(v: f32) -> f64 {
    f64::from(v.max(0.)).sqrt()
}
/// Un punto sin su bruma. `x` e `y`, con el tamaño de la foto.
fn clear((haze, part): (&Haze, f64), p: Px, (x, w): (usize, usize), (y, h): (usize, usize)) -> Px {
    let at = |v: usize, n: usize| (v as f64 + 0.5) / n as f64;
    haze.clear(at(x, w), at(y, h), p.map(seen), part)
        .map(|v| (v.max(0.) * v.max(0.)) as f32)
}
pub(crate) fn luma(p: Px) -> f32 {
    0.25 * p[0] + 0.5 * p[1] + 0.25 * p[2]
}
fn to_linear(v: f32) -> f32 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}
fn to_gamma(v: f32) -> f32 {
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
    middle: f32,
}
/// Un color del sensor, repartido entre las casillas de la tabla que lo rodean, y cómo lo imprime la cámara.
type Seen = ([(usize, f32); 8], Px);
impl Look {
    fn color(&self, p: Px) -> Px {
        let mut out = [0.; 3];
        for (cell, weight) in corners(p) {
            for (o, t) in out.iter_mut().zip(self.table[cell]) {
                *o += t * weight;
            }
        }
        out
    }
    /// Aprende de la misma foto en los dos formatos, ya reducida al mismo tamaño.
    fn learn(raw: &[Px], jpeg: &[Px]) -> Self {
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

/// Los colores del sensor a tamaño completo, con la corrección de la lente, y si se saben, dónde llega lo quemado y el
/// ruido de la foto.
fn develop(
    raw: &RawImage,
    white: Px,
    fringe: Option<&Fringe>,
) -> craft_raw::Result<(Rgb32f, Option<f32>)> {
    let mut sensor = raw.normalized()?;
    if let Some(fringe) = fringe {
        fringe.correct(&mut sensor, white, CLIP);
    }
    let mended = mend(&mut sensor, white, CLIP);
    let Some((img, noise)) = xtrans::rebuild(&sensor, white, CLIP) else {
        drop(sensor);
        let (mut img, mask) = raw.develop_balanced_masked(Method::Ahd, white, CLIP)?;
        burnt::rebuild(&mut img, white, CLIP, mask.as_deref(), false);
        return Ok((img, None));
    };
    let mask = if raw.opcodes.list3.is_empty() {
        let crop = raw.develop_crop(sensor.width, sensor.height);
        clip_mask(&sensor, crop, Method::Ahd, CLIP)
    } else {
        None
    };
    drop(sensor);
    let mut img = raw.finish_demosaiced(img);
    burnt::rebuild(&mut img, white, CLIP, mask.as_deref(), mended);
    Ok((img, Some(noise)))
}

/// El RAF ya leído, a un tamaño.
pub struct Negative {
    img: Linear,
    small: Linear,
    /// Cuánto se ha reducido respecto a la entera.
    scale: f32,
    /// Su bruma, si tiene. Como el ruido, se mide una vez y solo si hace falta.
    haze: OnceLock<Option<Haze>>,
    /// El ruido que tiene.
    noise: OnceLock<Noise>,
    /// La última con otra nitidez u otro ruido: al mover la luz no cambia.
    fine: Mutex<Option<(Fine, Arc<Linear>)>>,
    /// La última sin la luz de las capas y su retoque: al mover una capa no cambia.
    plain: Mutex<Option<(Edit, Arc<Plain>)>>,
    /// La misma a tamaño de pantalla: sin ampliar, moverla cuesta menos de la mitad.
    whole: OnceLock<Box<Negative>>,
}
impl Negative {
    /// Lee un RAF. Con `side` basta con ese lado largo, que es más rápido si es pequeño.
    pub fn read(raf: &[u8], side: usize) -> Result<Self> {
        let bad = |_| Error::new("No puedo revelar el RAF de esta foto");
        let mut raw = craft_raw::decode(raf).map_err(bad)?;
        lens::correct(raf, &mut raw);
        let white = raw.wb_multipliers.unwrap_or([1.; 3]);
        let quick = if side <= 1040 {
            raw.develop_binned_masked(6, CLIP)
                .ok()
                .flatten()
                .map(|(mut img, mask)| {
                    burnt::rebuild(&mut img, white, CLIP, Some(&mask), false);
                    img
                })
        } else {
            None
        };
        let full = quick.is_none();
        let (mut dev, noise) = match quick {
            Some(img) => (img, None),
            None => develop(&raw, white, Fringe::of(raf, &raw).as_ref()).map_err(bad)?,
        };
        let whole = raw.width.max(raw.height);
        drop(raw);
        dev.data.par_iter_mut().for_each(|p| {
            for c in 0..3 {
                p[c] = (p[c] * white[c]).max(0.);
            }
        });
        let mut img = Linear {
            w: dev.width,
            h: dev.height,
            px: dev.data,
        };
        if full {
            let noise = noise.unwrap_or(0.005);
            if img.w.max(img.h) > side {
                // Al reducirla ya se ve nítida y con menos ruido: solo hay que limpiar el color.
                img = img.within(side);
                raw_detail::clean(&mut img.px, img.w, img.h, noise * 0.6);
            } else {
                raw_detail::refine(&mut img.px, img.w, img.h, noise);
            }
        }
        let mut out = Self::new(img, side);
        out.scale = (out.img.w.max(out.img.h) as f32 / whole as f32).min(1.);
        Ok(out)
    }
    fn new(img: Linear, side: usize) -> Self {
        let small = img.within(SMALL);
        let img = if img.w.max(img.h) <= side {
            img
        } else {
            img.within(side)
        };
        Self {
            img,
            small,
            scale: 1.,
            noise: OnceLock::new(),
            haze: OnceLock::new(),
            fine: Mutex::default(),
            plain: Mutex::default(),
            whole: OnceLock::new(),
        }
    }
    /// La que basta para ver la foto entera, sin ampliar.
    pub(crate) fn whole(&self) -> &Self {
        let long = self.img.w.max(self.img.h);
        if long <= WHOLE {
            return self;
        }
        self.whole.get_or_init(|| {
            let mut out = Self::new(self.img.within(WHOLE), WHOLE);
            out.small = self.small.within(SMALL);
            out.scale = self.scale * WHOLE as f32 / long as f32;
            Box::new(out)
        })
    }
    /// Aprende el color de la foto de su JPEG.
    pub fn look(&self, jpeg: &Rgb) -> Result<Look> {
        let (w, h) = (self.small.w, self.small.h);
        let shape = |w: usize, h: usize| w as f64 / h as f64;
        if (shape(jpeg.w, jpeg.h) / shape(self.img.w, self.img.h) - 1.).abs() > 0.01 {
            return err(
                "El JPEG de esta foto tiene otro encuadre que su RAF, y de él sale el color",
            );
        }
        let light: [f32; 256] = std::array::from_fn(|v| to_linear(v as f32 / 255.));
        let out = Linear {
            w: jpeg.w,
            h: jpeg.h,
            px: jpeg
                .px
                .as_chunks::<3>()
                .0
                .par_iter()
                .map(|p| p.map(|v| light[usize::from(v)]))
                .collect(),
        }
        .reduced(w, h);
        let out: Vec<Px> = out.px.iter().map(|p| p.map(to_gamma)).collect();
        Ok(Look::learn(&self.small.px, &out))
    }
    /// La pone derecha. Las capas se sitúan sobre la foto ya girada.
    pub fn oriented(self, o: u8) -> Self {
        Self {
            img: self.img.oriented(o),
            small: self.small.oriented(o),
            scale: self.scale,
            noise: OnceLock::new(),
            haze: OnceLock::new(),
            fine: Mutex::default(),
            plain: Mutex::default(),
            whole: OnceLock::new(),
        }
    }
    /// La foto con la luz y los blancos del retoque, sin sus capas.
    pub fn print(&self, look: &Look, e: &Edit) -> Rgb {
        self.expose(look, e, &Layers::default(), false)
    }
    /// Lo mismo con la luz de las capas de `lit`, y a qué tonos afecta cada una que los elige.
    pub(crate) fn print_layers(
        &self,
        look: &Look,
        e: &Edit,
        lit: &[(usize, Value)],
        maps: &Maps,
    ) -> Result<(Rgb, Vec<(usize, Map)>)> {
        let plain = || {
            let mut own = e.clone();
            own.retain(|k, _| develop::is_tone(k));
            let mut last = lock(&self.plain);
            if let Some((_, plain)) = last.as_ref().filter(|p| p.0 == own) {
                return Ok(plain.clone());
            }
            let mut img = self.expose(look, e, &Layers::default(), false);
            let long = img.w.max(img.h);
            img.tone(&raw_layers::after(&own, &[]), long);
            let plain = Arc::new(Plain::new(img)?);
            *last = Some((own, plain.clone()));
            Ok(plain)
        };
        let (layers, tones) = Layers::new(lit, maps, (self.img.w, self.img.h), plain)?;
        Ok((self.expose(look, e, &layers, Layers::zoned(lit)), tones))
    }
    /// La foto con otra nitidez y otro ruido. Guarda la última.
    fn refined(&self, fine: Fine) -> Arc<Linear> {
        let mut last = lock(&self.fine);
        if let Some((_, img)) = last.as_ref().filter(|l| l.0 == fine) {
            return img.clone();
        }
        let Linear { w, h, px } = &self.img;
        let noise = self
            .noise
            .get_or_init(|| raw_fine::noise(px, *w, *h, self.scale));
        let img = Arc::new(Linear {
            w: *w,
            h: *h,
            px: fine.apply(px, *w, *h, self.scale, noise),
        });
        *last = Some((fine, img.clone()));
        img
    }
    /// La bruma de la foto, si la tiene.
    fn haze(&self) -> Option<&Haze> {
        let haze = self.haze.get_or_init(|| {
            let small = self.small.within(haze::SIDE);
            let cells: Vec<_> = small.px.iter().map(|p| p.map(seen)).collect();
            Haze::new(&cells, small.w, small.h)
        });
        haze.as_ref()
    }
    fn expose(&self, look: &Look, e: &Edit, layers: &Layers, zoned: bool) -> Rgb {
        let gains = gains(e);
        let part = haze::part(e);
        let haze = (part > 0. || layers.clears())
            .then(|| self.haze())
            .flatten();
        let whole = haze.filter(|_| part > 0.).map(|haze| (haze, part));
        let small = whole.map(|haze| self.small.without(haze));
        let light = Zone::new(small.as_ref().unwrap_or(&self.small), look, e, zoned);
        let fine = Fine::new(e).map(|f| self.refined(f));
        let img = fine.as_deref().unwrap_or(&self.img);
        let (w, h) = (img.w, img.h);
        Rgb::build(w, h, |x, y| {
            let p = img.px[y * w + x];
            let mut p = whole.map_or(p, |haze| clear(haze, p, (x, w), (y, h)));
            if let Some(haze) = haze {
                for part in layers.hazes(x, y) {
                    p = clear((haze, part), p, (x, w), (y, h));
                }
            }
            let p: Px = std::array::from_fn(|c| p[c] * gains[c]);
            let zone = light.at((x as f32 + 0.5) / w as f32, (y as f32 + 0.5) / h as f32, p);
            let change = Zone::change(zone, light.high, light.low);
            let k = if layers.is_empty() {
                [change.exp2(); 3]
            } else {
                layers.at(x, y, zone, change).map(|v| (v + change).exp2())
            };
            look.color(std::array::from_fn(|c| p[c] * k[c]))
                .map(|v| (v * 255. + 0.5) as u8)
        })
    }
}
/// Exposición, temperatura y matiz, como multiplicadores del sensor. La fuerza es la misma que sobre el JPEG.
pub(crate) fn gains(e: &Edit) -> Px {
    let (t, n) = (get(e, "temperature") / 100., get(e, "tint") / 100.);
    let g = [0.22 * t, -0.25 * n, -0.22 * t].map(|v| v.exp2() as f32);
    let k = get(e, "exposure").exp2() as f32 / luma(g);
    g.map(|v| v * k)
}

/// Altas luces y sombras. Miran la luz de alrededor, no la de cada punto, para no perder el detalle.
pub(crate) struct Zone {
    w: usize,
    h: usize,
    /// Recta que da la luz de la zona desde la de cada punto, en diafragmas.
    fit: Vec<[f32; 2]>,
    high: f32,
    low: f32,
    middle: f32,
}
impl Zone {
    /// `always`: la luz de alrededor hace falta aunque la foto entera no la use.
    fn new(small: &Linear, look: &Look, e: &Edit, always: bool) -> Self {
        let (high, low) = (get(e, "highlights") / 100., get(e, "shadows") / 100.);
        let gains = gains(e);
        let (w, h) = (small.w, small.h);
        let fit = if high == 0. && low == 0. && !always {
            Vec::new()
        } else {
            let light: Vec<f32> = small
                .px
                .iter()
                .map(|p| stops(luma(std::array::from_fn(|c| p[c] * gains[c]))))
                .collect();
            let r = (w.max(h) / 26).max(1);
            let mean = spread(&light, w, h, r);
            let square: Vec<f32> = light.iter().map(|v| v * v).collect();
            let square = spread(&square, w, h, r);
            let lines = mean.iter().zip(&square).map(|(m, s)| {
                let varied = (s - m * m).max(0.);
                let a = varied / (varied + 0.5);
                (a, m * (1. - a))
            });
            let (a, b): (Vec<f32>, Vec<f32>) = lines.unzip();
            let (a, b) = (spread(&a, w, h, r), spread(&b, w, h, r));
            a.into_iter().zip(b).map(|(a, b)| [a, b]).collect()
        };
        Self {
            w,
            h,
            fit,
            high: high as f32,
            low: low as f32,
            middle: stops(look.middle),
        }
    }
    /// La luz de la zona de un punto: diafragmas desde el gris medio.
    fn at(&self, x: f32, y: f32, p: Px) -> f32 {
        if self.fit.is_empty() {
            return 0.;
        }
        let side = |v: f32, n: usize| {
            let v = (v * n as f32 - 0.5).clamp(0., (n - 1) as f32);
            let i = (v as usize).min(n.saturating_sub(2));
            (i, v - i as f32, (i + 1).min(n - 1))
        };
        let ((i, fx, i2), (j, fy, j2)) = (side(x, self.w), side(y, self.h));
        let mix = |c: usize| {
            let row = |j: usize| {
                let at = |i: usize| self.fit[j * self.w + i][c];
                at(i) + (at(i2) - at(i)) * fx
            };
            row(j) + (row(j2) - row(j)) * fy
        };
        mix(0) * stops(luma(p)) + mix(1) - self.middle
    }
    /// Diafragmas que cambia una zona según lo lejos que está del gris medio. Nunca invierte dos tonos.
    pub(crate) fn change(zone: f32, high: f32, low: f32) -> f32 {
        if high == 0. && low == 0. {
            return 0.;
        }
        let knee = |v: f32| (1. + (v * 2.).exp()).ln() / 2.;
        let up = high * if high > 0. { 0.5 } else { 0.8 };
        let down = low * if low > 0. { 0.75 } else { 0.5 };
        up * knee((zone + 0.1).min(20.)) + down * knee((-zone - 0.2).min(20.)).min(4.)
    }
}
fn stops(light: f32) -> f32 {
    light.max(1. / 8192.).log2()
}
/// Media de un cuadrado alrededor de cada punto.
fn spread(src: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    let line = |get: &dyn Fn(usize) -> f32, n: usize, put: &mut dyn FnMut(usize, f32)| {
        let mut sum = 0f64;
        for i in 0..r.min(n) {
            sum += get(i) as f64;
        }
        for i in 0..n {
            if i + r < n {
                sum += get(i + r) as f64;
            }
            if i > r {
                sum -= get(i - r - 1) as f64;
            }
            let count = (i + r).min(n - 1) + 1 - i.saturating_sub(r);
            put(i, (sum / count as f64) as f32);
        }
    };
    let (mut mid, mut out) = (vec![0.; src.len()], vec![0.; src.len()]);
    for y in 0..h {
        line(&|x| src[y * w + x], w, &mut |x, v| mid[y * w + x] = v);
    }
    for x in 0..w {
        line(&|y| mid[y * w + x], h, &mut |y, v| out[y * w + x] = v);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Una escena con grises y colores de muy oscuros a muy claros, y cómo la imprimiría una cámara inventada.
    fn scene() -> (Linear, Rgb) {
        let (w, h) = (360, 240);
        let px: Vec<Px> = (0..w * h)
            .map(|i| {
                let (x, y) = ((i % w) as f32 / w as f32, i / w / 40);
                let light = (x * 10. - 9.).exp2();
                let tint = [
                    [1., 1., 1.],
                    [1., 0.6, 0.3],
                    [0.5, 0.8, 1.],
                    [0.6, 1., 0.5],
                    [1., 0.9, 0.7],
                    [0.8, 0.8, 1.],
                ][y];
                tint.map(|t| t * light)
            })
            .collect();
        let jpeg = Rgb::build(w, h, |x, y| {
            px[y * w + x].map(|v| (to_gamma(1. - (-v * 2.).exp()) * 255. + 0.5) as u8)
        });
        (Linear { w, h, px }, jpeg)
    }
    fn edit(v: serde_json::Value) -> Edit {
        v.as_object().unwrap().clone()
    }
    /// La media de una zona, de 0 a 1 del ancho, en la fila de un color.
    fn mean(img: &Rgb, row: usize, from: f64, to: f64) -> [f64; 3] {
        let (a, b) = ((img.w as f64 * from) as usize, (img.w as f64 * to) as usize);
        let y = row * 40 + 20;
        std::array::from_fn(|c| {
            (a..b).map(|x| f64::from(img.at(x, y)[c])).sum::<f64>() / (b - a) as f64
        })
    }

    #[test]
    fn without_an_edit_it_looks_like_the_camera_jpeg() {
        let (img, jpeg) = scene();
        let n = Negative::new(img, 200);
        let out = n.print(&n.look(&jpeg).unwrap(), &Edit::new());
        let want = jpeg.resized(out.w, out.h).unwrap();
        let away: u64 = out
            .px
            .iter()
            .zip(&want.px)
            .map(|(a, b)| u64::from(a.abs_diff(*b)))
            .sum();
        let away = away as f64 / out.px.len() as f64;
        assert!(away < 3., "{away}");
    }
    #[test]
    fn light_recovers_detail_and_greys_stay_grey() {
        let (img, jpeg) = scene();
        let n = Negative::new(img, 9999);
        let look = n.look(&jpeg).unwrap();
        let print = |e| n.print(&look, &edit(e));
        let plain = print(json!({}));
        for e in [
            json!({ "exposure": 2 }),
            json!({ "exposure": -2 }),
            json!({ "highlights": -100, "shadows": 100 }),
        ] {
            let out = print(e.clone());
            for at in [0.2, 0.5, 0.8, 0.95] {
                let [r, g, b] = mean(&out, 0, at, at + 0.04);
                assert!((r - g).abs() < 6. && (b - g).abs() < 6., "{e} {r} {g} {b}");
            }
            // Más luz en el sensor nunca sale más oscura.
            let steps: Vec<f64> = (0..20)
                .map(|i| mean(&out, 0, f64::from(i) / 20., f64::from(i + 1) / 20.)[1])
                .collect();
            assert!(steps.windows(2).all(|s| s[1] > s[0] - 1.5), "{e} {steps:?}");
        }
        let bright = |img: &Rgb| mean(img, 0, 0.9, 0.95)[1];
        let dark = |img: &Rgb| mean(img, 0, 0.3, 0.35)[1];
        let out = print(json!({ "highlights": -100, "shadows": 100 }));
        assert!(bright(&out) < bright(&plain) - 10.);
        assert!(dark(&out) > dark(&plain) + 10.);
        let warm = mean(&print(json!({ "temperature": 60 })), 0, 0.5, 0.6);
        assert!(warm[0] > warm[2] + 8., "{warm:?}");
    }
    #[test]
    fn a_layer_works_on_the_sensor_like_the_whole_photo() {
        let (img, jpeg) = scene();
        let n = Negative::new(img, 9999);
        let look = n.look(&jpeg).unwrap();
        let layers = |masks| {
            let lit = raw_layers::lit(&edit(json!({ "masks": masks })));
            n.print_layers(&look, &Edit::new(), &lit, &Maps::new())
                .unwrap()
        };
        // Una capa que lo cubre todo da lo mismo que el ajuste de la foto entera.
        for tone in [
            json!({ "exposure": -1.5, "temperature": 40, "tint": 20 }),
            json!({ "highlights": -80, "shadows": 60 }),
        ] {
            let (out, tones) = layers(json!([{ "type": "tones", "tone": tone }]));
            let want = n.print(&look, &edit(tone));
            let most = out.px.iter().zip(&want.px).map(|(a, b)| a.abs_diff(*b));
            assert!(most.max() <= Some(1) && tones.is_empty());
        }
        // Solo las luces: lo oscuro no se mueve, lo claro recupera detalle, y se recuerda a qué tonos afectaba.
        let plain = n.print(&look, &Edit::new());
        let (out, tones) = layers(
            json!([{ "type": "tones" }, { "type": "tones", "range": "lights", "tone": { "exposure": -2 } }]),
        );
        let change = |from, to| mean(&plain, 0, from, to)[1] - mean(&out, 0, from, to)[1];
        assert!(change(0.2, 0.3) < 1.);
        assert!(change(0.93, 0.97) > 40.);
        let [(1, map)] = &tones[..] else {
            panic!("{}", tones.len())
        };
        let at = |x: f64| map.v[20 * map.w + (x * map.w as f64) as usize];
        assert!(at(0.2) < 10 && at(0.95) > 240);
    }
    #[test]
    fn what_is_left_for_later_keeps_the_tones_of_each_layer() {
        let e = edit(
            json!({ "raw": true, "exposure": 1, "sharpen": 40, "contrast": 5, "masks": [
            { "type": "tones", "range": "lights", "tone": { "exposure": -1, "sharpen": 9, "contrast": 9 } },
            { "type": "tones", "range": "darks", "tone": { "contrast": 9 } },
        ] }),
        );
        let map = Map {
            w: 1,
            h: 1,
            v: vec![9],
        };
        let out = raw_layers::after(&e, &[(0, map)]);
        assert!(!out.contains_key("exposure") && !out.contains_key("sharpen"));
        let (a, b) = (&out["masks"][0], &out["masks"][1]);
        assert_eq!(a["tone"], json!({ "sharpen": 9, "contrast": 9 }));
        assert!(a["range"].is_null() && b["range"] == "darks");
        assert_eq!(a["zones"][0]["what"], "tones-0");
    }
    #[test]
    fn an_upright_photo_is_turned_like_its_jpeg() {
        let px: Vec<Px> = (0..6).map(|i| [i as f32; 3]).collect();
        let plain = Rgb::build(3, 2, |x, y| [(y * 3 + x) as u8; 3]);
        for o in 1..=8 {
            let got = Linear {
                w: 3,
                h: 2,
                px: px.clone(),
            }
            .oriented(o);
            let want = Rgb {
                px: plain.px.clone(),
                ..plain
            }
            .oriented(o);
            assert_eq!((got.w, got.h), (want.w, want.h));
            assert!(
                got.px
                    .iter()
                    .zip(want.px.as_chunks::<3>().0)
                    .all(|(a, b)| a[0] as u8 == b[0]),
                "{o}"
            );
        }
    }
    #[test]
    fn another_framing_is_not_used() {
        let (img, jpeg) = scene();
        let n = Negative::new(img, 200);
        assert!(n.look(&jpeg.cropped((0, 0, 240, 240))).is_err());
    }
    #[test]
    fn reads_only_what_the_photo_needs() {
        assert_eq!(side(&Edit::new(), 480), 1040);
        assert_eq!(side(&Edit::new(), 2400), 2400);
        assert_eq!(side(&Edit::new(), usize::MAX), usize::MAX);
        let crop = edit(json!({ "crop": { "x": 0, "y": 0, "w": 0.5, "h": 0.4 } }));
        assert_eq!([side(&crop, 480), side(&crop, 2400)], [2400, usize::MAX]);
    }
    #[test]
    fn a_damaged_raf_is_told() {
        assert!(Negative::read(b"FUJIFILMCCD-RAW roto", 480).is_err());
    }
}
