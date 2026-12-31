// yj-patch: application/cockpitNodeLayout.ts:cockpitLayout
import { computeChecklistHeight } from "../../shared/domain/checklist";
import { fitMediaBox, MEDIA_MIN_HEIGHT, MEDIA_MIN_WIDTH } from "../../shared/domain/files";
import { isCockpitLiveFrame } from "../../shared/domain/liveFrame";
import type { Card } from "../../shared/domain/model";
import { getMediaAspect } from "./mediaAspect";

export const COCKPIT_DEFAULT_WIDTH = 868;
export const COCKPIT_DEFAULT_HEIGHT = 620;
export const COCKPIT_MIN_WIDTH = 420;
export const COCKPIT_MIN_HEIGHT = 360;

export function isAutoHeightCockpitCard(
  card: Pick<Card, "kind" | "text" | "frameId"> | null | undefined,
): boolean {
  return Boolean(card && !card.frameId && isCockpitLiveFrame(card));
}

export function defaultCardPlacementSize(
  kind: string,
  text: string,
): { w: number; h: number } {
  if (kind === "live-frame") {
    if (isCockpitLiveFrame({ kind, text })) {
      return { w: COCKPIT_DEFAULT_WIDTH, h: COCKPIT_DEFAULT_HEIGHT };
    }
    return { w: 440, h: 340 };
  }
  if (kind === "cast") return { w: 350, h: 400 };
  if (kind === "checklist") {
    return { w: 300, h: computeChecklistHeight(text) };
  }
  return { w: 300, h: 200 };
}

export function isFreeMediaCard(
  card: Pick<Card, "kind" | "frameId"> | null | undefined,
): boolean {
  return Boolean(card && !card.frameId && (card.kind === "image" || card.kind === "video"));
}

export function resolveCardNodeDimensions(
  card: Card,
  prevNode?: {
    width?: number;
    height?: number;
    measured?: { width?: number; height?: number };
  },
): {
  measured?: { width?: number; height?: number };
  width: number;
  height?: number;
  style: { width: number; height: number | "auto" };
} {
  if (isAutoHeightCockpitCard(card)) {
    const measured =
      prevNode?.measured?.width !== undefined &&
      prevNode?.measured?.height !== undefined &&
      prevNode.width === card.w
        ? prevNode.measured
        : undefined;
    return {
      ...(measured ? { measured } : {}),
      width: card.w,
      style: { width: card.w, height: "auto" },
    };
  }
  let targetW = card.w;
  let targetH = card.h;
  if (isFreeMediaCard(card)) {
    const aspect = getMediaAspect(card);
    if (aspect) {
      const fitted = fitMediaBox(card.w, card.h, aspect.w, aspect.h, MEDIA_MIN_WIDTH, MEDIA_MIN_HEIGHT);
      targetW = fitted.w;
      targetH = fitted.h;
    }
  }
  const measured =
    prevNode?.measured?.width !== undefined &&
    prevNode?.measured?.height !== undefined
      ? prevNode.width === targetW && prevNode.height === targetH
        ? prevNode.measured
        : { width: targetW, height: targetH }
      : undefined;
  return {
    ...(measured ? { measured } : {}),
    width: targetW,
    height: targetH,
    style: { width: targetW, height: targetH },
  };
}

export function resolveVisibleCardHeight(node: {
  height?: number;
  measured?: { height?: number };
  data: { card: Card };
}): number {
  if (isAutoHeightCockpitCard(node.data.card)) {
    return node.measured?.height ?? node.height ?? node.data.card.h;
  }
  return node.height ?? node.data.card.h;
}

export function resolveCardResizeConfig(
  card: Card,
  definition: { minWidth: number; minHeight: number },
): {
  position: "bottom-right";
  resizeDirection?: "horizontal";
  keepAspectRatio?: boolean;
  minWidth: number;
  minHeight: number;
  nextHeight: (prevH: number, resizedH: number) => number;
} {
  if (isAutoHeightCockpitCard(card)) {
    return {
      position: "bottom-right",
      resizeDirection: "horizontal",
      minWidth: COCKPIT_MIN_WIDTH,
      minHeight: COCKPIT_MIN_HEIGHT,
      nextHeight: (prevH) => prevH,
    };
  }
  if (isFreeMediaCard(card)) {
    return {
      position: "bottom-right",
      keepAspectRatio: true,
      minWidth: definition.minWidth,
      minHeight: definition.minHeight,
      nextHeight: (_prevH, resizedH) => resizedH,
    };
  }
  return {
    position: "bottom-right",
    minWidth: definition.minWidth,
    minHeight: definition.minHeight,
    nextHeight: (_prevH, resizedH) => resizedH,
  };
}
