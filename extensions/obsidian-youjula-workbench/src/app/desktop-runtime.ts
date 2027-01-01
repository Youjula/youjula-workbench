// Only desktop adapters may resolve native dependencies. A secondary
// Obsidian window may not expose require even when the host renderer does.
type DesktopRequire = (id: string) => unknown;

export function desktopRequire(): DesktopRequire | undefined {
  // A migrated view can lack window.require. Obsidian also provides the
  // plugin's own CommonJS loader, which is scoped to its module.
  if (typeof window !== "undefined") {
    const load = (window as Window & { require?: DesktopRequire }).require;
    if (typeof load === "function") return load;
  }
  return typeof require === "function" ? require : undefined;
}

/** Releasing one disconnected transport must not block the remaining cleanup. */
export function disposeTransport(resource?: { destroy?: () => void } | (() => void) | null): void {
  try {
    if (typeof resource === "function") resource();
    else resource?.destroy?.();
  } catch {
    // A socket may already have closed on a concurrent timeout or abort.
  }
}
