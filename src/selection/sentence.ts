import type { DocumentContext, TextRange } from "./types";
import { isInlineWhitespace, isWhitespace, rangeContains, sortRangesInnermostFirst } from "./utils";
import { getDocumentInlineCodeSpans, getDocumentObsidianComments } from "./pairs";
import { getDocumentLatexRanges } from "./latex";

interface TextSegment {
  segment: string;
  index: number;
}

interface SegmenterLike {
  segment(input: string): Iterable<TextSegment>;
}

type IntlWithSegmenter = {
  Segmenter?: new (
    locales?: string | string[],
    options?: { granularity?: "grapheme" | "word" | "sentence" }
  ) => SegmenterLike;
};

function getSentenceSegmenter(): SegmenterLike | null {
  const intlWithSegmenter = Intl as unknown as IntlWithSegmenter;
  if (typeof intlWithSegmenter.Segmenter !== "function") return null;
  return new intlWithSegmenter.Segmenter(undefined, { granularity: "sentence" });
}

const KNOWN_ABBREVIATION_END =
  /(?:^|[\s([{"'“‘（【「『《])(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|prof|sr|jr|st|no|fig|vol|al|inc|ltd|corp|dept|est|approx|misc|p|pp|u\.s|u\.k|a\.m|p\.m)\.$/iu;
const SINGLE_INITIAL_END = /(?:^|[\s([{"'“‘（【「『《])[\p{Lu}]\.$/u;

const CLOSING_TRAILERS = new Set([
  '"',
  "'",
  "”",
  "’",
  ")",
  "）",
  "]",
  "】",
  "}",
  "》",
  "」",
  "』"
]);

const INLINE_MARKERS = ["***", "___", "**", "__", "~~", "==", "*", "~"] as const;

const TERMINAL_PUNCTUATION_END = /(?:[.!?。！？；…]["'”’)\]）】}》」』*~_]*)$/u;

const URL_PATTERN = /https?:\/\/[^\s<>()]+/gu;
const MD_LINK_DEST_PATTERN = /\]\(([^)\r\n]+)\)/gu;
const DOTTED_NUMBER_OR_VERSION_PATTERN = /\b[vV]?\d+(?:\.\d+)+\b/gu;
const DOTTED_IDENTIFIER_PATTERN = /\b[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}\p{N}_]+)+\b/gu;

const PAIR_OPEN_TO_CLOSE: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "（": "）",
  "【": "】",
  "「": "」",
  "『": "』",
  "《": "》",
  "“": "”",
  "‘": "’"
};
const PAIR_CLOSERS = new Set(Object.values(PAIR_OPEN_TO_CLOSE));

interface RelativeSpan {
  from: number;
  to: number;
}

function collectProtectedSpans(
  context: DocumentContext,
  scope: TextRange,
  scopeText: string
): RelativeSpan[] {
  const spans: RelativeSpan[] = [];

  const pushGlobal = (from: number, to: number): void => {
    if (to <= scope.from || from >= scope.to) return;
    spans.push({
      from: Math.max(0, from - scope.from),
      to: Math.min(scopeText.length, to - scope.from)
    });
  };

  for (const span of getDocumentInlineCodeSpans(context)) {
    pushGlobal(span.from, span.to);
  }
  for (const comment of getDocumentObsidianComments(context)) {
    pushGlobal(comment.from, comment.to);
  }
  for (const latex of getDocumentLatexRanges(context)) {
    pushGlobal(latex.from, latex.to);
  }

  for (const pattern of [
    URL_PATTERN,
    MD_LINK_DEST_PATTERN,
    DOTTED_NUMBER_OR_VERSION_PATTERN,
    DOTTED_IDENTIFIER_PATTERN
  ]) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(scopeText)) !== null) {
      if (match[0].length > 0) {
        spans.push({ from: match.index, to: match.index + match[0].length });
      }
    }
  }

  if (spans.length <= 1) return spans;
  spans.sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: RelativeSpan[] = [spans[0]];
  for (let i = 1; i < spans.length; i += 1) {
    const prev = merged[merged.length - 1];
    const next = spans[i];
    if (next.from <= prev.to) {
      prev.to = Math.max(prev.to, next.to);
    } else {
      merged.push(next);
    }
  }
  return merged;
}

function isInsideProtectedSpan(spans: readonly RelativeSpan[], pos: number): boolean {
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (pos < span.from) return false;
    if (pos > span.from && pos < span.to) return true;
  }
  return false;
}

function collectFallbackSplits(scopeText: string): number[] {
  const splits: number[] = [];
  const len = scopeText.length;

  for (let i = 0; i < len; i += 1) {
    const ch = scopeText[i];
    if (ch === "\n") {
      splits.push(i + 1);
      continue;
    }
    const isCjkTerm = ch === "。" || ch === "！" || ch === "？" || ch === "；" || ch === "…";
    const isAsciiTerm = ch === "." || ch === "!" || ch === "?";
    if (!isCjkTerm && !isAsciiTerm) continue;

    // Consume repeated terminal punctuation (e.g. "...", "?!", "！！")
    let end = i + 1;
    while (
      end < len &&
      (scopeText[end] === "." ||
        scopeText[end] === "!" ||
        scopeText[end] === "?" ||
        scopeText[end] === "。" ||
        scopeText[end] === "！" ||
        scopeText[end] === "？" ||
        scopeText[end] === "…")
    ) {
      end += 1;
    }

    // Consume immediately following closing quotes/brackets
    while (end < len && CLOSING_TRAILERS.has(scopeText[end])) {
      end += 1;
    }

    if (isAsciiTerm) {
      // ASCII terminal punctuation must be followed by whitespace, newline, CJK, or EOF
      if (end < len && !isWhitespace(scopeText[end]) && !isCjkChar(scopeText[end])) {
        i = end - 1;
        continue;
      }
    }

    // Consume trailing inline whitespace so split boundary matches Intl.Segmenter style
    while (end < len && isInlineWhitespace(scopeText[end])) {
      end += 1;
    }
    splits.push(end);
    i = end - 1;
  }

  return splits;
}

function isCjkChar(ch: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch);
}

function collectRawSplits(scopeText: string): number[] {
  const splitSet = new Set<number>();
  const segmenter = getSentenceSegmenter();

  if (segmenter) {
    for (const seg of segmenter.segment(scopeText)) {
      const end = seg.index + seg.segment.length;
      if (end > 0 && end < scopeText.length) {
        splitSet.add(end);
      }
    }
  } else {
    for (const pos of collectFallbackSplits(scopeText)) {
      if (pos > 0 && pos < scopeText.length) {
        splitSet.add(pos);
      }
    }
  }

  // Always add Chinese fullwidth semicolon `；` boundaries (Intl.Segmenter does not break on `；`)
  for (let i = 0; i < scopeText.length; i += 1) {
    if (scopeText[i] !== "；") continue;
    let end = i + 1;
    while (end < scopeText.length && CLOSING_TRAILERS.has(scopeText[end])) {
      end += 1;
    }
    while (end < scopeText.length && isInlineWhitespace(scopeText[end])) {
      end += 1;
    }
    if (end > 0 && end < scopeText.length) {
      splitSet.add(end);
    }
  }

  return [...splitSet].sort((a, b) => a - b);
}

function countMarkerOccurrences(text: string, marker: string): number {
  let count = 0;
  let pos = 0;
  while (pos < text.length) {
    const idx = text.indexOf(marker, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + marker.length;
  }
  return count;
}

function hasUnbalancedPairs(
  scopeText: string,
  segmentStart: number,
  splitPos: number,
  protectedSpans: readonly RelativeSpan[]
): boolean {
  const stack: string[] = [];
  let inDoubleQuote = false;

  for (let i = segmentStart; i < splitPos; i += 1) {
    if (isInsideProtectedSpan(protectedSpans, i)) continue;
    const ch = scopeText[i];
    if (ch === '"') {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (PAIR_OPEN_TO_CLOSE[ch]) {
      stack.push(PAIR_OPEN_TO_CLOSE[ch]);
    } else if (PAIR_CLOSERS.has(ch) && stack.length > 0 && stack[stack.length - 1] === ch) {
      stack.pop();
    }
  }

  if (stack.length === 0 && !inDoubleQuote) return false;

  // Only treat as unbalanced if a matching closer actually appears later in scopeText
  const rest = scopeText.slice(splitPos);
  if (inDoubleQuote && rest.includes('"')) return true;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (rest.includes(stack[i])) return true;
  }
  return false;
}

function splitScopeIntoSentences(
  scopeText: string,
  protectedSpans: readonly RelativeSpan[]
): RelativeSpan[] {
  if (scopeText.length === 0) return [];
  const rawSplits = collectRawSplits(scopeText);
  const sentences: RelativeSpan[] = [];
  let segStart = 0;

  for (let idx = 0; idx < rawSplits.length; idx += 1) {
    let splitPos = rawSplits[idx];
    if (splitPos <= segStart || splitPos >= scopeText.length) continue;

    // 1. Never split inside inline code, comments, LaTeX, URLs, versions, or dotted identifiers
    if (isInsideProtectedSpan(protectedSpans, splitPos)) continue;

    // 2. Pull any immediately following Markdown inline closing markers (e.g. `**bold.** Next.`)
    //    or closing quote/bracket trailers attached without whitespace onto the current sentence
    let pulled = true;
    while (pulled && splitPos < scopeText.length) {
      pulled = false;
      for (const marker of INLINE_MARKERS) {
        if (scopeText.startsWith(marker, splitPos)) {
          const beforeText = scopeText.slice(segStart, splitPos);
          if (countMarkerOccurrences(beforeText, marker) % 2 === 1) {
            splitPos += marker.length;
            while (splitPos < scopeText.length && isInlineWhitespace(scopeText[splitPos])) {
              splitPos += 1;
            }
            pulled = true;
            break;
          }
        }
      }
      if (!pulled && CLOSING_TRAILERS.has(scopeText[splitPos])) {
        const prevChar = scopeText[splitPos - 1];
        if (prevChar && !isWhitespace(prevChar)) {
          splitPos += 1;
          while (splitPos < scopeText.length && isInlineWhitespace(scopeText[splitPos])) {
            splitPos += 1;
          }
          pulled = true;
        }
      }
    }

    if (splitPos >= scopeText.length) break;

    // 3. Check newline splits: merge soft-wrapped lines unless line before \n ends with terminal punctuation
    if (scopeText[splitPos - 1] === "\n") {
      let beforeNewline = splitPos - 1;
      while (
        beforeNewline > segStart &&
        (scopeText[beforeNewline - 1] === "\r" || isInlineWhitespace(scopeText[beforeNewline - 1]))
      ) {
        beforeNewline -= 1;
      }
      const lineSegment = scopeText.slice(segStart, beforeNewline);
      if (!TERMINAL_PUNCTUATION_END.test(lineSegment)) {
        continue;
      }
    }

    // 4. Trim trailing whitespace on the candidate sentence to inspect its ending token
    let trimmedEnd = splitPos;
    while (trimmedEnd > segStart && isWhitespace(scopeText[trimmedEnd - 1])) {
      trimmedEnd -= 1;
    }
    const candidateBefore = scopeText.slice(segStart, trimmedEnd);

    // Avoid splitting on common abbreviations or single-letter initials
    if (
      KNOWN_ABBREVIATION_END.test(candidateBefore) ||
      (SINGLE_INITIAL_END.test(candidateBefore) && !/^\s*$/u.test(scopeText.slice(splitPos)))
    ) {
      continue;
    }

    // 5. Avoid splitting in the middle of a balanced quote or bracket pair
    if (hasUnbalancedPairs(scopeText, segStart, splitPos, protectedSpans)) {
      continue;
    }

    // Emit trimmed sentence span
    let trimmedStart = segStart;
    while (trimmedStart < trimmedEnd && isWhitespace(scopeText[trimmedStart])) {
      trimmedStart += 1;
    }
    if (trimmedStart < trimmedEnd) {
      sentences.push({ from: trimmedStart, to: trimmedEnd });
    }
    segStart = splitPos;
  }

  // Final trailing segment
  let finalStart = segStart;
  let finalEnd = scopeText.length;
  while (finalStart < finalEnd && isWhitespace(scopeText[finalStart])) finalStart += 1;
  while (finalEnd > finalStart && isWhitespace(scopeText[finalEnd - 1])) finalEnd -= 1;
  if (finalStart < finalEnd) {
    sentences.push({ from: finalStart, to: finalEnd });
  }

  return sentences;
}

function findEnclosingQuotedScopes(
  scopeText: string,
  relRange: RelativeSpan,
  protectedSpans: readonly RelativeSpan[]
): RelativeSpan[] {
  const results: RelativeSpan[] = [];
  const stack: Array<{ close: string; openEnd: number }> = [];
  let doubleQuoteOpenEnd = -1;

  for (let i = 0; i < scopeText.length; i += 1) {
    if (isInsideProtectedSpan(protectedSpans, i)) continue;
    const ch = scopeText[i];
    if (ch === '"') {
      if (doubleQuoteOpenEnd === -1) {
        doubleQuoteOpenEnd = i + 1;
      } else {
        const inner = { from: doubleQuoteOpenEnd, to: i };
        if (inner.from < inner.to && rangeContains(inner, relRange)) {
          results.push(inner);
        }
        doubleQuoteOpenEnd = -1;
      }
      continue;
    }
    const expectedClose = PAIR_OPEN_TO_CLOSE[ch];
    if (expectedClose) {
      stack.push({ close: expectedClose, openEnd: i + 1 });
    } else if (PAIR_CLOSERS.has(ch)) {
      for (let s = stack.length - 1; s >= 0; s -= 1) {
        if (stack[s].close === ch) {
          const entry = stack[s];
          stack.length = s;
          const inner = { from: entry.openEnd, to: i };
          if (inner.from < inner.to && rangeContains(inner, relRange)) {
            results.push(inner);
          }
          break;
        }
      }
    }
  }

  return sortRangesInnermostFirst(results);
}

const MAX_SENTENCE_SCOPE_LENGTH = 16384;

/**
 * Finds sentence ranges containing `range` within `scope`, sorted innermost-first.
 * Handles both outer sentences and inner sentences inside multi-sentence quotes/brackets.
 */
export function findContainingSentenceRanges(
  context: DocumentContext,
  range: TextRange,
  scope: TextRange
): TextRange[] {
  if (scope.from >= scope.to || !rangeContains(scope, range)) return [];
  if (scope.to - scope.from > MAX_SENTENCE_SCOPE_LENGTH) return [];
  const scopeText = context.text.slice(scope.from, scope.to);
  if (scopeText.trim().length === 0) return [];

  const relRange: RelativeSpan = {
    from: range.from - scope.from,
    to: range.to - scope.from
  };
  const protectedSpans = collectProtectedSpans(context, scope, scopeText);
  const candidates: TextRange[] = [];

  const outerSentences = splitScopeIntoSentences(scopeText, protectedSpans);
  if (outerSentences.length > 1) {
    for (const s of outerSentences) {
      if (rangeContains(s, relRange)) {
        candidates.push({ from: scope.from + s.from, to: scope.from + s.to });
        break;
      }
    }
  }

  // Also check inner sentences inside multi-sentence quotes/brackets (e.g. `他说：“第一句。第二句。”然后走了。`)
  const enclosingQuotes = findEnclosingQuotedScopes(scopeText, relRange, protectedSpans);
  for (const q of enclosingQuotes) {
    const subText = scopeText.slice(q.from, q.to);
    const subProtected: RelativeSpan[] = [];
    for (const sp of protectedSpans) {
      if (sp.to <= q.from || sp.from >= q.to) continue;
      subProtected.push({
        from: Math.max(0, sp.from - q.from),
        to: Math.min(subText.length, sp.to - q.from)
      });
    }
    const subSentences = splitScopeIntoSentences(subText, subProtected);
    if (subSentences.length > 1) {
      const subRel: RelativeSpan = {
        from: relRange.from - q.from,
        to: relRange.to - q.from
      };
      for (const s of subSentences) {
        if (rangeContains(s, subRel)) {
          candidates.push({
            from: scope.from + q.from + s.from,
            to: scope.from + q.from + s.to
          });
          break;
        }
      }
    }
  }

  return sortRangesInnermostFirst(candidates);
}
