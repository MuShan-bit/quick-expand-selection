export interface TextPosition {
  line: number;
  ch: number;
}

export interface TextRange {
  from: number;
  to: number;
}

export interface SelectionRules {
  whitespace: boolean;
  punctuation: boolean;
  pairs: boolean;
  line: boolean;
  list: boolean;
  code: boolean;
  latex: boolean;
  heading: boolean;
}

export interface SelectionState {
  anchor: number;
  head: number;
}

export interface GraphemeRange {
  from: number;
  to: number;
  segment: string;
}

export interface LineInfo {
  start: number;
  end: number;
  text: string;
}

export interface FenceContext {
  range: TextRange;
  contentRange: TextRange | null;
  startLine: number;
  endLine: number;
  language: string;
}

export interface FrontmatterContext {
  range: TextRange;
  bodyRange: TextRange | null;
  endLine: number;
}

export interface InlineCodeSpan {
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
}

export interface ObsidianCommentRange {
  from: number;
  to: number;
  innerRange: TextRange | null;
  isMultiline: boolean;
}

export interface HeadingContext {
  line: number;
  level: number;
  range: TextRange;
  parentIndex: number;
}

export interface ListItemNode {
  index: number;
  startLine: number;
  ownEndLine: number;
  lastOwnLine: number;
  hasChildList: boolean;
  indentWidth: number;
  markerStart: number;
  contentStart: number;
  blockIndex: number;
  parentItemIndex: number | null;
}

export interface ListBlockNode {
  index: number;
  indentWidth: number;
  markerType: string;
  startLine: number;
  endLine: number;
  parentItemIndex: number | null;
}

export interface ListStructure {
  items: ListItemNode[];
  blocks: ListBlockNode[];
  lineToItemIndex: Array<number | null>;
}

export interface DocumentContext {
  readonly text: string;
  readonly lines: LineInfo[];
  readonly fences: FenceContext[];
  readonly frontmatter: FrontmatterContext | null;
  inlineCodeSpans?: InlineCodeSpan[];
  obsidianComments?: ObsidianCommentRange[];
  latexRanges?: TextRange[];
  headings?: HeadingContext[];
  listStructure?: ListStructure;
  readonly lineGraphemes: Map<number, GraphemeRange[]>;
}

export const DEFAULT_RULES: SelectionRules = {
  whitespace: true,
  punctuation: true,
  pairs: true,
  line: true,
  list: true,
  code: true,
  latex: true,
  heading: true
};

export function getSelectionRange(selection: SelectionState): TextRange {
  return {
    from: Math.min(selection.anchor, selection.head),
    to: Math.max(selection.anchor, selection.head)
  };
}

export function getDefaultSelectionRules(): SelectionRules {
  return { ...DEFAULT_RULES };
}

export function normalizeSelectionRules(
  input?: Partial<Record<keyof SelectionRules, unknown>> | null
): SelectionRules {
  const rules = getDefaultSelectionRules();
  if (!input) return rules;
  for (const key of Object.keys(rules) as Array<keyof SelectionRules>) {
    const value = input[key];
    if (typeof value === "boolean") {
      rules[key] = value;
    }
  }
  return rules;
}
