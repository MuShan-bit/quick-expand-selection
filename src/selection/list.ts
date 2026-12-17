import type {
  DocumentContext,
  LineInfo,
  ListBlockNode,
  ListItemNode,
  ListStructure,
  SelectionRules,
  TextRange
} from "./types";
import {
  clamp,
  getLineContentEnd,
  isBlankLine,
  lineNumberAt,
  rangeContains,
  sortRangesInnermostFirst
} from "./utils";
import { isLineInsideFence } from "./code";
import { isLineInsideFrontmatter } from "./document";
import { headingLevelAt } from "./heading";

export const LIST_MARKER = /^([ \t]*)(?:([-+*])|\d+([.)]))[ \t]+(?:\[[^[\]\r\n]\][ \t]+)?/u;
export const THEMATIC_BREAK_LINE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})\r?$/u;
const TAB_STOP = 4;

interface ListMarkerInfo {
  indentWidth: number;
  markerStart: number;
  contentStart: number;
  markerType: string;
}

export function getVisualIndentWidth(whitespace: string): number {
  let column = 0;
  for (let index = 0; index < whitespace.length; index += 1) {
    if (whitespace[index] === "\t") {
      column += TAB_STOP - (column % TAB_STOP);
    } else {
      column += 1;
    }
  }
  return column;
}

export function getListInfo(lineText: string): ListMarkerInfo | null {
  const normalized = lineText.endsWith("\r") ? lineText.slice(0, -1) : lineText;
  if (THEMATIC_BREAK_LINE.test(normalized)) return null;
  const match = normalized.match(LIST_MARKER);
  if (!match) return null;
  return {
    indentWidth: getVisualIndentWidth(match[1]),
    markerStart: match[1].length,
    contentStart: match[0].length,
    markerType: match[2] ?? match[3] ?? ""
  };
}

function parseListStructure(context: DocumentContext): ListStructure {
  const { lines, fences, frontmatter } = context;
  const items: ListItemNode[] = [];
  const blocks: ListBlockNode[] = [];
  const lineToItemIndex: Array<number | null> = new Array<number | null>(lines.length).fill(null);
  const stack: Array<{ blockIndex: number; itemIndex: number }> = [];

  const extendAncestors = (lineIndex: number): void => {
    for (let stackIndex = 0; stackIndex < stack.length; stackIndex += 1) {
      const frame = stack[stackIndex];
      blocks[frame.blockIndex].endLine = lineIndex;
    }
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawText = lines[lineIndex].text;
    const lineText = rawText.endsWith("\r") ? rawText.slice(0, -1) : rawText;

    if (
      isLineInsideFence(fences, lineIndex) ||
      isLineInsideFrontmatter(frontmatter, lineIndex) ||
      headingLevelAt(context, lineIndex) !== null ||
      THEMATIC_BREAK_LINE.test(lineText)
    ) {
      stack.length = 0;
      continue;
    }

    if (isBlankLine(lineText)) {
      continue;
    }

    const marker = getListInfo(lineText);
    if (marker) {
      while (stack.length > 0 && blocks[stack[stack.length - 1].blockIndex].indentWidth > marker.indentWidth) {
        stack.pop();
      }

      let blockIndex: number;
      let parentItemIndex: number | null;

      if (
        stack.length > 0 &&
        blocks[stack[stack.length - 1].blockIndex].indentWidth === marker.indentWidth
      ) {
        const topFrame = stack[stack.length - 1];
        const topBlock = blocks[topFrame.blockIndex];
        parentItemIndex = topBlock.parentItemIndex;
        stack.pop();
        if (topBlock.markerType === marker.markerType) {
          blockIndex = topFrame.blockIndex;
        } else {
          blockIndex = blocks.length;
          blocks.push({
            index: blockIndex,
            indentWidth: marker.indentWidth,
            markerType: marker.markerType,
            startLine: lineIndex,
            endLine: lineIndex,
            parentItemIndex
          });
        }
      } else {
        parentItemIndex = stack.length > 0 ? stack[stack.length - 1].itemIndex : null;
        if (parentItemIndex !== null) {
          items[parentItemIndex].hasChildList = true;
        }
        blockIndex = blocks.length;
        blocks.push({
          index: blockIndex,
          indentWidth: marker.indentWidth,
          markerType: marker.markerType,
          startLine: lineIndex,
          endLine: lineIndex,
          parentItemIndex
        });
      }

      const itemIndex = items.length;
      items.push({
        index: itemIndex,
        startLine: lineIndex,
        ownEndLine: lineIndex,
        lastOwnLine: lineIndex,
        hasChildList: false,
        indentWidth: marker.indentWidth,
        markerStart: marker.markerStart,
        contentStart: marker.contentStart,
        blockIndex,
        parentItemIndex
      });

      stack.push({ blockIndex, itemIndex });
      extendAncestors(lineIndex);
      lineToItemIndex[lineIndex] = itemIndex;
      continue;
    }

    const leadingMatch = lineText.match(/^[ \t]*/u);
    const lineIndentWidth = getVisualIndentWidth(leadingMatch ? leadingMatch[0] : "");

    while (stack.length > 0 && items[stack[stack.length - 1].itemIndex].indentWidth >= lineIndentWidth) {
      stack.pop();
    }

    if (stack.length > 0) {
      const ownerItem = items[stack[stack.length - 1].itemIndex];
      ownerItem.lastOwnLine = lineIndex;
      if (!ownerItem.hasChildList) {
        ownerItem.ownEndLine = lineIndex;
      }
      extendAncestors(lineIndex);
      lineToItemIndex[lineIndex] = ownerItem.index;
    }
  }

  return { items, blocks, lineToItemIndex };
}

export function getDocumentListStructure(context: DocumentContext): ListStructure {
  if (!context.listStructure) {
    context.listStructure = parseListStructure(context);
  }
  return context.listStructure;
}

export function getItemEndLineIndex(
  text: string,
  item: ListItemNode,
  range: TextRange,
  lines?: readonly LineInfo[]
): number {
  const endOffset = range.to > range.from ? range.to - 1 : range.from;
  const endLineIndex = lineNumberAt(text, clamp(endOffset, 0, text.length), lines);
  return endLineIndex <= item.ownEndLine ? item.ownEndLine : item.lastOwnLine;
}

export function getListExpansionRanges(
  context: DocumentContext,
  structure: ListStructure,
  range: TextRange,
  rules: SelectionRules
): TextRange[] {
  const { text, lines } = context;
  const lineIndex = lineNumberAt(text, clamp(range.from, 0, text.length), lines);
  const itemIndex = structure.lineToItemIndex[lineIndex];
  if (itemIndex === null || itemIndex === undefined) return [];

  const item = structure.items[itemIndex];
  const startLine = lines[item.startLine];
  const currentLine = lines[lineIndex];
  if (!startLine || !currentLine) return [];

  const itemEndLineIndex = getItemEndLineIndex(text, item, range, lines);
  const itemEndLine = lines[itemEndLineIndex];
  const ranges: TextRange[] = [];

  const contentStart = startLine.start + item.contentStart;
  const hasFirstLineContent = contentStart < getLineContentEnd(startLine);

  if (lineIndex === item.startLine) {
    if (hasFirstLineContent) {
      ranges.push({ from: contentStart, to: startLine.end });
    }
  } else if (rules.line) {
    ranges.push({ from: currentLine.start, to: currentLine.end });
  }

  if (hasFirstLineContent && itemEndLineIndex > item.startLine) {
    ranges.push({ from: contentStart, to: itemEndLine.end });
  }

  const itemStart = startLine.start + item.markerStart;
  ranges.push({ from: itemStart, to: itemEndLine.end });

  let blockIndex: number | null = item.blockIndex;
  while (blockIndex !== null) {
    const block: ListBlockNode = structure.blocks[blockIndex];
    ranges.push({ from: lines[block.startLine].start, to: lines[block.endLine].end });
    blockIndex = block.parentItemIndex !== null ? structure.items[block.parentItemIndex].blockIndex : null;
  }

  return ranges;
}

export function getContainingListRangesForNonItemLine(
  context: DocumentContext,
  structure: ListStructure,
  range: TextRange
): TextRange[] {
  const { lines } = context;
  const ranges: TextRange[] = [];

  for (const item of structure.items) {
    const itemRange: TextRange = {
      from: lines[item.startLine].start + item.markerStart,
      to: lines[item.lastOwnLine].end
    };
    if (rangeContains(itemRange, range)) {
      ranges.push(itemRange);
    }
  }

  for (const block of structure.blocks) {
    const blockRange: TextRange = {
      from: lines[block.startLine].start,
      to: lines[block.endLine].end
    };
    if (rangeContains(blockRange, range)) {
      ranges.push(blockRange);
    }
  }

  return sortRangesInnermostFirst(ranges);
}
