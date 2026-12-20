use std::{
    fs, io,
    os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::{
    net::{UnixListener, UnixStream},
    sync::{Semaphore, mpsc, oneshot},
    task::JoinHandle,
};
use tokio_util::{codec::LengthDelimitedCodec, sync::CancellationToken};
use uuid::Uuid;

use crate::framing::{MAX_FRAME, encode, invalid};

type Reply = Result<Value, String>;
struct Job {
    message: Value,
    reply: oneshot::Sender<Reply>,
}
#[derive(Clone)]
struct Peer {
    id: Uuid,
    jobs: mpsc::Sender<Job>,
    cancel: CancellationToken,
}
#[derive(Clone)]
pub struct Broker {
    peer: Arc<Mutex<Option<Peer>>>,
    capacity: Arc<Semaphore>,
    timeout: Duration,
}

pub struct Listener {
    path: PathBuf,
    stop: CancellationToken,
    task: Option<JoinHandle<()>>,
}
impl Drop for Listener {
    fn drop(&mut self) {
        self.stop.cancel();
        if let Some(task) = &self.task {
            task.abort();
        }
        // Only the listener that successfully bound this path owns cleanup.
        let _ = fs::remove_file(&self.path);
    }
}
impl Listener {
    pub async fn close(mut self) {
        self.stop.cancel();
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}

pub fn socket_path() -> io::Result<PathBuf> {
    let state = match std::env::var_os("BROWSER_BRIDGE_STATE_DIR") {
        Some(path) => PathBuf::from(path),
        None => PathBuf::from(std::env::var_os("HOME").ok_or_else(|| invalid("HOME is unset"))?)
            .join(".local/share/codex-browser-bridge"),
    };
    if !state.is_absolute() {
        return Err(invalid("BROWSER_BRIDGE_STATE_DIR must be absolute"));
    }
    Ok(state.join("bridge.sock"))
}

impl Broker {
    pub fn new(timeout: Duration) -> Self {
        Self {
            peer: Arc::new(Mutex::new(None)),
            capacity: Arc::new(Semaphore::new(1)),
            timeout,
        }
    }
    pub fn connected(&self) -> bool {
        self.peer
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|p| !p.cancel.is_cancelled())
    }
    pub fn listen(&self, path: &Path) -> io::Result<Listener> {
        if path.as_os_str().len() > 100 {
            return Err(invalid("Bridge socket path exceeds 100 bytes"));
        }
        let directory = path
            .parent()
            .ok_or_else(|| invalid("Missing socket directory"))?;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(directory)?;
        let metadata = fs::symlink_metadata(directory)?;
        if !metadata.is_dir() || metadata.uid() != rustix::process::getuid().as_raw() {
            return Err(invalid(
                "Bridge directory must be owned by this user and must not be a symlink",
            ));
        }
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))?;
        // Never unlink a pre-existing socket, including after a failed bind.
        let listener = UnixListener::bind(path)?;
        if let Err(error) = fs::set_permissions(path, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_file(path);
            return Err(error);
        }
        let stop = CancellationToken::new();
        let shutdown = stop.clone();
        let broker = self.clone();
        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    () = shutdown.cancelled() => break,
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { break };
                        let mut current = broker.peer.lock().unwrap();
                        if current.is_some() { continue; }
                        let (jobs, receiver) = mpsc::channel(1);
                        let peer = Peer { id: Uuid::new_v4(), jobs, cancel: shutdown.child_token() };
                        *current = Some(peer.clone());
                        let shared = broker.peer.clone();
                        tokio::spawn(async move {
                            serve_peer(stream, receiver, &peer.cancel).await;
                            peer.cancel.cancel();
                            let mut current = shared.lock().unwrap();
                            if current.as_ref().is_some_and(|p| p.id == peer.id) { *current = None; }
                        });
                    }
                }
            }
            if let Some(peer) = broker.peer.lock().unwrap().take() {
                peer.cancel.cancel();
            }
        });
        Ok(Listener {
            path: path.to_owned(),
            stop,
            task: Some(task),
        })
    }
    pub async fn request(
        &self,
        method: &str,
        params: Value,
        cancelled: CancellationToken,
    ) -> Reply {
        let _permit = self
            .capacity
            .try_acquire()
            .map_err(|_| "Browser busy; only one request may be active")?;
        let peer = self.peer.lock().unwrap().clone().filter(|p| !p.cancel.is_cancelled())
            .ok_or("Browser not connected. Start this MCP server, then click Connect in the extension.")?;
        if cancelled.is_cancelled() {
            return Err("Request cancelled".into());
        }
        let message = json!({"id": Uuid::new_v4().to_string(), "method":method, "params":params});
        encode(&message).map_err(|e| e.to_string())?;
        let (reply, response) = oneshot::channel();
        // Dropping a handler (including SDK cancellation) closes the browser port,
        // which revokes grants and pending approvals in the extension.
        let guard = peer.cancel.clone().drop_guard();
        peer.jobs
            .try_send(Job { message, reply })
            .map_err(|_| "Browser disconnected")?;
        let result = tokio::select! {
            biased;
            () = cancelled.cancelled() => return Err("Request cancelled; reconnect the extension".into()),
            result = tokio::time::timeout(self.timeout, response) => match result {
                Ok(Ok(result)) => result,
                Ok(Err(_)) => return Err("Browser disconnected; reconnect from the extension".into()),
                Err(_) => return Err("Request timed out; reconnect the extension".into()),
            }
        };
        guard.disarm();
        result
    }
}

async fn serve_peer(stream: UnixStream, mut jobs: mpsc::Receiver<Job>, cancel: &CancellationToken) {
    // Framed retains partial reads across select branches; read_exact would not.
    let mut frames = LengthDelimitedCodec::builder()
        .little_endian()
        .max_frame_length(MAX_FRAME)
        .new_framed(stream);
    let mut pending: Option<Job> = None;
    loop {
        tokio::select! {
            biased;
            () = cancel.cancelled() => break,
            job = jobs.recv(), if pending.is_none() => {
                let Some(job) = job else { break };
                let Ok(bytes) = encode(&job.message) else { break };
                let sent = tokio::select! {
                    () = cancel.cancelled() => break,
                    result = frames.send(bytes.as_slice()) => result,
                };
                if sent.is_err() { break; }
                pending = Some(job);
            }
            frame = frames.next() => {
                let Some(Ok(bytes)) = frame else { break };
                let Ok(message) = serde_json::from_slice::<Value>(&bytes) else { break };
                if !pending.as_ref().is_some_and(|p| message.get("id") == p.message.get("id")) { continue; }
                let Some(ok) = message.get("ok").and_then(Value::as_bool) else { break };
                let job = pending.take().unwrap();
                let result = if ok { Ok(message.get("result").cloned().unwrap_or(Value::Null)) }
                    else { Err(message.get("error").and_then(Value::as_str).unwrap_or("Browser operation failed").chars().take(500).collect()) };
                let _ = job.reply.send(result);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::framing::{read, write};

    async fn connected(broker: &Broker, path: &Path) -> UnixStream {
        let stream = UnixStream::connect(path).await.unwrap();
        tokio::time::timeout(Duration::from_secs(1), async {
            while !broker.connected() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        stream
    }

    fn request(broker: &Broker) -> JoinHandle<Reply> {
        let broker = broker.clone();
        tokio::spawn(async move {
            broker
                .request("list", json!({}), CancellationToken::new())
                .await
        })
    }

    #[tokio::test]
    async fn private_socket_refuses_collision_and_symlink_directory() {
        let directory = tempfile::tempdir_in("/tmp").unwrap();
        let path = directory.path().join("bridge.sock");
        let broker = Broker::new(Duration::from_secs(1));
        let listener = broker.listen(&path).unwrap();
        assert_eq!(
            fs::metadata(directory.path()).unwrap().mode() & 0o777,
            0o700
        );
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        assert!(broker.listen(&path).is_err());
        assert!(path.exists());
        let link = directory.path().join("link");
        std::os::unix::fs::symlink(directory.path(), &link).unwrap();
        assert!(broker.listen(&link.join("other.sock")).is_err());
        listener.close().await;
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn correlation_busy_and_second_peer_rejection() {
        let directory = tempfile::tempdir_in("/tmp").unwrap();
        let path = directory.path().join("bridge.sock");
        let broker = Broker::new(Duration::from_secs(1));
        let listener = broker.listen(&path).unwrap();
        let mut peer = connected(&broker, &path).await;
        let mut extra = UnixStream::connect(&path).await.unwrap();
        assert!(
            tokio::time::timeout(Duration::from_secs(1), read(&mut extra))
                .await
                .unwrap()
                .unwrap()
                .is_none()
        );
        let pending = request(&broker);
        let frame = read(&mut peer).await.unwrap().unwrap();
        assert!(
            broker
                .request("list", json!({}), CancellationToken::new())
                .await
                .unwrap_err()
                .contains("busy")
        );
        write(
            &mut peer,
            &json!({"id":"unrelated", "ok":true, "result":"wrong"}),
        )
        .await
        .unwrap();
        write(
            &mut peer,
            &json!({"id":frame["id"], "ok":true, "result":["你好"]}),
        )
        .await
        .unwrap();
        assert_eq!(pending.await.unwrap().unwrap(), json!(["你好"]));
        let pending = request(&broker);
        let frame = read(&mut peer).await.unwrap().unwrap();
        write(
            &mut peer,
            &json!({"id":frame["id"], "ok":false, "error":"User rejected the action"}),
        )
        .await
        .unwrap();
        assert_eq!(
            pending.await.unwrap().unwrap_err(),
            "User rejected the action"
        );
        assert!(broker.connected());
        listener.close().await;
    }

    #[tokio::test]
    async fn timeout_and_dropped_handler_disconnect_browser() {
        for abort in [false, true] {
            let directory = tempfile::tempdir_in("/tmp").unwrap();
            let path = directory.path().join("bridge.sock");
            let broker = Broker::new(Duration::from_millis(50));
            let listener = broker.listen(&path).unwrap();
            let mut peer = connected(&broker, &path).await;
            let pending = request(&broker);
            read(&mut peer).await.unwrap().unwrap();
            if abort {
                pending.abort();
                assert!(pending.await.unwrap_err().is_cancelled());
            } else {
                assert!(pending.await.unwrap().unwrap_err().contains("timed out"));
            }
            assert!(
                tokio::time::timeout(Duration::from_secs(1), read(&mut peer))
                    .await
                    .unwrap()
                    .unwrap()
                    .is_none()
            );
            assert!(!broker.connected());
            listener.close().await;
        }
    }

    #[tokio::test]
    async fn malformed_peer_response_disconnects_and_fails_request() {
        let directory = tempfile::tempdir_in("/tmp").unwrap();
        let path = directory.path().join("bridge.sock");
        let broker = Broker::new(Duration::from_secs(1));
        let listener = broker.listen(&path).unwrap();
        let mut peer = connected(&broker, &path).await;
        let pending = request(&broker);
        let frame = read(&mut peer).await.unwrap().unwrap();
        write(&mut peer, &json!({"id":frame["id"], "ok":"invalid"}))
            .await
            .unwrap();
        assert!(pending.await.unwrap().is_err());
        assert!(!broker.connected());
        listener.close().await;
    }
}
