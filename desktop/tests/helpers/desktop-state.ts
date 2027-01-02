import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type {
  DesktopThemePreference,
  WorkspaceDescriptor,
} from "../../src/shared/ipc-contract.ts";
import { detectWorkspaceConfig } from "./workspace-sandbox.ts";

export interface WindowBoundsState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
}

export interface PersistedDesktopConfig {
  schemaVersion: 1;
  uiTheme: DesktopThemePreference;
  activeWorkspacePath: string | null;
  recentWorkspaces: Array<{
    path: string;
    lastOpenedAt: number;
  }>;
  windowBounds?: WindowBoundsState;
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

const SECRET_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_RECENT_WORKSPACES = 12;

function defaultConfig(): PersistedDesktopConfig {
  return {
    schemaVersion: 1,
    uiTheme: "system",
    activeWorkspacePath: null,
    recentWorkspaces: [],
  };
}

function sameFsPath(a: string, b: string): boolean {
  const normA = resolve(a);
  const normB = resolve(b);
  return process.platform === "win32"
    ? normA.toLowerCase() === normB.toLowerCase()
    : normA === normB;
}

export class DesktopStateStore {
  private readonly configFile: string;
  private readonly secretsFile: string;
  private config: PersistedDesktopConfig = defaultConfig();
  private encryptedSecrets: Record<string, string> = {};
  private loaded = false;

  constructor(
    readonly userDataDir: string,
    private readonly safeStorage?: SafeStorageLike,
  ) {
    this.configFile = resolve(userDataDir, "desktop-config.json");
    this.secretsFile = resolve(userDataDir, "desktop-secrets.json");
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    await mkdir(this.userDataDir, { recursive: true });
    try {
      const raw = JSON.parse(await readFile(this.configFile, "utf8")) as Partial<PersistedDesktopConfig>;
      const uiTheme: DesktopThemePreference =
        raw.uiTheme === "light" || raw.uiTheme === "dark" || raw.uiTheme === "system"
          ? raw.uiTheme
          : "system";
      const recent = Array.isArray(raw.recentWorkspaces)
        ? raw.recentWorkspaces
            .filter(
              (item): item is { path: string; lastOpenedAt: number } =>
                Boolean(item && typeof item.path === "string" && item.path.trim()),
            )
            .map((item) => ({
              path: resolve(item.path),
              lastOpenedAt: typeof item.lastOpenedAt === "number" ? item.lastOpenedAt : 0,
            }))
        : [];
      this.config = {
        schemaVersion: 1,
        uiTheme,
        activeWorkspacePath:
          typeof raw.activeWorkspacePath === "string" && raw.activeWorkspacePath.trim()
            ? resolve(raw.activeWorkspacePath)
            : null,
        recentWorkspaces: recent.slice(0, MAX_RECENT_WORKSPACES),
        ...(raw.windowBounds ? { windowBounds: raw.windowBounds } : {}),
      };
    } catch {
      this.config = defaultConfig();
    }

    try {
      const rawSecrets = JSON.parse(await readFile(this.secretsFile, "utf8")) as Record<string, unknown>;
      const clean: Record<string, string> = {};
      for (const [key, val] of Object.entries(rawSecrets)) {
        if (SECRET_ID_RE.test(key) && typeof val === "string") {
          clean[key] = val;
        }
      }
      this.encryptedSecrets = clean;
    } catch {
      this.encryptedSecrets = {};
    }
    this.loaded = true;
  }

  private async saveConfig(): Promise<void> {
    await mkdir(dirname(this.configFile), { recursive: true });
    await writeFile(this.configFile, JSON.stringify(this.config, null, 2) + "\n", "utf8");
  }

  private async saveSecrets(): Promise<void> {
    await mkdir(dirname(this.secretsFile), { recursive: true });
    await writeFile(this.secretsFile, JSON.stringify(this.encryptedSecrets, null, 2) + "\n", "utf8");
  }

  getUiTheme(): DesktopThemePreference {
    return this.config.uiTheme;
  }

  async setUiTheme(theme: DesktopThemePreference): Promise<void> {
    await this.ensureLoaded();
    this.config.uiTheme = theme;
    await this.saveConfig();
  }

  getWindowBounds(): WindowBoundsState | undefined {
    return this.config.windowBounds;
  }

  async setWindowBounds(bounds: WindowBoundsState): Promise<void> {
    await this.ensureLoaded();
    this.config.windowBounds = bounds;
    await this.saveConfig();
  }

  getActiveWorkspacePath(): string | null {
    return this.config.activeWorkspacePath;
  }

  async recordOpenedWorkspace(realPath: string): Promise<void> {
    await this.ensureLoaded();
    const resolved = resolve(realPath);
    const now = Date.now();
    this.config.activeWorkspacePath = resolved;
    this.config.recentWorkspaces = [
      { path: resolved, lastOpenedAt: now },
      ...this.config.recentWorkspaces.filter((item) => !sameFsPath(item.path, resolved)),
    ].slice(0, MAX_RECENT_WORKSPACES);
    await this.saveConfig();
  }

  async clearActiveWorkspace(): Promise<void> {
    await this.ensureLoaded();
    this.config.activeWorkspacePath = null;
    await this.saveConfig();
  }

  async removeRecentWorkspace(targetPath: string): Promise<void> {
    await this.ensureLoaded();
    this.config.recentWorkspaces = this.config.recentWorkspaces.filter(
      (item) => !sameFsPath(item.path, targetPath),
    );
    if (this.config.activeWorkspacePath && sameFsPath(this.config.activeWorkspacePath, targetPath)) {
      this.config.activeWorkspacePath = null;
    }
    await this.saveConfig();
  }

  describeWorkspace(absPath: string, lastOpenedAt = Date.now()): WorkspaceDescriptor {
    const resolved = resolve(absPath);
    const exists = existsSync(resolved);
    const { configDir, kind } = exists
      ? detectWorkspaceConfig(resolved)
      : { configDir: ".youjula" as const, kind: "youjula" as const };
    return {
      path: resolved,
      name: basename(resolved) || resolved,
      configDir,
      kind,
      lastOpenedAt,
      ...(exists ? {} : { missing: true }),
    };
  }

  listRecentDescriptors(): WorkspaceDescriptor[] {
    return this.config.recentWorkspaces.map((item) =>
      this.describeWorkspace(item.path, item.lastOpenedAt),
    );
  }

  getDecryptedSecrets(): Record<string, string> {
    const out: Record<string, string> = {};
    if (!this.safeStorage?.isEncryptionAvailable()) {
      return out;
    }
    for (const [id, payload] of Object.entries(this.encryptedSecrets)) {
      try {
        const plain = this.safeStorage.decryptString(Buffer.from(payload, "base64")).trim();
        if (plain) out[id] = plain;
      } catch {
        // Ignore undecryptable key from another user profile.
      }
    }
    return out;
  }

  async setSecret(id: string, value: string): Promise<boolean> {
    await this.ensureLoaded();
    if (!SECRET_ID_RE.test(id)) return false;
    const trimmed = value.trim();
    if (!trimmed) {
      delete this.encryptedSecrets[id];
      await this.saveSecrets();
      return true;
    }
    if (!this.safeStorage?.isEncryptionAvailable()) {
      return false;
    }
    try {
      const cipher = this.safeStorage.encryptString(trimmed);
      this.encryptedSecrets[id] = cipher.toString("base64");
      await this.saveSecrets();
      return true;
    } catch {
      return false;
    }
  }
}
