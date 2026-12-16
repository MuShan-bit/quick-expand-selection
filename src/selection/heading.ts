import type { DocumentContext, HeadingContext, LineInfo } from "./types";
import { isLineInsideFence } from "./code";
import { isLineInsideFrontmatter } from "./document";
import { isBlankLine } from "./utils";

export const ATX_HEADING_LINE = /^\s{0,3}(#{1,6})(?:\s+|$)/u;

export function headingLevelAt(context: DocumentContext, index: number): number | null {
  if (index < 0 || index >= context.lines.length) return null;
  if (isLineInsideFence(context.fences, index)) return null;
  if (isLineInsideFrontmatter(context.frontmatter, index)) return null;
  const match = context.lines[index].text.match(ATX_HEADING_LINE);
  return match ? match[1].length : null;
}

function getTrimmedSectionEndOffset(
  lines: readonly LineInfo[],
  startLine: number,
  endLine: number
): number {
  let lastNonBlank = endLine;
  while (lastNonBlank > startLine && isBlankLine(lines[lastNonBlank].text)) {
    lastNonBlank -= 1;
  }
  return lines[lastNonBlank].end;
}

function parseDocumentHeadings(context: DocumentContext): HeadingContext[] {
  const { lines, fences, frontmatter } = context;
  const headings: HeadingContext[] = [];
  const stack: number[] = [];
  const lastLineIndex = Math.max(0, lines.length - 1);
  const lastLineEnd = lines.length > 0 ? lines[lastLineIndex].end : 0;
  let fenceCursor = 0;

  for (let index = 0; index < lines.length; index += 1) {
    if (isLineInsideFrontmatter(frontmatter, index)) continue;
    while (fenceCursor < fences.length && fences[fenceCursor].endLine < index) {
      fenceCursor += 1;
    }
    if (fenceCursor < fences.length && index >= fences[fenceCursor].startLine) continue;

    const line = lines[index];
    const match = line.text.match(ATX_HEADING_LINE);
    if (!match) continue;

    const level = match[1].length;
    const prevLineIndex = Math.max(0, index - 1);
    const prevLineEnd = index > 0 ? lines[prevLineIndex].end : line.start;
    while (stack.length > 0 && headings[stack[stack.length - 1]].level >= level) {
      const closedIndex = stack.pop()!;
      const closedHeading = headings[closedIndex];
      closedHeading.range = {
        from: closedHeading.range.from,
        to: prevLineEnd
      };
      closedHeading.trimmedRange = {
        from: closedHeading.range.from,
        to: getTrimmedSectionEndOffset(lines, closedHeading.line, prevLineIndex)
      };
    }

    const parentIndex = stack.length > 0 ? stack[stack.length - 1] : -1;
    const headingIndex = headings.length;
    headings.push({
      line: index,
      level,
      range: { from: line.start, to: lastLineEnd },
      trimmedRange: {
        from: line.start,
        to: lines.length > 0 ? getTrimmedSectionEndOffset(lines, index, lastLineIndex) : 0
      },
      parentIndex
    });
    stack.push(headingIndex);
  }

  return headings;
}

export function getDocumentHeadings(context: DocumentContext): HeadingContext[] {
  if (!context.headings) {
    context.headings = parseDocumentHeadings(context);
  }
  return context.headings;
}

export function findHeadingIndexAtOrBefore(headings: readonly HeadingContext[], lineIndex: number): number {
  let low = 0;
  let high = headings.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (headings[mid].line <= lineIndex) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}
