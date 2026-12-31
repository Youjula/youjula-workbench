export type ChecklistLine =
  | { type: "item"; id: string; checked: boolean; text: string }
  | { type: "note"; id: string; raw: string };

export interface ChecklistSummary {
  total: number;
  done: number;
  items: Array<{ checked: boolean; text: string }>;
}

const CHECKBOX_RE = /^\s*[-*]\s+\[([ xX])\]\s?(.*)$/;

export function parseChecklistMarkdown(text: string): ChecklistLine[] {
  if (!text) return [];
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  return rawLines.map((raw, idx) => {
    const match = CHECKBOX_RE.exec(raw);
    if (match) {
      return {
        type: "item",
        id: `line-${idx}`,
        checked: match[1].toLowerCase() === "x",
        text: match[2] ?? "",
      };
    }
    return {
      type: "note",
      id: `line-${idx}`,
      raw,
    };
  });
}

export function serializeChecklistMarkdown(
  lines: readonly ChecklistLine[],
): string {
  return lines
    .map((line) =>
      line.type === "item"
        ? `- [${line.checked ? "x" : " "}] ${line.text}`
        : line.raw,
    )
    .join("\n");
}

export function summarizeChecklist(text: string): ChecklistSummary {
  const lines = parseChecklistMarkdown(text);
  const items: Array<{ checked: boolean; text: string }> = [];
  let done = 0;
  for (const line of lines) {
    if (line.type !== "item") continue;
    items.push({ checked: line.checked, text: line.text });
    if (line.checked) done++;
  }
  return {
    total: items.length,
    done,
    items,
  };
}

export const CHECKLIST_HEIGHT = {
  min: 148,
  max: 520,
  chrome: 116,
  syncStrip: 32,
  itemRow: 33,
  noteRow: 22,
  rowGap: 5,
  emptyRows: 28,
} as const;

export function computeChecklistHeight(
  text: string,
  options?: { syncStrip?: boolean },
): number {
  const lines = parseChecklistMarkdown(text);
  let visibleRows = 0;
  let rowsH = 0;
  for (const line of lines) {
    if (line.type === "item") {
      rowsH += CHECKLIST_HEIGHT.itemRow;
      visibleRows++;
    } else if (line.raw.trim()) {
      rowsH += CHECKLIST_HEIGHT.noteRow;
      visibleRows++;
    }
  }
  if (visibleRows === 0) {
    rowsH = CHECKLIST_HEIGHT.emptyRows;
  } else {
    rowsH += Math.max(0, visibleRows - 1) * CHECKLIST_HEIGHT.rowGap;
  }
  const extraChrome = options?.syncStrip ? CHECKLIST_HEIGHT.syncStrip : 0;
  return Math.max(
    CHECKLIST_HEIGHT.min + extraChrome,
    Math.min(
      CHECKLIST_HEIGHT.max,
      Math.ceil(CHECKLIST_HEIGHT.chrome + extraChrome + rowsH),
    ),
  );
}
