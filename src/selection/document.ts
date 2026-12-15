import type {
  DocumentContext,
  FrontmatterContext,
  FrontmatterPropertyNode,
  LineInfo,
  TextRange
} from "./types";
import {
  clamp,
  getLineContentEnd,
  getLines,
  isBlankLine,
  isInlineWhitespace,
  lineNumberAt,
  rangeContains
} from "./utils";
import { parseFenceContexts } from "./code";

const FRONTMATTER_OPEN = /^---\s*$/u;
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)\s*$/u;
const YAML_TOP_LEVEL_KEY = /^([^:\s#-][^:\r\n]*?)[ \t]*:(?:([ \t]+)(.*)|[ \t]*)$/u;
const YAML_BLOCK_SCALAR_HEADER = /^[|>][+-]?\d*[+-]?[ \t]*(?:#.*)?$/u;
const YAML_LIST_ITEM_VALUE = /^([ \t]*)-[ \t]+(.+)$/u;
const YAML_NESTED_KEY_VALUE = /^([ \t]+)([^:\s#-][^:\r\n]*?)[ \t]*:[ \t]+(.+)$/u;

export function parseFrontmatter(lines: LineInfo[], textLength: number): FrontmatterContext | null {
  if (lines.length < 2 || !FRONTMATTER_OPEN.test(lines[0].text)) return null;
  for (let index = 1; index < lines.length; index += 1) {
    if (FRONTMATTER_CLOSE.test(lines[index].text)) {
      const range = { from: 0, to: lines[index].end };
      const contentRange =
        index >= 2 ? { from: lines[1].start, to: lines[index - 1].end } : null;
      const bodyRange =
        index + 1 < lines.length
          ? { from: lines[index + 1].start, to: textLength }
          : null;
      return { range, contentRange, bodyRange, endLine: index };
    }
  }
  return null;
}

export function isLineInsideFrontmatter(frontmatter: FrontmatterContext | null, lineIndex: number): boolean {
  return frontmatter !== null && lineIndex <= frontmatter.endLine;
}

function updateYamlFlowDepth(lineText: string, initialDepth: number): number {
  let depth = initialDepth;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < lineText.length; i += 1) {
    const ch = lineText[i];
    if (quote === '"') {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'" && lineText[i + 1] === "'") {
        i += 1;
      } else if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const prev = i === 0 ? "" : lineText[i - 1];
      if (
        i === 0 ||
        isInlineWhitespace(prev) ||
        prev === "[" ||
        prev === "{" ||
        prev === "," ||
        prev === ":"
      ) {
        quote = ch;
      }
    } else if (ch === "#" && (i === 0 || isInlineWhitespace(lineText[i - 1]))) {
      break;
    } else if (ch === "[" || ch === "{") {
      depth += 1;
    } else if (ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    }
  }
  return depth;
}

function findBalancedFlowCloseLine(
  lines: readonly LineInfo[],
  startLine: number,
  lastContentLine: number,
  initialDepth: number
): number | null {
  let depth = initialDepth;
  for (let idx = startLine; idx <= lastContentLine; idx += 1) {
    const raw = lines[idx].text;
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    depth = updateYamlFlowDepth(text, depth);
    if (depth === 0) return idx;
  }
  return null;
}

function parseFrontmatterProperties(
  lines: readonly LineInfo[],
  frontmatter: FrontmatterContext
): FrontmatterPropertyNode[] {
  const properties: FrontmatterPropertyNode[] = [];
  const lastContentLine = frontmatter.endLine - 1;

  for (let lineIndex = 1; lineIndex <= lastContentLine; lineIndex += 1) {
    const raw = lines[lineIndex].text;
    const lineText = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const keyMatch = lineText.match(YAML_TOP_LEVEL_KEY);
    if (!keyMatch) continue;

    const restAfterColon = keyMatch[3] ?? "";
    const trimmedRest = restAfterColon.trim();
    const isCommentOnly = trimmedRest.startsWith("#");
    const isBlockScalar = trimmedRest.length > 0 && YAML_BLOCK_SCALAR_HEADER.test(trimmedRest);
    const hasInlineValue = trimmedRest.length > 0 && !isBlockScalar && !isCommentOnly;

    let propEndLine = lineIndex;
    const inlineFlowDepth = hasInlineValue ? updateYamlFlowDepth(restAfterColon, 0) : 0;
    const balancedFlowCloseLine =
      inlineFlowDepth > 0
        ? findBalancedFlowCloseLine(lines, lineIndex + 1, lastContentLine, inlineFlowDepth)
        : null;

    if (balancedFlowCloseLine !== null) {
      propEndLine = balancedFlowCloseLine;
    } else {
      let cursor = lineIndex + 1;
      let lastNonBlankContinuation = lineIndex;
      while (cursor <= lastContentLine) {
        const nextRaw = lines[cursor].text;
        const nextText = nextRaw.endsWith("\r") ? nextRaw.slice(0, -1) : nextRaw;
        if (isBlankLine(nextText)) {
          cursor += 1;
          continue;
        }
        const isIndented = /^[ \t]+\S/u.test(nextText);
        const isColumnZeroListItem = !hasInlineValue && /^-(?:[ \t]+|$)/u.test(nextText);
        if (isIndented || isColumnZeroListItem) {
          lastNonBlankContinuation = cursor;
          cursor += 1;
          continue;
        }
        break;
      }
      propEndLine = lastNonBlankContinuation;
    }

    let valueRange: TextRange | null = null;
    if (propEndLine > lineIndex) {
      if (hasInlineValue) {
        const colonIdx = lineText.indexOf(":");
        let valueStart = colonIdx + 1;
        while (valueStart < lineText.length && isInlineWhitespace(lineText[valueStart])) {
          valueStart += 1;
        }
        valueRange = {
          from: lines[lineIndex].start + valueStart,
          to: lines[propEndLine].end
        };
      } else {
        // Multi-line YAML list or block scalar value starts on the first continuation line
        let firstValueLine = lineIndex + 1;
        while (firstValueLine < propEndLine && isBlankLine(lines[firstValueLine].text)) {
          firstValueLine += 1;
        }
        valueRange = {
          from: lines[firstValueLine].start,
          to: lines[propEndLine].end
        };
      }
    } else if (hasInlineValue) {
      const colonIdx = lineText.indexOf(":");
      let valueStart = colonIdx + 1;
      while (valueStart < lineText.length && isInlineWhitespace(lineText[valueStart])) {
        valueStart += 1;
      }
      const lineContentEnd = getLineContentEnd(lines[lineIndex]);
      let valueEnd = lineContentEnd;
      while (
        valueEnd > lines[lineIndex].start + valueStart &&
        isInlineWhitespace(lines[lineIndex].text[valueEnd - lines[lineIndex].start - 1])
      ) {
        valueEnd -= 1;
      }
      if (lines[lineIndex].start + valueStart < valueEnd) {
        valueRange = {
          from: lines[lineIndex].start + valueStart,
          to: valueEnd
        };
      }
    }

    properties.push({
      startLine: lineIndex,
      endLine: propEndLine,
      range: { from: lines[lineIndex].start, to: lines[propEndLine].end },
      valueRange
    });

    lineIndex = propEndLine;
  }

  return properties;
}

export function getDocumentFrontmatterProperties(
  context: DocumentContext
): FrontmatterPropertyNode[] {
  if (!context.frontmatter) return [];
  if (!context.frontmatterProperties) {
    context.frontmatterProperties = parseFrontmatterProperties(context.lines, context.frontmatter);
  }
  return context.frontmatterProperties;
}

export function getFrontmatterExpansionInfo(
  context: DocumentContext,
  range: TextRange
): {
  inlineScope: TextRange | null;
  ranges: TextRange[];
} | null {
  const { frontmatter, lines, text } = context;
  if (!frontmatter || !rangeContains(frontmatter.range, range)) return null;

  const lineIndex = lineNumberAt(text, clamp(range.from, 0, text.length), lines);
  const currentLine = lines[lineIndex];
  const properties = getDocumentFrontmatterProperties(context);
  const property = properties.find((prop) => rangeContains(prop.range, range)) ?? null;
  const ranges: TextRange[] = [];
  let inlineScope: TextRange | null = null;

  if (property) {
    if (lineIndex > property.startLine && currentLine) {
      const rawLine = currentLine.text;
      const lineText = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      const lineContentEnd = getLineContentEnd(currentLine);
      const listItemMatch = lineText.match(YAML_LIST_ITEM_VALUE);
      const nestedKeyMatch = !listItemMatch ? lineText.match(YAML_NESTED_KEY_VALUE) : null;
      let subValueStartOffset = -1;
      if (listItemMatch) {
        subValueStartOffset = lineText.indexOf(listItemMatch[2], listItemMatch[1].length + 1);
      } else if (nestedKeyMatch && !nestedKeyMatch[3].trimStart().startsWith("#")) {
        const colonIdx = lineText.indexOf(":", nestedKeyMatch[1].length);
        let valueOffset = colonIdx + 1;
        while (valueOffset < lineText.length && isInlineWhitespace(lineText[valueOffset])) {
          valueOffset += 1;
        }
        subValueStartOffset = valueOffset;
      }
      if (subValueStartOffset >= 0) {
        let valueEnd = lineContentEnd;
        while (
          valueEnd > currentLine.start + subValueStartOffset &&
          isInlineWhitespace(currentLine.text[valueEnd - currentLine.start - 1])
        ) {
          valueEnd -= 1;
        }
        const itemValueRange: TextRange = {
          from: currentLine.start + subValueStartOffset,
          to: valueEnd
        };
        if (itemValueRange.from < itemValueRange.to && rangeContains(itemValueRange, range)) {
          inlineScope = itemValueRange;
          ranges.push(itemValueRange);
        }
      }
      const lineRange: TextRange = { from: currentLine.start, to: currentLine.end };
      if (rangeContains(lineRange, range)) {
        if (!inlineScope) inlineScope = lineRange;
        ranges.push(lineRange);
      }
    }

    if (property.valueRange && rangeContains(property.valueRange, range)) {
      if (!inlineScope) inlineScope = property.valueRange;
      ranges.push(property.valueRange);
    }

    if (lineIndex === property.startLine && currentLine && property.endLine > property.startLine) {
      const startLineRange: TextRange = { from: currentLine.start, to: currentLine.end };
      if (rangeContains(startLineRange, range)) {
        if (!inlineScope) inlineScope = startLineRange;
        ranges.push(startLineRange);
      }
    }

    if (!inlineScope && currentLine && rangeContains({ from: currentLine.start, to: currentLine.end }, range)) {
      inlineScope = { from: currentLine.start, to: currentLine.end };
    }

    ranges.push(property.range);
  } else if (currentLine && lineIndex > 0 && lineIndex < frontmatter.endLine) {
    const lineRange: TextRange = { from: currentLine.start, to: currentLine.end };
    if (rangeContains(lineRange, range)) {
      inlineScope = lineRange;
      ranges.push(lineRange);
    }
  } else if (currentLine) {
    const lineRange: TextRange = { from: currentLine.start, to: currentLine.end };
    if (rangeContains(lineRange, range)) {
      inlineScope = lineRange;
      ranges.push(lineRange);
    }
  }

  if (frontmatter.contentRange && rangeContains(frontmatter.contentRange, range)) {
    ranges.push(frontmatter.contentRange);
  }
  ranges.push(frontmatter.range);

  return { inlineScope, ranges };
}

export function createDocumentContext(text: string): DocumentContext {
  const lines = getLines(text);
  const fences = parseFenceContexts(lines, text.length);
  const frontmatter = parseFrontmatter(lines, text.length);
  return { text, lines, fences, frontmatter, lineGraphemes: new Map() };
}

export function getDocumentBodyRange(text: string): TextRange | null {
  if (!text.startsWith("---")) return null;
  const firstNewline = text.indexOf("\n");
  if (firstNewline === -1) return null;
  if (!FRONTMATTER_OPEN.test(text.slice(0, firstNewline))) return null;

  let start = firstNewline + 1;
  while (start <= text.length) {
    const end = text.indexOf("\n", start);
    const actualEnd = end === -1 ? text.length : end;
    if (FRONTMATTER_CLOSE.test(text.slice(start, actualEnd))) {
      return end !== -1 ? { from: end + 1, to: text.length } : null;
    }
    if (end === -1) break;
    start = end + 1;
  }
  return null;
}
