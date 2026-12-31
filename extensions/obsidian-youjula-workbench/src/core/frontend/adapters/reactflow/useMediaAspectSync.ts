import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { Node } from "@xyflow/react";
import type { Card } from "../../../shared/domain/model";
import { resolveCardNodeDimensions } from "../../application/cockpitNodeLayout";
import { subscribeMediaAspect } from "../../application/mediaAspect";

export function useMediaAspectSync<N extends Node<{ card: Card }>>(
  setNodes: Dispatch<SetStateAction<N[]>>,
  internals: { mark(id: string): () => void },
): void {
  useEffect(() => {
    return subscribeMediaAspect((cardId) => {
      setNodes((prev) => {
        const idx = prev.findIndex((n) => n.id === cardId);
        if (idx === -1) return prev;
        const node = prev[idx];
        const card = node.data?.card;
        if (!card || card.frameId) return prev;
        const dims = resolveCardNodeDimensions(card, node);
        if (node.width === dims.width && node.height === dims.height) return prev;
        const next = prev.slice();
        next[idx] = { ...node, ...dims };
        return next;
      });
      internals.mark(cardId);
    });
  }, [setNodes, internals]);
}
