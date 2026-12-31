# Security policy · 安全报告

## Report a vulnerability privately

Please keep suspected vulnerabilities out of public issues, pull requests and screenshots. Use [**Security → Report a vulnerability**](https://github.com/Youjula/youjula-workbench/security/advisories/new) on the affected GitHub repository when that option is available. If it is unavailable, [request a private contact from the maintainer](https://github.com/Youjula/youjula-workbench-demo/issues/new?title=Private%20security%20contact%20request&body=Please%20provide%20a%20private%20reporting%20channel.). The contact request is public. Leave the prefilled message as-is and wait for a private channel before sharing details.

In private, include the release or commit, platform, whether the problem affects the plugin or browser demo, impact, and the shortest reproduction using a disposable vault with invented notes. Never send a vault, `data.json`, a provider key, a live session or an unredacted diagnostic archive.

We focus on the latest stable desktop release and the deployed browser demo. Report older affected versions if known. Do not test against someone else’s vault, provider or service.

## Data boundaries

- Desktop notes and attachments live in your vault. The plugin folder also contains settings, layouts and conversations. Keep backups of both private. If Obsidian’s secret storage fails, keys may be present in `data.json`.
- Desktop web previews can contact the target site. Optional AI actions can send the selected material to the provider you configure. Check attachments, linked notes and local paths before sending or pasting a brief into another tool.
- The demo uses a temporary in-page workspace. It does not access the vault, fetch pasted URLs or call AI providers. Following an outbound link visits that website. Use sample content and export before refreshing.

## 如何报告安全问题

请勿在公开议题、PR 或截图中披露漏洞。优先使用 [**Security → Report a vulnerability**](https://github.com/Youjula/youjula-workbench/security/advisories/new)。若没有该按钮，请[仅申请私密联系渠道](https://github.com/Youjula/youjula-workbench-demo/issues/new?title=Private%20security%20contact%20request&body=Please%20provide%20a%20private%20reporting%20channel.)。申请本身是公开的，请保留预填文字，等维护者提供私密渠道后再发送详情。

请在私密渠道注明版本、平台、影响范围及用临时库和虚构内容复现的最少步骤。请勿发送个人笔记库、配置文件、密钥、真实会话或未脱敏日志。维护重点是最新稳定插件和当前在线体验版。

桌面插件的数据保存在库和插件目录，备份也要妥善保管。预览网页会访问目标网站，可选的 AI 功能可能发送所选资料。在线体验不连接笔记库，不抓取网址或调用 AI，点击外部链接会访问相应网站。
