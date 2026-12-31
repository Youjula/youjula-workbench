import { tr } from "../../shared/index.ts";
import type { VaultStore } from "./vault-store.ts";

// The canvas and timeline can request the first board at the same time.
const pending = new WeakMap<VaultStore, Promise<void>>();

export function ensureStarterBoard(store: VaultStore): Promise<void> {
  const active = pending.get(store);
  if (active) return active;

  const task = createBlankBoardIfNeeded(store).finally(() => pending.delete(store));
  pending.set(store, task);
  return task;
}

async function createBlankBoardIfNeeded(store: VaultStore): Promise<void> {
  await store.ensureLoaded();
  if (store.hasBoards()) return;

  const result = await store.execute({
    commandId: globalThis.crypto.randomUUID(),
    generation: 1,
    expected: {},
    action: { type: "board.create", id: "board-starter-workbench", title: tr("我的画板", "My board") },
  });
  if (result.status !== "committed") {
    throw Error(`Starter board creation failed: ${result.error ?? "unknown"}`);
  }
}
