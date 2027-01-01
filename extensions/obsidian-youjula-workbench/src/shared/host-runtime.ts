/**
 * Host runtime context connecting the bundled React workbench UI to Obsidian ItemView
 * bounds, portal containers, and the Vault-backed API bridge.
 */
export type FetchHandler = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface LiveFileEntry {
  path: string;
  name: string;
  ext: string;
  mtime: number;
}

export type VaultFileScope = { directory: string; extraPaths?: readonly string[] };

export interface LiveFileChangeEvent {
  kind: "modify" | "create" | "delete" | "rename";
  path: string;
  oldPath?: string;
}

export interface ExternalSourceSyncEvent {
  sourceId: string;
  prevText: string;
  revision?: number;
}

export interface AgentCopyFeedbackEvent {
  summary: string;
  text: string;
  rootEl?: Element | null;
}

export interface DroppedVaultFile {
  path: string;
  ext: string;
  trackedSourceId: string | null;
  size?: number;
}

export interface ExtractedPdfContent {
  pageCount: number;
  text: string;
  scannedPageImages?: string[];
}

export interface HostLiveBridge {
  readVaultText: (path: string) => Promise<string | null>;
  readVaultBinary?: (path: string) => Promise<Uint8Array | null>;
  statVaultFile: (path: string) => Promise<{ mtime: number; size: number } | null>;
  writeVaultText: (
    path: string,
    content: string,
    options?: { expectedContent?: string },
  ) => Promise<void>;
  openVaultFile: (path: string) => Promise<void>;
  openLinkText?: (linktext: string, sourcePath: string) => Promise<void>;
  listVaultFiles: (extensions: readonly string[], scope?: VaultFileScope) => Promise<LiveFileEntry[]>;
  getVaultBasePath: () => string | null;
  getAgentOutputDir?: () => string;
  getSourceNotePath: (sourceId: string) => string | null;
  getAttachmentRelPath?: (attachmentId: string) => string | null;
  extractPdfContent?: (
    bytes: Uint8Array,
    opts?: { maxPages?: number; maxChars?: number; renderScannedPages?: number },
  ) => Promise<ExtractedPdfContent | null>;
  getTrackedSourceIdByPath?: (path: string) => string | null;
  warmLiveFiles?: (paths: readonly string[]) => void;
  hasVaultDragPayload?: (
    dataTransfer: DataTransfer | null,
    strict?: boolean,
  ) => boolean;
  resolveDroppedVaultFiles?: (
    dataTransfer: DataTransfer | null,
  ) => Promise<DroppedVaultFile[]>;
  renderMarkdown: (
    markdown: string,
    containerEl: HTMLElement,
    sourcePath: string,
  ) => Promise<() => void>;
}

interface HostBinding {
  root: HTMLElement | null;
  handler: FetchHandler;
  openSourceNote: ((sourceId: string) => Promise<void>) | null;
  liveBridge: HostLiveBridge | null;
}

/** Obsidian migrates DOM between windows. A standalone demo never does. */
export function onHostWindowChange(el: HTMLElement, listener: (owner: Window) => void) {
  type MigratingElement = HTMLElement & { onWindowMigrated?: (fn: typeof listener) => () => void };
  return (el as MigratingElement).onWindowMigrated?.(listener);
}

const bindings: HostBinding[] = [];
let activeBinding: HostBinding | null = null;

const resizeListeners = new Set<() => void>();
const vaultFileChangeListeners = new Set<(event: LiveFileChangeEvent) => void>();
const externalSourceSyncListeners = new Set<(event: ExternalSourceSyncEvent) => void>();
const agentCopyFeedbackListeners = new Set<(event: AgentCopyFeedbackEvent) => void>();

function notifyListeners<T>(listeners: Set<(value: T) => void>, value: T): void {
  listeners.forEach((listener) => {
    try {
      listener(value);
    } catch {
      console.warn("Youjula Workbench: an event listener failed. Other listeners will still be notified.");
    }
  });
}

/** Emit an agent copy event scoped to the originating workbench root so split panes stay isolated. */
export function emitHostAgentCopyFeedback(
  event: AgentCopyFeedbackEvent,
  anchorEl?: Element | null,
): void {
  const binding = resolveBinding(anchorEl);
  const rootEl =
    event.rootEl ??
    anchorEl?.closest(".youjula-workbench-root") ??
    binding?.root ??
    null;
  const payload: AgentCopyFeedbackEvent = { ...event, rootEl };
  notifyListeners(agentCopyFeedbackListeners, payload);
}

/** Subscribe to agent copy feedback events; returns an unsubscribe function. */
export function subscribeHostAgentCopyFeedback(
  listener: (event: AgentCopyFeedbackEvent) => void,
): () => void {
  agentCopyFeedbackListeners.add(listener);
  return () => {
    agentCopyFeedbackListeners.delete(listener);
  };
}

/** Emit a normalized Vault file change event to all live-frame cards. */
export function emitHostVaultFileChange(event: LiveFileChangeEvent): void {
  notifyListeners(vaultFileChangeListeners, event);
}

/** Subscribe to normalized Vault file change events; returns an unsubscribe function. */
export function subscribeHostVaultFileChange(
  listener: (event: LiveFileChangeEvent) => void,
): () => void {
  vaultFileChangeListeners.add(listener);
  return () => {
    vaultFileChangeListeners.delete(listener);
  };
}

/** Emit an external VaultStore source sync event (never fired on local/Undo writes). */
export function emitHostExternalSourceSync(event: ExternalSourceSyncEvent): void {
  notifyListeners(externalSourceSyncListeners, event);
}

/** Subscribe to external VaultStore source sync events; returns an unsubscribe function. */
export function subscribeHostExternalSourceSync(
  listener: (event: ExternalSourceSyncEvent) => void,
): () => void {
  externalSourceSyncListeners.add(listener);
  return () => {
    externalSourceSyncListeners.delete(listener);
  };
}

/** Notify pane-local resize subscribers when the Obsidian ItemView bounds change. */
export function emitHostResize(): void {
  notifyListeners(resizeListeners, undefined);
}

/** Subscribe to pane-local resize events; returns an unsubscribe function. */
export function subscribeHostResize(listener: () => void): () => void {
  resizeListeners.add(listener);
  return () => {
    resizeListeners.delete(listener);
  };
}

function removeBinding(target: HostBinding): void {
  const idx = bindings.indexOf(target);
  if (idx >= 0) bindings.splice(idx, 1);
  if (activeBinding === target) {
    activeBinding = bindings[bindings.length - 1] ?? null;
  }
}

function resolveBinding(anchorEl?: Element | null): HostBinding | null {
  if (anchorEl) {
    const nearestRoot =
      typeof anchorEl.closest === "function"
        ? anchorEl.closest<HTMLElement>(".youjula-workbench-root")
        : null;
    for (let i = bindings.length - 1; i >= 0; i--) {
      const candidate = bindings[i];
      if (!candidate?.root) continue;
      if (
        candidate.root === anchorEl ||
        (nearestRoot !== null && candidate.root === nearestRoot) ||
        candidate.root.contains(anchorEl) ||
        (typeof anchorEl.contains === "function" &&
          anchorEl.contains(candidate.root))
      ) {
        return candidate;
      }
    }
    // A callback from a mounting or closed pane must not run in its sibling.
    if (nearestRoot) return null;
  }
  return activeBinding ?? bindings[bindings.length - 1] ?? null;
}

function resolveHostRoot(anchorEl?: Element | null): HTMLElement | null {
  if (anchorEl && typeof anchorEl.closest === "function") {
    const nearest = anchorEl.closest<HTMLElement>(".youjula-workbench-root");
    if (nearest) return nearest;
  }
  if (anchorEl) {
    for (let i = bindings.length - 1; i >= 0; i--) {
      const candidate = bindings[i];
      if (!candidate?.root) continue;
      if (
        candidate.root === anchorEl ||
        candidate.root.contains(anchorEl) ||
        (typeof anchorEl.contains === "function" &&
          anchorEl.contains(candidate.root))
      ) {
        return candidate.root;
      }
    }
    const inner = anchorEl.querySelector?.<HTMLElement>(".youjula-workbench-root");
    if (inner) return inner;
    if (
      "clientWidth" in anchorEl &&
      typeof anchorEl.getBoundingClientRect === "function"
    ) {
      return anchorEl as HTMLElement;
    }
  }
  return (activeBinding ?? bindings[bindings.length - 1])?.root ?? null;
}

/**
 * Register a workbench leaf runtime binding without disturbing sibling leaves.
 * Returns an unregister callback that only removes this specific leaf.
 */
export function registerHostRuntime(
  root: HTMLElement,
  handler: FetchHandler,
  openSourceNote: ((sourceId: string) => Promise<void>) | null = null,
  liveBridge: HostLiveBridge | null = null,
): () => void {
  for (let i = bindings.length - 1; i >= 0; i--) {
    if (bindings[i]?.root === root) {
      bindings.splice(i, 1);
    }
  }
  const binding: HostBinding = { root, handler, openSourceNote, liveBridge };
  bindings.push(binding);
  activeBinding = binding;
  return () => {
    removeBinding(binding);
  };
}

/** Mark the registered binding containing `root` as the active leaf runtime. */
export function activateHostRuntime(root: HTMLElement | null): void {
  if (!root) return;
  for (let i = bindings.length - 1; i >= 0; i--) {
    const candidate = bindings[i];
    if (
      candidate?.root &&
      (candidate.root === root ||
        candidate.root.contains(root) ||
        root.contains(candidate.root))
    ) {
      activeBinding = candidate;
      return;
    }
  }
}

/** Open the Vault Markdown note corresponding to a workbench source ID. */
export async function hostOpenSourceNote(
  sourceId: string,
  anchorEl?: Element | null,
): Promise<void> {
  const binding = resolveBinding(anchorEl);
  if (binding?.openSourceNote) {
    await binding.openSourceNote(sourceId);
  }
}

export async function hostReadVaultText(
  path: string,
  anchorEl?: Element | null,
): Promise<string | null> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge ? bridge.readVaultText(path) : null;
}

export async function hostReadVaultBinary(
  path: string,
  anchorEl?: Element | null,
): Promise<Uint8Array | null> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge?.readVaultBinary ? bridge.readVaultBinary(path) : null;
}

export function hostWarmLiveFiles(
  paths: readonly string[],
  anchorEl?: Element | null,
): void {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  bridge?.warmLiveFiles?.(paths);
}

export function hostHasVaultDragPayload(
  dataTransfer: DataTransfer | null,
  anchorEl?: Element | null,
  strict = false,
): boolean {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge?.hasVaultDragPayload ? bridge.hasVaultDragPayload(dataTransfer, strict) : false;
}

export async function hostResolveDroppedVaultFiles(
  dataTransfer: DataTransfer | null,
  anchorEl?: Element | null,
): Promise<DroppedVaultFile[]> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge?.resolveDroppedVaultFiles
    ? bridge.resolveDroppedVaultFiles(dataTransfer)
    : [];
}

export async function hostStatVaultFile(
  path: string,
  anchorEl?: Element | null,
): Promise<{ mtime: number; size: number } | null> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge ? bridge.statVaultFile(path) : null;
}

export async function hostWriteVaultText(
  path: string,
  content: string,
  anchorEl?: Element | null,
  options?: { expectedContent?: string },
): Promise<void> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  if (bridge) {
    await bridge.writeVaultText(path, content, options);
  }
}

export async function hostOpenVaultFile(
  path: string,
  anchorEl?: Element | null,
): Promise<void> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  if (bridge) {
    await bridge.openVaultFile(path);
  }
}

export async function hostOpenLinkText(
  linktext: string,
  sourcePath: string,
  anchorEl?: Element | null,
): Promise<void> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  if (!bridge) return;
  if (bridge.openLinkText) {
    await bridge.openLinkText(linktext, sourcePath);
    return;
  }
  await bridge.openVaultFile(linktext);
}

export async function hostListVaultFiles(
  extensions: readonly string[],
  anchorEl?: Element | null,
  scope?: VaultFileScope,
): Promise<LiveFileEntry[]> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge ? bridge.listVaultFiles(extensions, scope) : [];
}

export function hostVaultBasePath(anchorEl?: Element | null): string | null {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge ? bridge.getVaultBasePath() : null;
}

export function hostAgentOutputDir(anchorEl?: Element | null): string | null {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge?.getAgentOutputDir ? bridge.getAgentOutputDir() : null;
}

export function hostGetSourceNotePath(
  sourceId: string,
  anchorEl?: Element | null,
): string | null {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge ? bridge.getSourceNotePath(sourceId) : null;
}

export function hostGetAttachmentPath(
  attachmentId: string,
  anchorEl?: Element | null,
): string | null {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge?.getAttachmentRelPath ? bridge.getAttachmentRelPath(attachmentId) : null;
}

export async function hostExtractPdfContent(
  bytes: Uint8Array,
  opts?: { maxPages?: number; maxChars?: number; renderScannedPages?: number },
  anchorEl?: Element | null,
): Promise<ExtractedPdfContent | null> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  return bridge?.extractPdfContent ? bridge.extractPdfContent(bytes, opts) : null;
}

export async function hostRenderMarkdown(
  markdown: string,
  containerEl: HTMLElement,
  sourcePath: string,
  anchorEl?: Element | null,
): Promise<() => void> {
  const bridge = resolveBinding(anchorEl)?.liveBridge;
  if (!bridge) {
    containerEl.textContent = markdown;
    return () => {};
  }
  return bridge.renderMarkdown(markdown, containerEl, sourcePath);
}

/** Return the resolved workbench view container width in CSS pixels. */
export function hostViewportWidth(anchorEl?: Element | null): number {
  const root = resolveHostRoot(anchorEl);
  return root?.clientWidth || window.innerWidth;
}

/** Return the resolved workbench view container height in CSS pixels. */
export function hostViewportHeight(anchorEl?: Element | null): number {
  const root = resolveHostRoot(anchorEl);
  return root?.clientHeight || window.innerHeight;
}

/** Return the container left edge in client coordinates for getBoundingClientRect clamping. */
export function hostClientLeft(anchorEl?: Element | null): number {
  const root = resolveHostRoot(anchorEl);
  return root ? root.getBoundingClientRect().left : 0;
}

/** Return the container top edge in client coordinates for getBoundingClientRect clamping. */
export function hostClientTop(anchorEl?: Element | null): number {
  const root = resolveHostRoot(anchorEl);
  return root ? root.getBoundingClientRect().top : 0;
}

/** Return the container right edge in client coordinates for getBoundingClientRect clamping. */
export function hostClientRight(anchorEl?: Element | null): number {
  const root = resolveHostRoot(anchorEl);
  return root ? root.getBoundingClientRect().right : window.innerWidth;
}

/** Return the container bottom edge in client coordinates for getBoundingClientRect clamping. */
export function hostClientBottom(anchorEl?: Element | null): number {
  const root = resolveHostRoot(anchorEl);
  return root ? root.getBoundingClientRect().bottom : window.innerHeight;
}

/** Return the portal mount container inside the scoped workbench view. */
export function hostPortalRoot(anchorEl?: Element | null): HTMLElement {
  return resolveHostRoot(anchorEl) ?? (anchorEl?.ownerDocument ?? window.document).body;
}

/** Internal requests can contain a workspace token. Never send them to
 * the network, including while a pane is being mounted or detached. */
export function hostFetch(
  input: string,
  init?: RequestInit,
  anchorEl?: Element | null,
): Promise<Response> {
  if (typeof input !== "string" || !input.startsWith("/api/")) {
    return Promise.reject(Error("Expected a local workbench API path"));
  }
  const handler = resolveBinding(anchorEl)?.handler;
  if (!handler) return Promise.reject(Error("Workbench view is not connected"));
  return handler(input, init);
}
