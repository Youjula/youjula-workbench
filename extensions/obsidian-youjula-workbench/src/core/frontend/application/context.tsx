// yj-patch: application/context.tsx:handleAndSelector
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useSyncExternalStore,
} from "react";
import type { Card } from "../../shared/domain/model";
import { Workspace } from "./workspace";

export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspaceHandle(): Workspace {
  const w = useContext(WorkspaceContext);
  if (!w) throw Error("Workspace missing");
  return w;
}

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    a === null ||
    typeof b !== "object" ||
    b === null
  ) {
    return false;
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i]!;
    if (
      !Object.prototype.hasOwnProperty.call(b, k) ||
      !Object.is(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
      )
    ) {
      return false;
    }
  }
  return true;
}

export function useWorkspaceSelector<T>(
  selector: (w: Workspace) => T,
  equals: (a: T, b: T) => boolean = Object.is,
): T {
  const w = useWorkspaceHandle();
  const selectorRef = useRef(selector);
  const equalsRef = useRef(equals);
  selectorRef.current = selector;
  equalsRef.current = equals;
  const cacheRef = useRef<{ w: Workspace; value: T } | null>(null);
  const getSnapshot = useCallback(() => {
    const next = selectorRef.current(w);
    const cached = cacheRef.current;
    if (cached && cached.w === w && equalsRef.current(cached.value, next)) {
      return cached.value;
    }
    cacheRef.current = { w, value: next };
    return next;
  }, [w]);
  return useSyncExternalStore(w.subscribe, getSnapshot);
}

/** Pure read-only draft view matching Workspace.draft(card) without mutating w.drafts. */
export function peekCardDraft(
  w: Workspace,
  card: Pick<Card, "sourceId" | "text" | "versionId" | "sourceRevision">,
): { value: string; dirty: boolean } {
  if (card.versionId) return { value: card.text, dirty: false };
  const d = w.drafts.get(card.sourceId);
  if (!d || (!d.dirty && d.revision !== card.sourceRevision)) {
    return { value: card.text, dirty: false };
  }
  return { value: d.value, dirty: d.dirty };
}

export function useWorkspace() {
  const w = useWorkspaceHandle();
  useSyncExternalStore(w.subscribe, w.version);
  return w;
}
