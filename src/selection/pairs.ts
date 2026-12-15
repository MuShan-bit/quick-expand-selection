import type {
  DocumentContext,
  FenceContext,
  FrontmatterContext,
  InlineCodeSpan,
  LineInfo,
  TextRange
} from "./types";
import {
  getLines,
  isBlankLine,
  isEscaped,
  isWhitespace,
  lineStart,
  pushPairWithInner,
  rangeContains,
  sortRangesInnermostFirst
} from "./utils";
import { getCodePointAt, getCodePointBefore, isWord } from "./word";
import { isLineInsideFence } from "./code";
import { isLineInsideFrontmatter } from "./document";
import { ATX_HEADING_LINE } from "./heading";
import { getListInfo, getVisualIndentWidth, THEMATIC_BREAK_LINE } from "./list";

const ANY_LIST_ITEM_MARKER = /^( {0,3})(?:([-+*])|(\d{1,9})([.)]))(?:([ \t]+)(.*)|()$)$/u;
const INTERRUPTING_LIST_MARKER = /^ {0,3}(?:[-+*]|1[.)])[ \t]+\S/u;
const BLOCKQUOTE_PREFIX = /^ {0,3}>[ \t]?/u;
const THEMATIC_OR_SETEXT_LINE =
  /^ {0,3}(?:=+[ \t]*|-+[ \t]*|(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u;

const HTML_BLOCK_TYPE1_START = /^ {0,3}<(pre|script|style|textarea)(?:[\s>]|$)/iu;
const HTML_BLOCK_TYPE1_END = /<\/(?:pre|script|style|textarea)>/iu;
const HTML_BLOCK_TYPE2_START = /^ {0,3}<!--/u;
const HTML_BLOCK_TYPE3_START = /^ {0,3}<\?/u;
const HTML_BLOCK_TYPE4_START = /^ {0,3}<![a-z]/iu;
const HTML_BLOCK_TYPE5_START = /^ {0,3}<!\[CDATA\[/u;
const HTML_BLOCK_TYPE6_START =
  /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$)/iu;

type HtmlBlockType = 1 | 2 | 3 | 4 | 5 | 6;

interface ListRunFrame {
  quoteDepth: number;
  itemIndent: number;
  contentIndent: number;
  markerType: string;
}

interface ParsedListItemMarker {
  itemIndent: number;
  contentIndent: number;
  markerType: string;
  isOrdered: boolean;
  orderedNumber: number;
  hasContent: boolean;
}

function getLeadingIndentWidth(lineText: string): number {
  const match = lineText.match(/^[ \t]*/u);
  return getVisualIndentWidth(match ? match[0] : "");
}

function parseListItemMarkerAtIndent(
  lineText: string,
  baseIndent = 0
): ParsedListItemMarker | null {
  if (THEMATIC_BREAK_LINE.test(lineText)) return null;
  const match = lineText.match(ANY_LIST_ITEM_MARKER);
  if (!match) return null;
  const leadingSpaces = match[1] ?? "";
  const bullet = match[2];
  const digits = match[3];
  const orderedDelim = match[4];
  const spacesAfter = match[5] ?? "";
  const rest = match[6] ?? "";
  const itemIndent = baseIndent + leadingSpaces.length;
  const markerText = bullet ?? `${digits}${orderedDelim}`;
  const hasContent = /\S/u.test(rest);
  // CommonMark: empty list item or marker followed by >=5 spaces gives contentIndent = itemIndent + marker + 1
  const spaceWidth = hasContent
    ? Math.min(getVisualIndentWidth(spacesAfter), 4)
    : 1;
  const contentIndent = itemIndent + markerText.length + Math.max(1, spaceWidth);
  return {
    itemIndent,
    contentIndent,
    markerType: bullet ?? orderedDelim ?? "",
    isOrdered: bullet === undefined,
    orderedNumber: digits !== undefined ? Number(digits) : 0,
    hasContent
  };
}

function detectHtmlBlockStart(innerText: string): HtmlBlockType | null {
  if (HTML_BLOCK_TYPE1_START.test(innerText)) return 1;
  if (HTML_BLOCK_TYPE2_START.test(innerText)) return 2;
  if (HTML_BLOCK_TYPE3_START.test(innerText)) return 3;
  if (HTML_BLOCK_TYPE4_START.test(innerText)) return 4;
  if (HTML_BLOCK_TYPE5_START.test(innerText)) return 5;
  if (HTML_BLOCK_TYPE6_START.test(innerText)) return 6;
  return null;
}

function isHtmlBlockEndLine(type: HtmlBlockType, innerText: string): boolean {
  switch (type) {
    case 1:
      return HTML_BLOCK_TYPE1_END.test(innerText);
    case 2:
      return innerText.includes("-->");
    case 3:
      return innerText.includes("?>");
    case 4:
      return innerText.includes(">");
    case 5:
      return innerText.includes("]]>");
    case 6:
      return false;
  }
}

function hasUnescapedPipe(lineText: string): boolean {
  for (let i = 0; i < lineText.length; i += 1) {
    if (lineText[i] === "|" && !isEscaped(lineText, i)) return true;
  }
  return false;
}

function countGfmTableCells(lineText: string): number {
  const trimmed = lineText.trim();
  if (!trimmed) return 0;
  let pipeCount = 0;
  let parts = 1;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "|" && !isEscaped(trimmed, i)) {
      pipeCount += 1;
      parts += 1;
    }
  }
  if (pipeCount === 0) return 0;
  if (trimmed.startsWith("|")) parts -= 1;
  if (trimmed.endsWith("|") && !isEscaped(trimmed, trimmed.length - 1)) parts -= 1;
  return Math.max(0, parts);
}

function getGfmTableDelimiterColumns(lineText: string): number {
  const trimmed = lineText.trim();
  if (!trimmed || !trimmed.includes("-") || !trimmed.includes("|")) return 0;
  const stripped = trimmed.replace(/^\|/u, "").replace(/\|$/u, "");
  const cells = stripped.split("|");
  if (cells.length === 0) return 0;
  for (const cell of cells) {
    if (!/^[ \t]*:?-+:?[ \t]*$/u.test(cell)) return 0;
  }
  return cells.length;
}

function stripLeadingIndentColumns(lineText: string, columns: number): string {
  let consumed = 0;
  let index = 0;
  while (index < lineText.length && consumed < columns) {
    const ch = lineText[index];
    if (ch === " ") {
      consumed += 1;
      index += 1;
    } else if (ch === "\t") {
      const tabWidth = 4 - (consumed % 4);
      if (consumed + tabWidth > columns) {
        const remainingSpaces = consumed + tabWidth - columns;
        return " ".repeat(remainingSpaces) + lineText.slice(index + 1);
      }
      consumed += tabWidth;
      index += 1;
    } else {
      break;
    }
  }
  return lineText.slice(index);
}

// Per CommonMark, opening backticks respect backslash escaping (isEscaped),
// whereas backslashes inside inline code spans are literal and do not escape closing backticks.
function findInlineCodeSpansInRange(text: string, start: number, end: number): InlineCodeSpan[] {
  const spans: InlineCodeSpan[] = [];
  let index = text.indexOf("`", start);

  while (index !== -1 && index < end) {
    if (isEscaped(text, index)) {
      index = text.indexOf("`", index + 1);
      continue;
    }

    let ticks = 1;
    while (index + ticks < end && text[index + ticks] === "`") ticks += 1;

    let search = text.indexOf("`", index + ticks);
    let close = -1;
    while (search !== -1 && search <= end - ticks) {
      let closeTicks = 1;
      while (search + closeTicks < end && text[search + closeTicks] === "`") closeTicks += 1;
      if (closeTicks === ticks) {
        close = search;
        break;
      }
      search = text.indexOf("`", search + closeTicks);
    }

    if (close !== -1) {
      spans.push({
        from: index,
        to: close + ticks,
        contentFrom: index + ticks,
        contentTo: close
      });
      index = text.indexOf("`", close + ticks);
      continue;
    }

    index = text.indexOf("`", index + ticks);
  }

  return spans;
}

function stripBlockquoteMarkers(lineText: string): { quoteDepth: number; innerText: string } {
  let quoteDepth = 0;
  let innerText = lineText;
  while (true) {
    const match = innerText.match(BLOCKQUOTE_PREFIX);
    if (!match) break;
    quoteDepth += 1;
    innerText = innerText.slice(match[0].length);
  }
  return { quoteDepth, innerText };
}

function collectInlineCodeSpans(
  text: string,
  lines: readonly LineInfo[],
  shouldSkipLine?: (index: number) => boolean
): InlineCodeSpan[] {
  const spans: InlineCodeSpan[] = [];
  let runStart: number | null = null;
  let runEnd = 0;
  let currentQuoteDepth = 0;
  const listStack: ListRunFrame[] = [];
  let activeHtmlBlock: { type: HtmlBlockType; quoteDepth: number } | null = null;
  let activeTableQuoteDepth: number | null = null;
  let activeIndentedCodeQuoteDepth: number | null = null;

  const flushRun = (): void => {
    if (runStart !== null) {
      spans.push(...findInlineCodeSpansInRange(text, runStart, runEnd));
      runStart = null;
    }
    listStack.length = 0;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineText = line.text.endsWith("\r") ? line.text.slice(0, -1) : line.text;
    if (shouldSkipLine?.(index) || isBlankLine(lineText)) {
      flushRun();
      currentQuoteDepth = 0;
      activeTableQuoteDepth = null;
      activeIndentedCodeQuoteDepth = null;
      if (activeHtmlBlock?.type === 6 || shouldSkipLine?.(index)) {
        activeHtmlBlock = null;
      }
      continue;
    }

    const isAtLineStart = line.start === 0 || text[line.start - 1] === "\n";
    if (!isAtLineStart) {
      if (runStart === null) {
        const fullStart = lineStart(text, line.start);
        const fullLineRaw = text.slice(fullStart, line.end);
        const fullLineText = fullLineRaw.endsWith("\r") ? fullLineRaw.slice(0, -1) : fullLineRaw;
        const { quoteDepth, innerText } = stripBlockquoteMarkers(fullLineText);
        currentQuoteDepth = quoteDepth;
        const marker = parseListItemMarkerAtIndent(innerText);
        if (marker) {
          listStack.push({
            quoteDepth,
            itemIndent: marker.itemIndent,
            contentIndent: marker.contentIndent,
            markerType: marker.markerType
          });
        }
        runStart = line.start;
      }
      runEnd = line.end;
      continue;
    }

    const { quoteDepth, innerText } = stripBlockquoteMarkers(lineText);

    if (activeHtmlBlock !== null) {
      if (quoteDepth < activeHtmlBlock.quoteDepth) {
        activeHtmlBlock = null;
      } else if (activeHtmlBlock.type === 6 && isBlankLine(innerText)) {
        activeHtmlBlock = null;
        continue;
      } else {
        if (isHtmlBlockEndLine(activeHtmlBlock.type, innerText)) {
          activeHtmlBlock = null;
        }
        continue;
      }
    }

    if (activeIndentedCodeQuoteDepth !== null) {
      if (
        quoteDepth === activeIndentedCodeQuoteDepth &&
        !isBlankLine(innerText) &&
        getLeadingIndentWidth(innerText) >= 4
      ) {
        continue;
      }
      activeIndentedCodeQuoteDepth = null;
    }

    if (activeTableQuoteDepth !== null) {
      const tableBroken =
        quoteDepth !== activeTableQuoteDepth ||
        isBlankLine(innerText) ||
        THEMATIC_OR_SETEXT_LINE.test(innerText) ||
        ATX_HEADING_LINE.test(innerText) ||
        detectHtmlBlockStart(innerText) !== null ||
        parseListItemMarkerAtIndent(innerText) !== null ||
        !hasUnescapedPipe(innerText);
      if (!tableBroken) {
        spans.push(...findInlineCodeSpansInRange(text, line.start, line.end));
        continue;
      }
      activeTableQuoteDepth = null;
    }

    const quoteDropped = runStart !== null && quoteDepth < currentQuoteDepth;
    if (runStart === null) {
      currentQuoteDepth = quoteDepth;
    } else if (quoteDepth > currentQuoteDepth) {
      flushRun();
      currentQuoteDepth = quoteDepth;
    }

    if (isBlankLine(innerText) || THEMATIC_OR_SETEXT_LINE.test(innerText)) {
      flushRun();
      currentQuoteDepth = quoteDepth;
      continue;
    }

    if (ATX_HEADING_LINE.test(innerText)) {
      flushRun();
      currentQuoteDepth = quoteDepth;
      spans.push(...findInlineCodeSpansInRange(text, line.start, line.end));
      continue;
    }

    // HTML block (CommonMark Types 1-6 can interrupt paragraphs and end outer/inner quote runs)
    const htmlType = detectHtmlBlockStart(innerText);
    if (htmlType !== null) {
      flushRun();
      currentQuoteDepth = quoteDepth;
      if (!isHtmlBlockEndLine(htmlType, innerText)) {
        activeHtmlBlock = { type: htmlType, quoteDepth };
      }
      continue;
    }

    // GFM table header + delimiter row
    const headerColumns = countGfmTableCells(innerText);
    if (headerColumns > 0 && index + 1 < lines.length && !shouldSkipLine?.(index + 1)) {
      const nextRaw = lines[index + 1].text;
      const nextLineText = nextRaw.endsWith("\r") ? nextRaw.slice(0, -1) : nextRaw;
      const nextQuote = stripBlockquoteMarkers(nextLineText);
      if (
        nextQuote.quoteDepth === quoteDepth &&
        getGfmTableDelimiterColumns(nextQuote.innerText) === headerColumns
      ) {
        flushRun();
        currentQuoteDepth = quoteDepth;
        spans.push(...findInlineCodeSpansInRange(text, line.start, line.end));
        activeTableQuoteDepth = quoteDepth;
        index += 1;
        continue;
      }
    }

    // 4-space indented code block (cannot interrupt an open paragraph)
    if (runStart === null && listStack.length === 0 && getLeadingIndentWidth(innerText) >= 4) {
      activeIndentedCodeQuoteDepth = quoteDepth;
      currentQuoteDepth = quoteDepth;
      continue;
    }

    // List item start / sibling / nested list handling
    let startsListItem = false;
    let nextListFrame: ListRunFrame | null = null;
    let keepListFrames = 0;

    if (runStart === null || quoteDropped) {
      const marker = parseListItemMarkerAtIndent(innerText);
      if (marker) {
        startsListItem = true;
        nextListFrame = {
          quoteDepth,
          itemIndent: marker.itemIndent,
          contentIndent: marker.contentIndent,
          markerType: marker.markerType
        };
        keepListFrames = 0;
      }
    } else if (listStack.length > 0) {
      const lineIndent = getLeadingIndentWidth(innerText);
      const topFrame = listStack[listStack.length - 1];
      if (lineIndent >= topFrame.contentIndent) {
        // Indented inside current list item's content: only a nested interrupting list marker
        // with 0-3 spaces relative to contentIndent can interrupt the item's paragraph.
        const stripped = stripLeadingIndentColumns(innerText, topFrame.contentIndent);
        if (INTERRUPTING_LIST_MARKER.test(stripped)) {
          const marker = parseListItemMarkerAtIndent(stripped, topFrame.contentIndent);
          if (marker) {
            startsListItem = true;
            nextListFrame = {
              quoteDepth,
              itemIndent: marker.itemIndent,
              contentIndent: marker.contentIndent,
              markerType: marker.markerType
            };
            keepListFrames = listStack.length;
          }
        }
      } else {
        // At or outside current list item's marker column: check enclosing/sibling list frames.
        let matchingFrameIndex = -1;
        for (let f = listStack.length - 1; f >= 0; f -= 1) {
          if (lineIndent < listStack[f].contentIndent) {
            matchingFrameIndex = f;
          } else {
            break;
          }
        }
        const parentContentIndent =
          matchingFrameIndex > 0 ? listStack[matchingFrameIndex - 1].contentIndent : 0;
        const stripped =
          parentContentIndent > 0
            ? stripLeadingIndentColumns(innerText, parentContentIndent)
            : innerText;
        const marker = parseListItemMarkerAtIndent(stripped, parentContentIndent);
        if (marker) {
          const siblingFrame = matchingFrameIndex >= 0 ? listStack[matchingFrameIndex] : null;
          const isSameListSibling =
            siblingFrame !== null && marker.markerType === siblingFrame.markerType;
          const isInterrupting =
            (!marker.isOrdered || marker.orderedNumber === 1) && marker.hasContent;
          if (isSameListSibling || isInterrupting) {
            startsListItem = true;
            nextListFrame = {
              quoteDepth,
              itemIndent: marker.itemIndent,
              contentIndent: marker.contentIndent,
              markerType: marker.markerType
            };
            keepListFrames = Math.max(0, matchingFrameIndex);
          }
        }
      }
    } else if (INTERRUPTING_LIST_MARKER.test(innerText)) {
      const marker = parseListItemMarkerAtIndent(innerText);
      if (marker) {
        startsListItem = true;
        nextListFrame = {
          quoteDepth,
          itemIndent: marker.itemIndent,
          contentIndent: marker.contentIndent,
          markerType: marker.markerType
        };
        keepListFrames = 0;
      }
    }

    if (startsListItem && nextListFrame) {
      const savedFrames = listStack.slice(0, keepListFrames);
      flushRun();
      listStack.push(...savedFrames, nextListFrame);
      currentQuoteDepth = quoteDepth;
      runStart = line.start;
      runEnd = line.end;
      continue;
    }

    if (runStart === null) runStart = line.start;
    runEnd = line.end;
  }

  flushRun();
  return spans;
}

export function findInlineCodeSpansInScope(text: string, scope: TextRange): InlineCodeSpan[] {
  const lines: LineInfo[] = [];
  let lineStartOffset = scope.from;

  while (lineStartOffset < scope.to) {
    const newlineIndex = text.indexOf("\n", lineStartOffset);
    const lineEndOffset = newlineIndex === -1 || newlineIndex > scope.to ? scope.to : newlineIndex;
    lines.push({
      start: lineStartOffset,
      end: lineEndOffset,
      text: text.slice(lineStartOffset, lineEndOffset)
    });
    if (newlineIndex === -1 || newlineIndex >= scope.to) break;
    lineStartOffset = newlineIndex + 1;
  }

  return collectInlineCodeSpans(text, lines);
}

function parseDocumentInlineCodeSpans(
  text: string,
  lines: LineInfo[],
  fences: FenceContext[],
  frontmatter: FrontmatterContext | null
): InlineCodeSpan[] {
  if (!text.includes("`")) return [];
  return collectInlineCodeSpans(
    text,
    lines,
    (index) => isLineInsideFence(fences, index) || isLineInsideFrontmatter(frontmatter, index)
  );
}

export function getDocumentInlineCodeSpans(context: DocumentContext): InlineCodeSpan[] {
  if (!context.inlineCodeSpans) {
    context.inlineCodeSpans = parseDocumentInlineCodeSpans(
      context.text,
      context.lines,
      context.fences,
      context.frontmatter
    );
  }
  return context.inlineCodeSpans;
}

const ASYMMETRIC_OPENERS = new Set(["(", "[", "{", "（", "【", "「", "『", "《", "“", "‘"]);
const ASYMMETRIC_CLOSING_TO_OPENING: Record<string, string> = {
  ")": "(",
  "]": "[",
  "}": "{",
  "）": "（",
  "】": "【",
  "」": "「",
  "』": "『",
  "》": "《",
  "”": "“",
  "’": "‘"
};

function addAsymmetricPairRanges(
  text: string,
  scope: TextRange,
  range: TextRange,
  skippedSpans: readonly TextRange[] = []
): TextRange[] {
  const ranges: TextRange[] = [];
  const stack: Array<{ opening: string; index: number }> = [];
  let spanIndex = 0;

  for (let index = scope.from; index < scope.to; index += 1) {
    while (spanIndex < skippedSpans.length && skippedSpans[spanIndex].to <= index) {
      spanIndex += 1;
    }
    if (spanIndex < skippedSpans.length && skippedSpans[spanIndex].from <= index) {
      index = skippedSpans[spanIndex].to - 1;
      spanIndex += 1;
      continue;
    }
    if (isEscaped(text, index)) continue;
    const character = text[index];
    if (ASYMMETRIC_OPENERS.has(character)) {
      stack.push({ opening: character, index });
      continue;
    }
    const opening = ASYMMETRIC_CLOSING_TO_OPENING[character];
    if (!opening) continue;
    for (let stackIndex = stack.length - 1; stackIndex >= 0; stackIndex -= 1) {
      if (stack[stackIndex].opening !== opening) continue;
      const openIndex = stack[stackIndex].index;
      stack.splice(stackIndex, 1);

      // Skip the half-bracket pair inside Obsidian wikilinks like [[Note|Alias]]
      const isInnerOfWikilink =
        opening === "[" &&
        openIndex > scope.from &&
        index + 1 < scope.to &&
        text[openIndex - 1] === "[" &&
        text[index + 1] === "]";
      if (isInnerOfWikilink) {
        if (openIndex + 1 < index) {
          const inner = { from: openIndex + 1, to: index };
          if (rangeContains(inner, range)) ranges.push(inner);
        }
        break;
      }

      const isOuterOfWikilink =
        opening === "[" &&
        openIndex + 1 < index &&
        text[openIndex + 1] === "[" &&
        text[index - 1] === "]";
      if (isOuterOfWikilink) {
        pushPairWithInner(ranges, openIndex, openIndex + 2, index - 1, index + 1, range);
        break;
      }

      pushPairWithInner(ranges, openIndex, openIndex + 1, index, index + 1, range);
      break;
    }
  }

  return ranges;
}

function addInlineMarkdownDelimiterRanges(
  text: string,
  scope: TextRange,
  range: TextRange,
  skippedSpans: readonly TextRange[] = [],
  skipListMarker = true
): TextRange[] {
  const ranges: TextRange[] = [];
  const scopeText = text.slice(scope.from, scope.to);
  const lines = getLines(scopeText);
  let lineSpanStart = 0;

  for (const line of lines) {
    const lineAbsStart = scope.from + line.start;
    const lineAbsEnd = scope.from + line.end;
    if (range.to < lineAbsStart || range.from > lineAbsEnd) continue;

    // Skip leading list marker so "* item" does not act as an italic delimiter
    const listInfo = skipListMarker ? getListInfo(line.text) : null;
    const contentOffset = listInfo ? listInfo.contentStart : 0;
    const startIdx = lineAbsStart + contentOffset;

    while (lineSpanStart < skippedSpans.length && skippedSpans[lineSpanStart].to <= startIdx) {
      lineSpanStart += 1;
    }

    // Emphasis / highlight / strikethrough delimiters (longest first)
    const delimiters = ["***", "___", "**", "__", "~~", "==", "*", "_", "~"];
    for (const delimiter of delimiters) {
      const len = delimiter.length;
      const ch = delimiter[0];
      let open = -1;
      let spanIndex = lineSpanStart;
      for (let pos = startIdx; pos <= lineAbsEnd - len; pos += 1) {
        while (spanIndex < skippedSpans.length && skippedSpans[spanIndex].to <= pos) {
          spanIndex += 1;
        }
        if (spanIndex < skippedSpans.length && skippedSpans[spanIndex].from <= pos) {
          pos = skippedSpans[spanIndex].to - 1;
          spanIndex += 1;
          continue;
        }
        if (!text.startsWith(delimiter, pos) || isEscaped(text, pos)) continue;
        // Require exact run length so "**" is not also matched as two "*"
        if (pos > startIdx && text[pos - 1] === ch) continue;
        if (pos + len < lineAbsEnd && text[pos + len] === ch) continue;
        // Avoid matching intra-word underscores like foo_bar_baz
        if (
          ch === "_" &&
          pos > startIdx &&
          pos + len < lineAbsEnd &&
          isWord(getCodePointBefore(text, pos)) &&
          isWord(getCodePointAt(text, pos + len))
        ) {
          continue;
        }

        if (open === -1) {
          const nextChar = text[pos + len];
          if (nextChar && !isWhitespace(nextChar)) {
            open = pos;
            pos += len - 1;
          }
        } else {
          const prevChar = text[pos - 1];
          if (prevChar && !isWhitespace(prevChar)) {
            pushPairWithInner(ranges, open, open + len, pos, pos + len, range);
            open = -1;
            pos += len - 1;
          }
        }
      }
    }

    // Straight quotes on the same line, ignoring apostrophes like don't
    for (const quote of ["\"", "'"]) {
      let open = -1;
      let spanIndex = lineSpanStart;
      for (let pos = startIdx; pos < lineAbsEnd; pos += 1) {
        while (spanIndex < skippedSpans.length && skippedSpans[spanIndex].to <= pos) {
          spanIndex += 1;
        }
        if (spanIndex < skippedSpans.length && skippedSpans[spanIndex].from <= pos) {
          pos = skippedSpans[spanIndex].to - 1;
          spanIndex += 1;
          continue;
        }
        if (text[pos] !== quote || isEscaped(text, pos)) continue;
        if (
          quote === "'" &&
          pos > startIdx &&
          pos + 1 < lineAbsEnd &&
          isWord(getCodePointBefore(text, pos)) &&
          isWord(getCodePointAt(text, pos + 1))
        ) {
          continue;
        }
        if (open === -1) {
          open = pos;
        } else {
          pushPairWithInner(ranges, open, open + 1, pos, pos + 1, range);
          open = -1;
        }
      }
    }
  }

  return ranges;
}

export function addSurroundingPairRanges(
  text: string,
  range: TextRange,
  includeMarkdownDelimiters = true,
  scope: TextRange = { from: 0, to: text.length },
  skipListMarker = true,
  includeInlineCode = true
): TextRange[] {
  if (!includeMarkdownDelimiters) {
    return sortRangesInnermostFirst(addAsymmetricPairRanges(text, scope, range));
  }

  const inlineCodeSpans = includeInlineCode ? findInlineCodeSpansInScope(text, scope) : [];
  const ranges = addAsymmetricPairRanges(text, scope, range, inlineCodeSpans);
  ranges.push(...addInlineMarkdownDelimiterRanges(text, scope, range, inlineCodeSpans, skipListMarker));

  for (const span of inlineCodeSpans) {
    pushPairWithInner(ranges, span.from, span.contentFrom, span.contentTo, span.to, range);
  }

  const containingInlineCode = inlineCodeSpans.find((span) =>
    rangeContains({ from: span.contentFrom, to: span.contentTo }, range)
  );
  if (containingInlineCode) {
    const contentScope = {
      from: containingInlineCode.contentFrom,
      to: containingInlineCode.contentTo
    };
    if (contentScope.from < contentScope.to) {
      ranges.push(...addSurroundingPairRanges(text, range, true, contentScope, false, false));
    }
  }

  return sortRangesInnermostFirst(ranges);
}
