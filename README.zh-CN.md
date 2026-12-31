<div align="center">

<img src="extensions/obsidian-youjula-workbench/demo/icon.svg" width="54" height="54" alt="">

# Youjula Workbench

<a href="https://github.com/Youjula/youjula-workbench/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/Youjula/youjula-workbench?color=5550cf&amp;label=release"></a> <a href="https://github.com/Youjula/youjula-workbench/actions/workflows/ci.yml"><img alt="Workbench checks" src="https://github.com/Youjula/youjula-workbench/actions/workflows/ci.yml/badge.svg?branch=main"></a> <a href="LICENSE"><img alt="MIT licensed" src="https://img.shields.io/badge/license-MIT-476781"></a>

**把零散的笔记、网页和文件，整理成一篇带来源的 Markdown 文稿。**

在 Obsidian 桌面版里，用时间轴记录灵感，用画板串联资料，用项目控台跟进任务。

**[在线体验](https://youjula.github.io/youjula-workbench-demo/?lang=zh#lunar-podcast)**　·　[看导出的文稿](extensions/obsidian-youjula-workbench/docs/showcase/moon-mail.zh.md)　·　[下载插件](https://github.com/Youjula/youjula-workbench/releases/latest)　·　[安装](#安装)　·　[English](README.md)

<a href="https://youjula.github.io/youjula-workbench-demo/?lang=zh#lunar-podcast">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="extensions/obsidian-youjula-workbench/docs/showcase/board-dark.png">
    <img width="100%" alt="《月球来信》桌面画板。把 NASA 月相资料和听众来信连到录制清单、剪辑台本与节目简介。点击进入在线体验。" src="extensions/obsidian-youjula-workbench/docs/showcase/board.png">
  </picture>
</a>

<sub>上图为 Obsidian 桌面实拍 · 点击画板即可在浏览器试用，无需登录或安装。</sub>

</div>

## 从一封听众来信到一期播客

> “周二放学的时候，月亮就挂在操场上。它白天也上班吗？”

1. [打开链接卡模板](https://youjula.github.io/youjula-workbench-demo/?lang=zh&links=1#lunar-podcast)，选择 **一个月亮，四种模样**。从卡片右侧圆点拖一条线，连到小满的来信。
2. 勾选 **录一段放学铃声**，双击便签，写一句你自己的开场白。
3. 点击画板空白处，再点 **导出 Markdown**。打开下载的文稿，查看节目分段、勾选过的待办和文末的参考来源。只想导出一部分时，先选中几张卡片。

[查看原始导出文稿](extensions/obsidian-youjula-workbench/docs/showcase/moon-mail.zh.md) · [图解桌面功能](extensions/obsidian-youjula-workbench/docs/GUIDE.zh-CN.md)

## 选择示例画板

| 试试你的工作场景 | 可以动手做什么 |
| --- | --- |
| [播客创作者 · 月球来信](https://youjula.github.io/youjula-workbench-demo/?lang=zh#lunar-podcast) | 围绕听众的问题找资料，排出一期节目的剪辑台本。 |
| [产品经理 · 新功能上线](https://youjula.github.io/youjula-workbench-demo/?lang=zh#product-launch) | 从通勤读者的反馈中提炼验收标准，核对上线清单。 |
| [视觉设计师 · 海岸咖啡品牌](https://youjula.github.io/youjula-workbench-demo/?lang=zh#design-studio) | 对照字标、油墨试样和杯套设计，整理给印厂的交付说明。 |
| [研究生 · 城市夜间照明](https://youjula.github.io/youjula-workbench-demo/?lang=zh#research) | 把研究问题拆成观察指标，用模拟记录检验调查设计。 |
| [旅行者 · 京都三日行](https://youjula.github.io/youjula-workbench-demo/?lang=zh#travel) | 按街区规划路线，留一套下雨时的备选行程。 |

点顶部的 **切换示例** 即可换项目。中英文画板各自保留本页的编辑，**刷新、关闭或重置前请先导出**。网页版不访问你的笔记库，链接卡使用内置图文模板，其他网址在浏览器里按域名生成封面。

## 桌面插件还能做什么

- **找回灵感。** 在时间轴记录闪念，按日期或标签筛选，拖上画板与网页、PDF 和图片对照阅读。
- **让两张画板共用一份笔记。** 按 `Ctrl + F` 跨画板搜索，按 `Shift + Enter` 引用到当前板，修改内容后两处同步更新。
- **跟进项目。** 在项目控台安排待办、步骤和进度，也可以直接用 Obsidian 编辑背后的 Markdown 文件。
- **把卡片整理成初稿。** 选中卡片，按 `Ctrl + Shift + E`，按分组、连线和位置组织成带来源的文稿。全程无需 AI。macOS 用 `⌘` 替代 `Ctrl`。

## 安装

需要 **Obsidian 桌面版 1.12.3 或更高版本**。也可以先[在线体验](https://youjula.github.io/youjula-workbench-demo/?lang=zh)。

1. 在 [GitHub Releases](https://github.com/Youjula/youjula-workbench/releases/latest) 下载插件 ZIP。升级前请先[备份笔记库](extensions/obsidian-youjula-workbench/docs/INSTALL-AND-RELEASE.md)。
2. 将解压后的 `youjula-workbench/` 文件夹放入库内的 `.obsidian/plugins/`。升级时关闭插件，只覆盖 `main.js`、`styles.css` 和 `manifest.json`。
3. 在 **设置 → 第三方插件** 启用 **Youjula Workbench**。从左侧功能区打开工作台，直接在空白画板上开始，或点 **打开示例画板**。

界面默认跟随 Obsidian。画板顶部中央的 **画布设置** 和插件设置共用同一项语言偏好，切换语言不会改动笔记和文件名。

<details>
<summary><strong>哪些数据保存在本地？何时会联网？</strong></summary>

笔记与附件默认在库内的 `Youjula Workbench/` 目录，停用插件后仍可阅读。布局、设置和对话在插件目录中，备份时请一并保留。Obsidian 密钥存储不可用时，`data.json` 中可能含有密钥，请勿分享。

桌面版预览链接会访问目标网站。使用可选的 AI 功能时，请在发送前检查选中的笔记、文件摘录和图片。复制给外部 AI 的材料也可能包含本机路径。[查看安全说明](SECURITY.md)

</details>

## 从源码构建

使用 Node.js 24，在仓库根目录运行

```sh
cd extensions/obsidian-youjula-workbench
npm ci --ignore-scripts
npm run build
```

将 `dist/` 中的三个插件文件安装到测试库。已安装 Chrome 时，还可执行 `npm run build:demo` 和 `npm run verify:demo` 验证浏览器版。

[参与贡献](CONTRIBUTING.md) · [源码导览](extensions/obsidian-youjula-workbench/docs/ARCHITECTURE.md) · [安全报告](SECURITY.md) · [第三方声明](extensions/obsidian-youjula-workbench/THIRD_PARTY_NOTICES.txt)

[报告问题或建议新功能](https://github.com/Youjula/youjula-workbench/issues/new/choose)

## 许可

原创项目代码采用 [MIT 许可证](LICENSE)，允许商用、修改和再分发。分发软件或其实质部分时请保留版权和许可声明。第三方依赖沿用各自的许可证。
