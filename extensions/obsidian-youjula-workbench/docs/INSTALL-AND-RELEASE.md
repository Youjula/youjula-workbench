# Youjula Workbench Obsidian 插件 · 安装、升级、回滚与双轨使用说明

> **适用版本**：Obsidian 插件 `v1.2.7`（桌面端 Obsidian `>= 1.12.3`） · Windows 独立桌面版 [`desktop-v0.2.0`](https://github.com/Youjula/youjula-workbench/releases/tag/desktop-v0.2.0)
> **发布产物目录**：插件可从 [GitHub Releases](https://github.com/Youjula/youjula-workbench/releases/tag/1.2.7) 直接下载，或本地运行 `npm run release-pack` 生成于 `extensions/obsidian-youjula-workbench/dist/release/youjula-workbench-v1.2.7/`；独立桌面版由 [desktop.yml](../../../.github/workflows/desktop.yml) 按 `desktop-v*` 独立标签构建并设为非 `Latest`，保持 Obsidian 插件 `Latest` 严格为三文件发布。

---

## 1. 发布文件与本地校验清单

Obsidian 从 GitHub Release 的 **Assets** 安装 `main.js`、`manifest.json` 和 `styles.css`。手动安装也只需同一版本的这三个文件。GitHub 自动提供的 **Source code** 压缩包用于查看源码。已发布的 [v1.2.5 安装包](https://github.com/Youjula/youjula-workbench/releases/download/1.2.5/youjula-workbench-v1.2.5.zip) 和校验清单仍可下载。

本地执行 `npm run release-pack` 生成的目录如下。

```text
dist/release/youjula-workbench-v1.2.6/
  youjula-workbench/
    main.js               # 打包后的插件逻辑
    styles.css            # 作用域样式表（.youjula-* / .yj-*）
    manifest.json         # Obsidian 插件元数据（id: youjula-workbench, version: 1.2.6）
  SHA256SUMS.txt          # 三文件 SHA-256 校验值
  release-manifest.json   # 版本、Git 提交与 发布包扫描摘要
```

---

## 2. 安装前必做：冷备与状态落盘前提

1. **先关闭运行中的 Obsidian**（如果只需热关闭工作台，也请至少先关掉工作台标签页并等待 `1` 秒以上，确保画布防抖写入 `.obsidian/plugins/youjula-workbench/state.json` 与 `view-state.json` 全部落盘）。
2. **两种冷备方式（任选其一）**：
   - **手动整目录冷备（零依赖）**：把目标库里的 `Youjula Workbench/` 与 `.obsidian/plugins/youjula-workbench/` 完整复制到库外备份文件夹。
   - **仓库内 CLI 带校验导出**（在 `extensions/obsidian-youjula-workbench/` 下运行，自动对 `data.json` 密钥与本机 CLI 路径脱敏并生成 `backup-manifest.json`）：
     ```powershell
     npm run backup:export -- --vault "<目标库路径>" --out "<库外备份目录>"
     npm run backup:verify -- --in "<库外备份目录>"
     ```
     > CLI 的导出、校验和恢复都会先检查路径。可在本机设置环境变量 `YJ_PROTECTED_VAULT` 指向主库绝对路径，或在插件源码目录下的 `.local/protected-vaults.json` 写入受保护路径的 JSON 字符串数组。两处配置同时生效，请勿提交。未配置时默认拒绝外部路径。只有已做外部冷备、核对读写目标并明确授权时，才为相应命令单独附加 `--allow-production-vault`。
3. **本机偏好**　网格、吸附、连线样式、上次打开的画板、待整理区的手动顺序和视图模式保存在当前 Obsidian 的 `localStorage` 中。换设备后需要重新设置这些偏好，笔记和画板布局仍在库中。
4. **AI 配置**　密钥优先保存到 Obsidian 的密钥存储。写入失败时，未保存的值可能保留在 `data.json`，手动备份请妥善保管。若当前供应商的密钥无法保存，插件会暂缓切换预设，直到存储恢复或你主动清空该密钥。CLI 默认导出时会清除密钥和引用，恢复后可能需要重新填写。

---

## 3. 安装、升级、回滚与卸载

### 首次安装

从 [Obsidian 社区插件目录](https://community.obsidian.md/plugins/youjula-workbench) 打开插件，或到 **设置 → 第三方插件 → 浏览** 搜索 **Youjula Workbench**。核对作者为 Youjula，安装并启用后即可从左侧功能区打开工作台。

需要手动安装时，按以下步骤操作。

1. 在目标库创建 `<Vault>/.obsidian/plugins/youjula-workbench/`，将三个文件直接放在里面。使用旧版安装包时，解压后确认没有多套一层同名目录。
2. 对照发布说明里的 SHA-256 校验值核对三个文件。旧版的校验值在同一发布页的 `SHA256SUMS.txt` 附件中。
3. 打开 Obsidian → **设置 → 第三方插件**，启用 **Youjula Workbench**（首次需点击信任插件），左侧功能区出现「打开 Youjula 工作台」与「打开 Youjula 时间轴」。
4. 新库首次打开工作台只创建空白的「我的画板」。点「新建便签」或粘贴内容即可开始。已有画板不会被重置，想另起一张空白画板时，点击顶部画板名 →「+ 新建画板」。

想先了解功能，可先看[画板与 Markdown 互动演示](https://youjula.github.io/youjula-workbench-demo/canvas.html)，或在浏览器[打开在线体验](https://youjula.github.io/youjula-workbench-demo/)。体验版数据仅在本页有效，请在刷新前导出需要保留的文稿。

桌面版可在空白画板或顶部画板菜单点击「打开示例画板」，从播客、产品、设计、研究和旅行中选择一个。选择后才会创建对应的独立画板、Markdown 笔记和本地封面。再选同一场景会回到原板，保留改名、编辑和视角。旧版「月球来信」保留原内容。可通过画板菜单删除示例，按提示选择是否保留笔记。

### 平滑升级

从 1.2.1 及更早版本升级后，如曾手动绑定「打开 Youjula 工作台」，请在「设置 → 快捷键」重新绑定。该命令的完整 ID 已改为 `youjula-workbench:open-workbench`。

1. 建议先按第 2 节完成一次冷备。
2. **仅覆盖** `<Vault>/.obsidian/plugins/youjula-workbench/` 下的 `main.js`、`styles.css`、`manifest.json`（**切勿删除**同目录下的 `data.json`、`state.json`、`view-state.json` 与 `discussions/`）。
3. 在 Obsidian 命令面板执行 **`Reload app without saving`（重新加载应用（不保存））**（勿使用不存在的 `Ctrl+R`），或在第三方插件设置里开关一次插件。

### 故障回滚（严格区分代码回滚与数据恢复）
- **仅插件程序异常（未出现数据损坏）**：关闭 Obsidian → 用上一版本的 `main.js`、`styles.css`、`manifest.json` 覆盖回去 → 重新打开 Obsidian。**严禁拿旧数据快照直接覆盖你在升级后新写过的笔记与画布！**
- **需要把整个工作台恢复到冷备状态**：先在全新空库或临时库通过 CLI 校验并还原：
  ```powershell
  npm run backup:restore -- --in "<备份目录>" --vault "<新空库路径>"
  ```
  `backup:restore` 默认保护目标库所有无关文件及外部追踪笔记，且发现既有受管状态冲突时会中止写入，确认覆盖时需显式附加 `--overwrite-managed`。

### 安全卸载
1. 在 **设置 → 第三方插件** 关闭并卸载 `Youjula Workbench`（或删除 `.obsidian/plugins/youjula-workbench/`）。
2. `<Vault>/Youjula Workbench/` 下的所有画板 Markdown 笔记、日常闪念、图片附件、PDF/表格/实时文件以及归档到其他目录的笔记**全部保持普通 Obsidian 原生格式，可继续正常打开、搜索与双链**。

---

## 4. 「Stable 主库 / Canary 测试库」双轨使用说明

| 轨道 | 目标路径 | 准入制品与更新方式 | 职责与隔离边界 |
|---|---|---|---|
| **Stable（主库）** | 用户真实主库（仓库外的个人 Obsidian Vault） | **只准安装带 Git Release Tag 的正式发布包**。安装前先冷备并核对三个文件的 SHA-256 | 存放不可替代个人资料。日常开发、构建与自动化测试**严禁自动触碰或写入** |
| **Canary（测试库）** | 仓库内隔离试用库 `.local/test-vault`（对应独立 `--user-data-dir=.local/host-profile`） | 开发自测时执行 `npm run sync-test`（仅覆盖三文件并校对 SHA-256，保留测试库 `data.json`/`state.json`/`discussions/`） | 供人工提前体验新版本与长会话验收；与主库彻底物理隔离，互不共享进程、配置与数据 |
| **自动化 E2E（临时库）** | `.local/e2e-stage5/` 或系统临时目录（独立 CDP 端口 `19226+`） | 由 `verify-*` 与 `verify-backup-restore.mjs` 自动创建并清理自身临时 PID | 每次改完跑全套实机回归时不干扰你正在打开的 Canary 测试库窗口 |

## 5. 在线体验版

[GitHub Pages 站点](https://youjula.github.io/youjula-workbench-demo/) 与桌面插件复用示例、卡片和画布。网页版在每一页内单独创建临时文件系统，不读取 Obsidian 目录，不接入桌面网络代理、AI 传输或命令行。关闭、刷新、重置前如果需要保留内容，请先导出 Markdown。

界面语言默认跟随浏览器。用 `?lang=zh` 或 `?lang=en` 指定语言，用 `&links=1` 直接打开链接卡模板，可以在最后附加 `#lunar-podcast` 等场景名。示例和卡片模板都在主仓库维护，无需手动修改公开仓库。模板网址以预置图文展示，其他网址只按域名绘制封面，不会发送到站外。点击原文链接才会访问外站。下载入口指向公开的桌面发行页。

在插件目录使用 Node.js 24。执行 `npm ci`、`npm run build:demo`、`node scripts/check-demo.mjs` 可构建并检查公开文件。执行 `npm run verify:demo` 会启动临时本机静态站点，用独立 Chromium 或 Chrome 实测。将站点 URL 放在 `npm run verify:demo --` 后可验证线上部署。

[开源仓库](https://github.com/Youjula/youjula-workbench) 提供源码、安装包与反馈入口。[体验站仓库](https://github.com/Youjula/youjula-workbench-demo) 只托管经过检查的静态文件。发布插件时使用与 manifest 完全一致的版本标签（例如 `1.2.6`），并单独上传 `main.js`、`manifest.json` 和 `styles.css`。

## 6. 维护者如何准备发行草稿

在公开仓库中，先确认版本号、提交和测试结果，再推送与 `manifest.json` 版本完全一致的新标签，不带 `v` 前缀。不要移动旧标签或替换已发布文件。

1. [Workbench checks](../../../.github/workflows/ci.yml) 从标签构建插件，核对根目录构建结果、本地打包结果及校验清单。普通分支、拉取请求和私有开发仓库不会生成发行草稿。
2. 通过检查后，工作流以同一批文件生成 GitHub 构建来源证明并创建草稿。草稿只附三个运行文件。校验值写入发布说明，MIT 许可及第三方声明随 `main.js` 分发。完整 ZIP 在本次 Actions 运行的 Artifacts 中保留到过期，下载需要登录 GitHub。
3. 发布前下载草稿附件，对照 SHA-256 检查文件，并在下载目录逐一执行以下命令。确认输出对应同一仓库、标签和提交，再补充中英文更新说明并手动发布。证明缺失或不匹配时暂停发布，检查工作流记录。

```sh
gh attestation verify main.js --repo Youjula/youjula-workbench
gh attestation verify manifest.json --repo Youjula/youjula-workbench
gh attestation verify styles.css --repo Youjula/youjula-workbench
```

发布后核对 [社区目录的评分页](https://community.obsidian.md/plugins/youjula-workbench#scorecard) 所列版本。只有新版本扫描完成后，才能确认提示是否变化。
