// yj-patch: RelationEdge:memoAndDirectPrefs
import { memo, useId } from "react";
import { BaseEdge, type EdgeProps } from "@xyflow/react";
import { relationPath } from "./relationPath";
import {
  defaultPreferences,
  type PathStyle,
} from "../../application/canvasPreferences";

function isPathStyle(value: unknown): value is PathStyle {
  return (
    value === "CURVE" ||
    value === "STRAIGHT" ||
    value === "STEP" ||
    value === "ROUNDED_STEP"
  );
}

export const RelationEdge = memo(
  function RelationEdge(p: EdgeProps) {
    const gradientId = "relation-gradient-" + useId();
    const pathStyle = isPathStyle(p.data?.path)
      ? p.data.path
      : defaultPreferences.path;
    const strokeStyle = p.data?.stroke === "DASHED" ? "DASHED" : "SOLID";
    const path = relationPath(
      p.sourceX,
      p.sourceY,
      p.targetX,
      p.targetY,
      pathStyle,
    );
    const highlighted = Boolean(p.selected || p.data?.highlighted);
    const opacity = typeof p.data?.opacity === "number" ? p.data.opacity : 0.8;
    return (
      <g
        data-edge-highlight={highlighted}
        data-edge-opacity={opacity}
        opacity={opacity}
      >
        <defs>
          <linearGradient
            data-relation-gradient="true"
            id={gradientId}
            gradientUnits="userSpaceOnUse"
            x1={p.sourceX}
            y1={p.sourceY}
            x2={p.targetX}
            y2={p.targetY}
          >
            <stop offset="0%" stopColor="var(--edge-start)" />
            <stop offset="100%" stopColor="var(--edge-end)" />
          </linearGradient>
        </defs>
        <BaseEdge
          id={p.id}
          path={path}
          style={{
            stroke: highlighted ? "var(--edge-selected)" : `url(#${gradientId})`,
            strokeWidth: 2.8,
            strokeDasharray: strokeStyle === "DASHED" ? "8 6" : undefined,
          }}
        />
        <circle
          cx={p.sourceX}
          cy={p.sourceY}
          r={3.5}
          fill="var(--edge-start)"
          pointerEvents="none"
        />
        <circle
          cx={p.targetX}
          cy={p.targetY}
          r={3.5}
          fill="var(--edge-end)"
          pointerEvents="none"
        />
      </g>
    );
  },
  (prev, next) =>
    prev.id === next.id &&
    prev.sourceX === next.sourceX &&
    prev.sourceY === next.sourceY &&
    prev.targetX === next.targetX &&
    prev.targetY === next.targetY &&
    Boolean(prev.selected) === Boolean(next.selected) &&
    prev.data?.path === next.data?.path &&
    prev.data?.stroke === next.data?.stroke &&
    Boolean(prev.data?.highlighted) === Boolean(next.data?.highlighted) &&
    prev.data?.opacity === next.data?.opacity,
);
