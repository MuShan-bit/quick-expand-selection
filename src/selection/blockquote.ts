import type {
  BlockquoteBlockNode,
  BlockquoteLineInfo,
  BlockquoteStructure,
  DocumentContext,
  TextRange
} from "./types";
import { clamp, getLineContentEnd, isBlankLine, lineNumberAt, rangeContains, sortRangesInnermostFirst } from "./utils";
import { isLineInsideFence } from "./code";
import { isLineInsideFrontmatter } from "./document";

const BLOCKQUOTE_PREFIX = /^ {0,3}>[ \t]?/u;
export const CALLOUT_HEADER = /^\[!([^\s\]\r\n]+)\]([+-])?(?:[ \t]+.*)?$/u;

export function parseBlockquoteLinePrefix(lineText: string): {
  quoteDepth: number;
  prefixLength: number;
  innerText: string;
} {
  const normalized = lineText.endsWith("\r") ? lineText.slice(0, -1) : lineText;
  let quoteDepth = 0;
  let prefixLength = 0;
  let rest = normalized;
  while (true) {
    const match = rest.match(BLOCKQUOTE_PREFIX);
    if (!match) break;
    quoteDepth += 1;
    prefixLength += match[0].length;
    rest = rest.slice(match[0].length);
  }
  return { quoteDepth, prefixLength, innerText: rest };
}

function parseBlockquoteStructure(context: DocumentContext): BlockquoteStructure {
  const { lines, fences, frontmatter } = context;
  const blocks: BlockquoteBlockNode[] = [];
  const lineInfos: Array<BlockquoteLineInfo | null> = new Array<BlockquoteLineInfo | null>(lines.length).fill(null);
  const stack: number[] = [];

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    if (isLineInsideFence(fences, lineIndex) || isLineInsideFrontmatter(frontmatter, lineIndex)) {
      stack.length = 0;
      continue;
    }

    const { quoteDepth, prefixLength, innerText } = parseBlockquoteLinePrefix(lines[lineIndex].text);
    if (quoteDepth === 0) {
      stack.length = 0;
      continue;
    }

    // Pop any deeper blockquote blocks that ended
    while (stack.length > 0 && blocks[stack[stack.length - 1]].depth > quoteDepth) {
      stack.pop();
    }

    // Open new blockquote blocks for each increased depth level
    let currentDepth = stack.length > 0 ? blocks[stack[stack.length - 1]].depth : 0;
    while (currentDepth < quoteDepth) {
      currentDepth += 1;
      const parentBlockIndex = stack.length > 0 ? stack[stack.length - 1] : null;
      const isCallout = currentDepth === quoteDepth && CALLOUT_HEADER.test(innerText.trimEnd());
      const blockIndex = blocks.length;
      blocks.push({
        index: blockIndex,
        depth: currentDepth,
        startLine: lineIndex,
        endLine: lineIndex,
        isCallout,
        parentBlockIndex
      });
      stack.push(blockIndex);
    }

    // Extend all active enclosing blockquote blocks through this line
    for (let i = 0; i < stack.length; i += 1) {
      blocks[stack[i]].endLine = lineIndex;
    }

    lineInfos[lineIndex] = {
      quoteDepth,
      prefixLength,
      blockIndex: stack[stack.length - 1]
    };
  }

  return { blocks, lineInfos };
}

export function getDocumentBlockquoteStructure(context: DocumentContext): BlockquoteStructure {
  if (!context.blockquoteStructure) {
    context.blockquoteStructure = parseBlockquoteStructure(context);
  }
  return context.blockquoteStructure;
}

export function getBlockquoteLineContentScope(
  context: DocumentContext,
  structure: BlockquoteStructure,
  lineIndex: number
): TextRange | null {
  const lineInfo = structure.lineInfos[lineIndex];
  const line = context.lines[lineIndex];
  if (!lineInfo || !line) return null;
  const from = line.start + lineInfo.prefixLength;
  const to = getLineContentEnd(line);
  if (from >= to || isBlankLine(line.text.slice(lineInfo.prefixLength))) return null;
  return { from, to };
}

export function getBlockquoteParagraphScope(
  context: DocumentContext,
  structure: BlockquoteStructure,
  lineIndex: number,
  isExcludedLine?: (index: number) => boolean
): TextRange | null {
  const lineInfo = structure.lineInfos[lineIndex];
  if (!lineInfo) return null;
  const block = structure.blocks[lineInfo.blockIndex];
  if (!block) return null;

  const currentContent = getBlockquoteLineContentScope(context, structure, lineIndex);
  if (!currentContent) return null;
  if (isExcludedLine?.(lineIndex)) return null;

  // Keep callout header lines isolated from callout body lines
  if (block.isCallout && lineIndex === block.startLine) {
    return currentContent;
  }

  const minLine = block.isCallout ? block.startLine + 1 : block.startLine;
  const maxLine = block.endLine;
  const canJoin = (idx: number): boolean => {
    const info = structure.lineInfos[idx];
    if (!info || info.blockIndex !== lineInfo.blockIndex || info.quoteDepth !== lineInfo.quoteDepth) {
      return false;
    }
    if (isExcludedLine?.(idx)) return false;
    return getBlockquoteLineContentScope(context, structure, idx) !== null;
  };

  let first = lineIndex;
  while (first > minLine && canJoin(first - 1)) first -= 1;
  let last = lineIndex;
  while (last < maxLine && canJoin(last + 1)) last += 1;

  const firstInfo = structure.lineInfos[first]!;
  return {
    from: context.lines[first].start + firstInfo.prefixLength,
    to: getLineContentEnd(context.lines[last])
  };
}

export function getBlockquoteBlockRangesForLine(
  context: DocumentContext,
  structure: BlockquoteStructure,
  lineIndex: number,
  range: TextRange
): TextRange[] {
  const lineInfo = structure.lineInfos[lineIndex];
  if (!lineInfo) return [];
  const { lines } = context;
  const ranges: TextRange[] = [];

  let blockIndex: number | null = lineInfo.blockIndex;
  while (blockIndex !== null) {
    const block: BlockquoteBlockNode = structure.blocks[blockIndex];
    if (block.isCallout && block.endLine > block.startLine) {
      const bodyRange: TextRange = {
        from: lines[block.startLine + 1].start,
        to: lines[block.endLine].end
      };
      if (rangeContains(bodyRange, range)) {
        ranges.push(bodyRange);
      }
    }
    const blockRange: TextRange = {
      from: lines[block.startLine].start,
      to: lines[block.endLine].end
    };
    if (rangeContains(blockRange, range)) {
      ranges.push(blockRange);
    }
    blockIndex = block.parentBlockIndex;
  }

  return sortRangesInnermostFirst(ranges);
}

export function getBlockquoteExpansionRanges(
  context: DocumentContext,
  structure: BlockquoteStructure,
  range: TextRange
): TextRange[] {
  const { text, lines } = context;
  const lineIndex = lineNumberAt(text, clamp(range.from, 0, text.length), lines);
  const lineInfo = structure.lineInfos[lineIndex];
  const currentLine = lines[lineIndex];
  if (!lineInfo || !currentLine) return [];

  const ranges: TextRange[] = [];
  const contentScope = getBlockquoteLineContentScope(context, structure, lineIndex);
  if (contentScope && rangeContains(contentScope, range)) {
    ranges.push(contentScope);
  }
  const fullLine: TextRange = { from: currentLine.start, to: currentLine.end };
  if (rangeContains(fullLine, range)) {
    ranges.push(fullLine);
  }

  ranges.push(...getBlockquoteBlockRangesForLine(context, structure, lineIndex, range));
  return ranges;
}
