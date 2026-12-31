import type { Card } from "../../shared/domain/model";

type MediaAspectEntry = {
  sig: string;
  w: number;
  h: number;
};

type AspectListener = (cardId: string) => void;

const aspectByCardId = new Map<string, MediaAspectEntry>();
const listeners = new Set<AspectListener>();

export function subscribeMediaAspect(listener: AspectListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function mediaCardSignature(card: Pick<Card, "resolvedVersionId" | "attachmentId">): string {
  return `${card.resolvedVersionId ?? ""}:${card.attachmentId ?? ""}`;
}

export function setMediaAspect(
  cardId: string,
  sig: string,
  width: number,
  height: number,
): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return false;
  }
  const prev = aspectByCardId.get(cardId);
  if (prev && prev.sig === sig && prev.w === width && prev.h === height) {
    return false;
  }
  aspectByCardId.set(cardId, { sig, w: width, h: height });
  if (aspectByCardId.size > 500) {
    const oldest = aspectByCardId.keys().next().value;
    if (oldest !== undefined) aspectByCardId.delete(oldest);
  }
  for (const listener of listeners) {
    listener(cardId);
  }
  return true;
}

export function getMediaAspect(
  card: Pick<Card, "id" | "resolvedVersionId" | "attachmentId">,
): { w: number; h: number } | null {
  const entry = aspectByCardId.get(card.id);
  if (!entry) return null;
  if (entry.sig !== mediaCardSignature(card)) return null;
  return { w: entry.w, h: entry.h };
}
