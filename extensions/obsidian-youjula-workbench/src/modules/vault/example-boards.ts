import type { Command, ExampleKey, Placement, Relation } from "../../core/domain.ts";
import { buildLunarExample } from "./lunar-example.ts";

type NewSource = Extract<Command["action"], { type: "source.create" }>;
type Layout = Extract<Command["action"], { type: "layout.patch" }>;
type Box = [x: number, y: number, width: number, height: number];

// Templates only describe content and geometry. The normal board.create transaction
// validates the fresh IDs, applies the layout and writes every source note together.
export function buildExampleBoard(key: ExampleKey, boardId: string, coverId: string, language: "zh" | "en" = "zh") {
  if (key === "lunar-podcast") return buildLunarExample(boardId, coverId, language);

  // Use the language recorded on the command, even if the interface changed after the click.
  const copy = (zh: string, en: string) => language === "en" ? en : zh;
  const id = () => globalThis.crypto.randomUUID();
  const sources: NewSource[] = [];
  const placements: Placement[] = [];
  const relations: Relation[] = [];
  function group(title: string, [x, y, w, h]: Box, layout: "free" | "column" = "free") {
    const frameId = id();
    placements.push({ id: frameId, boardId, sourceId: "", x, y, w, h, frame: { schemaVersion: 1, title, layout } });
    return frameId;
  }
  function card(
    content: Pick<NewSource, "kind" | "title" | "text" | "link">,
    [x, y, w, h]: Box,
    frameId?: string,
  ) {
    const sourceId = id(), placementId = id();
    sources.push({ type: "source.create", id: sourceId, ...content });
    placements.push({ id: placementId, boardId, sourceId, x, y, w, h, frameId });
    return placementId;
  }
  function reference(box: Box, siteName: string, url: string, title: string, description: string) {
    return card({
      kind: "link", title, text: url,
      link: {
        schemaVersion: 2, originalUrl: url, siteName, title, description,
        status: "ready", quality: "complete", previewSource: copy("示例资料", "Sample source"), manualCoverId: coverId,
      },
    }, box);
  }
  function note(box: Box, title: string, text: string, frameId?: string) {
    return card({ kind: "note", title, text }, box, frameId);
  }
  function checklist(box: Box, title: string, text: string) {
    return card({ kind: "checklist", title, text }, box);
  }
  function connect(from: string, to: string) {
    relations.push({ id: id(), boardId, from, to, fromPort: "out", toPort: "in" });
  }

  if (key === "product-launch") {
    const brief = group(copy("需求评审 · 离线收藏", "Offline reading"), [0, 0, 374, 544]);
    const problem = note([20, 64, 334, 196], copy("通勤场景 · 收藏后读不了", "On the train · A blank screen"),
      copy(
        "“上车前收藏了三篇文章。一进隧道，点开只剩下白屏。”\n\n**用户期待**　收藏时就知道哪篇文章能在断网后继续读。",
        "“I saved three articles before I got on. In the tunnel, all I got was a blank page.”\n\n**What I need** Tell me which articles I can read offline before I lose signal.",
      ), brief);
    const scope = note([20, 280, 334, 244], copy("第一版做到哪一步？", "What goes into v1?"),
      copy(
        "**做**　手动保存标题、正文和来源。下载完成后显示「可离线阅读」。\n\n**暂缓**　图片缓存、视频和多设备同步。\n\n**失败时**　保留原链接，允许重新下载。",
        "**Include** Save the headline, text and source on request. Show “Ready offline” when done.\n\n**Later** Images, video and sync across devices.\n\n**On failure** Keep the link and offer a retry.",
      ), brief);
    const spec = reference([438, 26, 360, 492], "MDN Web Docs",
      "https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers",
      copy("离线阅读 · 缓存机制参考", "How offline caching works"), copy(
        "和前端一起确认，断网时怎样读取缓存，恢复联网后怎样更新旧文章。",
        "Ask the web team how to open a cached article offline and refresh it when the connection returns.",
      ));
    const targets = note([862, 0, 356, 262], copy("首批试用 · 目标值", "Pilot · Success criteria"),
      copy(
        "邀请 20 名通勤读者试用一周。\n\n| 验收项 | 通过条件 |\n| --- | --- |\n| 断网打开 | 20 人均成功 |\n| 首屏等待 | 2 秒以内 |\n| 手动清除 | 不再占用缓存 |",
        "20 commuters, one week.\n\n| Test | Target |\n| --- | --- |\n| Open offline | 20 of 20 succeed |\n| First screen | Within 2 seconds |\n| Clear cache | No data left |",
      ));
    const tasks = checklist([862, 280, 356, 264], copy("周五开放试用", "Friday pilot"),
      copy(
        "- [x] 设计确认三种下载状态\n- [x] 前端补上失败重试\n- [ ] 测试飞行模式下冷启动\n- [ ] 发出邀请和反馈表",
        "- [x] Review three download states\n- [x] Add a retry button\n- [ ] Cold start in airplane mode\n- [ ] Send invites and feedback form",
      ));
    const rollout = group(copy("发布决策 · 下周五复盘", "Launch review"), [1282, 0, 350, 544]);
    const expand = note([1302, 64, 310, 216], copy("何时扩大试用？", "When can we expand?"),
      copy(
        "20 人完成断网测试后，先看失败记录，再看平均耗时。\n\n**进入下一批**　所有人都能打开正文，并且清除缓存后能再次下载。",
        "Check failures before looking at average load time.\n\n**Next cohort** All 20 readers can open an article offline, clear it and download it again.",
      ), rollout);
    const pause = note([1302, 300, 310, 224], copy("出现白屏怎么办？", "What if the screen goes blank?"),
      copy(
        "客服收集文章地址和设备版本。值班工程师暂停新邀请，保留已下载的文章。\n\n**恢复条件**　在同一台设备复现问题并通过修复验证。",
        "Log the URL and device version. Pause new invites and leave existing downloads intact.\n\n**Resume** Reproduce the issue and verify the fix on that device.",
      ), rollout);
    const messages = note([0, 570, 798, 230], copy("交互文案 · 收藏与下载分开说", "Interface copy · Bookmarking and downloading"),
      copy(
        "| 触发时机 | 界面提示 | 可用操作 |\n| --- | --- | --- |\n| 点收藏，尚未下载 | 已收藏，阅读需要联网 | 下载正文 |\n| 断网导致下载中断 | 下载暂停，文章仍在收藏夹 | 重新下载 |\n| 打开本地副本 | 正在阅读离线版，更新于昨天 | 查看原文 |",
        "| Moment | Message | Action |\n| --- | --- | --- |\n| Bookmarked | Connect to read this article | Download text |\n| Lost signal | Download paused. Bookmark saved. | Retry |\n| Local copy | Offline copy from yesterday | View original |",
      ));
    const session = note([862, 570, 770, 230], copy("可用性测试 · 主持人手卡", "Usability test · Moderator’s notes"),
      copy(
        "**任务**　假设五分钟后要进地铁，请选一篇文章，确保在隧道里也能读到。\n\n**观察**　先别提示按钮位置。记下读者在哪一步停住，做了什么才认为文章已经保存好。\n\n**追问**　现在关掉网络，你觉得哪些内容还能看？请指给我看判断依据。",
        "**Task** Your train enters a tunnel in five minutes. Pick an article and make sure you can read it there.\n\n**Watch** Let the reader find the controls. Note where they hesitate and what tells them the article is ready.\n\n**Ask** If I turn off the network now, what can you still read? Show me how you know.",
      ));
    connect(problem, spec);
    connect(scope, spec);
    connect(spec, targets);
    connect(spec, tasks);
    connect(targets, expand);
    connect(tasks, pause);
    connect(messages, session);
  } else if (key === "design-studio") {
    const face = reference([0, 14, 421, 532], "Google Fonts",
      "https://fonts.google.com/specimen/Fraunces",
      copy("Fraunces · 英文字标试排", "Fraunces · A wordmark study"), copy(
        "把 COAST 放大，试试不同字重下的 C 和 S。杯套折起来以后，字母还能保持圆润的轮廓吗？",
        "Set COAST in large type. Compare the curves of the C and S at different weights. Do they hold up when the sleeve wraps around a cup?",
      ));
    const brief = group(copy("海岸咖啡 · 第一轮提案", "First concepts"), [485, 0, 762, 286]);
    const sign = note([507, 66, 334, 198], copy("门头 · 从防波堤望过去", "The sign from the breakwater"),
      copy(
        "清晨六点，第一班渡船靠岸。招牌上只留 **海岸咖啡** 四个字，旁边画一道低低的海平线。\n\n远看先读店名，近看才看见小船。",
        "The first ferry docks at six. Give **Coast Coffee** a low horizon line.\n\nYou should read the name from the pier and spot the tiny boat at the door.",
      ), brief);
    const cup = note([899, 66, 326, 198], copy("杯套 · 海平线绕一圈", "A horizon around the cup"),
      copy(
        "把招牌的横线绕到杯背，让两端在接缝相遇。\n\n**短句**　下一班船，还有一杯咖啡的时间。",
        "Wrap the line from the sign around the sleeve so the ends meet at the seam.\n\n**Copy** Time for one more coffee before the next ferry.",
      ), brief);
    const colors = note([507, 308, 334, 252], copy("三色试印 · 牛皮纸杯套", "Ink proofs · Kraft paper"),
      copy(
        '<span style="color: #196E73">████</span>　深海绿　#196E73\n\n<span style="color: #ED865D">████</span>　落日橙　#ED865D\n\n<span style="color: #E5CDA5">████</span>　浅沙色　#E5CDA5\n\n小船只用橙色，底色留给纸张。',
        "<span style=\"color: #196E73\">████</span>  Deep teal  #196E73\n\n<span style=\"color: #ED865D\">████</span>  Sunset  #ED865D\n\n<span style=\"color: #E5CDA5\">████</span>  Sand  #E5CDA5\n\nSave orange for the boat and let the paper show through.",
      ));
    const proof = checklist([899, 308, 326, 252], copy("打样 · 带到店里看", "Take the proofs to the café"),
      copy(
        "- [x] 导出单色字标\n- [ ] 在两种纸上试印\n- [ ] 比较窗边和吧台的颜色\n- [ ] 套上热饮杯核对接缝",
        "- [x] Export a one-color logo\n- [ ] Print on two paper stocks\n- [ ] Compare window and bar light\n- [ ] Check the seam on a hot cup",
      ));
    const kit = note([1291, 14, 337, 546], copy("交付板 · 一套标识，三种距离", "One logo at three distances"),
      copy(
        "## 远看　门头\n\n横排中文店名配一条海平线。用单色稿检查轮廓，缩到名片大小再看一遍。\n\n## 近看　杯套\n\n把小船藏在海平线右端，拿杯时让拇指正好避开船身。\n\n## 贴近　杯底章\n\n只留一艘船和两道波纹。先盖十次，挑最容易糊成一团的地方减笔。\n\n**交给印厂**　轮廓稿、双色分版和一张实物尺寸对照图。",
        "## Across the pier · Sign\n\nSet the name above a horizon. Check the silhouette in one color, then shrink it to business card size.\n\n## In hand · Sleeve\n\nTuck the boat at the right end of the line, clear of the drinker’s thumb.\n\n## Up close · Cup stamp\n\nKeep one boat and two ripples. Stamp it ten times and simplify any lines that bleed.\n\n**For the printer** Outlined artwork, two ink separations and a full-size proof.",
      ));
    const briefPhoto = note([0, 588, 421, 214], copy("拍摄计划 · 开店前二十分钟", "Photo shoot · Before opening"),
      copy(
        "让清晨的侧光掠过纸面，保留压痕和细小的纤维。桌面只放一张折过的船票。\n\n**取景**　让纸杯上的横线和窗外的海面齐平。",
        "Let the morning light skim the creases and fibers of the sleeve. A folded ferry ticket is the only prop.\n\n**Frame** Line up the horizon on the cup with the sea outside.",
      ));
    const crop = note([507, 588, 334, 214], copy("同一张照片，裁两次", "One photograph, two crops"),
      copy(
        "**横幅**　杯子放在右侧三分之一处，左边留给开店日期。\n\n**竖版**　让杯口和船票形成对角线，保留一角窗框。",
        "**Wide** Put the cup on the right third. Leave room for the opening date on the left.\n\n**Portrait** Angle the rim toward the ticket. Keep a corner of the window.",
      ));
    const review = note([899, 588, 729, 214], copy("提案会上，请店主选一张", "Ask the owner to pick a photo"),
      copy(
        "**A　清晨的码头**　窗外是真实海面，杯套上的小船像是刚离开岸边。适合放在店门口。\n\n**B　口袋里的船票**　近拍手指夹着的船票和杯套，让纸纹成为画面主角。适合做外带卡。\n\n**只问一句**　如果今天第一次经过这里，哪一张会让你停下来？",
        "**A · Morning at the pier** The boat on the sleeve seems to be leaving the shore outside. Try this one by the door.\n\n**B · A ticket in your pocket** Move closer to the hand, ticket and sleeve. The paper texture will shine on a takeaway card.\n\n**One question** Walking past for the first time, which photo would make you stop?",
      ));
    connect(face, sign);
    connect(face, colors);
    connect(sign, cup);
    connect(colors, proof);
    connect(cup, kit);
    connect(proof, kit);
    connect(briefPhoto, crop);
    connect(crop, review);
  } else if (key === "research") {
    const reading = reference([0, 38, 350, 484], "DarkSky International",
      "https://darksky.org/resources/guides-and-how-tos/lighting-principles/",
      copy("负责任的户外照明五原则", "Five principles for outdoor lighting"), copy(
        "精读时标出与照射方向、亮度和开启时段有关的段落，把每个概念改写为能在街上记录的观察项。",
        "Mark the passages on direction, brightness and timing. Turn each idea into something you can record from the pavement.",
      ));
    const fieldwork = group(copy("研究设计 · 沿河步道", "Riverside study"), [414, 0, 382, 560], "column");
    const question = note([428, 56, 354, 184], copy("研究问题", "Research question"),
      copy(
        "同一条步道上，带遮光罩与裸露光源的路段，行人看到的光源有何差异？\n\n**观察单位**　连续四盏路灯之间的一段路。",
        "Can walkers see the light source more often when lamps lack shields?\n\n**Unit** One stretch of path with four consecutive lamps.",
      ), fieldwork);
    const log = note([428, 248, 354, 296], copy("记录表 · 模拟数据", "Field log · Simulated data"),
      copy(
        "| 样段 | 有遮光罩 | 可直视光源 |\n| --- | --- | --- |\n| A 石桥 | 4 盏 | 1 盏 |\n| B 码头 | 0 盏 | 3 盏 |\n\n两段均在 20 点沿河向北观察。另记亮着的店招数量，复查时对照。",
        "| Site | Shielded | Visible |\n| --- | --- | --- |\n| A · Bridge | 4 | 1 |\n| B · Pier | 0 | 3 |\n\nWalk north at 8 pm at both sites. Count lit shop signs separately for the next visit.",
      ), fieldwork);
    const limits = note([860, 0, 350, 250], copy("先排除哪些干扰？", "What else could explain it?"),
      copy(
        "石桥边有一排树，码头边有发光店招。即使两段结果不同，也不能直接归因于灯罩。\n\n**追加对照**　选两段树冠覆盖接近的步道，保持方向和时段一致。",
        "Trees line the bridge. Bright shop signs face the pier. Either could affect visibility.\n\n**Add a comparison** Pick two stretches with similar tree cover. Keep time and direction constant.",
      ));
    const tasks = checklist([860, 272, 350, 288], copy("周三组会前", "Before Wednesday’s meeting"),
      copy(
        "- [x] 写出研究问题和观察单位\n- [ ] 统一「可直视」的判断标准\n- [ ] 请同学独立记录同一路段\n- [ ] 标出判断不一致的灯位\n- [ ] 用实测值替换模拟数据",
        "- [x] Define the question and unit\n- [ ] Agree on a visibility test\n- [ ] Ask a peer to score the route\n- [ ] Mark disputed lamp positions\n- [ ] Replace the simulated data",
      ));
    const controls = note([1274, 0, 350, 250], copy("配对方案 · 再走一遍", "Paired walks · Reverse the route"),
      copy(
        "给每段路的起点拍一张定位照。第二次调查在同一时刻反向行走，记录光源是否仍然可见。\n\n**保留两列结果**　如果方向改变了判断，把它单独写进讨论部分。",
        "Photograph each starting point. On the next visit, walk the other way at the same time and score each lamp again.\n\n**Keep both scores** Discuss any changes with direction.",
      ));
    const debate = note([1274, 272, 350, 288], copy("带去组会的分歧", "Open questions for the team"),
      copy(
        "树叶挡住半盏灯，算看得见吗？如果风吹过时灯光才露出来呢？\n\n**建议**　先各自判断，再对照原始记录。保留分歧，别把两份记录合成一次投票。\n\n**请导师确认**　是否需要增加一次落叶后的复测？",
        "Does a lamp count if leaves hide half of it? What if it only shows when the wind blows?\n\n**Plan** Score independently, then compare notes. Keep the disagreements in the record.\n\n**Ask our adviser** Repeat after the leaves fall?",
      ));
    const coding = note([0, 586, 796, 224], copy("观察手册 · 试用版编码", "Field guide · Trial codes"),
      copy(
        "| 编码 | 观察条件 | 记录方式 |\n| --- | --- | --- |\n| V | 在固定观察点能看到发光面 | 记下灯位编号 |\n| H | 只看到照亮的地面或墙面 | 画出遮挡物方向 |\n| U | 树叶摆动或车辆经过，无法判断 | 标记原因，稍后复查 |",
        "| Code | Observation | Record |\n| --- | --- | --- |\n| V | Light source visible from marker | Lamp ID |\n| H | Light on ground or wall only | Direction of obstruction |\n| U | Passing car or moving leaves | Cause and time to recheck |",
      ));
    const analysis = note([860, 586, 764, 224], copy("论文草稿 · 结果图怎么画", "Thesis draft · Figures"),
      copy(
        "**图 1**　用沿河步道的手绘地图标出灯位。每一盏灯旁边画两个圆点，分别代表去程和回程。\n\n**图 2**　用配对条形图比较样段，单独标明无法判断的灯位数量。\n\n**图注提醒**　这里测量的是光源可见性。讨论行人的主观眩光感受，还需要另做访谈。",
        "**Figure 1** Sketch the river path. Mark each lamp with a pair of dots for the outbound and return walks.\n\n**Figure 2** Compare sites with paired bars. Show uncertain counts separately.\n\n**Caption** These counts describe light source visibility. We need interviews to understand how walkers experience glare.",
      ));
    connect(reading, question);
    connect(reading, log);
    connect(question, limits);
    connect(log, tasks);
    connect(limits, controls);
    connect(tasks, debate);
    connect(coding, analysis);
  } else {
    const guide = reference([0, 48, 356, 488], "Kyoto City Official Guide",
      "https://kyoto.travel/en/",
      copy("出发前查一遍京都旅行指南", "Kyoto · Before you go"), copy(
        "按区域看路线，把想逛的店标在同一张地图上。出门前再核对当天的交通和开放信息。",
        "Group stops by neighborhood and pin the shops on one map. Check transit and opening hours again before heading out.",
      ));
    const itinerary = group(copy("三个街区 · 每天只走一片", "Daily routes"), [420, 0, 391, 586]);
    const east = note([440, 62, 351, 156], copy("第一天 · 东山的石板路", "Day 1 · Stones of Higashiyama"),
      copy(
        "**清早**　从清水寺走到二年坂。\n\n**傍晚**　在八坂神社附近等街灯亮起。",
        "**Dawn** Walk from Kiyomizu-dera to Ninenzaka.\n\n**Dusk** Watch the streetlights come on by Yasaka Shrine.",
      ), itinerary);
    const west = note([440, 236, 351, 156], copy("第二天 · 岚山的水声", "Day 2 · Water in Arashiyama"),
      copy(
        "**上午**　沿竹林小径慢走，逛天龙寺庭园。\n\n**午后**　到渡月桥边画一张明信片。",
        "**Morning** Follow the bamboo path to Tenryu-ji.\n\n**Later** Sketch Togetsukyo Bridge.",
      ), itinerary);
    const center = note([440, 410, 351, 156], copy("第三天 · 市中心的厨房", "Day 3 · The downtown kitchen"),
      copy(
        "**上午**　在锦市场挑些点心带回去。\n\n**午后**　回住处取行李，给车站留足时间。",
        "**Morning** Pick up sweets at Nishiki Market.\n\n**Afternoon** Collect bags and leave time for the station.",
      ), itinerary);
    const rainy = note([875, 0, 340, 268], copy("下雨就换成室内半日", "A rainy half-day indoors"),
      copy(
        "把岚山留给晴天。若赶上下雨，先去京都文化博物馆，再沿三条通找一家喫茶店。\n\n**随身带**　一本小速写本，记下窗边的杯子和路过的雨伞。",
        "Save Arashiyama for clear skies. Visit the Museum of Kyoto and find a small coffee shop along Sanjo Street.\n\n**Pack** A pocket sketchbook for the cup by the window and the umbrellas going by.",
      ));
    const tasks = checklist([875, 290, 340, 296], copy("出发前一天", "The day before departure"),
      copy(
        "- [x] 订好车站附近的住处\n- [x] 存好酒店的日文地址\n- [ ] 标记三天的步行路线\n- [ ] 确认博物馆休馆日\n- [ ] 给相机充电，装好折伞",
        "- [x] Book a room by the station\n- [x] Save the address in Japanese\n- [ ] Mark the three walking routes\n- [ ] Check museum closing days\n- [ ] Charge camera, pack umbrella",
      ));
    const budget = note([1279, 0, 341, 586], copy("随身账本 · 每人预算", "Pocket ledger · Per person"),
      copy(
        "**计划带多少？**　住宿和往返车票另算。下表是自己的消费上限，单位为日元。\n\n| 项目 | 三天合计 |\n| --- | ---: |\n| 市内交通 | 3,000 |\n| 正餐和早饭 | 12,000 |\n| 门票和展览 | 4,000 |\n| 喫茶和点心 | 3,000 |\n| 伴手礼 | 5,000 |\n| 机动金 | 3,000 |\n| **总计** | **30,000** |\n\n**如果下雨**　临时打车先从机动金里扣。\n\n**每晚回住处**　拍下收据，把余额写在当天的明信片背面。",
        "**Spending cap** Three days in yen, excluding the hotel and the trip to Kyoto.\n\n| Item | JPY |\n| --- | ---: |\n| Local transit | 3,000 |\n| Meals | 12,000 |\n| Admissions | 4,000 |\n| Coffee and snacks | 3,000 |\n| Gifts | 5,000 |\n| Reserve | 3,000 |\n| **Total** | **30,000** |\n\n**Rainy days** Take cab fares out of the reserve.\n\n**Each night** Photograph receipts. Write the balance on the back of the day’s postcard.",
      ));
    const postcard = note([0, 610, 356, 210], copy("随身任务 · 三张明信片", "Three postcards to sketch"),
      copy(
        "第一张只画屋檐，第二张只画水纹，第三张画一只装点心的纸袋。\n\n**小约定**　每张只用两种颜色，留一半空白写字。",
        "Draw rooflines on the first card, ripples on the second and a paper bag of sweets on the third.\n\n**One rule** Use only two colors. Leave half the card blank for a message.",
      ));
    const words = note([420, 610, 391, 210], copy("背面写什么？", "What goes on the back?"),
      copy(
        "记下一种手机拍不到的东西。\n\n东山石阶上的木屐声，风吹过竹林时的停顿，或者刚拆开点心纸袋的那一刻。",
        "Write down one thing a phone camera would miss.\n\nWooden clogs on stone steps, a pause in the rustle of bamboo or the first scent of sweets as the bag opens.",
      ));
    const album = note([875, 610, 745, 210], copy("回家后 · 做一页旅行手账", "Back home · A spread for the travel journal"),
      copy(
        "**左页**　按三天的顺序贴好明信片，在每一张下方写下当时的声音和天气。\n\n**右页**　贴车票和一张最喜欢的收据，用铅笔连到当天的画。把没来得及去的地方写在页角。\n\n**留给下一次**　如果只剩半天，还会回到哪条街？",
        "**Left page** Paste the postcards in order. Under each one, note the sounds and the weather.\n\n**Right page** Add tickets and a favorite receipt. Draw a line to the sketch from that day. Save a corner for places you missed.\n\n**For next time** With only half a day, which street would you revisit?",
      ));
    connect(guide, east);
    connect(guide, west);
    connect(guide, center);
    connect(west, rainy);
    connect(center, tasks);
    connect(rainy, budget);
    connect(tasks, budget);
    connect(postcard, words);
    connect(words, album);
  }

  const layout: Layout = { type: "layout.patch", boardId, placements, relations };
  return { sources, layout };
}
