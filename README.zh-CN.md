<div align="center">

<img src="extensions/obsidian-youjula-workbench/demo/icon.svg" width="54" height="54" alt="">

# Youjula Workbench

<a href="https://github.com/Youjula/youjula-workbench/releases/latest"><img alt="Obsidian 插件最新正式版" src="https://img.shields.io/github/v/release/Youjula/youjula-workbench?color=5550cf&amp;label=plugin"></a>
<a href="https://github.com/Youjula/youjula-workbench/releases/tag/desktop-v0.2.1"><img alt="Windows 独立桌面版" src="https://img.shields.io/badge/Windows_app-v0.2.1_%C2%B7_1.74_MB-0f6cbd?logo=windows&amp;logoColor=white"></a>
<a href="https://community.obsidian.md/plugins/youjula-workbench"><img alt="Obsidian 公布的插件累计下载量" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2FHEAD%2Fcommunity-plugin-stats.json&amp;query=%24%5B%27youjula-workbench%27%5D.downloads&amp;color=087f78&amp;label=downloads&amp;logo=obsidian&amp;logoColor=white"></a>
<a href="https://github.com/Youjula/youjula-workbench#start-of-content"><img alt="GitHub 星标数" src="https://img.shields.io/github/stars/Youjula/youjula-workbench?style=flat&amp;color=986515&amp;label=stars&amp;logo=github&amp;logoColor=white"></a>
<a href="https://github.com/Youjula/youjula-workbench/actions/workflows/ci.yml"><img alt="自动化检查" src="https://img.shields.io/github/actions/workflow/status/Youjula/youjula-workbench/ci.yml?branch=main&amp;label=checks"></a>
<a href="LICENSE"><img alt="开源协议" src="https://img.shields.io/github/license/Youjula/youjula-workbench?color=476781"></a>

**本地优先的无限画布工作台，把白板上的零散资料整理成带出处的 Markdown 文稿。**

同时提供 **3.85 MB 的 Windows 独立桌面版**与 **Obsidian 桌面插件版**，直接读写同一套本地 Markdown 笔记与附件；也可在浏览器免登录直接试用。

**[在线体验](https://youjula.github.io/youjula-workbench-demo/?lang=zh#lunar-podcast)**　·　[Windows 独立桌面版](https://github.com/Youjula/youjula-workbench/releases/tag/desktop-v0.2.1)　·　[安装 Obsidian 插件](https://community.obsidian.md/plugins/youjula-workbench)　·　[画板功能演示](https://youjula.github.io/youjula-workbench-demo/canvas.html)　·　[查看导出文稿](extensions/obsidian-youjula-workbench/docs/showcase/moon-mail.zh.md)　·　[English](README.md)

<a href="https://youjula.github.io/youjula-workbench-demo/?lang=zh#lunar-podcast">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="extensions/obsidian-youjula-workbench/docs/showcase/board-dark.png">
    <img width="100%" alt="《月球来信》桌面画板。把 NASA 月相资料和听众来信连到录制清单、剪辑台本与节目简介。点击进入在线体验。" src="extensions/obsidian-youjula-workbench/docs/showcase/board.png">
  </picture>
</a>

<sub>桌面画板实拍 · 点击画板即可在浏览器试用，无需登录或安装。</sub>

</div>

## 支持范围与同源架构

Youjula Workbench 采用「单一平台无关内核 + 薄宿主适配层」架构，三种运行形态共用同一套画布、时间轴与 Markdown 成稿逻辑：

| 运行形态 | 适用场景 | 运行环境与体积 |
| --- | --- | --- |
| **[Windows 独立桌面版](https://github.com/Youjula/youjula-workbench/releases/tag/desktop-v0.2.1)** | 无需安装 Obsidian，最大化无顶栏纯净全画布 + 可收起左侧本地目录树 | Windows 10/11 x64（Tauri v2 + Rust，安装包 `1.74 MB`，单文件 `3.86 MB`） |
| **[Obsidian 社区插件版](https://community.obsidian.md/plugins/youjula-workbench)** | 在现有 Obsidian 知识库内直接打开画板、时间轴与项目控台 | Obsidian 桌面版 `1.12.3+`（官方社区目录已上架） |
| **[浏览器在线体验版](https://youjula.github.io/youjula-workbench-demo/?lang=zh#lunar-podcast)** | 免安装直接体验 5 套场景画板、跨板检索引用与 Markdown 导出 | 现代桌面浏览器（页内临时内存沙盒） |

- **纯本地 Markdown 双向互通，零格式锁定。** 卡片正文与日常记录保存为普通 `.md` 文件与本地附件。Windows 独立桌面版既可以打开任意本地文件夹（画板状态存于 `.youjula/`），也可以**直接打开现有的 Obsidian 笔记库**（自动识别 `.obsidian/`），两边读写同一份笔记原件，可随时混用或迁出。
- **原生轻量外壳。** 独立桌面版基于 **Tauri v2 + Rust** 构建，直接调用 Windows 系统内置 WebView2 渲染层、Rust 异步文件 I/O、原生 Schannel TLS 网络层（内置内网地址 SSRF 拦截）及 Windows DPAPI 本机密钥加密，不捆绑百兆浏览器内核。
- **五层单向解耦内核。** 画布增量图缓存、GPU 点阵视口、时间轴模型、存储账本与网页摘要提取均不依赖特定宿主 API，详见[源码导览](extensions/obsidian-youjula-workbench/docs/ARCHITECTURE.md)。

## 从画布到文稿，保留每条资料的来路

> “周二放学的时候，月亮就挂在操场上。它白天也上班吗？”

打开《月球来信》，试着把小满的来信、NASA 的资料和录音清单编成一期节目。

1. **收集素材。** [打开链接卡模板](https://youjula.github.io/youjula-workbench-demo/?lang=zh&links=1#lunar-podcast)，选择「一个月亮，四种模样」，从卡片右侧圆点拖一条线连到来信。桌面端可直接粘贴网址，工作台会尝试提取标题、封面和正文。页面受限时可以手动补充。
2. **在画板上编排。** 双击便签写开场白，勾选「录一段放学铃声」。手里已有分节的 Markdown 大纲？粘贴后点「拆为 N 卡」，就能把每一段单独挪到相应资料旁。
3. **只导出这一段。** 选中要用的卡片，点「导出 Markdown」。桌面端按 `Ctrl + Shift + E`，工作台会根据分组、连线和位置编排内容，存入笔记库。网页版不选卡片时会下载整张画板。

下面摘自示例画板的[原始导出文稿](extensions/obsidian-youjula-workbench/docs/showcase/moon-mail.zh.md)。勾选任务再导出，第二行待办也会变成 `[x]`。

```markdown
### 录制前的清单

- [x] 选好听众来信
- [ ] 录一段放学铃声
- [ ] 准备台灯和橙子

[^1]: [月亮为什么会变形？](https://science.nasa.gov/moon/moon-phases/) (NASA Science)
```

## 选择示例画板

| 试试你的工作场景 | 可以动手做什么 |
| --- | --- |
| [播客创作者 · 月球来信](https://youjula.github.io/youjula-workbench-demo/?lang=zh#lunar-podcast) | 围绕听众的问题找资料，排出一期节目的剪辑台本。 |
| [产品经理 · 新功能上线](https://youjula.github.io/youjula-workbench-demo/?lang=zh#product-launch) | 从通勤读者的反馈中提炼验收标准，核对上线清单。 |
| [视觉设计师 · 海岸咖啡品牌](https://youjula.github.io/youjula-workbench-demo/?lang=zh#design-studio) | 对照字标、油墨试样和杯套设计，整理给印厂的交付说明。 |
| [研究生 · 城市夜间照明](https://youjula.github.io/youjula-workbench-demo/?lang=zh#research) | 把研究问题拆成观察指标，用模拟记录检验调查设计。 |
| [旅行者 · 京都三日行](https://youjula.github.io/youjula-workbench-demo/?lang=zh#travel) | 按街区规划路线，留一套下雨时的备选行程。 |

点顶部的 **切换示例** 即可换项目。中英文画板各自保留本页的编辑，**刷新、关闭或重置前请先导出**。网页版不访问你的笔记库，链接卡使用内置图文模板，其他网址在浏览器里按域名生成封面。

## 一份笔记，两张画板

在[《月球来信》](https://youjula.github.io/youjula-workbench-demo/?lang=zh#lunar-podcast)按 `Ctrl + F` 搜「月食」，就能找到另一张画板上的「月食和月相的区别」。按 `Enter` 跳到原卡，或按 **`Shift + Enter` 引用到当前画板**。补上一条录音提示，两张画板都会显示修改后的内容。

搜索范围是工作台里的卡片。需要对照库内的原文件时，直接嵌入 Markdown、SVG 或 HTML，文件修改后画板会跟着更新。macOS 上用 `⌘` 替代 `Ctrl`。

## 先记闪念，再决定放在哪个项目

在时间轴记下一句话、图片或网址。用月历热力图回到记录当天，按标签或状态筛选，切到画廊对照素材。确定用途后，从「待整理」把它拖到画板上。

![工作台时间轴的月历、状态筛选和图文画廊](extensions/obsidian-youjula-workbench/docs/showcase/timeline.png)

## 在同一张画板上推进项目

- **让主板只留下关键决定。** 把图片、音频、视频和 PDF 拖到便签旁，按列整理，用连线标明关系。把一组细节打包成子画板，主板上保留入口。
- **从任务追到交付。** 选「嵌入文件 → 新建项目控台」，左侧安排待办和优先级，右侧跟进步骤和指标。操作写回同一份 `*_项目态势.md`，也能在独立桌面版或 Obsidian 里直接编辑。
- **按需请 AI 参与。** 用星形按钮针对所选卡片提问，在控制台核对要发送的上下文。把满意的建议放回画板或转成待办。拆卡、引用和导出都可独立离线完成。

![项目控台的录制待办、优先级、步骤与进度](extensions/obsidian-youjula-workbench/docs/showcase/cockpit.png)

[图解桌面功能](extensions/obsidian-youjula-workbench/docs/GUIDE.zh-CN.md) · [切换画板与 Markdown 预览](https://youjula.github.io/youjula-workbench-demo/canvas.html)

**与 Obsidian 原生画布的关系**　Youjula Workbench 管理自己的多画板结构，卡片笔记以标准 `.md` 保存在工作目录或笔记库内，布局和连线单独存储，不会打开或改写 Obsidian 原生 `.canvas` 文件。

## 安装

### 方式一：Windows 独立桌面版（无需安装 Obsidian）

适用于 **Windows 10 / 11 x64**（使用系统内置 WebView2 运行时）。打开[独立桌面版发布页（`desktop-v0.2.1`）](https://github.com/Youjula/youjula-workbench/releases/tag/desktop-v0.2.1)：

- **向导安装包**：下载 `Youjula-Workbench-Setup-0.2.1-x64.exe`（约 `1.74 MB`，当前用户级安装，支持开始菜单快捷方式与标准卸载）。
- **免安装便携包**：下载 `Youjula-Workbench-Portable-0.2.1-x64.zip`，解压后直接双击 `Youjula Workbench.exe`（单文件约 `3.86 MB`）即可使用。

首次启动可新建本地工作区文件夹，或直接选择现有的 Obsidian 笔记库目录。左侧目录栏默认收起为左上角单个悬浮图标（`Ctrl + B` 展开/收起）；窗口化时顶部提供 `30px` 同色极简拖拽带，最大化后自动收起为全屏无顶栏（鼠标移至屏幕顶边即可呼出最小化、还原与关闭按钮）。

### 方式二：Obsidian 桌面插件

需要 **Obsidian 桌面版 1.12.3 或更高版本**。打开[社区插件目录](https://community.obsidian.md/plugins/youjula-workbench)，或在 **设置 → 第三方插件 → 浏览** 中搜索 **Youjula Workbench**，安装并启用。从左侧功能区进入工作台，直接在空白画板上开始，或点「打开示例画板」。

<details>
<summary>插件手动安装与升级</summary>

先[备份笔记库和插件数据](extensions/obsidian-youjula-workbench/docs/INSTALL-AND-RELEASE.md)。从 [GitHub 最新插件正式版](https://github.com/Youjula/youjula-workbench/releases/latest) 下载同一版本的 `main.js`、`manifest.json` 和 `styles.css`，直接放入库内的 `.obsidian/plugins/youjula-workbench/`。无需下载源码压缩包。升级时先停用插件，只覆盖这三个文件，再重新启用。

</details>

界面语言在独立桌面版设置、画布顶部 **画布设置** 和 Obsidian 插件设置中均可切换简体中文或 English，切换语言不会改动笔记和文件名。

如果你曾在 1.2.1 或更早版本为「打开 Youjula 工作台」设置快捷键，升级到 1.2.2 及更高版本后请在「设置 → 快捷键」重新绑定。笔记和画板不受影响。

## 数据、联网与外部工具

工作台免费开源，无广告和遥测。建画板、编辑笔记、整理 Markdown 都可离线使用，无需账号。

- **本地数据与密钥存储。** 笔记与附件默认位于工作区或库内的 `Youjula Workbench/`，布局、设置和对话保存在 `.youjula/plugins/youjula-workbench/`（独立模式）或 `.obsidian/plugins/youjula-workbench/`（Obsidian 库模式）。API 密钥在独立桌面版中通过 Windows DPAPI 加密存于本机用户目录，在 Obsidian 中优先存入宿主密钥存储；宿主密钥存储不可用时，`data.json` 可能含有未迁移密钥，备份与分享前请注意检查。
- **文件搜索。** 打开「嵌入文件」时，工作台会列出当前工作区内的文件路径，方便跨目录查找。时间轴和收件箱刷新时只查询对应目录及已跟踪的笔记。
- **剪贴板。** 复制卡片、消息、图片或导出 Markdown 时，工作台可能写入系统剪贴板。粘贴时只使用系统随粘贴事件提供的数据，不在后台监视剪贴板。
- **数据编码。** 部分附件、发送给 AI 的图片及已配置代理的身份验证会用到 Base64 编码。Base64 不提供加密保护。
- **库外文件。** 选择、拖入或粘贴外部文件时，工作台会读取该文件以导入附件或封面。独立的备份功能只在你执行时读写指定目录。
- **网页预览。** 添加或刷新链接时，工作台可能访问目标网站、重定向地址和图片服务器，获取标题、封面或正文。部分链接还会调用对应平台的 API 或 oEmbed 服务，包括 YouTube、Vimeo、Spotify、SoundCloud、X、TikTok、哔哩哔哩、抖音和小红书。抖音预览在 Obsidian 宿主中可能在独立的隐藏窗口中加载页面。
- **可选 AI。** 生成文稿或讨论时，你配置的服务可能收到提示词、所选笔记、关联内容、文件摘录或图片。可选服务包括 DeepSeek、OpenAI、OpenRouter、Ollama、LM Studio、Hermes Gateway 和自定义接口。启用 Gemini 快筛会将候选文本发送给 Google。第三方服务可能要求账号、密钥或付费。请在发送前核对内容，复制给外部工具的材料也可能包含本机路径。
- **可选 Hermes CLI。** 选择此模式后，工作台会检查并运行你在本机安装的可执行文件，通过标准输入传递文本。该程序以你的用户权限运行，并可能访问你在 Hermes 中配置的服务。

[安全报告说明](SECURITY.md)

## 从源码构建

使用 Node.js 24。构建 Obsidian 插件与浏览器体验版：

```sh
cd extensions/obsidian-youjula-workbench
npm ci --ignore-scripts
npm run build
```

将 `dist/` 中的三个插件文件安装到测试库；已安装 Chrome 时，可执行 `npm run build:demo` 和 `npm run verify:demo` 验证浏览器版。

在 Windows 上构建 Tauri v2 独立桌面版（需安装 Rust `1.77.2+`、MSVC 构建工具与 NSIS）：

```sh
cd desktop
npm run typecheck && npm test
npm run pack:win
```

打包产物输出至 `desktop/dist/release/`。

[参与贡献](CONTRIBUTING.md) · [源码导览](extensions/obsidian-youjula-workbench/docs/ARCHITECTURE.md) · [安全报告](SECURITY.md) · [第三方声明](extensions/obsidian-youjula-workbench/THIRD_PARTY_NOTICES.txt)

[报告问题或建议新功能](https://github.com/Youjula/youjula-workbench/issues/new/choose)

## 许可

原创项目代码采用 [MIT 许可证](LICENSE)，允许商用、修改和再分发。分发软件或其实质部分时请保留版权和许可声明。第三方依赖沿用各自的许可证。
