<div align="center">

<img src="extensions/obsidian-youjula-workbench/demo/icon.svg" width="54" height="54" alt="">

# Youjula Workbench

<a href="https://github.com/Youjula/youjula-workbench/releases/latest"><img alt="Latest Obsidian plugin release" src="https://img.shields.io/github/v/release/Youjula/youjula-workbench?color=5550cf&amp;label=plugin"></a>
<a href="https://github.com/Youjula/youjula-workbench/releases/tag/desktop-v0.2.1"><img alt="Standalone Windows desktop app" src="https://img.shields.io/badge/Windows_app-v0.2.1_%C2%B7_1.74_MB-0f6cbd?logo=windows&amp;logoColor=white"></a>
<a href="https://community.obsidian.md/plugins/youjula-workbench"><img alt="Total downloads in Obsidian’s published plugin statistics" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2FHEAD%2Fcommunity-plugin-stats.json&amp;query=%24%5B%27youjula-workbench%27%5D.downloads&amp;color=087f78&amp;label=downloads&amp;logo=obsidian&amp;logoColor=white"></a>
<a href="https://github.com/Youjula/youjula-workbench#start-of-content"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Youjula/youjula-workbench?style=flat&amp;color=986515&amp;label=stars&amp;logo=github&amp;logoColor=white"></a>
<a href="https://github.com/Youjula/youjula-workbench/actions/workflows/ci.yml"><img alt="Workbench checks" src="https://img.shields.io/github/actions/workflow/status/Youjula/youjula-workbench/ci.yml?branch=main&amp;label=checks"></a>
<a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/Youjula/youjula-workbench?color=476781"></a>

**A local-first infinite canvas that turns your research into a Markdown draft with sources.**

Run it as a **3.85 MB standalone Windows app** or an **Obsidian desktop plugin** over the exact same local Markdown files—or try it right in your browser. No AI required.

**[Try a board](https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast)**　·　[Windows app](https://github.com/Youjula/youjula-workbench/releases/tag/desktop-v0.2.1)　·　[Obsidian plugin](https://community.obsidian.md/plugins/youjula-workbench)　·　[Feature tour](https://youjula.github.io/youjula-workbench-demo/canvas-en.html)　·　[Read the draft](extensions/obsidian-youjula-workbench/docs/showcase/moon-mail.en.md)　·　[简体中文 · Obsidian 画布与高级画板](README.zh-CN.md)

<a href="https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="extensions/obsidian-youjula-workbench/docs/showcase/board-en-dark.png">
    <img width="100%" alt="Moon Mail on desktop. A NASA source and a listener’s question lead to a recording checklist, editing script and episode notes. Click to try the board." src="extensions/obsidian-youjula-workbench/docs/showcase/board-en.png">
  </picture>
</a>

<sub>Moon Mail on desktop · Click the board to try it in your browser. No sign-in required.</sub>

</div>

## Three ways to run, one local format

Youjula Workbench separates its canvas, timeline and Markdown drafting engine from the host shell so three entry points share one codebase:

| Edition | When to choose it | Platform & footprint |
| --- | --- | --- |
| **[Standalone Windows app](https://github.com/Youjula/youjula-workbench/releases/tag/desktop-v0.2.1)** | Work on a borderless full-window canvas with a collapsible local file tree—no Obsidian installation required | Windows 10/11 x64 (Tauri v2 + Rust; `1.74 MB` installer, `3.86 MB` single `.exe`) |
| **[Obsidian community plugin](https://community.obsidian.md/plugins/youjula-workbench)** | Use boards, the timeline and project dashboards directly inside your existing Obsidian vault | Obsidian desktop `1.12.3+` (published in the official directory) |
| **[Browser live demo](https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast)** | Explore five editable sample projects, cross-board references and Markdown export with zero setup | Modern desktop browsers (in-memory sandbox) |

- **Plain local Markdown with full vault interoperability.** Card notes and daily entries live as ordinary `.md` files and local attachments. The standalone Windows app can open any local folder (storing board state under `.youjula/`) or **open an existing Obsidian vault directly** (detecting `.obsidian/`), reading and writing the same underlying notes without lock-in.
- **Native Rust & Tauri v2 shell.** Instead of bundling a 100+ MB browser runtime, the standalone app uses Windows WebView2, asynchronous Rust filesystem I/O, Windows Schannel TLS with SSRF private-network blocking, and Windows DPAPI local secret encryption.
- **Host-agnostic five-layer core.** Incremental graph memoization, GPU-composited dot backgrounds, timeline indexing, undo ledgers and link extraction contain zero host-specific imports. See the [code map](extensions/obsidian-youjula-workbench/docs/ARCHITECTURE.md).

## From a board to a recording script

A listener asks, “I saw the Moon over the playground after school. Does it work days too?” Build a short episode around Xiaoman’s question, a NASA article and a recording checklist.

1. **Collect a source.** [Open the link cards](https://youjula.github.io/youjula-workbench-demo/?lang=en&links=1#lunar-podcast), choose **One Moon, four phases** and drag from the right edge of the card to the letter. On desktop, paste a URL to fetch its title, cover and readable text when available. You can fill in missing details by hand.
2. **Arrange the story.** Double-click a note to write your opening. Check **Record the school bell**. Already have an outline? Paste Markdown with section headings and split it into cards. Each section can sit beside its sources.
3. **Draft just what you select.** Select the cards you need and click **Export Markdown**. On desktop, `Ctrl + Shift + E` orders the draft using groups, connections and positions, then saves it in your workspace or vault. In the demo, clear the selection to download the entire board.

Here are excerpts from the [original export](extensions/obsidian-youjula-workbench/docs/showcase/moon-mail.en.md). Check the second task and export again to see its new status in the file.

```markdown
### Before we record

- [x] Pick a listener’s letter
- [ ] Record the school bell
- [ ] Bring a lamp and an orange

[^1]: [Why does the Moon change shape?](https://science.nasa.gov/moon/moon-phases/) (NASA Science)
```

## Choose a board

| Try a project | What you can do with it |
| --- | --- |
| [Podcast · Moon Mail](https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast) | Take a listener’s question from research to a timed editing script. |
| [Product · Offline Reading](https://youjula.github.io/youjula-workbench-demo/?lang=en#product-launch) | Connect commuter feedback to acceptance criteria and a rollout checklist. |
| [Design · Coast Coffee](https://youjula.github.io/youjula-workbench-demo/?lang=en#design-studio) | Compare lettering, print tests and cup sleeves before sending a brief to the printer. |
| [Research · City Lights at Night](https://youjula.github.io/youjula-workbench-demo/?lang=en#research) | Turn a research question into a field study with simulated observations. |
| [Travel · Three Days in Kyoto](https://youjula.github.io/youjula-workbench-demo/?lang=en#travel) | Group stops by neighborhood and plan a rainy-day alternative. |

Use **Examples** to change projects. English and Chinese boards keep separate edits for the life of the page. **Export before reloading, closing or resetting.** The demo runs in your browser without access to your local files. It uses illustrated templates and locally generated covers for links.

## One note, two boards

In [Moon Mail](https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast), press `Ctrl + F` and search for “eclipse”. A note about lunar eclipses and Moon phases lives on a different board. Press `Enter` to visit it or **`Shift + Enter` to reference it here**. Add a recording tip and both boards show the edit.

![Searching for “listener” on Coast Coffee finds two Moon Mail cards. Reference here and Go to are available for each result.](extensions/obsidian-youjula-workbench/docs/showcase/search-listener-en.png)

Search covers Workbench cards across boards. To keep a workspace or vault file in view, embed Markdown, SVG or HTML. The board follows edits to the original file. On macOS, use `⌘` in place of `Ctrl`.

## Capture first, organize later

Save a thought, image or URL on the timeline. Revisit a day on the calendar heatmap, filter by status or tag, and compare images in the gallery. When a project takes shape, drag an item from the inbox to a board.

![The timeline gallery puts a Moon phase source, a studio experiment and a future episode side by side.](extensions/obsidian-youjula-workbench/docs/showcase/timeline-en.png)

## Keep the project moving

- **Leave the main board readable.** Drop images, audio, videos and PDFs beside notes. Arrange cards in columns, draw connections and pack supporting material into a sub-board you can open from the main board.
- **Track a deliverable.** Choose **Embed → New project dashboard**. Set task priorities, follow steps and track metrics. Edits go back to the same Markdown file, so you can update it in the standalone app, in Obsidian or in any text editor.
- **Bring in AI when useful.** Ask about selected cards with the star button. Review the context in the console before sending, then place an answer on the board or turn it into tasks. Splitting, referencing and drafting all work offline without AI.

[Desktop guide](extensions/obsidian-youjula-workbench/docs/GUIDE.en.md) · [Switch between a board and Markdown](https://youjula.github.io/youjula-workbench-demo/canvas-en.html)

**How it relates to Obsidian Canvas**　Workbench manages its own multi-board layout while storing card notes as standard `.md` files in your folder or vault. It does not open or modify native `.canvas` files.

## Install

### Option 1: Standalone Windows app (no Obsidian required)

Requires **Windows 10 / 11 x64** with the built-in Microsoft Edge WebView2 runtime. Open the [standalone desktop release (`desktop-v0.2.1`)](https://github.com/Youjula/youjula-workbench/releases/tag/desktop-v0.2.1):

- **Setup installer:** Download `Youjula-Workbench-Setup-0.2.1-x64.exe` (`1.74 MB`, per-user install with Start Menu shortcut and standard uninstaller).
- **Portable single-file archive:** Download `Youjula-Workbench-Portable-0.2.1-x64.zip`, extract it and run `Youjula Workbench.exe` (`3.86 MB`).

On first launch, create a new local folder or open an existing Obsidian vault. The left file tree collapses into a single top-left icon (`Ctrl + B` to toggle); in windowed mode a slim `30px` canvas-tinted top strip provides effortless dragging, and when maximized it collapses to `0px` (push the cursor to the top screen edge to reveal minimize, restore and close controls).

### Option 2: Obsidian desktop plugin

Requires **Obsidian desktop 1.12.3+**. Open the [community listing](https://community.obsidian.md/plugins/youjula-workbench) or search for **Youjula Workbench** under **Settings → Community plugins → Browse**. Install and enable it, then open the workbench from the ribbon. Start on a blank board or choose **Explore examples**.

<details>
<summary>Manual plugin installation and upgrades</summary>

Back up your vault and plugin data first. Download `main.js`, `manifest.json` and `styles.css` from the same [latest plugin release](https://github.com/Youjula/youjula-workbench/releases/latest). Place them directly in `.obsidian/plugins/youjula-workbench/` inside your vault. Skip the source code archives. To upgrade, disable the plugin, replace just these three files and enable it again.

</details>

Choose English or 简体中文 in **Canvas settings**, standalone settings or Obsidian plugin settings. Changing the language leaves your notes and filenames untouched.

If you assigned a hotkey to **Open Youjula Workbench** in 1.2.1 or earlier, reassign it in **Settings → Hotkeys** after updating to 1.2.2 or later. The command ID changed. Your notes and boards are unaffected.

## Privacy, network access and external tools

Workbench is free and open source. Creating boards, editing notes and drafting Markdown work offline without an account. There are no ads or telemetry.

- **Local data and secrets.** Notes and attachments live under `Youjula Workbench/` by default. Layouts, settings and conversations live under `.youjula/plugins/youjula-workbench/` (standalone folder) or `.obsidian/plugins/youjula-workbench/` (Obsidian vault). API keys are encrypted with Windows DPAPI in the standalone app and stored in Obsidian’s secret storage in the plugin; keep `data.json` private because it may hold unmigrated keys when host secret storage is unavailable.
- **File search.** Opening the file picker lists paths across the active workspace or vault so you can find files to embed. Timeline and inbox refreshes use their own folders and tracked notes.
- **Clipboard.** Copying cards, messages or images and exporting Markdown can write to your clipboard. Pasting uses the data supplied by the paste event. Workbench does not monitor your clipboard in the background.
- **Encoding.** Workbench uses Base64 for attachments, images sent to an AI provider and authentication with a configured proxy. Base64 does not encrypt data.
- **External files.** When you select, drop or paste an external file, Workbench reads it to import an attachment or cover. The backup tools read or write only the directories you choose when you run them.
- **Link previews.** Adding or refreshing a web link can contact its website, redirects and image hosts to retrieve a title, cover or readable text. For supported links, Workbench may use the site’s own API or oEmbed endpoint (YouTube, Vimeo, Spotify, SoundCloud, X, TikTok, Bilibili, Douyin or Xiaohongshu/RedNote). In Obsidian, Douyin previews may load the page in an isolated, hidden browser window.
- **Optional AI.** The provider you configure can receive prompts, selected notes, linked content, document excerpts or images for drafting and discussion. Options include DeepSeek, OpenAI, OpenRouter, Ollama, LM Studio, Hermes Gateway and custom endpoints. The optional Gemini screening feature sends candidate text to Google. Providers may require an account, API key or payment. Review the context before sending. Briefs copied for external tools can include local paths.
- **Optional Hermes CLI.** Selecting this mode lets Workbench check and run a separately installed executable on your machine, passing text through standard input. The tool runs with your user permissions and may contact services configured in Hermes.

[Security and reporting](SECURITY.md)

## Build and contribute

Use Node.js 24. To build the Obsidian plugin and browser demo from the repository root:

```sh
cd extensions/obsidian-youjula-workbench
npm ci --ignore-scripts
npm run build
```

Install the three files from `dist/` in a test vault. To explore the browser version, run `npm run build:demo` and `npm run verify:demo` with Chrome installed.

To build the standalone Windows Tauri v2 desktop app on Windows (requires Rust `1.77.2+`, MSVC build tools and NSIS):

```sh
cd desktop
npm run typecheck && npm test
npm run pack:win
```

Installers and portable binaries are written to `desktop/dist/release/`.

[First contribution](CONTRIBUTING.md) · [Code map](extensions/obsidian-youjula-workbench/docs/ARCHITECTURE.md) · [Security](SECURITY.md) · [Third-party notices](extensions/obsidian-youjula-workbench/THIRD_PARTY_NOTICES.txt)

[Report a bug or request a feature](https://github.com/Youjula/youjula-workbench/issues/new/choose)

## License

[MIT](LICENSE) for original project code. You may use it commercially, modify it and distribute it with the copyright and permission notices intact. Bundled dependencies keep their own licenses.
