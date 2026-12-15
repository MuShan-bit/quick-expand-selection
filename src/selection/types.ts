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
  subword: boolean;
  sentence: boolean;
  line: boolean;
  list: boolean;
  blockquote: boolean;
  table: boolean;
  code: boolean;
  latex: boolean;
  heading: boolean;
}

export type HeadingTrailingBlankLinesStrategy = "include" | "exclude" | "two-stage";

export interface CustomPairDelimiter {
  open: string;
  close: string;
}

export interface SelectionOptions {
  structuredShrink: boolean;
  headingTrailingBlankLines: HeadingTrailingBlankLinesStrategy;
  customPairs: string;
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

export interface FrontmatterPropertyNode {
  startLine: number;
  endLine: number;
  range: TextRange;
  valueRange: TextRange | null;
}

export interface FrontmatterContext {
  range: TextRange;
  contentRange: TextRange | null;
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
  trimmedRange: TextRange;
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

export interface BlockquoteBlockNode {
  index: number;
  depth: number;
  startLine: number;
  endLine: number;
  isCallout: boolean;
  parentBlockIndex: number | null;
}

export interface BlockquoteLineInfo {
  quoteDepth: number;
  prefixLength: number;
  blockIndex: number;
}

export interface BlockquoteStructure {
  blocks: BlockquoteBlockNode[];
  lineInfos: Array<BlockquoteLineInfo | null>;
}

export interface TableCellNode {
  contentRange: TextRange | null;
  withPipesRange: TextRange;
}

export interface TableRowNode {
  tableIndex: number;
  lineIndex: number;
  quoteDepth: number;
  prefixLength: number;
  cells: TableCellNode[];
}

export interface TableBlockNode {
  index: number;
  startLine: number;
  endLine: number;
  quoteDepth: number;
}

export interface TableStructure {
  tables: TableBlockNode[];
  lineToRow: Array<TableRowNode | null>;
}

export interface DocumentContext {
  readonly text: string;
  readonly lines: LineInfo[];
  readonly fences: FenceContext[];
  readonly frontmatter: FrontmatterContext | null;
  frontmatterProperties?: FrontmatterPropertyNode[];
  inlineCodeSpans?: InlineCodeSpan[];
  obsidianComments?: ObsidianCommentRange[];
  latexRanges?: TextRange[];
  headings?: HeadingContext[];
  listStructure?: ListStructure;
  blockquoteStructure?: BlockquoteStructure;
  tableStructure?: TableStructure;
  readonly lineGraphemes: Map<number, GraphemeRange[]>;
}

export const DEFAULT_RULES: SelectionRules = {
  whitespace: true,
  punctuation: true,
  pairs: true,
  subword: false,
  sentence: false,
  line: true,
  list: true,
  blockquote: true,
  table: true,
  code: true,
  latex: true,
  heading: true
};

export const DEFAULT_SELECTION_OPTIONS: SelectionOptions = {
  structuredShrink: false,
  headingTrailingBlankLines: "include",
  customPairs: ""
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

export function getDefaultSelectionOptions(): SelectionOptions {
  return { ...DEFAULT_SELECTION_OPTIONS };
}

export function isHeadingTrailingBlankLinesStrategy(
  value: unknown
): value is HeadingTrailingBlankLinesStrategy {
  return value === "include" || value === "exclude" || value === "two-stage";
}

export function normalizeSelectionOptions(
  input?: Partial<Record<keyof SelectionOptions, unknown>> | null
): SelectionOptions {
  const options = getDefaultSelectionOptions();
  if (!input) return options;
  if (typeof input.structuredShrink === "boolean") {
    options.structuredShrink = input.structuredShrink;
  }
  if (isHeadingTrailingBlankLinesStrategy(input.headingTrailingBlankLines)) {
    options.headingTrailingBlankLines = input.headingTrailingBlankLines;
  }
  if (typeof input.customPairs === "string") {
    options.customPairs = input.customPairs;
  }
  return options;
}

export function parseCustomPairs(raw?: string | null): CustomPairDelimiter[] {
  if (!raw || typeof raw !== "string") return [];
  const entries = raw.split(/[,;\n\r]+/u);
  const seen = new Set<string>();
  const pairs: CustomPairDelimiter[] = [];

  for (const rawEntry of entries) {
    const entry = rawEntry.trim();
    if (!entry) continue;

    let open = "";
    let close = "";
    const ellipsisMatch = entry.match(/^(.+?)(?:\.\.\.|…)(.+)$/u);
    if (ellipsisMatch) {
      open = ellipsisMatch[1].trim();
      close = ellipsisMatch[2].trim();
    } else {
      const parts = entry.split(/\s+/u).filter(Boolean);
      if (parts.length === 2) {
        open = parts[0];
        close = parts[1];
      }
    }

    if (!open || !close || /[\r\n]/u.test(open) || /[\r\n]/u.test(close)) continue;
    const key = `${open}\0${close}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ open, close });
  }

  // Prefer longer delimiters first so e.g. `{{...}}` / `<%...%>` are checked alongside `{...}` / `<...>`
  pairs.sort((a, b) => b.open.length + b.close.length - (a.open.length + a.close.length));
  return pairs;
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
