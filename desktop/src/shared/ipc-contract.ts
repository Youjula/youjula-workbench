export type DesktopThemePreference = "system" | "light" | "dark";
export type WorkspaceConfigKind = "youjula" | "obsidian";

export interface WorkspaceDescriptor {
  path: string;
  name: string;
  configDir: ".youjula" | ".obsidian";
  kind: WorkspaceConfigKind;
  lastOpenedAt: number;
  missing?: boolean;
  sessionToken?: string;
}

export interface DesktopBootState {
  appVersion: string;
  platform: string;
  uiTheme: DesktopThemePreference;
  activeWorkspace: WorkspaceDescriptor | null;
  recentWorkspaces: WorkspaceDescriptor[];
  secrets: Record<string, string>;
}

export interface DesktopStatResult {
  type: "file" | "folder";
  mtime: number;
  size: number;
}

export interface DesktopListedFile {
  path: string;
  ext: string;
  name: string;
  mtime: number;
  size: number;
}

export interface DesktopWorkspaceTree {
  folders: string[];
  files: DesktopListedFile[];
}

export interface DesktopBackupExportSummary {
  backupDir: string;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
  redactedFields: string[];
}

export interface DesktopBackupVerifySummary {
  backupDir: string;
  fileCount: number;
  totalBytes: number;
  createdAt: string;
  configDir: string;
  pluginVersion: string;
}

export interface DesktopBackupRestoreSummary {
  backupDir: string;
  targetWorkspaceDir: string;
  writtenFilesCount: number;
  skippedIdenticalCount: number;
  totalBytesWritten: number;
}

export interface DesktopHttpFetchOpts {
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface DesktopHttpFetchResult {
  status: number;
  finalUrl: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface DesktopAiHttpReq {
  url: string;
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  stream?: boolean;
}

export interface DesktopAiHttpRes {
  status: number;
  body: string;
  contentType?: string;
}

export interface DesktopAiChunkEvent {
  requestId: string;
  chunkText: string;
  status: number;
  contentType: string;
}

export interface DesktopFileChangeEvent {
  kind: "create" | "modify" | "delete";
  path: string;
  sessionToken?: string;
}

export interface DesktopApi {
  getBootState(): Promise<DesktopBootState>;
  pickAndOpenWorkspace(mode: "create" | "open"): Promise<DesktopBootState | null>;
  openWorkspacePath(absPath: string): Promise<DesktopBootState>;
  closeWorkspace(): Promise<DesktopBootState>;
  removeRecentWorkspace(absPath: string): Promise<DesktopBootState>;
  setUiTheme(theme: DesktopThemePreference): Promise<void>;
  revealInExplorer(relPath?: string): Promise<boolean>;
  openInDefaultApp(relPath: string): Promise<boolean>;
  openExternalUrl(url: string): Promise<boolean>;

  fsExists(relPath: string, workspaceToken?: string): Promise<boolean>;
  fsMkdir(relPath: string, workspaceToken?: string): Promise<void>;
  fsReadText(relPath: string, workspaceToken?: string): Promise<string>;
  fsWriteText(relPath: string, content: string, workspaceToken?: string): Promise<void>;
  fsReadBinary(relPath: string, workspaceToken?: string): Promise<Uint8Array>;
  fsWriteBinary(relPath: string, data: Uint8Array, workspaceToken?: string): Promise<void>;
  fsStat(relPath: string, workspaceToken?: string): Promise<DesktopStatResult | null>;
  fsList(relDir: string, workspaceToken?: string): Promise<{ files: string[]; folders: string[] }>;
  fsListTree(workspaceToken?: string): Promise<DesktopWorkspaceTree>;
  fsListRecursive(
    extensions: readonly string[],
    scope?: { directory: string; extraPaths?: readonly string[] },
    workspaceToken?: string,
  ): Promise<DesktopListedFile[]>;
  fsRemove(relPath: string, workspaceToken?: string): Promise<void>;
  fsTrash(relPath: string, workspaceToken?: string): Promise<void>;
  fsRename(fromRel: string, toRel: string, workspaceToken?: string): Promise<void>;
  fsRmdir(relDir: string, workspaceToken?: string): Promise<void>;

  backupExport(destDir?: string): Promise<DesktopBackupExportSummary | null>;
  backupVerify(backupDir?: string): Promise<DesktopBackupVerifySummary | null>;
  backupRestore(opts?: {
    backupDir?: string;
    targetWorkspaceDir?: string;
    overwriteManaged?: boolean;
  }): Promise<DesktopBackupRestoreSummary | null>;

  secretSet(id: string, value: string): Promise<boolean>;

  assertPublicHost(hostname: string, timeoutMs?: number): Promise<void>;
  httpFetch(url: string, opts?: DesktopHttpFetchOpts): Promise<DesktopHttpFetchResult>;
  aiHttpStart(requestId: string, req: DesktopAiHttpReq): Promise<DesktopAiHttpRes>;
  aiHttpAbort(requestId: string): Promise<void>;
  onAiHttpChunk(cb: (ev: DesktopAiChunkEvent) => void): () => void;

  onWorkspaceFileChanged(cb: (ev: DesktopFileChangeEvent) => void): () => void;
  onBeforeCloseFlush(cb: () => Promise<{ ok: boolean }>): () => void;
}

declare global {
  interface Window {
    youjulaDesktop: DesktopApi;
  }
}
