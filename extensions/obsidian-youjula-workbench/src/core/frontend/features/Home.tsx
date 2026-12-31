// yj-patch: uiLanguage:Home
import { uiText } from "../../../shared/index.ts";
import { LayoutGrid, Lightbulb, Plus } from "lucide-react";
import type { Board } from "../../shared/domain/model";
// yj-patch: Home:removeCssSideEffect
// yj-patch: Home:hideUnwiredControls
export type HomeProps = {
  boards: Board[];
  ready: boolean;
  readReady?: boolean;
  busy: boolean;
  status: string;
  onCreate: () => void;
  onOpen: (id: string) => void;
  onExample: () => void;
};
export function RecentProjects({
  boards,
  onOpen,
  disabled = false,
}: {
  boards: Board[];
  onOpen: (id: string) => void;
  disabled?: boolean;
}) {
  // yj-patch: Home:filterRootBoards
  const rootBoards = boards.filter((b) => !b.parentBoardId);
  return (
    <div className="recent-project-list">
      {rootBoards.length ? (
        rootBoards.map((b) => (
          <button key={b.id} disabled={disabled} onClick={() => onOpen(b.id)}>
            {b.title}
          </button>
        ))
      ) : (
        <p className="recent-empty">{uiText("暂无项目")}</p>
      )}
    </div>
  );
}
export function HomeProjects({
  boards,
  ready,
  readReady = ready,
  busy,
  onCreate,
  onOpen,
}: Pick<
  HomeProps,
  "boards" | "ready" | "readReady" | "busy" | "onCreate" | "onOpen"
>) {
  return (
    <div className="home-project-panel">
      <div className="home-project-heading">
        <strong>{uiText("最近画板")}</strong>
        <button
          title={uiText("新建空白画板")}
          disabled={!ready || busy}
          onClick={onCreate}
        >
          <Plus size={16} />
        </button>
      </div>
      <RecentProjects
        boards={boards}
        onOpen={onOpen}
        disabled={!readReady || busy}
      />
      <p className="home-project-note">{uiText("按项目列表展示 · 暂无最近访问时间")}</p>
    </div>
  );
}
export function Home(props: HomeProps) {
  // yj-patch: Home:workbenchIdentityCopy
  return (
    <section className="home-page" aria-label={uiText("首页")}>
      <div className="home-content">
        <div className="home-brand">
          <LayoutGrid size={36} />
        </div>
        <h1>Youjula Workbench</h1>
        <p className="home-subtitle">{uiText("本地优先的空间思考与 AI 协同工作台")}</p>
        <div className="home-entries">
          <button
            className="home-entry brainstorm"
            disabled={!props.ready || props.busy}
            onClick={props.onCreate}
          >
            <span className="home-entry-icon">
              <Lightbulb size={26} />
            </span>
            <strong>{uiText("新建空白画板")}</strong>
            <span>{uiText("自由摆开资料、拆解想法与协同推进")}</span>
          </button>
        </div>
        <section className="home-recent" aria-label={uiText("最近画板")}>
          <h2>{uiText("最近画板")}</h2>
          {(props.readReady ?? props.ready) ? (
            <RecentProjects
              boards={props.boards}
              onOpen={props.onOpen}
              disabled={props.busy}
            />
          ) : (
            <p>{props.status}</p>
          )}
        </section>
        <div className="home-boundaries">
          <span>{uiText("笔记保存在本地 Markdown")}</span>
          <button
            disabled={!props.ready || props.busy}
            onClick={props.onExample}
          >
            {uiText("打开示例画板")}
          </button>
          <span>{uiText("首次打开会新建独立画板，保留后续修改")}</span>
        </div>
      </div>
    </section>
  );
}
