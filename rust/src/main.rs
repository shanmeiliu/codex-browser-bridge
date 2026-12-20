#![forbid(unsafe_code)]

mod broker;
mod framing;
mod server;

use std::{io, process::ExitCode, time::Duration};

use rmcp::{ServiceExt, transport::stdio_pipes};
use tokio::net::UnixStream;

async fn shutdown_signal() {
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("Cannot register SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {},
        _ = terminate.recv() => {},
    }
}

async fn serve() -> Result<(), Box<dyn std::error::Error>> {
    let broker = broker::Broker::new(Duration::from_secs(65));
    let listener = broker.listen(&broker::socket_path()?)?;
    let startup = server::Bridge(broker).serve(stdio_pipes());
    let service = tokio::select! {
        result = startup => result?,
        () = shutdown_signal() => { listener.close().await; return Ok(()); }
    };
    eprintln!("Rust browser bridge ready. Connect and explicitly share a tab in the extension.");
    let cancel = service.cancellation_token();
    let waiting = service.waiting();
    tokio::pin!(waiting);
    tokio::select! {
        result = &mut waiting => { result?; },
        () = shutdown_signal() => { cancel.cancel(); let _ = waiting.await; }
    }
    listener.close().await;
    Ok(())
}

async fn relay(
    mut source: impl tokio::io::AsyncRead + Unpin,
    mut target: impl tokio::io::AsyncWrite + Unpin,
) -> io::Result<()> {
    while let Some(message) = framing::read(&mut source).await? {
        framing::write(&mut target, &message).await?;
    }
    Ok(())
}

async fn native_host() -> Result<(), Box<dyn std::error::Error>> {
    let socket = UnixStream::connect(broker::socket_path()?)
        .await
        .map_err(|error| {
            io::Error::new(
                error.kind(),
                format!("MCP bridge is not running; start it and reconnect: {error}"),
            )
        })?;
    let (reader, writer) = socket.into_split();
    // Both directions validate bounded native frames. Finishing either closes
    // the connection; Chrome then revokes pending approvals and tab grants.
    tokio::select! {
        result = relay(tokio::io::stdin(), writer) => result?,
        result = relay(reader, tokio::io::stdout()) => result?,
        () = shutdown_signal() => {},
    }
    Ok(())
}

fn main() -> ExitCode {
    let mode = std::env::args().nth(1).unwrap_or_default();
    if !matches!(mode.as_str(), "serve" | "native-host") {
        eprintln!("Usage: codex-browser-bridge-rs <serve|native-host>");
        return ExitCode::FAILURE;
    }
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let result = runtime.block_on(async {
        if mode == "serve" {
            serve().await
        } else {
            native_host().await
        }
    });
    // macOS stdin uses a blocking Tokio thread. Do not hang on its read during
    // signal/cancellation shutdown; returning from main terminates that thread.
    runtime.shutdown_timeout(Duration::from_millis(100));
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
