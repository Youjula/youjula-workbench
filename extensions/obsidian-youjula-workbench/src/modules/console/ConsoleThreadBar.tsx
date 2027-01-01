import { tr } from "../../shared/index.ts";
import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import type { DiscussionThread } from "./discussion-store.ts";

function threadTitle(thread: DiscussionThread): string {
  if (!thread.messages.length && thread.title === "默认对话") return tr("默认对话", "Default chat");
  if (!thread.messages.length && thread.title === "新对话") return tr("新对话", "New chat");
  return thread.title;
}

export function ConsoleThreadBar({
  threads,
  activeThreadId,
  streaming,
  onSwitchThread,
  onCreateThread,
  onRenameThread,
  onDeleteThread,
}: {
  threads: DiscussionThread[];
  activeThreadId: string;
  streaming: boolean;
  onSwitchThread: (threadId: string) => Promise<void>;
  onCreateThread: () => Promise<void>;
  onRenameThread: (threadId: string, title: string) => Promise<void>;
  onDeleteThread: (threadId: string) => Promise<void>;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const originalDraft = useRef("");
  const barRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const activeThread =
    threads.find((t) => t.id === activeThreadId) ?? threads[0] ?? null;

  useEffect(() => {
    setMenuOpen(false);
    setRenaming(false);
  }, [activeThreadId]);

  useEffect(() => {
    const bar = barRef.current;
    if (!menuOpen || !bar) return;
    const doc = bar.ownerDocument;
    const onPointerDown = (e: PointerEvent) => {
      if (!e.composedPath().includes(bar)) {
        setMenuOpen(false);
      }
    };
    doc.addEventListener("pointerdown", onPointerDown);
    return () => doc.removeEventListener("pointerdown", onPointerDown);
  }, [menuOpen]);

  useEffect(() => {
    if (renaming) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [renaming]);

  const sortedThreads = [...threads].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );

  const commitRename = () => {
    setRenaming(false);
    if (!activeThread) return;
    const trimmed = renameDraft.trim();
    if (trimmed && trimmed !== originalDraft.current) {
      void onRenameThread(activeThread.id, trimmed);
    }
  };

  return (
    <div className="yj-thread-bar" ref={barRef}>
      {renaming && activeThread ? (
        <input
          ref={inputRef}
          className="yj-thread-rename-input"
          aria-label={tr("重命名当前对话", "Rename current chat")}
          value={renameDraft}
          onChange={(e) => setRenameDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              commitRename();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setRenaming(false);
            }
          }}
        />
      ) : (
        <button
          type="button"
          className="yj-thread-trigger"
          disabled={streaming || !activeThread}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          onClick={() => setMenuOpen((v) => !v)}
          title={tr("切换对话线程", "Switch chats")}
        >
          <MessageSquare size={12} strokeWidth={1.75} />
          <span className="yj-thread-title">
            {activeThread ? threadTitle(activeThread) : tr("默认对话", "Default chat")}
          </span>
          {threads.length > 1 && (
            <span className="yj-thread-count yj-mono">{threads.length}</span>
          )}
          <ChevronDown size={12} strokeWidth={1.75} />
        </button>
      )}

      <div className="yj-thread-actions">
        <button
          type="button"
          className="yj-btn-soft-pill yj-btn-icon-sm"
          title={tr("新建对话（继承当前已挂载卡片）", "Start a chat with the same cards")}
          aria-label={tr("新建对话", "New chat")}
          disabled={streaming}
          onClick={() => void onCreateThread()}
        >
          <Plus size={12} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="yj-btn-soft-pill yj-btn-icon-sm"
          title={tr("重命名当前对话", "Rename current chat")}
          aria-label={tr("重命名对话", "Rename chat")}
          disabled={streaming || !activeThread}
          onClick={() => {
            if (!activeThread) return;
            setMenuOpen(false);
            originalDraft.current = threadTitle(activeThread);
            setRenameDraft(originalDraft.current);
            setRenaming(true);
          }}
        >
          <Pencil size={11} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="yj-btn-soft-pill yj-btn-icon-sm"
          title={threads.length > 1 ? tr("删除当前对话", "Delete current chat") : tr("清空并重置当前对话", "Clear and reset this chat")}
          aria-label={tr("删除当前对话", "Delete current chat")}
          disabled={streaming || !activeThread}
          onClick={() => {
            if (!activeThread) return;
            setMenuOpen(false);
            void onDeleteThread(activeThread.id);
          }}
        >
          <Trash2 size={11} strokeWidth={1.75} />
        </button>
      </div>

      {menuOpen && (
        <div className="yj-thread-menu" role="menu" aria-label={tr("画板对话列表", "Board chats")}>
          {sortedThreads.map((t) => {
            const isActive = t.id === activeThreadId;
            const cardIds = new Set<string>(t.stagedPlacementIds);
            for (const m of t.messages) {
              for (const s of m.sources ?? []) {
                if (s.placementId) cardIds.add(s.placementId);
              }
            }
            return (
              <button
                key={t.id}
                type="button"
                role="menuitem"
                className={`yj-thread-item ${isActive ? "active" : ""}`}
                onClick={() => {
                  setMenuOpen(false);
                  if (!isActive) void onSwitchThread(t.id);
                }}
              >
                <div className="yj-thread-item-main">
                  <span className="yj-thread-item-title">{threadTitle(t)}</span>
                  <span className="yj-thread-item-meta yj-mono">
                    {tr(`${t.messages.length} 条 · ${cardIds.size} 卡`, `Messages · ${t.messages.length}  /  Cards · ${cardIds.size}`)}
                  </span>
                </div>
                {isActive && <Check size={12} strokeWidth={2} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
