import type { DocumentContext, HeadingContext } from "./types";
import { isLineInsideFence } from "./code";
import { isLineInsideFrontmatter } from "./document";

export const ATX_HEADING_LINE = /^\s{0,3}(#{1,6})(?:\s+|$)/u;

export function headingLevelAt(context: DocumentContext, index: number): number | null {
  if (index < 0 || index >= context.lines.length) return null;
  if (isLineInsideFence(context.fences, index)) return null;
  if (isLineInsideFrontmatter(context.frontmatter, index)) return null;
  const match = context.lines[index].text.match(ATX_HEADING_LINE);
  return match ? match[1].length : null;
}

function parseDocumentHeadings(context: DocumentContext): HeadingContext[] {
  const { lines, fences, frontmatter } = context;
  const headings: HeadingContext[] = [];
  const stack: number[] = [];
  const lastLineEnd = lines.length > 0 ? lines[lines.length - 1].end : 0;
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
    const prevLineEnd = index > 0 ? lines[index - 1].end : line.start;
    while (stack.length > 0 && headings[stack[stack.length - 1]].level >= level) {
      const closedIndex = stack.pop()!;
      headings[closedIndex].range = {
        from: headings[closedIndex].range.from,
        to: prevLineEnd
      };
    }

    const parentIndex = stack.length > 0 ? stack[stack.length - 1] : -1;
    const headingIndex = headings.length;
    headings.push({
      line: index,
      level,
      range: { from: line.start, to: lastLineEnd },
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
