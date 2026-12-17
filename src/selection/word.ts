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
const UPPERCASE_LETTER = /^\p{Lu}/u;
const LOWERCASE_LETTER = /^\p{Ll}/u;
const DIGIT_CHAR = /^\p{N}/u;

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

const LONG_LINE_GRAPHEME_THRESHOLD = 4096;
const GRAPHEME_WINDOW_INITIAL_RADIUS = 512;

interface GraphemeWindow {
  lineStart: number;
  lineEnd: number;
  winStart: number;
  winEnd: number;
  graphemes: GraphemeRange[];
}

const windowedGraphemeCache = new WeakMap<
  Map<number, GraphemeRange[]>,
  Map<number, GraphemeWindow>
>();

function isSafeGraphemeBoundaryCodeUnit(code: number): boolean {
  // Printable ASCII (0x20..0x7E) and CJK Unified Ideographs (0x4E00..0x9FFF) have UAX #29
  // GCB=Other, Extended_Pictographic=No, InCB=None; Tab (0x09) has GCB=Control (GB4/GB5).
  // Two adjacent code units from this set unconditionally form a grapheme cluster boundary
  // and reset all stateful UAX #29 lookback automata (RI parity, ZWJ, Hangul, Indic).
  return (code >= 0x20 && code <= 0x7e) || code === 0x09 || (code >= 0x4e00 && code <= 0x9fff);
}

function findSafeSplitLeft(text: string, lineStartOffset: number, target: number): number {
  let pos = Math.max(lineStartOffset, target);
  while (pos > lineStartOffset) {
    if (
      isSafeGraphemeBoundaryCodeUnit(text.charCodeAt(pos - 1)) &&
      isSafeGraphemeBoundaryCodeUnit(text.charCodeAt(pos))
    ) {
      return pos;
    }
    pos -= 1;
  }
  return lineStartOffset;
}

function findSafeSplitRight(
  text: string,
  lineStartOffset: number,
  lineEndOffset: number,
  target: number
): number {
  let pos = Math.max(lineStartOffset + 1, Math.min(lineEndOffset, target));
  while (pos < lineEndOffset) {
    if (
      isSafeGraphemeBoundaryCodeUnit(text.charCodeAt(pos - 1)) &&
      isSafeGraphemeBoundaryCodeUnit(text.charCodeAt(pos))
    ) {
      return pos;
    }
    pos += 1;
  }
  return lineEndOffset;
}

function getWindowCacheFor(
  cache?: Map<number, GraphemeRange[]>
): Map<number, GraphemeWindow> | undefined {
  if (!cache) return undefined;
  let winMap = windowedGraphemeCache.get(cache);
  if (!winMap) {
    winMap = new Map<number, GraphemeWindow>();
    windowedGraphemeCache.set(cache, winMap);
  }
  return winMap;
}

function getGraphemeWindow(
  text: string,
  offset: number,
  cache?: Map<number, GraphemeRange[]>,
  focusFrom?: number,
  focusTo?: number
): GraphemeWindow | null {
  if (text.length === 0) return null;
  const safeOffset = clamp(offset, 0, text.length - 1);
  const start = lineStart(text, safeOffset);
  const end = Math.min(text.length, lineEnd(text, safeOffset) + 1);

  const cachedFull = cache?.get(start);
  if (cachedFull) {
    return {
      lineStart: start,
      lineEnd: end,
      winStart: start,
      winEnd: end,
      graphemes: cachedFull
    };
  }

  if (end - start <= LONG_LINE_GRAPHEME_THRESHOLD) {
    const graphemes = segmentGraphemesInSlice(text, start, end);
    cache?.set(start, graphemes);
    return {
      lineStart: start,
      lineEnd: end,
      winStart: start,
      winEnd: end,
      graphemes
    };
  }

  const needFrom = clamp(focusFrom ?? safeOffset, start, end - 1);
  const needTo = clamp(focusTo ?? safeOffset + 1, needFrom + 1, end);

  const winMap = getWindowCacheFor(cache);
  const cachedWin = winMap?.get(start);
  if (cachedWin && cachedWin.winStart <= needFrom && cachedWin.winEnd >= needTo) {
    return cachedWin;
  }

  const winStart = findSafeSplitLeft(text, start, needFrom - GRAPHEME_WINDOW_INITIAL_RADIUS);
  const winEnd = findSafeSplitRight(text, start, end, needTo + GRAPHEME_WINDOW_INITIAL_RADIUS);
  const graphemes = segmentGraphemesInSlice(text, winStart, winEnd);
  const win: GraphemeWindow = {
    lineStart: start,
    lineEnd: end,
    winStart,
    winEnd,
    graphemes
  };

  if (winStart === start && winEnd === end) {
    cache?.set(start, graphemes);
    winMap?.delete(start);
  } else {
    winMap?.set(start, win);
  }
  return win;
}

function expandWindowLeft(
  text: string,
  win: GraphemeWindow,
  cache: Map<number, GraphemeRange[]> | undefined,
  step: number
): number {
  if (win.winStart <= win.lineStart) return 0;
  const newWinStart = findSafeSplitLeft(text, win.lineStart, win.winStart - step);
  if (newWinStart >= win.winStart) return 0;
  const prefix = segmentGraphemesInSlice(text, newWinStart, win.winStart);
  win.graphemes = prefix.concat(win.graphemes);
  win.winStart = newWinStart;
  if (win.winStart === win.lineStart && win.winEnd === win.lineEnd) {
    cache?.set(win.lineStart, win.graphemes);
    getWindowCacheFor(cache)?.delete(win.lineStart);
  }
  return prefix.length;
}

function expandWindowRight(
  text: string,
  win: GraphemeWindow,
  cache: Map<number, GraphemeRange[]> | undefined,
  step: number
): number {
  if (win.winEnd >= win.lineEnd) return 0;
  const newWinEnd = findSafeSplitRight(text, win.lineStart, win.lineEnd, win.winEnd + step);
  if (newWinEnd <= win.winEnd) return 0;
  const suffix = segmentGraphemesInSlice(text, win.winEnd, newWinEnd);
  for (let i = 0; i < suffix.length; i += 1) {
    win.graphemes.push(suffix[i]);
  }
  win.winEnd = newWinEnd;
  if (win.winStart === win.lineStart && win.winEnd === win.lineEnd) {
    cache?.set(win.lineStart, win.graphemes);
    getWindowCacheFor(cache)?.delete(win.lineStart);
  }
  return suffix.length;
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

type SubwordKind = "underscore" | "upper" | "lower" | "digit" | "cjk" | "other";

function classifySubwordGrapheme(segment: string): SubwordKind {
  if (segment === "_") return "underscore";
  if (UPPERCASE_LETTER.test(segment)) return "upper";
  if (LOWERCASE_LETTER.test(segment)) return "lower";
  if (DIGIT_CHAR.test(segment)) return "digit";
  if (CJK.test(segment)) return "cjk";
  return "other";
}

function isSubwordBoundary(
  kinds: readonly SubwordKind[],
  index: number
): boolean {
  if (index <= 0 || index >= kinds.length) return false;
  const prev = kinds[index - 1];
  const curr = kinds[index];
  const next = index + 1 < kinds.length ? kinds[index + 1] : null;

  if (curr === "underscore") return prev !== "underscore";
  if (prev === "underscore") return true;
  if (curr === "digit") return prev !== "digit";
  if (prev === "digit") return true;
  if (curr === "cjk") return prev !== "cjk";
  if (prev === "cjk") return true;
  if (curr === "upper") {
    if (prev === "lower" || prev === "other") return true;
    if (prev === "upper" && next === "lower") return true;
  }
  return false;
}

function findSubwordRangeInGraphemes(
  graphemes: readonly GraphemeRange[],
  fromIndex: number,
  toIndex: number,
  cursorIndex: number
): TextRange | null {
  const count = toIndex - fromIndex + 1;
  if (count <= 1) return null;

  const kinds: SubwordKind[] = new Array<SubwordKind>(count);
  for (let i = 0; i < count; i += 1) {
    kinds[i] = classifySubwordGrapheme(graphemes[fromIndex + i].segment);
  }

  const relCursor = cursorIndex - fromIndex;
  let segStart = relCursor;
  while (segStart > 0 && !isSubwordBoundary(kinds, segStart)) {
    segStart -= 1;
  }
  let segEnd = relCursor;
  while (segEnd + 1 < count && !isSubwordBoundary(kinds, segEnd + 1)) {
    segEnd += 1;
  }

  if (segStart === 0 && segEnd === count - 1) return null;
  return {
    from: graphemes[fromIndex + segStart].from,
    to: graphemes[fromIndex + segEnd].to
  };
}

export function expandWord(
  text: string,
  offset: number,
  lineGraphemes?: Map<number, GraphemeRange[]>,
  subword = false
): TextRange | null {
  if (text.length === 0 || offset < 0) return null;
  const clampedOffset = offset >= text.length ? text.length - 1 : offset;
  const win = getGraphemeWindow(text, clampedOffset, lineGraphemes);
  if (!win) return null;
  let index = findGraphemeIndex(win.graphemes, clampedOffset);
  if (index === -1) return null;

  if (
    !isWord(win.graphemes[index].segment) &&
    (clampedOffset === win.graphemes[index].from || win.graphemes[index].segment === "\r\n")
  ) {
    if (index === 0 && win.winStart > win.lineStart) {
      index += expandWindowLeft(text, win, lineGraphemes, GRAPHEME_WINDOW_INITIAL_RADIUS);
    }
    if (index > 0 && isWord(win.graphemes[index - 1].segment)) {
      index -= 1;
    }
  }

  const current = win.graphemes[index];
  if (isWord(current.segment)) {
    let fromIndex = index;
    let toIndex = index;

    let leftStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
    while (true) {
      while (fromIndex > 0 && isWord(win.graphemes[fromIndex - 1].segment)) {
        fromIndex -= 1;
      }
      if (fromIndex === 0 && win.winStart > win.lineStart) {
        const added = expandWindowLeft(text, win, lineGraphemes, leftStep);
        fromIndex += added;
        toIndex += added;
        leftStep *= 2;
        if (added > 0) continue;
      }
      break;
    }

    let rightStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
    while (true) {
      while (toIndex + 1 < win.graphemes.length && isWord(win.graphemes[toIndex + 1].segment)) {
        toIndex += 1;
      }
      if (toIndex + 1 === win.graphemes.length && win.winEnd < win.lineEnd) {
        const added = expandWindowRight(text, win, lineGraphemes, rightStep);
        rightStep *= 2;
        if (added > 0) continue;
      }
      break;
    }

    const from = win.graphemes[fromIndex].from;
    const to = win.graphemes[toIndex].to;

    if (subword) {
      const subRange = findSubwordRangeInGraphemes(win.graphemes, fromIndex, toIndex, index);
      if (subRange) {
        const subRun = text.slice(subRange.from, subRange.to);
        if (wordSegmenter && CJK.test(subRun)) {
          const relativeOffset = current.from - subRange.from;
          for (const segment of wordSegmenter.segment(subRun)) {
            const segStart = segment.index;
            const segEnd = segStart + segment.segment.length;
            if (relativeOffset >= segStart && relativeOffset < segEnd) {
              if (segEnd - segStart < subRun.length) {
                return { from: subRange.from + segStart, to: subRange.from + segEnd };
              }
              break;
            }
          }
        }
        return subRange;
      }
    }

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
  const lineEndOffset = lineEnd(text, candidate.from);
  if (candidate.to > lineEndOffset) return null;

  // For huge selections on ultra-long lines, verify predicate in safe-split chunks so mismatches
  // bail out early without segmenting the entire selection.
  if (candidate.to - candidate.from > LONG_LINE_GRAPHEME_THRESHOLD) {
    const start = lineStart(text, candidate.from);
    const end = Math.min(text.length, lineEndOffset + 1);
    let chunkStart = findSafeSplitLeft(text, start, candidate.from);
    while (chunkStart < candidate.to) {
      const chunkEnd = findSafeSplitRight(
        text,
        start,
        end,
        Math.min(end, chunkStart + LONG_LINE_GRAPHEME_THRESHOLD)
      );
      const chunkGraphemes = segmentGraphemesInSlice(text, chunkStart, chunkEnd);
      for (let i = 0; i < chunkGraphemes.length; i += 1) {
        const g = chunkGraphemes[i];
        if (g.to <= candidate.from) continue;
        if (g.from >= candidate.to) break;
        if (!predicate(g.segment)) return null;
      }
      if (chunkEnd <= chunkStart) break;
      chunkStart = chunkEnd;
    }

    const leftWin = getGraphemeWindow(text, candidate.from, lineGraphemes, candidate.from, candidate.from + 1);
    if (!leftWin) return null;

    let fromIndex = findGraphemeIndex(leftWin.graphemes, candidate.from);
    if (fromIndex === -1) return null;

    let leftStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
    while (true) {
      while (fromIndex > 0 && predicate(leftWin.graphemes[fromIndex - 1].segment)) {
        fromIndex -= 1;
      }
      if (fromIndex === 0 && leftWin.winStart > leftWin.lineStart) {
        const added = expandWindowLeft(text, leftWin, lineGraphemes, leftStep);
        fromIndex += added;
        leftStep *= 2;
        if (added > 0) continue;
      }
      break;
    }
    const from = leftWin.graphemes[fromIndex].from;

    // Resolve rightWin and toIndex AFTER leftWin expansion so window aliasing (leftWin === rightWin)
    // cannot leave toIndex stale when expandWindowLeft prepends graphemes.
    const canReuseLeft =
      candidate.to - 1 >= leftWin.winStart && candidate.to - 1 < leftWin.winEnd;
    const rightWin = canReuseLeft
      ? leftWin
      : getGraphemeWindow(text, candidate.to - 1, lineGraphemes, candidate.to - 1, candidate.to);
    if (!rightWin) return null;

    let toIndex = findGraphemeIndex(rightWin.graphemes, candidate.to - 1);
    if (toIndex === -1) return null;

    let rightStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
    while (true) {
      while (toIndex + 1 < rightWin.graphemes.length && predicate(rightWin.graphemes[toIndex + 1].segment)) {
        toIndex += 1;
      }
      if (toIndex + 1 === rightWin.graphemes.length && rightWin.winEnd < rightWin.lineEnd) {
        const added = expandWindowRight(text, rightWin, lineGraphemes, rightStep);
        rightStep *= 2;
        if (added > 0) continue;
      }
      break;
    }

    const to = rightWin.graphemes[toIndex].to;
    return from === candidate.from && to === candidate.to ? null : { from, to };
  }

  const win = getGraphemeWindow(text, candidate.from, lineGraphemes, candidate.from, candidate.to);
  if (!win) return null;
  const startIndex = findGraphemeIndex(win.graphemes, candidate.from);
  const endIndex = findGraphemeIndex(win.graphemes, candidate.to - 1);
  if (startIndex === -1 || endIndex === -1) return null;

  for (let index = startIndex; index <= endIndex; index += 1) {
    if (!predicate(win.graphemes[index].segment)) return null;
  }

  let fromIndex = startIndex;
  let toIndex = endIndex;

  let leftStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
  while (true) {
    while (fromIndex > 0 && predicate(win.graphemes[fromIndex - 1].segment)) {
      fromIndex -= 1;
    }
    if (fromIndex === 0 && win.winStart > win.lineStart) {
      const added = expandWindowLeft(text, win, lineGraphemes, leftStep);
      fromIndex += added;
      toIndex += added;
      leftStep *= 2;
      if (added > 0) continue;
    }
    break;
  }

  let rightStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
  while (true) {
    while (toIndex + 1 < win.graphemes.length && predicate(win.graphemes[toIndex + 1].segment)) {
      toIndex += 1;
    }
    if (toIndex + 1 === win.graphemes.length && win.winEnd < win.lineEnd) {
      const added = expandWindowRight(text, win, lineGraphemes, rightStep);
      rightStep *= 2;
      if (added > 0) continue;
    }
    break;
  }

  const from = win.graphemes[fromIndex].from;
  const to = win.graphemes[toIndex].to;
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

  const leftWin = startsWithLineBreak
    ? null
    : getGraphemeWindow(text, candidate.from, lineGraphemes, candidate.from, candidate.from + 1);
  if (from > 0 && leftWin && leftWin.graphemes.length > 0) {
    let leftIndex = findGraphemeIndex(leftWin.graphemes, from);
    if (leftIndex !== -1) {
      if (leftWin.graphemes[leftIndex].from < from && predicate(leftWin.graphemes[leftIndex].segment)) {
        from = leftWin.graphemes[leftIndex].from;
      }
      if (leftWin.graphemes[leftIndex].from === from) {
        let leftStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
        while (true) {
          while (leftIndex > 0 && predicate(leftWin.graphemes[leftIndex - 1].segment)) {
            leftIndex -= 1;
            from = leftWin.graphemes[leftIndex].from;
          }
          if (leftIndex === 0 && leftWin.winStart > leftWin.lineStart) {
            const added = expandWindowLeft(text, leftWin, lineGraphemes, leftStep);
            leftIndex += added;
            leftStep *= 2;
            if (added > 0) continue;
          }
          break;
        }
      }
    }
  }

  if (to < text.length && !endsWithLineBreak) {
    const canReuseLeft =
      leftWin !== null && to >= leftWin.winStart && to < leftWin.winEnd;
    const rightWin = canReuseLeft
      ? leftWin
      : getGraphemeWindow(text, to, lineGraphemes, to, to + 1);
    if (rightWin && rightWin.graphemes.length > 0) {
      let rightIndex = findGraphemeIndex(rightWin.graphemes, to);
      if (rightIndex !== -1) {
        let rightStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
        while (true) {
          while (
            rightIndex < rightWin.graphemes.length &&
            predicate(rightWin.graphemes[rightIndex].segment)
          ) {
            to = rightWin.graphemes[rightIndex].to;
            rightIndex += 1;
          }
          if (rightIndex === rightWin.graphemes.length && rightWin.winEnd < rightWin.lineEnd) {
            const added = expandWindowRight(text, rightWin, lineGraphemes, rightStep);
            rightStep *= 2;
            if (added > 0) continue;
          }
          break;
        }
      }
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
