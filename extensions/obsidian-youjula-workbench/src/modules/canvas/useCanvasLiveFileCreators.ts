import { uiText } from "../../shared/index.ts";
import { useCallback, type RefObject } from "react";
import {
  basenameOfPath,
  buildCockpitStarterTemplate,
  COCKPIT_FILENAME_SUFFIX,
  normalizeVaultRelPath,
  parseLiveFrameConfig,
  resolveAgentOutputDir,
  serializeLiveFrameConfig,
  type useWorkspace,
} from "../../core/index.ts";
import {
  hostStatVaultFile,
  hostWriteVaultText,
} from "../../shared/index.ts";
import type { LiveFrameTargetPoint } from "./canvas-types.ts";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function formatLocalStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function useCanvasLiveFileCreators({
  w,
  notesRootDir,
  canvasRegionRef,
  setLiveFrameTarget,
  pushToast,
}: {
  w: WorkbenchWorkspace;
  notesRootDir?: string;
  canvasRegionRef: RefObject<HTMLDivElement | null>;
  setLiveFrameTarget: (
    next:
      | LiveFrameTargetPoint
      | null
      | ((prev: LiveFrameTargetPoint | null) => LiveFrameTargetPoint | null),
  ) => void;
  pushToast: (message: string) => void;
}) {
  const focusLiveFrameCard = useCallback(
    (cardId: string, filePath: string) => {
      setLiveFrameTarget(null);
      w.selected = [cardId];
      w.selectedRelations = [];
      w.notify();
      pushToast(uiText("已定位到画板上的「{}」", basenameOfPath(filePath)));
    },
    [w, setLiveFrameTarget, pushToast],
  );

  const createPlaceholderLiveFile = useCallback(
    async (
      rawName: string,
      ext: "md" | "svg" | "html",
      pt: { x: number; y: number },
    ) => {
      setLiveFrameTarget(null);
      if (!w.active || !w.writable || w.busy) {
        pushToast(uiText("当前画板正在保存或只读，请稍候"));
        return;
      }
      const cleanRaw = rawName
        .trim()
        .replace(/[\\/:*?"<>|]+/g, "-")
        .replace(/^\.+|\.+$/g, "");
      const stripped =
        cleanRaw.replace(/\.(md|svg|html|htm|txt)$/i, "") ||
        `AI待生成-${formatLocalStamp()}`;
      const dir = resolveAgentOutputDir(notesRootDir);
      const relPath = normalizeVaultRelPath(`${dir}/${stripped}.${ext}`);
      if (!relPath) {
        pushToast(uiText("文件名无效，请更换名称重试"));
        return;
      }
      const existing = await hostStatVaultFile(relPath, canvasRegionRef.current);
      const created = await w.createCard(
        "live-frame",
        pt.x,
        pt.y,
        basenameOfPath(relPath),
        serializeLiveFrameConfig(
          existing
            ? { path: relPath, format: ext }
            : { path: relPath, format: ext, placeholder: true },
        ),
      );
      if (created) {
        pushToast(
          existing
            ? uiText("文件已存在，已直接挂载「{}」", basenameOfPath(relPath))
            : uiText("已新建占位「{}」，点「交给外部 AI」后等待生成", basenameOfPath(relPath)),
        );
      }
    },
    [w, notesRootDir, canvasRegionRef, setLiveFrameTarget, pushToast],
  );

  const mountLiveFile = useCallback(
    async (filePath: string, pt: { x: number; y: number }) => {
      setLiveFrameTarget(null);
      if (!w.active || !w.writable || w.busy) {
        pushToast(uiText("当前画板正在保存或只读，请稍候"));
        return;
      }
      const created = await w.createCard(
        "live-frame",
        pt.x,
        pt.y,
        basenameOfPath(filePath),
        serializeLiveFrameConfig({ path: filePath }),
      );
      if (created) {
        pushToast(uiText("已挂载嵌入文件「{}」", basenameOfPath(filePath)));
      }
    },
    [w, setLiveFrameTarget, pushToast],
  );

  const createQuickMermaid = useCallback(
    async (pt: { x: number; y: number }) => {
      setLiveFrameTarget(null);
      if (!w.active || !w.writable || w.busy) {
        pushToast(uiText("当前画板正在保存或只读，请稍候"));
        return;
      }
      const dir = resolveAgentOutputDir(notesRootDir);
      const stamp = formatLocalStamp();
      let relPath = `${dir}/流程草图-${stamp}.md`;
      let suffix = 2;
      while (await hostStatVaultFile(relPath, canvasRegionRef.current)) {
        relPath = `${dir}/流程草图-${stamp}-${suffix}.md`;
        suffix++;
      }
      const template = [
        uiText("# 架构流程草图"),
        "",
        "```mermaid",
        "flowchart LR",
        uiText("  A[需求输入] --> B[方案设计]"),
        uiText("  B --> C[实现与验证]"),
        uiText("  C --> D[结果同步回画布]"),
        "```",
        "",
      ].join("\n");
      try {
        await hostWriteVaultText(relPath, template, canvasRegionRef.current);
        const created = await w.createCard(
          "live-frame",
          pt.x,
          pt.y,
          basenameOfPath(relPath),
          serializeLiveFrameConfig({ path: relPath, format: "md" }),
        );
        if (created) {
          pushToast(uiText("已创建并挂载「{}」", basenameOfPath(relPath)));
        }
      } catch (err) {
        pushToast(uiText("创建失败：{}", err instanceof Error ? err.message : String(err)));
      }
    },
    [w, notesRootDir, canvasRegionRef, setLiveFrameTarget, pushToast],
  );

  const createQuickCockpit = useCallback(
    async (pt: { x: number; y: number }) => {
      setLiveFrameTarget(null);
      if (!w.active || !w.writable || w.busy) {
        pushToast(uiText("当前画板正在保存或只读，请稍候"));
        return;
      }
      const boardTitle =
        w.state.boards.find((b) => b.id === w.active)?.title?.trim() ?? "";
      const safePrefix = boardTitle
        .replace(/[\\/:*?"<>|]+/g, "-")
        .replace(/^\.+|\.+$/g, "")
        .slice(0, 32);
      const dir = resolveAgentOutputDir(notesRootDir);
      const fileName = safePrefix
        ? `${safePrefix}${COCKPIT_FILENAME_SUFFIX}`
        : COCKPIT_FILENAME_SUFFIX;
      const relPath = normalizeVaultRelPath(`${dir}/${fileName}`);
      if (!relPath) {
        pushToast(uiText("无法解析项目控台文件路径"));
        return;
      }

      const existingCard = w.cards.find(
        (c) =>
          c.kind === "live-frame" &&
          parseLiveFrameConfig(c.text)?.path.toLowerCase() ===
            relPath.toLowerCase(),
      );
      if (existingCard) {
        focusLiveFrameCard(existingCard.id, relPath);
        return;
      }

      try {
        const existsOnDisk = await hostStatVaultFile(
          relPath,
          canvasRegionRef.current,
        );
        if (!existsOnDisk) {
          await hostWriteVaultText(
            relPath,
            buildCockpitStarterTemplate(boardTitle),
            canvasRegionRef.current,
          );
        }
        const created = await w.createCard(
          "live-frame",
          pt.x,
          pt.y,
          boardTitle ? uiText("{} · 项目控台", boardTitle) : uiText("项目控台区"),
          serializeLiveFrameConfig({
            path: relPath,
            format: "md",
            view: "cockpit",
          }),
        );
        if (created) {
          pushToast(
            existsOnDisk
              ? uiText("已挂载已有项目态势文件「{}」", basenameOfPath(relPath))
              : uiText("已创建项目控台「{}」", basenameOfPath(relPath)),
          );
        }
      } catch (err) {
        pushToast(
          uiText("创建项目控台失败：{}", err instanceof Error ? err.message : String(err)),
        );
      }
    },
    [w, notesRootDir, canvasRegionRef, setLiveFrameTarget, focusLiveFrameCard, pushToast],
  );

  return {
    mountLiveFile,
    focusLiveFrameCard,
    createPlaceholderLiveFile,
    createQuickMermaid,
    createQuickCockpit,
  };
}
