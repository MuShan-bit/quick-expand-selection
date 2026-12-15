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
  pushPairWithInner,
  rangeContains,
  sortRangesInnermostFirst
} from "./utils";
import { getCodePointAt, getCodePointBefore, isWord } from "./word";
import { isLineInsideFence } from "./code";
import { isLineInsideFrontmatter } from "./document";
import { ATX_HEADING_LINE } from "./heading";
import { getListInfo, LIST_MARKER } from "./list";

const INTERRUPTING_LIST_MARKER = /^\s*(?:[-+*]|1[.)])\s+\S/u;
const BLOCKQUOTE_PREFIX = /^\s{0,3}>[ \t]?/u;
const THEMATIC_OR_SETEXT_LINE =
  /^\s{0,3}(?:=+\s*|-+\s*|(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u;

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
  let inListRun = false;

  const flushRun = (): void => {
    if (runStart !== null) {
      spans.push(...findInlineCodeSpansInRange(text, runStart, runEnd));
      runStart = null;
    }
    inListRun = false;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineText = line.text.endsWith("\r") ? line.text.slice(0, -1) : line.text;
    if (shouldSkipLine?.(index) || isBlankLine(lineText)) {
      flushRun();
      currentQuoteDepth = 0;
      continue;
    }

    const isAtLineStart = line.start === 0 || text[line.start - 1] === "\n";
    if (!isAtLineStart) {
      if (runStart === null) runStart = line.start;
      runEnd = line.end;
      continue;
    }

    const { quoteDepth, innerText } = stripBlockquoteMarkers(lineText);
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

    const startsListItem =
      runStart === null || inListRun
        ? LIST_MARKER.test(innerText)
        : INTERRUPTING_LIST_MARKER.test(innerText);
    if (startsListItem) {
      flushRun();
      currentQuoteDepth = quoteDepth;
      runStart = line.start;
      runEnd = line.end;
      inListRun = true;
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
