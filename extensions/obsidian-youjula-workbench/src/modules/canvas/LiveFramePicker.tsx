import { uiText } from "../../shared/index.ts";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import {
  FileCode2,
  FilePlus2,
  FileText,
  Globe,
  Image as ImageIcon,
  LayoutDashboard,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { LIVE_FRAME_EXTENSIONS } from "../../core/index.ts";
import {
  formatRelativeAge,
  hostListVaultFiles,
  type LiveFileEntry,
} from "../../shared/index.ts";
import type { LiveFrameTargetPoint } from "./canvas-types.ts";

type PickerFormatFilter = "all" | "doc" | "svg" | "html";

const PICKER_FILTERS: ReadonlyArray<{
  key: PickerFormatFilter;
  label: string;
}> = [
  { key: "all", get label() { return uiText("全部"); } },
  { key: "doc", get label() { return uiText("文档与流程图"); } },
  { key: "svg", get label() { return uiText("矢量图"); } },
  { key: "html", get label() { return uiText("网页"); } },
];

function formatShortDir(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : uiText("Vault 根目录");
}

function matchesFormatFilter(ext: string, filter: PickerFormatFilter): boolean {
  if (filter === "all") return true;
  const lower = ext.toLowerCase();
  if (filter === "doc") return lower === "md" || lower === "txt";
  if (filter === "svg") return lower === "svg";
  return lower === "html" || lower === "htm";
}

function FormatBadgeIcon({ ext }: { ext: string }) {
  const lower = ext.toLowerCase();
  if (lower === "svg") return <ImageIcon size={14} strokeWidth={1.75} />;
  if (lower === "html" || lower === "htm") return <Globe size={14} strokeWidth={1.75} />;
  if (lower === "txt") return <FileText size={14} strokeWidth={1.75} />;
  return <FileCode2 size={14} strokeWidth={1.75} />;
}

export function LiveFramePicker({
  target,
  canvasRegionRef,
  mountedCardIdByPath,
  onPickFile,
  onFocusCard,
  onCreateMermaid,
  onCreateCockpit,
  onCreatePlaceholder,
  onClose,
}: {
  target: LiveFrameTargetPoint;
  canvasRegionRef?: RefObject<HTMLElement | null>;
  mountedCardIdByPath: ReadonlyMap<string, string>;
  onPickFile: (filePath: string) => void;
  onFocusCard: (cardId: string, filePath: string) => void;
  onCreateMermaid: () => void;
  onCreateCockpit: () => void;
  onCreatePlaceholder: (
    fileName: string,
    ext: "md" | "svg" | "html",
  ) => Promise<void> | void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [formatFilter, setFormatFilter] = useState<PickerFormatFilter>("all");
  const [loading, setLoading] = useState(true);
  const [activeIdx, setActiveIdx] = useState(0);
  const [files, setFiles] = useState<LiveFileEntry[]>([]);
  const [placeholderOpen, setPlaceholderOpen] = useState(false);
  const [placeholderName, setPlaceholderName] = useState("");
  const [placeholderExt, setPlaceholderExt] = useState<"md" | "svg" | "html">("svg");

  const inputRef = useRef<HTMLInputElement>(null);
  const placeholderInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const handleCloseRef = useRef<() => void>(() => {});
  handleCloseRef.current = () => {
    const canvasEl = rootRef.current
      ?.closest(".youjula-workbench-root")
      ?.querySelector<HTMLElement>(".canvas");
    onClose();
    canvasEl?.ownerDocument.defaultView?.setTimeout(() => canvasEl.focus({ preventScroll: true }), 20);
  };
  const handleClose = () => handleCloseRef.current();

  useEffect(() => {
    let active = true;
    setLoading(true);
    void hostListVaultFiles(LIVE_FRAME_EXTENSIONS, rootRef.current)
      .then((list) => {
        if (active) setFiles(list);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    const view = inputRef.current?.ownerDocument.defaultView ?? window;
    const timer = view.setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      active = false;
      view.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (placeholderOpen) {
      const view = placeholderInputRef.current?.ownerDocument.defaultView ?? window;
      const t = view.setTimeout(() => placeholderInputRef.current?.focus(), 16);
      return () => view.clearTimeout(t);
    }
  }, [placeholderOpen]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files
      .filter((f) => {
        if (!matchesFormatFilter(f.ext, formatFilter)) return false;
        if (!q) return true;
        return (
          f.path.toLowerCase().includes(q) || f.name.toLowerCase().includes(q)
        );
      })
      .slice(0, 60);
  }, [files, query, formatFilter]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query, formatFilter, files]);

  const popoverStyle = useMemo<CSSProperties>(() => {
    const region = canvasRegionRef?.current;
    if (
      region &&
      typeof target.clientX === "number" &&
      typeof target.clientY === "number"
    ) {
      const rect = region.getBoundingClientRect();
      const left = Math.max(
        78,
        Math.min(target.clientX - rect.left + 14, Math.max(78, rect.width - 420)),
      );
      const top = Math.max(
        72,
        Math.min(target.clientY - rect.top - 40, Math.max(72, rect.height - 490)),
      );
      return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
    }
    return { left: "78px", top: "82px" };
  }, [canvasRegionRef, target.clientX, target.clientY]);

  const activateItem = (file: LiveFileEntry) => {
    const mountedId = mountedCardIdByPath.get(file.path.toLowerCase());
    if (mountedId) {
      onFocusCard(mountedId, file.path);
    } else {
      onPickFile(file.path);
    }
  };

  const submitPlaceholder = () => {
    const trimmed = placeholderName.trim();
    if (!trimmed) return;
    void onCreatePlaceholder(trimmed, placeholderExt);
  };

  return (
    <div
      ref={rootRef}
      data-yj-popover="live-file"
      className="yj-live-picker yj-glass-menu nodrag nopan"
      role="dialog"
      aria-label={uiText("挂载嵌入文件")}
      style={popoverStyle}
    >
      <div className="yj-live-picker-head">
        <div className="yj-live-picker-title-wrap">
          <FileCode2 size={15} strokeWidth={1.85} />
          <span>{uiText("挂载嵌入文件")}</span>
        </div>
        <button
          type="button"
          className="yj-live-picker-close"
          aria-label={uiText("关闭文件选择器")}
          onClick={handleClose}
        >
          <X size={15} strokeWidth={1.9} />
        </button>
      </div>

      <p className="yj-live-picker-sub">
        {uiText("直接挂载库内 .md / .svg / .html / .txt（不改原文件结构），或从左侧文件树拖入画布。")}
      </p>

      <div className="yj-live-picker-filters" role="group" aria-label={uiText("格式筛选")}>
        {PICKER_FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`yj-live-picker-filter ${formatFilter === f.key ? "is-active" : ""}`}
            onClick={() => setFormatFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="yj-live-picker-search">
        <Search size={14} strokeWidth={1.8} />
        <input
          ref={inputRef}
          type="text"
          placeholder={uiText("搜索 Vault 文件名或路径...")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || filtered.length === 0) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIdx((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter") {
              const picked = filtered[activeIdx] ?? filtered[0];
              if (picked) {
                e.preventDefault();
                activateItem(picked);
              }
            }
          }}
        />
      </div>

      <div className="yj-live-picker-list nowheel">
        {loading ? (
          <div className="yj-live-picker-empty">{uiText("正在扫描 Vault 文件...")}</div>
        ) : filtered.length === 0 ? (
          <div className="yj-live-picker-empty">
            {files.length === 0
              ? uiText("Vault 中暂无可挂载的 .md / .svg / .html / .txt 文件")
              : uiText("没有匹配的文件，试试切换筛选或新建占位文件")}
          </div>
        ) : (
          filtered.map((file, idx) => {
            const isMounted = mountedCardIdByPath.has(file.path.toLowerCase());
            const ageText = file.mtime ? formatRelativeAge(file.mtime) : "";
            return (
              <button
                key={file.path}
                type="button"
                className={`yj-live-picker-item ${idx === activeIdx ? "is-active" : ""} ${
                  isMounted ? "is-mounted" : ""
                }`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => activateItem(file)}
              >
                <span className="yj-live-picker-item-icon">
                  <FormatBadgeIcon ext={file.ext} />
                </span>
                <span className="yj-live-picker-item-main">
                  <span className="yj-live-picker-item-name">{file.name}</span>
                  <span className="yj-live-picker-item-dir">
                    {formatShortDir(file.path)}
                    {ageText ? ` · ${ageText}` : ""}
                  </span>
                </span>
                {isMounted && (
                  <span className="yj-live-picker-item-mounted">{uiText("已在本板")}</span>
                )}
                <span className="yj-live-picker-item-ext">
                  {file.ext.toUpperCase()}
                </span>
              </button>
            );
          })
        )}
      </div>

      <div className="yj-live-picker-footer">
        {placeholderOpen ? (
          <div className="yj-live-picker-placeholder-form">
            <div className="yj-live-picker-placeholder-row">
              <input
                ref={placeholderInputRef}
                type="text"
                className="yj-live-picker-placeholder-input"
                aria-label={uiText("新占位文件名")}
                placeholder={uiText("输入文件名（存放在 Agent产出/）...")}
                value={placeholderName}
                onChange={(e) => setPlaceholderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    submitPlaceholder();
                  }
                }}
              />
              <button
                type="button"
                className="yj-live-picker-placeholder-submit"
                disabled={!placeholderName.trim()}
                onClick={submitPlaceholder}
              >
                {uiText("创建占位")}
              </button>
            </div>
            <div className="yj-live-picker-placeholder-exts">
              {(["svg", "md", "html"] as const).map((ext) => (
                <button
                  key={ext}
                  type="button"
                  className={`yj-live-picker-ext-pill ${
                    placeholderExt === ext ? "is-active" : ""
                  }`}
                  onClick={() => setPlaceholderExt(ext)}
                >
                  .{ext}
                </button>
              ))}
              <button
                type="button"
                className="yj-live-picker-ext-cancel"
                onClick={() => setPlaceholderOpen(false)}
              >
                {uiText("取消")}
              </button>
            </div>
          </div>
        ) : (
          <div className="yj-live-picker-quick-row">
            <button
              type="button"
              className="yj-live-picker-quick-btn is-accent"
              onClick={onCreateCockpit}
            >
              <LayoutDashboard size={13} strokeWidth={1.9} />
              <span>{uiText("新建项目控台 (_项目态势.md)")}</span>
            </button>
            <button
              type="button"
              className="yj-live-picker-quick-btn"
              onClick={() => setPlaceholderOpen(true)}
            >
              <FilePlus2 size={13} strokeWidth={1.9} />
              <span>{uiText("新建空白占位")}</span>
            </button>
            <button
              type="button"
              className="yj-live-picker-quick-btn"
              onClick={onCreateMermaid}
            >
              <Sparkles size={13} strokeWidth={1.9} />
              <span>{uiText("新建 Mermaid")}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
