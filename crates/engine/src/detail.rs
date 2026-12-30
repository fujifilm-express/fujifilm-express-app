//! Detalle (claridad, nitidez y ruido) y efectos (viñeta y grano): mismas cuentas que `ui/detail.js`, que dibuja la vista previa.
//! Los tamaños van en partes del lado largo de la foto entera, para que el JPEG se parezca a lo que se vio.
use crate::develop::{Edit, Rgb, get};
use rayon::prelude::*;

const FINE: f64 = 0.0004;
const WIDE: f64 = 0.012;
const GRAINS: f64 = 2000.;
const RINGS: usize = 2048;

fn smooth(t: f64) -> f64 {
    let v = t.clamp(0., 1.);
    v * v * (3. - 2. * v)
}
fn luma(p: [f32; 3]) -> f32 {
    0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
}

/// Desenfoque gaussiano. Los grandes se hacen sobre una copia reducida, que da casi lo mismo mucho antes.
fn blur(src: &[f32], w: usize, h: usize, sigma: f64) -> Vec<f32> {
    let f = ((sigma / 3.).floor() as usize).max(1);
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
    let s = sigma / f as f64;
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
    if f == 1 {
        return out;
    }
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

/// Claridad, nitidez y ruido. `long` es el lado largo de la foto entera a esta escala.
pub(crate) fn apply(img: &mut Rgb, e: &Edit, long: usize) {
    let part = |k: &str| get(e, k) as f32 / 100.;
    let (s, n, c) = (
        part("sharpen") * 1.6,
        part("denoise"),
        part("clarity") * 0.7,
    );
    let (tiny, wide) = (long as f64 * FINE, long as f64 * WIDE);
    let fine = (s != 0. || n != 0.) && tiny >= 0.25;
    if !fine && c == 0. {
        return;
    }
    let l: Vec<f32> = img
        .px
        .as_chunks::<3>()
        .0
        .par_iter()
        .map(|p| luma(p.map(f32::from)))
        .collect();
    let near = fine.then(|| blur(&l, img.w, img.h, tiny));
    let far = (c != 0.).then(|| blur(&l, img.w, img.h, wide));
    let t = 3. + 9. * n;
    img.px
        .as_chunks_mut::<3>()
        .0
        .par_iter_mut()
        .enumerate()
        .for_each(|(i, p)| {
            let mut d = 0.;
            if let Some(a) = &near {
                let v = l[i] - a[i];
                let q = v * v / (t * t);
                // Lo pequeño es ruido; lo grande, un borde.
                d = s * v * v.abs() / (v.abs() + 2.) - n * v / (1. + q * q);
            }
            if let Some(b) = &far {
                let (v, m) = (l[i] - b[i], b[i] / 127.5 - 1.);
                d += c * v / (1. + v.abs() / 60.) * (1. - m * m * m * m);
            }
            *p = p.map(|v| (f32::from(v) + d + 0.5) as u8);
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
    let cell = |n: usize| {
        let u = (n as f64 + 0.5) * k;
        (u as i32, u.fract() as f32)
    };
    img.px
        .par_chunks_mut(w * 3)
        .enumerate()
        .for_each(|(y, row)| {
            let (down, (j, b)) = (away(y, h), cell(y + from.1));
            let grain = |c: i32| speck(c, j) * (1. - b) + speck(c, j + 1) * b;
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
                    let (c, a) = cell(x + from.0);
                    let (n0, n1) = (grain(c), grain(c + 1));
                    let d = (n0 + (n1 - n0) * a) * flat[(luma(q) + 0.5) as usize];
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
            img.tone(e);
            effects(&mut img, e, long, (n("x"), n("y")));
            let want = bytes(&case["px"]);
            let worst = img.px.iter().zip(&want).map(|(a, b)| a.abs_diff(*b)).max();
            assert!(worst <= Some(1), "{}: {worst:?}", case["edit"]);
        }
    }
}
