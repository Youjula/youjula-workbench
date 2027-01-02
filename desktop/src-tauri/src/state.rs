use crate::sandbox::detect_workspace_config;
use crate::win_platform::{dpapi_decrypt, dpapi_encrypt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_RECENT_WORKSPACES: usize = 12;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowBoundsState {
    pub width: u32,
    pub height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maximized: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentWorkspaceEntry {
    pub path: String,
    #[serde(rename = "lastOpenedAt")]
    pub last_opened_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedDesktopConfig {
    #[serde(rename = "schemaVersion")]
    pub schema_version: u32,
    #[serde(rename = "uiTheme")]
    pub ui_theme: String,
    #[serde(rename = "activeWorkspacePath")]
    pub active_workspace_path: Option<String>,
    #[serde(rename = "recentWorkspaces")]
    pub recent_workspaces: Vec<RecentWorkspaceEntry>,
    #[serde(rename = "windowBounds", skip_serializing_if = "Option::is_none")]
    pub window_bounds: Option<WindowBoundsState>,
}

impl Default for PersistedDesktopConfig {
    fn default() -> Self {
        Self {
            schema_version: 1,
            ui_theme: "system".to_string(),
            active_workspace_path: None,
            recent_workspaces: Vec::new(),
            window_bounds: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceDescriptor {
    pub path: String,
    pub name: String,
    #[serde(rename = "configDir")]
    pub config_dir: String,
    pub kind: String,
    #[serde(rename = "lastOpenedAt")]
    pub last_opened_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing: Option<bool>,
    #[serde(rename = "sessionToken", skip_serializing_if = "Option::is_none")]
    pub session_token: Option<String>,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn same_fs_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.replace('/', "\\").to_lowercase() == b.replace('/', "\\").to_lowercase()
    } else {
        a == b
    }
}

fn is_valid_secret_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

pub struct DesktopStateStore {
    pub user_data_dir: PathBuf,
    config_file: PathBuf,
    secrets_file: PathBuf,
    pub config: PersistedDesktopConfig,
    encrypted_secrets: HashMap<String, String>,
}

impl DesktopStateStore {
    pub fn load(user_data_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&user_data_dir);
        let config_file = user_data_dir.join("desktop-config.json");
        let secrets_file = user_data_dir.join("desktop-secrets.json");

        let mut config = fs::read_to_string(&config_file)
            .ok()
            .and_then(|s| serde_json::from_str::<PersistedDesktopConfig>(&s).ok())
            .unwrap_or_default();

        if !matches!(config.ui_theme.as_str(), "light" | "dark" | "system") {
            config.ui_theme = "system".to_string();
        }
        config.recent_workspaces.truncate(MAX_RECENT_WORKSPACES);

        let encrypted_secrets = fs::read_to_string(&secrets_file)
            .ok()
            .and_then(|s| serde_json::from_str::<HashMap<String, String>>(&s).ok())
            .map(|m| {
                m.into_iter()
                    .filter(|(k, _)| is_valid_secret_id(k))
                    .collect()
            })
            .unwrap_or_default();

        Self {
            user_data_dir,
            config_file,
            secrets_file,
            config,
            encrypted_secrets,
        }
    }

    fn save_config(&self) {
        let _ = fs::create_dir_all(&self.user_data_dir);
        if let Ok(json) = serde_json::to_string_pretty(&self.config) {
            let _ = fs::write(&self.config_file, format!("{json}\n"));
        }
    }

    fn save_secrets(&self) {
        let _ = fs::create_dir_all(&self.user_data_dir);
        if let Ok(json) = serde_json::to_string_pretty(&self.encrypted_secrets) {
            let _ = fs::write(&self.secrets_file, format!("{json}\n"));
        }
    }

    pub fn set_ui_theme(&mut self, theme: &str) {
        if matches!(theme, "light" | "dark" | "system") {
            self.config.ui_theme = theme.to_string();
            self.save_config();
        }
    }

    pub fn set_window_bounds_in_memory(&mut self, bounds: WindowBoundsState) {
        self.config.window_bounds = Some(bounds);
    }

    pub fn flush_config(&self) {
        self.save_config();
    }

    pub fn record_opened_workspace(&mut self, real_path: &Path) {
        let resolved = real_path.to_string_lossy().to_string();
        let now = now_epoch_ms();
        self.config.active_workspace_path = Some(resolved.clone());
        self.config
            .recent_workspaces
            .retain(|item| !same_fs_path(&item.path, &resolved));
        self.config.recent_workspaces.insert(
            0,
            RecentWorkspaceEntry {
                path: resolved,
                last_opened_at: now,
            },
        );
        self.config.recent_workspaces.truncate(MAX_RECENT_WORKSPACES);
        self.save_config();
    }

    pub fn clear_active_workspace(&mut self) {
        self.config.active_workspace_path = None;
        self.save_config();
    }

    pub fn remove_recent_workspace(&mut self, target_path: &str) {
        self.config
            .recent_workspaces
            .retain(|item| !same_fs_path(&item.path, target_path));
        if let Some(active) = &self.config.active_workspace_path {
            if same_fs_path(active, target_path) {
                self.config.active_workspace_path = None;
            }
        }
        self.save_config();
    }

    pub fn describe_workspace(&self, abs_path: &str, last_opened_at: u64) -> WorkspaceDescriptor {
        let p = Path::new(abs_path);
        let exists = p.exists();
        let det = if exists {
            detect_workspace_config(p)
        } else {
            crate::sandbox::WorkspaceConfigDetection {
                config_dir: ".youjula".to_string(),
                kind: "youjula".to_string(),
            }
        };
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| abs_path.to_string());

        WorkspaceDescriptor {
            path: abs_path.to_string(),
            name,
            config_dir: det.config_dir,
            kind: det.kind,
            last_opened_at,
            missing: if exists { None } else { Some(true) },
            session_token: None,
        }
    }

    pub fn list_recent_descriptors(&self) -> Vec<WorkspaceDescriptor> {
        self.config
            .recent_workspaces
            .iter()
            .map(|item| self.describe_workspace(&item.path, item.last_opened_at))
            .collect()
    }

    pub fn get_decrypted_secrets(&self) -> HashMap<String, String> {
        let mut out = HashMap::new();
        for (id, cipher_b64) in &self.encrypted_secrets {
            if let Ok(plain) = dpapi_decrypt(cipher_b64) {
                let trimmed = plain.trim().to_string();
                if !trimmed.is_empty() {
                    out.insert(id.clone(), trimmed);
                }
            }
        }
        out
    }

    pub fn set_secret(&mut self, id: &str, value: &str) -> bool {
        if !is_valid_secret_id(id) {
            return false;
        }
        let trimmed = value.trim();
        if trimmed.is_empty() {
            self.encrypted_secrets.remove(id);
            self.save_secrets();
            return true;
        }
        match dpapi_encrypt(trimmed) {
            Ok(cipher_b64) => {
                self.encrypted_secrets.insert(id.to_string(), cipher_b64);
                self.save_secrets();
                true
            }
            Err(_) => false,
        }
    }
}
