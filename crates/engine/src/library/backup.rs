//! Copias de la biblioteca: una al día y otra al estrenar versión, en su carpeta y, si se quiere, en otra más.
use super::{Library, prepare};
use crate::{
    error::{Error, Result, err},
    paths, update,
    util::{lock, write_atomic},
};
use chrono::{Duration, Local, NaiveDateTime};
use rusqlite::{Connection, ErrorCode, OpenFlags, OptionalExtension};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

const NAME: &str = "library-%Y-%m-%d-%H%M%S.db";
/// Se conservan las últimas y, de los meses anteriores, la última de cada uno.
const LAST: usize = 14;
const MONTHS: usize = 12;

/// Lo que hay que contar al usuario: un fallo al copiar, o que se ha vuelto a una copia.
#[derive(Default)]
pub struct Told {
    problem: Option<String>,
    notice: Option<String>,
}

fn stamp(name: &str) -> Option<NaiveDateTime> {
    // Al volver a escribirla tiene que salir igual: así no se toca ningún otro archivo.
    NaiveDateTime::parse_from_str(name, NAME)
        .ok()
        .filter(|t| t.format(NAME).to_string() == name)
}
fn label(name: &str) -> String {
    stamp(name).map_or_else(
        || name.to_owned(),
        |t| t.format("%d/%m/%Y a las %H:%M").to_string(),
    )
}
/// Copias de una carpeta, la más reciente primero. Una carpeta que aún no existe no tiene ninguna.
fn names(folder: &Path) -> Result<Vec<String>> {
    let mut all: Vec<String> = match fs::read_dir(folder) {
        Ok(d) => d
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| stamp(n).is_some())
            .collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e.into()),
    };
    all.sort_by(|a, b| b.cmp(a));
    Ok(all)
}
/// Las que sobran, de una lista ordenada de más nueva a más vieja.
pub fn surplus(names: &[String]) -> Vec<&String> {
    let mut months = HashSet::new();
    names
        .iter()
        .enumerate()
        .filter(|(i, n)| {
            let month = n.get(..15).unwrap_or(n.as_str()); // library-AAAA-MM
            let first = months.insert(month);
            *i >= LAST && !(first && months.len() <= MONTHS)
        })
        .map(|(_, n)| n)
        .collect()
}
fn prune(folder: &Path) -> Result<()> {
    for n in surplus(&names(folder)?) {
        fs::remove_file(folder.join(n))?;
    }
    Ok(())
}
fn save(db: &Connection, folder: &Path) -> Result<String> {
    fs::create_dir_all(folder)?;
    let mut at = Local::now().naive_local();
    let mut name = at.format(NAME).to_string();
    while folder.join(&name).exists() {
        at += Duration::seconds(1);
        name = at.format(NAME).to_string();
    }
    let tmp = folder.join(format!("{name}.tmp"));
    let _ = fs::remove_file(&tmp);
    let written = db
        .execute("VACUUM INTO ?", [tmp.to_string_lossy()])
        .map_err(Error::from)
        .and_then(|_| check(&tmp))
        .and_then(|_| Ok(fs::rename(&tmp, folder.join(&name))?));
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(name)
}
/// Falso si SQLite encuentra daños. Otros errores, como un archivo ocupado, no son daños.
pub fn healthy(db: &Connection) -> rusqlite::Result<bool> {
    match db.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0)) {
        Ok(s) => Ok(s == "ok"),
        Err(rusqlite::Error::SqliteFailure(e, _))
            if matches!(e.code, ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) =>
        {
            Ok(false)
        }
        Err(e) => Err(e),
    }
}
/// Comprueba una copia y cuenta sus fotos y las que tienen estrellas.
fn check(file: &Path) -> Result<(i64, i64)> {
    let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if !healthy(&db)? {
        return err("Esa copia está dañada");
    }
    Ok(db.query_row(
        "SELECT count(*), count(CASE WHEN rating > 0 THEN 1 END) FROM photos",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}
/// Un ajuste, también en bibliotecas tan antiguas que no tienen la tabla.
fn old_setting(db: &Connection, key: &str) -> Option<String> {
    db.query_row("SELECT value FROM settings WHERE key = ?", [key], |r| {
        r.get(0)
    })
    .optional()
    .ok()
    .flatten()
}

/// Copia del día, o de antes de estrenar versión. Va antes de poner la biblioteca al día.
pub fn daily(db: &Connection, folder: &Path) -> Result<()> {
    let today = Local::now().format("library-%Y-%m-%d").to_string();
    let done = names(folder)?
        .first()
        .is_some_and(|n| n.starts_with(&today));
    if !done || old_setting(db, "app").as_deref() != Some(update::CURRENT) {
        save(db, folder)?;
        prune(folder)?;
    }
    Ok(())
}
/// Aparta una biblioteca dañada y pone en su lugar la última copia buena. Sin copias no toca nada.
pub fn rescue(data: &Path) -> Result<Option<String>> {
    let folder = data.join("backups");
    let Some(name) = names(&folder)?
        .into_iter()
        .find(|n| check(&folder.join(n)).is_ok())
    else {
        return Ok(None);
    };
    let aside = Local::now()
        .format("library-damaged-%Y-%m-%d-%H%M%S.db")
        .to_string();
    for end in ["", "-wal", "-shm"] {
        match fs::rename(
            data.join(format!("library.db{end}")),
            data.join(format!("{aside}{end}")),
        ) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
    }
    write_atomic(&data.join("library.db"), &fs::read(folder.join(&name))?)?;
    Ok(Some(format!(
        "La biblioteca estaba dañada. He vuelto a la copia del {}. La dañada se conserva como {aside}.",
        label(&name)
    )))
}
/// Lleva a la otra carpeta la última copia, si no está ya.
fn send(from: &Path, to: &Path) -> Result<()> {
    if !to.is_dir() {
        return err("no está disponible");
    }
    if let Some(n) = names(from)?.first()
        && !to.join(n).exists()
    {
        write_atomic(&to.join(n), &fs::read(from.join(n))?)?;
        check(&to.join(n))?;
        prune(to)?;
    }
    Ok(())
}

impl Library {
    fn copies(&self) -> PathBuf {
        self.data.join("backups")
    }
    fn second(&self) -> Result<Option<PathBuf>> {
        Ok(self.setting("backup")?.map(PathBuf::from))
    }
    pub(super) fn tell(&self, problem: Option<String>, notice: Option<String>) {
        let mut t = lock(&self.told);
        t.problem = problem;
        if notice.is_some() {
            t.notice = notice;
        }
    }
    fn send_copy(&self) -> Result<()> {
        let Some(to) = self.second()? else {
            return Ok(());
        };
        send(&self.copies(), &to).map_err(|e| {
            Error::new(format!(
                "No he podido copiar la biblioteca en {}: {e}",
                paths::show(&to)
            ))
        })
    }
    /// En segundo plano: un disco de red apagado puede tardar en contestar.
    pub fn send_copy_later(self: &std::sync::Arc<Self>) {
        let me = self.clone();
        std::thread::spawn(move || {
            if let Err(e) = me.send_copy() {
                me.tell(Some(e.message), None);
            }
        });
    }
    /// Lo que haya que contar. El aviso de que se ha vuelto a una copia sale una vez.
    pub fn backup_status(&self) -> Value {
        let mut t = lock(&self.told);
        json!({ "problem": t.problem, "notice": t.notice.take() })
    }
    pub fn backups(&self) -> Result<Value> {
        let (here, second) = (self.copies(), self.second()?);
        let mut all: Vec<(String, PathBuf)> = Vec::new();
        for folder in [Some(here), second.clone()].into_iter().flatten() {
            for n in names(&folder)? {
                if !all.iter().any(|(m, _)| *m == n) {
                    all.push((n.clone(), folder.join(n)));
                }
            }
        }
        all.sort_by(|a, b| b.0.cmp(&a.0));
        let list: Vec<Value> = all
            .iter()
            .map(|(name, file)| {
                let taken = stamp(name).map(|t| t.format("%Y-%m-%dT%H:%M:%S").to_string());
                check(file).map_or_else(
                    |_| json!({ "name": name, "taken": taken, "damaged": true }),
                    |(photos, stars)| json!({ "name": name, "taken": taken, "photos": photos, "stars": stars }),
                )
            })
            .collect();
        Ok(
            json!({ "list": list, "folder": second.as_deref().map(paths::show), "problem": lock(&self.told).problem }),
        )
    }
    pub fn backup_now(&self) -> Result<Value> {
        let name = save(&self.db(), &self.copies())?;
        prune(&self.copies())?;
        let sent = self.send_copy();
        self.tell(sent.as_ref().err().map(|e| e.message.clone()), None);
        sent?;
        Ok(json!({ "name": name }))
    }
    /// Otra carpeta para las copias, mejor en otro disco. Vacía, deja de usarse; lo que hay en ella no se borra.
    pub fn set_backup_folder(&self, input: &str) -> Result<Value> {
        if input.trim().is_empty() {
            self.db()
                .execute("DELETE FROM settings WHERE key = 'backup'", [])?;
            self.tell(None, None);
            return self.backups();
        }
        let folder = paths::require_folder(input, "la carpeta para las copias")?;
        if paths::within(&folder, &self.data).is_some() {
            return err(
                "Esa carpeta es la de la propia biblioteca. Elige otra, mejor en otro disco",
            );
        }
        if names(&self.copies())?.is_empty() {
            save(&self.db(), &self.copies())?;
        }
        send(&self.copies(), &folder)
            .map_err(|e| Error::new(format!("No puedo guardar copias ahí: {e}")))?;
        self.set_setting("backup", &paths::show(&folder))?;
        self.tell(None, None);
        self.backups()
    }
    /// Vuelve a una copia, después de guardar cómo está ahora la biblioteca.
    pub fn restore_backup(&self, name: &str) -> Result<Value> {
        if self.scan_state().running {
            return err("Se está leyendo la carpeta. Espera a que termine");
        }
        if stamp(name).is_none() {
            return err("No encuentro esa copia");
        }
        let source = [Some(self.copies()), self.second()?]
            .into_iter()
            .flatten()
            .map(|f| f.join(name))
            .find(|f| f.is_file())
            .ok_or_else(|| Error::new("No encuentro esa copia"))?;
        check(&source)?;
        let mut db = self.db();
        let before = self.copies().join(save(&db, &self.copies())?);
        let swap = |db: &mut Connection| -> Result<()> {
            db.restore("main", &source, None::<fn(rusqlite::backup::Progress)>)?;
            prepare(db)?;
            keep_current(db, &before)
        };
        if let Err(e) = swap(&mut db) {
            db.restore("main", &before, None::<fn(rusqlite::backup::Progress)>)?;
            prepare(&db)?;
            return err(format!("La biblioteca se queda como estaba: {e}"));
        }
        drop(db);
        prune(&self.copies())?;
        self.tell(
            None,
            Some(format!("Has vuelto a la copia del {}.", label(name))),
        );
        Ok(json!({ "ok": true }))
    }
}
/// Esto no vuelve atrás: un móvil olvidado seguiría entrando, y lo ya importado parecería nuevo.
fn keep_current(db: &Connection, before: &Path) -> Result<()> {
    db.execute("ATTACH ? AS was", [before.to_string_lossy()])?;
    let done = db.execute_batch(
        "BEGIN;
         DELETE FROM main.devices; INSERT INTO main.devices SELECT * FROM was.devices;
         INSERT OR IGNORE INTO main.imports SELECT * FROM was.imports;
         DELETE FROM main.settings WHERE key IN ('backup', 'app');
         INSERT INTO main.settings SELECT * FROM was.settings WHERE key IN ('backup', 'app');
         COMMIT;",
    );
    if done.is_err() {
        let _ = db.execute_batch("ROLLBACK");
    }
    db.execute_batch("DETACH was")?;
    Ok(done?)
}
