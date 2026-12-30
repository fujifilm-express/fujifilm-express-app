//! Conversación con la cámara en un hilo aparte. Una lectura que se corta a medias la deja sin responder hasta que se apaga,
//! así que aquí todo archivo empezado se lee hasta el final, aunque ya no haga falta. Y si no contesta, no se espera para siempre.
use crate::{
    camera::{Cameras, Device, Object},
    error::{Error, Result, err},
    util::lock,
};
use std::{
    io::Read,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering::Relaxed},
        mpsc::{Receiver, RecvTimeoutError, Sender, SyncSender, channel, sync_channel},
    },
    thread,
    time::{Duration, Instant},
};

const CHUNK: usize = 1 << 20;
const STEP: Duration = Duration::from_millis(100);

enum News {
    Seen,
    All(Vec<Object>),
}
enum Ask {
    Objects(SyncSender<Result<News>>),
    /// Los trozos del archivo; uno vacío es el final.
    Open(String, SyncSender<Result<Vec<u8>>>),
    Start(String, u32, SyncSender<Result<Option<Vec<u8>>>>),
}
pub struct Line {
    ask: Sender<Ask>,
    cancelled: Arc<AtomicBool>,
    limit: Duration,
    /// Ya no contestó una vez: no se le vuelve a esperar.
    dead: Arc<AtomicBool>,
}
impl Line {
    /// `turn` impide hablar con la cámara desde dos sitios a la vez, por ejemplo mientras acaba una lectura cancelada.
    pub fn open(
        cameras: Arc<dyn Cameras>,
        id: &str,
        turn: Arc<Mutex<()>>,
        cancelled: Arc<AtomicBool>,
        limit: Duration,
    ) -> Result<Self> {
        let (ask, asked) = channel();
        let (ready, opened) = sync_channel(1);
        let id = id.to_owned();
        thread::spawn(move || {
            let _turn = lock(&turn);
            match cameras.connect(&id) {
                Ok(device) => {
                    if ready.send(Ok(())).is_ok() {
                        serve(&*device, &asked);
                    }
                }
                Err(e) => {
                    let _ = ready.send(Err(e));
                }
            }
        });
        let line = Self {
            ask,
            cancelled,
            limit,
            dead: Arc::default(),
        };
        line.hear(&opened)?;
        Ok(line)
    }
    fn hear<T>(&self, from: &Receiver<Result<T>>) -> Result<T> {
        wait(from, &self.cancelled, &self.dead, self.limit)
    }
}
fn wait<T>(
    from: &Receiver<Result<T>>,
    cancelled: &AtomicBool,
    dead: &AtomicBool,
    limit: Duration,
) -> Result<T> {
    let started = Instant::now();
    loop {
        if cancelled.load(Relaxed) {
            return err("Cancelado");
        }
        match from.recv_timeout(STEP.min(limit)) {
            Ok(r) => return r,
            Err(RecvTimeoutError::Disconnected) => return err("Se ha cortado la conexión"),
            Err(RecvTimeoutError::Timeout) => {}
        }
        if dead.load(Relaxed) || started.elapsed() >= limit {
            dead.store(true, Relaxed);
            return err("La cámara ha dejado de responder. Apágala, enciéndela y vuelve a buscar");
        }
    }
}
fn serve(device: &dyn Device, asked: &Receiver<Ask>) {
    for a in asked {
        match a {
            Ask::Objects(to) => {
                let r = device.objects(&mut || to.send(Ok(News::Seen)).is_ok());
                let _ = to.send(r.map(News::All));
            }
            Ask::Start(id, bytes, to) => {
                let _ = to.send(device.start(&id, bytes));
            }
            Ask::Open(id, to) => {
                if let Err(e) = read(device, &id, &to) {
                    let _ = to.send(Err(e));
                }
            }
        }
    }
}
fn read(device: &dyn Device, id: &str, to: &SyncSender<Result<Vec<u8>>>) -> Result<()> {
    let mut from = device.open(id)?;
    let mut wanted = true;
    loop {
        let mut part = vec![0; CHUNK];
        let n = from.read(&mut part)?;
        part.truncate(n);
        // Si ya nadie escucha, se sigue leyendo igual hasta el final.
        wanted = wanted && to.send(Ok(part)).is_ok();
        if n == 0 {
            return Ok(());
        }
    }
}

impl Device for Line {
    fn objects(&self, seen: &mut dyn FnMut() -> bool) -> Result<Vec<Object>> {
        let (to, from) = sync_channel(256);
        let _ = self.ask.send(Ask::Objects(to));
        loop {
            match self.hear(&from)? {
                News::All(list) => return Ok(list),
                News::Seen if !seen() => return err("Cancelado"),
                News::Seen => {}
            }
        }
    }
    fn open(&self, id: &str) -> Result<Box<dyn Read>> {
        let (to, from) = sync_channel(4);
        let _ = self.ask.send(Ask::Open(id.to_owned(), to));
        let first = self.hear(&from)?;
        Ok(Box::new(File {
            from,
            part: first,
            at: 0,
            ended: false,
            cancelled: self.cancelled.clone(),
            dead: self.dead.clone(),
            limit: self.limit,
        }))
    }
    fn start(&self, id: &str, bytes: u32) -> Result<Option<Vec<u8>>> {
        let (to, from) = sync_channel(1);
        let _ = self.ask.send(Ask::Start(id.to_owned(), bytes, to));
        self.hear(&from)
    }
}
struct File {
    from: Receiver<Result<Vec<u8>>>,
    part: Vec<u8>,
    at: usize,
    ended: bool,
    cancelled: Arc<AtomicBool>,
    dead: Arc<AtomicBool>,
    limit: Duration,
}
impl Read for File {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.ended || buf.is_empty() {
            return Ok(0);
        }
        if self.part.is_empty() {
            self.ended = true;
            return Ok(0);
        }
        let n = buf.len().min(self.part.len() - self.at);
        buf[..n].copy_from_slice(&self.part[self.at..self.at + n]);
        self.at += n;
        if self.at == self.part.len() {
            self.at = 0;
            self.part = wait(&self.from, &self.cancelled, &self.dead, self.limit)
                .map_err(|e: Error| std::io::Error::other(e.message))?;
        }
        Ok(n)
    }
}
