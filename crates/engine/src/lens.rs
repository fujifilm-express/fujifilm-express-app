//! La deformación de la lente en el RAF. La cámara guarda con cada foto cuánto hay que corregirla; aquí se lee como la lee
//! ella al hacer su JPEG, para que los dos coincidan hasta las esquinas.
//!
//! `craft-raw` ya trae esta corrección, pero en la X-T4 busca en la tabla al radio de antes de corregir y se queda corta en
//! las esquinas (unos 20 píxeles con un XF35 f/2). Medida contra el JPEG, la cámara busca al radio de la foto final, en
//! medias diagonales de todo el sensor, y une los puntos según el cuadrado del radio.
use crate::exif::Tiff;
use craft_raw::{Opcode, RawImage};

/// Las cámaras en las que se ha medido. En las demás se queda la corrección de `craft-raw`.
const MEASURED: [&str; 1] = ["X-T4"];
const DISTORTION: u16 = 0xf00b;
/// Lo que se separan el rojo y el azul del verde.
pub(crate) const FRINGE: u16 = 0xf00f;
/// Términos de la curva, en potencias pares del radio.
const TERMS: usize = 4;

/// Cuánto hay que corregir, en tanto por ciento, a cada distancia del centro.
pub(crate) struct Table {
    knots: Vec<f64>,
    values: Vec<f64>,
}
/// Las `N` tablas de una etiqueta del RAF, que comparten distancias: una escala, las distancias y los valores de cada una.
pub(crate) fn tables<const N: usize>(raf: &[u8], tag: u16) -> Option<[Table; N]> {
    let at = |i: usize| Some(u32::from_be_bytes(raf.get(i..i + 4)?.try_into().ok()?) as usize);
    let t = Tiff::new(raf.get(at(100)?..)?)?;
    let root = t.ifd(t.u32(4)? as usize);
    let inner = t.int(root.get(&0xf000)?, 0)?;
    let inner = t.ifd(usize::try_from(inner).ok()?);
    let e = inner.get(&tag)?;
    let n = e.count.checked_sub(1)? / (N + 1);
    // Alguna repite la escala al final.
    if !(3..=40).contains(&n) || e.count - 1 - n * (N + 1) > 1 {
        return None;
    }
    let all: Vec<f64> = (1..=n * (N + 1)).map_while(|i| t.ratio(e, i)).collect();
    let knots = all.get(..n)?;
    let sets = (1..=N).map(|i| Table::new(knots.to_vec(), all.get(n * i..n * (i + 1))?.to_vec()));
    sets.collect::<Option<Vec<_>>>()?.try_into().ok()
}
impl Table {
    fn read(raf: &[u8]) -> Option<Self> {
        let [table] = tables(raf, DISTORTION)?;
        Some(table)
    }
    pub(crate) fn values(&self) -> &[f64] {
        &self.values
    }
    /// El valor a una distancia, sin que baje hacia el centro.
    pub(crate) fn flat(&self, r: f64) -> f64 {
        if r <= self.knots[0] {
            self.values[0]
        } else {
            self.at(r)
        }
    }
    /// Solo una tabla con sentido: distancias crecientes y una deformación posible.
    pub(crate) fn new(knots: Vec<f64>, values: Vec<f64>) -> Option<Self> {
        let rising = knots[0] > 0. && knots.windows(2).all(|k| k[0] < k[1]);
        let reach = knots.last().is_some_and(|k| (0.9..2.).contains(k));
        let possible = values.iter().all(|v| v.abs() < 30.) && values.iter().any(|v| *v != 0.);
        (rising && reach && possible).then_some(Self { knots, values })
    }
    fn at(&self, r: f64) -> f64 {
        let (mut from, mut value) = (0., 0.);
        for (&k, &v) in self.knots.iter().zip(&self.values) {
            if r <= k {
                return value + (v - value) * (r * r - from * from) / (k * k - from * from);
            }
            (from, value) = (k, v);
        }
        value
    }
    /// Por cuánto se multiplica cada distancia al centro, de 0 a la esquina, para saber de dónde sale ese punto. `part` es la
    /// media diagonal de la foto entre la del sensor, y `near` la del borde más cercano entre la de la esquina.
    fn factor(&self, part: f64, near: f64) -> impl Fn(f64) -> f64 {
        let bend = move |r: f64| 1. + self.at(r * part) / 100.;
        // La foto se amplía lo justo para que no asome nada de fuera del sensor.
        let most = (0..=256)
            .map(|i| bend(near + (1. - near) * f64::from(i) / 256.))
            .fold(f64::MIN, f64::max);
        move |r| bend(r) / most
    }
}

pub(crate) fn measured(raw: &RawImage) -> bool {
    let model = raw.camera.model.as_deref();
    model.is_some_and(|m| MEASURED.contains(&m.trim()))
}
/// Pone en un RAF ya leído la corrección de la lente tal como la hace la cámara.
pub fn correct(raf: &[u8], raw: &mut RawImage) {
    if !measured(raw) {
        return;
    }
    let (w, h) = (
        raw.active_area.width as f64 - 1.,
        raw.active_area.height as f64 - 1.,
    );
    let part = w.hypot(h) / (raw.width as f64).hypot(raw.height as f64);
    let Some(k) = Table::read(raf).and_then(|t| curve(t.factor(part, w.min(h) / w.hypot(h))))
    else {
        return;
    };
    let list = &mut raw.opcodes.list3;
    list.retain(|o| !matches!(o, Opcode::WarpRectilinear { .. }));
    list.insert(
        0,
        Opcode::WarpRectilinear {
            planes: vec![[k[0], k[1], k[2], k[3], 0., 0.]],
            center: [0.5, 0.5],
        },
    );
}

/// La curva de potencias pares que mejor sigue a `factor` de 0 a 1, por mínimos cuadrados. Cerca del centro pesa menos: allí apenas mueve nada.
fn curve(factor: impl Fn(f64) -> f64) -> Option<[f64; TERMS]> {
    let mut m = [[0.; TERMS + 1]; TERMS];
    for i in 0..=512 {
        let r = f64::from(i) / 512.;
        let powers: [f64; TERMS] = std::array::from_fn(|k| r * (r * r).powi(k as i32));
        for (row, a) in m.iter_mut().zip(powers) {
            for (v, b) in row
                .iter_mut()
                .zip(powers.into_iter().chain([r * factor(r)]))
            {
                *v += a * b;
            }
        }
    }
    for col in 0..TERMS {
        let best = (col..TERMS).max_by(|&a, &b| m[a][col].abs().total_cmp(&m[b][col].abs()))?;
        m.swap(col, best);
        let pivot = m[col];
        for (_, row) in m.iter_mut().enumerate().filter(|(n, _)| *n != col) {
            let k = row[col] / pivot[col];
            for (v, p) in row.iter_mut().zip(pivot) {
                *v -= k * p;
            }
        }
    }
    let k = std::array::from_fn(|i| m[i][TERMS] / m[i][i]);
    k.iter().all(|v: &f64| v.is_finite()).then_some(k)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La tabla de un XF35 f/2 en una X-T4.
    fn table() -> Table {
        let knots = [
            0.3535, 0.5, 0.6127, 0.7070, 0.7908, 0.8662, 0.9352, 1.0, 1.0606,
        ];
        let values = [
            -0.469, -1.192, -2.003, -2.891, -3.877, -4.990, -6.242, -7.568, -7.568,
        ];
        Table::new(knots.into(), values.into()).unwrap()
    }
    const NEAR: f64 = 0.5547;
    const PART: f64 = 0.9826;

    /// Dónde cae cada punto en el JPEG de la cámara, medido en seis fotos. Un píxel de la foto entera son 0,00027.
    #[test]
    fn it_bends_like_the_camera() {
        let k = curve(table().factor(PART, NEAR)).unwrap();
        let at = |r: f64| k.iter().rev().fold(0., |sum, k| sum * r * r + k) * r;
        for (r, source) in [
            (0.30, 0.3036),
            (0.45, 0.4528),
            (0.60, 0.5979),
            (0.70, 0.6913),
            (0.78, 0.7634),
            (0.84, 0.8153),
            (0.88, 0.8487),
            (0.91, 0.8731),
        ] {
            assert!((at(r) - source).abs() < 0.0006, "{r}: {} y {source}", at(r));
        }
    }
    #[test]
    fn the_curve_follows_the_table_and_shows_nothing_outside_the_sensor() {
        let t = table();
        let f = t.factor(PART, NEAR);
        let k = curve(&f).unwrap();
        for i in 0..=100 {
            let r = f64::from(i) / 100.;
            let v = k.iter().rev().fold(0., |sum, k| sum * r * r + k);
            assert!((v - f(r)).abs() * r < 0.0003, "{r}: {v} y {}", f(r));
            assert!(r < NEAR || v < 1.0004);
        }
    }
    /// Un RAF con solo lo que se lee de él: dónde están los datos del sensor y, dentro, la tabla.
    #[test]
    fn the_table_is_read_from_the_raf() {
        let t = table();
        let mut raf = vec![0; 120];
        raf[100..104].copy_from_slice(&120u32.to_be_bytes());
        let entry = |tag: u16, kind: u16, count: u32, data: u32| {
            let mut e = [tag.to_le_bytes(), kind.to_le_bytes()].concat();
            e.extend([count.to_le_bytes(), data.to_le_bytes()].concat());
            e
        };
        raf.extend(b"II*\0\x08\0\0\0\x01\0");
        raf.extend(entry(0xf000, 13, 1, 26));
        raf.extend([0; 4]);
        raf.extend([1, 0]);
        raf.extend(entry(DISTORTION, 10, 19, 44));
        raf.extend([0; 4]);
        for v in [416.5].iter().chain(&t.knots).chain(&t.values) {
            raf.extend(((v * 1e4).round() as i32).to_le_bytes());
            raf.extend(10_000i32.to_le_bytes());
        }
        let read = Table::read(&raf).unwrap();
        assert_eq!((read.knots, read.values), (t.knots, t.values));
        raf.truncate(raf.len() - 8);
        assert!(Table::read(&raf).is_none(), "una tabla cortada no se usa");
    }
    #[test]
    fn a_table_without_sense_is_not_used() {
        assert!(Table::new(vec![0.5, 0.4, 1.], vec![-1.; 3]).is_none());
        assert!(Table::new(vec![0.3, 0.6, 1.], vec![-90.; 3]).is_none());
        assert!(
            Table::new(vec![0.3, 0.6, 1.], vec![0.; 3]).is_none(),
            "no hay nada que corregir"
        );
        assert!(Table::read(&[0; 200]).is_none());
    }
}
