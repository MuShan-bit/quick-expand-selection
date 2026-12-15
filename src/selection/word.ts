import type { GraphemeRange, SelectionRules, TextRange } from "./types";
import {
  clamp,
  isInlineWhitespace,
  isWhitespace,
  lineEnd,
  lineStart,
  normalizeRange,
  trimOuterWhitespace
} from "./utils";

const PUNCTUATION = /[\p{P}\p{S}]/u;
const WORD_START = /^[\p{L}\p{M}\p{N}_]/u;
const EMOJI_MARK = /[\uFE0F\u20E3]/u;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

interface TextSegment {
  segment: string;
  index: number;
  isWordLike?: boolean;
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

const wordSegmenter: SegmenterLike | null = (() => {
  const intlWithSegmenter = Intl as unknown as IntlWithSegmenter;
  return typeof intlWithSegmenter.Segmenter === "function"
    ? new intlWithSegmenter.Segmenter(undefined, { granularity: "word" })
    : null;
})();

let cachedGraphemeSegmenter: SegmenterLike | null = null;

function getGraphemeSegmenter(): SegmenterLike | null {
  const intlWithSegmenter = Intl as unknown as IntlWithSegmenter;
  if (typeof intlWithSegmenter.Segmenter !== "function") return null;
  if (!cachedGraphemeSegmenter) {
    cachedGraphemeSegmenter = new intlWithSegmenter.Segmenter(undefined, { granularity: "grapheme" });
  }
  return cachedGraphemeSegmenter;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function getCodePointAt(text: string, offset: number): string {
  if (offset < 0 || offset >= text.length) return "";
  const code = text.charCodeAt(offset);
  if (isHighSurrogate(code) && offset + 1 < text.length && isLowSurrogate(text.charCodeAt(offset + 1))) {
    return text.slice(offset, offset + 2);
  }
  return text[offset];
}

export function getCodePointBefore(text: string, offset: number): string {
  if (offset <= 0 || offset > text.length) return "";
  const code = text.charCodeAt(offset - 1);
  if (isLowSurrogate(code) && offset >= 2 && isHighSurrogate(text.charCodeAt(offset - 2))) {
    return text.slice(offset - 2, offset);
  }
  return text[offset - 1];
}

function segmentGraphemesInSlice(text: string, sliceStart: number, sliceEnd: number): GraphemeRange[] {
  const segments: GraphemeRange[] = [];
  if (sliceStart >= sliceEnd) return segments;

  const graphemeSegmenter = getGraphemeSegmenter();
  if (graphemeSegmenter) {
    const slice = text.slice(sliceStart, sliceEnd);
    for (const item of graphemeSegmenter.segment(slice)) {
      const from = sliceStart + item.index;
      segments.push({
        from,
        to: from + item.segment.length,
        segment: item.segment
      });
    }
    return segments;
  }

  // Fallback when Intl.Segmenter is unavailable: preserves UTF-16 surrogate pairs
  // (single code points); full multi-code-point cluster preservation (ZWJ / flags / VS16)
  // relies on Intl.Segmenter.
  let index = sliceStart;
  while (index < sliceEnd) {
    const codePoint = text.codePointAt(index);
    const length = codePoint !== undefined && codePoint > 0xffff && index + 2 <= sliceEnd ? 2 : 1;
    segments.push({
      from: index,
      to: index + length,
      segment: text.slice(index, index + length)
    });
    index += length;
  }
  return segments;
}

export function getLineGraphemes(
  text: string,
  offset: number,
  cache?: Map<number, GraphemeRange[]>
): GraphemeRange[] {
  if (text.length === 0) return [];
  const safeOffset = clamp(offset, 0, text.length - 1);
  const start = lineStart(text, safeOffset);
  const cached = cache?.get(start);
  if (cached) return cached;
  const end = Math.min(text.length, lineEnd(text, safeOffset) + 1);
  const graphemes = segmentGraphemesInSlice(text, start, end);
  cache?.set(start, graphemes);
  return graphemes;
}

export function findGraphemeIndex(graphemes: GraphemeRange[], offset: number): number {
  let low = 0;
  let high = graphemes.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const item = graphemes[mid];
    if (offset < item.from) {
      high = mid - 1;
    } else if (offset >= item.to) {
      low = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

export function isPunctuationOrSymbol(character: string): boolean {
  return PUNCTUATION.test(character) || EMOJI_MARK.test(character);
}

export function isWord(character: string): boolean {
  return WORD_START.test(character) && !EMOJI_MARK.test(character);
}

export function isAllowedBoundaryCharacter(character: string, rules: SelectionRules): boolean {
  if (isPunctuationOrSymbol(character)) return rules.punctuation;
  if (isInlineWhitespace(character)) return rules.whitespace;
  return false;
}

export function expandWord(
  text: string,
  offset: number,
  lineGraphemes?: Map<number, GraphemeRange[]>
): TextRange | null {
  if (text.length === 0 || offset < 0) return null;
  const clampedOffset = offset >= text.length ? text.length - 1 : offset;
  const graphemes = getLineGraphemes(text, clampedOffset, lineGraphemes);
  let index = findGraphemeIndex(graphemes, clampedOffset);
  if (index === -1) return null;

  if (
    !isWord(graphemes[index].segment) &&
    (clampedOffset === graphemes[index].from || graphemes[index].segment === "\r\n") &&
    index > 0 &&
    isWord(graphemes[index - 1].segment)
  ) {
    index -= 1;
  }

  const current = graphemes[index];
  if (isWord(current.segment)) {
    let fromIndex = index;
    let toIndex = index;
    while (fromIndex > 0 && isWord(graphemes[fromIndex - 1].segment)) fromIndex -= 1;
    while (toIndex + 1 < graphemes.length && isWord(graphemes[toIndex + 1].segment)) toIndex += 1;

    const from = graphemes[fromIndex].from;
    const to = graphemes[toIndex].to;
    const run = text.slice(from, to);
    if (wordSegmenter && CJK.test(run)) {
      const relativeOffset = current.from - from;
      for (const segment of wordSegmenter.segment(run)) {
        const segStart = segment.index;
        const segEnd = segStart + segment.segment.length;
        if (relativeOffset >= segStart && relativeOffset < segEnd) {
          if (segEnd - segStart < run.length) {
            return { from: from + segStart, to: from + segEnd };
          }
          break;
        }
      }
    }

    return { from, to };
  }

  return { from: current.from, to: current.to };
}

function expandRunByGrapheme(
  text: string,
  range: TextRange,
  predicate: (grapheme: string) => boolean,
  lineGraphemes?: Map<number, GraphemeRange[]>
): TextRange | null {
  const candidate = normalizeRange(range, text.length);
  if (candidate.from >= candidate.to) return null;
  if (candidate.to > lineEnd(text, candidate.from)) return null;

  const graphemes = getLineGraphemes(text, candidate.from, lineGraphemes);
  const startIndex = findGraphemeIndex(graphemes, candidate.from);
  const endIndex = findGraphemeIndex(graphemes, candidate.to - 1);
  if (startIndex === -1 || endIndex === -1) return null;

  for (let index = startIndex; index <= endIndex; index += 1) {
    if (!predicate(graphemes[index].segment)) return null;
  }

  let fromIndex = startIndex;
  let toIndex = endIndex;
  while (fromIndex > 0 && predicate(graphemes[fromIndex - 1].segment)) fromIndex -= 1;
  while (toIndex + 1 < graphemes.length && predicate(graphemes[toIndex + 1].segment)) toIndex += 1;

  const from = graphemes[fromIndex].from;
  const to = graphemes[toIndex].to;
  return from === candidate.from && to === candidate.to ? null : { from, to };
}

function expandEdgesByGrapheme(
  text: string,
  candidate: TextRange,
  predicate: (grapheme: string) => boolean,
  lineGraphemes?: Map<number, GraphemeRange[]>
): TextRange {
  let from = candidate.from;
  let to = candidate.to;

  const startsWithLineBreak =
    from < to && (text[from] === "\n" || (text[from] === "\r" && text[from + 1] === "\n"));
  const endsWithLineBreak = to > from && text[to - 1] === "\n";

  const leftGraphemes = startsWithLineBreak
    ? []
    : getLineGraphemes(text, candidate.from, lineGraphemes);
  if (from > 0 && leftGraphemes.length > 0) {
    let leftIndex = findGraphemeIndex(leftGraphemes, from);
    if (leftIndex !== -1) {
      if (leftGraphemes[leftIndex].from < from && predicate(leftGraphemes[leftIndex].segment)) {
        from = leftGraphemes[leftIndex].from;
      }
      if (leftGraphemes[leftIndex].from === from) {
        while (leftIndex > 0 && predicate(leftGraphemes[leftIndex - 1].segment)) {
          leftIndex -= 1;
          from = leftGraphemes[leftIndex].from;
        }
      }
    }
  }

  if (to < text.length && !endsWithLineBreak) {
    const canReuseLeft =
      leftGraphemes.length > 0 &&
      to >= leftGraphemes[0].from &&
      to < leftGraphemes[leftGraphemes.length - 1].to;
    const rightGraphemes = canReuseLeft ? leftGraphemes : getLineGraphemes(text, to, lineGraphemes);
    let rightIndex = findGraphemeIndex(rightGraphemes, to);
    while (
      rightIndex !== -1 &&
      rightIndex < rightGraphemes.length &&
      predicate(rightGraphemes[rightIndex].segment)
    ) {
      to = rightGraphemes[rightIndex].to;
      rightIndex += 1;
    }
  }

  return { from, to };
}

export function expandWordRun(
  text: string,
  range: TextRange,
  lineGraphemes?: Map<number, GraphemeRange[]>
): TextRange | null {
  return expandRunByGrapheme(text, range, isWord, lineGraphemes);
}

export function expandBoundaryRun(
  text: string,
  range: TextRange,
  rules: SelectionRules,
  lineGraphemes?: Map<number, GraphemeRange[]>
): TextRange | null {
  return expandRunByGrapheme(
    text,
    range,
    (grapheme) => isAllowedBoundaryCharacter(grapheme, rules),
    lineGraphemes
  );
}

export function expandAdjacentBoundaries(
  text: string,
  range: TextRange,
  rules: SelectionRules,
  lineGraphemes?: Map<number, GraphemeRange[]>
): TextRange | null {
  const candidate = normalizeRange(range, text.length);
  if (candidate.from >= candidate.to) return null;

  const expanded = expandEdgesByGrapheme(
    text,
    candidate,
    (grapheme) => isAllowedBoundaryCharacter(grapheme, rules),
    lineGraphemes
  );
  return expanded.from === candidate.from && expanded.to === candidate.to ? null : expanded;
}

export function expandToken(
  text: string,
  range: TextRange,
  rules: SelectionRules,
  lineGraphemes?: Map<number, GraphemeRange[]>
): TextRange | null {
  const candidate = trimOuterWhitespace(text, range);
  if (candidate.from >= candidate.to) return null;

  return expandEdgesByGrapheme(
    text,
    candidate,
    (grapheme) => !isWhitespace(grapheme) && (rules.punctuation || !isPunctuationOrSymbol(grapheme)),
    lineGraphemes
  );
}
