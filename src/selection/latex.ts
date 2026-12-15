import type { DocumentContext, TextRange } from "./types";
import {
  isEscaped,
  isInlineWhitespace,
  isWhitespace,
  maskRanges,
  rangeContains,
  sortRangesInnermostFirst
} from "./utils";
import { rangeOverlapsFence } from "./code";
import { getDocumentInlineCodeSpans } from "./pairs";

const LATEX_ENV_TOKEN = /\\(?:begin\{([^}\r\n]+)\}|end\{([^}\r\n]+)\}|\[|\])/gu;
const LATEX_INLINE_PATTERN =
  /(?<![\\$])\$\$(?:[^\\$]|\\[\s\S]|\$(?!\$))*?\$\$(?!\$)|(?<!\\)\\\((?:[^\\]|\\[^)])*?\\\)|(?<![\\$])\$(?!\$|\s)(?:[^$\n\\]|\\.)*?(?<!\s|\\)\$(?!\$|\d)/gu;

interface LatexStackEntry {
  openStart: number;
  openEnd: number;
  environment: string | null;
}

// For multi-line LaTeX blocks, strip only the delimiter-line newlines while preserving
// line indentation and internal blank lines (consistent with FenceContext.contentRange).
// For single-line LaTeX forms, trim inline whitespace adjacent to the delimiters.
function getLatexInnerRange(text: string, openEnd: number, closeStart: number): TextRange | null {
  if (openEnd >= closeStart) return null;

  let from = openEnd;
  let to = closeStart;

  let lead = from;
  while (lead < to && isInlineWhitespace(text[lead])) lead += 1;
  if (lead < to && text[lead] === "\r" && lead + 1 < to && text[lead + 1] === "\n") {
    from = lead + 2;
  } else if (lead < to && text[lead] === "\n") {
    from = lead + 1;
  } else {
    from = lead;
  }

  let trail = to;
  while (trail > from && isInlineWhitespace(text[trail - 1])) trail -= 1;
  if (trail > from && text[trail - 1] === "\n") {
    to = trail - 1;
    if (to > from && text[to - 1] === "\r") to -= 1;
  } else {
    to = trail;
  }

  if (from >= to) return null;
  for (let index = from; index < to; index += 1) {
    if (!isWhitespace(text[index])) return { from, to };
  }
  return null;
}

function pushLatexRanges(
  ranges: TextRange[],
  text: string,
  openStart: number,
  openEnd: number,
  closeStart: number,
  closeEnd: number
): void {
  const outer = { from: openStart, to: closeEnd };
  const inner = getLatexInnerRange(text, openEnd, closeStart);
  if (inner) {
    ranges.push(inner);
  }
  ranges.push(outer);
}

function parseAllLatexRanges(context: DocumentContext): TextRange[] {
  const { text, lines, fences } = context;
  const hasDollar = text.includes("$");
  const hasBackslash = text.includes("\\");
  if (!hasDollar && !hasBackslash) {
    return [];
  }

  const inlineCodeSpans = getDocumentInlineCodeSpans(context);
  const ranges: TextRange[] = [];

  // Mask fenced code blocks and inline code spans to spaces so `$` / `$$` /
  // `\[` / `\begin{...}` inside code cannot act as LaTeX delimiters. Only reject
  // candidates that overlap a fenced code block so real math containing backticks
  // (e.g. `$a `b` c$`) still matches.
  const excludedRanges: TextRange[] = [
    ...fences.map((fence) => fence.range),
    ...inlineCodeSpans
  ];
  const maskedText = maskRanges(text, excludedRanges);

  if (hasBackslash) {
    const stack: LatexStackEntry[] = [];
    let fenceCursor = 0;

    for (let index = 0; index < lines.length; index += 1) {
      while (fenceCursor < fences.length && fences[fenceCursor].endLine < index) {
        fenceCursor += 1;
      }
      if (fenceCursor < fences.length && index >= fences[fenceCursor].startLine) continue;

      const line = lines[index];
      const maskedLine = maskedText.slice(line.start, line.end);
      if (!maskedLine.includes("\\")) continue;

      for (const tokenMatch of maskedLine.matchAll(LATEX_ENV_TOKEN)) {
        const tokenStart = line.start + (tokenMatch.index ?? 0);
        if (isEscaped(text, tokenStart)) continue;
        const tokenEnd = tokenStart + tokenMatch[0].length;
        const beginEnv = tokenMatch[1];
        const endEnv = tokenMatch[2];

        if (beginEnv !== undefined || tokenMatch[0] === "\\[") {
          stack.push({
            openStart: tokenStart,
            openEnd: tokenEnd,
            environment: beginEnv ?? null
          });
          continue;
        }

        const targetEnvironment = endEnv ?? null;
        for (let stackIndex = stack.length - 1; stackIndex >= 0; stackIndex -= 1) {
          if (stack[stackIndex].environment !== targetEnvironment) continue;
          const opening = stack[stackIndex];
          stack.length = stackIndex;
          const outer = { from: opening.openStart, to: tokenEnd };
          if (!rangeOverlapsFence(fences, outer)) {
            pushLatexRanges(ranges, text, opening.openStart, opening.openEnd, tokenStart, tokenEnd);
          }
          break;
        }
      }
    }

    while (stack.length > 0) {
      const opening = stack.pop();
      if (!opening) continue;
      const outer = { from: opening.openStart, to: text.length };
      if (!rangeOverlapsFence(fences, outer)) {
        pushLatexRanges(ranges, text, opening.openStart, opening.openEnd, text.length, text.length);
      }
    }
  }

  if (maskedText.includes("$") || maskedText.includes("\\(")) {
    for (const match of maskedText.matchAll(LATEX_INLINE_PATTERN)) {
      const matched = match[0];
      const from = match.index ?? 0;
      const to = from + matched.length;
      const candidate = { from, to };
      if (rangeOverlapsFence(fences, candidate)) continue;
      const delimiterLength = matched.startsWith("$$") || matched.startsWith("\\(") ? 2 : 1;
      pushLatexRanges(ranges, text, from, from + delimiterLength, to - delimiterLength, to);
    }
  }

  return sortRangesInnermostFirst(ranges);
}

export function getDocumentLatexRanges(context: DocumentContext): TextRange[] {
  if (!context.latexRanges) {
    context.latexRanges = parseAllLatexRanges(context);
  }
  return context.latexRanges;
}

export function findContainingLatexRanges(context: DocumentContext, range: TextRange): TextRange[] {
  const allRanges = getDocumentLatexRanges(context);
  if (allRanges.length === 0) return [];
  const containing: TextRange[] = [];
  for (const candidate of allRanges) {
    if (rangeContains(candidate, range)) {
      containing.push(candidate);
    }
  }
  return containing;
}
