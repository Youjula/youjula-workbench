import { isElementTarget } from "../../application/viewWindow";
import type { Workspace } from "../../application/workspace.ts";
// yj-patch: canvasKeyboard:columnReflow
import { applyColumnReflow, copyPositions } from "../../../shared/domain/frames.ts";
import type { Placement } from "../../../shared/domain/model.ts";

// Shared admission for keyboard and future collection clipboard intents.
// Native text, dialogs, menus and controls retain their own event handling.
export function ownsCanvasInput(
  target: EventTarget | null,
  root: HTMLElement | null,
) {
  if (!isElementTarget(target) || !root?.contains(target)) return false;
  return !target.closest(
    'input,textarea,select,button,a,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="dialog"],[role="alertdialog"],[role="menu"],[role="menuitem"]',
  );
}

// A blank-pane click transfers native clipboard ownership as well as focus.
// Chrome may otherwise route paste to a stale collapsed caret (e.g. attribution).
// Never erase a live text selection or claim clicks on cards/native controls.
export function focusCanvasPane(
  target: EventTarget | null,
  root: HTMLElement | null,
) {
  if (
    !root || !isElementTarget(target) || !ownsCanvasInput(target, root) ||
    !target.matches(".react-flow__pane")
  )
    return;
  const selection = root.ownerDocument.getSelection();
  if (selection && !selection.isCollapsed) return;
  selection?.removeAllRanges();
  root.focus({ preventScroll: true });
}

const arrows: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

// Ephemeral gesture, not a history. Only Workspace.patch owns persistence/undo.
export function createKeyboardMove(
  w: Workspace,
  preview: (p: Placement[] | null) => void,
) {
  let session: {
    board: string;
    state: Workspace["state"];
    ids: string[];
    x: number;
    y: number;
    keys: Set<string>;
    placements: Placement[];
  } | null = null;
  const valid = () =>
    !!session &&
    w.active === session.board &&
    w.state === session.state &&
    w.screen === "canvas" &&
    w.writable &&
    !w.busy &&
    JSON.stringify(w.selected) === JSON.stringify(session.ids);
  const cancel = () => {
    session = null;
    preview(null);
  };
  const finish = () => {
    if (!session) return;
    const s = session;
    const accepted = valid();
    session = null;
    preview(null);
    if (accepted && (s.x || s.y)) {
      const boardPlacements = w.gesturePlacements.filter(
        (p) => p.boardId === w.active,
      );
      void w.patch(applyColumnReflow(boardPlacements, s.placements));
    }
  };
  return {
    cancel,
    finish,
    validate: () => {
      if (session && !valid()) cancel();
    },
    active: () => session !== null,
    keydown(key: string, shift: boolean, snap: boolean) {
      const delta = arrows[key];
      if (!delta) return false;
      if (session && !valid()) cancel();
      if (!w.writable || w.busy || w.screen !== "canvas") return true;
      if (!session) {
        const ids = w.selected.filter((id) => w.cards.some((c) => c.id === id));
        if (!ids.length) return true;
        session = {
          board: w.active,
          state: w.state,
          ids,
          x: 0,
          y: 0,
          keys: new Set(),
          placements: [],
        };
      }
      const step = (snap ? 20 : 1) * (shift ? 4 : 1);
      session.x += delta.x * step;
      session.y += delta.y * step;
      session.keys.add(key);
      // Same world-coordinate/frame membership semantics as Alt copy, no new IDs.
      // Parent + selected child move once, never a double relative displacement.
      session.placements = copyPositions(
        session.state.placements.filter((p) => p.boardId === session!.board),
        session.ids,
        { x: session.x, y: session.y },
      );
      preview(session.placements);
      return true;
    },
    keyup(key: string) {
      if (!session) return;
      session.keys.delete(key);
      if (!session.keys.size) finish();
    },
  };
}
