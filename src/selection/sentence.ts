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

let cachedSentenceSegmenter: SegmenterLike | null = null;

function getSentenceSegmenter(): SegmenterLike | null {
  const intlWithSegmenter = Intl as unknown as IntlWithSegmenter;
  if (typeof intlWithSegmenter.Segmenter !== "function") return null;
  if (!cachedSentenceSegmenter) {
    cachedSentenceSegmenter = new intlWithSegmenter.Segmenter(undefined, {
      granularity: "sentence"
    });
  }
  return cachedSentenceSegmenter;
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

const INLINE_MARKERS = ["***", "___", "**", "__", "~~", "==", "*", "_", "~"] as const;
const INLINE_MARKER_CHARS = new Set(["*", "_", "~", "=", "`"]);

const TERMINAL_PUNCTUATION_END = /(?:[.!?。！？；…]["'”’)\]）】}》」』*~_`]*)$/u;
const TERMINAL_CHAR = /[.!?。！？…]/u;
const LATIN_OR_DIGIT_BEFORE_APOS = /[\p{Script=Latin}\p{N}]/u;
const LATIN_AFTER_APOS = /[\p{Script=Latin}]/u;
const WORD_CHAR_BEFORE_OPEN_QUOTE = /[\p{L}\p{N}]/u;
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

// Stop URLs before whitespace, angle/paren delimiters, and CJK / fullwidth characters & punctuation
const URL_PATTERN =
  /https?:\/\/[^\s<>()\u3000-\u303f\uff00-\uffef\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
const URL_TRAILING_PUNCT = /[.,!?;:]+$/u;
const MD_LINK_DEST_PATTERN = /\]\(([^)\r\n]+)\)/gu;
const DOTTED_NUMBER_OR_VERSION_PATTERN = /\b[vV]?\d+(?:\.\d+)+\b/gu;
// Require at least one letter or digit in each dotted segment so Markdown `_em._` / `__bold.__` are not matched
const DOTTED_IDENTIFIER_PATTERN =
  /\b[\p{L}_][\p{L}\p{N}_]*(?:\.(?:_*[\p{L}\p{N}][\p{L}\p{N}_]*))+\b/gu;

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

const MAX_SENTENCE_SCOPE_LENGTH = 16384;

interface RelativeSpan {
  from: number;
  to: number;
}

interface RelativeInlineCodeSpan {
  from: number;
  to: number;
  contentTo: number;
}

function isIntrawordApostrophe(text: string, idx: number): boolean {
  if (idx <= 0 || idx + 1 >= text.length) return false;
  return LATIN_OR_DIGIT_BEFORE_APOS.test(text[idx - 1]) && LATIN_AFTER_APOS.test(text[idx + 1]);
}

function collectProtectedSpans(
  context: DocumentContext,
  scope: TextRange,
  scopeText: string
): { protectedSpans: RelativeSpan[]; inlineCodeSpans: RelativeInlineCodeSpan[] } {
  const spans: RelativeSpan[] = [];
  const inlineCodeSpans: RelativeInlineCodeSpan[] = [];

  const pushGlobal = (from: number, to: number): void => {
    if (to <= scope.from || from >= scope.to) return;
    spans.push({
      from: Math.max(0, from - scope.from),
      to: Math.min(scopeText.length, to - scope.from)
    });
  };

  for (const span of getDocumentInlineCodeSpans(context)) {
    if (span.to <= scope.from || span.from >= scope.to) continue;
    const relFrom = Math.max(0, span.from - scope.from);
    const relTo = Math.min(scopeText.length, span.to - scope.from);
    const relContentTo = Math.max(relFrom, Math.min(relTo, span.contentTo - scope.from));
    spans.push({ from: relFrom, to: relTo });
    inlineCodeSpans.push({ from: relFrom, to: relTo, contentTo: relContentTo });
  }
  for (const comment of getDocumentObsidianComments(context)) {
    pushGlobal(comment.from, comment.to);
  }
  for (const latex of getDocumentLatexRanges(context)) {
    pushGlobal(latex.from, latex.to);
  }

  URL_PATTERN.lastIndex = 0;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = URL_PATTERN.exec(scopeText)) !== null) {
    const trimmed = urlMatch[0].replace(URL_TRAILING_PUNCT, "");
    if (trimmed.length > 0) {
      spans.push({ from: urlMatch.index, to: urlMatch.index + trimmed.length });
    }
  }

  for (const pattern of [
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

  if (spans.length <= 1) return { protectedSpans: spans, inlineCodeSpans };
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
  return { protectedSpans: merged, inlineCodeSpans };
}

function isSplitInProtectedSpan(spans: readonly RelativeSpan[], pos: number): boolean {
  let low = 0;
  let high = spans.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const span = spans[mid];
    if (pos <= span.from) {
      high = mid - 1;
    } else if (pos >= span.to) {
      low = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function findInlineCodeEndingSplit(
  scopeText: string,
  inlineCodeSpans: readonly RelativeInlineCodeSpan[],
  splitPos: number
): number | null {
  for (let i = 0; i < inlineCodeSpans.length; i += 1) {
    const span = inlineCodeSpans[i];
    if (splitPos < span.from) break;
    if (splitPos > span.from && splitPos <= span.contentTo) {
      // Allow split when terminal punctuation sits immediately before closing backtick(s)
      // (e.g. "Run `code.` Next sentence."), leaving internal dots like "`a. b`" protected
      let afterPunct = splitPos;
      while (afterPunct < span.contentTo && isInlineWhitespace(scopeText[afterPunct])) {
        afterPunct += 1;
      }
      if (afterPunct !== span.contentTo) return null;
      const beforeChar = scopeText[splitPos - 1];
      if (!beforeChar || !TERMINAL_CHAR.test(beforeChar)) return null;
      let nextPos = span.to;
      while (nextPos < scopeText.length && CLOSING_TRAILERS.has(scopeText[nextPos])) {
        nextPos += 1;
      }
      let lookahead = nextPos;
      while (
        lookahead < scopeText.length &&
        (INLINE_MARKER_CHARS.has(scopeText[lookahead]) || CLOSING_TRAILERS.has(scopeText[lookahead]))
      ) {
        lookahead += 1;
      }
      if (
        lookahead < scopeText.length &&
        !isWhitespace(scopeText[lookahead]) &&
        !CJK_CHAR.test(scopeText[lookahead])
      ) {
        return null;
      }
      while (nextPos < scopeText.length && isInlineWhitespace(scopeText[nextPos])) {
        nextPos += 1;
      }
      return nextPos;
    }
  }
  return null;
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
      // Look past any closing Markdown inline formatting markers (e.g. `**bold.** Next.`)
      // before checking whether ASCII terminal punctuation is followed by whitespace / CJK / EOF
      let lookahead = end;
      while (lookahead < len && (INLINE_MARKER_CHARS.has(scopeText[lookahead]) || CLOSING_TRAILERS.has(scopeText[lookahead]))) {
        lookahead += 1;
      }
      if (lookahead < len && !isWhitespace(scopeText[lookahead]) && !CJK_CHAR.test(scopeText[lookahead])) {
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

function countMarkerOccurrences(
  text: string,
  from: number,
  to: number,
  marker: string
): number {
  let count = 0;
  let pos = from;
  while (pos + marker.length <= to) {
    const idx = text.indexOf(marker, pos);
    if (idx === -1 || idx + marker.length > to) break;
    count += 1;
    pos = idx + marker.length;
  }
  return count;
}

function hasNonWhitespaceFrom(text: string, from: number): boolean {
  for (let i = from; i < text.length; i += 1) {
    if (!isWhitespace(text[i])) return true;
  }
  return false;
}

function buildLastCloserIndex(
  scopeText: string,
  protectedSpans: readonly RelativeSpan[]
): Map<string, number> {
  const lastIndex = new Map<string, number>();
  let spanIdx = 0;

  for (let i = 0; i < scopeText.length; i += 1) {
    while (spanIdx < protectedSpans.length && protectedSpans[spanIdx].to <= i) {
      spanIdx += 1;
    }
    if (spanIdx < protectedSpans.length && protectedSpans[spanIdx].from <= i) {
      i = protectedSpans[spanIdx].to - 1;
      continue;
    }
    const ch = scopeText[i];
    if (ch === '"') {
      lastIndex.set(ch, i);
    } else if (ch === "'") {
      if (!isIntrawordApostrophe(scopeText, i)) lastIndex.set(ch, i);
    } else if (ch === "’") {
      if (!isIntrawordApostrophe(scopeText, i)) lastIndex.set(ch, i);
    } else if (PAIR_CLOSERS.has(ch)) {
      lastIndex.set(ch, i);
    }
  }

  return lastIndex;
}

function splitScopeIntoSentences(
  scopeText: string,
  protectedSpans: readonly RelativeSpan[],
  inlineCodeSpans: readonly RelativeInlineCodeSpan[]
): RelativeSpan[] {
  if (scopeText.length === 0) return [];
  const rawSplits = collectRawSplits(scopeText);
  if (rawSplits.length === 0) {
    let start = 0;
    let end = scopeText.length;
    while (start < end && isWhitespace(scopeText[start])) start += 1;
    while (end > start && isWhitespace(scopeText[end - 1])) end -= 1;
    return start < end ? [{ from: start, to: end }] : [];
  }

  const lastCloserIndex = buildLastCloserIndex(scopeText, protectedSpans);
  const sentences: RelativeSpan[] = [];
  let segStart = 0;

  // Incremental O(N) pair/quote balance tracker across segStart..scanPos
  const balanceStack: string[] = [];
  let inDoubleQuote = false;
  let inSingleQuote = false;
  let scanPos = 0;
  let spanIdx = 0;

  const advanceBalanceTo = (targetPos: number): void => {
    while (scanPos < targetPos) {
      while (spanIdx < protectedSpans.length && protectedSpans[spanIdx].to <= scanPos) {
        spanIdx += 1;
      }
      if (spanIdx < protectedSpans.length && protectedSpans[spanIdx].from <= scanPos) {
        scanPos = Math.min(targetPos, protectedSpans[spanIdx].to);
        continue;
      }
      const ch = scopeText[scanPos];
      if (ch === '"') {
        inDoubleQuote = !inDoubleQuote;
      } else if (ch === "'") {
        if (!isIntrawordApostrophe(scopeText, scanPos)) {
          if (
            inSingleQuote ||
            scanPos === 0 ||
            !WORD_CHAR_BEFORE_OPEN_QUOTE.test(scopeText[scanPos - 1])
          ) {
            inSingleQuote = !inSingleQuote;
          }
        }
      } else if (PAIR_OPEN_TO_CLOSE[ch]) {
        balanceStack.push(PAIR_OPEN_TO_CLOSE[ch]);
      } else if (PAIR_CLOSERS.has(ch)) {
        if (ch === "’" && isIntrawordApostrophe(scopeText, scanPos)) {
          scanPos += 1;
          continue;
        }
        if (balanceStack.length > 0 && balanceStack[balanceStack.length - 1] === ch) {
          balanceStack.pop();
        }
      }
      scanPos += 1;
    }
  };

  const hasPendingUnclosedPair = (splitPos: number): boolean => {
    if (inDoubleQuote && (lastCloserIndex.get('"') ?? -1) >= splitPos) return true;
    if (inSingleQuote && (lastCloserIndex.get("'") ?? -1) >= splitPos) return true;
    for (let i = balanceStack.length - 1; i >= 0; i -= 1) {
      if ((lastCloserIndex.get(balanceStack[i]) ?? -1) >= splitPos) return true;
    }
    return false;
  };

  for (let idx = 0; idx < rawSplits.length; idx += 1) {
    let splitPos = rawSplits[idx];
    if (splitPos <= segStart || splitPos >= scopeText.length) continue;

    // 1. Never split inside inline code, comments, LaTeX, URLs, versions, or dotted identifiers,
    //    except when terminal punctuation sits right before an inline code closing backtick
    if (isSplitInProtectedSpan(protectedSpans, splitPos)) {
      const codeEndSplit = findInlineCodeEndingSplit(scopeText, inlineCodeSpans, splitPos);
      if (codeEndSplit === null || codeEndSplit >= scopeText.length) continue;
      splitPos = codeEndSplit;
    }

    // 2. Pull any immediately following Markdown inline closing markers (e.g. `**bold.** Next.`)
    //    or closing quote/bracket trailers attached without whitespace onto the current sentence
    let pulled = true;
    while (pulled && splitPos < scopeText.length) {
      pulled = false;
      for (const marker of INLINE_MARKERS) {
        if (scopeText.startsWith(marker, splitPos)) {
          if (countMarkerOccurrences(scopeText, segStart, splitPos, marker) % 2 === 1) {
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
      (SINGLE_INITIAL_END.test(candidateBefore) && hasNonWhitespaceFrom(scopeText, splitPos))
    ) {
      continue;
    }

    // 5. Avoid splitting in the middle of a balanced quote or bracket pair (incremental O(N))
    advanceBalanceTo(splitPos);
    if (hasPendingUnclosedPair(splitPos)) {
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
    balanceStack.length = 0;
    inDoubleQuote = false;
    inSingleQuote = false;
    scanPos = splitPos;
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
  let singleQuoteOpenEnd = -1;
  let spanIdx = 0;

  for (let i = 0; i < scopeText.length; i += 1) {
    while (spanIdx < protectedSpans.length && protectedSpans[spanIdx].to <= i) {
      spanIdx += 1;
    }
    if (spanIdx < protectedSpans.length && protectedSpans[spanIdx].from <= i) {
      i = protectedSpans[spanIdx].to - 1;
      continue;
    }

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
    if (ch === "'") {
      if (isIntrawordApostrophe(scopeText, i)) continue;
      if (singleQuoteOpenEnd === -1) {
        if (i === 0 || !WORD_CHAR_BEFORE_OPEN_QUOTE.test(scopeText[i - 1])) {
          singleQuoteOpenEnd = i + 1;
        }
      } else {
        const inner = { from: singleQuoteOpenEnd, to: i };
        if (inner.from < inner.to && rangeContains(inner, relRange)) {
          results.push(inner);
        }
        singleQuoteOpenEnd = -1;
      }
      continue;
    }
    const expectedClose = PAIR_OPEN_TO_CLOSE[ch];
    if (expectedClose) {
      stack.push({ close: expectedClose, openEnd: i + 1 });
    } else if (PAIR_CLOSERS.has(ch)) {
      if (ch === "’" && isIntrawordApostrophe(scopeText, i)) continue;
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

/**
 * Finds sentence ranges containing `range` within `scope`, sorted innermost-first.
 * Handles both outer sentences and inner sentences inside multi-sentence quotes/brackets.
 */
export function findContainingSentenceRanges(
  context: DocumentContext,
  range: TextRange,
  scope: TextRange,
  includeSingleSentence = false
): TextRange[] {
  if (scope.from >= scope.to || !rangeContains(scope, range)) return [];
  if (scope.to - scope.from > MAX_SENTENCE_SCOPE_LENGTH) return [];
  const scopeText = context.text.slice(scope.from, scope.to);
  if (scopeText.trim().length === 0) return [];

  const relRange: RelativeSpan = {
    from: range.from - scope.from,
    to: range.to - scope.from
  };
  const { protectedSpans, inlineCodeSpans } = collectProtectedSpans(context, scope, scopeText);
  const candidates: TextRange[] = [];

  const outerSentences = splitScopeIntoSentences(scopeText, protectedSpans, inlineCodeSpans);
  if (outerSentences.length > 1 || (includeSingleSentence && outerSentences.length === 1)) {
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
    const subInlineCode: RelativeInlineCodeSpan[] = [];
    for (const sp of inlineCodeSpans) {
      if (sp.to <= q.from || sp.from >= q.to) continue;
      const relFrom = Math.max(0, sp.from - q.from);
      const relTo = Math.min(subText.length, sp.to - q.from);
      subInlineCode.push({
        from: relFrom,
        to: relTo,
        contentTo: Math.max(relFrom, Math.min(relTo, sp.contentTo - q.from))
      });
    }
    const subSentences = splitScopeIntoSentences(subText, subProtected, subInlineCode);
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
