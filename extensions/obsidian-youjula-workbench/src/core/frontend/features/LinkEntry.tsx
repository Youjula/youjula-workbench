// yj-patch: uiLanguage:LinkEntry
import { tr, uiText } from "../../../shared/index.ts";
// yj-patch: features/LinkEntry.tsx:DialogPortal
import { hostPortalRoot } from "../../../shared/index.ts";
import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { sharedLink } from "../../shared/domain/links";
import { useWorkspace } from "../application/context";
import { isViewportHost } from "../application/viewportHost";
import type { ImportTarget } from "../application/upload";
export function LinkEntry({
  target,
  close,
}: {
  target: ImportTarget;
  close: () => void;
}) {
  const w = useWorkspace();
  const demo = isViewportHost(w) && w.getHostRoot?.()?.closest(".yj-demo");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  // yj-patch: LinkEntry:shareTextPaste
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal
        container={hostPortalRoot(isViewportHost(w) ? w.getHostRoot?.() : null)}
      >
        <Dialog.Overlay className="node-dialog-overlay" />
        <Dialog.Content
          className="node-dialog link-entry"
          onKeyDown={(e) => e.stopPropagation()}
        >
          <header>
            <Dialog.Title>{uiText("添加链接")}</Dialog.Title>
            <Dialog.Close asChild>
              <button aria-label={uiText("关闭")}>
                <X size={20} />
              </button>
            </Dialog.Close>
          </header>
          <Dialog.Description>
            {demo ? tr("模板网址会显示预设图文。其他网址生成可编辑的书签卡，不会向网站发送请求。", "Template links use prepared previews. Other URLs become editable bookmarks without contacting the site.") : uiText("保存原网址，自动读取公开标题、摘要和小封面。支持直接粘贴抖音 / 小红书分享文案；遇到登录或安全验证时保留原链接，不会绕过验证。")}
          </Dialog.Description>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const value = sharedLink(url);
              if (!value) {
                setError(uiText("请输入单个无凭据的 http(s) 网址或包含单个链接的分享文案"));
                return;
              }
              void w.importLink(value, target);
              close();
            }}
          >
            <input
              aria-label={uiText("链接网址")}
              type="text"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                if (error) setError("");
              }}
              placeholder={demo ? tr("粘贴网址", "Paste a URL") : uiText("粘贴网址，或整段抖音 / 小红书分享口令")}
              autoFocus
            />
            {error && <p role="alert">{error}</p>}
            <button type="submit" disabled={!w.writable || w.busy}>
              {uiText("添加链接")}
            </button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
