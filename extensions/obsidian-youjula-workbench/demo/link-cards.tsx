import { Link2, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ObsidianWorkspace } from "../src/app/obsidian-workspace.ts";
import { singleLink } from "../src/core/domain.ts";
import { tr } from "../src/shared/index.ts";
import { drawLinkCovers, type LinkArt } from "./link-art.ts";
import { linkSamples } from "./link-previews.ts";

// A full example board can push a pasted/imported card beyond the right edge.
// Reveal that new selection once, leaving already-visible drops where they are.
function revealNewLinks(w: ObsidianWorkspace) {
  let seen = w.linkImports.at(-1);
  return w.subscribe(() => {
    const job = w.linkImports.at(-1);
    if (!job?.done || job === seen || job.target.boardId !== w.active ||
        w.screen !== "canvas" || w.selected[0] !== job.placementId) return;
    seen = job;
    const region = w.getHostRoot()?.querySelector<HTMLElement>(".canvas-region");
    if (!region || !region.clientWidth || !region.clientHeight) return;
    const { clientWidth: width, clientHeight: height } = region;
    const { x, y } = job.target;
    const left = w.view.x + x * w.view.zoom;
    const top = w.view.y + y * w.view.zoom;
    const expectedHeight = 600;
    if (left >= 80 && left + 360 * w.view.zoom < width - 16 && top >= 112 &&
        top + expectedHeight * w.view.zoom < height - 58) return;
    const zoom = Math.max(.2, Math.min(1.15, (width - 108) / 360, (height - 184) / expectedHeight));
    const cardLeft = Math.min(width - 360 * zoom - 22, width * .68 - 180 * zoom);
    w.setViewportImperative({
      x: Math.round(cardLeft - x * zoom),
      y: Math.round((height - expectedHeight * zoom) / 2 + 32 - y * zoom),
      zoom,
    });
    void w.saveView();
  });
}

function SampleArt({ art }: { art: LinkArt }) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    let images: string[] = [];
    void drawLinkCovers(art, "").then(covers => {
      if (!active) return;
      images = covers.map(bytes => URL.createObjectURL(new Blob([bytes], { type: "image/png" })));
      setUrls(images);
    }).catch(() => { /* The title and source remain usable. */ });
    return () => {
      active = false;
      images.forEach(url => URL.revokeObjectURL(url));
    };
  }, [art]);
  return <span className="yj-link-sample-art">
    {urls.map(url => <img key={url} src={url} alt="" draggable={false}/>)}
  </span>;
}

function LinkPicker({ w, close }: { w: ObsidianWorkspace; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function add(raw: string) {
    if (busy) return;
    const link = singleLink(raw);
    if (!link) return setError(tr("请输入一个不含账号或密码的 HTTP(S) 网址。", "Enter one HTTP(S) URL without a username or password."));
    const boardId = w.active;
    setBusy(true);
    setError("");
    try {
      await w.flush();
      const region = w.getHostRoot()?.querySelector<HTMLElement>(".canvas-region");
      if (!ref.current?.open || !region || w.active !== boardId || !w.writable ||
          w.screen !== "canvas" || !w.canNavigate()) {
        return setError(tr("请先打开可编辑的画板并保存改动。", "Open an editable board and save your changes first."));
      }
      const x = Math.round((region.clientWidth / 2 - w.view.x) / w.view.zoom - 180);
      const y = Math.round((region.clientHeight / 2 - w.view.y) / w.view.zoom - 260);
      const start = w.linkImports.length;
      await w.importLink(link, w.captureImport(x, y));
      if (!w.linkImports[start]?.done) throw Error("Import failed");
      ref.current?.close();
      window.requestAnimationFrame(() => region.querySelector<HTMLElement>(".canvas")?.focus({ preventScroll: true }));
    } catch {
      setError(tr("添加失败，请检查画板状态后重试。", "Could not add the link. Check your board and try again."));
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={ref} className="yj-link-picker" onClose={close}
    aria-labelledby="yj-link-heading" aria-busy={busy}
    onCancel={event => { if (busy) event.preventDefault(); }}
    onClick={event => { if (!busy && event.target === ref.current) ref.current.close(); }}>
    <section>
      <button className="yj-link-close" aria-label={tr("关闭", "Close")} disabled={busy}
        onClick={() => ref.current?.close()}><X size={17}/></button>
      <h2 id="yj-link-heading">{tr("添加链接卡", "Add a link card")}</h2>
      <p>{tr("选一张带封面和简介的示例卡。放到画板后，点卡片即可编辑。", "Pick a sample with artwork and a summary. Select the card on your board to edit it.")}</p>
      <div className="yj-link-samples">
        {linkSamples().map(item => <button key={item.art} disabled={busy}
          title={item.originalUrl} data-link-sample={item.art} onClick={() => void add(item.originalUrl)}>
          <SampleArt art={item.art}/>
          <small>{item.siteName}</small>
          <strong>{item.title}</strong>
          <span className="yj-link-sample-action"><Plus size={15}/>{tr("添加到画板", "Add to board")}</span>
        </button>)}
      </div>
      <form onSubmit={event => { event.preventDefault(); void add(url); }}>
        <label htmlFor="yj-link-input">{tr("或粘贴自己的网址", "Or paste your own URL")}</label>
        <div>
          <input id="yj-link-input" value={url} onChange={e => { setUrl(e.target.value); setError(""); }}
            autoComplete="off" autoCapitalize="none" spellCheck={false} inputMode="url"
            placeholder="https://…" disabled={busy} aria-describedby="yj-link-tip"/>
          <button disabled={busy || !url.trim()}>{tr("添加", "Add link")}</button>
        </div>
        <p id="yj-link-tip">{tr("其他网址按域名生成封面。在线版不会抓取网页，可手动补充标题和简介。", "Other URLs get a cover based on the domain. This demo doesn't fetch pages. You can edit the title and summary.")}</p>
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  </dialog>;
}

export function DemoLinkCards({ w, portalRoot }: { w?: ObsidianWorkspace; portalRoot: HTMLElement }) {
  const [open, setOpen] = useState(() => new URL(location.href).searchParams.get("links") === "1");
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.get("links") !== "1") return;
    url.searchParams.delete("links");
    history.replaceState(null, "", url);
  }, []);
  useEffect(() => w && revealNewLinks(w), [w]);
  const label = tr("试用链接卡", "Link cards");
  return <>
    <button className="yj-demo-links" aria-label={label} title={label} aria-haspopup="dialog"
      disabled={!w} onClick={() => setOpen(true)}><Link2/><span>{label}</span></button>
    {open && w && createPortal(<LinkPicker w={w} close={() => setOpen(false)}/>, portalRoot)}
  </>;
}
