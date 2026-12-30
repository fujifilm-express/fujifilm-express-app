// Ventana de escritorio. La interfaz pide sus datos por un protocolo propio (fuji://) que no pasa por la red.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use fuji_engine::{
    api::{App, Native, Request, Response},
    paths,
};
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{
    Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    http::header::CONTENT_TYPE,
};

fn data_folder() -> Option<PathBuf> {
    if let Some(d) = std::env::var_os("FUJI_DATA") {
        return Some(d.into());
    }
    if cfg!(windows) {
        return Some(paths::data_folder(Path::new(&std::env::var_os(
            "LOCALAPPDATA",
        )?)));
    }
    Some(PathBuf::from(std::env::var_os("HOME")?).join(".local/share/fujifilm-express"))
}
/// Los avisos de fuera de la interfaz van en el idioma del sistema.
fn say(es: &'static str, en: &'static str) -> &'static str {
    if paths::spanish() { es } else { en }
}
fn fatal(message: &str) -> ! {
    rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title("Fujifilm Express")
        .set_description(message)
        .show();
    std::process::exit(1)
}

/// Se ha pedido cerrar y la interfaz está guardando lo que quede a medias. Si no contesta, el segundo intento cierra.
static LEAVING: AtomicBool = AtomicBool::new(false);

/// Los botones y el arrastre de la barra, que dibuja la interfaz (`ui/window-bar.js`). Contesta si está maximizada.
fn window(w: &WebviewWindow, what: &str) -> tauri::Result<Response> {
    match what {
        "minimize" => w.minimize()?,
        "maximize" if w.is_maximized()? => w.unmaximize()?,
        "maximize" => w.maximize()?,
        "drag" => w.start_dragging()?,
        "close" => w.close()?,
        // La interfaz contesta al aviso de cierre: todo guardado, o el usuario prefiere quedarse.
        "leave" => w.destroy()?,
        "stay" => LEAVING.store(false, Ordering::Relaxed),
        "state" => {}
        _ => return Ok(Response::error(400, "Petición no válida")),
    }
    Ok(Response::json(
        200,
        &serde_json::json!({ "maximized": w.is_maximized()? }),
    ))
}

fn main() {
    let run = tauri::Builder::default()
        // Una segunda apertura trae al frente la ventana que ya existe.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .register_asynchronous_uri_scheme_protocol("fuji", |ctx, req, reply| {
            let Some(app) = ctx
                .app_handle()
                .try_state::<Arc<App>>()
                .map(|a| a.inner().clone())
            else {
                return reply.respond(Response::error(503, "Arrancando").into_http());
            };
            let r = Request {
                method: req.method().to_string(),
                path: req.uri().path().to_owned(),
                query: req.uri().query().unwrap_or("").to_owned(),
                content_type: req
                    .headers()
                    .get(CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_owned(),
                body: req.into_body(),
                ..Default::default()
            };
            // Aparte de las demás: mover la ventana no puede esperar a que acabe una exportación.
            if r.path == "/window" {
                let reply_with = match (
                    ctx.app_handle().get_webview_window("main"),
                    serde_json::from_slice::<String>(&r.body),
                ) {
                    (Some(w), Ok(what)) => {
                        window(&w, &what).unwrap_or_else(|e| Response::error(500, &e.to_string()))
                    }
                    _ => Response::error(400, "Petición no válida"),
                };
                return reply.respond(reply_with.into_http());
            }
            app.clone()
                .spawn(move || reply.respond(app.desktop_request(&r).into_http()));
        })
        .setup(|tauri| {
            let data = data_folder().unwrap_or_else(|| {
                fatal(say(
                    "No encuentro la carpeta de datos de tu usuario.",
                    "I can't find your user data folder.",
                ))
            });
            let (handle, owner) = (tauri.handle().clone(), tauri.handle().clone());
            let native = Native {
                // Con la ventana como dueña, el selector no puede quedarse detrás de ella.
                pick_folder: Box::new(move || {
                    let dialog = rfd::FileDialog::new();
                    match owner.get_webview_window("main") {
                        Some(w) => dialog.set_parent(&w).pick_folder(),
                        None => dialog.pick_folder(),
                    }
                }),
                quit: Box::new(move || handle.exit(0)),
            };
            let app = App::new(&data, 4171, Some(native)).unwrap_or_else(|e| {
                fatal(&format!(
                    "{}: {e}",
                    say("No puedo abrir la biblioteca", "I can't open the library")
                ))
            });
            tauri.manage(app);
            let window = WebviewWindowBuilder::new(
                tauri,
                "main",
                WebviewUrl::CustomProtocol("fuji://localhost/".parse()?),
            )
            .title(concat!("Fujifilm Express ", env!("CARGO_PKG_VERSION")))
            .inner_size(1400., 900.)
            .min_inner_size(900., 600.)
            .maximized(true)
            // Sin la barra de Windows; la sombra conserva el borde y las esquinas.
            .decorations(false)
            .shadow(true)
            // El `--bg` de la interfaz: sin él, la ventana sale en blanco hasta que se pinta la página.
            .background_color(tauri::window::Color(0x16, 0x16, 0x16, 0xff))
            .on_navigation(|u| u.scheme() == "fuji" || u.host_str() == Some("fuji.localhost"))
            .build()?;
            #[cfg(windows)]
            paths::taskbar_icon(
                window.hwnd()?.0 as isize,
                tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID,
            );
            #[cfg(not(windows))]
            let _ = window;
            Ok(())
        })
        .on_window_event(|w, e| {
            let WindowEvent::CloseRequested { api, .. } = e else {
                return;
            };
            if w.state::<Arc<App>>().busy() {
                let answer = rfd::MessageDialog::new()
                    .set_title("Fujifilm Express")
                    .set_description(say(
                        "Hay una importación en marcha. ¿Cerrar y detenerla?",
                        "An import is in progress. Close and stop it?",
                    ))
                    .set_buttons(rfd::MessageButtons::YesNo)
                    .show();
                if answer != rfd::MessageDialogResult::Yes {
                    return api.prevent_close();
                }
            }
            if !LEAVING.swap(true, Ordering::Relaxed)
                && let Some(page) = w.app_handle().get_webview_window(w.label())
                && page.eval("dispatchEvent(new Event('leave-app'))").is_ok()
            {
                api.prevent_close();
            }
        })
        .run(tauri::generate_context!());
    if let Err(e) = run {
        fatal(&format!(
            "{}: {e}",
            say(
                "No he podido abrir la ventana",
                "I couldn't open the window"
            )
        ));
    }
}
