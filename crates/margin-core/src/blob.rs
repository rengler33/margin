//! Content-addressed blobs: blake3 for identity, zstd for storage.

use crate::error::{Error, Result};

/// Hex blake3 of `content`. This is the identity of a file's content
/// everywhere in Margin (store, IPC, change detection).
pub fn hash(content: &[u8]) -> String {
    blake3::hash(content).to_hex().to_string()
}

pub fn compress(content: &[u8]) -> Vec<u8> {
    // Level 3 is zstd's default: markdown compresses ~3-4x at negligible cost.
    zstd::bulk::compress(content, 3).expect("in-memory zstd compression cannot fail")
}

pub fn decompress(hash: &str, compressed: &[u8], size: usize) -> Result<Vec<u8>> {
    let out = zstd::bulk::decompress(compressed, size.max(1))
        .map_err(|_| Error::CorruptBlob(hash.to_string()))?;
    if out.len() != size {
        return Err(Error::CorruptBlob(hash.to_string()));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip() {
        for content in [
            &b""[..],
            b"# Title\n",
            "héllo \u{feff} wörld\r\n".as_bytes(),
        ] {
            let h = hash(content);
            let c = compress(content);
            assert_eq!(decompress(&h, &c, content.len()).unwrap(), content);
        }
    }

    #[test]
    fn corrupt_is_detected() {
        let content = b"some content that is long enough to compress";
        let c = compress(content);
        assert!(decompress("h", &c, content.len() + 1).is_err());
        assert!(decompress("h", b"not zstd", 10).is_err());
    }
}
