// yj-patch: uiLanguage:upload
import { uiText } from "../../../shared/index.ts";
import type { Snapshot } from "../../shared/domain/model.ts";
import { readableFile } from "../../shared/domain/readableFiles.ts";
import { computeMediaPlacementSize, imageMime } from "../../shared/domain/files.ts";
import { defaultDocumentPlacementSize } from "../../shared/domain/documentPreview.ts";
import { inspectImageBlob, readVideoDimensions } from "./attachmentReader.ts";
export type ImportTarget = {
  boardId: string;
  boardRevision: number;
  x: number;
  y: number;
  imageOnly: boolean;
};
import type {
  Action,
  Command,
  Result,
} from "../../shared/contracts/commands.ts";
export interface UploadPort {
  state: Snapshot;
  writable?: boolean;
  busy: boolean;
  error: string;
  rejectedDrafts: Command[];
  api(path: string, body?: unknown): Promise<{ id: string }>;
  uploadAttachment?(bytes: Uint8Array, name: string): Promise<{ id: string }>;
  run(
    action: Action,
    expected?: Record<string, number>,
    history?: boolean,
    committed?: (result: Result) => void,
  ): Promise<Result | null>;
  fail(error: unknown): void;
  notify(): void;
}
// yj-patch: upload:raceHardening
const activeUploadsByPort = new WeakMap<UploadPort, Upload>();
// A session recovery record, captured before even reading file bytes.
// Source/placement identities and the original board revision never follow active UI.
export class Upload {
  readonly sourceId = crypto.randomUUID();
  readonly placementId = crypto.randomUUID();
  readonly file: File;
  readonly boardId: string;
  readonly boardRevision: number;
  attachmentId = "";
  sourceConfirmed = false;
  sourceRevision = 0;
  running = false;
  done = false;
  blocked = false;
  error = "";
  kind = "citation";
  mime?: string;
  private mediaWidth?: number;
  private mediaHeight?: number;
  readonly point: { x: number; y: number; imageOnly?: boolean };
  constructor(
    file: File,
    boardId: string,
    boardRevision: number,
    point = { x: 160, y: 180 } as { x: number; y: number; imageOnly?: boolean },
  ) {
    this.file = file;
    this.boardId = boardId;
    this.boardRevision = boardRevision;
    this.point = { ...point };
  }
  async resume(w: UploadPort) {
    if (this.running || this.done || this.blocked || w.busy) return;
    if (w.writable === false) {
      this.error = uiText("原主题 {}：附件/输入已保留；另一窗口正在编辑，本窗口只读", this.boardId);
      w.fail(this.error);
      w.notify();
      return;
    }
    const active = activeUploadsByPort.get(w);
    if (active && active !== this) {
      this.error = uiText("原主题 {}：附件/输入已保留；已有另一附件上传正在进行，请稍候重试", this.boardId);
      w.fail(this.error);
      w.notify();
      return;
    }
    activeUploadsByPort.set(w, this);
    this.running = true;
    this.error = "";
    w.notify();
    try {
      this.assertResumePreconditions(w);
      if (!this.attachmentId) {
        const bytes = new Uint8Array(await this.file.arrayBuffer());
        this.assertResumePreconditions(w);
        if (this.point.imageOnly || imageMime(bytes)) {
          const inspected = await inspectImageBlob(bytes);
          this.assertResumePreconditions(w);
          this.kind = "image";
          this.mediaWidth = inspected.width;
          this.mediaHeight = inspected.height;
        }
        if (!this.point.imageOnly && this.kind !== "image") {
          const identified = readableFile(bytes, this.file.name);
          this.kind = identified?.kind ?? "citation";
          this.mime = identified?.mime ?? (this.file.type || undefined);
          if (this.kind === "video") {
            const vDims = await readVideoDimensions(bytes, this.mime);
            this.assertResumePreconditions(w);
            if (vDims) {
              this.mediaWidth = vDims.width;
              this.mediaHeight = vDims.height;
            }
          }
        }
        // yj-patch: upload:directUploadAttachment
        if (w.uploadAttachment) {
          this.attachmentId = (
            await w.uploadAttachment(bytes, this.file.name)
          ).id;
        } else {
          const chunks: string[] = [];
          for (let offset = 0; offset < bytes.length; offset += 0x8000) {
            chunks.push(
              String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)),
            );
          }
          this.attachmentId = (
            await w.api("attachments", {
              name: this.file.name,
              base64: btoa(chunks.join("")),
            })
          ).id;
        }
        this.assertResumePreconditions(w);
      }
      const existingSource = w.state.sources.find(
        (s) => s.id === this.sourceId,
      );
      if (existingSource) {
        this.sourceConfirmed = true;
        if (!this.sourceRevision) this.sourceRevision = existingSource.revision;
      }
      if (!this.sourceConfirmed) {
        const result = await w.run(
          {
            type: "source.create",
            id: this.sourceId,
            kind: this.kind,
            title: this.file.name,
            text:
              this.kind === "image"
                ? uiText("本地图片 · 原件已复制到管理附件")
                : /\.doc$/i.test(this.file.name)
                  ? uiText("旧 DOC 不支持内部阅读，请在资产页主动下载后使用本地 Word 打开。")
                  : uiText("本地附件 · 可支持的媒体与文档请展开阅读；其他格式仅保留原件。"),
            attachmentId: this.attachmentId,
          },
          {},
          false,
          (r) => {
            this.sourceConfirmed = true;
            this.sourceRevision = r.revisions["source:" + this.sourceId];
          },
        );
        if (!result || result.status !== "committed")
          throw Error(w.error || uiText("请先对账原命令，再继续原主题摆放"));
        this.assertResumePreconditions(w);
      }
      if (
        w.state.placements.some(
          (p) => p.id === this.placementId && p.boardId === this.boardId,
        )
      ) {
        this.done = true;
        this.error = "";
        return;
      }
      // yj-patch: upload:documentAdaptiveSize
      const docSize =
        this.kind === "document"
          ? defaultDocumentPlacementSize(
              this.mime ?? (this.file.type || undefined),
              this.file.name,
            )
          : null;
      const mediaSize =
        this.kind === "image" || this.kind === "video"
          ? computeMediaPlacementSize(this.kind, this.mediaWidth, this.mediaHeight)
          : null;
      const placementSize = docSize ?? mediaSize ?? { w: 300, h: 200 };
      const result = await w.run(
        {
          type: "layout.patch",
          boardId: this.boardId,
          placements: [
            {
              id: this.placementId,
              boardId: this.boardId,
              sourceId: this.sourceId,
              x: this.point.x,
              y: this.point.y,
              w: placementSize.w,
              h: placementSize.h,
            },
          ],
        },
        {
          ["board:" + this.boardId]: this.boardRevision,
          ["source:" + this.sourceId]: this.sourceRevision,
        },
        true,
        () => {
          this.done = true;
          this.error = "";
        },
      );
      if (!result || result.status !== "committed") {
        if (
          w.state.placements.some(
            (p) => p.id === this.placementId && p.boardId === this.boardId,
          )
        ) {
          this.done = true;
          this.error = "";
          return;
        }
        throw Error(w.error || uiText("请先对账原命令，再继续原主题摆放"));
      }
    } catch (e) {
      this.blocked = this.blocked || this.wasRejected(w);
      this.error = uiText("原主题 {}：附件/输入已保留；{}", this.boardId, e instanceof Error ? e.message : String(e));
      w.fail(this.error);
    } finally {
      if (activeUploadsByPort.get(w) === this) activeUploadsByPort.delete(w);
      this.running = false;
      w.notify();
    }
  }
  private assertResumePreconditions(w: UploadPort) {
    if (this.blocked)
      throw Error(uiText("原命令已拒绝，不会自动换 ID 重发；请明确处理原主题冲突"));
    if (w.writable === false)
      throw Error(uiText("另一窗口正在编辑，本窗口只读"));
    if (!w.state.boards.some((b) => b.id === this.boardId))
      throw Error(uiText("原主题已不存在，无法继续摆放"));
    if (this.wasRejected(w))
      throw Error(uiText("原命令已拒绝，不会自动换 ID 重发；请明确处理原主题冲突"));
  }
  private wasRejected(w: UploadPort) {
    return w.rejectedDrafts.some(
      (c) =>
        (c.action.type === "source.create" && c.action.id === this.sourceId) ||
        (c.action.type === "layout.patch" &&
          c.action.placements?.some((p) => p.id === this.placementId)),
    );
  }
}
