import type {
  CustomPairDelimiter,
  DocumentContext,
  FenceContext,
  FrontmatterContext,
  InlineCodeSpan,
  LineInfo,
  ObsidianCommentRange,
  TextRange
} from "./types";
import {
  getLines,
  isBlankLine,
  isEscaped,
  isInlineWhitespace,
  isWhitespace,
  lineStart,
  maskRanges,
  pushPairWithInner,
  rangeContains,
  sortRangesInnermostFirst
} from "./utils";
import { getCodePointAt, getCodePointBefore, isWord } from "./word";
import { isLineInsideFence } from "./code";
import { isLineInsideFrontmatter } from "./document";
import { ATX_HEADING_LINE } from "./heading";
import { getListInfo, getVisualIndentWidth, THEMATIC_BREAK_LINE } from "./list";

const ANY_LIST_ITEM_MARKER = /^([ \t]*)(?:([-+*])|(\d{1,9})([.)]))(?:([ \t]+)(.*)|()$)$/u;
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
  /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s>]|\/?>|$)/iu;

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

function getVisualIndentWidthFromColumn(whitespace: string, startColumn: number): number {
  let column = startColumn;
  for (let index = 0; index < whitespace.length; index += 1) {
    if (whitespace[index] === "\t") {
      column += 4 - (column % 4);
    } else {
      column += 1;
    }
  }
  return column - startColumn;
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
  const leadingWhitespace = match[1] ?? "";
  const leadingWidth = getVisualIndentWidthFromColumn(leadingWhitespace, baseIndent);
  if (leadingWidth > 3) return null;

  const bullet = match[2];
  const digits = match[3];
  const orderedDelim = match[4];
  const spacesAfter = match[5] ?? "";
  const rest = match[6] ?? "";
  const itemIndent = baseIndent + leadingWidth;
  const markerText = bullet ?? `${digits}${orderedDelim}`;
  const hasContent = /\S/u.test(rest);
  const afterMarkerCol = itemIndent + markerText.length;
  const rawSpaceWidth = getVisualIndentWidthFromColumn(spacesAfter, afterMarkerCol);
  // CommonMark §5.2: empty list item or >=5 columns of space after marker gives contentIndent = afterMarker + 1
  const spaceWidth = !hasContent || rawSpaceWidth >= 5 ? 1 : Math.max(1, rawSpaceWidth);
  const contentIndent = afterMarkerCol + spaceWidth;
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
  let expandedPrefix = "";
  while (index < lineText.length && consumed < columns) {
    const ch = lineText[index];
    if (ch === " ") {
      consumed += 1;
      index += 1;
    } else if (ch === "\t") {
      const tabWidth = 4 - (consumed % 4);
      if (consumed + tabWidth > columns) {
        const remainingSpaces = consumed + tabWidth - columns;
        expandedPrefix = " ".repeat(remainingSpaces);
        consumed += tabWidth;
        index += 1;
        break;
      }
      consumed += tabWidth;
      index += 1;
    } else {
      break;
    }
  }
  // Expand any immediately following leading tabs into spaces relative to their true column
  while (index < lineText.length && (lineText[index] === " " || lineText[index] === "\t")) {
    if (lineText[index] === " ") {
      expandedPrefix += " ";
      consumed += 1;
    } else {
      const tabWidth = 4 - (consumed % 4);
      expandedPrefix += " ".repeat(tabWidth);
      consumed += tabWidth;
    }
    index += 1;
  }
  return expandedPrefix + lineText.slice(index);
}

function findInlineCodeSpansInTableRow(
  text: string,
  lineStartOffset: number,
  lineEndOffset: number
): InlineCodeSpan[] {
  const spans: InlineCodeSpan[] = [];
  let cellStart = lineStartOffset;
  for (let i = lineStartOffset; i < lineEndOffset; i += 1) {
    if (text[i] === "|" && !isEscaped(text, i)) {
      if (cellStart < i) {
        spans.push(...findInlineCodeSpansInRange(text, cellStart, i));
      }
      cellStart = i + 1;
    }
  }
  if (cellStart < lineEndOffset) {
    spans.push(...findInlineCodeSpansInRange(text, cellStart, lineEndOffset));
  }
  return spans;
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

function stripBlockquoteMarkers(
  lineText: string,
  maxDepth = Number.POSITIVE_INFINITY
): { quoteDepth: number; innerText: string; markerIndents: number[] } {
  let quoteDepth = 0;
  let innerText = lineText;
  const markerIndents: number[] = [];
  while (quoteDepth < maxDepth) {
    const match = innerText.match(BLOCKQUOTE_PREFIX);
    if (!match) break;
    markerIndents.push(match[0].indexOf(">"));
    quoteDepth += 1;
    innerText = innerText.slice(match[0].length);
  }
  return { quoteDepth, innerText, markerIndents };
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
  let activeHtmlBlock: { type: HtmlBlockType; quoteDepth: number; baseIndent: number } | null = null;
  let activeTable: { quoteDepth: number; baseIndent: number } | null = null;
  let activeIndentedCode: { quoteDepth: number; minIndent: number } | null = null;

  const flushRunOnly = (): void => {
    if (runStart !== null) {
      spans.push(...findInlineCodeSpansInRange(text, runStart, runEnd));
      runStart = null;
    }
  };

  const flushRunAndLists = (): void => {
    flushRunOnly();
    listStack.length = 0;
  };

  const trimListStackToQuoteAndIndent = (quoteDepth: number, lineIndent: number): void => {
    while (
      listStack.length > 0 &&
      (listStack[listStack.length - 1].quoteDepth > quoteDepth ||
        (listStack[listStack.length - 1].quoteDepth === quoteDepth &&
          listStack[listStack.length - 1].contentIndent > lineIndent))
    ) {
      listStack.pop();
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineText = line.text.endsWith("\r") ? line.text.slice(0, -1) : line.text;
    const skipped = Boolean(shouldSkipLine?.(index));
    if (skipped || isBlankLine(lineText)) {
      if (skipped) {
        flushRunAndLists();
        activeHtmlBlock = null;
      } else {
        // A raw blank line exits all blockquotes (pop quoteDepth > 0 frames) while preserving
        // top-level list frames so loose/nested lists are not misclassified as 4-space indented code.
        flushRunOnly();
        while (listStack.length > 0 && listStack[listStack.length - 1].quoteDepth > 0) {
          listStack.pop();
        }
        if (activeHtmlBlock && (activeHtmlBlock.type === 6 || activeHtmlBlock.quoteDepth > 0)) {
          activeHtmlBlock = null;
        }
      }
      currentQuoteDepth = 0;
      activeTable = null;
      activeIndentedCode = null;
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

    // Check active HTML block BEFORE stripping blockquote markers beyond activeHtmlBlock.quoteDepth,
    // so a literal '>' line inside a top-level HTML block is not stripped as a blockquote marker.
    if (activeHtmlBlock !== null) {
      const { quoteDepth: htmlQuoteDepth, innerText: htmlInnerText } = stripBlockquoteMarkers(
        lineText,
        activeHtmlBlock.quoteDepth
      );
      if (htmlQuoteDepth < activeHtmlBlock.quoteDepth) {
        activeHtmlBlock = null;
      } else if (isBlankLine(htmlInnerText)) {
        if (activeHtmlBlock.type === 6) {
          activeHtmlBlock = null;
        }
        continue;
      } else if (
        activeHtmlBlock.baseIndent > 0 &&
        getLeadingIndentWidth(htmlInnerText) < activeHtmlBlock.baseIndent
      ) {
        // Dedented below the enclosing list item's contentIndent: terminates the HTML block.
        activeHtmlBlock = null;
      } else {
        if (isHtmlBlockEndLine(activeHtmlBlock.type, htmlInnerText)) {
          activeHtmlBlock = null;
        }
        continue;
      }
    }

    const { quoteDepth, innerText, markerIndents } = stripBlockquoteMarkers(lineText);

    if (activeIndentedCode !== null) {
      if (
        quoteDepth === activeIndentedCode.quoteDepth &&
        !isBlankLine(innerText) &&
        getLeadingIndentWidth(innerText) >= activeIndentedCode.minIndent
      ) {
        continue;
      }
      activeIndentedCode = null;
    }

    if (activeTable !== null) {
      const tableLineIndent = getLeadingIndentWidth(innerText);
      const tableRelText =
        activeTable.baseIndent > 0 && tableLineIndent >= activeTable.baseIndent
          ? stripLeadingIndentColumns(innerText, activeTable.baseIndent)
          : innerText;
      const tableBroken =
        quoteDepth !== activeTable.quoteDepth ||
        tableLineIndent < activeTable.baseIndent ||
        isBlankLine(innerText) ||
        THEMATIC_OR_SETEXT_LINE.test(tableRelText) ||
        ATX_HEADING_LINE.test(tableRelText) ||
        detectHtmlBlockStart(tableRelText) !== null ||
        parseListItemMarkerAtIndent(tableRelText, activeTable.baseIndent) !== null ||
        !hasUnescapedPipe(tableRelText);
      if (!tableBroken) {
        spans.push(...findInlineCodeSpansInTableRow(text, line.start, line.end));
        continue;
      }
      activeTable = null;
    }

    const quoteDropped = runStart !== null && quoteDepth < currentQuoteDepth;
    if (runStart === null) {
      currentQuoteDepth = quoteDepth;
    } else if (quoteDepth > currentQuoteDepth) {
      // Only flush the active run; outer list frames survive if each '>' marker is indented
      // inside that outer list item's contentIndent (e.g. Obsidian callout nested in a list).
      flushRunOnly();
      currentQuoteDepth = quoteDepth;
    }

    // When not lazily continuing a deeper quote, pop list frames from deeper quote levels
    // and check outer list frames against the leading indent before each '>' marker.
    if (!quoteDropped) {
      while (listStack.length > 0 && listStack[listStack.length - 1].quoteDepth > quoteDepth) {
        listStack.pop();
      }
      for (let d = 0; d < quoteDepth; d += 1) {
        const markerIndent = markerIndents[d];
        const brokenOuterIdx = listStack.findIndex(
          (frame) => frame.quoteDepth === d && frame.contentIndent > markerIndent
        );
        if (brokenOuterIdx !== -1) {
          flushRunOnly();
          listStack.length = brokenOuterIdx;
          break;
        }
      }
    }

    if (isBlankLine(innerText)) {
      // Blockquote blank line (e.g. `>`) flushes the current paragraph run while preserving
      // list frames at or shallower than quoteDepth for loose/nested lists inside blockquotes.
      flushRunOnly();
      while (listStack.length > 0 && listStack[listStack.length - 1].quoteDepth > quoteDepth) {
        listStack.pop();
      }
      currentQuoteDepth = quoteDepth;
      continue;
    }

    const lineIndent = getLeadingIndentWidth(innerText);

    // Compute enclosing list base indent from frames at the current quoteDepth only
    let depthStartIdx = listStack.length;
    while (depthStartIdx > 0 && listStack[depthStartIdx - 1].quoteDepth === quoteDepth) {
      depthStartIdx -= 1;
    }
    let activeBaseIndent = 0;
    let fitFramesAtDepth = listStack.length;
    if (depthStartIdx < listStack.length) {
      while (
        fitFramesAtDepth > depthStartIdx &&
        lineIndent < listStack[fitFramesAtDepth - 1].contentIndent
      ) {
        fitFramesAtDepth -= 1;
      }
      activeBaseIndent =
        fitFramesAtDepth > depthStartIdx ? listStack[fitFramesAtDepth - 1].contentIndent : 0;
    }
    const relIndent = lineIndent - activeBaseIndent;
    const relInnerText =
      activeBaseIndent > 0 ? stripLeadingIndentColumns(innerText, activeBaseIndent) : innerText;

    // 4-space indented code block (relative to enclosing list contentIndent or 0; cannot interrupt an open paragraph)
    if (runStart === null && relIndent >= 4) {
      trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
      activeIndentedCode = { quoteDepth, minIndent: activeBaseIndent + 4 };
      currentQuoteDepth = quoteDepth;
      continue;
    }

    if (relIndent <= 3 && THEMATIC_OR_SETEXT_LINE.test(relInnerText)) {
      flushRunOnly();
      trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
      currentQuoteDepth = quoteDepth;
      continue;
    }

    if (relIndent <= 3 && ATX_HEADING_LINE.test(relInnerText)) {
      flushRunOnly();
      trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
      currentQuoteDepth = quoteDepth;
      spans.push(...findInlineCodeSpansInRange(text, line.start, line.end));
      continue;
    }

    // HTML block (CommonMark Types 1-6: requires <=3 leading spaces relative to base)
    const htmlType = relIndent <= 3 ? detectHtmlBlockStart(relInnerText) : null;
    if (htmlType !== null) {
      flushRunOnly();
      trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
      currentQuoteDepth = quoteDepth;
      if (!isHtmlBlockEndLine(htmlType, relInnerText)) {
        activeHtmlBlock = { type: htmlType, quoteDepth, baseIndent: activeBaseIndent };
      }
      continue;
    }

    // GFM table header + delimiter row (requires <=3 leading spaces relative to base on both rows)
    const headerColumns = relIndent <= 3 ? countGfmTableCells(relInnerText) : 0;
    if (headerColumns > 0 && index + 1 < lines.length && !shouldSkipLine?.(index + 1)) {
      const nextRaw = lines[index + 1].text;
      const nextLineText = nextRaw.endsWith("\r") ? nextRaw.slice(0, -1) : nextRaw;
      const nextQuote = stripBlockquoteMarkers(nextLineText);
      const nextIndent = getLeadingIndentWidth(nextQuote.innerText);
      const nextRelIndent = nextIndent - activeBaseIndent;
      const nextRelText =
        activeBaseIndent > 0
          ? stripLeadingIndentColumns(nextQuote.innerText, activeBaseIndent)
          : nextQuote.innerText;
      if (
        nextQuote.quoteDepth === quoteDepth &&
        nextRelIndent >= 0 &&
        nextRelIndent <= 3 &&
        getGfmTableDelimiterColumns(nextRelText) === headerColumns
      ) {
        flushRunOnly();
        trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
        currentQuoteDepth = quoteDepth;
        spans.push(...findInlineCodeSpansInTableRow(text, line.start, line.end));
        activeTable = { quoteDepth, baseIndent: activeBaseIndent };
        index += 1;
        continue;
      }
    }

    // List item start / sibling / nested list handling (scoped strictly to frames at quoteDepth)
    let startsListItem = false;
    let nextListFrame: ListRunFrame | null = null;
    let keepListFrames = depthStartIdx;

    if (quoteDropped) {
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
    } else if (runStart === null) {
      // Starting fresh (doc start or after blank line): allow nested list inside active list frame
      // at quoteDepth, sibling/ancestor list at a shallower indent at quoteDepth, or top-level list.
      const parentContentIndent = activeBaseIndent;
      const stripped = relInnerText;
      const marker = parseListItemMarkerAtIndent(stripped, parentContentIndent);
      if (marker) {
        startsListItem = true;
        nextListFrame = {
          quoteDepth,
          itemIndent: marker.itemIndent,
          contentIndent: marker.contentIndent,
          markerType: marker.markerType
        };
        keepListFrames = fitFramesAtDepth;
      } else {
        // Plain paragraph line after blank line: discard only quoteDepth frames deeper than lineIndent
        listStack.length = fitFramesAtDepth;
      }
    } else if (depthStartIdx < listStack.length) {
      const topFrame = listStack[listStack.length - 1];
      if (lineIndent >= topFrame.contentIndent) {
        // Indented inside current list item's content: only a nested interrupting list marker
        // with 0-3 columns relative to contentIndent can interrupt the item's paragraph.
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
        // At or outside current list item's marker column: check enclosing/sibling frames at quoteDepth.
        let matchingFrameIndex = -1;
        for (let f = listStack.length - 1; f >= depthStartIdx; f -= 1) {
          if (lineIndent < listStack[f].contentIndent) {
            matchingFrameIndex = f;
          } else {
            break;
          }
        }
        const parentContentIndent =
          matchingFrameIndex > depthStartIdx ? listStack[matchingFrameIndex - 1].contentIndent : 0;
        const stripped =
          parentContentIndent > 0
            ? stripLeadingIndentColumns(innerText, parentContentIndent)
            : innerText;
        const marker = parseListItemMarkerAtIndent(stripped, parentContentIndent);
        if (marker) {
          const siblingFrame = matchingFrameIndex >= depthStartIdx ? listStack[matchingFrameIndex] : null;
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
            keepListFrames = Math.max(depthStartIdx, matchingFrameIndex);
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
        keepListFrames = depthStartIdx;
      }
    }

    if (startsListItem && nextListFrame) {
      const savedFrames = listStack.slice(0, keepListFrames);
      flushRunAndLists();
      listStack.push(...savedFrames, nextListFrame);
      currentQuoteDepth = quoteDepth;
      runStart = line.start;
      runEnd = line.end;
      continue;
    }

    if (runStart === null) runStart = line.start;
    runEnd = line.end;
  }

  flushRunAndLists();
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
  skippedSpans: readonly TextRange[] = [],
  includeMarkdownLinks = false,
  tagExcludedSpans?: TextRange[]
): TextRange[] {
  const ranges: TextRange[] = [];
  const stack: Array<{ opening: string; index: number }> = [];
  // Maps offset immediately after `]` to the matching `[` openIndex for Markdown links/images
  const bracketOpenByAfterClose = new Map<number, number>();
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
    if (
      character === "’" &&
      index > scope.from &&
      index + 1 < scope.to &&
      /[\p{Script=Latin}\p{N}]/u.test(getCodePointBefore(text, index)) &&
      /[\p{Script=Latin}]/u.test(getCodePointAt(text, index + 1))
    ) {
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
        tagExcludedSpans?.push({ from: openIndex, to: index + 1 });
        // Obsidian embed: ![[Note|Alias]]
        if (
          includeMarkdownLinks &&
          openIndex > scope.from &&
          text[openIndex - 1] === "!" &&
          !isEscaped(text, openIndex - 1)
        ) {
          const embedOuter = { from: openIndex - 1, to: index + 1 };
          if (rangeContains(embedOuter, range)) ranges.push(embedOuter);
        }
        break;
      }

      pushPairWithInner(ranges, openIndex, openIndex + 1, index, index + 1, range);

      if (includeMarkdownLinks) {
        if (opening === "[") {
          bracketOpenByAfterClose.set(index + 1, openIndex);
        } else if (opening === "(") {
          const linkBracketOpen = bracketOpenByAfterClose.get(openIndex);
          if (linkBracketOpen !== undefined) {
            tagExcludedSpans?.push({ from: openIndex, to: index + 1 });
            const hasLeadingBang =
              linkBracketOpen > scope.from &&
              text[linkBracketOpen - 1] === "!" &&
              !isEscaped(text, linkBracketOpen - 1);
            const fullStart = hasLeadingBang ? linkBracketOpen - 1 : linkBracketOpen;
            const fullOuter = { from: fullStart, to: index + 1 };
            if (rangeContains(fullOuter, range)) ranges.push(fullOuter);
          }
        }
      }
      break;
    }
  }

  return ranges;
}

const OBSIDIAN_TAG_PATTERN = /#([\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*)/gu;
const TAG_HAS_NON_DIGIT = /[^\p{N}]/u;

function isInsideSkippedSpans(pos: number, end: number, skippedSpans: readonly TextRange[]): boolean {
  for (let i = 0; i < skippedSpans.length; i += 1) {
    const span = skippedSpans[i];
    if (span.from >= end) break;
    if (span.to > pos) return true;
  }
  return false;
}

function mergeSortedRanges(ranges: readonly TextRange[]): TextRange[] {
  if (ranges.length <= 1) return ranges.map((r) => ({ from: r.from, to: r.to }));
  const sorted = [...ranges].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: TextRange[] = [{ from: sorted[0].from, to: sorted[0].to }];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.from <= prev.to) {
      if (curr.to > prev.to) prev.to = curr.to;
    } else {
      merged.push({ from: curr.from, to: curr.to });
    }
  }
  return merged;
}

function addObsidianTagRanges(
  text: string,
  scope: TextRange,
  range: TextRange,
  skippedSpans: readonly TextRange[] = []
): TextRange[] {
  const ranges: TextRange[] = [];
  // Obsidian tags cannot contain whitespace or span across lines
  for (let i = range.from; i < range.to; i += 1) {
    if (isWhitespace(text[i])) return ranges;
  }

  // Restrict scan to the single line containing `range` clamped to `scope`
  const lineStartOffset = Math.max(scope.from, lineStart(text, range.from));
  const newlineIndex = text.indexOf("\n", range.from);
  const lineEndOffset = Math.min(scope.to, newlineIndex === -1 ? text.length : newlineIndex);
  if (lineStartOffset >= lineEndOffset) return ranges;

  const lineSlice = text.slice(lineStartOffset, lineEndOffset);
  if (!lineSlice.includes("#")) return ranges;

  for (const match of lineSlice.matchAll(OBSIDIAN_TAG_PATTERN)) {
    const tagBody = match[1];
    if (!TAG_HAS_NON_DIGIT.test(tagBody)) continue;
    const absStart = lineStartOffset + (match.index ?? 0);
    const absEnd = absStart + match[0].length;
    if (range.from < absStart || range.to > absEnd) continue;
    if (isEscaped(text, absStart)) continue;
    if (isInsideSkippedSpans(absStart, absEnd, skippedSpans)) continue;

    // Per Obsidian tag rules, `#` must appear at start of document/line or immediately after whitespace
    if (absStart > 0 && !isWhitespace(getCodePointBefore(text, absStart))) {
      continue;
    }

    // Do not match if immediately followed by `#` (e.g. `#foo#bar`)
    if (absEnd < text.length && text[absEnd] === "#") continue;

    ranges.push({ from: absStart, to: absEnd });
  }

  return ranges;
}

function getObsidianCommentInnerRange(
  text: string,
  openEnd: number,
  closeStart: number,
  isMultiline: boolean
): TextRange | null {
  if (openEnd >= closeStart) return null;
  if (!isMultiline) {
    return { from: openEnd, to: closeStart };
  }

  let from = openEnd;
  let to = closeStart;

  let lead = from;
  while (lead < to && isInlineWhitespace(text[lead])) lead += 1;
  if (lead < to && text[lead] === "\r" && lead + 1 < to && text[lead + 1] === "\n") {
    from = lead + 2;
  } else if (lead < to && text[lead] === "\n") {
    from = lead + 1;
  }

  // Keep `\r` before `\n` on CRLF lines so innerRange.to aligns with lines[last].end / getCodeLineRange
  let trail = to;
  while (trail > from && isInlineWhitespace(text[trail - 1])) trail -= 1;
  if (trail > from && text[trail - 1] === "\n") {
    to = trail - 1;
  }

  if (from >= to) return null;
  for (let i = from; i < to; i += 1) {
    if (!isWhitespace(text[i])) return { from, to };
  }
  return null;
}

function parseObsidianCommentsInMaskedText(
  text: string,
  maskedText: string,
  startOffset: number,
  endOffset: number
): ObsidianCommentRange[] {
  const comments: ObsidianCommentRange[] = [];
  let open = -1;
  let pos = maskedText.indexOf("%%", startOffset);

  while (pos !== -1 && pos + 2 <= endOffset) {
    if (isEscaped(text, pos)) {
      pos = maskedText.indexOf("%%", pos + 1);
      continue;
    }

    if (open === -1) {
      open = pos;
      pos = maskedText.indexOf("%%", pos + 2);
    } else {
      const closeEnd = pos + 2;
      const isMultiline = text.slice(open + 2, pos).includes("\n");
      const innerRange = getObsidianCommentInnerRange(text, open + 2, pos, isMultiline);
      let outerFrom = open;
      if (isMultiline) {
        // If opening `%%` is on a standalone indented delimiter line, anchor outerFrom to line start
        // (consistent with FenceContext.range) so expanding from `  %%` reaches the full comment block.
        const openLineStartOffset = lineStart(text, open);
        const openNewline = text.indexOf("\n", open + 2);
        const openLineEndOffset = openNewline === -1 ? text.length : openNewline;
        if (/^[ \t]*%%[ \t]*\r?$/u.test(text.slice(openLineStartOffset, openLineEndOffset))) {
          outerFrom = openLineStartOffset;
        }
      }
      comments.push({
        from: outerFrom,
        to: closeEnd,
        innerRange,
        isMultiline
      });
      open = -1;
      pos = maskedText.indexOf("%%", closeEnd);
    }
  }

  return comments;
}

export function getDocumentObsidianComments(context: DocumentContext): ObsidianCommentRange[] {
  if (!context.obsidianComments) {
    if (!context.text.includes("%%")) {
      context.obsidianComments = [];
    } else {
      const excluded: TextRange[] = [
        ...context.fences.map((fence) => fence.range),
        ...(context.frontmatter ? [context.frontmatter.range] : []),
        ...getDocumentInlineCodeSpans(context)
      ];
      const masked = maskRanges(context.text, excluded);
      context.obsidianComments = parseObsidianCommentsInMaskedText(
        context.text,
        masked,
        0,
        context.text.length
      );
    }
  }
  return context.obsidianComments;
}

export function isLineObsidianCommentDelimiter(
  context: DocumentContext,
  lineIndex: number,
  prefixLength = 0
): boolean {
  if (lineIndex < 0 || lineIndex >= context.lines.length) return false;
  const line = context.lines[lineIndex];
  const content = prefixLength > 0 ? line.text.slice(prefixLength) : line.text;
  if (!/^\s*%%\s*\r?$/u.test(content)) return false;
  const comments = getDocumentObsidianComments(context);
  for (const comment of comments) {
    if (!comment.isMultiline) continue;
    if (
      (comment.from >= line.start && comment.from <= line.end) ||
      (comment.to >= line.start && comment.to <= line.end)
    ) {
      return true;
    }
  }
  return false;
}

export function findContainingMultilineObsidianCommentRanges(
  context: DocumentContext,
  range: TextRange
): TextRange[] {
  const comments = getDocumentObsidianComments(context);
  if (comments.length === 0) return [];
  const ranges: TextRange[] = [];
  for (const comment of comments) {
    if (!comment.isMultiline) continue;
    if (comment.from > range.from) break;
    if (!rangeContains(comment, range)) continue;
    if (comment.innerRange && rangeContains(comment.innerRange, range)) {
      ranges.push(comment.innerRange);
    }
    ranges.push({ from: comment.from, to: comment.to });
  }
  return sortRangesInnermostFirst(ranges);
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

function getOverlappingSpans<T extends TextRange>(
  spans: readonly T[],
  scope: TextRange
): T[] {
  if (spans.length === 0) return [];
  let low = 0;
  let high = spans.length - 1;
  let first = spans.length;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (spans[mid].to > scope.from) {
      first = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  const overlapping: T[] = [];
  for (let index = first; index < spans.length && spans[index].from < scope.to; index += 1) {
    overlapping.push(spans[index]);
  }
  return overlapping;
}

function isSingleRepeatedChar(token: string): boolean {
  if (token.length === 0) return false;
  const ch = token[0];
  for (let i = 1; i < token.length; i += 1) {
    if (token[i] !== ch) return false;
  }
  return true;
}

function overlapsSortedSpans(
  pos: number,
  end: number,
  spans: readonly TextRange[],
  startIndex: number
): boolean {
  for (let i = startIndex; i < spans.length; i += 1) {
    const span = spans[i];
    if (span.from >= end) return false;
    if (span.to > pos) return true;
  }
  return false;
}

function countUnescapedRun(
  text: string,
  pos: number,
  limit: number,
  ch: string,
  skippedSpans: readonly TextRange[],
  spanIndex: number
): number {
  let count = 0;
  while (
    pos + count < limit &&
    text[pos + count] === ch &&
    !isEscaped(text, pos + count) &&
    !overlapsSortedSpans(pos + count, pos + count + 1, skippedSpans, spanIndex)
  ) {
    count += 1;
  }
  return count;
}

export function addCustomPairRanges(
  text: string,
  scope: TextRange,
  range: TextRange,
  customPairs: readonly CustomPairDelimiter[],
  skippedSpans: readonly TextRange[] = [],
  claimedDelimiterSpansOut?: TextRange[]
): TextRange[] {
  if (customPairs.length === 0 || scope.from >= scope.to) return [];
  const ranges: TextRange[] = [];
  let effectiveSkipped: TextRange[] =
    skippedSpans.length > 0 ? mergeSortedRanges(skippedSpans) : [];

  for (const { open, close } of customPairs) {
    const openLen = open.length;
    const closeLen = close.length;
    if (openLen === 0 || closeLen === 0) continue;

    const newlyClaimed: TextRange[] = [];

    if (open === close) {
      const uniform = isSingleRepeatedChar(open);
      const ch = open[0];
      let openPos = -1;
      let spanIndex = 0;

      for (let pos = scope.from; pos + openLen <= scope.to; pos += 1) {
        while (spanIndex < effectiveSkipped.length && effectiveSkipped[spanIndex].to <= pos) {
          spanIndex += 1;
        }
        if (spanIndex < effectiveSkipped.length && effectiveSkipped[spanIndex].from <= pos) {
          pos = effectiveSkipped[spanIndex].to - 1;
          spanIndex += 1;
          continue;
        }
        if (!text.startsWith(open, pos) || isEscaped(text, pos)) continue;
        if (overlapsSortedSpans(pos, pos + openLen, effectiveSkipped, spanIndex)) continue;
        if (uniform) {
          if (pos > scope.from && text[pos - 1] === ch && !isEscaped(text, pos - 1)) continue;
          if (pos + openLen < scope.to && text[pos + openLen] === ch) continue;
        }
        if (openPos === -1) {
          openPos = pos;
          pos += openLen - 1;
        } else {
          pushPairWithInner(ranges, openPos, openPos + openLen, pos, pos + openLen, range);
          newlyClaimed.push({ from: openPos, to: openPos + openLen });
          newlyClaimed.push({ from: pos, to: pos + openLen });
          openPos = -1;
          pos += openLen - 1;
        }
      }
    } else {
      const openUniform = openLen >= 2 && isSingleRepeatedChar(open);
      const closeBeforeOpen = closeLen > openLen && close.startsWith(open);
      const stack: number[] = [];
      let spanIndex = 0;
      let cachedRunEnd = -1;

      const tryMatchOpen = (pos: number): boolean => {
        if (pos + openLen > scope.to || !text.startsWith(open, pos)) return false;
        if (overlapsSortedSpans(pos, pos + openLen, effectiveSkipped, spanIndex)) return false;
        if (openUniform) {
          // For uniform multi-char openers like `{{` in `{{{foo}}}`, leave extra remainder
          // chars (e.g. outer `{`) for shorter/built-in pairs so inner `{{foo}}` stays balanced.
          // Cache the contiguous run end so long opener runs stay strictly O(N).
          if (pos >= cachedRunEnd) {
            cachedRunEnd =
              pos + countUnescapedRun(text, pos, scope.to, open[0], effectiveSkipped, spanIndex);
          }
          if ((cachedRunEnd - pos) % openLen !== 0) return false;
        }
        stack.push(pos);
        return true;
      };

      const tryMatchClose = (pos: number): boolean => {
        if (stack.length === 0 || pos + closeLen > scope.to || !text.startsWith(close, pos)) {
          return false;
        }
        if (overlapsSortedSpans(pos, pos + closeLen, effectiveSkipped, spanIndex)) return false;
        const openPos = stack.pop()!;
        pushPairWithInner(ranges, openPos, openPos + openLen, pos, pos + closeLen, range);
        // Preserve built-in Markdown link `[text](url)`, wikilink `[[...]]`, and embed `![[...]]`
        // detection if user explicitly duplicates `(`, `[`, or `[[` in customPairs.
        const isBuiltInLinkBracket =
          (open === "(" && close === ")") ||
          (open === "[" && close === "]") ||
          (open === "[[" &&
            close === "]]" &&
            openPos > scope.from &&
            text[openPos - 1] === "!" &&
            !isEscaped(text, openPos - 1));
        if (!isBuiltInLinkBracket) {
          newlyClaimed.push({ from: openPos, to: openPos + openLen });
          newlyClaimed.push({ from: pos, to: pos + closeLen });
        }
        return true;
      };

      for (let pos = scope.from; pos < scope.to; pos += 1) {
        while (spanIndex < effectiveSkipped.length && effectiveSkipped[spanIndex].to <= pos) {
          spanIndex += 1;
        }
        if (spanIndex < effectiveSkipped.length && effectiveSkipped[spanIndex].from <= pos) {
          pos = effectiveSkipped[spanIndex].to - 1;
          spanIndex += 1;
          continue;
        }
        if (isEscaped(text, pos)) continue;

        if (closeBeforeOpen) {
          if (tryMatchClose(pos)) {
            pos += closeLen - 1;
            continue;
          }
          if (tryMatchOpen(pos)) {
            pos += openLen - 1;
          }
        } else {
          if (tryMatchOpen(pos)) {
            pos += openLen - 1;
            continue;
          }
          if (tryMatchClose(pos)) {
            pos += closeLen - 1;
          }
        }
      }
    }

    if (newlyClaimed.length > 0) {
      if (claimedDelimiterSpansOut) {
        claimedDelimiterSpansOut.push(...newlyClaimed);
      }
      effectiveSkipped = mergeSortedRanges([...effectiveSkipped, ...newlyClaimed]);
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
  includeInlineCode = true,
  documentInlineCodeSpans?: readonly InlineCodeSpan[],
  documentObsidianComments?: readonly ObsidianCommentRange[],
  customPairs?: readonly CustomPairDelimiter[]
): TextRange[] {
  if (!includeMarkdownDelimiters) {
    const claimedCustom: TextRange[] = [];
    const customRanges =
      customPairs && customPairs.length > 0
        ? addCustomPairRanges(text, scope, range, customPairs, [], claimedCustom)
        : [];
    const asymSkipped = claimedCustom.length > 0 ? mergeSortedRanges(claimedCustom) : [];
    const base = addAsymmetricPairRanges(text, scope, range, asymSkipped, false);
    if (customRanges.length > 0) {
      base.push(...customRanges);
    }
    return sortRangesInnermostFirst(base);
  }

  const inlineCodeSpans = includeInlineCode
    ? documentInlineCodeSpans
      ? getOverlappingSpans(documentInlineCodeSpans, scope)
      : findInlineCodeSpansInScope(text, scope)
    : [];

  const overlappingComments = includeInlineCode
    ? documentObsidianComments
      ? getOverlappingSpans(documentObsidianComments, scope)
      : text.slice(scope.from, scope.to).includes("%%")
        ? parseObsidianCommentsInMaskedText(
            text,
            maskRanges(text, inlineCodeSpans),
            scope.from,
            scope.to
          )
        : []
    : [];

  // Isolate unmatched delimiters inside Obsidian comments from surrounding prose pairs/links/emphasis
  const outerSkippedSpans =
    overlappingComments.length > 0
      ? mergeSortedRanges([...inlineCodeSpans, ...overlappingComments])
      : inlineCodeSpans;

  const claimedCustomDelimiters: TextRange[] = [];
  const customRanges =
    customPairs && customPairs.length > 0
      ? addCustomPairRanges(
          text,
          scope,
          range,
          customPairs,
          outerSkippedSpans,
          claimedCustomDelimiters
        )
      : [];
  const builtInSkippedSpans =
    claimedCustomDelimiters.length > 0
      ? mergeSortedRanges([...outerSkippedSpans, ...claimedCustomDelimiters])
      : outerSkippedSpans;

  const tagExcludedSpans: TextRange[] = [];
  const ranges = addAsymmetricPairRanges(
    text,
    scope,
    range,
    builtInSkippedSpans,
    includeInlineCode,
    includeInlineCode ? tagExcludedSpans : undefined
  );
  ranges.push(
    ...addInlineMarkdownDelimiterRanges(text, scope, range, builtInSkippedSpans, skipListMarker)
  );
  if (customRanges.length > 0) {
    ranges.push(...customRanges);
  }

  if (includeInlineCode) {
    const allTagSkipped =
      tagExcludedSpans.length > 0
        ? mergeSortedRanges([...outerSkippedSpans, ...tagExcludedSpans])
        : outerSkippedSpans;
    ranges.push(...addObsidianTagRanges(text, scope, range, allTagSkipped));

    for (const comment of overlappingComments) {
      if (!comment.isMultiline) {
        if (comment.innerRange && rangeContains(comment.innerRange, range)) {
          ranges.push(comment.innerRange);
        }
        const outer = { from: comment.from, to: comment.to };
        if (rangeContains(outer, range)) ranges.push(outer);
      }
    }

    // If selection lies inside an Obsidian comment's innerRange, allow local inline expansion
    // scoped to the intersection of `scope` and `comment.innerRange`.
    const containingComment = overlappingComments.find(
      (comment) => comment.innerRange !== null && rangeContains(comment.innerRange, range)
    );
    if (containingComment?.innerRange) {
      const localScope = {
        from: Math.max(scope.from, containingComment.innerRange.from),
        to: Math.min(scope.to, containingComment.innerRange.to)
      };
      if (localScope.from < localScope.to) {
        ranges.push(
          ...addSurroundingPairRanges(
            text,
            range,
            true,
            localScope,
            false,
            true,
            documentInlineCodeSpans,
            [],
            customPairs
          )
        );
      }
    }
  }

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
      ranges.push(
        ...addSurroundingPairRanges(
          text,
          range,
          true,
          contentScope,
          false,
          false,
          undefined,
          undefined,
          customPairs
        )
      );
    }
  }

  return sortRangesInnermostFirst(ranges);
}
