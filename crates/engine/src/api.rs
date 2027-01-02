//! Rutas de la app. La ventana de escritorio las llama sin pasar por la red; el móvil, por `mobile.rs`.
use crate::{
    canvas::Canvas,
    collection,
    darkroom::Darkroom,
    editors,
    error::{Error, Result, err},
    importer::Importer,
    library::Library,
    mobile::Mobile,
    paths,
    presets::{self, Presets},
    recipe::Recipe,
    update, xraw,
};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

#[derive(Default, Debug)]
pub struct Request {
    pub method: String,
    pub path: String,
    pub query: String,
    pub body: Vec<u8>,
    pub host: String,
    pub cookie: String,
    pub agent: String,
    pub content_type: String,
}
pub struct Response {
    pub status: u16,
    pub kind: &'static str,
    pub cache: &'static str,
    pub cookie: Option<String>,
    pub body: Vec<u8>,
}
impl Response {
    pub fn error(status: u16, message: &str) -> Self {
        Self::json(status, &json!({ "error": message }))
    }
    pub fn json(status: u16, v: &Value) -> Self {
        Self {
            status,
            kind: "application/json",
            cache: "no-cache",
            cookie: None,
            body: v.to_string().into_bytes(),
        }
    }
    /// Un archivo o una imagen.
    fn data(kind: &'static str, cache: &'static str, body: Vec<u8>) -> Self {
        Self {
            status: 200,
            kind,
            cache,
            cookie: None,
            body,
        }
    }
    fn jpeg(cache: &'static str, body: Vec<u8>) -> Self {
        Self::data("image/jpeg", cache, body)
    }
    pub fn into_http(self) -> axum::http::Response<Vec<u8>> {
        let mut b = axum::http::Response::builder()
            .status(self.status)
            .header("Content-Type", self.kind)
            .header("Cache-Control", self.cache)
            .header("X-Content-Type-Options", "nosniff");
        if let Some(c) = self.cookie {
            b = b.header("Set-Cookie", c);
        }
        b.body(self.body).unwrap_or_default()
    }
}

impl From<Result<Response>> for Response {
    fn from(made: Result<Response>) -> Self {
        made.unwrap_or_else(|e| Self::error(e.status, &e.message))
    }
}
/// La dirección lleva la versión de la foto o del estilo: nunca cambia lo que devuelve.
const FOREVER: &str = "private, max-age=31536000, immutable";
/// La imagen que el móvil enseña y la que descarga son la misma.
const A_WHILE: &str = "private, max-age=600";

macro_rules! files { ($($name:literal),* $(,)?) => { &[$(($name, include_bytes!(concat!("../../../ui/", $name)) as &[u8])),*] } }
const DESKTOP: &[(&str, &[u8])] = files![
    "index.html",
    "app.js",
    "gallery.js",
    "planner-view.js",
    "recipe-editor.js",
    "albums-view.js",
    "window-bar.js",
    "chosen.js",
    "export-view.js",
    "caption.js",
    "copy-edit.js",
    "photo-menu.js",
    "rating.js",
    "dropper.js",
    "find-tool.js",
    "dom.js",
    "num.js",
    "net.js",
    "i18n.js",
    "en.js",
    "options.js",
    "filter.js",
    "collection-view.js",
    "develop.js",
    "masks.js",
    "masks-view.js",
    "retouch-view.js",
    "retouch-zoom.js",
    "retouch-paint.js",
    "histogram.js",
    "film-strip.js",
    "spread-view.js",
    "sliders.js",
    "detail.js",
    "double.js",
    "double-view.js",
    "haze.js",
    "heal.js",
    "heal-view.js",
    "auto-light.js",
    "level.js",
    "focus-point.js",
    "base.css",
    "retouch.css",
    "color-mix.js",
    "focus.js",
    "mix-view.js",
    "tone-curve.js",
    "crop-view.js",
    "curve-view.js",
    "tone-range.js",
    "tone-soft.js",
    "looks-view.js",
    "loupe-zoom.js",
    "compare-view.js",
    "ask.js",
    "side-filters.js",
    "shortcuts.js",
    "before-after.js",
    "splash.js",
    "split.js",
    "card-size.js",
    "backup-view.js",
    "xraw-view.js",
    "import-view.js",
    "recipe-view.js",
    "phone-view.js",
    "update-view.js",
    "canvas.js",
    "canvas-view.js",
    "story-guide.js",
    "editors-view.js",
    "camera-view.js",
    "darkroom-view.js",
    "darkroom-recipe.js",
    "darkroom.css",
    "raw-view.js",
    "retouch-strips.js",
    "retouch-worker.js",
    "recipe-groups.js",
    "recipes-side.js",
    "filter-bar.js",
    "icons.js",
    "layout.js",
    "layouts-view.js",
    "layout-editor.js",
    "layout-save.js",
    "layout-tray.js",
    "layout-templates.js",
    "carry.js",
    "layout-preview.js",
    "layout-text.js",
    "fonts/modern.ttf",
    "fonts/heavy.ttf",
    "fonts/poster.ttf",
    "fonts/serif.ttf",
    "fonts/typewriter.ttf",
    "fonts/hand.ttf",
    "layout-export.js",
    "layout.css",
    "style.css"
];
const PHONE: &[(&str, &[u8])] = files![
    "mobile.html",
    "mobile.js",
    "mobile-pages.js",
    "mobile-recipes.js",
    "mobile-viewer.js",
    "ask.js",
    "dom.js",
    "num.js",
    "net.js",
    "i18n.js",
    "en.js",
    "base.css",
    "mobile.css",
    "filter.js",
    "options.js",
    "collection-view.js",
    "recipe-view.js",
    "canvas.js",
    "canvas-view.js",
    "story-guide.js",
    "recipe-groups.js",
    "layout.js",
    "layouts-view.js",
    "icons.js",
    "layout-editor.js",
    "layout-save.js",
    "layout-tray.js",
    "layout-templates.js",
    "carry.js",
    "layout-preview.js",
    "layout-text.js",
    "exports-view.js",
    "zip.js",
    "caption.js",
    "fonts/modern.ttf",
    "fonts/heavy.ttf",
    "fonts/poster.ttf",
    "fonts/serif.ttf",
    "fonts/typewriter.ttf",
    "fonts/hand.ttf",
    "layout.css"
];
fn file(set: &[(&str, &'static [u8])], path: &str) -> Option<Response> {
    let name = if path == "/" { set[0].0 } else { &path[1..] };
    let body = set.iter().find(|f| f.0 == name)?.1;
    let kind = match name.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("ttf") => "font/ttf",
        _ => "text/javascript; charset=utf-8",
    };
    // Las fuentes no cambian entre versiones y en el móvil llegan por la wifi.
    let cache = if kind == "font/ttf" {
        "private, max-age=2592000"
    } else {
        "no-cache"
    };
    Some(Response::data(kind, cache, body.to_vec()))
}

/// Lo que solo puede hacer la ventana de escritorio.
pub struct Native {
    pub pick_folder: Box<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    pub quit: Box<dyn Fn() + Send + Sync>,
}
pub struct App {
    pub lib: Arc<Library>,
    importer: Arc<Importer>,
    presets: Presets,
    darkroom: Darkroom,
    pub mobile: Mobile,
    native: Option<Native>,
    updates: PathBuf,
}

impl App {
    pub fn new(data: &Path, mobile_port: u16, native: Option<Native>) -> Result<Arc<Self>> {
        let lib = Arc::new(Library::open(data)?);
        lib.send_copy_later();
        Ok(Arc::new(Self {
            lib,
            importer: Arc::default(),
            presets: Presets::new(
                Box::new(presets::System),
                data.join("camera-backups"),
                Duration::from_millis(100),
            ),
            darkroom: Darkroom::new(
                Box::new(presets::System),
                Duration::from_millis(100),
                Duration::from_secs(40),
            ),
            mobile: Mobile::new(mobile_port)?,
            native,
            updates: data.join("updates"),
        }))
    }
    /// Atiende trabajo en unos pocos hilos: cada foto en grande ocupa bastante memoria.
    pub fn spawn(&self, work: impl FnOnce() + Send + 'static) {
        self.mobile.runtime.spawn_blocking(work);
    }
    /// Hay una copia o una escritura en la cámara en marcha: conviene avisar antes de cerrar.
    pub fn busy(&self) -> bool {
        self.importer.busy() || self.presets.busy() || self.darkroom.busy()
    }

    /// C1–C7 y el revelado usan la misma conexión: antes de leer o escribir se suelta la otra.
    fn camera(&self) -> &Presets {
        self.darkroom.close();
        &self.presets
    }

    pub fn desktop_request(self: &Arc<Self>, r: &Request) -> Response {
        self.answer(r, DESKTOP, Self::desktop_image, |b| self.desktop(r, b))
    }
    pub fn mobile_request(self: &Arc<Self>, r: &Request) -> Response {
        if !self.mobile.on() {
            return Response::error(503, "El acceso desde el móvil está desactivado");
        }
        // Solo por dirección IP: un dominio ajeno que apunte a esta máquina no puede usar la API.
        let host = r.host.rsplit_once(':').map_or(r.host.as_str(), |h| h.0);
        if host != "localhost" && host.parse::<std::net::Ipv4Addr>().is_err() {
            return Response::error(403, "Entra con la dirección que muestra el ordenador");
        }
        let open = r.path == "/api/pair" || (r.method == "GET" && file(PHONE, &r.path).is_some());
        if !open && !self.mobile.paired(&self.lib, &r.cookie) {
            return Response::error(401, "Este móvil no está emparejado");
        }
        if r.method == "POST" && r.path == "/api/pair" {
            return self.pair(r).into();
        }
        self.answer(r, PHONE, Self::phone_image, |b| self.phone(r, b))
    }
    fn pair(&self, r: &Request) -> Result<Response> {
        let code = serde_json::from_slice::<Value>(&r.body)
            .ok()
            .filter(|_| r.content_type.starts_with("application/json"));
        let code = code.as_ref().and_then(|c| c["code"].as_str()).unwrap_or("");
        let cookie = self.mobile.pair(&self.lib, code, &r.agent)?;
        Ok(Response {
            cookie: Some(cookie),
            ..Response::json(200, &json!({ "ok": true }))
        })
    }

    /// Lo que solo pide la ventana y no es JSON.
    fn desktop_image(&self, r: &Request, b: &Value) -> Result<Option<Response>> {
        let ask = |k| query(&r.query, k);
        Ok(Some(match r.path.as_str() {
            "/select" => {
                let map = self.lib.selection(&ask("id"), &ask("what"))?;
                Response::data("application/octet-stream", "no-store", map)
            }
            "/raw" => {
                // Con `ahead` solo se prepara: no hay nada que enseñar todavía.
                let print = if b["ahead"] == true {
                    self.lib.raw_ahead(&ask("id"))?;
                    Vec::new()
                } else {
                    self.lib
                        .raw_base(&ask("id"), &b["light"], b["whole"] == true)?
                };
                Response::data("application/octet-stream", "no-store", print)
            }
            "/darkroom" => Response::jpeg("no-store", self.darkroom.shown().to_vec()),
            "/export" => self.exported(r)?,
            _ => return Ok(None),
        }))
    }
    /// Las imágenes que se hacen para el móvil. En el ordenador no se guarda nada.
    fn phone_image(&self, r: &Request, _: &Value) -> Result<Option<Response>> {
        let ask = |k| query(&r.query, k);
        Ok(Some(match r.path.as_str() {
            "/canvas" => {
                let make: Value = serde_json::from_str(&ask("make"))?;
                let (_, body) = self.lib.canvas_jpeg(&make)?;
                self.lib.mark_out(Canvas::photos(&make))?;
                Response::jpeg(A_WHILE, body)
            }
            "/layout" => {
                let n = |k| serde_json::from_str(&ask(k)).unwrap_or(Value::Null);
                let (layout, _, page, body) = self.lib.layout_page(&n("id"), &n("page"))?;
                self.lib.mark_out(layout.photos_on(page))?;
                Response::jpeg(A_WHILE, body)
            }
            "/look" => {
                let look = ask("look").parse().unwrap_or(0);
                Response::jpeg(FOREVER, self.lib.look_preview(&ask("photo"), look)?)
            }
            "/export" => self.exported(r)?,
            _ => return Ok(None),
        }))
    }
    fn exported(&self, r: &Request) -> Result<Response> {
        let small = !query(&r.query, "small").is_empty();
        let body = self.lib.exported(&query(&r.query, "id"), small)?;
        Ok(Response::jpeg(A_WHILE, body))
    }

    /// Un archivo de la interfaz, una imagen o el JSON de una ruta.
    fn answer(
        &self,
        r: &Request,
        files: &[(&str, &'static [u8])],
        image: impl FnOnce(&Self, &Request, &Value) -> Result<Option<Response>>,
        route: impl FnOnce(&Value) -> Result<Option<Value>>,
    ) -> Response {
        let missing = || Error::status(404, "No existe");
        let run = || -> Result<Response> {
            let mut body = Value::Null;
            if r.method == "GET" {
                if r.path.starts_with('/')
                    && let Some(f) = file(files, &r.path)
                {
                    return Ok(f);
                }
                if let Some((kind, id)) =
                    r.path.strip_prefix("/img/").and_then(|p| p.split_once('/'))
                {
                    let body = self.lib.preview(id, kind)?.ok_or_else(missing)?;
                    return Ok(Response::jpeg(FOREVER, body));
                }
            }
            if r.method == "POST" {
                if !r.content_type.starts_with("application/json") {
                    return Err(Error::status(415, "Se espera JSON"));
                }
                body = serde_json::from_slice(&r.body)?;
            }
            if let Some(made) = image(self, r, &body)? {
                return Ok(made);
            }
            Ok(Response::json(200, &route(&body)?.ok_or_else(missing)?))
        };
        run().into()
    }

    /// Lo único que puede hacer un móvil emparejado: ni carpetas, ni exportar, ni abrir programas.
    fn phone(&self, r: &Request, b: &Value) -> Result<Option<Value>> {
        let lib = &self.lib;
        Ok(Some(match (r.method.as_str(), r.path.as_str()) {
            ("GET", "/api/photos") => {
                let root = lib.scan_state().root.clone();
                let mut v = lib.list(root.as_deref())?;
                v["open"] = json!(root.is_some());
                if let Some(o) = v.as_object_mut() {
                    o.remove("root");
                    o.remove("edited");
                }
                v
            }
            ("GET", "/api/slots") => lib.slots()?,
            ("POST", "/api/rate") => lib.rate(b)?,
            ("POST", "/api/albums") => {
                collection::save_album(&lib.db(), &json!({ "name": b["name"] }))?
            }
            ("POST", "/api/albums/photos") => collection::set_album(&mut lib.db(), b)?,
            ("POST", "/api/tags") => collection::set_tag(&mut lib.db(), b)?,
            ("POST", "/api/recipes") => lib.save_recipe(&b["name"], &b["settings"], None)?,
            ("GET", "/api/looks") => lib.looks()?,
            ("GET", "/api/look") => lib.look_of(&query(&r.query, "photo"))?,
            ("POST", "/api/edit") => lib.save_edit(b["id"].as_str().unwrap_or(""), &b["edit"])?,
            ("POST", "/api/edit/paste") => lib.paste_look(b)?,
            ("GET", "/api/exports") => lib.exports()?,
            ("GET", "/api/caption") => lib.caption()?,
            ("POST", "/api/caption") => lib.save_caption(b)?,
            ("GET", "/api/layouts") => lib.layouts()?,
            ("POST", "/api/layouts") => lib.save_layout(b)?,
            ("POST", "/api/layouts/delete") => lib.delete_layout(b)?,
            ("POST", "/api/templates") => lib.save_template(b)?,
            ("POST", "/api/templates/delete") => lib.delete_template(b)?,
            _ => return Ok(None),
        }))
    }

    /// Descarga y verifica una versión nueva, y cierra la app para que el instalador la sustituya.
    fn install_update(self: &Arc<Self>, version: &str) -> Result<()> {
        let folder = update::installed_in()
            .filter(|_| self.native.is_some())
            .ok_or_else(|| Error::new("Esta copia no está instalada: descarga la versión nueva"))?;
        if !update::is_newer(version, update::CURRENT) {
            return err("Ya tienes esa versión o una posterior");
        }
        let setup = update::download(version, &self.updates)?;
        // Se comprueba después de descargar: ha podido empezar mientras tanto.
        if self.busy() {
            return err(
                "Hay una importación o una escritura en la cámara en marcha. Espera a que termine para actualizar",
            );
        }
        update::launch(&setup, &folder)?;
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(600)); // para que la respuesta llegue a la ventana
            if let Some(n) = &me.native {
                (n.quit)();
            }
        });
        Ok(())
    }

    fn desktop(self: &Arc<Self>, r: &Request, b: &Value) -> Result<Option<Value>> {
        let (lib, ok) = (&self.lib, json!({ "ok": true }));
        let root = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(paths::root);
        let need = |v: &Value| root(v).ok_or_else(|| Error::new("Abre primero una carpeta"));
        Ok(Some(match (r.method.as_str(), r.path.as_str()) {
            ("GET", "/api/app") => json!({
                "native": self.native.is_some(), "version": update::CURRENT, "system": std::env::consts::OS, "installed": update::installed_in().is_some()
            }),
            ("POST", "/api/pick-folder") => {
                json!({ "path": self.native.as_ref().and_then(|n| (n.pick_folder)()).map(|p| paths::show(&p)) })
            }
            ("GET", "/api/update") => update::check()?,
            ("POST", "/api/update/install") => {
                self.install_update(b["version"].as_str().unwrap_or(""))?;
                ok
            }
            ("GET", "/api/status") => lib.status(),
            ("GET", "/api/photos") => lib.list(root(&json!(query(&r.query, "root"))).as_deref())?,
            ("GET", "/api/focus") => lib.focus(&query(&r.query, "photo"))?,
            ("POST", "/api/scan") => lib.start_scan(b["path"].as_str().unwrap_or(""))?,
            ("POST", "/api/rate") => lib.rate(b)?,
            ("POST", "/api/trash") => lib.trash(b, paths::recyclable, paths::recycle)?,
            ("POST", "/api/recipe") => lib.name_recipe(b)?,
            ("GET", "/api/slots") => lib.slots()?,
            ("POST", "/api/slot") => lib.set_slot(b)?,
            ("POST", "/api/slots/fill") => lib.fill_slots(&need(&b["root"])?)?,
            ("POST", "/api/recipes") => {
                lib.save_recipe(&b["name"], &b["settings"], b["replaces"].as_str())?
            }
            ("POST", "/api/albums") => collection::save_album(&lib.db(), b)?,
            ("POST", "/api/albums/delete") => collection::delete_album(&lib.db(), b)?,
            ("POST", "/api/albums/photos") => collection::set_album(&mut lib.db(), b)?,
            ("POST", "/api/tags") => collection::set_tag(&mut lib.db(), b)?,
            ("POST", "/api/edit") => lib.save_edit(b["id"].as_str().unwrap_or(""), &b["edit"])?,
            ("POST", "/api/edit/paste") => lib.paste_look(b)?,
            ("GET", "/api/looks") => lib.looks()?,
            ("POST", "/api/looks") => lib.save_look(b)?,
            ("POST", "/api/looks/delete") => lib.delete_look(b)?,
            ("POST", "/api/export-jpeg") => lib.export_photo(b)?,
            ("POST", "/api/export-canvas") => lib.export_canvas(b)?,
            ("GET", "/api/layouts") => lib.layouts()?,
            ("POST", "/api/layouts") => lib.save_layout(b)?,
            ("POST", "/api/layouts/delete") => lib.delete_layout(b)?,
            ("POST", "/api/templates") => lib.save_template(b)?,
            ("POST", "/api/templates/delete") => lib.delete_template(b)?,
            ("POST", "/api/export-layout") => lib.export_layout(b)?,
            ("POST", "/api/export") => lib.export_xmp(&need(&b["root"])?, None)?,
            ("GET", "/api/editors") => json!(
                editors::installed()
                    .iter()
                    .map(|e| json!({ "id": e.id, "name": e.name }))
                    .collect::<Vec<_>>()
            ),
            ("POST", "/api/send") => lib.send(&need(&b["root"])?, b)?,
            ("POST", "/api/edited") => lib.set_edited_folder(b["path"].as_str().unwrap_or(""))?,
            ("GET", "/api/edited/suggest") => json!({ "path": lib.suggest_edited() }),
            ("POST", "/api/edited/check") => json!({ "changed": lib.watch_edited()? }),
            ("POST", "/api/open") => {
                paths::open(&lib.file(b["id"].as_str().unwrap_or(""))?)?;
                ok
            }
            // Solo carpetas: con un archivo, Windows lo ejecutaría.
            ("GET", "/api/exports") => lib.exports()?,
            ("GET", "/api/caption") => lib.caption()?,
            ("POST", "/api/caption") => lib.save_caption(b)?,
            ("POST", "/api/exports/open") => {
                let file = lib.export_file(&b["id"].to_string())?;
                paths::open(file.parent().unwrap_or(&file))?;
                ok
            }
            ("POST", "/api/open-folder") => {
                paths::open(&paths::require_folder(
                    b["path"].as_str().unwrap_or(""),
                    "la carpeta de exportación",
                )?)?;
                ok
            }
            ("POST", "/api/darkroom/load") => {
                if self.presets.busy() {
                    return err("La cámara está ocupada con C1–C7. Espera a que termine");
                }
                let id = b["id"].as_str().unwrap_or("");
                self.darkroom.load(id, &lib.raf(id)?)?
            }
            ("POST", "/api/darkroom/render") => {
                let id = b["id"].as_str().unwrap_or("");
                self.darkroom.render(id, b, false, |_, _| Ok(Value::Null))?
            }
            ("POST", "/api/darkroom/save") => lib.save_developed(&self.darkroom, b)?,
            ("GET", "/api/darkroom/report") => self.darkroom.report(),
            ("POST", "/api/darkroom/close") => {
                self.darkroom.close();
                ok
            }
            ("GET", "/api/camera") => self.camera().read(lib)?,
            ("GET", "/api/camera/seen") => self.presets.compare(lib)?,
            ("GET", "/api/camera/progress") => self.presets.progress(),
            ("POST", "/api/camera/write") => self.camera().write(lib, &b["slots"])?,
            ("POST", "/api/camera/take") => lib.take_recipes(b)?,
            ("GET", "/api/camera/backups") => self.presets.backups()?,
            ("POST", "/api/camera/restore") => {
                self.camera().restore(b["backup"].as_str().unwrap_or(""))?
            }
            ("GET", "/api/backups") => lib.backups()?,
            ("GET", "/api/backups/status") => lib.backup_status(),
            ("POST", "/api/backups") => lib.backup_now()?,
            ("POST", "/api/backups/folder") => {
                lib.set_backup_folder(b["path"].as_str().unwrap_or(""))?
            }
            ("POST", "/api/backups/restore") => {
                if self.busy() {
                    return err("Hay una importación o una escritura en la cámara en marcha");
                }
                lib.restore_backup(b["name"].as_str().unwrap_or(""))?
            }
            ("GET", "/api/xraw") => xraw::status()?,
            ("POST", "/api/xraw/launch") => {
                xraw::launch()?;
                ok
            }
            ("POST", "/api/xraw/send") => {
                let wanted = b["signatures"]
                    .as_array()
                    .ok_or_else(|| Error::new("Datos no válidos"))?;
                let list = lib.list(root(&b["root"]).as_deref())?;
                let chosen: Vec<(String, Recipe)> = list["recipes"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|x| wanted.contains(&x["signature"]))
                    .filter_map(|x| {
                        Some((
                            x["name"].as_str()?.to_owned(),
                            x["settings"].as_object()?.clone(),
                        ))
                    })
                    .collect();
                xraw::send(&chosen)?
            }
            ("GET", "/api/cards") => self.importer.sources(),
            ("GET", "/api/import") => self.importer.state(),
            ("POST", "/api/import/read") => self.importer.read(lib, b)?,
            ("POST", "/api/import/start") => {
                self.importer
                    .start(lib, &b["days"], b["again"] == true, b["gone"] == true)?
            }
            ("POST", "/api/import/cancel") => self.importer.cancel(),
            ("GET", "/api/mobile") => self.mobile.status(lib)?,
            ("GET", "/api/mobile/network") => self.mobile.network(),
            ("POST", "/api/mobile/power") => self.mobile.power(self, b["on"] == true)?,
            ("POST", "/api/mobile/code") => {
                self.mobile.new_code()?;
                self.mobile.status(lib)?
            }
            ("POST", "/api/mobile/forget") => self.mobile.forget(lib, b["id"].as_i64())?,
            _ => return Ok(None),
        }))
    }
}

/// Valor de un parámetro de la URL, sin codificar.
fn query(q: &str, key: &str) -> String {
    let raw = q
        .split('&')
        .find_map(|p| p.strip_prefix(key)?.strip_prefix('='))
        .unwrap_or("")
        .replace('+', " ");
    let (mut out, b, mut i) = (Vec::new(), raw.as_bytes(), 0);
    while i < b.len() {
        match raw
            .get(i + 1..i + 3)
            .filter(|_| b[i] == b'%')
            .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            Some(v) => {
                out.push(v);
                i += 3;
            }
            None => {
                out.push(b[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
