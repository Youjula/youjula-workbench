<div align="center">

<img src="extensions/obsidian-youjula-workbench/demo/icon.svg" width="54" height="54" alt="">

# Youjula Workbench

<a href="https://github.com/Youjula/youjula-workbench/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/Youjula/youjula-workbench?color=5550cf&amp;label=release"></a> <a href="https://github.com/Youjula/youjula-workbench/actions/workflows/ci.yml"><img alt="Workbench checks" src="https://github.com/Youjula/youjula-workbench/actions/workflows/ci.yml/badge.svg?branch=main"></a> <a href="LICENSE"><img alt="MIT licensed" src="https://img.shields.io/badge/license-MIT-476781"></a>

**Turn scattered notes, links and files into a Markdown draft with sources.**

A visual workspace for Obsidian desktop. Your notes stay in your vault. AI is optional.

**[Try the live demo](https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast)**　·　[See the exported draft](extensions/obsidian-youjula-workbench/docs/showcase/moon-mail.en.md)　·　[Download](https://github.com/Youjula/youjula-workbench/releases/latest)　·　[Install](#install)　·　[简体中文](README.zh-CN.md)

<a href="https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="extensions/obsidian-youjula-workbench/docs/showcase/board-en-dark.png">
    <img width="100%" alt="Moon Mail in Obsidian. A NASA source and a listener’s question lead to a recording checklist, editing script and episode notes. Click to try the board." src="extensions/obsidian-youjula-workbench/docs/showcase/board-en.png">
  </picture>
</a>

<sub>Moon Mail in Obsidian desktop · Click the board to try it in your browser. No sign-in required.</sub>

</div>

## From a listener’s question to an episode

> “I saw the Moon over the playground after school. Does it work days too?”

1. [Open the link cards](https://youjula.github.io/youjula-workbench-demo/?lang=en&links=1#lunar-podcast) and choose **One Moon, four phases**. Drag from the dot on the card’s right edge to Xiaoman’s letter.
2. Check **Record the school bell**. Double-click a note and write your opening line.
3. Click a blank spot, then **Export Markdown**. The whole board becomes a draft with headings, a recording checklist and source links. Select a few cards first to export just those.

[Read the original export](extensions/obsidian-youjula-workbench/docs/showcase/moon-mail.en.md) · [Explore the desktop features](extensions/obsidian-youjula-workbench/docs/GUIDE.en.md)

## Choose a board

| Try a project | What you can do with it |
| --- | --- |
| [Podcast · Moon Mail](https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast) | Take a listener’s question from research to a timed editing script. |
| [Product · Offline Reading](https://youjula.github.io/youjula-workbench-demo/?lang=en#product-launch) | Connect commuter feedback to acceptance criteria and a rollout checklist. |
| [Design · Coast Coffee](https://youjula.github.io/youjula-workbench-demo/?lang=en#design-studio) | Compare lettering, print tests and cup sleeves before sending a brief to the printer. |
| [Research · City Lights at Night](https://youjula.github.io/youjula-workbench-demo/?lang=en#research) | Turn a research question into a field study with simulated observations. |
| [Travel · Three Days in Kyoto](https://youjula.github.io/youjula-workbench-demo/?lang=en#travel) | Group stops by neighborhood and plan a rainy-day alternative. |

Use **Examples** to change projects. English and Chinese boards keep separate edits for the life of the page. **Export before reloading, closing or resetting.** The demo runs in your browser without access to your vault. It uses illustrated templates and locally generated covers for links.

## What you get on desktop

- **Find a thought again.** Capture it on the timeline, filter by date or tag, then drag it onto a board alongside a PDF or a web page.
- **Reuse the same note.** Search across boards with `Ctrl + F`. Press `Shift + Enter` to reference a result here. Editing the note updates both places.
- **Track the work.** A project dashboard reads and writes a Markdown file. Edit tasks on the board or open that file in Obsidian.
- **Write with context.** Select cards and press `Ctrl + Shift + E` to draft from their positions, groups and connections. This works without AI. Use `⌘` on macOS.

## Install

Requires **Obsidian desktop 1.12.3+**. You can [try the public demo](https://youjula.github.io/youjula-workbench-demo/?lang=en) without installing anything.

1. Download the plugin ZIP from [Releases](https://github.com/Youjula/youjula-workbench/releases/latest). Back up your vault before upgrading.
2. Extract `youjula-workbench/` into your vault’s `.obsidian/plugins/`. To upgrade, disable the plugin and replace only `main.js`, `styles.css` and `manifest.json`.
3. Enable **Youjula Workbench** under **Settings → Community plugins**. Open the workbench from the ribbon. Start on a blank board or choose **Explore examples**.

The interface follows Obsidian by default. Choose English or 简体中文 in **Canvas settings** or plugin settings. Changing the language leaves your notes and filenames untouched.

If you assigned a hotkey to **Open Youjula Workbench** in 1.2.1 or earlier, reassign it in **Settings → Hotkeys** after updating to 1.2.2. The command ID changed. Your notes and boards are unaffected.

## Privacy, network access and external tools

Workbench is free. Creating boards, editing notes and drafting Markdown work offline without an account. The plugin has no ads or telemetry.

- **Local data.** Notes and attachments live under `Youjula Workbench/` by default. Layouts, settings and conversations live in the plugin folder. Back up both. Keep `data.json` private because it may contain keys if Obsidian’s secret storage is unavailable.
- **Files outside your vault.** When you select, drop or paste an external file, Workbench reads it to import an attachment or cover. The separate backup commands read or write the directories you specify when you run them.
- **Link previews.** Adding or refreshing a web link can contact its website, redirects and image hosts to retrieve a title, cover or readable text. For supported links, Workbench may use the site’s own API or oEmbed endpoint (YouTube, Vimeo, Spotify, SoundCloud, X, TikTok, Bilibili, Douyin or Xiaohongshu/RedNote). Douyin previews may load the page in an isolated, hidden browser window.
- **Optional AI.** The provider you configure can receive prompts, selected notes, linked content, document excerpts or images for drafting and discussion. Options include DeepSeek, OpenAI, OpenRouter, Ollama, LM Studio, Hermes Gateway and custom endpoints. The optional Gemini screening feature sends candidate text to Google. Providers may require an account, API key or payment. Review the context before sending. Briefs copied for external tools can include local paths.
- **Optional Hermes CLI.** Selecting this mode lets Workbench check and run a separately installed executable outside the vault. It passes text through standard input. The tool runs with your user permissions and may contact services configured in Hermes.

[Security and reporting](SECURITY.md)

## Build and contribute

Use Node.js 24. From the repository root, run

```sh
cd extensions/obsidian-youjula-workbench
npm ci --ignore-scripts
npm run build
```

Install the three files from `dist/` in a test vault. To explore the browser version, run `npm run build:demo` and `npm run verify:demo` with Chrome installed.

[First contribution](CONTRIBUTING.md) · [Code map](extensions/obsidian-youjula-workbench/docs/ARCHITECTURE.md) · [Security](SECURITY.md) · [Third-party notices](extensions/obsidian-youjula-workbench/THIRD_PARTY_NOTICES.txt)

[Report a bug or request a feature](https://github.com/Youjula/youjula-workbench/issues/new/choose)

## License

[MIT](LICENSE) for original project code. You may use it commercially, modify it and distribute it with the copyright and permission notices intact. Bundled dependencies keep their own licenses.
