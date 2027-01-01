import { App, Plugin, PluginSettingTab, Setting } from "obsidian";
import {
  DEFAULT_SETTINGS,
  normalizeDirSetting,
  normalizeHue,
  normalizeLanguage,
  subscribeUiLanguage,
  tr,
  uiText,
  type YoujulaWorkbenchSettings,
} from "../shared/index.ts";

export interface SettingsHostPlugin extends Plugin {
  settings: YoujulaWorkbenchSettings;
  updateSettings(next: YoujulaWorkbenchSettings): Promise<void>;
}

// The pinned 1.12 SDK predates SettingDefinitionItem. Keep the shared subset
// used by both the 1.13+ search index and the older imperative renderer.
type SettingRow = {
  name: string;
  desc: string;
  aliases: string[];
} & ({ render: (setting: Setting) => void } | { render?: never });

type SettingSection = { type: "group"; heading: string; items: SettingRow[] };
type DirectoryKey = "notesRootDir" | "dailyNotesDir" | "attachmentsDir";

function refreshSettings(tab: { update?(): void; display(): void; containerEl?: HTMLElement }): void {
  if (tab.update) tab.update();
  else if (tab.containerEl?.isConnected) tab.display();
}

export class YoujulaWorkbenchSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly hostPlugin: SettingsHostPlugin,
  ) {
    super(app, hostPlugin);
    // Language may also change on the canvas or when saved preferences load.
    hostPlugin.register(subscribeUiLanguage(() => refreshSettings(this)));
  }

  private directoryRow(key: DirectoryKey, name: string, desc: string, aliases: string[]): SettingRow {
    return {
      name, desc, aliases,
      render: (setting) => {
        setting.addText((text) => text
          .setPlaceholder(DEFAULT_SETTINGS[key])
          .setValue(this.hostPlugin.settings[key])
          .onChange((value) => this.hostPlugin.updateSettings({
            ...this.hostPlugin.settings,
            [key]: normalizeDirSetting(value, DEFAULT_SETTINGS[key]),
          })));
      },
    };
  }

  // Render callbacks keep all writes on the plugin's existing update path,
  // including secret filtering, directory invalidation and open-view updates.
  getSettingDefinitions(): (SettingRow | SettingSection)[] {
    const plugin = this.hostPlugin;
    return [
      {
        name: "界面语言 / Language",
        desc: tr("应用于所有画板、时间轴和控制台，保留笔记原文。", "Applies to boards, timeline and console. Notes stay in their original language."),
        aliases: ["中文", "英文", "English", "Chinese"],
        render: (setting) => {
          setting.addDropdown(dropdown => dropdown
            .addOption("auto", tr("跟随 Obsidian", "Use Obsidian language"))
            .addOption("zh", "简体中文")
            .addOption("en", "English")
            .setValue(plugin.settings.language)
            .onChange(value => plugin.updateSettings({ ...plugin.settings, language: normalizeLanguage(value) })));
        },
      },
      {
        type: "group",
        heading: uiText("Youjula 工作台 · 存储与目录设置"),
        items: [
          this.directoryRow(
            "notesRootDir",
            uiText("画板笔记根目录"),
            uiText("每个画板会在该目录下自动创建同名子文件夹存放可读 Markdown 笔记（例如接入主库时可改为 00-灵感库/工作台）。"),
            ["画板", "画布", "笔记目录", "Board notes", "Canvas"],
          ),
          this.directoryRow(
            "dailyNotesDir",
            uiText("日常闪念根目录"),
            uiText("在时间轴中快速记录的日常动态按月归档到该目录下（如 YYYY-MM/YYYY-MM-DD HHmm 标题.md）。"),
            ["闪念", "时间轴", "Quick notes", "Timeline"],
          ),
          this.directoryRow(
            "attachmentsDir",
            uiText("图片附件目录"),
            uiText("网页抓取的封面与本地上传图片集中存放于此目录，笔记内通过相对路径引用，禁用插件后依然可读。"),
            ["图片", "附件", "Images", "Attachments"],
          ),
          {
            name: uiText("后台画布状态存储"),
            desc: uiText("画布排版、连线与操作账本保存在插件私有后台目录（{}/plugins/{}/state.json），不会出现在左侧笔记文件树中。", this.app.vault.configDir, plugin.manifest.id),
            aliases: ["画布", "画板", "Canvas", "Board state"],
          },
        ],
      },
      {
        type: "group",
        heading: uiText("外观与时间轴偏好"),
        items: [
          {
            name: uiText("主题强调色相（Hue）"),
            desc: uiText("默认 243° 对应工作台紫 #4f46e5；当前值：{}°。", plugin.settings.accentHue),
            aliases: ["主题", "色相", "Accent hue", "Color"],
            render: (setting) => {
              setting.addSlider(slider => slider
                .setLimits(0, 360, 1)
                .setValue(plugin.settings.accentHue)
                .setDynamicTooltip()
                .onChange(value => plugin.updateSettings({ ...plugin.settings, accentHue: normalizeHue(value) })))
                .addExtraButton(btn => btn
                  .setIcon("rotate-ccw")
                  .setTooltip(uiText("恢复默认工作台紫 (243°)"))
                  .onClick(async () => {
                    await plugin.updateSettings({ ...plugin.settings, accentHue: DEFAULT_SETTINGS.accentHue });
                    refreshSettings(this);
                  }));
            },
          },
          {
            name: uiText("招牌紫粉连线渐变点缀"),
            desc: uiText("开启后在画布关系线、时间轴单列纵向脊线、置顶细顶边及三色时段条中复用 #6366f1 → #ec4899 渐变；关闭则退回单色极简。"),
            aliases: ["渐变", "连线", "Gradient", "Connections"],
            render: (setting) => {
              setting.addToggle(toggle => toggle
                .setValue(plugin.settings.signatureGradient)
                .onChange(value => plugin.updateSettings({ ...plugin.settings, signatureGradient: value })));
            },
          },
          {
            name: uiText("时间轴顶栏风格"),
            desc: uiText("可在「纯色清爽顶栏」与「柔和紫粉雾光横幅」间切换。"),
            aliases: ["时间轴", "顶栏", "Timeline header"],
            render: (setting) => {
              setting.addDropdown(dropdown => dropdown
                .addOption("clean", uiText("纯色清爽顶栏（默认）"))
                .addOption("banner", uiText("柔和可关闭雾光横幅"))
                .setValue(plugin.settings.timelineHeaderStyle)
                .onChange(value => plugin.updateSettings({
                  ...plugin.settings, timelineHeaderStyle: value === "banner" ? "banner" : "clean",
                })));
            },
          },
          {
            name: uiText("时间轴默认浏览布局"),
            desc: uiText("打开「Youjula 时间轴」时的默认布局（视图右上角随时可一键切换）。"),
            aliases: ["时间轴", "布局", "瀑布流", "Timeline layout", "Masonry"],
            render: (setting) => {
              setting.addDropdown(dropdown => dropdown
                .addOption("list", uiText("单列时间卷轴（默认）"))
                .addOption("masonry", uiText("双列瀑布流网格"))
                .setValue(plugin.settings.timelineDefaultView)
                .onChange(value => plugin.updateSettings({
                  ...plugin.settings, timelineDefaultView: value === "masonry" ? "masonry" : "list",
                })));
            },
          },
        ],
      },
      {
        type: "group",
        heading: uiText("AI 控制台与模型连接"),
        items: [{
          name: uiText("AI 接口、预设与模型配置"),
          desc: uiText("推理通道（Hermes Gateway / CLI / DeepSeek / OpenAI / Ollama / LM Studio 等）、模型下拉拉取与 隐私开关统一收口在工作台右侧「控制台 → 系统」标签页内管理，无需在此重复配置。"),
          aliases: ["控制台", "模型", "Console", "Models"],
        }],
      },
    ];
  }

  // Obsidian 1.12 uses display() directly. Newer versions render the returned definitions.
  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const draw = (row: SettingRow) => {
      const setting = new Setting(containerEl).setName(row.name).setDesc(row.desc);
      row.render?.(setting);
    };
    for (const item of this.getSettingDefinitions()) {
      if ("items" in item) {
        new Setting(containerEl).setName(item.heading).setHeading();
        item.items.forEach(draw);
      } else {
        draw(item);
      }
    }
  }
}
