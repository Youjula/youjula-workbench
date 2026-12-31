import type { Workspace } from "../application/workspace";
import { EXAMPLES, type ExampleKey } from "../../shared/domain/examples.ts";
import { getUiLanguage, tr } from "../../../shared/index.ts";
// yj-patch: example:workbenchStarterCards
const opening = new WeakMap<Workspace, { key: ExampleKey; language: "zh" | "en"; task: Promise<void> }>();

// A renamed example is still the same board. Recreating it must start a new discussion.
export function createExample(
  w: Workspace,
  renderCover: (key: ExampleKey) => Promise<Uint8Array>,
  key: ExampleKey = "lunar-podcast",
): Promise<void> {
  const pending = opening.get(w);
  // yj-patch: example:languageIdentity
  const language = getUiLanguage();
  if (pending?.key === key && pending.language === language) return pending.task;
  // yj-patch: example:latestChoice
  const request = { key, language, task: Promise.resolve() };
  opening.set(w, request);
  const active = w.active;
  const screen = w.screen;
  const current = () => opening.get(w) === request && getUiLanguage() === language;
  const stillHere = () => current() && w.writable && w.active === active && w.screen === screen && w.canNavigate();
  async function openOrCreate() {
    // If the previous choice already started a transaction, let it finish before issuing another.
    if (pending && w.busy) await pending.task;
    if (!stillHere()) return;
    const existing = w.state.boards.find((board) =>
      board.example === key && (board.exampleLanguage ?? "zh") === language);
    if (existing) {
      w.openBoard(existing.id);
      return;
    }
    const example = EXAMPLES.find((item) => item.key === key);
    if (!example) throw Error(tr("找不到这个示例画板", "Example board not found"));
    const title = example.title;
    const bytes = await renderCover(key);
    if (!stillHere()) return;
    const cover = await w.uploadAttachment(bytes, `${title}.png`);
    if (!stillHere()) return;
    const id = crypto.randomUUID();
    const result = await w.run(
      { type: "board.create", id, title: `${tr("示例", "Example")} · ${title}`, exampleKey: key,
        exampleCoverId: cover.id, ...(language === "en" ? { exampleLanguage: language } : {}) },
      { ["board:" + id]: 0 },
    );
    if (result?.status === "committed" && stillHere()) w.openBoard(id);
  }
  request.task = openOrCreate()
    .catch((error) => { if (current()) w.fail(error, true); })
    .finally(() => { if (opening.get(w) === request) opening.delete(w); });
  return request.task;
}
