import type { LineInfo, TextPosition, TextRange } from "./types";

const WHITESPACE = /\s/u;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function normalizeRange(range: TextRange, textLength: number): TextRange {
  return {
    from: clamp(Math.min(range.from, range.to), 0, textLength),
    to: clamp(Math.max(range.from, range.to), 0, textLength)
  };
}

export function rangeContains(outer: TextRange, inner: TextRange): boolean {
  return outer.from <= inner.from && outer.to >= inner.to;
}

export function sortRangesInnermostFirst(ranges: TextRange[]): TextRange[] {
  return ranges.sort(
    (left, right) => left.to - left.from - (right.to - right.from) || right.from - left.from
  );
}

export function isWhitespace(character: string): boolean {
  return WHITESPACE.test(character);
}

export function isInlineWhitespace(character: string): boolean {
  return character === " " || character === "\t";
}

export function isBlankLine(text: string): boolean {
  return /^\s*$/u.test(text);
}

export function getLineContentEnd(line: LineInfo): number {
  return line.text.endsWith("\r") ? line.end - 1 : line.end;
}

export function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

export function pushPairWithInner(
  ranges: TextRange[],
  openStart: number,
  openEnd: number,
  closeStart: number,
  closeEnd: number,
  target: TextRange
): void {
  if (openEnd < closeStart) {
    const inner = { from: openEnd, to: closeStart };
    if (rangeContains(inner, target)) ranges.push(inner);
  }
  const outer = { from: openStart, to: closeEnd };
  if (rangeContains(outer, target)) ranges.push(outer);
}

export function maskRanges(text: string, ranges: readonly TextRange[]): string {
  if (ranges.length === 0) return text;
  const sorted = [...ranges].sort((left, right) => left.from - right.from || left.to - right.to);
  const chunks: string[] = [];
  let cursor = 0;

  for (const range of sorted) {
    const start = Math.max(cursor, clamp(range.from, 0, text.length));
    const end = Math.max(start, clamp(range.to, 0, text.length));
    if (start > cursor) {
      chunks.push(text.slice(cursor, start));
    }
    if (end > start) {
      chunks.push(text.slice(start, end).replace(/[^\n]/g, " "));
    }
    cursor = Math.max(cursor, end);
  }

  if (cursor < text.length) {
    chunks.push(text.slice(cursor));
  }
  return chunks.join("");
}

export function trimOuterWhitespace(text: string, range: TextRange): TextRange {
  let from = range.from;
  let to = range.to;
  while (from < to && isWhitespace(text[from] ?? "")) from += 1;
  while (to > from && isWhitespace(text[to - 1] ?? "")) to -= 1;
  return { from, to };
}

export function lineStart(text: string, offset: number): number {
  if (offset <= 0) return 0;
  const start = text.lastIndexOf("\n", offset - 1);
  return start === -1 ? 0 : start + 1;
}

export function lineEnd(text: string, offset: number): number {
  const end = text.indexOf("\n", offset);
  return end === -1 ? text.length : end;
}

export function lineNumberAtLines(lines: readonly LineInfo[], offset: number): number {
  if (lines.length <= 1 || offset <= 0) return 0;
  let low = 0;
  let high = lines.length - 1;
  if (offset >= lines[high].start) return high;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const line = lines[mid];
    if (offset < line.start) {
      high = mid - 1;
    } else if (offset > line.end) {
      low = mid + 1;
    } else {
      return mid;
    }
  }
  return clamp(low, 0, lines.length - 1);
}

export function lineNumberAt(text: string, offset: number, lines?: readonly LineInfo[]): number {
  if (lines) return lineNumberAtLines(lines, offset);
  let line = 0;
  for (let index = 0; index < offset; index += 1) {
    if (text[index] === "\n") line += 1;
  }
  return line;
}

export function getLines(text: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let start = 0;

  while (start <= text.length) {
    const end = text.indexOf("\n", start);
    const actualEnd = end === -1 ? text.length : end;
    lines.push({ start, end: actualEnd, text: text.slice(start, actualEnd) });
    if (end === -1) break;
    start = end + 1;
  }

  return lines;
}

export function getCodeLineRange(text: string, range: TextRange): TextRange | null {
  const start = lineStart(text, range.from);
  const endCursor = range.to > range.from && text[range.to - 1] === "\n" ? range.to - 1 : range.to;
  const end = lineEnd(text, Math.max(range.from, endCursor));
  return { from: start, to: end };
}

export function expandDocument(text: string): TextRange {
  return { from: 0, to: text.length };
}

export function positionToOffsetFromLines(lines: readonly LineInfo[], position: TextPosition): number {
  const line = clamp(position.line, 0, Math.max(0, lines.length - 1));
  const target = lines[line];
  return target.start + clamp(position.ch, 0, target.end - target.start);
}

export function offsetToPositionFromLines(
  lines: readonly LineInfo[],
  textLength: number,
  offset: number
): TextPosition {
  const safeOffset = clamp(offset, 0, textLength);
  const line = lineNumberAtLines(lines, safeOffset);
  return { line, ch: safeOffset - lines[line].start };
}

export function positionToOffset(text: string, position: TextPosition): number {
  return positionToOffsetFromLines(getLines(text), position);
}

export function offsetToPosition(text: string, offset: number): TextPosition {
  return offsetToPositionFromLines(getLines(text), text.length, offset);
}
