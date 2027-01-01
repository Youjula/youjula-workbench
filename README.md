<div align="center">

<img src="extensions/obsidian-youjula-workbench/demo/icon.svg" width="54" height="54" alt="">

# Youjula Workbench

<a href="https://github.com/Youjula/youjula-workbench/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Youjula/youjula-workbench?color=5550cf&amp;label=release"></a>
<a href="https://community.obsidian.md/plugins/youjula-workbench"><img alt="Total downloads in Obsidian’s published plugin statistics" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2FHEAD%2Fcommunity-plugin-stats.json&amp;query=%24%5B%27youjula-workbench%27%5D.downloads&amp;color=087f78&amp;label=downloads&amp;logo=obsidian&amp;logoColor=white"></a>
<a href="https://github.com/Youjula/youjula-workbench#start-of-content"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Youjula/youjula-workbench?style=flat&amp;color=986515&amp;label=stars&amp;logo=github&amp;logoColor=white"></a>
<a href="https://github.com/Youjula/youjula-workbench/actions/workflows/ci.yml"><img alt="Workbench checks" src="https://img.shields.io/github/actions/workflow/status/Youjula/youjula-workbench/ci.yml?branch=main&amp;label=checks"></a>
<a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/Youjula/youjula-workbench?color=476781"></a>

**An infinite canvas for Obsidian that turns your research into a Markdown draft with sources.**

Connect notes, tasks and PDFs on a whiteboard. Reuse one note across projects and save a draft in your vault. No AI required.

**[Try a board](https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast)**　·　[Feature tour](https://youjula.github.io/youjula-workbench-demo/canvas-en.html)　·　[Get the plugin](https://community.obsidian.md/plugins/youjula-workbench)　·　[Read the draft](extensions/obsidian-youjula-workbench/docs/showcase/moon-mail.en.md)　·　[简体中文 · Obsidian 画布与高级画板](README.zh-CN.md)

<a href="https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="extensions/obsidian-youjula-workbench/docs/showcase/board-en-dark.png">
    <img width="100%" alt="Moon Mail in Obsidian. A NASA source and a listener’s question lead to a recording checklist, editing script and episode notes. Click to try the board." src="extensions/obsidian-youjula-workbench/docs/showcase/board-en.png">
  </picture>
</a>

<sub>Moon Mail in Obsidian desktop · Click the board to try it in your browser. No sign-in required.</sub>

</div>

## From a board to a recording script

A listener asks, “I saw the Moon over the playground after school. Does it work days too?” Build a short episode around Xiaoman’s question, a NASA article and a recording checklist.

1. **Collect a source.** [Open the link cards](https://youjula.github.io/youjula-workbench-demo/?lang=en&links=1#lunar-podcast), choose **One Moon, four phases** and drag from the right edge of the card to the letter. On desktop, paste a URL to fetch its title, cover and readable text when available. You can fill in missing details by hand.
2. **Arrange the story.** Double-click a note to write your opening. Check **Record the school bell**. Already have an outline? Paste Markdown with section headings and split it into cards. Each section can sit beside its sources.
3. **Draft just what you select.** Select the cards you need and click **Export Markdown**. On desktop, `Ctrl + Shift + E` orders the draft using groups, connections and positions, then saves it in your vault. In the demo, clear the selection to download the entire board.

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

Use **Examples** to change projects. English and Chinese boards keep separate edits for the life of the page. **Export before reloading, closing or resetting.** The demo runs in your browser without access to your vault. It uses illustrated templates and locally generated covers for links.

## One note, two boards

In [Moon Mail](https://youjula.github.io/youjula-workbench-demo/?lang=en#lunar-podcast), press `Ctrl + F` and search for “eclipse”. A note about lunar eclipses and Moon phases lives on a different board. Press `Enter` to visit it or **`Shift + Enter` to reference it here**. Add a recording tip and both boards show the edit.

![Searching for “listener” on Coast Coffee finds two Moon Mail cards. Reference here and Go to are available for each result.](extensions/obsidian-youjula-workbench/docs/showcase/search-listener-en.png)

Search covers Workbench cards across boards. To keep a vault file in view, embed Markdown, SVG or HTML. The board follows edits to the original file. On macOS, use `⌘` in place of `Ctrl`.

## Capture first, organize later

Save a thought, image or URL on the timeline. Revisit a day on the calendar heatmap, filter by status or tag, and compare images in the gallery. When a project takes shape, drag an item from the inbox to a board.

![The timeline gallery puts a Moon phase source, a studio experiment and a future episode side by side.](extensions/obsidian-youjula-workbench/docs/showcase/timeline-en.png)

## Keep the project moving

- **Leave the main board readable.** Drop images, audio, videos and PDFs beside notes. Arrange cards in columns, draw connections and pack supporting material into a sub-board you can open from the main board.
- **Track a deliverable.** Choose **Embed → New project dashboard**. Set task priorities, follow steps and track metrics. Edits go back to the same Markdown file, so you can also update it directly in Obsidian.
- **Bring in AI when useful.** Ask about selected cards with the star button. Review the context in the console before sending, then place an answer on the board or turn it into tasks. Splitting, referencing and drafting all work offline without AI.

[Desktop guide](extensions/obsidian-youjula-workbench/docs/GUIDE.en.md) · [Switch between a board and Markdown](https://youjula.github.io/youjula-workbench-demo/canvas-en.html)

**How it relates to Obsidian Canvas**　Workbench uses its own boards. Card notes live in your vault, with layouts and connections stored separately. It does not open or edit native `.canvas` files.

## Install

Requires **Obsidian desktop 1.12.3+**. Open the [community listing](https://community.obsidian.md/plugins/youjula-workbench) or search for **Youjula Workbench** under **Settings → Community plugins → Browse**. Install and enable it, then open the workbench from the ribbon. Start on a blank board or choose **Explore examples**.

<details>
<summary>Manual installation and upgrades</summary>

Back up your vault and plugin data first. Download `main.js`, `manifest.json` and `styles.css` from the same [GitHub release](https://github.com/Youjula/youjula-workbench/releases/latest). Place them directly in `.obsidian/plugins/youjula-workbench/` inside your vault. Skip the source code archives. To upgrade, disable the plugin, replace just these three files and enable it again.

</details>

The interface follows Obsidian by default. Choose English or 简体中文 in **Canvas settings** or plugin settings. Changing the language leaves your notes and filenames untouched.

If you assigned a hotkey to **Open Youjula Workbench** in 1.2.1 or earlier, reassign it in **Settings → Hotkeys** after updating to 1.2.2. The command ID changed. Your notes and boards are unaffected.

## Privacy, network access and external tools

Workbench is free. Creating boards, editing notes and drafting Markdown work offline without an account. The plugin has no ads or telemetry.

- **Local data.** Notes and attachments live under `Youjula Workbench/` by default. Layouts, settings and conversations live in the plugin folder. Back up both. Keep `data.json` private because it may contain keys if Obsidian’s secret storage is unavailable.
- **File search.** Opening the file picker lists paths across the vault so you can find files to embed. Timeline and inbox refreshes use their own folders and tracked notes.
- **Clipboard.** Copying cards, messages or images and exporting Markdown can write to your clipboard. Pasting uses the data supplied by the paste event. Workbench does not monitor your clipboard in the background.
- **Encoding.** Workbench uses Base64 for attachments, images sent to an AI provider and authentication with a configured proxy. Base64 does not encrypt data.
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
