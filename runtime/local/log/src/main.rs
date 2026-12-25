//! The event log of the local Runtime: s2-lite on a folder of this computer.
//!
//! `nylorun-log <folder>` listens on a free port of 127.0.0.1 and prints one JSON line,
//! `{"ready":true,"port":n}`. s2-lite itself answers anyone who reaches its port, so every request
//! here must carry the key in `NYLORUN_LOG_KEY` as its bearer token. It ends when its standard
//! input closes, so it never outlives the Runtime that started it.

use std::{env, error::Error, path::PathBuf, sync::Arc, time::Duration};

use axum::{
    extract::{Request, State},
    http::{StatusCode, header::AUTHORIZATION},
    middleware::{Next, from_fn_with_state},
    response::Response,
};
use s2_lite::{backend::Backend, handlers};
use slatedb::object_store::local::LocalFileSystem;
use tokio::{io::AsyncReadExt, net::TcpListener};

/// Compares every byte, so the time an answer takes says nothing about the key.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |diff, (x, y)| diff | (x ^ y)) == 0
}

async fn locked(
    State(expected): State<Arc<str>>,
    request: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    match request.headers().get(AUTHORIZATION) {
        Some(given) if same(given.as_bytes(), expected.as_bytes()) => Ok(next.run(request).await),
        _ => Err(StatusCode::UNAUTHORIZED),
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let folder = PathBuf::from(env::args_os().nth(1).ok_or("usage: nylorun-log <folder>")?);
    let key = env::var("NYLORUN_LOG_KEY").unwrap_or_default();
    if key.len() < 32 {
        return Err("NYLORUN_LOG_KEY holds the key callers send, at least 32 characters".into());
    }
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();

    std::fs::create_dir_all(&folder)?;
    let settings = slatedb::Settings {
        // On a local disk a save waits for one flush, so a short interval keeps each step quick.
        flush_interval: Some(Duration::from_millis(5)),
        ..Default::default()
    };
    let db = slatedb::Db::builder("", Arc::new(LocalFileSystem::new_with_prefix(&folder)?))
        .with_settings(settings)
        .build()
        .await?;
    let backend = Backend::new(db, bytesize::ByteSize::mib(32));
    s2_lite::backend::bgtasks::spawn(&backend);

    let app = handlers::router()
        .with_state(backend.clone())
        .layer(from_fn_with_state(
            Arc::from(format!("Bearer {key}")),
            locked,
        ));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    println!(
        "{{\"ready\":true,\"port\":{}}}",
        listener.local_addr()?.port()
    );

    // An open live read never finishes by itself, so the server is dropped rather than drained.
    let (mut stdin, mut ignored) = (tokio::io::stdin(), Vec::new());
    tokio::select! {
        served = async { axum::serve(listener, app).await } => served?,
        _ = stdin.read_to_end(&mut ignored) => {}
    }
    backend.close().await?;
    Ok(())
}
