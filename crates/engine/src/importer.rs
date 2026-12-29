//! Copia fotos de la tarjeta a DESTINO/AAAA/AAAA-MM-DD. Nunca escribe en la tarjeta ni pisa un fichero.
use crate::{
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
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering::Relaxed},
    },
    time::SystemTime,
};

const MAX_FAILS: usize = 3; // fallos seguidos: tarjeta desconectada o disco lleno

#[derive(Clone)]
struct Item {
    source: PathBuf,
    ext: String,
    size: u64,
    mtime: SystemTime,
    key: String,
    relative: PathBuf,
    missing: Vec<PathBuf>,
}
#[derive(Clone)]
struct Photo {
    stem: String,
    day: String,
    files: Vec<Item>,
}
struct Plan {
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
#[derive(Default)]
pub struct Importer {
    phase: Mutex<Phase>,
    plan: Mutex<Option<Plan>>,
    cancelled: AtomicBool,
    done: AtomicUsize,
    bytes: AtomicU64,
    errors: Mutex<Vec<String>>,
}

impl Importer {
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
        let card = folder("source", "la tarjeta")?;
        let mut targets = vec![folder("dest", "la carpeta de destino")?];
        if b["backup"].as_str().is_some_and(|s| !s.trim().is_empty()) {
            targets.push(folder("backup", "la carpeta de la segunda copia")?);
        }
        for t in &targets {
            let (t, c) = (paths::lower(t), paths::lower(&card));
            if t.starts_with(&c) || c.starts_with(&t) {
                return err("La tarjeta y el destino no pueden estar uno dentro del otro");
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
        self.spawn(move |me| me.run_read(&lib, &card, targets));
        Ok(self.state())
    }

    fn run_read(&self, lib: &Library, card: &Path, targets: Vec<PathBuf>) -> Result<Phase> {
        let dcim = card.join("DCIM");
        let (mut groups, mut others) = (BTreeMap::new(), BTreeMap::new());
        walk(
            if dcim.is_dir() { &dcim } else { card },
            &mut groups,
            &mut others,
        )
        .map_err(lost)?;
        *lock(&self.phase) = Phase::Reading {
            total: groups.len(),
        };
        let list: Vec<(String, Vec<PathBuf>)> = groups.into_iter().collect();
        let mut photos = list
            .par_iter()
            .map(|(stem, sources)| -> Result<Photo> {
                if self.cancelled.load(Relaxed) {
                    return err("Cancelado");
                }
                let mut files = Vec::new();
                for s in sources {
                    let m = fs::metadata(s).map_err(lost)?;
                    files.push(Item {
                        source: s.clone(),
                        ext: format!(".{}", s.extension().unwrap_or_default().to_string_lossy()),
                        size: m.len(),
                        mtime: m.modified()?,
                        key: String::new(),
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
                    f.key = format!(
                        "{}|{}|{when}",
                        f.source
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .to_uppercase(),
                        f.size
                    );
                }
                self.done.fetch_add(1, Relaxed);
                Ok(Photo {
                    stem: Path::new(stem)
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    day,
                    files,
                })
            })
            .collect::<Result<Vec<_>>>();
        if self.cancelled.load(Relaxed) {
            return Ok(Phase::Idle);
        }
        let photos = photos.as_mut().map_err(|e| e.clone())?;

        let mut taken = HashSet::new(); // para dos fotos distintas con el mismo nombre
        for p in photos.iter_mut() {
            {
                let db = lib.db();
                let mut seen = db.prepare_cached("SELECT 1 FROM imports WHERE key = ?")?;
                let mut e = Ok(());
                p.files.retain(|f| {
                    !seen.exists([&f.key]).unwrap_or_else(|x| {
                        e = Err(x);
                        true
                    })
                });
                e?;
            }
            if !p.files.is_empty() {
                place(lib, p, &targets, &mut taken)?;
            }
        }
        #[derive(Default)]
        struct Day {
            fresh: usize,
            known: usize,
            bytes: u64,
        }
        let mut days: BTreeMap<String, Day> = BTreeMap::new();
        for p in photos.iter() {
            let d = days.entry(p.day.clone()).or_default();
            if p.files.is_empty() {
                d.known += 1;
            } else {
                d.fresh += 1;
                d.bytes += total(&p.files);
            }
        }
        let mut rows = Vec::new();
        for (day, d) in days.iter().rev() {
            // La carpeta ya estaba y no la creó este importador: lo que falta quizá se borró a propósito.
            let ours = lib
                .db()
                .prepare("SELECT 1 FROM imports WHERE day = ? LIMIT 1")?
                .exists([day])?;
            rows.push(json!({ "day": day, "fresh": d.fresh, "known": d.known, "bytes": d.bytes, "doubtful": d.fresh > 0 && !ours && targets[0].join(&day[..4]).join(day).exists() }));
        }
        *lock(&self.plan) = Some(Plan {
            targets,
            photos: photos
                .iter()
                .filter(|p| !p.files.is_empty())
                .cloned()
                .collect(),
        });
        Ok(Phase::Ready(
            json!({ "phase": "ready", "days": rows, "others": others }),
        ))
    }

    pub fn start(self: &Arc<Self>, lib: &Arc<Library>, days: &Value) -> Result<Value> {
        let days: Vec<&str> = days
            .as_array()
            .ok_or_else(|| Error::new("Datos no válidos"))?
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let mut phase = lock(&self.phase);
        let mut slot = lock(&self.plan);
        let Some(plan) = slot.as_ref().filter(|_| matches!(*phase, Phase::Ready(_))) else {
            return err("Lee primero la tarjeta");
        };
        let photos: Vec<&Photo> = plan
            .photos
            .iter()
            .filter(|p| days.contains(&p.day.as_str()))
            .collect();
        let files: Vec<(Item, String)> = photos
            .iter()
            .flat_map(|p| p.files.iter().map(|f| (f.clone(), p.day.clone())))
            .collect();
        if files.is_empty() {
            return err("No hay nada que importar en esos días");
        }
        let (count, targets) = (photos.len(), plan.targets.clone());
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
        self.spawn(move |me| me.copy_all(&lib, files, &targets));
        Ok(self.state())
    }

    fn copy_all(
        &self,
        lib: &Library,
        files: Vec<(Item, String)>,
        targets: &[PathBuf],
    ) -> Result<Phase> {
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
        let (mut copied, mut fails) = (0, 0);
        for (f, day) in &files {
            if self.cancelled.load(Relaxed) || fails >= MAX_FAILS {
                break;
            }
            let one = || -> Result<()> {
                for t in &f.missing {
                    self.copy(f, &t.join(&f.relative), read_back)?;
                }
                remember(lib, &f.key, day)
            };
            match one() {
                Ok(()) => {
                    copied += 1;
                    fails = 0;
                }
                Err(_) if self.cancelled.load(Relaxed) => break,
                Err(e) => {
                    lock(&self.errors).push(format!(
                        "{}: {e}",
                        f.source.file_name().unwrap_or_default().to_string_lossy()
                    ));
                    fails += 1;
                }
            }
            self.done.fetch_add(1, Relaxed);
        }
        Ok(Phase::Ended(
            json!({ "phase": "done", "copied": copied, "pending": files.len() - copied, "errors": *lock(&self.errors), "cancelled": self.cancelled.load(Relaxed), "aborted": fails >= MAX_FAILS }),
        ))
    }

    /// Copia a un temporal, relee lo escrito y solo entonces le da su nombre definitivo.
    fn copy(
        &self,
        f: &Item,
        target: &Path,
        read_back: impl Fn(&Path) -> Result<String>,
    ) -> Result<()> {
        let dir = target
            .parent()
            .ok_or_else(|| Error::new("Destino no válido"))?;
        fs::create_dir_all(dir)?;
        let part = dir.join(format!(
            ".{}.fujipart",
            target.file_name().unwrap_or_default().to_string_lossy()
        ));
        let run = || -> Result<()> {
            let mut out = File::create(&part)?;
            let sent = hash(&mut File::open(&f.source)?, |chunk| {
                if self.cancelled.load(Relaxed) {
                    return err("Cancelado");
                }
                out.write_all(chunk)?;
                self.bytes.fetch_add(chunk.len() as u64, Relaxed);
                Ok(())
            })?;
            out.set_modified(f.mtime)?;
            out.sync_all()?;
            drop(out);
            if read_back(&part)? != sent {
                return err("la copia no coincide con el original");
            }
            if target.exists() {
                return err("ha aparecido otro fichero con ese nombre");
            }
            Ok(fs::rename(&part, target)?)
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
fn hash(from: &mut File, mut each: impl FnMut(&[u8]) -> Result<()>) -> Result<String> {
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
fn total(files: &[Item]) -> u64 {
    files.iter().map(|f| f.size * f.missing.len() as u64).sum()
}
fn remember(lib: &Library, key: &str, day: &str) -> Result<()> {
    lib.db().execute(
        "INSERT OR IGNORE INTO imports VALUES (?, ?, ?)",
        params![
            key,
            day,
            chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
        ],
    )?;
    Ok(())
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
        let ext = p
            .extension()
            .map(|x| x.to_string_lossy().to_uppercase())
            .unwrap_or_default();
        if ["RAF", "JPG", "JPEG"].contains(&ext.as_str()) {
            groups
                .entry(paths::show(&p.with_extension("")))
                .or_default()
                .push(p);
        } else {
            *others
                .entry(if ext.is_empty() {
                    "sin extensión".into()
                } else {
                    ext
                })
                .or_default() += 1;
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
                remember(lib, &f.key, &photo.day)?;
            }
        }
        photo.files.retain(|f| !f.missing.is_empty());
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
            source,
            ext: ".RAF".into(),
            size: 4,
            mtime: std::time::SystemTime::now(),
            key: String::new(),
            relative: PathBuf::new(),
            missing: vec![],
        };
        let (importer, folder) = (Importer::default(), d.path().join("destino"));
        let target = folder.join("DSCF1.RAF");
        assert!(
            importer
                .copy(&item, &target, |_| Ok("otra".into()))
                .is_err()
        );
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
        importer.copy(&item, &target, read_back).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"foto");
        // Ya hay algo con ese nombre: no se pisa.
        fs::write(&target, "mía").unwrap();
        assert!(importer.copy(&item, &target, read_back).is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "mía");
    }
}
