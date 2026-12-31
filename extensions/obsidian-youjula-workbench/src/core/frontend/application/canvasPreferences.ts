export type PathStyle = "CURVE" | "STRAIGHT" | "STEP" | "ROUNDED_STEP";
export type CanvasPreferences = {
  grid: boolean;
  snap: boolean;
  path: PathStyle;
  stroke: "SOLID" | "DASHED";
};
export const preferenceKey = "youjula.canvas-preferences.v1";
// yj-patch: canvasPreferences:defaultSnapOffAndCurve
export const defaultPreferences: CanvasPreferences = {
  grid: true,
  snap: false,
  path: "CURVE",
  stroke: "SOLID",
};
export function decodePreferences(raw: string | null): CanvasPreferences {
  try {
    const p: unknown = JSON.parse(raw ?? "null");
    if (!p || typeof p !== "object") return { ...defaultPreferences };
    const v = p as Record<string, unknown>;
    return {
      grid: typeof v.grid === "boolean" ? v.grid : defaultPreferences.grid,
      snap: typeof v.snap === "boolean" ? v.snap : defaultPreferences.snap,
      path: (
        ["CURVE", "STRAIGHT", "STEP", "ROUNDED_STEP"] as unknown[]
      ).includes(v.path)
        ? (v.path as PathStyle)
        : defaultPreferences.path,
      stroke: v.stroke === "DASHED" ? "DASHED" : defaultPreferences.stroke,
    };
  } catch {
    return { ...defaultPreferences };
  }
}
export function loadPreferences(
  storage: Pick<Storage, "getItem">,
): CanvasPreferences {
  try {
    return decodePreferences(storage.getItem(preferenceKey));
  } catch {
    return { ...defaultPreferences };
  }
}
export function savePreferences(
  storage: Pick<Storage, "setItem">,
  preferences: CanvasPreferences,
): boolean {
  try {
    storage.setItem(
      preferenceKey,
      JSON.stringify(decodePreferences(JSON.stringify(preferences))),
    );
    return true;
  } catch {
    return false;
  }
}
