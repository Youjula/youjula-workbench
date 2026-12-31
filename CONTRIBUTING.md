# Contributing to Youjula Workbench · 参与贡献

[English guide](README.md) · [中文介绍](README.zh-CN.md) · [Security policy / 安全报告](SECURITY.md) · [Community guidelines / 社区行为准则](.github/CODE_OF_CONDUCT.md)

English and Chinese are both welcome. A short reproduction using a sample board, a clearer translation or a focused regression test all help.

欢迎用中文或英文交流。可以从复现一个问题、改进一处翻译或补一个回归测试开始。

## Reproduce a problem · 复现问题

Try [Moon Mail](https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast) or [《月球来信》](https://youjula.github.io/youjula-workbench-demo/?lang=zh#lunar-podcast). Name the board, describe the smallest sequence of actions and give the expected and actual results. The browser demo resets on reload, builds link previews locally and has no access to your vault or AI provider. For desktop-only behavior, use a disposable vault with invented content.

先用示例画板复现，写明画板名称、最少操作步骤、期望与实际结果。网页版刷新后清空编辑，只在本地生成链接卡，不访问笔记库或 AI 服务。涉及桌面功能时，请用独立空库和虚构的笔记测试。

**Keep private material out of issues and pull requests.** Remove personal notes, private URLs, file paths and API keys from examples and screenshots. Follow the [security policy](SECURITY.md) for suspected vulnerabilities.

**请勿上传个人笔记、私有网址、本机路径或密钥。** 截图也请脱敏，安全漏洞按[安全报告说明](SECURITY.md)处理。

## Run a first test · 本地快速验证

Use Node.js 24 and npm. From the repository root, install the locked dependencies and test link cards and language switching. These checks need no Obsidian installation, vault or API key.

使用 Node.js 24 和 npm，从仓库根目录执行以下命令。链接卡和语言测试无需安装 Obsidian、准备笔记库或配置密钥。

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
cd extensions/obsidian-youjula-workbench
node --test tests/demo-links.test.mjs tests/ui-language.test.mjs
```

The root build reproduces the release files `main.js` and `styles.css` for the community directory. It uses the same desktop build and license checks as the extension. Script rendering and script preloads are disabled in the desktop React DOM renderer. When upgrading React DOM, review the renderer source and run `tests/desktop-renderer.test.mjs`. Keep the workspace and standalone npm locks in sync.

根目录构建会把桌面插件的 `main.js` 和 `styles.css` 输出到仓库根目录，便于社区目录复现。升级 React DOM 时请重新核对桌面端禁用脚本渲染和预加载的构建规则，并同步工作区与子目录的依赖锁。

Run the remaining commands from this same directory. For a demo change, build the web app and run its browser checks with Chrome or Playwright Chromium installed. Leave `YJ_DEMO_URL` unset to run locally. The script starts and stops a loopback server and saves screenshots under `.local/demo-evidence/local/`.

后续命令都在这个目录执行。改动网页版时，先安装 Chrome 或 Playwright Chromium，保持 `YJ_DEMO_URL` 未设置。验证脚本会自动启停本地服务并保存测试截图。

```sh
npm run build:demo
npm run verify:demo
```

## Find the right files · 定位代码

| Area · 功能 | Start here · 入口 |
| --- | --- |
| Browser demo and sample links · 体验版与示例链接 | [demo/](extensions/obsidian-youjula-workbench/demo/) |
| Interface language · 界面文案 | [src/shared/messages.ts](extensions/obsidian-youjula-workbench/src/shared/messages.ts) and `messages-*.ts` |
| Canvas, timeline, AI, vault and link previews · 画布、时间轴、AI、存储与链接预览 | [src/modules/](extensions/obsidian-youjula-workbench/src/modules/) |
| Obsidian integration · 宿主集成 | [src/app/](extensions/obsidian-youjula-workbench/src/app/) |
| UI and styling · 界面与样式 | [DESIGN.md](extensions/obsidian-youjula-workbench/DESIGN.md) |
| Regression tests · 回归测试 | [tests/](extensions/obsidian-youjula-workbench/tests/) |

Keep imports within the [module boundaries](extensions/obsidian-youjula-workbench/AGENTS.md). For shared canvas engine changes, check [UPSTREAM.md](extensions/obsidian-youjula-workbench/src/core/UPSTREAM.md) and [PATCHES.md](extensions/obsidian-youjula-workbench/src/core/PATCHES.md) first.

改动模块时遵守依赖方向和公共入口。改动画布引擎前，先核对上游文件映射与补丁记录。

## Before a pull request · 提交前检查

Keep each change focused. For a bug fix, add a test that fails before the fix where practical. Run the full checks once before submitting code.

一次聚焦一个问题。修复缺陷时尽量补上能复现原问题的测试。提交代码前完整运行一次以下检查。

```sh
npm run typecheck && npm test && npm run build && npm run check-arch && npm run release-pack
```

Summarize what changed, how you verified it and what remains untested. For UI changes, include both languages in your checks. For storage changes, explain what happens to existing notes and attachments. Only run desktop automation in an isolated Obsidian profile and test vault. Leave `.local/`, `dist/`, `node_modules/` and vault data out of commits.

说明改动、验证方式与未测范围。界面改动检查中英文，存储改动说明对已有笔记和附件的影响。桌面自动化只使用隔离的 Obsidian 配置和测试库。不要提交运行数据、构建产物或依赖目录。

## Licensing · 授权

Submit only work you can contribute under the [MIT license](LICENSE). Identify third-party sources and keep their notices. After changing dependencies, review the license texts and run `npm run notices:update` in the plugin directory.

请只提交有权按 [MIT 许可证](LICENSE) 贡献的内容。注明第三方来源，保留各自的许可声明。变更依赖后，在插件目录运行 `npm run notices:update` 并核对清单差异。
