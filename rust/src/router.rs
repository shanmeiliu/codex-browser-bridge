use crate::{
    broker::frames,
    framing::{MAX_FRAME, encode, invalid, write},
};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs, io,
    os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    net::{UnixListener, UnixStream},
    sync::mpsc,
    time::Instant,
};
use tokio_util::{
    codec::{FramedRead, LengthDelimitedCodec},
    sync::CancellationToken,
};
use uuid::Uuid;

struct SocketFile(PathBuf);
impl Drop for SocketFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
struct Peer {
    out: mpsc::Sender<Value>,
    stop: CancellationToken,
}
enum Event {
    Request(Uuid, Value),
    Closed(Uuid),
}
struct Pending {
    id: Uuid,
    client: Uuid,
    caller: Value,
    deadline: Instant,
}
fn reply(peers: &HashMap<Uuid, Peer>, client: Uuid, value: Value) {
    if let Some(peer) = peers.get(&client)
        && peer.out.try_send(value).is_err()
    {
        peer.stop.cancel();
    }
}
fn clients(peers: &HashMap<Uuid, Peer>) -> Value {
    let mut ids: Vec<_> = peers.keys().map(Uuid::to_string).collect();
    ids.sort();
    json!({"event":"clients","version":2,"clientIds":ids})
}
async fn peer_task(
    stream: UnixStream,
    id: Uuid,
    mut out: mpsc::Receiver<Value>,
    events: mpsc::Sender<Event>,
    stop: CancellationToken,
) {
    let mut stream = frames(stream);
    let hello = encode(&json!({"type":"welcome","version":2,"clientId":id.to_string()})).unwrap();
    let work = async {
        stream.send(tokio_util::bytes::Bytes::from(hello)).await?;
        loop {
            tokio::select! {
                biased;
                ()=stop.cancelled()=>return Ok::<(),io::Error>(()),
                value=out.recv()=>{let Some(value)=value else{return Ok(())};stream.send(tokio_util::bytes::Bytes::from(encode(&value)?)).await?;},
                bytes=stream.next()=>{
                    let Some(bytes)=bytes else{return Ok(())};let bytes=bytes?;
                    let value:Value=serde_json::from_slice(&bytes)?;
                    if events.try_send(Event::Request(id,value)).is_err(){return Ok(())}
                }
            }
        }
    };
    tokio::select! {()=stop.cancelled()=>{},_=work=>{}}
    stop.cancel();
    let _ = events.send(Event::Closed(id)).await;
}
fn bind(path: &Path) -> io::Result<(UnixListener, SocketFile)> {
    if path.as_os_str().len() > 100 {
        return Err(invalid("Bridge socket path exceeds 100 bytes"));
    }
    let dir = path
        .parent()
        .ok_or_else(|| invalid("Missing socket directory"))?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() || meta.uid() != rustix::process::getuid().as_raw() {
        return Err(invalid(
            "Bridge directory must be owned by this user and must not be a symlink",
        ));
    }
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    // Never remove or replace a socket owned by another running native host.
    let listener = UnixListener::bind(path)?;
    let _socket = SocketFile(path.to_owned());
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok((listener, _socket))
}

pub async fn serve(path: &Path) -> io::Result<()> {
    let (listener, _socket) = bind(path)?;
    let shutdown = CancellationToken::new();
    let _shutdown = shutdown.clone().drop_guard();
    let (events, mut incoming) = mpsc::channel(16);
    let mut peers = HashMap::<Uuid, Peer>::new();
    let mut pending: Option<Pending> = None;
    let mut ready = false;
    let mut input = FramedRead::new(
        tokio::io::stdin(),
        LengthDelimitedCodec::builder()
            .little_endian()
            .max_frame_length(MAX_FRAME)
            .new_codec(),
    );
    let mut output = tokio::io::stdout();
    write(&mut output, &clients(&peers)).await?;
    loop {
        let deadline = pending
            .as_ref()
            .map(|p| p.deadline)
            .unwrap_or_else(|| Instant::now() + Duration::from_secs(65));
        tokio::select! {
            biased;
            bytes=input.next()=>{
                let Some(bytes)=bytes else{return Ok(())};let message:Value=serde_json::from_slice(&bytes?)?;
                if message["event"]=="ready"{
                    if message["version"]!=2{return Err(invalid("Incompatible extension protocol"));}
                    ready=true;continue;
                }
                if message["event"]=="disconnectClient"{
                    if let Some(id)=message["clientId"].as_str().and_then(|s|Uuid::parse_str(s).ok())&&let Some(peer)=peers.get(&id){peer.stop.cancel();}
                    continue;
                }
                if pending.as_ref().is_some_and(|p|message["id"]==p.id.to_string()){
                    let current=pending.take().unwrap();
                    if !message["ok"].is_boolean(){return Err(invalid("Invalid extension response"));}
                    let mut response=message;response["id"]=current.caller;
                    reply(&peers,current.client,response);
                }
            }
            event=incoming.recv()=>{
                match event{
                    Some(Event::Closed(id))=>{peers.remove(&id);write(&mut output,&clients(&peers)).await?;},
                    Some(Event::Request(client,message))=>{
                        if peers.get(&client).is_none_or(|peer| peer.stop.is_cancelled()) { continue; }
                        if message["id"].as_str().is_none_or(|s|s.len()>100){if let Some(peer)=peers.get(&client){peer.stop.cancel();}continue;}
                        let id=message["id"].clone();
                        let method=message["method"].as_str().unwrap_or("");
                        if method=="__status"{reply(&peers,client,json!({"id":id,"ok":true,"result":{"connected":ready,"clientId":client.to_string()}}));continue;}
                        let error=if !matches!(method,"list"|"read"|"click"|"fill"|"startNotebookSession"|"stopNotebookSession")||!message["params"].is_object(){Some("Unsupported browser request")}else if !ready{Some("Extension protocol not ready; reload the updated extension and reconnect")}else if pending.is_some(){Some("Browser busy; another session has an active request")}else{None};
                        if let Some(error)=error{reply(&peers,client,json!({"id":id,"ok":false,"error":error}));continue;}
                        let wire=Uuid::new_v4();
                        let request=json!({"id":wire.to_string(),"clientId":client.to_string(),"method":method,"params":message["params"]});
                        pending=Some(Pending{id:wire,client,caller:id,deadline:Instant::now()+Duration::from_secs(65)});
                        write(&mut output,&request).await?;
                    },
                    None=>return Ok(()),
                }
            }
            accepted=listener.accept()=>{
                let (stream,_)=accepted?;
                if peers.len()>=8{drop(stream);continue;}
                let id=Uuid::new_v4();let (out,receiver)=mpsc::channel(2);
                let stop=shutdown.child_token();
                peers.insert(id,Peer{out,stop:stop.clone()});
                tokio::spawn(peer_task(stream,id,receiver,events.clone(),stop));
                write(&mut output,&clients(&peers)).await?;
            }
            ()=tokio::time::sleep_until(deadline),if pending.is_some()=>return Err(invalid("Browser response timed out; reconnect the extension")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn private_listener_refuses_collision_and_symlink_and_cleans_only_its_own_socket() {
        let root = tempfile::tempdir_in("/tmp").unwrap();
        let path = root.path().join("broker.sock");
        let (listener, guard) = bind(&path).unwrap();
        assert_eq!(
            fs::metadata(root.path()).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(bind(&path).is_err());
        assert!(path.exists());
        let link = root.path().join("link");
        std::os::unix::fs::symlink(root.path(), &link).unwrap();
        assert!(bind(&link.join("other.sock")).is_err());
        drop(listener);
        drop(guard);
        assert!(!path.exists());
    }
}
