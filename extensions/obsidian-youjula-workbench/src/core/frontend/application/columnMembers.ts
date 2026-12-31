// yj-patch: columnMembers:fixedHeight
import { computeChecklistHeight } from "../../shared/domain/checklist";
import { classifyDocumentFormat } from "../../shared/domain/documentPreview";
import type { Card, Placement } from "../../shared/domain/model";

type CardLookup = {
  cards: readonly Card[];
  draft: (card: Card) => { value: string };
};

/**
 * Content-derived fixed height a card must take inside a column (same rules as
 * the column resize constraints and `Workspace.fitFrame`), or `undefined` when
 * the card is height-flexible (notes, media, links measured asynchronously).
 */
export function columnMemberFixedHeight(w: CardLookup, p: Placement): number | undefined {
  const card = w.cards.find((c) => c.id === p.id);
  if (!card) return undefined;
  if (card.kind === "checklist") return computeChecklistHeight(w.draft(card).value);
  if (card.kind === "subboard") return Math.min(180, Math.max(112, Math.round(p.h)));
  if (
    card.kind === "document" &&
    classifyDocumentFormat(card.file?.mime, card.file?.name ?? card.title).layoutMode === "compact"
  )
    return 100;
  return undefined;
}
