//! Writing files: projects, and what the page has made (a PDF, a mixed sound track).

use tauri::ipc::{InvokeBody, Request};

/// Percent-decodes a header value (paths travel in a header, which must be ASCII).
fn decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|e| e.to_string())?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| e.to_string())
}

/// Writes the raw body of the call to the file named by the `x-path` header (percent-encoded),
/// through a temporary file so a crash never leaves half a file.
#[tauri::command]
pub async fn write_file_bytes(request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let path = request.headers().get("x-path").and_then(|v| v.to_str().ok()).ok_or("no x-path header")?;
    let path = decode(path)?;
    let tmp = format!("{path}.tmp");
    std::fs::write(&tmp, data).map_err(|e| format!("{tmp}: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("{path}: {e}"))
}

/// Writes through a temporary file so a crash never leaves a half-written project.
pub fn write_text(path: &str, contents: &str) -> Result<(), String> {
    let tmp = format!("{path}.tmp");
    std::fs::write(&tmp, contents).map_err(|e| format!("{tmp}: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("{path}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_paths() {
        assert_eq!(decode("%2Fhome%2Fa%20b%2F%C5%BC.pdf").unwrap(), "/home/a b/ż.pdf");
        assert_eq!(decode("plain").unwrap(), "plain");
    }
}
