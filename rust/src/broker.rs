use crate::framing::{MAX_FRAME, encode};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{io, path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    net::UnixStream,
    sync::{Mutex, Semaphore},
};
use tokio_util::{
    codec::{Framed, LengthDelimitedCodec},
    sync::CancellationToken,
};
use uuid::Uuid;

pub fn socket_path() -> io::Result<PathBuf> {
    let dir = match std::env::var_os("BROWSER_BRIDGE_STATE_DIR") {
        Some(p) => PathBuf::from(p),
        None => PathBuf::from(
            std::env::var_os("HOME").ok_or_else(|| io::Error::other("HOME is unset"))?,
        )
        .join(".local/share/codex-browser-bridge"),
    };
    if !dir.is_absolute() {
        return Err(io::Error::other("Bridge directory must be absolute"));
    }
    Ok(dir.join("bridge-v2.sock"))
}
pub type Frames = Framed<UnixStream, LengthDelimitedCodec>;
pub fn frames(stream: UnixStream) -> Frames {
    LengthDelimitedCodec::builder()
        .little_endian()
        .max_frame_length(MAX_FRAME)
        .new_framed(stream)
}
#[derive(Clone)]
pub struct Broker {
    path: PathBuf,
    stream: Arc<Mutex<Option<Frames>>>,
    capacity: Arc<Semaphore>,
    timeout: Duration,
}
impl Broker {
    pub fn new(path: PathBuf, timeout: Duration) -> Self {
        Self {
            path,
            stream: Arc::new(Mutex::new(None)),
            capacity: Arc::new(Semaphore::new(1)),
            timeout,
        }
    }
    pub async fn status(&self) -> Value {
        self.request("__status", json!({}), CancellationToken::new())
            .await
            .unwrap_or_else(|_| json!({"connected":false,"clientId":null}))
    }
    pub async fn request(
        &self,
        method: &str,
        params: Value,
        cancelled: CancellationToken,
    ) -> Result<Value, String> {
        let _permit = self
            .capacity
            .try_acquire()
            .map_err(|_| "Browser busy; one request per client may be active")?;
        let work = async {
            let mut saved = self.stream.lock().await;
            // A cancelled/dropped request owns and drops its stream. No grant can
            // survive on an abandoned connection; other clients are unaffected.
            let mut stream = if let Some(s) = saved.take() {
                s
            } else {
                let socket=UnixStream::connect(&self.path).await.map_err(|_|"Browser not connected. Click Connect in the extension, then call browser_status.".to_string())?;
                let mut s = frames(socket);
                let hello = tokio::time::timeout(Duration::from_secs(3), s.next())
                    .await
                    .map_err(|_| "Broker handshake timed out")?
                    .ok_or("Broker closed connection")?
                    .map_err(|e| e.to_string())?;
                let hello: Value = serde_json::from_slice(&hello).map_err(|e| e.to_string())?;
                if hello["type"] != "welcome"
                    || hello["version"] != 2
                    || hello["clientId"]
                        .as_str()
                        .and_then(|s| Uuid::parse_str(s).ok())
                        .is_none()
                {
                    return Err("Incompatible bridge; update and reconnect the extension".into());
                }
                s
            };
            let id = Uuid::new_v4().to_string();
            let message = json!({"id":id,"method":method,"params":params});
            stream
                .send(tokio_util::bytes::Bytes::from(
                    encode(&message).map_err(|e| e.to_string())?,
                ))
                .await
                .map_err(|e| e.to_string())?;
            let bytes = stream
                .next()
                .await
                .ok_or("Browser disconnected; reconnect the extension")?
                .map_err(|e| e.to_string())?;
            let reply: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
            if reply["id"] != id || !reply["ok"].is_boolean() {
                return Err("Invalid broker response".into());
            }
            let result = if reply["ok"] == true {
                Ok(reply["result"].clone())
            } else {
                Err(reply["error"]
                    .as_str()
                    .unwrap_or("Browser operation failed")
                    .chars()
                    .take(500)
                    .collect())
            };
            *saved = Some(stream);
            result
        };
        tokio::select! {
            biased;
            ()=cancelled.cancelled()=>Err("Request cancelled; this client's tabs were revoked".into()),
            result=tokio::time::timeout(self.timeout,work)=>result.unwrap_or_else(|_|Err("Request timed out; this client's tabs were revoked".into())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::framing::{read, write};
    use tokio::{net::UnixListener, sync::oneshot};

    #[tokio::test]
    async fn failed_handshake_is_rejected_and_a_new_connection_can_recover() {
        let root = tempfile::tempdir_in("/tmp").unwrap();
        let path = root.path().join("broker.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let task = tokio::spawn(async move {
            let (mut first, _) = listener.accept().await.unwrap();
            write(
                &mut first,
                &json!({"type":"welcome","version":1,"clientId":Uuid::new_v4().to_string()}),
            )
            .await
            .unwrap();
            drop(first);
            let (mut second, _) = listener.accept().await.unwrap();
            let client = Uuid::new_v4().to_string();
            write(
                &mut second,
                &json!({"type":"welcome","version":2,"clientId":client}),
            )
            .await
            .unwrap();
            let request = read(&mut second).await.unwrap().unwrap();
            write(&mut second,&json!({"id":request["id"],"ok":true,"result":{"connected":true,"clientId":client}})).await.unwrap();
        });
        let broker = Broker::new(path, Duration::from_secs(2));
        assert_eq!(broker.status().await["connected"], false);
        assert_eq!(broker.status().await["connected"], true);
        task.await.unwrap();
    }

    #[tokio::test]
    async fn cancelling_an_inflight_request_drops_its_socket() {
        let root = tempfile::tempdir_in("/tmp").unwrap();
        let path = root.path().join("broker.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let (seen, ready) = oneshot::channel();
        let task = tokio::spawn(async move {
            let (mut peer, _) = listener.accept().await.unwrap();
            write(
                &mut peer,
                &json!({"type":"welcome","version":2,"clientId":Uuid::new_v4().to_string()}),
            )
            .await
            .unwrap();
            read(&mut peer).await.unwrap().unwrap();
            seen.send(()).unwrap();
            assert!(read(&mut peer).await.unwrap().is_none());
        });
        let broker = Broker::new(path, Duration::from_secs(2));
        let cancel = CancellationToken::new();
        let token = cancel.clone();
        let work = tokio::spawn(async move { broker.request("read", json!({}), token).await });
        ready.await.unwrap();
        cancel.cancel();
        assert!(work.await.unwrap().unwrap_err().contains("cancelled"));
        tokio::time::timeout(Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
    }
}
