import { uiText } from "../../shared/index.ts";
import {
  basenameOfPath,
  compileSpatialArtifactMarkdown,
  normalizeVaultRelPath,
  parseLiveFrameConfig,
  resolveAgentOutputDir,
  triggerAiCardShimmer,
  writeClipboardText,
  type Card,
  type useWorkspace,
} from "../../core/index.ts";
import {
  hostFetch,
  hostReadVaultText,
  hostStatVaultFile,
  hostWriteVaultText,
} from "../../shared/index.ts";
import {
  extractCachedPdfAttachment,
  extractDocxPlainText,
  overlayLiveCardDrafts,
} from "../console/index.ts";
import { expandInlineTargets } from "./inline-ai-helpers.ts";
import { formatLocalStamp } from "./useCanvasLiveFileCreators.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

const CONVERGE_TEXT_DOC_RE = /\.(?:md|markdown|txt|csv|tsv|json|jsonl|yml|yaml|log)$/i;
const MAX_CONVERGE_DOC_BYTES = 256 * 1024;
const MAX_CONVERGE_OFFICE_PDF_BYTES = 32 * 1024 * 1024;

async function hydrateSelectionBodiesForConvergence(
  cards: readonly Card[],
  token: string,
  anchorEl?: Element | null,
): Promise<Map<string, string>> {
  const hydrated = new Map<string, string>();
  await Promise.all(
    cards.map(async (c) => {
      if (c.kind === "live-frame") {
        const cfg = parseLiveFrameConfig(c.text || "");
        if (!cfg?.path || cfg.placeholder) return;
        try {
          const st = await hostStatVaultFile(cfg.path, anchorEl);
          if (!st || st.size > 1_500_000) return;
          const raw = await hostReadVaultText(cfg.path, anchorEl);
          if (raw && raw.trim()) hydrated.set(c.id, raw.trim());
        } catch { /* Keep the original card content if its linked vault file is unavailable. */ }
        return;
      }
      if (
        c.kind === "document" &&
        c.attachmentId &&
        /^[a-f0-9]{64}$/.test(c.attachmentId) &&
        token
      ) {
        const fileName = c.file?.name || c.title || "";
        const fileMime = c.file?.mime || "";
        const isPdf = /\.pdf$/i.test(fileName) || fileMime === "application/pdf";
        const isDocx =
          /\.docx$/i.test(fileName) ||
          fileMime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        if (isPdf || isDocx) {
          if ((c.file?.size ?? 0) > MAX_CONVERGE_OFFICE_PDF_BYTES) return;
          try {
            const res = await hostFetch(`/api/attachments/${c.attachmentId}/download`, {
              headers: { "x-workbench-token": token },
            });
            if (!res.ok) return;
            const bytes = new Uint8Array(await res.arrayBuffer());
            const txt = isPdf
              ? ((await extractCachedPdfAttachment(c.attachmentId, bytes, anchorEl, 0))?.text ?? "").trim()
              : await extractDocxPlainText(bytes, 5600);
            if (txt) {
              hydrated.set(c.id, c.text ? `${c.text.trim()}\n\n${txt}` : txt);
            }
          } catch { /* A protected or unsupported file can still contribute the card text. */ }
          return;
        }
        if (!CONVERGE_TEXT_DOC_RE.test(fileName)) return;
        if ((c.file?.size ?? 0) > MAX_CONVERGE_DOC_BYTES) return;
        try {
          const res = await hostFetch(`/api/attachments/${c.attachmentId}/download`, {
            headers: { "x-workbench-token": token },
          });
          if (!res.ok) return;
          const buf = await res.arrayBuffer();
          if (buf.byteLength > MAX_CONVERGE_DOC_BYTES) return;
          const bytes = new Uint8Array(buf);
          const probe = Math.min(bytes.length, 4096);
          for (let i = 0; i < probe; i++) {
            if (bytes[i] === 0) return;
          }
          const txt = new TextDecoder("utf-8", { fatal: false }).decode(bytes).trim();
          if (txt) {
            hydrated.set(c.id, c.text ? `${c.text.trim()}\n\n${txt}` : txt);
          }
        } catch { /* A missing attachment must not drop the rest of the selected cards. */ }
      }
    }),
  );
  return hydrated;
}

export async function execArtifactConvergence({
  w,
  rawSelectionIds,
  anchorEl,
  notesRootDir,
  docTitleOverride,
  saveFile = true,
  pushToast,
}: {
  w: WorkbenchWorkspace;
  rawSelectionIds: readonly string[];
  anchorEl?: Element | null;
  notesRootDir?: string;
  docTitleOverride?: string;
  saveFile?: boolean;
  pushToast?: (msg: string) => void;
}): Promise<{ ok: true; markdown: string; savedPath: string | null } | { ok: false; error: string }> {
  const liveCards = overlayLiveCardDrafts(w.cards, {
    readBody: (c) => (c.sourceId ? w.drafts.get(c.sourceId)?.value : undefined),
    readTitle: (c) => {
      const td = w.peekTitleDraft(c);
      return td.dirty ? td.value : undefined;
    },
  });

  const contentCards = expandInlineTargets(liveCards, [...rawSelectionIds]);
  if (contentCards.length === 0) {
    return { ok: false, error: uiText("请先框选卡片或分组后再收束成稿") };
  }

  const frameIds = new Set<string>();
  for (const id of rawSelectionIds) {
    const item = liveCards.find((c) => c.id === id);
    if (item?.frame) frameIds.add(item.id);
  }
  for (const c of contentCards) {
    if (c.frameId) frameIds.add(c.frameId);
  }
  const frames = liveCards.filter((c) => Boolean(c.frame) && frameIds.has(c.id));
  const boardTitle = w.state.boards.find((b) => b.id === w.active)?.title || uiText("工作台画板");

  const hydratedBodies = await hydrateSelectionBodiesForConvergence(
    contentCards,
    w.token,
    anchorEl,
  );
  const compiled = compileSpatialArtifactMarkdown({
    docTitle: docTitleOverride,
    boardTitle,
    frames,
    cards: contentCards,
    relations: w.relations,
    hydratedBodies,
  });

  let copied = false;
  try {
    await writeClipboardText(compiled.markdown);
    copied = true;
  } catch { /* Still try to save the draft if clipboard permission was denied. */ }

  let savedPath: string | null = null;
  if (saveFile) {
    try {
      const dir = resolveAgentOutputDir(notesRootDir);
      const stamp = formatLocalStamp();
      let candidate = normalizeVaultRelPath(`${dir}/${compiled.suggestedBaseName}-${stamp}.md`);
      if (candidate) {
        let suffix = 2;
        while (await hostStatVaultFile(candidate, anchorEl)) {
          candidate = normalizeVaultRelPath(
            `${dir}/${compiled.suggestedBaseName}-${stamp}-${suffix}.md`,
          );
          suffix++;
        }
        if (candidate) {
          await hostWriteVaultText(candidate, compiled.markdown, anchorEl);
          savedPath = candidate;
        }
      }
    } catch { /* Report clipboard-only success or failure below. */ }
  }

  if (!copied && !savedPath) {
    return { ok: false, error: uiText("收束文稿写入与复制剪贴板均失败，请检查库写入或剪贴板权限") };
  }

  const rootEl = anchorEl?.closest(".youjula-workbench-root") ?? anchorEl;
  triggerAiCardShimmer(
    contentCards.map((c) => c.id),
    rootEl,
  );

  if (savedPath && copied) {
    pushToast?.(
      uiText("已收束 {} 张卡为文稿（已复制剪贴板并存入 {}）", compiled.cardCount, basenameOfPath(savedPath)),
    );
  } else if (savedPath) {
    pushToast?.(
      uiText("已收束 {} 张卡为文稿（已存入 {}，剪贴板未授权）", compiled.cardCount, basenameOfPath(savedPath)),
    );
  } else {
    pushToast?.(uiText("已收束 {} 张卡为 Markdown 文稿并复制到剪贴板", compiled.cardCount));
  }
  return { ok: true, markdown: compiled.markdown, savedPath };
}
