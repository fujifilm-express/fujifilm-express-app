//! Copia fotos de una tarjeta, o de la cámara por cable, a DESTINO/AAAA/AAAA-MM-DD. Nunca escribe en la tarjeta ni pisa un fichero.
use crate::{
    camera::{self, Cameras, Device},
    camera_line::Line,
    error::{Error, Result, err},
    exif,
    library::Library,
    paths,
    util::{hex, lock},
};
use rayon::prelude::*;
use rusqlite::params;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::Relaxed},
    },
    time::{Duration, SystemTime},
};

const MAX_FAILS: usize = 3; // fallos seguidos: tarjeta desconectada o disco lleno

#[derive(Clone)]
struct Item {
    /// Ruta en la tarjeta o identificador en la cámara.
    source: PathBuf,
    name: String,
    ext: String,
    size: u64,
    mtime: SystemTime,
    key: String,
    /// Ya se importó alguna vez, a este destino o a otro.
    known: bool,
    /// Completa una foto que ya está en el destino: su JPG o su RAF.
    pair: bool,
    relative: PathBuf,
    missing: Vec<PathBuf>,
}
#[derive(Clone)]
struct Photo {
    stem: String,
    day: String,
    files: Vec<Item>,
    /// No está en su carpeta, aunque el día ya se trajo: quizá se descartó. Solo se copia si se pide.
    gone: bool,
}
impl Photo {
    /// Lo que hay que copiar de ella.
    fn wanted(&self, again: bool, gone: bool) -> impl Iterator<Item = &Item> {
        let all = if self.gone { gone } else { again };
        let none = self.gone && !gone;
        self.files
            .iter()
            .filter(move |f| all || (!none && !f.known))
    }
}
#[derive(Clone)]
enum Source {
    Folder(PathBuf),
    Camera(String),
}
struct Plan {
    source: Source,
    targets: Vec<PathBuf>,
    photos: Vec<Photo>,
}
#[derive(Default)]
enum Phase {
    #[default]
    Idle,
    Reading {
        total: usize,
    },
    Ready(Value),
    Copying {
        photos: usize,
        total: usize,
        bytes: u64,
    },
    Ended(Value),
}
pub struct Importer {
    cameras: Arc<dyn Cameras>,
    /// La cámara atiende a uno solo.
    turn: Arc<Mutex<()>>,
    /// Cuánto se espera a que conteste.
    patience: Duration,
    phase: Mutex<Phase>,
    plan: Mutex<Option<Plan>>,
    cancelled: Arc<AtomicBool>,
    done: AtomicUsize,
    bytes: AtomicU64,
    errors: Mutex<Vec<String>>,
}

impl Default for Importer {
    fn default() -> Self {
        Self::with(Box::new(camera::System))
    }
}
impl Importer {
    pub fn with(cameras: Box<dyn Cameras>) -> Self {
        Self::patient(cameras, Duration::from_secs(30))
    }
    pub fn patient(cameras: Box<dyn Cameras>, patience: Duration) -> Self {
        Self {
            cameras: cameras.into(),
            turn: Arc::default(),
            patience,
            phase: Mutex::default(),
            plan: Mutex::default(),
            cancelled: Arc::default(),
            done: AtomicUsize::default(),
            bytes: AtomicU64::default(),
            errors: Mutex::default(),
        }
    }
    /// Tarjetas y cámaras conectadas.
    pub fn sources(&self) -> Value {
        let mut all = camera::json(&*self.cameras);
        all.extend(paths::removable_drives());
        json!(all)
    }
    pub fn state(&self) -> Value {
        let done = self.done.load(Relaxed);
        match &*lock(&self.phase) {
            Phase::Idle => json!({ "phase": "idle" }),
            Phase::Reading { total } => json!({ "phase": "reading", "done": done, "total": total }),
            Phase::Copying {
                photos,
                total,
                bytes,
            } => {
                json!({ "phase": "copying", "photos": photos, "done": done, "total": total, "bytes": self.bytes.load(Relaxed), "totalBytes": bytes, "errors": *lock(&self.errors) })
            }
            Phase::Ready(v) | Phase::Ended(v) => v.clone(),
        }
    }
    pub fn cancel(&self) -> Value {
        if self.busy() {
            self.cancelled.store(true, Relaxed);
        }
        self.state()
    }
    pub fn busy(&self) -> bool {
        matches!(
            *lock(&self.phase),
            Phase::Reading { .. } | Phase::Copying { .. }
        )
    }

    /// Ejecuta un trabajo en segundo plano; pase lo que pase, deja un estado final.
    fn spawn(self: &Arc<Self>, work: impl FnOnce(&Self) -> Result<Phase> + Send + 'static) {
        let me = self.clone();
        std::thread::spawn(move || {
            let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&me)))
                .unwrap_or_else(|_| err("Error inesperado en la importación"));
            *lock(&me.phase) = r
                .unwrap_or_else(|e| Phase::Ended(json!({ "phase": "failed", "error": e.message })));
        });
    }

    pub fn read(self: &Arc<Self>, lib: &Arc<Library>, b: &Value) -> Result<Value> {
        let folder = |k: &str, label| paths::require_folder(b[k].as_str().unwrap_or(""), label);
        let source = match b["source"]
            .as_str()
            .and_then(|s| s.strip_prefix(camera::PREFIX))
        {
            Some(id) => Source::Camera(id.to_owned()),
            None => Source::Folder(folder("source", "la tarjeta")?),
        };
        let mut targets = vec![folder("dest", "la carpeta de destino")?];
        if b["backup"].as_str().is_some_and(|s| !s.trim().is_empty()) {
            targets.push(folder("backup", "la carpeta de la segunda copia")?);
        }
        if let Source::Folder(card) = &source {
            for t in &targets {
                let (t, c) = (paths::lower(t), paths::lower(card));
                if t.starts_with(&c) || c.starts_with(&t) {
                    return err("La tarjeta y el destino no pueden estar uno dentro del otro");
                }
            }
        }
        if targets.len() == 2 && paths::lower(&targets[0]) == paths::lower(&targets[1]) {
            return err("La segunda copia debe ir a otra carpeta");
        }
        {
            let mut p = lock(&self.phase);
            if matches!(*p, Phase::Reading { .. } | Phase::Copying { .. }) {
                return err("Ya hay una importación en marcha");
            }
            *p = Phase::Reading { total: 0 };
        }
        self.cancelled.store(false, Relaxed);
        self.done.store(0, Relaxed);
        *lock(&self.plan) = None;
        let lib = lib.clone();
        self.spawn(move |me| me.run_read(&lib, source, targets));
        Ok(self.state())
    }

    /// Fotos de una carpeta, con la fecha de su EXIF.
    fn read_folder(&self, card: &Path, others: &mut BTreeMap<String, usize>) -> Result<Vec<Photo>> {
        let dcim = card.join("DCIM");
        let mut groups = BTreeMap::new();
        walk(
            if dcim.is_dir() { &dcim } else { card },
            &mut groups,
            others,
        )
        .map_err(lost)?;
        *lock(&self.phase) = Phase::Reading {
            total: groups.len(),
        };
        let list: Vec<(String, Vec<PathBuf>)> = groups.into_iter().collect();
        list.par_iter()
            .map(|(stem, sources)| -> Result<Photo> {
                if self.cancelled.load(Relaxed) {
                    return err("Cancelado");
                }
                let mut files = Vec::new();
                for s in sources {
                    let m = fs::metadata(s).map_err(lost)?;
                    files.push(Item {
                        source: s.clone(),
                        name: s
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned(),
                        ext: format!(".{}", s.extension().unwrap_or_default().to_string_lossy()),
                        size: m.len(),
                        mtime: m.modified()?,
                        key: String::new(),
                        known: false,
                        pair: false,
                        relative: PathBuf::new(),
                        missing: vec![],
                    });
                }
                let lead = files
                    .iter()
                    .find(|f| exif::is_raf(&f.source))
                    .unwrap_or(&files[0]);
                let taken = exif::read_tags(&lead.source).ok().and_then(|t| t.taken);
                let day = taken.as_deref().and_then(|t| {
                    Some((
                        chrono::NaiveDateTime::parse_from_str(t, "%Y:%m:%d %H:%M:%S")
                            .ok()?
                            .format("%Y-%m-%d")
                            .to_string(),
                        t,
                    ))
                });
                // Sin EXIF: fecha del fichero.
                let (day, when) = day.map(|(d, t)| (d, t.to_owned())).unwrap_or_else(|| {
                    let d = chrono::DateTime::<chrono::Local>::from(lead.mtime)
                        .format("%Y-%m-%d")
                        .to_string();
                    (d.clone(), d)
                });
                for f in &mut files {
                    f.key = key(&f.name, f.size, &when);
                }
                self.done.fetch_add(1, Relaxed);
                Ok(Photo {
                    gone: false,
                    stem: Path::new(stem)
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    day,
                    files,
                })
            })
            .collect()
    }

    fn line(&self, id: &str) -> Result<Line> {
        let (cameras, turn) = (self.cameras.clone(), self.turn.clone());
        Line::open(cameras, id, turn, self.cancelled.clone(), self.patience)
    }
    /// Fotos de la cámara. La fecha la da Windows, sin traer cada foto.
    fn read_camera(&self, id: &str, others: &mut BTreeMap<String, usize>) -> Result<Vec<Photo>> {
        let device = self.line(id)?;
        let mut seen = || {
            self.done.fetch_add(1, Relaxed);
            !self.cancelled.load(Relaxed)
        };
        let all = device.objects(&mut seen)?;
        if all.is_empty() {
            return err(
                "La cámara no muestra ningún archivo. Comprueba que lleva la tarjeta y que está en modo USB CARD READER",
            );
        }
        let (mut list, rest): (Vec<_>, Vec<_>) =
            all.into_iter().partition(|o| is_photo(&extension(&o.name)));
        for o in rest {
            count_other(others, extension(&o.name));
        }
        camera::drop_mac_files(&mut list, &device)?;
        *lock(&self.phase) = Phase::Reading { total: list.len() };
        self.done.store(0, Relaxed);
        camera::fix_dates(&mut list, &device, &mut seen)?;
        camera::shots(list)
            .into_iter()
            .map(|(stem, files)| {
                let date = files
                    .iter()
                    .find_map(|o| o.date)
                    .ok_or_else(|| Error::new(format!("No sé de qué día es {stem}")))?;
                let when = date.format("%Y:%m:%d %H:%M:%S").to_string();
                let mtime = date
                    .and_local_timezone(chrono::Local)
                    .earliest()
                    .map_or_else(SystemTime::now, SystemTime::from);
                Ok(Photo {
                    stem,
                    gone: false,
                    day: date.format("%Y-%m-%d").to_string(),
                    files: files
                        .into_iter()
                        .map(|o| Item {
                            ext: Path::new(&o.name)
                                .extension()
                                .map(|e| format!(".{}", e.to_string_lossy()))
                                .unwrap_or_default(),
                            key: key(&o.name, o.size, &when),
                            known: false,
                            pair: false,
                            source: o.id.into(),
                            name: o.name,
                            size: o.size,
                            mtime,
                            relative: PathBuf::new(),
                            missing: vec![],
                        })
                        .collect(),
                })
            })
            .collect()
    }

    fn run_read(&self, lib: &Library, source: Source, targets: Vec<PathBuf>) -> Result<Phase> {
        let mut others = BTreeMap::new();
        let photos = match &source {
            Source::Folder(card) => self.read_folder(card, &mut others),
            Source::Camera(id) => self.read_camera(id, &mut others),
        };
        if self.cancelled.load(Relaxed) {
            return Ok(Phase::Idle);
        }
        let mut photos = photos?;
        let by_cable = matches!(source, Source::Camera(_));

        // Con dos tarjetas en la cámara, así se ve si han aparecido las dos.
        let files = || photos.iter().flat_map(|p| &p.files);
        let raf = files().filter(|f| exif::is_raf(Path::new(&f.name))).count();
        let found = json!({ "raf": raf, "jpg": files().count() - raf });
        let mut taken = HashSet::new(); // para dos fotos distintas con el mismo nombre
        for p in photos.iter_mut() {
            {
                let db = lib.db();
                for f in &mut p.files {
                    f.known = known(&db, &f.key, by_cable)?;
                }
            }
        }
        // Las nuevas eligen nombre antes que las que quizá no se vuelvan a traer.
        photos.sort_by_key(|p| p.files.iter().all(|f| f.known));
        let mut days_left: HashMap<String, bool> = HashMap::new();
        for p in photos.iter_mut() {
            place(lib, p, &targets, &mut taken)?;
            let here = p.files.iter().any(|f| f.pair);
            let new = p.files.iter().any(|f| !f.known);
            let left_out = match days_left.get(&p.day) {
                Some(x) => *x,
                None => {
                    let x = left_out(lib, &targets[0], &p.day)?;
                    days_left.insert(p.day.clone(), x);
                    x
                }
            };
            p.gone = new && !here && (left_out || p.files.iter().any(|f| f.known));
        }
        #[derive(Default)]
        struct Day {
            fresh: usize,
            known: usize,
            bytes: u64,
            /// Ya importadas que faltan en el destino elegido: solo se copian si se pide.
            again: usize,
            again_bytes: u64,
            /// De las nuevas, las que completan una foto que ya está en el destino.
            pairs: usize,
            gone: usize,
            gone_bytes: u64,
        }
        let mut days: BTreeMap<String, Day> = BTreeMap::new();
        for p in photos.iter() {
            let d = days.entry(p.day.clone()).or_default();
            let (fresh, again) = (total(&p.files, false), total(&p.files, true));
            if p.gone {
                d.gone += 1;
                d.gone_bytes += fresh + again;
                continue;
            }
            if p.files.iter().any(|f| !f.known) {
                d.fresh += 1;
                d.pairs += usize::from(p.files.iter().any(|f| f.pair));
                d.bytes += fresh;
            } else {
                d.known += 1;
            }
            if again > 0 {
                d.again += 1;
                d.again_bytes += again;
            }
        }
        let mut rows = Vec::new();
        for (day, d) in days.iter().rev() {
            rows.push(json!({
                "day": day, "fresh": d.fresh, "known": d.known, "bytes": d.bytes, "pairs": d.pairs,
                "again": d.again, "againBytes": d.again_bytes, "gone": d.gone, "goneBytes": d.gone_bytes
            }));
        }
        *lock(&self.plan) = Some(Plan {
            source,
            targets,
            photos: photos
                .iter()
                .filter(|p| !p.files.is_empty())
                .cloned()
                .collect(),
        });
        Ok(Phase::Ready(
            json!({ "phase": "ready", "days": rows, "found": found, "others": others }),
        ))
    }

    /// `again`: también las que ya se importaron y faltan en el destino. `gone`: también las que quizá se descartaron.
    pub fn start(
        self: &Arc<Self>,
        lib: &Arc<Library>,
        days: &Value,
        again: bool,
        gone: bool,
    ) -> Result<Value> {
        let days: Vec<&str> = days
            .as_array()
            .ok_or_else(|| Error::new("Datos no válidos"))?
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let mut phase = lock(&self.phase);
        let mut slot = lock(&self.plan);
        let Some(plan) = slot.as_ref().filter(|_| matches!(*phase, Phase::Ready(_))) else {
            return err("Busca primero las fotos");
        };
        let photos: Vec<&Photo> = plan
            .photos
            .iter()
            .filter(|p| days.contains(&p.day.as_str()))
            .filter(|p| p.wanted(again, gone).next().is_some())
            .collect();
        let files: Vec<(Item, String)> = photos
            .iter()
            .flat_map(|p| p.wanted(again, gone).map(|f| (f.clone(), p.day.clone())))
            .collect();
        if files.is_empty() {
            return err("No hay nada que importar en esos días");
        }
        let (count, targets, source) = (photos.len(), plan.targets.clone(), plan.source.clone());
        // Fotos nuevas de los días que no se han elegido.
        let left = plan
            .photos
            .iter()
            .filter(|p| !days.contains(&p.day.as_str()) && p.wanted(false, false).next().is_some())
            .count();
        *slot = None;
        drop(slot);
        self.cancelled.store(false, Relaxed);
        self.done.store(0, Relaxed);
        self.bytes.store(0, Relaxed);
        lock(&self.errors).clear();
        *phase = Phase::Copying {
            photos: count,
            total: files.len(),
            bytes: files
                .iter()
                .map(|(f, _)| f.size * f.missing.len() as u64)
                .sum(),
        };
        drop(phase);
        let lib = lib.clone();
        self.spawn(move |me| me.copy_all(&lib, &source, files, &targets, left));
        Ok(self.state())
    }

    fn copy_all(
        &self,
        lib: &Library,
        source: &Source,
        files: Vec<(Item, String)>,
        targets: &[PathBuf],
        left: usize,
    ) -> Result<Phase> {
        // Si el equipo se suspende a mitad, se pierde la cámara.
        let _awake = paths::Awake::hold();
        for t in targets {
            let need: u64 = files
                .iter()
                .filter(|(f, _)| f.missing.contains(t))
                .map(|(f, _)| f.size)
                .sum();
            if (fs4::available_space(t)? as f64) < need as f64 * 1.02 {
                return err(format!("No hay espacio suficiente en {}", paths::show(t)));
            }
        }
        let device = match source {
            Source::Camera(id) => match self.line(id) {
                Ok(line) => Some(line),
                // El bucle termina enseguida y cuenta lo que ha quedado sin copiar.
                Err(_) if self.cancelled.load(Relaxed) => None,
                Err(e) => return Err(e),
            },
            Source::Folder(_) => None,
        };
        let (mut copied, mut fails) = (0, 0);
        let mut shots = BTreeSet::new();
        for (f, day) in &files {
            if self.cancelled.load(Relaxed) || fails >= MAX_FAILS {
                break;
            }
            let one = || -> Result<()> {
                // La segunda copia sale de la primera, ya verificada, y debe dar la misma huella.
                let mut first: Option<(PathBuf, String)> = None;
                for t in &f.missing {
                    let target = t.join(&f.relative);
                    let mut from: Box<dyn Read> = match (&first, &device) {
                        (Some((done, _)), _) => Box::new(File::open(done)?),
                        (None, Some(d)) => d.open(&f.source.to_string_lossy())?,
                        (None, None) => Box::new(File::open(&f.source)?),
                    };
                    let want = first.as_ref().map(|x| x.1.as_str());
                    let sum = self.copy(f, &mut *from, &target, want, read_back)?;
                    first.get_or_insert((target, sum));
                }
                // La fecha de Windows puede no ser exacta: se apunta también la del EXIF, la que se ve con un lector.
                if let (Some(_), Some((done, _))) = (&device, &first)
                    && let Some(when) = exif::read_tags(done).ok().and_then(|t| t.taken)
                {
                    remember(lib, &key(&f.name, f.size, &when), day, !f.pair)?;
                }
                remember(lib, &f.key, day, !f.pair)
            };
            match one() {
                Ok(()) => {
                    copied += 1;
                    fails = 0;
                    shots.insert(paths::show(&f.relative.with_extension("")).replace('\\', "/"));
                }
                Err(_) if self.cancelled.load(Relaxed) => break,
                Err(e) => {
                    lock(&self.errors).push(format!("{}: {e}", f.name));
                    fails += 1;
                }
            }
            self.done.fetch_add(1, Relaxed);
        }
        Ok(Phase::Ended(
            json!({ "phase": "done", "copied": copied, "shots": shots, "left": left, "pending": files.len() - copied, "errors": *lock(&self.errors), "cancelled": self.cancelled.load(Relaxed), "aborted": fails >= MAX_FAILS }),
        ))
    }

    /// Copia a un temporal, relee lo escrito y solo entonces le da su nombre definitivo.
    fn copy(
        &self,
        f: &Item,
        from: &mut dyn Read,
        target: &Path,
        want: Option<&str>,
        read_back: impl Fn(&Path) -> Result<String>,
    ) -> Result<String> {
        let dir = target
            .parent()
            .ok_or_else(|| Error::new("Destino no válido"))?;
        fs::create_dir_all(dir)?;
        let part = dir.join(format!(
            ".{}.fujipart",
            target.file_name().unwrap_or_default().to_string_lossy()
        ));
        let mut run = || -> Result<String> {
            let mut out = File::create(&part)?;
            let mut size = 0;
            let sent = hash(from, |chunk| {
                if self.cancelled.load(Relaxed) {
                    return err("Cancelado");
                }
                out.write_all(chunk)?;
                size += chunk.len() as u64;
                self.bytes.fetch_add(chunk.len() as u64, Relaxed);
                Ok(())
            })?;
            // Un cable suelto puede parecer el final del fichero.
            if size != f.size {
                return err("ha llegado incompleta");
            }
            out.set_modified(f.mtime)?;
            out.sync_all()?;
            drop(out);
            if read_back(&part)? != sent || want.is_some_and(|w| w != sent) {
                return err("la copia no coincide con el original");
            }
            if target.exists() {
                return err("ha aparecido otro fichero con ese nombre");
            }
            fs::rename(&part, target)?;
            Ok(sent)
        };
        run().inspect_err(|_| {
            let _ = fs::remove_file(&part);
        })
    }
}

fn lost(e: std::io::Error) -> Error {
    Error::new(format!(
        "Se ha perdido el acceso a la tarjeta o al destino ({e})"
    ))
}
fn hash(from: &mut dyn Read, mut each: impl FnMut(&[u8]) -> Result<()>) -> Result<String> {
    let (mut h, mut buf) = (Sha256::new(), vec![0; 1 << 20]);
    loop {
        let n = match from.read(&mut buf) {
            Ok(0) => return Ok(hex(&h.finalize())),
            Ok(n) => n,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e.into()),
        };
        h.update(&buf[..n]);
        each(&buf[..n])?;
    }
}
/// Huella de lo que ha quedado escrito de verdad en el disco.
fn read_back(file: &Path) -> Result<String> {
    hash(&mut File::open(file)?, |_| Ok(()))
}
fn key(name: &str, size: u64, when: &str) -> String {
    format!("{}|{size}|{when}", name.to_uppercase())
}
/// Ya se importó. Por cable se admiten 2 segundos de diferencia, porque la fecha no viene del EXIF.
fn known(db: &rusqlite::Connection, key: &str, by_cable: bool) -> rusqlite::Result<bool> {
    let Some((file, when)) = key.rsplit_once('|').filter(|_| by_cable) else {
        return db
            .prepare_cached("SELECT 1 FROM imports WHERE key = ?")?
            .exists([key]);
    };
    let when = camera::parse_date(when);
    // '}' es el carácter que sigue a '|': todas las claves de ese nombre y tamaño.
    let mut same = db.prepare_cached("SELECT key FROM imports WHERE key > ?1 AND key < ?2")?;
    for k in same.query_map([format!("{file}|"), format!("{file}}}")], |r| {
        r.get::<_, String>(0)
    })? {
        let k = k?;
        let other = k.rsplit_once('|').and_then(|x| camera::parse_date(x.1));
        if let (Some(a), Some(b)) = (when, other)
            && (a - b).num_seconds().abs() <= 2
        {
            return Ok(true);
        }
    }
    Ok(false)
}
fn extension(name: &str) -> String {
    Path::new(name)
        .extension()
        .map(|x| x.to_string_lossy().to_uppercase())
        .unwrap_or_default()
}
fn is_photo(ext: &str) -> bool {
    ["RAF", "JPG", "JPEG"].contains(&ext)
}
fn count_other(others: &mut BTreeMap<String, usize>, ext: String) {
    let ext = if ext.is_empty() {
        "sin extensión".into()
    } else {
        ext
    };
    *others.entry(ext).or_default() += 1;
}
fn total(files: &[Item], known: bool) -> u64 {
    let files = files.iter().filter(|f| f.known == known);
    files.map(|f| f.size * f.missing.len() as u64).sum()
}
/// Apunta un archivo como importado. `brought`: lo ha traído la app. Si solo se ha visto en su carpeta, o completa
/// una foto que ya estaba, va sin fecha: no prueba que el día entero se trajera con ella.
fn remember(lib: &Library, key: &str, day: &str, brought: bool) -> Result<()> {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    lib.db().execute(
        "INSERT OR IGNORE INTO imports VALUES (?, ?, ?)",
        params![key, day, if brought { now } else { String::new() }],
    )?;
    Ok(())
}
/// La carpeta del día ya estaba y no la llenó este importador: lo que falta en ella quizá se borró a propósito.
fn left_out(lib: &Library, target: &Path, day: &str) -> Result<bool> {
    let ours = lib
        .db()
        .prepare_cached("SELECT 1 FROM imports WHERE day = ? AND imported_at <> '' LIMIT 1")?
        .exists([day])?;
    if ours {
        return Ok(false);
    }
    // Vacía no cuenta: la deja una copia que se cortó en la primera foto.
    match fs::read_dir(target.join(&day[..4]).join(day)) {
        Ok(files) => Ok(files
            .flatten()
            .any(|f| is_photo(&extension(&f.file_name().to_string_lossy())))),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}
fn walk(
    dir: &Path,
    groups: &mut BTreeMap<String, Vec<PathBuf>>,
    others: &mut BTreeMap<String, usize>,
) -> std::io::Result<()> {
    for e in fs::read_dir(dir)? {
        let e = e?;
        let (p, name, kind) = (
            e.path(),
            e.file_name().to_string_lossy().into_owned(),
            e.file_type()?,
        );
        if name.starts_with('.') {
            continue;
        }
        if kind.is_dir() {
            if !["system volume information", "$recycle.bin"]
                .contains(&name.to_lowercase().as_str())
            {
                walk(&p, groups, others)?;
            }
            continue;
        }
        if !kind.is_file() {
            continue;
        }
        let ext = extension(&name);
        if is_photo(&ext) {
            groups
                .entry(paths::show(&p.with_extension("")))
                .or_default()
                .push(p);
        } else {
            count_other(others, ext);
        }
    }
    Ok(())
}
/// Decide el nombre final. RAF y JPEG de una foto comparten sufijo si hay que evitar un choque.
fn place(
    lib: &Library,
    photo: &mut Photo,
    targets: &[PathBuf],
    taken: &mut HashSet<String>,
) -> Result<()> {
    let folder = Path::new(&photo.day[..4]).join(&photo.day);
    for n in 1.. {
        let name = if n == 1 {
            photo.stem.clone()
        } else {
            format!("{}_{n}", photo.stem)
        };
        let mut clash = false;
        for f in &mut photo.files {
            f.relative = folder.join(format!("{name}{}", f.ext));
            f.missing.clear();
            clash |= taken.contains(&paths::show(&f.relative).to_lowercase()); // Windows no distingue mayúsculas
            for t in targets {
                match fs::metadata(t.join(&f.relative)) {
                    Ok(m) => clash |= m.len() != f.size,
                    Err(e) if e.kind() == ErrorKind::NotFound => f.missing.push(t.clone()),
                    Err(e) => return Err(e.into()),
                }
            }
        }
        if clash {
            continue;
        }
        for f in &photo.files {
            taken.insert(paths::show(&f.relative).to_lowercase());
            // Lo que ya está en su sitio también cuenta como importado, por si se borra más adelante.
            if f.missing.is_empty() {
                remember(lib, &f.key, &photo.day, false)?;
            }
        }
        let here = photo.files.iter().any(|f| !f.missing.contains(&targets[0]));
        photo.files.retain(|f| !f.missing.is_empty());
        for f in &mut photo.files {
            f.pair = here;
        }
        break;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_corrupt_copy_is_rejected_and_leaves_nothing_behind() {
        let d = tempfile::tempdir().unwrap();
        let source = d.path().join("DSCF1.RAF");
        fs::write(&source, "foto").unwrap();
        let item = Item {
            source: source.clone(),
            name: "DSCF1.RAF".into(),
            ext: ".RAF".into(),
            size: 4,
            mtime: std::time::SystemTime::now(),
            key: String::new(),
            known: false,
            pair: false,
            relative: PathBuf::new(),
            missing: vec![],
        };
        let (importer, folder) = (Importer::default(), d.path().join("destino"));
        let target = folder.join("DSCF1.RAF");
        let copy = |data: &[u8], want, back: fn(&Path) -> Result<String>| {
            importer.copy(&item, &mut &*data, &target, want, back)
        };
        assert!(copy(b"foto", None, |_| Ok("otra".into())).is_err());
        assert!(copy(b"fot", None, read_back).is_err(), "incompleta");
        assert!(
            copy(b"foto", Some("otra"), read_back).is_err(),
            "no es como la primera"
        );
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        copy(b"foto", None, read_back).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"foto");
        // Ya hay algo con ese nombre: no se pisa.
        fs::write(&target, "mía").unwrap();
        assert!(copy(b"foto", None, read_back).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "mía");
    }
}
