use notify::{Config as NotifyConfig, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

pub const MAX_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_WALK_DEPTH: usize = 64;
const INTERNAL_WRITE_TTL: Duration = Duration::from_millis(1400);
static NEXT_SANDBOX_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkspaceConfigDetection {
    #[serde(rename = "configDir")]
    pub config_dir: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopStatResult {
    #[serde(rename = "type")]
    pub kind: String,
    pub mtime: f64,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopListedFile {
    pub path: String,
    pub ext: String,
    pub name: String,
    pub mtime: f64,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopWorkspaceTree {
    pub folders: Vec<String>,
    pub files: Vec<DesktopListedFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopListDirResult {
    pub files: Vec<String>,
    pub folders: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopFileChangeEvent {
    pub kind: String,
    pub path: String,
    #[serde(rename = "sessionToken")]
    pub session_token: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct VaultFileScopeInput {
    pub directory: String,
    #[serde(rename = "extraPaths")]
    pub extra_paths: Option<Vec<String>>,
}

#[derive(Clone)]
struct InternalWriteRecord {
    at: Instant,
    sha256: Option<[u8; 32]>,
}

pub fn detect_workspace_config(root: &Path) -> WorkspaceConfigDetection {
    if root
        .join(".youjula/plugins/youjula-workbench/state.json")
        .exists()
    {
        return WorkspaceConfigDetection {
            config_dir: ".youjula".to_string(),
            kind: "youjula".to_string(),
        };
    }
    if root
        .join(".obsidian/plugins/youjula-workbench/state.json")
        .exists()
        || root.join(".obsidian").exists()
    {
        return WorkspaceConfigDetection {
            config_dir: ".obsidian".to_string(),
            kind: "obsidian".to_string(),
        };
    }
    WorkspaceConfigDetection {
        config_dir: ".youjula".to_string(),
        kind: "youjula".to_string(),
    }
}

fn is_windows_reserved(seg: &str) -> bool {
    let stem = seg.split('.').next().unwrap_or(seg).to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn normalize_safe_rel_path(raw: &str, allow_empty: bool) -> Result<String, String> {
    let replaced = raw.replace('\\', "/");
    let trimmed = replaced.trim_matches('/');
    if trimmed.is_empty() {
        if allow_empty {
            return Ok(String::new());
        }
        return Err("Workspace relative path must not be empty.".to_string());
    }
    if trimmed.contains("//") {
        return Err(format!("Unsafe workspace relative path: {raw}"));
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(format!("Drive letter not allowed in workspace path: {raw}"));
    }
    let mut out = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg.ends_with('.')
            || seg.ends_with(' ')
            || is_windows_reserved(seg)
        {
            return Err(format!("Unsafe path segment in workspace path: {raw}"));
        }
        if seg
            .chars()
            .any(|c| (c as u32) < 0x20 || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        {
            return Err(format!("Illegal character in workspace path: {raw}"));
        }
        out.push(seg);
    }
    Ok(out.join("/"))
}

fn is_skipped_walk_segment(seg: &str) -> bool {
    let lower = seg.to_lowercase();
    seg.starts_with('.') || lower == "node_modules" || lower == "回收站"
}

fn is_watched_ext(ext: &str) -> bool {
    matches!(
        ext,
        "md" | "txt" | "html" | "htm" | "svg" | "csv" | "json"
    )
}

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher.finalize().into()
}

fn mtime_ms(meta: &fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

pub fn clean_verbatim_prefix(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        p
    }
}

#[cfg(windows)]
fn is_reparse_or_symlink(ft: &fs::FileType, entry: &fs::DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    ft.is_symlink()
        || entry
            .metadata()
            .map(|m| (m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0)
            .unwrap_or(false)
}

#[cfg(not(windows))]
fn is_reparse_or_symlink(ft: &fs::FileType, _entry: &fs::DirEntry) -> bool {
    ft.is_symlink()
}

pub struct WorkspaceSandbox {
    pub root_real_path: PathBuf,
    pub config_dir: String,
    pub session_token: String,
    recent_writes: Arc<Mutex<HashMap<String, InternalWriteRecord>>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
}

impl WorkspaceSandbox {
    pub fn open(abs_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(abs_dir).map_err(|e| format!("Failed to create directory: {e}"))?;
        let canonical = clean_verbatim_prefix(
            fs::canonicalize(abs_dir)
                .map_err(|e| format!("Failed to resolve workspace path: {e}"))?,
        );
        if !canonical.is_dir() {
            return Err(format!(
                "Workspace target is not a directory: {}",
                canonical.display()
            ));
        }
        let det = detect_workspace_config(&canonical);
        fs::create_dir_all(
            canonical
                .join(&det.config_dir)
                .join("plugins/youjula-workbench"),
        )
        .map_err(|e| format!("Failed to initialize workspace metadata dir: {e}"))?;

        let session_token = format!("ws-{}", NEXT_SANDBOX_SEQ.fetch_add(1, Ordering::SeqCst));
        Ok(Self {
            root_real_path: canonical,
            config_dir: det.config_dir,
            session_token,
            recent_writes: Arc::new(Mutex::new(HashMap::new())),
            watcher: Mutex::new(None),
        })
    }

    fn is_inside_root(&self, candidate: &Path) -> bool {
        let cand_clean = clean_verbatim_prefix(candidate.to_path_buf());
        if cfg!(windows) {
            let root_low = self.root_real_path.to_string_lossy().to_lowercase();
            let cand_low = cand_clean.to_string_lossy().to_lowercase();
            cand_low == root_low
                || cand_low.starts_with(&format!("{root_low}\\"))
                || cand_low.starts_with(&format!("{root_low}/"))
        } else {
            cand_clean == self.root_real_path || cand_clean.starts_with(&self.root_real_path)
        }
    }

    pub fn resolve_contained(
        &self,
        rel_path: &str,
        allow_empty: bool,
    ) -> Result<(String, PathBuf), String> {
        let norm = normalize_safe_rel_path(rel_path, allow_empty)?;
        let mut abs = self.root_real_path.clone();
        if !norm.is_empty() {
            for part in norm.split('/') {
                abs.push(part);
            }
        }
        if !self.is_inside_root(&abs) {
            return Err(format!("Path escapes workspace root: {rel_path}"));
        }

        let mut probe = abs.as_path();
        loop {
            match fs::symlink_metadata(probe) {
                Ok(meta) => {
                    let real_target = fs::canonicalize(probe).map_err(|e| {
                        if meta.file_type().is_symlink() {
                            format!("Broken or unsafe symlink: {rel_path}")
                        } else {
                            format!("Cannot verify ancestor path: {e}")
                        }
                    })?;
                    if !self.is_inside_root(&real_target) {
                        return Err(format!("Path escapes workspace root: {rel_path}"));
                    }
                    break;
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    if let Some(parent) = probe.parent() {
                        if parent == probe {
                            break;
                        }
                        probe = parent;
                    } else {
                        break;
                    }
                }
                Err(err) => return Err(format!("Filesystem check failed: {err}")),
            }
        }

        Ok((norm, abs))
    }

    fn mark_internal_write(&self, norm_rel: &str, payload: Option<&[u8]>) {
        if let Ok(mut guard) = self.recent_writes.lock() {
            let now = Instant::now();
            if guard.len() > 256 {
                guard.retain(|_, v| now.duration_since(v.at) <= INTERNAL_WRITE_TTL * 2);
            }
            guard.insert(
                norm_rel.to_lowercase(),
                InternalWriteRecord {
                    at: now,
                    sha256: payload.map(sha256_bytes),
                },
            );
        }
    }

    pub fn exists(&self, rel_path: &str) -> Result<bool, String> {
        let (_, abs) = self.resolve_contained(rel_path, true)?;
        Ok(abs.exists())
    }

    pub fn mkdir(&self, rel_path: &str) -> Result<(), String> {
        let (_, abs) = self.resolve_contained(rel_path, true)?;
        fs::create_dir_all(abs).map_err(|e| format!("mkdir failed: {e}"))
    }

    pub fn stat(&self, rel_path: &str) -> Result<Option<DesktopStatResult>, String> {
        let (_, abs) = self.resolve_contained(rel_path, true)?;
        match fs::metadata(&abs) {
            Ok(meta) => {
                let kind = if meta.is_dir() {
                    "folder"
                } else if meta.is_file() {
                    "file"
                } else {
                    return Ok(None);
                };
                Ok(Some(DesktopStatResult {
                    kind: kind.to_string(),
                    mtime: mtime_ms(&meta),
                    size: meta.len(),
                }))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("stat failed: {e}")),
        }
    }

    pub fn read_text(&self, rel_path: &str) -> Result<String, String> {
        let (_, abs) = self.resolve_contained(rel_path, false)?;
        let meta = fs::metadata(&abs).map_err(|e| format!("read_text stat failed: {e}"))?;
        if meta.len() > MAX_FILE_BYTES {
            return Err("File exceeds the 32 MiB safety limit.".to_string());
        }
        fs::read_to_string(&abs).map_err(|e| format!("read_text failed: {e}"))
    }

    pub fn write_text(&self, rel_path: &str, content: &str) -> Result<(), String> {
        if (content.len() as u64) > MAX_FILE_BYTES {
            return Err("Text payload exceeds the 32 MiB safety limit.".to_string());
        }
        let (norm, abs) = self.resolve_contained(rel_path, false)?;
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir parent failed: {e}"))?;
        }
        self.mark_internal_write(&norm, Some(content.as_bytes()));
        fs::write(&abs, content.as_bytes()).map_err(|e| format!("write_text failed: {e}"))
    }

    pub fn read_binary(&self, rel_path: &str) -> Result<Vec<u8>, String> {
        let (_, abs) = self.resolve_contained(rel_path, false)?;
        let meta = fs::metadata(&abs).map_err(|e| format!("read_binary stat failed: {e}"))?;
        if meta.len() > MAX_FILE_BYTES {
            return Err("Attachment exceeds the 32 MiB safety limit.".to_string());
        }
        fs::read(&abs).map_err(|e| format!("read_binary failed: {e}"))
    }

    pub fn write_binary(&self, rel_path: &str, data: &[u8]) -> Result<(), String> {
        if (data.len() as u64) > MAX_FILE_BYTES {
            return Err("Attachment exceeds the 32 MiB safety limit.".to_string());
        }
        let (norm, abs) = self.resolve_contained(rel_path, false)?;
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir parent failed: {e}"))?;
        }
        self.mark_internal_write(&norm, Some(data));
        fs::write(&abs, data).map_err(|e| format!("write_binary failed: {e}"))
    }

    pub fn list(&self, rel_dir: &str) -> Result<DesktopListDirResult, String> {
        let (norm, abs) = self.resolve_contained(rel_dir, true)?;
        let entries = match fs::read_dir(&abs) {
            Ok(rd) => rd,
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
        for ent in entries.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            let child_rel = if norm.is_empty() {
                name
            } else {
                format!("{norm}/{name}")
            };
            if let Ok(ft) = ent.file_type() {
                if ft.is_dir() {
                    folders.push(child_rel);
                } else if ft.is_file() {
                    files.push(child_rel);
                }
            }
        }
        files.sort();
        folders.sort();
        Ok(DesktopListDirResult { files, folders })
    }

    pub fn list_tree(&self) -> Result<DesktopWorkspaceTree, String> {
        let mut folders = Vec::new();
        let mut files = Vec::new();
        let mut visited_dirs = HashSet::new();
        visited_dirs.insert(self.root_real_path.clone());
        self.walk_tree_rec("", &self.root_real_path, 0, &mut visited_dirs, &mut folders, &mut files);
        folders.sort();
        files.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(DesktopWorkspaceTree { folders, files })
    }

    fn walk_tree_rec(
        &self,
        rel_dir: &str,
        abs_dir: &Path,
        depth: usize,
        visited_dirs: &mut HashSet<PathBuf>,
        folders: &mut Vec<String>,
        files: &mut Vec<DesktopListedFile>,
    ) {
        if depth >= MAX_WALK_DEPTH {
            return;
        }
        let rd = match fs::read_dir(abs_dir) {
            Ok(r) => r,
            Err(_) => return,
        };
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            if is_skipped_walk_segment(&name) {
                continue;
            }
            let Ok(ft) = ent.file_type() else { continue };
            let child_abs = abs_dir.join(&name);
            let (is_dir, is_file) = if is_reparse_or_symlink(&ft, &ent) {
                let Ok(raw_real) = fs::canonicalize(&child_abs) else {
                    continue;
                };
                let sym_real = clean_verbatim_prefix(raw_real);
                if !self.is_inside_root(&sym_real) {
                    continue;
                }
                if sym_real.is_dir() && !visited_dirs.insert(sym_real.clone()) {
                    continue;
                }
                (sym_real.is_dir(), sym_real.is_file())
            } else {
                (ft.is_dir(), ft.is_file())
            };
            let child_rel = if rel_dir.is_empty() {
                name.clone()
            } else {
                format!("{rel_dir}/{name}")
            };
            if is_dir {
                folders.push(child_rel.clone());
                self.walk_tree_rec(&child_rel, &child_abs, depth + 1, visited_dirs, folders, files);
            } else if is_file {
                if let Ok(meta) = ent.metadata() {
                    let ext = Path::new(&name)
                        .extension()
                        .map(|e| e.to_string_lossy().to_lowercase())
                        .unwrap_or_default();
                    files.push(DesktopListedFile {
                        path: child_rel,
                        ext,
                        name,
                        mtime: mtime_ms(&meta),
                        size: meta.len(),
                    });
                }
            }
        }
    }

    pub fn list_recursive(
        &self,
        extensions: &[String],
        scope: Option<&VaultFileScopeInput>,
    ) -> Result<Vec<DesktopListedFile>, String> {
        let wanted: HashSet<String> = extensions
            .iter()
            .map(|e| e.trim_start_matches('.').to_lowercase())
            .collect();
        let mut map: HashMap<String, DesktopListedFile> = HashMap::new();
        let mut visited_dirs = HashSet::new();
        visited_dirs.insert(self.root_real_path.clone());

        if let Some(sc) = scope {
            let clean_dir = sc.directory.replace('\\', "/").trim_matches('/').to_string();
            if !clean_dir.is_empty() {
                if let Ok((norm_dir, abs_dir)) = self.resolve_contained(&clean_dir, true) {
                    visited_dirs.insert(abs_dir.clone());
                    self.walk_filtered_rec(&norm_dir, &abs_dir, 0, &mut visited_dirs, &wanted, &mut map);
                }
            }
            if let Some(extras) = &sc.extra_paths {
                for extra in extras {
                    if let Ok((norm, abs)) = self.resolve_contained(extra, false) {
                        let ext = Path::new(&norm)
                            .extension()
                            .map(|e| e.to_string_lossy().to_lowercase())
                            .unwrap_or_default();
                        if !wanted.contains(&ext) {
                            continue;
                        }
                        if let Ok(meta) = fs::metadata(&abs) {
                            if meta.is_file() {
                                let name = Path::new(&norm)
                                    .file_name()
                                    .map(|n| n.to_string_lossy().to_string())
                                    .unwrap_or_default();
                                map.insert(
                                    norm.to_lowercase(),
                                    DesktopListedFile {
                                        path: norm,
                                        ext,
                                        name,
                                        mtime: mtime_ms(&meta),
                                        size: meta.len(),
                                    },
                                );
                            }
                        }
                    }
                }
            }
        } else {
            self.walk_filtered_rec("", &self.root_real_path, 0, &mut visited_dirs, &wanted, &mut map);
        }

        let mut list: Vec<DesktopListedFile> = map.into_values().collect();
        list.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap_or(std::cmp::Ordering::Equal));
        Ok(list)
    }

    fn walk_filtered_rec(
        &self,
        rel_dir: &str,
        abs_dir: &Path,
        depth: usize,
        visited_dirs: &mut HashSet<PathBuf>,
        wanted: &HashSet<String>,
        out: &mut HashMap<String, DesktopListedFile>,
    ) {
        if depth >= MAX_WALK_DEPTH {
            return;
        }
        let rd = match fs::read_dir(abs_dir) {
            Ok(r) => r,
            Err(_) => return,
        };
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            if is_skipped_walk_segment(&name) {
                continue;
            }
            let Ok(ft) = ent.file_type() else { continue };
            let child_abs = abs_dir.join(&name);
            let (is_dir, is_file) = if is_reparse_or_symlink(&ft, &ent) {
                let Ok(raw_real) = fs::canonicalize(&child_abs) else {
                    continue;
                };
                let sym_real = clean_verbatim_prefix(raw_real);
                if !self.is_inside_root(&sym_real) {
                    continue;
                }
                if sym_real.is_dir() && !visited_dirs.insert(sym_real.clone()) {
                    continue;
                }
                (sym_real.is_dir(), sym_real.is_file())
            } else {
                (ft.is_dir(), ft.is_file())
            };
            let child_rel = if rel_dir.is_empty() {
                name.clone()
            } else {
                format!("{rel_dir}/{name}")
            };
            if is_dir {
                self.walk_filtered_rec(&child_rel, &child_abs, depth + 1, visited_dirs, wanted, out);
            } else if is_file {
                let ext = Path::new(&name)
                    .extension()
                    .map(|e| e.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                if !wanted.contains(&ext) {
                    continue;
                }
                if let Ok(meta) = ent.metadata() {
                    out.insert(
                        child_rel.to_lowercase(),
                        DesktopListedFile {
                            path: child_rel,
                            ext,
                            name,
                            mtime: mtime_ms(&meta),
                            size: meta.len(),
                        },
                    );
                }
            }
        }
    }

    pub fn remove(&self, rel_path: &str) -> Result<(), String> {
        let (norm, abs) = self.resolve_contained(rel_path, false)?;
        self.mark_internal_write(&norm, None);
        match fs::remove_file(&abs) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("remove failed: {e}")),
        }
    }

    pub fn trash(&self, rel_path: &str) -> Result<(), String> {
        let (norm, abs) = self.resolve_contained(rel_path, false)?;
        let meta = match fs::metadata(&abs) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("trash stat failed: {e}")),
        };
        if !meta.is_file() {
            return Err("Only files may be moved to trash.".to_string());
        }
        let trash_dir = self.root_real_path.join(".trash");
        fs::create_dir_all(&trash_dir).map_err(|e| format!("create .trash failed: {e}"))?;

        let file_name = Path::new(&norm)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "trashed".to_string());
        let stem = Path::new(&file_name)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| file_name.clone());
        let ext = Path::new(&file_name)
            .extension()
            .map(|e| format!(".{}", e.to_string_lossy()))
            .unwrap_or_default();

        let mut candidate = trash_dir.join(&file_name);
        let mut counter = 2usize;
        while candidate.exists() {
            candidate = trash_dir.join(format!("{stem}-{counter}{ext}"));
            counter += 1;
        }
        self.mark_internal_write(&norm, None);
        fs::rename(&abs, &candidate).map_err(|e| format!("trash move failed: {e}"))
    }

    pub fn rename(&self, from_rel: &str, to_rel: &str) -> Result<(), String> {
        let (from_norm, from_abs) = self.resolve_contained(from_rel, false)?;
        let (to_norm, to_abs) = self.resolve_contained(to_rel, false)?;
        if from_abs == to_abs {
            return Ok(());
        }
        if let Some(parent) = to_abs.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("rename mkdir failed: {e}"))?;
        }
        let to_ext = Path::new(&to_norm)
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        let existing_bytes = if is_watched_ext(&to_ext) {
            fs::read(&from_abs).ok()
        } else {
            None
        };
        self.mark_internal_write(&from_norm, None);
        self.mark_internal_write(&to_norm, existing_bytes.as_deref());
        fs::rename(&from_abs, &to_abs).map_err(|e| format!("rename failed: {e}"))
    }

    pub fn rmdir(&self, rel_dir: &str) -> Result<(), String> {
        let (_, abs) = self.resolve_contained(rel_dir, false)?;
        match fs::remove_dir(&abs) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Ok(()), // Ignore non-empty dir just like Node ENOTEMPTY handler
        }
    }

    pub fn start_watching<F>(&self, on_change: F)
    where
        F: Fn(DesktopFileChangeEvent) + Send + Sync + 'static,
    {
        self.stop_watching();
        let root = self.root_real_path.clone();
        let writes = self.recent_writes.clone();
        let session_token = self.session_token.clone();
        let cb = Arc::new(on_change);

        let watcher_res = RecommendedWatcher::new(
            move |res: Result<notify::Event, notify::Error>| {
                let Ok(event) = res else { return };
                for abs_path in event.paths {
                    let clean_abs = clean_verbatim_prefix(abs_path);
                    let Ok(rel_os) = clean_abs.strip_prefix(&root) else {
                        continue;
                    };
                    let rel = rel_os.to_string_lossy().replace('\\', "/");
                    if rel.is_empty() {
                        continue;
                    }
                    if rel.split('/').any(is_skipped_walk_segment) {
                        continue;
                    }
                    let ext = Path::new(&rel)
                        .extension()
                        .map(|e| e.to_string_lossy().to_lowercase())
                        .unwrap_or_default();
                    if !is_watched_ext(&ext) {
                        continue;
                    }

                    // Hash-based self-write echo check
                    let key = rel.to_lowercase();
                    let is_echo = if let Ok(mut guard) = writes.lock() {
                        if let Some(rec) = guard.get(&key) {
                            if Instant::now().duration_since(rec.at) > INTERNAL_WRITE_TTL {
                                guard.remove(&key);
                                false
                            } else if let Some(expected_hash) = rec.sha256 {
                                fs::read(&clean_abs)
                                    .map(|b| sha256_bytes(&b) == expected_hash)
                                    .unwrap_or(false)
                            } else {
                                !clean_abs.exists()
                            }
                        } else {
                            false
                        }
                    } else {
                        false
                    };

                    if is_echo {
                        continue;
                    }

                    let kind = if clean_abs.is_file() {
                        "modify"
                    } else {
                        "delete"
                    };
                    cb(DesktopFileChangeEvent {
                        kind: kind.to_string(),
                        path: rel,
                        session_token: session_token.clone(),
                    });
                }
            },
            NotifyConfig::default(),
        );

        if let Ok(mut w) = watcher_res {
            if w.watch(&self.root_real_path, RecursiveMode::Recursive).is_ok() {
                if let Ok(mut guard) = self.watcher.lock() {
                    *guard = Some(w);
                }
            }
        }
    }

    pub fn stop_watching(&self) {
        if let Ok(mut guard) = self.watcher.lock() {
            *guard = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_safe_rel_path_blocks_traversal_and_reserved_names() {
        assert!(normalize_safe_rel_path("../secret.md", false).is_err());
        assert!(normalize_safe_rel_path("notes/../../secret.md", false).is_err());
        assert!(normalize_safe_rel_path("C:/Windows/System32", false).is_err());
        assert!(normalize_safe_rel_path("CON.md", false).is_err());
        assert!(normalize_safe_rel_path("notes/NUL.txt", false).is_err());
        assert!(normalize_safe_rel_path("notes/trailing.", false).is_err());
        assert_eq!(normalize_safe_rel_path("notes\\sub/card.md", false).unwrap(), "notes/sub/card.md");
    }

    #[test]
    fn sandbox_handles_ntfs_junction_cycles_and_blocks_outside_escape() {
        let base = std::env::temp_dir().join(format!("yj_sb_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let ws = base.join("ws");
        let outside = base.join("outside");
        fs::create_dir_all(ws.join("notes")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(ws.join("notes/ok.md"), "# ok").unwrap();
        fs::write(outside.join("leak.md"), "# leak").unwrap();

        #[cfg(windows)]
        {
            let _ = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J", ws.join("notes\\loop_self").to_str().unwrap(), ws.to_str().unwrap()])
                .output();
            let _ = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J", ws.join("notes\\escape_out").to_str().unwrap(), outside.to_str().unwrap()])
                .output();
        }

        let sb = WorkspaceSandbox::open(&ws).unwrap();
        let tree = sb.list_tree().unwrap();
        assert!(tree.files.iter().any(|f| f.path == "notes/ok.md"));
        assert!(!tree.files.iter().any(|f| f.path.contains("leak.md")));

        let rec = sb.list_recursive(&["md".to_string()], None).unwrap();
        assert!(rec.iter().any(|f| f.path == "notes/ok.md"));
        assert!(!rec.iter().any(|f| f.path.contains("leak.md")));

        #[cfg(windows)]
        {
            let _ = fs::remove_dir(ws.join("notes\\loop_self"));
            let _ = fs::remove_dir(ws.join("notes\\escape_out"));
        }
        let _ = fs::remove_dir_all(&base);
    }
}
