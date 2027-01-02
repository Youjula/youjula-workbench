use crate::sandbox::{clean_verbatim_prefix, normalize_safe_rel_path, DesktopListDirResult, MAX_FILE_BYTES};
use base64::Engine;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

pub struct ExternalDirSessionRegistry {
    sessions: Mutex<HashMap<String, PathBuf>>,
}

fn resolve_best_effort_canonical(p: &Path) -> PathBuf {
    if let Ok(c) = fs::canonicalize(p) {
        return clean_verbatim_prefix(c);
    }
    let mut cur = p.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while !cur.exists() {
        if let Some(name) = cur.file_name() {
            tail.push(name.to_os_string());
        }
        if !cur.pop() {
            return p.to_path_buf();
        }
    }
    let mut base = fs::canonicalize(&cur)
        .map(clean_verbatim_prefix)
        .unwrap_or(cur);
    for seg in tail.into_iter().rev() {
        base.push(seg);
    }
    base
}

fn is_inside_ext_root(root: &Path, candidate: &Path) -> bool {
    if cfg!(windows) {
        let root_str = root.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
        let cand_str = candidate.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase();
        cand_str == root_str || cand_str.starts_with(&format!("{root_str}\\"))
    } else {
        candidate == root || candidate.starts_with(root)
    }
}

pub fn same_or_nested_path(a: &Path, b: &Path) -> bool {
    let real_a = resolve_best_effort_canonical(a);
    let real_b = resolve_best_effort_canonical(b);
    is_inside_ext_root(&real_a, &real_b) || is_inside_ext_root(&real_b, &real_a)
}

impl ExternalDirSessionRegistry {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn register(&self, abs_dir: PathBuf) -> Result<String, String> {
        fs::create_dir_all(&abs_dir).map_err(|e| format!("Failed to create folder: {e}"))?;
        let canonical = clean_verbatim_prefix(
            fs::canonicalize(&abs_dir).map_err(|e| format!("Failed to canonicalize backup folder: {e}"))?,
        );
        let token = format!("ext-{}", NEXT_SESSION_ID.fetch_add(1, Ordering::SeqCst));
        let mut guard = self.sessions.lock().map_err(|_| "Lock poisoned")?;
        guard.insert(token.clone(), canonical);
        Ok(token)
    }

    pub fn close(&self, token: &str) {
        if let Ok(mut guard) = self.sessions.lock() {
            guard.remove(token);
        }
    }

    fn resolve_inside(&self, token: &str, rel_path: &str, allow_empty: bool) -> Result<(String, PathBuf), String> {
        let root = {
            let guard = self.sessions.lock().map_err(|_| "Lock poisoned")?;
            guard
                .get(token)
                .cloned()
                .ok_or_else(|| "Invalid or expired external backup session".to_string())?
        };
        let norm = normalize_safe_rel_path(rel_path, allow_empty)?;
        let mut abs = root.clone();
        if !norm.is_empty() {
            for seg in norm.split('/') {
                abs.push(seg);
            }
        }
        let resolved_check = resolve_best_effort_canonical(&abs);
        if !is_inside_ext_root(&root, &resolved_check) {
            return Err(format!("Backup path escapes session root: {rel_path}"));
        }
        Ok((norm, abs))
    }

    pub fn exists(&self, token: &str, rel: &str) -> Result<bool, String> {
        let (_, abs) = self.resolve_inside(token, rel, true)?;
        Ok(abs.exists())
    }

    pub fn mkdir(&self, token: &str, rel: &str) -> Result<(), String> {
        let (_, abs) = self.resolve_inside(token, rel, true)?;
        fs::create_dir_all(abs).map_err(|e| format!("mkdir failed: {e}"))
    }

    pub fn read_text(&self, token: &str, rel: &str) -> Result<String, String> {
        let (_, abs) = self.resolve_inside(token, rel, false)?;
        let meta = fs::metadata(&abs).map_err(|e| format!("stat failed: {e}"))?;
        if meta.len() > MAX_FILE_BYTES {
            return Err("Backup file exceeds 32 MiB limit".to_string());
        }
        fs::read_to_string(abs).map_err(|e| format!("read_text failed: {e}"))
    }

    pub fn write_text(&self, token: &str, rel: &str, content: &str) -> Result<(), String> {
        let (_, abs) = self.resolve_inside(token, rel, false)?;
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
        }
        fs::write(abs, content.as_bytes()).map_err(|e| format!("write_text failed: {e}"))
    }

    pub fn read_binary(&self, token: &str, rel: &str) -> Result<Vec<u8>, String> {
        let (_, abs) = self.resolve_inside(token, rel, false)?;
        let meta = fs::metadata(&abs).map_err(|e| format!("stat failed: {e}"))?;
        if meta.len() > MAX_FILE_BYTES {
            return Err("Backup file exceeds 32 MiB limit".to_string());
        }
        fs::read(abs).map_err(|e| format!("read_binary failed: {e}"))
    }

    pub fn read_binary_b64(&self, token: &str, rel: &str) -> Result<String, String> {
        let bytes = self.read_binary(token, rel)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    pub fn write_binary_b64(&self, token: &str, rel: &str, b64: &str) -> Result<(), String> {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("Invalid base64 payload: {e}"))?;
        if (bytes.len() as u64) > MAX_FILE_BYTES {
            return Err("Backup file exceeds 32 MiB limit".to_string());
        }
        let (_, abs) = self.resolve_inside(token, rel, false)?;
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
        }
        fs::write(abs, bytes).map_err(|e| format!("write_binary failed: {e}"))
    }

    pub fn remove(&self, token: &str, rel: &str) -> Result<(), String> {
        let (_, abs) = self.resolve_inside(token, rel, false)?;
        match fs::remove_file(abs) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("remove failed: {e}")),
        }
    }

    pub fn list(&self, token: &str, rel_dir: &str) -> Result<DesktopListDirResult, String> {
        let (norm, abs) = self.resolve_inside(token, rel_dir, true)?;
        let rd = match fs::read_dir(abs) {
            Ok(r) => r,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(DesktopListDirResult {
                    files: Vec::new(),
                    folders: Vec::new(),
                })
            }
            Err(e) => return Err(format!("list failed: {e}")),
        };
        let mut files = Vec::new();
        let mut folders = Vec::new();
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            let child = if norm.is_empty() {
                name
            } else {
                format!("{norm}/{name}")
            };
            if let Ok(ft) = ent.file_type() {
                if ft.is_dir() {
                    folders.push(child);
                } else if ft.is_file() {
                    files.push(child);
                }
            }
        }
        files.sort();
        folders.sort();
        Ok(DesktopListDirResult { files, folders })
    }

    pub fn rmdir(&self, token: &str, rel_dir: &str) -> Result<(), String> {
        let (_, abs) = self.resolve_inside(token, rel_dir, false)?;
        let _ = fs::remove_dir_all(abs);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ext_registry_blocks_junction_escape_and_reads_raw_bytes() {
        let base = std::env::temp_dir().join(format!("yj_ext_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let bk = base.join("backup");
        let outside = base.join("outside");
        fs::create_dir_all(&bk).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret.bin"), b"top-secret").unwrap();

        let reg = ExternalDirSessionRegistry::new();
        let tok = reg.register(bk.clone()).unwrap();
        reg.write_text(&tok, "manifest.json", "{\"ok\":true}").unwrap();
        assert_eq!(reg.read_binary(&tok, "manifest.json").unwrap(), b"{\"ok\":true}");

        #[cfg(windows)]
        {
            let _ = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J", bk.join("link_out").to_str().unwrap(), outside.to_str().unwrap()])
                .output();
            assert!(reg.read_binary(&tok, "link_out/secret.bin").is_err());
            let _ = fs::remove_dir(bk.join("link_out"));
        }

        reg.close(&tok);
        let _ = fs::remove_dir_all(&base);
    }
}
