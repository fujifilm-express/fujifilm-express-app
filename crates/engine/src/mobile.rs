//! Acceso desde el móvil. Es la única parte que escucha en la red: exige siempre un dispositivo emparejado y solo atiende las rutas de `api::mobile`.
use crate::{
    api::{App, Request, Response},
    error::{Error, Result, err},
    library::Library,
    util::{hex, lock},
};
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::State,
    http,
};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    net::{Ipv4Addr, SocketAddr, UdpSocket},
    sync::{Arc, Mutex, Weak},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::oneshot;

const COOKIE: &str = "fuji_device";
const DAYS: i64 = 180;
const CODE_MS: i64 = 5 * 60_000;
const MAX_TRIES: u32 = 5;

struct Code {
    value: String,
    expires: i64,
    tries: u32,
}
pub struct Mobile {
    pub port: u16,
    stop: Mutex<Option<oneshot::Sender<()>>>,
    code: Mutex<Option<Code>>,
    pub runtime: tokio::runtime::Runtime,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}
fn digest(t: &str) -> String {
    hex(&Sha256::digest(t.as_bytes()))
}
fn random<const N: usize>() -> Result<[u8; N]> {
    let mut b = [0; N];
    getrandom::fill(&mut b).map_err(|_| Error::new("Sin números aleatorios"))?;
    Ok(b)
}

impl Mobile {
    pub fn new(port: u16) -> Result<Self> {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .max_blocking_threads(8)
            .enable_all()
            .build()?;
        Ok(Self {
            port,
            stop: Mutex::default(),
            code: Mutex::default(),
            runtime,
        })
    }
    pub fn on(&self) -> bool {
        lock(&self.stop).is_some()
    }
    pub fn power(&self, app: &Arc<App>, on: bool) -> Result<Value> {
        if !on {
            *lock(&self.stop) = None;
            *lock(&self.code) = None;
            return self.status(&app.lib);
        }
        {
            let mut stop = lock(&self.stop);
            if stop.is_none() {
                let listener = self
                    .runtime
                    .block_on(tokio::net::TcpListener::bind(SocketAddr::from((
                        Ipv4Addr::UNSPECIFIED,
                        self.port,
                    ))))
                    .map_err(|_| {
                        Error::new(format!(
                            "No puedo abrir el puerto {}. Quizá lo usa otro programa",
                            self.port
                        ))
                    })?;
                let (tx, rx) = oneshot::channel::<()>();
                let service = Router::new()
                    .fallback(serve)
                    .with_state(Arc::downgrade(app));
                // Al apagar se cortan también las conexiones abiertas: cada petición comprueba on().
                self.runtime.spawn(async move {
                    tokio::select! { _ = axum::serve(listener, service) => {}, _ = rx => {} }
                });
                *stop = Some(tx);
            }
        }
        if self.status(&app.lib)?["devices"]
            .as_array()
            .is_none_or(Vec::is_empty)
        {
            self.new_code()?;
        }
        self.status(&app.lib)
    }
    pub fn new_code(&self) -> Result<()> {
        if !self.on() {
            return err("Activa primero el acceso desde el móvil");
        }
        let value = format!("{:06}", u64::from_le_bytes(random()?) % 1_000_000);
        *lock(&self.code) = Some(Code {
            value,
            expires: now() + CODE_MS,
            tries: 0,
        });
        Ok(())
    }
    pub fn pair(&self, lib: &Library, input: &str, agent: &str) -> Result<String> {
        let mut slot = lock(&self.code);
        let Some(code) = slot
            .as_mut()
            .filter(|c| c.expires > now() && c.tries < MAX_TRIES)
        else {
            return Err(Error::status(
                403,
                "El código ha caducado. Pide otro en el ordenador",
            ));
        };
        if input.split_whitespace().collect::<String>() != code.value {
            code.tries += 1;
            return Err(Error::status(
                403,
                if code.tries < MAX_TRIES {
                    "Ese código no es correcto"
                } else {
                    "Demasiados intentos. Pide otro código en el ordenador"
                },
            ));
        }
        *slot = None; // cada código sirve para un solo dispositivo
        let token = hex(&random::<32>()?);
        let name = ["iPhone", "iPad", "Android"]
            .into_iter()
            .find(|n| agent.contains(n))
            .unwrap_or("Navegador");
        lib.db().execute(
            "INSERT INTO devices (token, name, created, seen) VALUES (?1, ?2, ?3, ?3)",
            params![digest(&token), name, now()],
        )?;
        Ok(format!(
            "{COOKIE}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={}",
            DAYS * 86400
        ))
    }
    pub fn paired(&self, lib: &Library, cookies: &str) -> bool {
        let Some(token) = cookies
            .split(';')
            .find_map(|c| c.trim().strip_prefix(COOKIE)?.strip_prefix('='))
        else {
            return false;
        };
        let db = lib.db();
        let row: Option<(i64, i64)> = db
            .query_row(
                "SELECT id, seen FROM devices WHERE token = ? AND created >= ?",
                params![digest(token), now() - DAYS * 86_400_000],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .ok()
            .flatten();
        if let Some((id, seen)) = row
            && now() - seen > 60_000
        {
            let _ = db.execute("UPDATE devices SET seen = ? WHERE id = ?", [now(), id]);
        }
        row.is_some()
    }
    pub fn forget(&self, lib: &Library, id: Option<i64>) -> Result<Value> {
        if lib.db().execute("DELETE FROM devices WHERE id = ?", [id])? == 0 {
            return err("Dispositivo desconocido");
        }
        self.status(lib)
    }
    /// Estado para la ventana del ordenador.
    pub fn status(&self, lib: &Library) -> Result<Value> {
        let code = lock(&self.code)
            .as_ref()
            .filter(|c| c.expires > now() && c.tries < MAX_TRIES)
            .map(|c| json!({ "value": c.value, "expires": c.expires }));
        let db = lib.db();
        let devices = db.prepare("SELECT id, name, seen FROM devices WHERE created >= ? ORDER BY seen DESC")?.query_map([now() - DAYS * 86_400_000],
            |r| Ok(json!({ "id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "seen": r.get::<_, i64>(2)? })))?.collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(json!({ "on": self.on(), "code": code, "devices": devices }))
    }
    pub fn network(&self) -> Value {
        // Un socket UDP «conectado» no envía nada: solo revela qué dirección se usa para salir a la red.
        let ip = UdpSocket::bind("0.0.0.0:0")
            .and_then(|s| {
                s.connect("192.0.2.1:9")?;
                s.local_addr()
            })
            .ok()
            .map(|a| a.ip())
            .filter(|i| !i.is_unspecified());
        json!({ "url": ip.map(|i| format!("http://{i}:{}", self.port)) })
    }
}

async fn serve(State(app): State<Weak<App>>, req: http::Request<Body>) -> http::Response<Body> {
    let reply = async {
        let app = app.upgrade()?;
        let (head, body) = req.into_parts();
        let text = |k: http::HeaderName| {
            head.headers
                .get(k)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned()
        };
        let mut r = Request {
            method: head.method.to_string(),
            path: head.uri.path().to_owned(),
            query: head.uri.query().unwrap_or("").to_owned(),
            body: Vec::new(),
            host: text(http::header::HOST),
            cookie: text(http::header::COOKIE),
            agent: text(http::header::USER_AGENT),
            content_type: text(http::header::CONTENT_TYPE),
        };
        match to_bytes(body, 1_000_000).await {
            Ok(b) => r.body = b.to_vec(),
            Err(_) => return Some(Response::error(413, "Demasiado grande")),
        }
        tokio::task::spawn_blocking(move || app.mobile_request(&r))
            .await
            .ok()
    }
    .await
    .unwrap_or_else(|| Response::error(500, "Error interno"));
    reply.into_http().map(Body::from)
}
