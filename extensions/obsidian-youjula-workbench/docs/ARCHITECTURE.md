# Where the code lives · 源码导览

[Overview](../../../README.md) · [中文介绍](../../../README.zh-CN.md) · [Contributing](../../../CONTRIBUTING.md)

Two entry points share the canvas. Start with the behavior you want to change.

| Task · 任务 | Start here · 入口 | Run a focused test · 对应测试 |
| --- | --- | --- |
| Open a board in Obsidian · 桌面启动 | [Plugin lifecycle](../src/main.ts) → [Workbench view](../src/app/workbench-view.ts) | [Host contracts](../tests/contracts-and-hygiene.test.mjs) |
| Try a link card offline · 网页链接卡 | [Browser shell](../demo/main.tsx) → [Templates](../demo/link-previews.ts) | [Link cards](../tests/demo-links.test.mjs) |
| Fetch a page on desktop · 桌面网页预览 | [Preview service](../src/modules/link-preview/index.ts) → [Host fetcher](../src/app/obsidian-http-fetcher.ts) | [Previews](../tests/link-preview.test.mjs) |
| Select cards and draft · 从选区成稿 | [Export action](../src/modules/canvas/artifact-convergence-action.ts) | [Draft order and sources](../tests/p1-convergence-and-readable.test.mjs) |
| Translate a label · 翻译界面 | [Language preference](../src/shared/language.ts) → [Messages](../src/shared/messages.ts) | [UI language](../tests/ui-language.test.mjs) |
| Persist notes and attachments · 读写笔记和附件 | [Vault module](../src/modules/vault/index.ts) → [Obsidian adapter](../src/app/vault-port.ts) | [Store](../tests/vault-store.test.mjs) |

Run `node --test tests/demo-links.test.mjs` from the plugin directory to start. No browser or vault is required for that test.

## Dependency boundaries · 依赖边界

- [main](../src/main.ts) wires Obsidian’s lifecycle to the [app](../src/app/) adapters. Only those two layers import the Obsidian API.
- [modules](../src/modules/) owns canvas, timeline, discussion, vault and preview behavior. Keep cross-module imports on the declared entry points. Reuse the [core](../src/core/) domain and [shared](../src/shared/) types for platform-independent logic.
- [demo](../demo/) substitutes a temporary workspace. The [browser build](../scripts/build-demo.mjs) excludes desktop transports and validates its module list. Changing a template should never require a server or API key.
- [Desktop build](../scripts/build.mjs) checks the bundled dependencies against [third-party notices](../THIRD_PARTY_NOTICES.txt). After a deliberate dependency change, inspect the licenses, run `npm run notices:update` and review the diff.

在插件目录运行 `node --test tests/demo-links.test.mjs` 可验证网页卡片逻辑。桌面版由入口和宿主适配层连接 Obsidian，功能模块通过公开入口复用画布和数据模型。网页版只使用临时工作区，禁止引入桌面传输能力。改动依赖后请核对许可并检查生成的声明差异。

Run `npm run check-arch` after `npm run build` to check import boundaries, styling rules and the bundle size. See [design conventions](../DESIGN.md) and the [installation and recovery guide](INSTALL-AND-RELEASE.md) for details.
