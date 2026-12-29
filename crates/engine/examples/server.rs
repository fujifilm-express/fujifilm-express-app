//! Servidor local para desarrollar y probar la interfaz en un navegador, sin la ventana de escritorio.
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::State,
    http,
};
use fuji_engine::api::{App, Request, Response};
use std::sync::Arc;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(4170);
    let data = std::env::var("FUJI_DATA")
        .map_err(|_| "Indica en FUJI_DATA la carpeta de la biblioteca")?;
    let app = tokio::task::block_in_place(|| App::new(data.as_ref(), port + 1, None))
        .map_err(|e| e.message)?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    println!("Fujifilm Express en http://localhost:{port}");
    let service = Router::new().fallback(serve).with_state(app);
    tokio::select! { r = axum::serve(listener, service) => r?, _ = tokio::signal::ctrl_c() => {} }
    std::process::exit(0);
}
async fn serve(State(app): State<Arc<App>>, req: http::Request<Body>) -> http::Response<Body> {
    let (h, body) = req.into_parts();
    let text = |k| {
        h.headers
            .get(k)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned()
    };
    let host = text(http::header::HOST);
    // Solo local: evita que otra web abierta en el navegador use esta API.
    if !["localhost", "127.0.0.1"].contains(&host.split(':').next().unwrap_or("")) {
        return Response::error(403, "Solo acceso local")
            .into_http()
            .map(Body::from);
    }
    let r = Request {
        method: h.method.to_string(),
        path: h.uri.path().into(),
        query: h.uri.query().unwrap_or("").into(),
        content_type: text(http::header::CONTENT_TYPE),
        host,
        body: to_bytes(body, 1_000_000).await.unwrap_or_default().to_vec(),
        ..Default::default()
    };
    tokio::task::spawn_blocking(move || app.desktop_request(&r))
        .await
        .unwrap_or_else(|_| Response::error(500, "Error interno"))
        .into_http()
        .map(Body::from)
}
