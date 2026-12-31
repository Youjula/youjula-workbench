import { normalizeLanguage, tr, uiText } from "../shared/index.ts";
import { App, Plugin, PluginSettingTab, Setting } from "obsidian";
import {
  DEFAULT_SETTINGS,
  normalizeDirSetting,
  normalizeHue,
  type YoujulaWorkbenchSettings,
} from "../shared/index.ts";

export interface SettingsHostPlugin extends Plugin {
  settings: YoujulaWorkbenchSettings;
  updateSettings(next: YoujulaWorkbenchSettings): Promise<void>;
}

export class YoujulaWorkbenchSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly hostPlugin: SettingsHostPlugin,
  ) {
    super(app, hostPlugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("界面语言 / Language")
      .setDesc(tr("应用于所有画板、时间轴和控制台，保留笔记原文。", "Applies to boards, timeline and console. Notes stay in their original language."))
      .addDropdown(dropdown => dropdown
        .addOption("auto", tr("跟随 Obsidian", "Use Obsidian language"))
        .addOption("zh", "简体中文")
        .addOption("en", "English")
        .setValue(this.hostPlugin.settings.language)
        .onChange(async value => {
          await this.hostPlugin.updateSettings({ ...this.hostPlugin.settings, language: normalizeLanguage(value) });
          this.display();
        }));

    new Setting(containerEl).setName(uiText("Youjula 工作台 · 存储与目录设置")).setHeading();

    new Setting(containerEl)
      .setName(uiText("画板笔记根目录"))
      .setDesc(
        uiText("每个画板会在该目录下自动创建同名子文件夹存放可读 Markdown 笔记（例如接入主库时可改为 00-灵感库/工作台）。"),
      )
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SETTINGS.notesRootDir)
          .setValue(this.hostPlugin.settings.notesRootDir)
          .onChange(async (value) => {
            await this.hostPlugin.updateSettings({
              ...this.hostPlugin.settings,
              notesRootDir: normalizeDirSetting(
                value,
                DEFAULT_SETTINGS.notesRootDir,
              ),
            });
          }),
      );

    new Setting(containerEl)
      .setName(uiText("日常闪念根目录"))
      .setDesc(
        uiText("在时间轴中快速记录的日常动态按月归档到该目录下（如 YYYY-MM/YYYY-MM-DD HHmm 标题.md）。"),
      )
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SETTINGS.dailyNotesDir)
          .setValue(this.hostPlugin.settings.dailyNotesDir)
          .onChange(async (value) => {
            await this.hostPlugin.updateSettings({
              ...this.hostPlugin.settings,
              dailyNotesDir: normalizeDirSetting(
                value,
                DEFAULT_SETTINGS.dailyNotesDir,
              ),
            });
          }),
      );

    new Setting(containerEl)
      .setName(uiText("图片附件目录"))
      .setDesc(
        uiText("网页抓取的封面与本地上传图片集中存放于此目录，笔记内通过相对路径引用，禁用插件后依然可读。"),
      )
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_SETTINGS.attachmentsDir)
          .setValue(this.hostPlugin.settings.attachmentsDir)
          .onChange(async (value) => {
            await this.hostPlugin.updateSettings({
              ...this.hostPlugin.settings,
              attachmentsDir: normalizeDirSetting(
                value,
                DEFAULT_SETTINGS.attachmentsDir,
              ),
            });
          }),
      );

    new Setting(containerEl)
      .setName(uiText("后台画布状态存储"))
      .setDesc(
        uiText("画布排版、连线与操作账本保存在插件私有后台目录（{}/plugins/{}/state.json），不会出现在左侧笔记文件树中。", this.app.vault.configDir, this.hostPlugin.manifest.id),
      );

    new Setting(containerEl).setName(uiText("外观与时间轴偏好")).setHeading();

    new Setting(containerEl)
      .setName(uiText("主题强调色相（Hue）"))
      .setDesc(
        uiText("默认 243° 对应工作台紫 #4f46e5；当前值：{}°。", this.hostPlugin.settings.accentHue),
      )
      .addSlider((slider) =>
        slider
          .setLimits(0, 360, 1)
          .setValue(this.hostPlugin.settings.accentHue)
          .setDynamicTooltip()
          .onChange(async (val) => {
            await this.hostPlugin.updateSettings({
              ...this.hostPlugin.settings,
              accentHue: normalizeHue(val),
            });
          }),
      )
      .addExtraButton((btn) =>
        btn
          .setIcon("rotate-ccw")
          .setTooltip(uiText("恢复默认工作台紫 (243°)"))
          .onClick(async () => {
            await this.hostPlugin.updateSettings({
              ...this.hostPlugin.settings,
              accentHue: DEFAULT_SETTINGS.accentHue,
            });
            this.display();
          }),
      );

    new Setting(containerEl)
      .setName(uiText("招牌紫粉连线渐变点缀"))
      .setDesc(
        uiText("开启后在画布关系线、时间轴单列纵向脊线、置顶细顶边及三色时段条中复用 #6366f1 → #ec4899 渐变；关闭则退回单色极简。"),
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.hostPlugin.settings.signatureGradient)
          .onChange(async (value) => {
            await this.hostPlugin.updateSettings({
              ...this.hostPlugin.settings,
              signatureGradient: value,
            });
          }),
      );

    new Setting(containerEl)
      .setName(uiText("时间轴顶栏风格"))
      .setDesc(uiText("可在「纯色清爽顶栏」与「柔和紫粉雾光横幅」间切换。"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("clean", uiText("纯色清爽顶栏（默认）"))
          .addOption("banner", uiText("柔和可关闭雾光横幅"))
          .setValue(this.hostPlugin.settings.timelineHeaderStyle)
          .onChange(async (val) => {
            await this.hostPlugin.updateSettings({
              ...this.hostPlugin.settings,
              timelineHeaderStyle: val === "banner" ? "banner" : "clean",
            });
          }),
      );

    new Setting(containerEl)
      .setName(uiText("时间轴默认浏览布局"))
      .setDesc(uiText("打开「Youjula 时间轴」时的默认布局（视图右上角随时可一键切换）。"))
      .addDropdown((dropdown) =>
        dropdown
          .addOption("list", uiText("单列时间卷轴（默认）"))
          .addOption("masonry", uiText("双列瀑布流网格"))
          .setValue(this.hostPlugin.settings.timelineDefaultView)
          .onChange(async (val) => {
            await this.hostPlugin.updateSettings({
              ...this.hostPlugin.settings,
              timelineDefaultView: val === "masonry" ? "masonry" : "list",
            });
          }),
      );

    new Setting(containerEl).setName(uiText("AI 控制台与模型连接")).setHeading();

    new Setting(containerEl)
      .setName(uiText("AI 接口、预设与模型配置"))
      .setDesc(
        uiText("推理通道（Hermes Gateway / CLI / DeepSeek / OpenAI / Ollama / LM Studio 等）、模型下拉拉取与 隐私开关统一收口在工作台右侧「控制台 → 系统」标签页内管理，无需在此重复配置。"),
      );
  }
}
