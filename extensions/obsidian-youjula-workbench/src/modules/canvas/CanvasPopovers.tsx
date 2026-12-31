import { useObsidianConsole } from "../console/index.ts";
import { tr, uiText } from "../../shared/index.ts";
import {
  Activity,
  GitBranch,
  Grid,
  Layout,
  Languages,
  Magnet,
  Spline,
} from "lucide-react";
import {
  defaultPreferences,
  isViewportHost,
  type CanvasPreferences,
  type useWorkspace,
} from "../../core/index.ts";
import { hostViewportHeight, hostViewportWidth } from "../../shared/index.ts";
import { computeCoexistentFloatPanel } from "./canvas-paste.ts";

export { ViewMenuPopover, type ViewOptionsState } from "./ViewLayerMenu.tsx";
export { LibraryPopover } from "./LibraryPopover.tsx";
export { SubBoardTreePopover as BoardPopover } from "./SubBoardTreePopover.tsx";

type WorkbenchWorkspace = ReturnType<typeof useWorkspace>;

export function SettingsPopover({
  w,
  unsortedOpen = false,
  preferences,
  preferencesSaved,
  changePreferences,
  onClose,
}: {
  w: WorkbenchWorkspace;
  unsortedOpen?: boolean;
  preferences: CanvasPreferences;
  preferencesSaved: boolean;
  changePreferences: (next: CanvasPreferences) => void;
  onClose: () => void;
}) {
  const { settings, onUpdateSettings } = useObsidianConsole();
  return (
    <section
      className="settings-panel yj-glass-menu nodrag nopan"
      data-yj-popover="settings"
      aria-label={uiText("画布设置")}
    >
      <div className="settings-section yj-language-row">
        <h3><span>界面语言 / Language</span><Languages /></h3>
        <div className="settings-segment" role="group" aria-label="界面语言 / Language">
          {(["auto", "zh", "en"] as const).map(language => (
            <button type="button" key={language} data-language={language}
              aria-pressed={settings.language === language}
              onClick={() => void onUpdateSettings({ ...settings, language })}>
              {language === "auto" ? tr("自动", "Auto") : language === "zh" ? "简体中文" : "English"}
            </button>
          ))}
        </div>
      </div>
      <div className="settings-section settings-toggles">
        <button
          type="button"
          className="grid-toggle"
          aria-pressed={preferences.grid}
          onClick={() =>
            changePreferences({ ...preferences, grid: !preferences.grid })
          }
        >
          <Grid />
          {uiText("显示网格")}
        </button>
        <button
          type="button"
          className="snap-toggle"
          aria-pressed={preferences.snap}
          onClick={() =>
            changePreferences({ ...preferences, snap: !preferences.snap })
          }
        >
          <Magnet />
          {uiText("吸附")}
        </button>
      </div>

      <div className="settings-section">
        <h3>
          <span>{uiText("连接架构")}</span>
          <GitBranch />
        </h3>
        <div className="settings-paths">
          {(
            [
              { path: "CURVE", label: uiText("曲线"), Icon: Spline },
              { path: "STRAIGHT", label: uiText("直线"), Icon: Activity },
              { path: "STEP", label: uiText("阶梯"), Icon: Layout },
              { path: "ROUNDED_STEP", label: uiText("流向"), Icon: GitBranch },
            ] as const
          ).map(({ path, label, Icon }) => (
            <button
              key={path}
              type="button"
              aria-pressed={preferences.path === path}
              onClick={() => changePreferences({ ...preferences, path })}
            >
              <Icon />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <div className="settings-segment settings-stroke">
          {(["SOLID", "DASHED"] as const).map((stroke) => (
            <button
              key={stroke}
              type="button"
              aria-pressed={preferences.stroke === stroke}
              onClick={() => changePreferences({ ...preferences, stroke })}
            >
              {stroke === "SOLID" ? tr("实线", "Solid") : tr("虚线", "Dashed")}
            </button>
          ))}
        </div>
      </div>

      <div className="settings-section settings-scope">
        <p role="status">
          {preferencesSaved
            ? tr("语言适用于整个工作台，重置画布不会改变语言。", "Language applies to the whole workspace and survives a canvas reset.")
            : uiText("偏好未能保存 · 仅本次会话有效")}
        </p>
        <div className="yj-settings-actions">
          <button
            type="button"
            onClick={() => changePreferences({ ...defaultPreferences })}
          >
            {uiText("恢复画布偏好")}
          </button>
          <button
            type="button"
            onClick={(e) => {
              const anchor =
                e.currentTarget.closest(".youjula-workbench-root") ??
                e.currentTarget ??
                (isViewportHost(w) ? w.getHostRoot?.() : null);
              onClose();
              const vw = Math.max(420, hostViewportWidth(anchor));
              const vh = Math.max(560, hostViewportHeight(anchor));
              const next = {
                ...w.panel,
                mode: "float" as const,
                x: Math.max(16, vw - 466),
                y: 74,
                w: Math.min(450, vw - 32),
                h: Math.min(760, vh - 96),
                collapsed: false,
              };
              void w.setPanel(
                computeCoexistentFloatPanel(next, unsortedOpen, vw) ?? next,
              );
            }}
          >
            {uiText("复位控制台")}
          </button>
        </div>
      </div>
    </section>
  );
}
