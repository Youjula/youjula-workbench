import type { LinkPort } from "./linkImport";

// Presentation measurements are optional; the persistence layer owns permission
// and revision checks. No ResizeObserver writes, retries or saved schema flags.
const readers = new WeakMap<
  LinkPort,
  Map<string, (version?: string) => Promise<number | undefined>>
>();
const syncReaders = new WeakMap<
  LinkPort,
  Map<string, () => number | undefined>
>();
export function registerLinkHeight(
  w: LinkPort,
  id: string,
  read: (version?: string) => Promise<number | undefined>,
) {
  const map = readers.get(w) ?? new Map();
  readers.set(w, map);
  map.set(id, read);
  return () => {
    if (map.get(id) === read) map.delete(id);
  };
}
export function registerLinkHeightSync(
  w: LinkPort,
  id: string,
  read: () => number | undefined,
) {
  const map = syncReaders.get(w) ?? new Map();
  syncReaders.set(w, map);
  map.set(id, read);
  return () => {
    if (map.get(id) === read) map.delete(id);
  };
}
export async function measuredLinkHeight(w: LinkPort, id: string, version?: string) {
  return readers.get(w)?.get(id)?.(version);
}
export function measuredLinkHeightSync(w: LinkPort, id: string) {
  return syncReaders.get(w)?.get(id)?.();
}
export function boundedLinkHeight(height: number) {
  return Math.max(180, Math.min(720, Math.ceil(height)));
}
const PENDING_ATTRS = ["data-image-pending", "data-link-version", "data-link-pending", "src"];
const geometryActive = (element: HTMLElement) =>
  element.closest(".canvas")?.getAttribute("data-link-geometry-active") === "true";
// yj-patch: linkCardLayout:eventDrivenHeightWait
/**
 * Height settle without fixed polling: measures immediately when the card has no pending
 * image, otherwise waits on pending `<img>` load/error, `[data-image-pending]` / version
 * mutations and an rAF coalescer, bounded by `maxWaitMs`. Always resolves `undefined` when
 * the card is detached, the version no longer matches, or a geometry gesture is active.
 */
export function waitForLinkCardHeight(
  element: HTMLElement | null | undefined,
  isReady: () => boolean,
  readSync: () => number | undefined,
  version?: string,
  maxWaitMs = 1500,
): Promise<number | undefined> {
  const blocked = () => !element?.isConnected || geometryActive(element);
  const matches = () => !version || element?.dataset.linkVersion === version;
  const read = () => (blocked() || !matches() ? undefined : readSync());
  if (!element || blocked()) return Promise.resolve(undefined);
  if (isReady() && matches()) return Promise.resolve(read());
  return new Promise((resolve) => {
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 16) as unknown as number;
    const caf = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : (id: number) => clearTimeout(id);
    const watched = new Set<HTMLImageElement>();
    let frame = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (frame) caf(frame);
      observer?.disconnect();
      for (const img of watched) {
        img.removeEventListener("load", schedule);
        img.removeEventListener("error", schedule);
      }
      watched.clear();
      resolve(read());
    };
    const watchImages = () => {
      for (const img of Array.from(element.querySelectorAll("img"))) {
        if (img.complete || watched.has(img)) continue;
        watched.add(img);
        img.addEventListener("load", schedule);
        img.addEventListener("error", schedule);
      }
    };
    const check = () => {
      frame = 0;
      if (done) return;
      if (blocked() || (isReady() && matches())) return finish();
      watchImages();
    };
    function schedule() {
      if (!done && !frame) frame = raf(check);
    }
    const timer = setTimeout(finish, Math.max(0, maxWaitMs));
    const observer =
      typeof MutationObserver === "function" ? new MutationObserver(schedule) : null;
    observer?.observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: PENDING_ATTRS });
    watchImages();
    schedule();
  });
}
