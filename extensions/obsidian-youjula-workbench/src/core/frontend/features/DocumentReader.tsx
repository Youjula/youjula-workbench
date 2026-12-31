// yj-patch: uiLanguage:DocumentReader
import { uiText } from "../../../shared/index.ts";
// yj-patch: DocumentCard:dropReactMarkdownAndPdfStub
// yj-patch: DocumentCard:nativePdfAndDataPreview
import { useEffect, useMemo, useState } from "react";
import type { Card } from "../../shared/domain/model";
import {
  MAX_DOC_PREVIEW_CHARS,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  parseDelimitedTable,
} from "../../shared/domain/documentPreview";
import { markdownToRichHtml } from "../../shared/domain/noteRichText";
import { readableFile } from "../../shared/domain/readableFiles";
// yj-patch: DocumentReader:selectorDecouple
import { useWorkspaceHandle, useWorkspaceSelector } from "../application/context";
import {
  readAttachment,
  downloadAttachment,
} from "../application/attachmentReader";

/** Read-only expanded modal viewer for PDF, Markdown, CSV/TSV, JSON, and UTF-8 text attachments. */
export function DocumentReader({ card }: { card: Card }) {
  const w = useWorkspaceHandle();
  const token = useWorkspaceSelector((ws) => ws.token);
  const [state, setState] = useState<{
    key: string;
    text?: string;
    pdfUrl?: string;
    error?: string;
  }>({ key: "" });
  const [retry, setRetry] = useState(0);
  const key = `${card.resolvedVersionId}:${card.attachmentId}:${retry}`;
  const mime = card.file?.mime;
  const fileName = card.file?.name ?? card.title;

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    let objectUrl = "";

    if (mime?.includes("wordprocessingml")) {
      setState({
        key,
        error: uiText("暂不支持应用内预览 DOCX，请点击右上角「下载原件」在外部打开。"),
      });
      return () => {
        alive = false;
        controller.abort();
      };
    }

    if (mime === "application/pdf") {
      if (
        typeof navigator !== "undefined" &&
        navigator.pdfViewerEnabled === false
      ) {
        setState({
          key,
          error:
            uiText("当前内置视图未启用 PDF 预览，请点击右上角「下载原件」打开查看。"),
        });
        return () => {
          alive = false;
          controller.abort();
        };
      }
      void (async () => {
        try {
          if (!card.attachmentId) throw Error(uiText("文档缺少原件身份"));
          const bytes = await readAttachment(
            token,
            card.attachmentId,
            controller.signal,
          );
          if (!alive) return;
          if (readableFile(bytes, fileName)?.mime !== "application/pdf") {
            throw Error(uiText("PDF 文件头校验未通过，请下载原件核查"));
          }
          objectUrl = URL.createObjectURL(
            new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
          );
          setState({ key, pdfUrl: objectUrl });
        } catch (e) {
          if (alive) {
            setState({ key, error: e instanceof Error ? e.message : String(e) });
          }
        }
      })();
      return () => {
        alive = false;
        controller.abort();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }

    void (async () => {
      try {
        if (!card.attachmentId) throw Error(uiText("文档缺少原件身份"));
        const bytes = await readAttachment(
          token,
          card.attachmentId,
          controller.signal,
        );
        if (alive) {
          setState({
            key,
            text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          });
        }
      } catch (e) {
        if (alive) {
          setState({ key, error: e instanceof Error ? e.message : String(e) });
        }
      }
    })();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [key, card.attachmentId, mime, fileName, token, retry]);

  const current = state.key === key ? state : undefined;
  const textTruncated =
    current?.text !== undefined && current.text.length > MAX_DOC_PREVIEW_CHARS;
  const cappedText =
    current?.text === undefined
      ? undefined
      : textTruncated
        ? current.text.slice(0, MAX_DOC_PREVIEW_CHARS)
        : current.text;
  const docMdHtml = useMemo(
    () =>
      mime === "text/markdown" && cappedText
        ? markdownToRichHtml(cappedText)
        : "",
    [mime, cappedText],
  );
  const prettyJsonText = useMemo(() => {
    if (mime !== "application/json" || cappedText === undefined) return "";
    if (textTruncated) return cappedText;
    try {
      return JSON.stringify(JSON.parse(cappedText), null, 2);
    } catch {
      return cappedText;
    }
  }, [mime, cappedText, textTruncated]);
  const parsedTable = useMemo(() => {
    const isDelimited = mime === "text/csv" || /\.(csv|tsv)$/i.test(fileName);
    if (!isDelimited || current?.text === undefined) return null;
    return parseDelimitedTable(
      current.text,
      /\.tsv$/i.test(fileName) ? "\t" : ",",
    );
  }, [mime, fileName, current?.text]);

  return (
    <div className="document-reader nopan">
      <div className="document-actions">
        <span>
          {uiText("内部只读 ·")}{" "}
          {mime?.includes("wordprocessingml")
            ? uiText("DOCX 原件（请下载打开）")
            : mime === "application/pdf"
              ? uiText("PDF 原生预览")
              : mime === "application/json"
                ? uiText("JSON 结构化预览")
                : mime === "text/csv"
                  ? uiText("CSV/TSV 表格预览")
                  : uiText("UTF-8 文本")}
        </span>
        <button
          className="nodrag nopan"
          onClick={() =>
            card.attachmentId &&
            void downloadAttachment(
              w.token,
              card.attachmentId,
              fileName,
            ).catch((e) => w.fail(e))
          }
        >
          {uiText("下载原件")}
        </button>
      </div>
      {current?.error ? (
        <p role="alert">
          {current.error}
          {!mime?.includes("wordprocessingml") && (
            <button
              className="nodrag nopan"
              onClick={() => setRetry((n) => n + 1)}
            >
              {uiText("重试读取")}
            </button>
          )}
        </p>
      ) : current?.pdfUrl ? (
        <iframe
          className="yj-doc-pdf-frame nodrag nopan"
          src={current.pdfUrl}
          title={card.title}
        />
      ) : cappedText !== undefined ? (
        mime === "text/markdown" ? (
          <>
            <div
              className="markdown-body yj-note-rich-view"
              dangerouslySetInnerHTML={{ __html: docMdHtml }}
              onClick={(e) => {
                if ((e.target as Element)?.closest("a")) e.preventDefault();
              }}
            />
            {textTruncated && (
              <p className="yj-doc-table-note">
                {uiText("内容较长，仅预览前 256 KB；完整内容请下载原件查看")}
              </p>
            )}
          </>
        ) : parsedTable && parsedTable.rows.length > 0 ? (
          <div className="yj-doc-table-wrap">
            <table className="yj-doc-table">
              <thead>
                <tr>
                  {Array.from({ length: parsedTable.colCount }, (_, colIdx) => (
                    <th key={colIdx}>
                      {parsedTable.rows[0]?.[colIdx] || uiText("列 {}", colIdx + 1)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {parsedTable.rows.slice(1).map((rowCells, rowIdx) => (
                  <tr key={rowIdx}>
                    {Array.from(
                      { length: parsedTable.colCount },
                      (_, colIdx) => (
                        <td key={colIdx}>{rowCells[colIdx] ?? ""}</td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {parsedTable.truncated && (
              <p className="yj-doc-table-note">
                {uiText("仅预览前")} {MAX_TABLE_ROWS} {uiText("行、")}{MAX_TABLE_COLS} {uiText("列（单格 ≤500 字\n                / 总计 ≤256 KB）；完整内容请下载原件查看")}
              </p>
            )}
          </div>
        ) : mime === "application/json" ? (
          <>
            <pre>{prettyJsonText || uiText("（空 JSON）")}</pre>
            {textTruncated && (
              <p className="yj-doc-table-note">
                {uiText("内容较长，仅预览前 256 KB；完整内容请下载原件查看")}
              </p>
            )}
          </>
        ) : (
          <>
            <pre>{cappedText || uiText("（空文档）")}</pre>
            {textTruncated && (
              <p className="yj-doc-table-note">
                {uiText("内容较长，仅预览前 256 KB；完整内容请下载原件查看")}
              </p>
            )}
          </>
        )
      ) : (
        <p role="status">{uiText("文档加载中…")}</p>
      )}
    </div>
  );
}
