export const tourImages = ["art-moon.webp", "art-night.webp", "art-coffee.webp", "art-kyoto.webp", "art-reading.webp", "board.png", "board-en.png", "timeline.png", "timeline-en.png"];

// Render both language versions at build time so the guide, examples and links
// are readable even without the interactive demo or a JavaScript runtime.
export function renderTour(lang) {
  const en = lang === "en";
  const t = (zh, english) => en ? english : zh;
  const site = "https://youjula.github.io/youjula-workbench-demo/";
  const listing = "https://community.obsidian.md/plugins/youjula-workbench";
  const repo = "https://github.com/Youjula/youjula-workbench";
  const guide = repo + "/blob/main/extensions/obsidian-youjula-workbench/docs/";
  const sample = guide + "showcase/moon-mail." + lang + ".md";
  const start = "./?lang=" + lang;
  const path = t("canvas.html", "canvas-en.html");
  const other = t("canvas-en.html", "canvas.html");
  const title = t("Obsidian 画布与高级画板插件 | Youjula Workbench", "Infinite canvas and visual whiteboard for Obsidian | Youjula Workbench");
  const description = t("在 Obsidian 里用无限画布整理笔记、网页、PDF 和待办。分节长文拆卡，跨画板引用，选中卡片导出带来源的 Markdown。在线试用五套中文示例画板。",
    "Organize notes, links, tasks and PDFs on an infinite canvas. Reuse cards across boards and export Markdown with sources. Try five editable examples in your browser.");
  const projects = [
    ["moon", "lunar-podcast", t("播客策划", "Podcasting"), t("月球来信", "Moon Mail"), t("把听众来信变成剪辑台本", "Turn a letter into an episode")],
    ["reading", "product-launch", t("产品管理", "Product"), t("新功能上线", "Offline Reading"), t("从通勤反馈列出验收标准", "Plan a pilot from user feedback")],
    ["coffee", "design-studio", t("视觉设计", "Design"), t("海岸咖啡品牌", "Coast Coffee"), t("对照油墨试色和杯套打样", "Compare ink and sleeve proofs")],
    ["night", "research", t("课题研究", "Research"), t("城市夜间照明", "City Lights at Night"), t("用模拟数据设计夜间实地调查", "Plan fieldwork with sample data")],
    ["kyoto", "travel", t("旅行规划", "Travel"), t("京都三日行", "Three Days in Kyoto"), t("按街区安排路线和雨天备选", "Map a route and a rainy-day plan")],
  ];
  const cases = projects.map(([image, key, role, name, detail]) => `
      <a class="example" href="${start}#${key}">
        <img src="art-${image}.webp" alt="" width="960" height="660" loading="lazy">
        <small>${role}</small><strong>${name}<span aria-hidden="true">↗</span></strong>
        <span>${detail}</span>
      </a>`).join("");
  const tasks = [t("选好听众来信", "Pick a listener’s letter"), t("录一段放学铃声", "Record the school bell"), t("准备台灯和橙子", "Bring a lamp and an orange")];
  const moon = t("月亮为什么会变形？", "Why does the Moon change shape?");
  const listener = t("听众来信 · 小满", "Listener mail · Xiaoman");
  const question = t("“放学的时候，月亮就挂在操场上。它白天也上班吗？”", "“I saw the Moon over the playground after school. Does it work days too?”");
  const checklist = t("录制前的清单", "Before we record");
  const action = t("在 Obsidian 中安装", "Get the plugin");
  const docTitle = t("月球来信", "Moon Mail");
  return `<!doctype html>
<html lang="${t("zh-CN", "en")}">
<head>
  <meta charset="utf-8">
  <meta name="referrer" content="no-referrer">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${site}${path}">
  <link rel="alternate" hreflang="zh-Hans" href="${site}canvas.html">
  <link rel="alternate" hreflang="en" href="${site}canvas-en.html">
  <link rel="alternate" hreflang="x-default" href="${site}canvas-en.html">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${site}${path}">
  <meta property="og:image" content="${site}art-moon.webp">
  <link rel="icon" href="icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="tour.css">
  <script defer src="tour.js"></script>
</head>
<body>
<header class="wrap">
  <a class="brand" href="#top"><img src="icon.svg" alt="" width="32" height="32">Youjula Workbench</a>
  <nav aria-label="${t("页面导航", "Main")}">
    <a href="#examples">${t("示例画板", "Examples")}</a>
    <a href="#workflow">${t("桌面功能", "Features")}</a>
    <a href="${repo}">GitHub</a>
    <a class="language" href="${other}" lang="${t("en", "zh-CN")}">${t("English", "简体中文")}</a>
  </nav>
</header>
<main id="top">
  <section class="hero">
    <div class="wrap intro">
      <div class="lead">
        <p class="eyebrow"><i></i>${t("Obsidian 桌面版 · 无限画布", "Obsidian desktop · Infinite canvas")}</p>
        <h1>${t("从一张画板，", "From a canvas")}<br><em>${t("到一篇文稿。", "to a first draft.")}</em></h1>
        <p class="sub">${t("把网页、笔记和 PDF 放在同一张画布上。选中需要的卡片，按分组和连线导出 Markdown，保留待办进度和原文出处。",
          "Connect notes, web pages and PDFs on a whiteboard. Turn selected cards into a Markdown draft with your headings, checklists and sources intact.")}</p>
        <div class="actions">
          <a class="primary" href="${start}#lunar-podcast">${t("在线体验画板", "Try a board")} <span aria-hidden="true">→</span></a>
          <a class="secondary" href="${listing}">${action}</a>
        </div>
        <p class="fine">${t("免费开源 · 本地保存 · 无需 AI 即可成稿", "Free and open source · Local files · AI optional")}</p>
      </div>
      <div class="preview">
        <div class="switch" role="group" aria-label="${t("切换预览", "Preview mode")}" hidden>
          <button aria-pressed="true" aria-controls="canvas">${t("画板", "Board")}</button>
          <button aria-pressed="false" aria-controls="draft">Markdown</button>
        </div>
        <div class="surface">
          <div id="canvas">
            <svg aria-hidden="true" viewBox="0 0 600 330" preserveAspectRatio="none">
              <defs><linearGradient id="wire"><stop stop-color="#675cef"/><stop offset="1" stop-color="#ee6f9b"/></linearGradient></defs>
              <path d="M246 165 C313 165 284 76 337 76 M246 165 C313 165 284 253 337 253" fill="none" stroke="url(#wire)" stroke-width="2.2"/>
            </svg>
            <a class="card source" href="${start}&amp;links=1#lunar-podcast">
              <img src="art-moon.webp" width="960" height="660" alt="${t("月亮升起，山间的射电望远镜指向夜空", "Moonrise over a radio telescope")}">
              <small>NASA Science <span aria-hidden="true">↗</span></small>
              <strong>${moon}</strong>
            </a>
            <div class="card letter"><strong>${listener}</strong><p>${question}</p></div>
            <div class="card tasks"><strong>${checklist}</strong>
              ${tasks.map((item, i) => `<label><input type="checkbox" ${i ? "" : "checked"}><span>${item}</span></label>`).join("\n              ")}
            </div>
          </div>
          <article id="draft" hidden>
            <strong>${docTitle}.md</strong>
            <pre><b># ${docTitle}</b>

<b>## ${listener}</b>
${question}
${moon} [^1]

<b>## ${checklist}</b>
<span id="task-lines"></span>

<b>[^1]:</b> [${moon}](https://science.nasa.gov/moon/moon-phases/)</pre>
          </article>
        </div>
        <p class="hint" hidden>${t("试着勾选任务，再切换到 Markdown。", "Tick a task, then switch to Markdown.")} <a href="${sample}">${t("看完整文稿", "Full draft")} ↗</a></p>
      </div>
    </div>
  </section>
  <section id="examples" class="wrap section">
    <h2>${t("选一张画板，动手试试", "Pick a board to try")}</h2>
    <div class="cases">${cases}
    </div>
    <p class="fine">${t("示例在浏览器中运行。可以切换项目，刷新前请导出文稿。链接卡使用预置模板或本地生成的封面。", "The demo uses sample link cards and local covers. Switch projects freely and export your work before reloading.")}</p>
  </section>
  <section id="workflow" class="wrap section">
    <h2>${t("一份笔记，跨画板共用", "One note, two boards")}</h2>
    <div class="feature">
      <div>
        <h3>${t("把长文拆成卡片", "Split an outline into cards")}</h3>
        <p>${t("粘贴有分节标题的 Markdown，点「拆为 N 卡」。把结论、待办和参考资料分开排列。细节太多时，将相关卡片打包为子画板，主板上保留入口。", "Paste Markdown with section headings and choose Split into cards. Arrange decisions, tasks and references separately. Pack the details into a sub-board to keep the main board readable.")}</p>
        <h3>${t("引用原卡，改一次就够", "Reference the original")}</h3>
        <p>${t("在另一张画板按 Ctrl + F 搜「月亮」，按 Enter 跳回原卡，或按 Shift + Enter 把它引用过来。修改听众来信，两张画板会一起更新。", "Press Ctrl + F on a different board and search for “Moon”. Enter takes you to the original. Shift + Enter references it here. Edit the letter once and both boards update.")}</p>
        <h3>${t("只导出需要的部分", "Draft just the section you need")}</h3>
        <p>${t("选中素材和待办，按 Ctrl + Shift + E。工作台把选区整理成 Markdown，保存到库里，并尝试复制到剪贴板。macOS 用 ⌘ 替代 Ctrl。", "Select your research and checklist. Ctrl + Shift + E saves a Markdown draft in the vault and copies it to the clipboard when allowed. Use ⌘ on macOS.")}</p>
      </div>
      <a class="screen" href="${t("board.png", "board-en.png")}">
        <img src="${t("board.png", "board-en.png")}" width="3324" height="1983" loading="lazy" alt="${t("桌面版月球来信画板，包含资料来源、分段表、任务与剪辑稿", "Moon Mail desktop board with sources, an outline, tasks and editing notes")}">
        <span>${t("桌面实拍 · 查看原图", "Desktop screenshot · View full size")} ↗</span>
      </a>
    </div>
    <div class="feature follow">
      <div>
        <h3>${t("从时间轴找回当时的想法", "Find the idea you saved last week")}</h3>
        <p>${t("记下闪念、网址或图片，按日期、状态和标签筛选。月历热力图帮你回到记录当天，画廊方便对照封面。确定用途后，把待整理的内容拖上画板。", "Save quick notes, links and images. Filter by status or tag, pick a day on the calendar heatmap and compare images in the gallery. Drag items from the inbox onto your board.")}</p>
        <h3>${t("把录制清单变成项目计划", "Track the work behind the episode")}</h3>
        <p>${t("在「嵌入文件 → 新建项目控台」里排好待办优先级，跟进录制步骤和进度。每次勾选都会写回同一份 Markdown，也可以在 Obsidian 中直接编辑。", "Choose Embed → New project dashboard to prioritize tasks, track recording steps and review progress. Check off a task and the underlying Markdown file updates in your vault.")}</p>
        <h3>${t("选好材料，再让 AI 参与", "Review what goes to AI")}</h3>
        <p>${t("选好卡片后点星形按钮提问，或在 AI 控制台核对上下文、选择模型。把建议放回画布，或转成下一步的待办。", "Ask a question with the star button on a card, or choose a model and review the context in the AI console. Bring a suggestion back to the board or turn it into tasks.")}</p>
      </div>
      <a class="screen" href="${t("timeline.png", "timeline-en.png")}">
        <img src="${t("timeline.png", "timeline-en.png")}" width="${t(1139,2416)}" height="${t(690,1358)}" loading="lazy" alt="${t("时间轴画廊与月历热力图", "Timeline gallery with a calendar heatmap")}">
        <span>${t("时间轴画廊 · 查看原图", "Timeline gallery · View full size")} ↗</span>
      </a>
    </div>
  </section>
  <section class="wrap section faq">
    <h2>${t("安装前，先了解这几点", "Before you install")}</h2>
    ${[
      [t("它能编辑 Obsidian 原生画布吗？","Can I open a native Obsidian Canvas file?"),t("Youjula Workbench 是一款独立的 Obsidian 画板插件。卡片笔记保存在库里，布局和连线由工作台管理。它不会打开或改写原生 .canvas 文件。", "Workbench uses its own boards. Card notes live in your vault. The plugin stores layouts and connections separately and does not open or edit native .canvas files.")],
      [t("桌面版和在线体验有什么区别？", "What does the desktop plugin add?"),t("桌面版会保存到笔记库，支持嵌入文件、跟随原文件更新，也会尝试从网页抓取标题、封面和正文。体验版不会访问你的笔记库，也不会抓取网页或调用 AI。", "The desktop plugin saves to your vault, follows changes to embedded files and can retrieve titles, covers and readable text from websites. The demo never reads your vault, fetches web previews or calls AI.")],
      [t("需要账号或付费吗？", "Do I need an account or a subscription?"),t("创建画板、写笔记、导出文稿都可离线免费使用。网页预览会访问目标站点。你可以选择本地模型，或自行配置可能收费的 AI 服务。发送前可在控制台核对上下文。", "Boards, notes and Markdown export work offline for free. Web previews contact source sites. Optional AI can use a local model or a provider that charges for API access. Review the context before sending.")],
    ].map(([q,a])=>`<details><summary>${q}</summary><p>${a}</p></details>`).join("\n    ")}
    <div class="actions">
      <a class="primary" href="${listing}">${action} ↗</a>
      <a href="${guide}GUIDE.${t("zh-CN", "en")}.md">${t("查看使用指南", "Read the guide")} ↗</a>
    </div>
    <p class="fine">${t("需要 Obsidian 桌面版 1.12.3 或更高版本。插件市场中搜索 Youjula Workbench。", "Requires Obsidian desktop 1.12.3 or later. Search Community plugins for Youjula Workbench.")}</p>
  </section>
</main>
<footer class="wrap"><strong>Youjula Workbench</strong><a href="${repo}">GitHub</a><a href="${repo}/releases/latest">${t("手动下载", "Download plugin")}</a><a href="NOTICE.txt">MIT</a></footer>
</body>
</html>
`;
}
