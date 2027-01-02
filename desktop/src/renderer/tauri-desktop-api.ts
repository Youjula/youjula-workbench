import {
  exportWorkbenchBackup,
  LEGACY_STATE_PATH,
  restoreWorkbenchBackup,
  verifyWorkbenchBackup,
  type VaultPort,
} from "../../../extensions/obsidian-youjula-workbench/src/modules/vault/index.ts";
import type {
  DesktopAiChunkEvent,
  DesktopAiHttpReq,
  DesktopAiHttpRes,
  DesktopApi,
  DesktopBackupExportSummary,
  DesktopBackupRestoreSummary,
  DesktopBackupVerifySummary,
  DesktopBootState,
  DesktopFileChangeEvent,
  DesktopHttpFetchOpts,
  DesktopHttpFetchResult,
  DesktopListedFile,
  DesktopStatResult,
  DesktopThemePreference,
  DesktopWorkspaceTree,
} from "../shared/ipc-contract.ts";

interface TauriGlobal {
  core: {
    invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  };
  event: {
    listen<T>(
      event: string,
      handler: (ev: { payload: T }) => void,
    ): Promise<() => void>;
  };
}

interface ExternalBackupSessionWire {
  token: string;
  dirPath: string;
  configDir: string;
}

interface ExternalRestoreSessionWire {
  backupToken: string;
  backupDir: string;
  targetToken: string;
  targetDir: string;
}

interface HttpFetchWireResult {
  status: number;
  finalUrl: string;
  headers: Record<string, string>;
  bodyBase64: string;
}

function getTauriGlobal(): TauriGlobal | null {
  const w = window as unknown as { __TAURI__?: TauriGlobal };
  return w.__TAURI__ ?? null;
}

export function encodeWorkspaceAssetUrl(relPath: string, cacheBust?: number): string {
  const encoded = relPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const isWinTauri =
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window) &&
    /Windows/i.test(navigator.userAgent);
  const proto =
    typeof window !== "undefined" && window.location.protocol === "https:"
      ? "https:"
      : "http:";
  const base = isWinTauri
    ? `${proto}//youjula-asset.localhost/workspace/${encoded}`
    : `youjula-asset://workspace/${encoded}`;
  return typeof cacheBust === "number" ? `${base}?t=${Math.round(cacheBust)}` : base;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.byteLength));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

function toUint8Array(raw: ArrayBuffer | Uint8Array | number[]): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  return new Uint8Array(raw);
}

function base64ToUint8(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const tauri = getTauriGlobal();
  if (!tauri) {
    throw new Error("Tauri runtime bridge is not available on window.__TAURI__");
  }
  try {
    return await tauri.core.invoke<T>(cmd, args);
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(typeof err === "string" ? err : JSON.stringify(err));
  }
}

function createWorkspaceBackupSourcePort(configDir: string): VaultPort {
  return {
    get configDir() {
      return configDir;
    },
    exists: (rel) => tauriInvoke<boolean>("desktop_fs_exists", { relPath: rel }),
    mkdir: (rel) => tauriInvoke<void>("desktop_fs_mkdir", { relPath: rel }),
    readText: (rel) => tauriInvoke<string>("desktop_fs_read_text", { relPath: rel }),
    writeText: (rel, content) =>
      tauriInvoke<void>("desktop_fs_write_text", { relPath: rel, content }),
    readBinary: async (rel) =>
      toUint8Array(
        await tauriInvoke<ArrayBuffer | Uint8Array | number[]>("desktop_fs_read_binary_raw", {
          relPath: rel,
        }),
      ),
    writeBinary: (rel, data) =>
      tauriInvoke<void>("desktop_fs_write_binary_b64", {
        relPath: rel,
        dataB64: uint8ToBase64(data),
      }),
    remove: (rel) => tauriInvoke<void>("desktop_fs_remove", { relPath: rel }),
    trash: (rel) => tauriInvoke<void>("desktop_fs_trash", { relPath: rel }),
    rename: (fromRel, toRel) =>
      tauriInvoke<void>("desktop_fs_rename", { fromRel, toRel }),
    list: (relDir) =>
      tauriInvoke<{ files: string[]; folders: string[] }>("desktop_fs_list", { relDir }),
    rmdir: (relDir) => tauriInvoke<void>("desktop_fs_rmdir", { relDir }),
  };
}

function createExternalSessionVaultPort(token: string, configDir: string): VaultPort {
  return {
    get configDir() {
      return configDir;
    },
    exists: (rel) => tauriInvoke<boolean>("desktop_ext_exists", { token, rel }),
    mkdir: (rel) => tauriInvoke<void>("desktop_ext_mkdir", { token, rel }),
    readText: (rel) => tauriInvoke<string>("desktop_ext_read_text", { token, rel }),
    writeText: (rel, content) =>
      tauriInvoke<void>("desktop_ext_write_text", { token, rel, content }),
    readBinary: async (rel) =>
      toUint8Array(
        await tauriInvoke<ArrayBuffer | Uint8Array | number[]>("desktop_ext_read_binary_raw", {
          token,
          rel,
        }),
      ),
    writeBinary: (rel, data) =>
      tauriInvoke<void>("desktop_ext_write_binary_b64", {
        token,
        rel,
        b64: uint8ToBase64(data),
      }),
    remove: (rel) => tauriInvoke<void>("desktop_ext_remove", { token, rel }),
    trash: (rel) => tauriInvoke<void>("desktop_ext_remove", { token, rel }),
    rename: async () => {
      throw new Error("Rename is not supported on external backup ports.");
    },
    list: (relDir) =>
      tauriInvoke<{ files: string[]; folders: string[] }>("desktop_ext_list", { token, relDir }),
    rmdir: (relDir) => tauriInvoke<void>("desktop_ext_rmdir", { token, relDir }),
  };
}

export async function installTauriDesktopApiIfNeeded(): Promise<void> {
  if (typeof window === "undefined" || window.youjulaDesktop) return;
  const tauri = getTauriGlobal();
  if (!tauri) return;

  const aiChunkListeners = new Set<(ev: DesktopAiChunkEvent) => void>();
  const fileChangeListeners = new Set<(ev: DesktopFileChangeEvent) => void>();
  const closeFlushHandlers = new Set<() => Promise<{ ok: boolean }>>();

  await Promise.all([
    tauri.event.listen<DesktopAiChunkEvent>("desktop:ai-http-chunk", (ev) => {
      for (const fn of aiChunkListeners) {
        try {
          fn(ev.payload);
        } catch {
          // Isolate listener errors
        }
      }
    }),
    tauri.event.listen<DesktopFileChangeEvent>("desktop:file-changed", (ev) => {
      for (const fn of fileChangeListeners) {
        try {
          fn(ev.payload);
        } catch {
          // Isolate listener errors
        }
      }
    }),
    tauri.event.listen<unknown>("desktop:before-close-flush", () => {
      void (async () => {
        let allOk = true;
        for (const fn of closeFlushHandlers) {
          try {
            const res = await fn();
            if (!res.ok) allOk = false;
          } catch {
            allOk = false;
          }
        }
        await tauriInvoke<void>("desktop_before_close_flushed", { ok: allOk }).catch(() => {});
      })();
    }),
  ]);

  const api: DesktopApi = {
    getBootState: () => tauriInvoke<DesktopBootState>("desktop_get_boot_state"),
    pickAndOpenWorkspace: (mode: "create" | "open") =>
      tauriInvoke<DesktopBootState | null>("desktop_pick_workspace", { mode }),
    openWorkspacePath: (absPath: string) =>
      tauriInvoke<DesktopBootState>("desktop_open_workspace_path", { absPath }),
    closeWorkspace: () => tauriInvoke<DesktopBootState>("desktop_close_workspace"),
    removeRecentWorkspace: (absPath: string) =>
      tauriInvoke<DesktopBootState>("desktop_remove_recent_workspace", { absPath }),
    setUiTheme: (theme: DesktopThemePreference) =>
      tauriInvoke<void>("desktop_set_ui_theme", { theme }),
    revealInExplorer: (relPath?: string) =>
      tauriInvoke<boolean>("desktop_reveal_in_explorer", { relPath: relPath ?? null }),
    openInDefaultApp: (relPath: string) =>
      tauriInvoke<boolean>("desktop_open_in_default_app", { relPath }),
    openExternalUrl: (url: string) =>
      tauriInvoke<boolean>("desktop_open_external_url", { url }),

    fsExists: (relPath: string, workspaceToken?: string) =>
      tauriInvoke<boolean>("desktop_fs_exists", { relPath, workspaceToken: workspaceToken ?? null }),
    fsMkdir: (relPath: string, workspaceToken?: string) =>
      tauriInvoke<void>("desktop_fs_mkdir", { relPath, workspaceToken: workspaceToken ?? null }),
    fsReadText: (relPath: string, workspaceToken?: string) =>
      tauriInvoke<string>("desktop_fs_read_text", { relPath, workspaceToken: workspaceToken ?? null }),
    fsWriteText: (relPath: string, content: string, workspaceToken?: string) =>
      tauriInvoke<void>("desktop_fs_write_text", {
        relPath,
        content,
        workspaceToken: workspaceToken ?? null,
      }),
    fsReadBinary: async (relPath: string, workspaceToken?: string) =>
      toUint8Array(
        await tauriInvoke<ArrayBuffer | Uint8Array | number[]>("desktop_fs_read_binary_raw", {
          relPath,
          workspaceToken: workspaceToken ?? null,
        }),
      ),
    fsWriteBinary: (relPath: string, data: Uint8Array, workspaceToken?: string) =>
      tauriInvoke<void>("desktop_fs_write_binary_b64", {
        relPath,
        dataB64: uint8ToBase64(data),
        workspaceToken: workspaceToken ?? null,
      }),
    fsStat: (relPath: string, workspaceToken?: string) =>
      tauriInvoke<DesktopStatResult | null>("desktop_fs_stat", {
        relPath,
        workspaceToken: workspaceToken ?? null,
      }),
    fsList: (relDir: string, workspaceToken?: string) =>
      tauriInvoke<{ files: string[]; folders: string[] }>("desktop_fs_list", {
        relDir,
        workspaceToken: workspaceToken ?? null,
      }),
    fsListTree: (workspaceToken?: string) =>
      tauriInvoke<DesktopWorkspaceTree>("desktop_fs_list_tree", {
        workspaceToken: workspaceToken ?? null,
      }),
    fsListRecursive: (
      extensions: readonly string[],
      scope?: { directory: string; extraPaths?: readonly string[] },
      workspaceToken?: string,
    ) =>
      tauriInvoke<DesktopListedFile[]>("desktop_fs_list_recursive", {
        extensions: [...extensions],
        scope: scope
          ? {
              directory: scope.directory,
              extraPaths: scope.extraPaths ? [...scope.extraPaths] : null,
            }
          : null,
        workspaceToken: workspaceToken ?? null,
      }),
    fsRemove: (relPath: string, workspaceToken?: string) =>
      tauriInvoke<void>("desktop_fs_remove", { relPath, workspaceToken: workspaceToken ?? null }),
    fsTrash: (relPath: string, workspaceToken?: string) =>
      tauriInvoke<void>("desktop_fs_trash", { relPath, workspaceToken: workspaceToken ?? null }),
    fsRename: (fromRel: string, toRel: string, workspaceToken?: string) =>
      tauriInvoke<void>("desktop_fs_rename", {
        fromRel,
        toRel,
        workspaceToken: workspaceToken ?? null,
      }),
    fsRmdir: (relDir: string, workspaceToken?: string) =>
      tauriInvoke<void>("desktop_fs_rmdir", { relDir, workspaceToken: workspaceToken ?? null }),

    backupExport: async (destDir?: string): Promise<DesktopBackupExportSummary | null> => {
      const sess = await tauriInvoke<ExternalBackupSessionWire | null>(
        "desktop_ext_open_export_session",
        { destDir: destDir ?? null },
      );
      if (!sess) return null;
      try {
        const boot = await tauriInvoke<DesktopBootState>("desktop_get_boot_state");
        const sourcePort = createWorkspaceBackupSourcePort(sess.configDir);
        const backupPort = createExternalSessionVaultPort(sess.token, sess.configDir);
        const res = await exportWorkbenchBackup(sourcePort, backupPort, {
          configDir: sess.configDir,
          pluginId: "youjula-workbench",
          pluginVersion: boot.appVersion,
          legacyStatePath: LEGACY_STATE_PATH,
          sanitizeDataJson: true,
        });
        return {
          backupDir: sess.dirPath,
          fileCount: res.fileCount,
          totalBytes: res.totalBytes,
          createdAt: res.manifest.createdAt,
          redactedFields: res.redactedFields,
        };
      } finally {
        await tauriInvoke<void>("desktop_ext_close_session", { token: sess.token }).catch(() => {});
      }
    },

    backupVerify: async (backupDir?: string): Promise<DesktopBackupVerifySummary | null> => {
      const sess = await tauriInvoke<ExternalBackupSessionWire | null>(
        "desktop_ext_open_verify_session",
        { backupDir: backupDir ?? null },
      );
      if (!sess) return null;
      try {
        const backupPort = createExternalSessionVaultPort(sess.token, sess.configDir);
        const verified = await verifyWorkbenchBackup(backupPort);
        return {
          backupDir: sess.dirPath,
          fileCount: verified.manifest.stats.fileCount,
          totalBytes: verified.manifest.stats.totalBytes,
          createdAt: verified.manifest.createdAt,
          configDir: verified.manifest.configDir,
          pluginVersion: verified.manifest.pluginVersion,
        };
      } finally {
        await tauriInvoke<void>("desktop_ext_close_session", { token: sess.token }).catch(() => {});
      }
    },

    backupRestore: async (opts?: {
      backupDir?: string;
      targetWorkspaceDir?: string;
      overwriteManaged?: boolean;
    }): Promise<DesktopBackupRestoreSummary | null> => {
      const sess = await tauriInvoke<ExternalRestoreSessionWire | null>(
        "desktop_ext_open_restore_session",
        {
          backupDir: opts?.backupDir ?? null,
          targetWorkspaceDir: opts?.targetWorkspaceDir ?? null,
        },
      );
      if (!sess) return null;
      try {
        const backupPort = createExternalSessionVaultPort(sess.backupToken, ".youjula");
        const verified = await verifyWorkbenchBackup(backupPort);
        const targetPort = createExternalSessionVaultPort(
          sess.targetToken,
          verified.manifest.configDir,
        );
        const res = await restoreWorkbenchBackup(backupPort, targetPort, {
          overwriteManaged: opts?.overwriteManaged === true,
        });
        return {
          backupDir: sess.backupDir,
          targetWorkspaceDir: sess.targetDir,
          writtenFilesCount: res.writtenFiles.length,
          skippedIdenticalCount: res.skippedIdentical.length,
          totalBytesWritten: res.totalBytesWritten,
        };
      } finally {
        await Promise.all([
          tauriInvoke<void>("desktop_ext_close_session", { token: sess.backupToken }).catch(() => {}),
          tauriInvoke<void>("desktop_ext_close_session", { token: sess.targetToken }).catch(() => {}),
        ]);
      }
    },

    secretSet: (id: string, value: string) =>
      tauriInvoke<boolean>("desktop_secret_set", { id, value }),

    assertPublicHost: (hostname: string) =>
      tauriInvoke<void>("desktop_assert_public_host", { hostname }),
    httpFetch: async (url: string, opts?: DesktopHttpFetchOpts): Promise<DesktopHttpFetchResult> => {
      const wire = await tauriInvoke<HttpFetchWireResult>("desktop_http_fetch", {
        url,
        opts: opts ?? null,
      });
      return {
        status: wire.status,
        finalUrl: wire.finalUrl,
        headers: wire.headers,
        body: base64ToUint8(wire.bodyBase64),
      };
    },
    aiHttpStart: (requestId: string, req: DesktopAiHttpReq) =>
      tauriInvoke<DesktopAiHttpRes>("desktop_ai_http_start", { requestId, req }),
    aiHttpAbort: (requestId: string) =>
      tauriInvoke<void>("desktop_ai_http_abort", { requestId }),
    onAiHttpChunk: (cb: (ev: DesktopAiChunkEvent) => void) => {
      aiChunkListeners.add(cb);
      return () => {
        aiChunkListeners.delete(cb);
      };
    },

    onWorkspaceFileChanged: (cb: (ev: DesktopFileChangeEvent) => void) => {
      fileChangeListeners.add(cb);
      return () => {
        fileChangeListeners.delete(cb);
      };
    },
    onBeforeCloseFlush: (cb: () => Promise<{ ok: boolean }>) => {
      closeFlushHandlers.add(cb);
      return () => {
        closeFlushHandlers.delete(cb);
      };
    },
  };

  window.youjulaDesktop = api;

  // Route programmatic window.close() through Tauri's CloseRequested flush handshake
  window.close = () => {
    void tauriInvoke<void>("desktop_request_close").catch(() => {});
  };

  // Route external http/https anchor clicks to OS default browser instead of navigating the webview
  document.addEventListener(
    "click",
    (e) => {
      if (e.defaultPrevented) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const href = anchor.href;
      if (!/^https?:\/\//i.test(href)) return;
      if (href.startsWith(window.location.origin) || href.includes("youjula-asset.localhost")) {
        return;
      }
      e.preventDefault();
      void api.openExternalUrl(href);
    },
    true,
  );
}
