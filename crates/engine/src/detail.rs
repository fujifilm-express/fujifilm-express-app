//! Detalle (claridad, nitidez y ruido), sombras, altas luces y efectos (viñeta y grano): mismas cuentas que `ui/detail.js`, que dibuja la vista previa.
//! Los tamaños van en partes del lado largo de la foto entera, para que el JPEG se parezca a lo que se vio.
use crate::{
    develop::{Edit, get},
    maths::smooth,
    rgb::Rgb,
};
use rayon::prelude::*;

const FINE: f64 = 0.0004;
const WIDE: f64 = 0.012;
/// Lo que varía la luz alrededor (al cuadrado, de 0 a 255) para contar como un borde a medias.
const EDGE: f32 = 400.;
const GRAINS: f64 = 2000.;
const RINGS: usize = 2048;

pub(crate) fn luma(p: [f32; 3]) -> f32 {
    0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
}

/// Desenfoque gaussiano. Los grandes se hacen sobre una copia reducida, que da casi lo mismo mucho antes.
fn blur(src: &[f32], w: usize, h: usize, sigma: f64) -> Vec<f32> {
    let (f, sw, sh) = sizes(w, h, sigma);
    let small = reduce(src, w, h, f);
    enlarge(gauss(&small, sw, sh, sigma / f as f64), w, h, f)
}
/// El ancho, que respeta los bordes: sale de una recta desde la luz de cada punto. Junto a un borde fuerte es casi la
/// propia luz, así la claridad no deja halos; en lo demás, la media de alrededor.
fn within(src: &[f32], w: usize, h: usize, sigma: f64) -> Vec<f32> {
    let (f, sw, sh) = sizes(w, h, sigma);
    let small = reduce(src, w, h, f);
    let soft = |v: &[f32]| gauss(v, sw, sh, sigma / f as f64);
    let square: Vec<f32> = small.iter().map(|v| v * v).collect();
    let (mean, square) = (soft(&small), soft(&square));
    let slope = mean.iter().zip(&square).map(|(m, s)| {
        let varied = (s - m * m).max(0.);
        varied / (varied + EDGE)
    });
    let slope: Vec<f32> = slope.collect();
    let base: Vec<f32> = mean.iter().zip(&slope).map(|(m, a)| m * (1. - a)).collect();
    let (a, b) = (
        enlarge(soft(&slope), w, h, f),
        enlarge(soft(&base), w, h, f),
    );
    let lines = a.iter().zip(&b).zip(src);
    lines.map(|((a, b), v)| a * v + b).collect()
}
/// Cuánto se reduce la foto para un desenfoque, y cómo queda.
fn sizes(w: usize, h: usize, sigma: f64) -> (usize, usize, usize) {
    let f = ((sigma / 3.).floor() as usize).max(1);
    (f, w.div_ceil(f), h.div_ceil(f))
}
/// Copia `f` veces más pequeña, con la media de cada trozo.
fn reduce(src: &[f32], w: usize, h: usize, f: usize) -> Vec<f32> {
    let (sw, sh) = (w.div_ceil(f), h.div_ceil(f));
    let mut small = vec![0f32; sw * sh];
    small.par_chunks_mut(sw).enumerate().for_each(|(y, row)| {
        let rows = y * f..((y + 1) * f).min(h);
        for (x, v) in row.iter_mut().enumerate() {
            let cols = x * f..((x + 1) * f).min(w);
            let sum: f64 = rows
                .clone()
                .flat_map(|j| &src[j * w + cols.start..j * w + cols.end])
                .map(|v| f64::from(*v))
                .sum();
            *v = (sum / (rows.len() * cols.len()) as f64) as f32;
        }
    });
    small
}
fn gauss(small: &[f32], sw: usize, sh: usize, s: f64) -> Vec<f32> {
    let r = ((s * 2.5).ceil() as usize).max(1);
    let mut k: Vec<f32> = (0..=r)
        .map(|i| (-((i * i) as f64) / (2. * s * s)).exp() as f32)
        .collect();
    let total: f32 = k[0] + 2. * k[1..].iter().sum::<f32>();
    k.iter_mut().for_each(|v| *v /= total);
    let mut mid = vec![0f32; sw * sh];
    mid.par_chunks_mut(sw)
        .zip(small.par_chunks(sw))
        .for_each(|(to, from)| {
            for (x, v) in to.iter_mut().enumerate() {
                *v = from[x] * k[0];
                for (i, k) in k.iter().enumerate().skip(1) {
                    *v += (from[x.saturating_sub(i)] + from[(x + i).min(sw - 1)]) * k;
                }
            }
        });
    let mut out = vec![0f32; sw * sh];
    out.par_chunks_mut(sw).enumerate().for_each(|(y, to)| {
        let row = |y: usize| &mid[y * sw..(y + 1) * sw];
        for (v, m) in to.iter_mut().zip(row(y)) {
            *v = m * k[0];
        }
        for (i, k) in k.iter().enumerate().skip(1) {
            let (a, b) = (row(y.saturating_sub(i)), row((y + i).min(sh - 1)));
            for ((v, a), b) in to.iter_mut().zip(a).zip(b) {
                *v += (a + b) * k;
            }
        }
    });
    out
}
/// Lleva a su tamaño una copia reducida.
fn enlarge(out: Vec<f32>, w: usize, h: usize, f: usize) -> Vec<f32> {
    if f == 1 {
        return out;
    }
    let (sw, sh) = (w.div_ceil(f), h.div_ceil(f));
    let mut big = vec![0f32; w * h];
    let place = |n: usize, size: usize| {
        let v = ((n as f64 + 0.5) / f as f64 - 0.5).clamp(0., size as f64 - 1.);
        let i = v as usize;
        (i, (i + 1).min(size - 1), (v - i as f64) as f32)
    };
    big.par_chunks_mut(w).enumerate().for_each(|(y, to)| {
        let (j, j1, b) = place(y, sh);
        for (x, v) in to.iter_mut().enumerate() {
            let (i, i1, a) = place(x, sw);
            let line = |j: usize| out[j * sw + i] * (1. - a) + out[j * sw + i1] * a;
            *v = line(j) * (1. - b) + line(j1) * b;
        }
    });
    big
}

/// Un desenfoque en color: los tres canales, uno detrás de otro para no gastar tanta memoria.
pub(crate) fn blurred(img: &Rgb, sigma: f64) -> Vec<u8> {
    let mut out = vec![0; img.px.len()];
    for c in 0..3 {
        let one: Vec<f32> = img
            .px
            .iter()
            .skip(c)
            .step_by(3)
            .map(|v| f32::from(*v))
            .collect();
        let soft = blur(&one, img.w, img.h, sigma);
        for (p, v) in out.iter_mut().skip(c).step_by(3).zip(soft) {
            *p = (v + 0.5) as u8;
        }
    }
    out
}
/// Lo que cuenta un punto de fuera de la capa: casi nada, pero donde todo es de fuera queda el desenfoque de siempre.
const OUTSIDE: f32 = 0.002;
/// Un desenfoque en color que solo mezcla lo que es de la capa, según sus pesos: el fondo no coge el color de la persona que tiene delante.
pub(crate) fn blurred_inside(img: &Rgb, sigma: f64, own: &[f32]) -> Vec<u8> {
    let own: Vec<f32> = own.iter().map(|k| k * k + OUTSIDE).collect();
    let total = blur(&own, img.w, img.h, sigma);
    let mut out = vec![0; img.px.len()];
    for c in 0..3 {
        let one = img.px.iter().skip(c).step_by(3).zip(&own);
        let one: Vec<f32> = one.map(|(v, k)| f32::from(*v) * k).collect();
        let soft = blur(&one, img.w, img.h, sigma);
        for ((p, v), t) in out.iter_mut().skip(c).step_by(3).zip(soft).zip(&total) {
            *p = (v / t + 0.5) as u8;
        }
    }
    out
}
/// Claridad, nitidez y ruido de un ajuste.
pub(crate) struct Edge {
    s: f32,
    n: f32,
    c: f32,
    fine: bool,
    light: Option<Vec<f32>>,
}
impl Edge {
    pub(crate) fn new(e: &Edit, long: usize) -> Self {
        let part = |k: &str| get(e, k) as f32 / 100.;
        let (s, n) = (part("sharpen") * 1.6, part("denoise"));
        Self {
            s,
            n,
            c: part("clarity") * 0.7,
            fine: (s != 0. || n != 0.) && long as f64 * FINE >= 0.25,
            light: lifts(e),
        }
    }
    fn any(&self) -> bool {
        self.fine || self.wide()
    }
    fn wide(&self) -> bool {
        self.c != 0. || self.light.is_some()
    }
}
/// Sombras y altas luces: por cuánto se multiplica un punto según la luz que tiene alrededor, cada cuarto de nivel. Sus
/// tres colores cambian igual y el contraste cercano se conserva.
fn lifts(e: &Edit) -> Option<Vec<f32>> {
    let (s, h) = (get(e, "shadows") / 100., get(e, "highlights") / 100.);
    let (low, high) = (
        s * if s > 0. { 2.2 } else { 0.9 },
        h * if h > 0. { 0.9 } else { 2.2 },
    );
    let at = |i: u32| {
        let v = f64::from(i) / 1020.;
        let k = 1. + low * (1. - v).powi(3);
        // Las altas luces parten de las sombras ya movidas: así no se invierten tonos.
        let u = v * k;
        (k * (1. + high * (1. - u) * u * u)) as f32
    };
    (s != 0. || h != 0.).then(|| (0..=1020).map(at).collect())
}
/// Cuánto detalle hay en los ocho puntos de alrededor de cada uno, sin contar el propio: un borde sigue en los de al lado
/// y una mota no.
fn beside(luma: &[f32], near: &[f32], w: usize, h: usize) -> Vec<f32> {
    let d: Vec<f32> = luma
        .iter()
        .zip(near)
        .map(|(l, n)| (l - n) * (l - n))
        .collect();
    let mut out = vec![0.; d.len()];
    out.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
        let line = |y: usize| &d[y * w..][..w];
        let (up, here, down) = (line(y.saturating_sub(1)), line(y), line((y + 1).min(h - 1)));
        for (x, o) in row.iter_mut().enumerate() {
            let (l, r) = (x.saturating_sub(1), (x + 1).min(w - 1));
            let corners = up[l] + up[r] + down[l] + down[r];
            *o = (corners + 2. * (up[x] + down[x] + here[l] + here[r])) / 12.;
        }
    });
    out
}
/// La luz de la foto y sus dos desenfoques, que se hacen una vez y solo si hacen falta.
#[derive(Default)]
pub(crate) struct Blurs {
    luma: Vec<f32>,
    near: Vec<f32>,
    far: Vec<f32>,
    beside: Vec<f32>,
}
impl Blurs {
    pub(crate) fn prepare(&mut self, img: &Rgb, edge: &Edge, long: usize) {
        if edge.any() && self.luma.is_empty() {
            let px = img.px.as_chunks::<3>().0;
            self.luma = px.par_iter().map(|p| luma(p.map(f32::from))).collect();
        }
        if edge.fine && self.near.is_empty() {
            self.near = blur(&self.luma, img.w, img.h, long as f64 * FINE);
        }
        if edge.fine && edge.n != 0. && self.beside.is_empty() {
            self.beside = beside(&self.luma, &self.near, img.w, img.h);
        }
        if edge.wide() && self.far.is_empty() {
            self.far = within(&self.luma, img.w, img.h, long as f64 * WIDE);
        }
    }
    /// Por cuánto se multiplica el punto `i`, de color `p`: al subir se para antes de quemarlo, para no cambiar de tono.
    pub(crate) fn lift(&self, e: &Edge, i: usize, p: [f32; 3]) -> f32 {
        let Some(light) = &e.light else { return 1. };
        let k = light[((self.far[i] * 4. + 0.5).max(0.) as usize).min(1020)];
        let top = p[0].max(p[1]).max(p[2]);
        if k > 1. && top * k > 255. {
            (255. / top).max(1.)
        } else {
            k
        }
    }
    /// Cuánta luz se suma en el punto `i`.
    pub(crate) fn delta(&self, e: &Edge, i: usize) -> f32 {
        let mut d = 0.;
        if e.fine {
            let (v, t) = (self.luma[i] - self.near[i], 3. + 9. * e.n);
            let q = self.beside.get(i).map_or(0., |b| b / (t * t));
            // Lo pequeño es ruido; lo grande, un borde.
            d = e.s * v * v.abs() / (v.abs() + 2.) - e.n * v / (1. + q * q);
        }
        if e.c != 0. {
            let (v, m) = (self.luma[i] - self.far[i], self.far[i] / 127.5 - 1.);
            d += e.c * v / (1. + v.abs() / 60.) * (1. - m * m * m * m);
        }
        d
    }
}
/// Claridad, nitidez y ruido. `long` es el lado largo de la foto entera a esta escala.
pub(crate) fn apply(img: &mut Rgb, e: &Edit, long: usize) {
    let edge = Edge::new(e, long);
    if !edge.any() {
        return;
    }
    let mut blurs = Blurs::default();
    blurs.prepare(img, &edge, long);
    let px = img.px.as_chunks_mut::<3>().0;
    px.par_iter_mut().enumerate().for_each(|(i, p)| {
        let d = blurs.delta(&edge, i);
        let v = p.map(|v| f32::from(v) + d);
        let k = blurs.lift(&edge, i, v);
        *p = v.map(|v| (v * k + 0.5) as u8);
    });
}

/// El último toque de nitidez de una foto ya reducida a su tamaño de salida: encogerla la ablanda.
pub(crate) fn crisp(img: &mut Rgb) {
    let mut e = Edit::new();
    e.insert("sharpen".into(), 25.into());
    apply(img, &e, (0.6 / FINE) as usize); // radio fijo, de poco más de medio píxel
}

/// Número de −1 a 1 siempre igual para el mismo punto de la rejilla del grano.
fn speck(x: i32, y: i32) -> f32 {
    let h = x
        .wrapping_mul(374_761_393)
        .wrapping_add(y.wrapping_mul(668_265_263));
    let h = (h ^ ((h as u32) >> 13) as i32).wrapping_mul(1_274_126_177) as u32;
    let h = h ^ (h >> 16);
    ((h & 0xffff) + (h >> 16)) as f32 / 65535. - 1.
}
/// Las dos capas del grano: coseno y seno de su giro, cuánto más finas son que la rejilla y dónde empiezan. Una sola, sin girar, dibujaba cuadros y cruces.
const LAYERS: [[f64; 5]; 2] = [
    [0.8253356149, 0.5646424734, 0.8, 3000., 3000.],
    [0.9393727128, -0.3428978075, 1.35, 7000., 9000.],
];
const EACH: f64 = 0.485;
/// El grano de un punto de la rejilla, de −1 a 1.
fn grain_at(u: f64, v: f64) -> f32 {
    let sum: f64 = LAYERS
        .iter()
        .map(|[cos, sin, fine, left, top]| {
            let p = (u * cos - v * sin) * fine + left;
            let q = (u * sin + v * cos) * fine + top;
            let (i, j) = (p.floor(), q.floor());
            let (a, b) = (p - i, q - j);
            let (c, d) = (1. - a, 1. - b);
            let at = |x: i32, y: i32| f64::from(speck(i as i32 + x, j as i32 + y));
            // Entre cuatro puntos, la mezcla sale más floja en el centro que en las esquinas: se iguala.
            ((at(0, 0) * c + at(1, 0) * a) * d + (at(0, 1) * c + at(1, 1) * a) * b)
                / ((a * a + c * c) * (b * b + d * d)).sqrt()
        })
        .sum();
    (sum * EACH) as f32
}
/// Viñeta y grano, lo último de todo. `from` es dónde empieza el recorte dentro del marco.
pub(crate) fn effects(img: &mut Rgb, e: &Edit, long: usize, from: (usize, usize)) {
    let (v, g) = (get(e, "vignette") / 100., get(e, "grain") / 100. * 34.);
    if v == 0. && g == 0. {
        return;
    }
    let (w, h, k) = (img.w, img.h, GRAINS / long as f64);
    let ring: Vec<f32> = (0..=RINGS)
        .map(|i| {
            let t = smooth(((i as f64 / RINGS as f64).sqrt() - 0.3) / 0.7);
            (t * v * if v < 0. { 0.8 } else { 0.7 }) as f32
        })
        .collect();
    let flat: [f32; 256] = std::array::from_fn(|l| {
        let l = l as f64 / 255.;
        (g * (0.35 + 2.6 * l * (1. - l))) as f32
    });
    let away = |n: usize, size: usize| {
        ((n as f64 + 0.5) / size as f64 * 2. - 1.).powi(2) / 2. * RINGS as f64
    };
    let cell = |n: usize| (n as f64 + 0.5) * k;
    img.px
        .par_chunks_mut(w * 3)
        .enumerate()
        .for_each(|(y, row)| {
            let (down, at) = (away(y, h), cell(y + from.1));
            for (x, p) in row.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                let mut q = p.map(f32::from);
                if v != 0. {
                    let t = ring[((away(x, w) + down + 0.5) as usize).min(RINGS)];
                    q = q.map(|c| {
                        if v < 0. {
                            c * (1. + t)
                        } else {
                            c + (255. - c) * t
                        }
                    });
                }
                if g != 0. {
                    let d = grain_at(cell(x + from.0), at) * flat[(luma(q) + 0.5) as usize];
                    q = q.map(|c| c + d);
                }
                *p = q.map(|c| (c + 0.5) as u8);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// La vista previa la calcula `ui/detail.js`: ambos se comparan con los mismos píxeles.
    #[test]
    fn pixels_match_the_preview() {
        let f: Value =
            serde_json::from_str(include_str!("../../../ui/tests/fixtures/detail.json")).unwrap();
        let bytes = |v: &Value| -> Vec<u8> {
            let list = v.as_array().unwrap().iter();
            list.map(|n| n.as_u64().unwrap() as u8).collect()
        };
        let n = |k: &str| f[k].as_u64().unwrap() as usize;
        for case in f["cases"].as_array().unwrap() {
            let (w, h, px) = (n("w"), n("h"), bytes(&f["px"]));
            let mut img = Rgb { w, h, px };
            let e = case["edit"].as_object().unwrap();
            let long = case["long"].as_u64().unwrap() as usize;
            apply(&mut img, e, long);
            img.tone(e, long);
            effects(&mut img, e, long, (n("x"), n("y")));
            let want = bytes(&case["px"]);
            let worst = img.px.iter().zip(&want).map(|(a, b)| a.abs_diff(*b)).max();
            assert!(worst <= Some(1), "{}: {worst:?}", case["edit"]);
        }
    }
}
