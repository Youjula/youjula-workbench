// yj-patch: application/clipboard.ts:sharedCopyHelpers
import { markdownToRichHtml } from "../../shared/domain/noteRichText";

export function plainTextFromMarkdown(md: string): string {
  const doc = new DOMParser().parseFromString(markdownToRichHtml(md), "text/html");
  return (doc.body.textContent ?? "").trim();
}

export async function writeClipboardText(value: string): Promise<void> {
  try {
    const req = (globalThis as { require?: (id: string) => unknown }).require;
    const electron = req?.("electron") as
      | { clipboard?: { writeText: (text: string) => void } }
      | undefined;
    if (electron?.clipboard) {
      electron.clipboard.writeText(value);
      return;
    }
  } catch {}
  await navigator.clipboard.writeText(value);
}
