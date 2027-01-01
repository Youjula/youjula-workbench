// yj-patch: application/clipboard.ts:sharedCopyHelpers
import { markdownToRichHtml } from "../../shared/domain/noteRichText";

export function plainTextFromMarkdown(md: string): string {
  const doc = new DOMParser().parseFromString(markdownToRichHtml(md), "text/html");
  return (doc.body.textContent ?? "").trim();
}

export async function writeClipboardText(value: string): Promise<void> {
  try {
    const req = typeof window === "undefined" ? undefined : (window as { require?: (id: string) => unknown }).require;
    const electron = req?.("electron") as
      | { clipboard?: { writeText: (text: string) => void } }
      | undefined;
    if (electron?.clipboard) {
      electron.clipboard.writeText(value);
      return;
    }
  } catch (error) {
    // A restricted Electron host can still grant the browser clipboard permission.
    if (!navigator.clipboard?.writeText) throw error;
  }
  await navigator.clipboard.writeText(value);
}
