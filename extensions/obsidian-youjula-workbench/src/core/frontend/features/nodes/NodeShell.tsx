// yj-patch: uiLanguage:NodeShell
import { uiText } from "../../../../shared/index.ts";
import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  nodeFeedback,
  type NodeState,
} from "../../application/nodeCapabilities";
type Mode = "view" | "edit-body" | "edit-title";
const ModeContext = createContext<{
  mode: Mode;
  setMode: (mode: Mode) => void;
  editable: boolean;
}>({ mode: "view", setMode: () => {}, editable: false });
export const useNodeMode = () => useContext(ModeContext);
export function NodeShell({
  id,
  kind,
  selected,
  state,
  expanded,
  editable,
  children,
}: {
  id: string;
  kind: string;
  selected?: boolean;
  state: NodeState;
  expanded?: boolean;
  editable: boolean;
  children: ReactNode;
}) {
  const [mode, setMode] = useState<Mode>("view");
  const feedback = nodeFeedback(state);
  // yj-patch: NodeShell:memoModeContext
  const modeValue = useMemo(
    () => ({ mode, setMode, editable }),
    [mode, editable],
  );
  return (
    <ModeContext.Provider value={modeValue}>
      <article
        data-node={id}
        data-node-mode={mode}
        data-save-state={state.phase}
        data-expanded={expanded || undefined}
        className={`card ${kind} ${selected ? "selected" : ""}`}
      >
        {children}
        <span className="node-feedback" role="status" title={feedback}>
          {feedback || (expanded ? uiText("展开中") : mode !== "view" ? uiText("编辑中") : "")}
        </span>
      </article>
    </ModeContext.Provider>
  );
}
