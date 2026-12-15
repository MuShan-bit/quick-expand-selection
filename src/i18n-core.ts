import type { HeadingTrailingBlankLinesStrategy, SelectionRules } from "./selection";

export interface LocaleStrings {
  commands: {
    expandSelection: string;
    shrinkSelection: string;
  };
  rules: Record<keyof SelectionRules, { name: string; description: string }>;
  settings: {
    heading: string;
    advancedHeading: string;
    descriptionName: string;
    description: string;
    aliases: string[];
    structuredShrink: string;
    structuredShrinkDescription: string;
    headingTrailingBlankLines: string;
    headingTrailingBlankLinesDescription: string;
    headingTrailingBlankLinesOptions: Record<HeadingTrailingBlankLinesStrategy, string>;
    customPairs: string;
    customPairsDescription: string;
    customPairsPlaceholder: string;
    resetHistory: string;
    resetHistoryDescription: string;
    resetButton: string;
  };
  notices: {
    expansionHistoryReset: string;
  };
}

const en: LocaleStrings = {
  commands: {
    expandSelection: "Expand selection",
    shrinkSelection: "Shrink selection"
  },
  rules: {
    whitespace: { name: "Whitespace", description: "Treat consecutive spaces, line breaks, and tabs as expansion boundaries." },
    punctuation: { name: "Punctuation and symbols", description: "Treat adjacent punctuation and symbols as intermediate expansion boundaries." },
    pairs: { name: "Pairs and inline syntax", description: "Expand inner-then-outer across paired brackets, quotes, links, embeds, comments, tags, and Markdown inline formatting." },
    subword: { name: "Subwords (CamelCase / snake_case)", description: "Select individual subwords inside CamelCase, PascalCase, and snake_case identifiers before expanding to the full word." },
    sentence: { name: "Sentences", description: "Expand to the enclosing sentence before expanding to the full line or paragraph." },
    line: { name: "Paragraphs and lines", description: "Expand to the current line, then to consecutive paragraphs." },
    list: { name: "List hierarchy", description: "Within a list, expand through list-item content and then the current list block." },
    blockquote: { name: "Blockquotes and callouts", description: "Expand through blockquote line content, callout body, and nested blockquote blocks." },
    table: { name: "Tables", description: "Within a Markdown table, expand through cell content, cell with pipes, table row, and full table." },
    code: { name: "Code blocks", description: "Use IDE-style expansion inside fenced code blocks, including the whole code block." },
    latex: { name: "LaTeX", description: "Recognize inline math, \\(...\\), \\[...\\], and $...$." },
    heading: { name: "Heading hierarchy", description: "Expand the current heading, then the content under that heading." }
  },
  settings: {
    heading: "Expansion rules",
    advancedHeading: "Advanced behavior",
    descriptionName: "About",
    description: "Expand and shrink selection commands appear in Obsidian's Hotkeys settings. The rules below affect their expansion order.",
    aliases: ["Expansion rules", "Selection range"],
    structuredShrink: "Structured shrink without history",
    structuredShrinkDescription: "When shrinking a manual selection with no expansion history, peel inward by one structural layer before collapsing to the cursor.",
    headingTrailingBlankLines: "Heading section trailing blank lines",
    headingTrailingBlankLinesDescription: "Choose whether expanding a heading section includes blank lines before the next heading.",
    headingTrailingBlankLinesOptions: {
      include: "Include trailing blank lines (default)",
      exclude: "Exclude trailing blank lines",
      "two-stage": "Two-stage (exclude first, then include)"
    },
    customPairs: "Custom paired delimiters",
    customPairsDescription: "Additional delimiter pairs separated by commas or newlines (e.g. <...>, {{...}}, ::...::, <%...%>).",
    customPairsPlaceholder: "<...>, {{...}}, ::...::",
    resetHistory: "Reset expansion history",
    resetHistoryDescription: "Clear the expansion history for the current editor.",
    resetButton: "Reset"
  },
  notices: {
    expansionHistoryReset: "Expansion history reset."
  }
};

const zhCn: LocaleStrings = {
  commands: {
    expandSelection: "扩选文本",
    shrinkSelection: "缩选文本"
  },
  rules: {
    whitespace: { name: "空白字符", description: "将连续空格、换行和制表符作为扩选边界。" },
    punctuation: { name: "标点和符号", description: "将相邻标点与符号作为中间扩选边界。" },
    pairs: { name: "成对符号与行内语法", description: "由内到外扩选成对括号、引号、链接、双链嵌入、注释、嵌套标签及 Markdown 行内格式。" },
    subword: { name: "子词（CamelCase / snake_case）", description: "在驼峰与下划线标识符中先选中单个子词，再扩选到完整标识符。" },
    sentence: { name: "句子层级", description: "在扩选到整行或整段之前，先选中当前所在的句子。" },
    line: { name: "段落和整行", description: "扩选到当前行，再扩选到连续的段落。" },
    list: { name: "列表层级", description: "在列表中依次扩选列表项内容、当前列表块。" },
    blockquote: { name: "引用块与 Callout", description: "在引用块与 Obsidian Callout 中依次扩选行内容、Callout 正文及嵌套引用块。" },
    table: { name: "表格", description: "在 Markdown 表格中依次扩选单元格内容、含竖线单元格、表格行与完整表格。" },
    code: { name: "代码段", description: "在 fenced code block 内按 IDE 风格扩选，并支持整个代码段。" },
    latex: { name: "LaTeX", description: "识别行级数学环境、\\(...\\)、\\[...\\] 和 $...$。" },
    heading: { name: "标题层级", description: "在标题中扩选当前标题，再扩选到该标题的内容区域。" }
  },
  settings: {
    heading: "扩选规则",
    advancedHeading: "高级行为",
    descriptionName: "说明",
    description: "扩选和缩选命令会出现在 Obsidian 的快捷键设置中。下面的规则会影响扩选顺序。",
    aliases: ["扩选规则", "选择范围"],
    structuredShrink: "无历史时结构化缩选",
    structuredShrinkDescription: "对手动选中的文本直接执行缩选且无扩选历史时，先向内剥离一层结构，再在无更小结构时折叠回光标。",
    headingTrailingBlankLines: "标题章节尾部空行策略",
    headingTrailingBlankLinesDescription: "控制扩选标题章节时是否包含下一个标题之前的尾部空行。",
    headingTrailingBlankLinesOptions: {
      include: "包含尾部空行（默认）",
      exclude: "不包含尾部空行",
      "two-stage": "两段式（先不含尾部空行，再包含）"
    },
    customPairs: "自定义成对定界符",
    customPairsDescription: "使用逗号或换行分隔额外的成对符号（例如 <...>、{{...}}、::...::、<%...%>）。",
    customPairsPlaceholder: "<...>, {{...}}, ::...::",
    resetHistory: "重置扩选历史",
    resetHistoryDescription: "清除当前编辑器中的扩选层级记录。",
    resetButton: "重置"
  },
  notices: {
    expansionHistoryReset: "已重置扩选历史"
  }
};

const zhTw: LocaleStrings = {
  commands: {
    expandSelection: "擴大選取文字",
    shrinkSelection: "縮小選取文字"
  },
  rules: {
    whitespace: { name: "空白字元", description: "將連續空格、換行與定位字元作為擴大選取邊界。" },
    punctuation: { name: "標點與符號", description: "將相鄰標點與符號作為中間擴大選取邊界。" },
    pairs: { name: "成對符號與行內語法", description: "由內到外擴大選取成對括號、引號、連結、雙向連結嵌入、註解、巢狀標籤與 Markdown 行內格式。" },
    subword: { name: "子詞（CamelCase / snake_case）", description: "在駝峰與底線識別字中先選取單一子詞，再擴大到完整識別字。" },
    sentence: { name: "句子層級", description: "在擴大到整行或整段之前，先選取目前所在的句子。" },
    line: { name: "段落與整行", description: "先擴大選取到目前這一行，再擴大到連續段落。" },
    list: { name: "清單層級", description: "在清單中依序擴大選取清單項目內容與目前清單區塊。" },
    blockquote: { name: "引用區塊與 Callout", description: "在引用區塊與 Obsidian Callout 中依序擴大選取行內容、Callout 正文與巢狀引用區塊。" },
    table: { name: "表格", description: "在 Markdown 表格中依序擴大選取儲存格內容、含直線儲存格、表格列與完整表格。" },
    code: { name: "程式碼區塊", description: "在圍欄程式碼區塊內依 IDE 風格擴大選取，並支援整個程式碼區塊。" },
    latex: { name: "LaTeX", description: "辨識行內數學公式、\\(...\\)、\\[...\\] 與 $...$。" },
    heading: { name: "標題層級", description: "在標題中先選取目前標題，再擴大到該標題的內容區域。" }
  },
  settings: {
    heading: "擴大選取規則",
    advancedHeading: "進階行為",
    descriptionName: "說明",
    description: "擴大選取與縮小選取命令會出現在 Obsidian 的快速鍵設定中。下方規則會影響擴大選取順序。",
    aliases: ["擴大選取規則", "選取範圍"],
    structuredShrink: "無紀錄時結構化縮小選取",
    structuredShrinkDescription: "對手動選取的文字直接縮小選取且無擴大紀錄時，先向內剝離一層結構，無更小結構時再摺疊回游標。",
    headingTrailingBlankLines: "標題章節尾端空行策略",
    headingTrailingBlankLinesDescription: "控制擴大選取標題章節時是否包含下一個標題之前的尾端空行。",
    headingTrailingBlankLinesOptions: {
      include: "包含尾端空行（預設）",
      exclude: "不包含尾端空行",
      "two-stage": "兩段式（先不含尾端空行，再包含）"
    },
    customPairs: "自訂成對定界符號",
    customPairsDescription: "使用逗號或換行分隔額外的成對符號（例如 <...>、{{...}}、::...::、<%...%>）。",
    customPairsPlaceholder: "<...>, {{...}}, ::...::",
    resetHistory: "重設擴大選取紀錄",
    resetHistoryDescription: "清除目前編輯器中的擴大選取層級紀錄。",
    resetButton: "重設"
  },
  notices: {
    expansionHistoryReset: "已重設擴大選取紀錄。"
  }
};

const SIMPLIFIED_CHINESE_REGIONS = new Set(["cn", "sg", "my"]);
const TRADITIONAL_CHINESE_REGIONS = new Set(["tw", "hk", "mo"]);

export function getLocaleStringsForLanguage(rawLanguage: string): LocaleStrings {
  const normalized = (typeof rawLanguage === "string" ? rawLanguage : "").trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) {
    return en;
  }

  const [primary, ...rest] = normalized.split("-").filter(Boolean);
  if (primary !== "zh") {
    return en;
  }

  // Stop before BCP-47 singleton extension / private-use subtags (e.g. "-u-", "-x-").
  const coreSubtags: string[] = [];
  for (const subtag of rest) {
    if (subtag.length === 1) {
      break;
    }
    coreSubtags.push(subtag);
  }

  if (coreSubtags.length === 0) {
    return zhCn;
  }

  // Explicit BCP-47 script subtag takes precedence over region subtag.
  if (coreSubtags.includes("hant")) {
    return zhTw;
  }
  if (coreSubtags.includes("hans")) {
    return zhCn;
  }

  if (coreSubtags.some((subtag) => TRADITIONAL_CHINESE_REGIONS.has(subtag))) {
    return zhTw;
  }
  if (coreSubtags.some((subtag) => SIMPLIFIED_CHINESE_REGIONS.has(subtag))) {
    return zhCn;
  }

  return en;
}
