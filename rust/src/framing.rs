use std::io;

use serde_json::Value;
#[cfg(test)]
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::io::{AsyncWrite, AsyncWriteExt};

pub const MAX_FRAME: usize = 256 * 1024;

pub fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

pub fn encode(value: &Value) -> io::Result<Vec<u8>> {
    let data = serde_json::to_vec(value)?;
    if data.len() > MAX_FRAME {
        return Err(invalid("Message exceeds 256 KiB"));
    }
    Ok(data)
}

// A cancelled read must close the stream; partial headers are not resumable.
#[cfg(test)]
pub async fn read(reader: &mut (impl AsyncRead + Unpin)) -> io::Result<Option<Value>> {
    let mut header = [0; 4];
    if reader.read(&mut header[..1]).await? == 0 {
        return Ok(None);
    }
    reader.read_exact(&mut header[1..]).await?;
    let length = u32::from_le_bytes(header) as usize;
    if length == 0 || length > MAX_FRAME {
        return Err(invalid("Invalid message length"));
    }
    let mut data = vec![0; length];
    reader.read_exact(&mut data).await?;
    // serde_json rejects invalid UTF-8; do not replace malformed bytes.
    Ok(Some(serde_json::from_slice(&data)?))
}

pub async fn write(writer: &mut (impl AsyncWrite + Unpin), value: &Value) -> io::Result<()> {
    let data = encode(value)?;
    writer.write_all(&(data.len() as u32).to_le_bytes()).await?;
    writer.write_all(&data).await?;
    writer.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn unicode_order_and_fragmented_frames() {
        let (mut writer, mut reader) = tokio::io::duplex(7);
        let task = tokio::spawn(async move {
            write(&mut writer, &json!({"text":"你好 🌎"}))
                .await
                .unwrap();
            write(&mut writer, &json!([1, 2])).await.unwrap();
        });
        assert_eq!(
            read(&mut reader).await.unwrap(),
            Some(json!({"text":"你好 🌎"}))
        );
        assert_eq!(read(&mut reader).await.unwrap(), Some(json!([1, 2])));
        assert_eq!(read(&mut reader).await.unwrap(), None);
        task.await.unwrap();
    }

    #[tokio::test]
    async fn invalid_frames_are_rejected_before_large_allocation() {
        for bytes in [
            vec![0, 0, 0, 0],
            ((MAX_FRAME + 1) as u32).to_le_bytes().to_vec(),
            vec![2, 0, 0, 0, b'{'],
            vec![1, 0, 0, 0, 0xff],
            vec![1, 0],
        ] {
            assert!(read(&mut bytes.as_slice()).await.is_err());
        }
        assert!(encode(&json!("x".repeat(MAX_FRAME))).is_err());
    }
}
