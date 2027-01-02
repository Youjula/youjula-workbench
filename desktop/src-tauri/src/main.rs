#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup_fs;
mod network;
mod sandbox;
mod state;
mod win_platform;

use backup_fs::{same_or_nested_path, ExternalDirSessionRegistry};
use base64::Engine;
use network::{
    fetch_public_url_safe, resolve_and_assert_public_host, DesktopAiHttpReq, DesktopAiHttpRes,
    DesktopHttpFetchOpts, DesktopHttpFetchWireResult, MainAiHttpManager,
};
use percent_encoding::percent_decode_str;
use sandbox::{
    DesktopListDirResult, DesktopListedFile, DesktopStatResult, DesktopWorkspaceTree,
    VaultFileScopeInput, WorkspaceSandbox,
};
use serde::Serialize;
use state::{DesktopStateStore, WindowBoundsState, WorkspaceDescriptor};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

struct AppRuntime {
    state_store: Mutex<DesktopStateStore>,
    sandbox: RwLock<Option<Arc<WorkspaceSandbox>>>,
    ai_http: Arc<MainAiHttpManager>,
    ext_dirs: ExternalDirSessionRegistry,
    bounds_dirty: AtomicBool,
    bounds_last_change_ms: AtomicU64,
    bounds_worker_running: AtomicBool,
    close_approved: AtomicBool,
    close_in_progress: AtomicBool,
    close_waiter: Mutex<Option<std::sync::mpsc::Sender<bool>>>,
}

#[derive(Debug, Clone, Serialize)]
struct DesktopBootState {
    #[serde(rename = "appVersion")]
    app_version: String,
    platform: String,
    #[serde(rename = "uiTheme")]
    ui_theme: String,
    #[serde(rename = "activeWorkspace")]
    active_workspace: Option<WorkspaceDescriptor>,
    #[serde(rename = "recentWorkspaces")]
    recent_workspaces: Vec<WorkspaceDescriptor>,
    secrets: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
struct ExternalBackupSessionInfo {
    token: String,
    #[serde(rename = "dirPath")]
    dir_path: String,
    #[serde(rename = "configDir")]
    config_dir: String,
}

#[derive(Debug, Clone, Serialize)]
struct ExternalRestoreSessionInfo {
    #[serde(rename = "backupToken")]
    backup_token: String,
    #[serde(rename = "backupDir")]
    backup_dir: String,
    #[serde(rename = "targetToken")]
    target_token: String,
    #[serde(rename = "targetDir")]
    target_dir: String,
}

fn mime_for_rel_path(rel: &str) -> &'static str {
    let ext = Path::new(rel)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn is_immutable_sha256_asset(rel: &str) -> bool {
    let stem = Path::new(rel)
        .file_stem()
        .map(|s| s.to_string_lossy())
        .unwrap_or_default();
    stem.len() == 64 && stem.bytes().all(|b| b.is_ascii_hexdigit())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_allowed_asset_origin(request: &tauri::http::Request<Vec<u8>>) -> bool {
    let Some(origin_val) = request.headers().get("origin") else {
        return true;
    };
    let Ok(origin_str) = origin_val.to_str() else {
        return false;
    };
    matches!(
        origin_str.trim().to_ascii_lowercase().as_str(),
        "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost"
    )
}

fn has_hidden_dot_segment(rel: &str) -> bool {
    rel.replace('\\', "/")
        .split('/')
        .any(|seg| seg.starts_with('.'))
}

fn clone_active_sandbox(rt: &AppRuntime) -> Result<Arc<WorkspaceSandbox>, String> {
    let guard = rt.sandbox.read().map_err(|_| "Sandbox lock poisoned")?;
    guard
        .as_ref()
        .cloned()
        .ok_or_else(|| "No active workspace is currently open.".to_string())
}

async fn run_in_sandbox<T, F>(
    rt: &Arc<AppRuntime>,
    expected_token: Option<String>,
    f: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&WorkspaceSandbox) -> Result<T, String> + Send + 'static,
{
    let sb = clone_active_sandbox(rt)?;
    if let Some(tok) = expected_token {
        if !tok.is_empty() && tok != sb.session_token {
            return Err("Workspace session changed; stale request rejected.".to_string());
        }
    }
    tauri::async_runtime::spawn_blocking(move || f(&sb))
        .await
        .map_err(|e| e.to_string())?
}

async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

fn build_boot_state(app_version: String, rt: &AppRuntime) -> DesktopBootState {
    let active_info = rt.sandbox.read().ok().and_then(|g| {
        g.as_ref().map(|s| {
            (
                s.root_real_path.to_string_lossy().to_string(),
                s.session_token.clone(),
            )
        })
    });

    let store_guard = rt.state_store.lock().expect("state store lock");
    let active_desc = active_info.map(|(p, tok)| {
        let mut d = store_guard.describe_workspace(&p, 0);
        d.session_token = Some(tok);
        d
    });

    DesktopBootState {
        app_version,
        platform: if cfg!(windows) {
            "win32".to_string()
        } else if cfg!(target_os = "macos") {
            "darwin".to_string()
        } else {
            "linux".to_string()
        },
        ui_theme: store_guard.config.ui_theme.clone(),
        active_workspace: active_desc,
        recent_workspaces: store_guard.list_recent_descriptors(),
        secrets: store_guard.get_decrypted_secrets(),
    }
}

fn activate_workspace_internal(
    app: &AppHandle,
    rt: &AppRuntime,
    abs_dir: &Path,
) -> Result<(), String> {
    let next_sb = Arc::new(WorkspaceSandbox::open(abs_dir)?);
    let root_path = next_sb.root_real_path.clone();
    let app_for_watch = app.clone();
    next_sb.start_watching(move |ev| {
        let _ = app_for_watch.emit("desktop:file-changed", ev);
    });

    {
        let mut sb_guard = rt.sandbox.write().map_err(|_| "Sandbox lock poisoned")?;
        if let Some(old) = sb_guard.take() {
            old.stop_watching();
        }
        *sb_guard = Some(next_sb);
    }

    if let Ok(mut st_guard) = rt.state_store.lock() {
        st_guard.record_opened_workspace(&root_path);
    }
    Ok(())
}

fn flush_dirty_bounds_if_any(rt: &AppRuntime) {
    if rt.bounds_dirty.swap(false, Ordering::SeqCst) {
        if let Ok(st) = rt.state_store.lock() {
            st.flush_config();
        }
    }
}

#[tauri::command]
async fn desktop_get_boot_state(
    app: AppHandle,
    rt: State<'_, Arc<AppRuntime>>,
) -> Result<DesktopBootState, String> {
    let ver = app.package_info().version.to_string();
    let rt_clone = rt.inner().clone();
    run_blocking(move || Ok(build_boot_state(ver, &rt_clone))).await
}

#[tauri::command]
async fn desktop_pick_workspace(
    app: AppHandle,
    rt: State<'_, Arc<AppRuntime>>,
    mode: String,
) -> Result<Option<DesktopBootState>, String> {
    let title = if mode == "create" {
        "选择或新建本地工作空间文件夹"
    } else {
        "打开工作空间或 Obsidian 笔记库"
    };
    let ver = app.package_info().version.to_string();
    let rt_clone = rt.inner().clone();
    let app_clone = app.clone();
    run_blocking(move || {
        let Some(folder) = win_platform::pick_folder_dialog(title) else {
            return Ok(None);
        };
        activate_workspace_internal(&app_clone, &rt_clone, &folder)?;
        Ok(Some(build_boot_state(ver, &rt_clone)))
    })
    .await
}

#[tauri::command]
async fn desktop_open_workspace_path(
    app: AppHandle,
    rt: State<'_, Arc<AppRuntime>>,
    abs_path: String,
) -> Result<DesktopBootState, String> {
    let trimmed = abs_path.trim().to_string();
    if trimmed.is_empty() {
        return Err("Invalid workspace path.".to_string());
    }
    let ver = app.package_info().version.to_string();
    let rt_clone = rt.inner().clone();
    let app_clone = app.clone();
    run_blocking(move || {
        let p = Path::new(&trimmed);
        if !p.exists() {
            return Err(format!("找不到该文件夹：{trimmed}"));
        }
        activate_workspace_internal(&app_clone, &rt_clone, p)?;
        Ok(build_boot_state(ver, &rt_clone))
    })
    .await
}

#[tauri::command]
async fn desktop_close_workspace(
    app: AppHandle,
    rt: State<'_, Arc<AppRuntime>>,
) -> Result<DesktopBootState, String> {
    let ver = app.package_info().version.to_string();
    let rt_clone = rt.inner().clone();
    run_blocking(move || {
        if let Ok(mut guard) = rt_clone.sandbox.write() {
            if let Some(old) = guard.take() {
                old.stop_watching();
            }
        }
        if let Ok(mut st) = rt_clone.state_store.lock() {
            st.clear_active_workspace();
        }
        Ok(build_boot_state(ver, &rt_clone))
    })
    .await
}

#[tauri::command]
async fn desktop_remove_recent_workspace(
    app: AppHandle,
    rt: State<'_, Arc<AppRuntime>>,
    abs_path: String,
) -> Result<DesktopBootState, String> {
    let ver = app.package_info().version.to_string();
    let rt_clone = rt.inner().clone();
    run_blocking(move || {
        let trimmed = abs_path.trim();
        if !trimmed.is_empty() {
            if let Ok(mut guard) = rt_clone.sandbox.write() {
                let matches_active = guard.as_ref().map_or(false, |sb| {
                    sb.root_real_path
                        .to_string_lossy()
                        .eq_ignore_ascii_case(trimmed)
                });
                if matches_active {
                    if let Some(old) = guard.take() {
                        old.stop_watching();
                    }
                }
            }
            if let Ok(mut st) = rt_clone.state_store.lock() {
                st.remove_recent_workspace(trimmed);
            }
        }
        Ok(build_boot_state(ver, &rt_clone))
    })
    .await
}

#[tauri::command]
async fn desktop_set_ui_theme(
    app: AppHandle,
    rt: State<'_, Arc<AppRuntime>>,
    theme: String,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let tauri_theme = match theme.as_str() {
            "dark" => Some(tauri::Theme::Dark),
            "light" => Some(tauri::Theme::Light),
            _ => None,
        };
        let _ = win.set_theme(tauri_theme);
    }
    let rt_clone = rt.inner().clone();
    run_blocking(move || {
        if let Ok(mut st) = rt_clone.state_store.lock() {
            st.set_ui_theme(&theme);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn desktop_reveal_in_explorer(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: Option<String>,
) -> Result<bool, String> {
    run_in_sandbox(rt.inner(), None, move |sb| match rel_path {
        None => Ok(win_platform::reveal_in_explorer(&sb.root_real_path, false)),
        Some(rel) if rel.trim().is_empty() => {
            Ok(win_platform::reveal_in_explorer(&sb.root_real_path, false))
        }
        Some(rel) => {
            let (_, abs) = sb.resolve_contained(&rel, false)?;
            if abs.exists() {
                Ok(win_platform::reveal_in_explorer(&abs, true))
            } else if let Some(parent) = abs.parent() {
                Ok(win_platform::reveal_in_explorer(parent, false))
            } else {
                Ok(false)
            }
        }
    })
    .await
}

#[tauri::command]
async fn desktop_open_in_default_app(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
) -> Result<bool, String> {
    run_in_sandbox(rt.inner(), None, move |sb| {
        let (_, abs) = sb.resolve_contained(&rel_path, false)?;
        Ok(win_platform::open_file_in_default_app(&abs))
    })
    .await
}

#[tauri::command]
async fn desktop_open_external_url(url: String) -> Result<bool, String> {
    run_blocking(move || Ok(win_platform::open_external_http_url(&url))).await
}

#[tauri::command]
async fn desktop_fs_exists(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    workspace_token: Option<String>,
) -> Result<bool, String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.exists(&rel_path)).await
}

#[tauri::command]
async fn desktop_fs_mkdir(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    workspace_token: Option<String>,
) -> Result<(), String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.mkdir(&rel_path)).await
}

#[tauri::command]
async fn desktop_fs_read_text(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    workspace_token: Option<String>,
) -> Result<String, String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.read_text(&rel_path)).await
}

#[tauri::command]
async fn desktop_fs_write_text(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    content: String,
    workspace_token: Option<String>,
) -> Result<(), String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| {
        sb.write_text(&rel_path, &content)
    })
    .await
}

#[tauri::command]
async fn desktop_fs_read_binary_raw(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    workspace_token: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    let bytes =
        run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.read_binary(&rel_path)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn desktop_fs_read_binary_b64(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    workspace_token: Option<String>,
) -> Result<String, String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| {
        let bytes = sb.read_binary(&rel_path)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
    })
    .await
}

#[tauri::command]
async fn desktop_fs_write_binary_b64(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    data_b64: String,
    workspace_token: Option<String>,
) -> Result<(), String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&data_b64)
            .map_err(|e| format!("Invalid base64 binary data: {e}"))?;
        sb.write_binary(&rel_path, &bytes)
    })
    .await
}

#[tauri::command]
async fn desktop_fs_stat(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    workspace_token: Option<String>,
) -> Result<Option<DesktopStatResult>, String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.stat(&rel_path)).await
}

#[tauri::command]
async fn desktop_fs_list(
    rt: State<'_, Arc<AppRuntime>>,
    rel_dir: String,
    workspace_token: Option<String>,
) -> Result<DesktopListDirResult, String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.list(&rel_dir)).await
}

#[tauri::command]
async fn desktop_fs_list_tree(
    rt: State<'_, Arc<AppRuntime>>,
    workspace_token: Option<String>,
) -> Result<DesktopWorkspaceTree, String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.list_tree()).await
}

#[tauri::command]
async fn desktop_fs_list_recursive(
    rt: State<'_, Arc<AppRuntime>>,
    extensions: Vec<String>,
    scope: Option<VaultFileScopeInput>,
    workspace_token: Option<String>,
) -> Result<Vec<DesktopListedFile>, String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| {
        sb.list_recursive(&extensions, scope.as_ref())
    })
    .await
}

#[tauri::command]
async fn desktop_fs_remove(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    workspace_token: Option<String>,
) -> Result<(), String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.remove(&rel_path)).await
}

#[tauri::command]
async fn desktop_fs_trash(
    rt: State<'_, Arc<AppRuntime>>,
    rel_path: String,
    workspace_token: Option<String>,
) -> Result<(), String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.trash(&rel_path)).await
}

#[tauri::command]
async fn desktop_fs_rename(
    rt: State<'_, Arc<AppRuntime>>,
    from_rel: String,
    to_rel: String,
    workspace_token: Option<String>,
) -> Result<(), String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| {
        sb.rename(&from_rel, &to_rel)
    })
    .await
}

#[tauri::command]
async fn desktop_fs_rmdir(
    rt: State<'_, Arc<AppRuntime>>,
    rel_dir: String,
    workspace_token: Option<String>,
) -> Result<(), String> {
    run_in_sandbox(rt.inner(), workspace_token, move |sb| sb.rmdir(&rel_dir)).await
}

#[tauri::command]
async fn desktop_secret_set(
    rt: State<'_, Arc<AppRuntime>>,
    id: String,
    value: String,
) -> Result<bool, String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || {
        if let Ok(mut st) = rt_clone.state_store.lock() {
            Ok(st.set_secret(&id, &value))
        } else {
            Ok(false)
        }
    })
    .await
}

#[tauri::command]
async fn desktop_assert_public_host(hostname: String) -> Result<(), String> {
    run_blocking(move || resolve_and_assert_public_host(&hostname, 443).map(|_| ())).await
}

#[tauri::command]
async fn desktop_http_fetch(
    url: String,
    opts: Option<DesktopHttpFetchOpts>,
) -> Result<DesktopHttpFetchWireResult, String> {
    run_blocking(move || fetch_public_url_safe(&url, opts.unwrap_or_default())).await
}

#[tauri::command]
async fn desktop_ai_http_start(
    app: AppHandle,
    rt: State<'_, Arc<AppRuntime>>,
    request_id: String,
    req: DesktopAiHttpReq,
) -> Result<DesktopAiHttpRes, String> {
    let ai_mgr = rt.ai_http.clone();
    run_blocking(move || {
        ai_mgr.execute(request_id, req, |chunk_ev| {
            let _ = app.emit("desktop:ai-http-chunk", chunk_ev);
        })
    })
    .await
}

#[tauri::command]
fn desktop_ai_http_abort(rt: State<'_, Arc<AppRuntime>>, request_id: String) {
    rt.ai_http.abort(&request_id);
}

#[tauri::command]
fn desktop_before_close_flushed(rt: State<'_, Arc<AppRuntime>>, ok: bool) {
    if let Ok(mut guard) = rt.close_waiter.lock() {
        if let Some(tx) = guard.take() {
            let _ = tx.send(ok);
        }
    }
}

#[tauri::command]
fn desktop_request_close(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.close();
    }
}

// --- External Cold-Backup / Verify / Restore Directory Session Commands ---

#[tauri::command]
async fn desktop_ext_open_export_session(
    rt: State<'_, Arc<AppRuntime>>,
    dest_dir: Option<String>,
) -> Result<Option<ExternalBackupSessionInfo>, String> {
    let sb = clone_active_sandbox(rt.inner())?;
    let ws_root = sb.root_real_path.clone();
    let config_dir = sb.config_dir.clone();
    let rt_clone = rt.inner().clone();

    run_blocking(move || {
        let target_dir = match dest_dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(explicit) => PathBuf::from(explicit),
            None => {
                let Some(p) = win_platform::pick_folder_dialog(
                    "选择用于保存冷备快照的空文件夹（须位于当前工作空间之外）",
                ) else {
                    return Ok(None);
                };
                p
            }
        };

        if same_or_nested_path(&ws_root, &target_dir) {
            return Err("备份输出文件夹必须位于当前工作空间目录之外，避免递归套娃备份。".to_string());
        }
        fs::create_dir_all(&target_dir).map_err(|e| format!("无法创建备份目录: {e}"))?;
        if fs::read_dir(&target_dir)
            .map_err(|e| e.to_string())?
            .next()
            .is_some()
        {
            return Err("请选择一个空文件夹存放冷备快照，以免覆盖已有备份文件。".to_string());
        }

        let dir_str = target_dir.to_string_lossy().to_string();
        let token = rt_clone.ext_dirs.register(target_dir)?;
        Ok(Some(ExternalBackupSessionInfo {
            token,
            dir_path: dir_str,
            config_dir,
        }))
    })
    .await
}

#[tauri::command]
async fn desktop_ext_open_verify_session(
    rt: State<'_, Arc<AppRuntime>>,
    backup_dir: Option<String>,
) -> Result<Option<ExternalBackupSessionInfo>, String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || {
        let target_dir = match backup_dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(explicit) => PathBuf::from(explicit),
            None => {
                let Some(p) = win_platform::pick_folder_dialog(
                    "选择要校验的冷备快照文件夹（含 backup-manifest.json）",
                ) else {
                    return Ok(None);
                };
                p
            }
        };

        let dir_str = target_dir.to_string_lossy().to_string();
        let token = rt_clone.ext_dirs.register(target_dir)?;
        Ok(Some(ExternalBackupSessionInfo {
            token,
            dir_path: dir_str,
            config_dir: ".youjula".to_string(),
        }))
    })
    .await
}

#[tauri::command]
async fn desktop_ext_open_restore_session(
    rt: State<'_, Arc<AppRuntime>>,
    backup_dir: Option<String>,
    target_workspace_dir: Option<String>,
) -> Result<Option<ExternalRestoreSessionInfo>, String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || {
        let src_dir = match backup_dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            Some(explicit) => PathBuf::from(explicit),
            None => {
                let Some(p) = win_platform::pick_folder_dialog(
                    "第 1 步：选择冷备快照文件夹（含 backup-manifest.json）",
                ) else {
                    return Ok(None);
                };
                p
            }
        };

        let dst_dir = match target_workspace_dir
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            Some(explicit) => PathBuf::from(explicit),
            None => {
                let Some(p) = win_platform::pick_folder_dialog(
                    "第 2 步：选择恢复目标空文件夹（将还原为新工作空间）",
                ) else {
                    return Ok(None);
                };
                p
            }
        };

        if same_or_nested_path(&src_dir, &dst_dir) {
            return Err("恢复目标目录不能与备份快照目录相同或互相包含。".to_string());
        }

        let backup_str = src_dir.to_string_lossy().to_string();
        let target_str = dst_dir.to_string_lossy().to_string();
        let backup_token = rt_clone.ext_dirs.register(src_dir)?;
        let target_token = rt_clone.ext_dirs.register(dst_dir)?;
        Ok(Some(ExternalRestoreSessionInfo {
            backup_token,
            backup_dir: backup_str,
            target_token,
            target_dir: target_str,
        }))
    })
    .await
}

#[tauri::command]
fn desktop_ext_close_session(rt: State<'_, Arc<AppRuntime>>, token: String) {
    rt.ext_dirs.close(&token);
}

#[tauri::command]
async fn desktop_ext_exists(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel: String,
) -> Result<bool, String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || rt_clone.ext_dirs.exists(&token, &rel)).await
}

#[tauri::command]
async fn desktop_ext_mkdir(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel: String,
) -> Result<(), String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || rt_clone.ext_dirs.mkdir(&token, &rel)).await
}

#[tauri::command]
async fn desktop_ext_read_text(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel: String,
) -> Result<String, String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || rt_clone.ext_dirs.read_text(&token, &rel)).await
}

#[tauri::command]
async fn desktop_ext_write_text(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel: String,
    content: String,
) -> Result<(), String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || rt_clone.ext_dirs.write_text(&token, &rel, &content)).await
}

#[tauri::command]
async fn desktop_ext_read_binary_raw(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel: String,
) -> Result<tauri::ipc::Response, String> {
    let rt_clone = rt.inner().clone();
    let bytes = run_blocking(move || rt_clone.ext_dirs.read_binary(&token, &rel)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn desktop_ext_read_binary_b64(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel: String,
) -> Result<String, String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || rt_clone.ext_dirs.read_binary_b64(&token, &rel)).await
}

#[tauri::command]
async fn desktop_ext_write_binary_b64(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel: String,
    b64: String,
) -> Result<(), String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || rt_clone.ext_dirs.write_binary_b64(&token, &rel, &b64)).await
}

#[tauri::command]
async fn desktop_ext_remove(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel: String,
) -> Result<(), String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || rt_clone.ext_dirs.remove(&token, &rel)).await
}

#[tauri::command]
async fn desktop_ext_list(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel_dir: String,
) -> Result<DesktopListDirResult, String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || rt_clone.ext_dirs.list(&token, &rel_dir)).await
}

#[tauri::command]
async fn desktop_ext_rmdir(
    rt: State<'_, Arc<AppRuntime>>,
    token: String,
    rel_dir: String,
) -> Result<(), String> {
    let rt_clone = rt.inner().clone();
    run_blocking(move || rt_clone.ext_dirs.rmdir(&token, &rel_dir)).await
}

fn main() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("youjula-asset", |ctx, request, responder| {
            if !matches!(request.method().as_str(), "GET" | "HEAD")
                || !is_allowed_asset_origin(&request)
            {
                responder.respond(
                    tauri::http::Response::builder()
                        .status(403)
                        .body(Vec::new())
                        .unwrap(),
                );
                return;
            }
            let app = ctx.app_handle();
            let rt = app.state::<Arc<AppRuntime>>().inner().clone();
            let uri = request.uri();
            let raw_path = uri.path();
            let stripped = raw_path
                .strip_prefix("/workspace/")
                .unwrap_or_else(|| raw_path.trim_start_matches('/'));
            let decoded = percent_decode_str(stripped).decode_utf8_lossy().to_string();
            if has_hidden_dot_segment(&decoded) {
                responder.respond(
                    tauri::http::Response::builder()
                        .status(403)
                        .body(Vec::new())
                        .unwrap(),
                );
                return;
            }
            let is_head = request.method() == "HEAD";
            let cache_header = if is_immutable_sha256_asset(&decoded) {
                "private, max-age=31536000, immutable"
            } else {
                "no-store"
            };

            let Ok(sb) = clone_active_sandbox(&rt) else {
                responder.respond(
                    tauri::http::Response::builder()
                        .status(404)
                        .body(Vec::new())
                        .unwrap(),
                );
                return;
            };

            tauri::async_runtime::spawn_blocking(move || {
                let result = if is_head {
                    sb.stat(&decoded)
                        .and_then(|st| st.ok_or_else(|| "Not found".to_string()))
                        .map(|_| Vec::new())
                } else {
                    sb.read_binary(&decoded)
                };
                match result {
                    Ok(bytes) => responder.respond(
                        tauri::http::Response::builder()
                            .status(200)
                            .header("Content-Type", mime_for_rel_path(&decoded))
                            .header("X-Content-Type-Options", "nosniff")
                            .header("Cache-Control", cache_header)
                            .body(bytes)
                            .unwrap(),
                    ),
                    Err(_) => responder.respond(
                        tauri::http::Response::builder()
                            .status(404)
                            .body(Vec::new())
                            .unwrap(),
                    ),
                }
            });
        })
        .setup(|app| {
            let user_data_dir = std::env::var("YJ_DESKTOP_USER_DATA")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| {
                    app.path()
                        .app_data_dir()
                        .unwrap_or_else(|_| std::env::temp_dir().join("youjula-workbench-desktop"))
                });

            let state_store = DesktopStateStore::load(user_data_dir);
            let initial_theme = state_store.config.ui_theme.clone();
            let saved_bounds = state_store.config.window_bounds.clone();
            let env_ws = std::env::var("YJ_DESKTOP_WORKSPACE")
                .ok()
                .filter(|s| !s.trim().is_empty());
            let initial_ws = env_ws
                .clone()
                .or_else(|| state_store.config.active_workspace_path.clone());

            let rt = Arc::new(AppRuntime {
                state_store: Mutex::new(state_store),
                sandbox: RwLock::new(None),
                ai_http: Arc::new(MainAiHttpManager::new()),
                ext_dirs: ExternalDirSessionRegistry::new(),
                bounds_dirty: AtomicBool::new(false),
                bounds_last_change_ms: AtomicU64::new(0),
                bounds_worker_running: AtomicBool::new(false),
                close_approved: AtomicBool::new(false),
                close_in_progress: AtomicBool::new(false),
                close_waiter: Mutex::new(None),
            });

            if let Some(ws_path) = initial_ws {
                let p = Path::new(&ws_path);
                if env_ws.is_some() || p.exists() {
                    if activate_workspace_internal(app.handle(), &rt, p).is_err() {
                        if let Ok(mut st) = rt.state_store.lock() {
                            st.clear_active_workspace();
                        }
                    }
                }
            }

            if let Some(win) = app.get_webview_window("main") {
                let tauri_theme = match initial_theme.as_str() {
                    "dark" => Some(tauri::Theme::Dark),
                    "light" => Some(tauri::Theme::Light),
                    _ => None,
                };
                let _ = win.set_theme(tauri_theme);

                if let Some(b) = saved_bounds {
                    let _ = win.set_size(tauri::Size::Logical(tauri::LogicalSize {
                        width: b.width as f64,
                        height: b.height as f64,
                    }));
                    if let (Some(x), Some(y)) = (b.x, b.y) {
                        let _ =
                            win.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
                                x,
                                y,
                            }));
                    }
                    if b.maximized == Some(true) {
                        let _ = win.maximize();
                    }
                }
            }

            app.manage(rt);
            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            let rt = app.state::<Arc<AppRuntime>>().inner().clone();

            match event {
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    let maximized = window.is_maximized().unwrap_or(false);
                    if let (Ok(size), Ok(pos), Ok(scale)) = (
                        window.inner_size(),
                        window.outer_position(),
                        window.scale_factor(),
                    ) {
                        let logical_w = ((size.width as f64) / scale).round() as u32;
                        let logical_h = ((size.height as f64) / scale).round() as u32;
                        if logical_w >= 400 && logical_h >= 300 {
                            if let Ok(mut st) = rt.state_store.lock() {
                                st.set_window_bounds_in_memory(WindowBoundsState {
                                    width: logical_w,
                                    height: logical_h,
                                    x: Some(pos.x),
                                    y: Some(pos.y),
                                    maximized: Some(maximized),
                                });
                            }
                            rt.bounds_last_change_ms.store(now_ms(), Ordering::SeqCst);
                            rt.bounds_dirty.store(true, Ordering::SeqCst);
                            if !rt.bounds_worker_running.swap(true, Ordering::SeqCst) {
                                let rt_timer = rt.clone();
                                std::thread::spawn(move || loop {
                                    loop {
                                        let last = rt_timer.bounds_last_change_ms.load(Ordering::SeqCst);
                                        let elapsed = now_ms().saturating_sub(last);
                                        if elapsed >= 400 {
                                            break;
                                        }
                                        std::thread::sleep(Duration::from_millis((400 - elapsed).max(30)));
                                    }
                                    flush_dirty_bounds_if_any(&rt_timer);
                                    rt_timer.bounds_worker_running.store(false, Ordering::SeqCst);
                                    if !rt_timer.bounds_dirty.load(Ordering::SeqCst)
                                        || rt_timer.bounds_worker_running.swap(true, Ordering::SeqCst)
                                    {
                                        break;
                                    }
                                });
                            }
                        }
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    if rt.close_approved.load(Ordering::SeqCst) {
                        flush_dirty_bounds_if_any(&rt);
                        return;
                    }
                    api.prevent_close();
                    if rt.close_in_progress.swap(true, Ordering::SeqCst) {
                        return;
                    }

                    let (tx, rx) = std::sync::mpsc::channel::<bool>();
                    if let Ok(mut guard) = rt.close_waiter.lock() {
                        *guard = Some(tx);
                    }
                    let _ = window.emit("desktop:before-close-flush", ());

                    let win_clone = window.clone();
                    let rt_clone = rt.clone();
                    std::thread::spawn(move || {
                        let flush_ok = rx.recv_timeout(Duration::from_millis(5000)).unwrap_or(false);
                        rt_clone.close_in_progress.store(false, Ordering::SeqCst);

                        if !flush_ok && !win_platform::confirm_discard_unsaved() {
                            return;
                        }

                        flush_dirty_bounds_if_any(&rt_clone);
                        rt_clone.close_approved.store(true, Ordering::SeqCst);
                        if let Ok(mut sb_guard) = rt_clone.sandbox.write() {
                            if let Some(sb) = sb_guard.take() {
                                sb.stop_watching();
                            }
                        }
                        rt_clone.ai_http.abort_all();
                        let _ = win_clone.destroy();
                    });
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            desktop_get_boot_state,
            desktop_pick_workspace,
            desktop_open_workspace_path,
            desktop_close_workspace,
            desktop_remove_recent_workspace,
            desktop_set_ui_theme,
            desktop_reveal_in_explorer,
            desktop_open_in_default_app,
            desktop_open_external_url,
            desktop_fs_exists,
            desktop_fs_mkdir,
            desktop_fs_read_text,
            desktop_fs_write_text,
            desktop_fs_read_binary_raw,
            desktop_fs_read_binary_b64,
            desktop_fs_write_binary_b64,
            desktop_fs_stat,
            desktop_fs_list,
            desktop_fs_list_tree,
            desktop_fs_list_recursive,
            desktop_fs_remove,
            desktop_fs_trash,
            desktop_fs_rename,
            desktop_fs_rmdir,
            desktop_secret_set,
            desktop_assert_public_host,
            desktop_http_fetch,
            desktop_ai_http_start,
            desktop_ai_http_abort,
            desktop_before_close_flushed,
            desktop_request_close,
            desktop_ext_open_export_session,
            desktop_ext_open_verify_session,
            desktop_ext_open_restore_session,
            desktop_ext_close_session,
            desktop_ext_exists,
            desktop_ext_mkdir,
            desktop_ext_read_text,
            desktop_ext_write_text,
            desktop_ext_read_binary_raw,
            desktop_ext_read_binary_b64,
            desktop_ext_write_binary_b64,
            desktop_ext_remove,
            desktop_ext_list,
            desktop_ext_rmdir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Youjula Workbench Desktop");
}
