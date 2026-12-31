// yj-patch: uiLanguage:titleDrafts
import { uiText } from "../../../shared/index.ts";
import type { Card } from "../../shared/domain/model.ts";
// Title metadata is deliberately independent of the shared body Draft/journal.
// Session-only: dirty titles block navigation/unload and are included in export.
export class TitleDraft {
  value: string;
  generation = 0;
  savedGeneration = 0;
  intent = false;
  pending = false;
  error = "";
  target: Card;
  revision: number;
  constructor(target: Card, revision: number) {
    this.target = structuredClone(target);
    this.revision = revision;
    this.value = target.title;
  }
  get dirty() { return this.generation !== this.savedGeneration; }
  edit(value: string) { this.value = value; this.generation++; }
  ack(generation: number, target: Card | undefined, revision: number, currentRevision: number | undefined) {
    // An ACK confirms only its captured generation. It never authorizes rebinding
    // queued input to a replacement placement/source or a newer external version.
    this.savedGeneration = generation;
    this.pending = false;
    if (!target || titleKey(target) !== titleKey(this.target) ||
        target.kind !== this.target.kind || currentRevision !== revision) {
      this.intent = false;
      this.error = uiText("标题原目标已变化 · 后续标题未保存，草稿仍保留，请导出后对照处理");
      return;
    }
    this.target = structuredClone(target);
    this.revision = revision;
    this.error = "";
  }
}
export const titleKey = (card: Card) => JSON.stringify([card.boardId, card.id, card.sourceId, card.versionId ?? ""]);
