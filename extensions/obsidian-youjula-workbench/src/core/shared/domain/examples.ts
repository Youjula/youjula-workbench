import { tr } from "../../../shared/index.ts";

// yj-patch: domain:exampleCatalog
type Labels = [title: string, role: string, description: string];

// Keys and deep links remain stable. Resolve the labels when the picker renders.
function example<K extends string>(key: K, zh: Labels, en: Labels) {
  return {
    key,
    get title() { return tr(zh[0], en[0]); },
    get role() { return tr(zh[1], en[1]); },
    get description() { return tr(zh[2], en[2]); },
  };
}

export const EXAMPLES = [
  example("lunar-podcast",
    ["月球来信", "播客创作者", "把听众来信、月相实验和录制清单串成一期节目。"],
    ["Moon Mail", "Podcaster", "Turn a listener’s question into a hands-on episode about the Moon."]),
  example("product-launch",
    ["新功能上线", "产品经理", "从用户反馈出发，确定离线收藏的范围和上线条件。"],
    ["Offline Reading", "Product manager", "Use commuter feedback to plan a pilot for offline reading."]),
  example("design-studio",
    ["海岸咖啡品牌", "视觉设计师", "为海边小店定下字标、配色和外带杯打样方案。"],
    ["Coast Coffee", "Visual designer", "Test a seaside café’s new logo and colors on a cup sleeve."]),
  example("research",
    ["城市夜间照明", "研究生", "把文献线索转成研究问题，设计一次街区夜间观察。"],
    ["City Lights at Night", "Graduate student", "Turn a lighting study into a plan for a riverside field walk."]),
  example("travel",
    ["京都三日行", "旅行者", "按街区排好三天的路线，留出下雨时的备选计划。"],
    ["Three Days in Kyoto", "Traveler", "Explore one district a day and keep a rainy-day route handy."]),
] as const;

export type ExampleKey = (typeof EXAMPLES)[number]["key"];
