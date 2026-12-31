import type { Command, Placement, Relation } from "../../core/domain.ts";

type NewSource = Extract<Command["action"], { type: "source.create" }>;
type Layout = Extract<Command["action"], { type: "layout.patch" }>;

export function buildLunarExample(boardId: string, coverId: string, language: "zh" | "en" = "zh") {
  // Use the language recorded on the command, even if the interface changed after the click.
  const copy = (zh: string, en: string) => language === "en" ? en : zh;
  const id = () => globalThis.crypto.randomUUID();
  const sources: NewSource[] = [];
  const placements: Placement[] = [];
  const relations: Relation[] = [];
  const frameId = id();
  placements.push({
    id: frameId, boardId, sourceId: "", x: 402, y: 0, w: 358, h: 476,
    frame: { schemaVersion: 1, title: copy("选题会 · 两条线索", "Two story ideas") },
  });

  function card(
    content: Pick<NewSource, "kind" | "title" | "text" | "link">,
    geometry: Pick<Placement, "x" | "y" | "w" | "h" | "frameId">,
  ) {
    const sourceId = id();
    const placementId = id();
    sources.push({ type: "source.create", id: sourceId, ...content });
    placements.push({ id: placementId, boardId, sourceId, ...geometry });
    return placementId;
  }

  const url = "https://science.nasa.gov/moon/moon-phases/";
  const title = copy("月亮为什么会变形？", "Why does the Moon change shape?");
  const reference = card({
    kind: "link", title, text: url,
    link: {
      schemaVersion: 2, originalUrl: url, siteName: "NASA Science", title,
      description: copy(
        "录音前翻一翻 NASA 的月相图。把太阳、地球和月球的位置画下来，试着用一盏灯和一颗橙子讲清月相。",
        "Sketch the Sun, Earth and Moon from NASA’s diagram. Then try explaining the phases with a desk lamp and an orange.",
      ),
      status: "ready", quality: "complete", previewSource: copy("月球来信 · 示例资料", "Moon Mail · Sample source"),
      manualCoverId: coverId,
    },
  }, { x: 0, y: 13, w: 338, h: 450 });

  const letter = card({
    kind: "note", title: copy("听众来信 · 小满", "Listener mail · Xiaoman"),
    text: copy(
      "“周二放学的时候，月亮就挂在操场上。它白天也上班吗？”\n\n**开场**　留三秒放学铃声，再念这封信。",
      "“I saw the Moon over the playground after school. Does it work days too?”\n\n**Opening** Let the bell ring for three seconds, then read the letter.",
    ),
  }, { x: 424, y: 68, w: 314, h: 178, frameId });
  const idea = card({
    kind: "note", title: copy("录音实验 · 一颗橙子", "Studio experiment · An orange"),
    text: copy(
      "关掉顶灯，让台灯照着橙子。手臂伸直，拿着它慢慢转一圈。\n\n**追问**　从你的角度看，亮着的那部分怎么变？",
      "Shine a lamp on an orange. Hold it at arm’s length and turn slowly.\n\n**Ask** How much of the bright side can you see now?",
    ),
  }, { x: 424, y: 266, w: 314, h: 188, frameId });

  const outline = card({
    kind: "note", title: copy("月球来信 · 第 01 期", "Moon Mail · Episode 01"),
    text: copy(
      "**为什么白天也能看见月亮？**\n\n| 时间 | 节目分段 |\n| --- | --- |\n| 00:00 | 操场上的月亮 |\n| 01:30 | 用橙子演示月相 |\n| 05:00 | 邀请听众记录一周月相 |",
      "**Why is the Moon out in daylight?**\n\n| Time | Segment |\n| --- | --- |\n| 00:00 | Over the playground |\n| 01:30 | An orange in orbit |\n| 05:00 | Seven nights of sketches |",
    ),
  }, { x: 824, y: 0, w: 342, h: 252 });
  const checklist = card({
    kind: "checklist", title: copy("录制前的清单", "Before we record"),
    text: copy(
      "- [x] 选好听众来信\n- [ ] 录一段放学铃声\n- [ ] 准备台灯和橙子\n- [ ] 附上月相图的链接",
      "- [x] Pick a listener’s letter\n- [ ] Record the school bell\n- [ ] Bring a lamp and an orange\n- [ ] Link to the Moon phase chart",
    ),
  }, { x: 824, y: 268, w: 342, h: 208 });

  const edit = card({
    kind: "note", title: copy("剪辑台本 · 耳机试听版", "Editing script · Headphone check"),
    text: copy(
      "**第一轨放人声，第二轨留给操场。**\n\n| 时间码 | 剪辑动作 |\n| --- | --- |\n| 00:03 | 铃声渐弱，接小满的提问 |\n| 00:18 | 停一拍，让听众猜答案 |\n| 01:27 | 保留台灯开关的咔哒声 |\n| 03:40 | 剪掉换手时的碰麦声 |\n| 05:22 | 用远处的球声收尾 |\n\n**还要补录**\n\n转动橙子时加一句方向提示。闭上眼睛试听一遍，看看能不能跟着做。",
      "**Voice on track 1, playground on track 2.**\n\n| Cue | Edit |\n| --- | --- |\n| 00:03 | Fade bell into Xiaoman’s question |\n| 00:18 | Pause for a guess |\n| 01:27 | Keep the click of the lamp |\n| 03:40 | Cut the bump on the mic |\n| 05:22 | End on a distant ball bouncing |\n\n**Pickups**\n\nSay which way to turn the orange. Listen back with your eyes closed. Can you follow along?",
    ),
  }, { x: 1230, y: 0, w: 380, h: 476 });

  const audience = id();
  placements.push({
    id: audience, boardId, sourceId: "", x: 0, y: 500, w: 760, h: 300,
    frame: { schemaVersion: 1, title: copy("听众互动 · 七天观月", "Seven nights of sketches") },
  });
  const invitation = card({
    kind: "note", title: copy("片尾邀请 · 寄一张月亮", "Sign-off · Send us a Moon"),
    text: copy(
      "每天放学后，在同一扇窗前画一小格天空。用屋顶作记号，画下月亮的形状和位置。\n\n**没找到也算一次。** 那天的格子里，你想画什么？",
      "Draw one tiny sky from the same window after school each day. Use the roof to mark where you saw the Moon.\n\n**No Moon today?** What would you draw in that box?",
    ),
  }, { x: 22, y: 564, w: 316, h: 214, frameId: audience });
  const responses = card({
    kind: "note", title: copy("下一期 · 拼一张天空地图", "Next episode · A map of the sky"),
    text: copy(
      "把来信按观测时间排好，挑出同一天、不同城市的两幅画。\n\n**回信时问**　你是先看见了月亮，还是先看见了屋顶上的那只猫？",
      "Sort the sketches by time. Pick two from the same day in different cities.\n\n**Write back** Which did you spot first, the Moon or that cat on the roof?",
    ),
  }, { x: 424, y: 564, w: 314, h: 214, frameId: audience });
  const description = card({
    kind: "note", title: copy("节目简介 · 发布稿", "Episode notes · Final copy"),
    text: copy(
      "## 放学了，月亮还没下班\n\n小满的信里画着一个篮球架，篮筐旁边还有一只白色的弯钩。太阳明明没落山，月亮怎么先来了？\n\n这一期，厨房变成了小小的天文馆。找一颗橙子、一盏台灯，再借一双好奇的眼睛。听到开关响，就跟我们一起转动手里的小月球。\n\n**本周来信**　寄来你画的七格天空吧。下一期，我们把不同城市的月亮拼在一起。",
      "## School’s out. The Moon is still on duty.\n\nXiaoman drew a basketball hoop with a white crescent hanging beside it. The Sun hasn’t set yet. What’s the Moon doing here so early?\n\nThis week we’re turning the kitchen into a tiny planetarium. Grab an orange, a desk lamp and a pair of curious eyes. When you hear the click, turn your little Moon along with us.\n\n**Send us your seven skies.** Next time, we’ll put Moons from different cities side by side.",
    ),
  }, { x: 824, y: 500, w: 786, h: 300 });

  for (const [from, to] of [
    [reference, letter], [reference, idea], [letter, outline], [idea, checklist],
    [outline, edit], [checklist, edit], [invitation, responses], [responses, description],
  ]) {
    relations.push({ id: id(), boardId, from, to, fromPort: "out", toPort: "in" });
  }
  const layout: Layout = { type: "layout.patch", boardId, placements, relations };
  return { sources, layout };
}
