// yj-patch: viewportHost:getHostRoot
export interface ViewportHost {
  previewViewportSilent(v: { x: number; y: number; zoom: number }): void;
  subscribeViewport(fn: () => void): () => void;
  viewportSyncNonce: number;
  getHostRoot?(): HTMLElement | null;
}

export function isViewportHost(w: unknown): w is ViewportHost {
  return (
    typeof w === "object" &&
    w !== null &&
    typeof (w as Partial<ViewportHost>).previewViewportSilent === "function" &&
    typeof (w as Partial<ViewportHost>).subscribeViewport === "function" &&
    typeof (w as Partial<ViewportHost>).viewportSyncNonce === "number"
  );
}
