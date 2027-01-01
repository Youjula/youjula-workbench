import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { ArrowUpRight, Check, X } from "lucide-react";
import { createExample, EXAMPLES, useWorkspace, type ExampleKey } from "../../core/index.ts";
import { getUiLanguage, subscribeUiLanguage, tr } from "../../shared/index.ts";
import { renderExampleCover } from "./example-cover.ts";

export function showExamplePicker(anchor: Element | null) {
  anchor?.closest(".youjula-workbench-root")?.dispatchEvent(new Event("yj:open-examples"));
}

// Do not draw any sample artwork or write a file until the user opens the picker.
function Cover({ id }: { id: ExampleKey }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState("");
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    const view = ref.current?.ownerDocument.defaultView ?? window;
    const frame = view.requestAnimationFrame(() => {
      void renderExampleCover(id).then(bytes => {
        if (!active) return;
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
        setUrl(objectUrl);
      }).catch(() => { /* The text alternative remains usable without canvas support. */ });
    });
    return () => {
      active = false;
      view.cancelAnimationFrame(frame);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);
  return <span ref={ref} className="yj-example-art">{url && <img alt="" src={url}/>}</span>;
}

export function ExamplePicker({ host }: { host: RefObject<HTMLElement | null> }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const root = host.current?.closest(".youjula-workbench-root");
    const show = () => setOpen(true);
    root?.addEventListener("yj:open-examples", show);
    return () => root?.removeEventListener("yj:open-examples", show);
  }, [host]);
  return open ? <Gallery close={() => setOpen(false)}/> : null;
}

function Gallery({ close }: { close: () => void }) {
  const w = useWorkspace();
  const language = useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const ref = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState<ExampleKey | null>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const choose = async (key: ExampleKey) => {
    if (loading || !w.writable || w.busy) return;
    setLoading(key);
    try {
      await w.flush();
      if (!ref.current?.open || !w.canNavigate()) return;
      await createExample(w, renderExampleCover, key);
      ref.current?.close();
    } finally {
      setLoading(null);
    }
  };
  return <dialog ref={ref} aria-label={tr("示例画板", "Example boards")} className="yj-examples nodrag nopan"
    role="dialog" onClose={close} onKeyDown={e => e.stopPropagation()} onCancel={e => { if (loading) e.preventDefault(); }}
    onClick={e => { if (!loading && e.target === ref.current) ref.current.close(); }}>
    <section>
      <button type="button" aria-label={tr("关闭示例选择", "Close example picker")} disabled={!!loading} onClick={() => ref.current?.close()}><X/></button>
      <h2>{tr("示例画板", "Example boards")}</h2>
      <p>{tr("选择中文示例开始。中英文示例各自独立，切换时保留你的修改。",
        "Choose an English example. Each language has its own board, so switching keeps your edits intact.")}</p>
      <div className="yj-example-shelf">
        {EXAMPLES.map(({ key, title, role, description }) => {
          const board = w.state.boards.find(b => b.example === key && (b.exampleLanguage ?? "zh") === language);
          const active = board?.id === w.active && w.screen === "canvas";
          return <button type="button" key={key} data-example={key} aria-current={active || undefined}
            disabled={!w.writable || !!loading || w.busy} onClick={() => void choose(key)}>
            <Cover id={key}/>
            <span className="yj-example-copy">
              <small>{role}</small>
              <strong>{title}</strong>
              <span>{description}</span>
              <b>{loading === key ? tr("正在打开…", "Opening…") : active ? tr("当前画板", "Current board")
                : board ? tr("继续编辑", "Resume editing") : tr("打开示例", "Open example")}
                {active ? <Check/> : <ArrowUpRight/>}</b>
            </span>
          </button>;
        })}
      </div>
    </section>
  </dialog>;
}
