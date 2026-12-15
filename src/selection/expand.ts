import {
  DEFAULT_RULES,
  getSelectionRange,
  normalizeSelectionRules,
  type DocumentContext,
  type SelectionRules,
  type SelectionState,
  type TextRange
} from "./types";
import {
  clamp,
  expandDocument,
  getCodeLineRange,
  isBlankLine,
  lineNumberAt,
  normalizeRange,
  rangeContains,
  sortRangesInnermostFirst
} from "./utils";
import {
  expandAdjacentBoundaries,
  expandBoundaryRun,
  expandToken,
  expandWord,
  expandWordRun
} from "./word";
import { addCodePairRanges, findContainingFenceContext, isLineInsideFence } from "./code";
import { createDocumentContext, isLineInsideFrontmatter } from "./document";
import { findHeadingIndexAtOrBefore, getDocumentHeadings, headingLevelAt } from "./heading";
import {
  getContainingListRangesForNonItemLine,
  getDocumentListStructure,
  getItemEndLineIndex,
  getListExpansionRanges
} from "./list";
import {
  addSurroundingPairRanges,
  findContainingMultilineObsidianCommentRanges,
  getDocumentInlineCodeSpans,
  getDocumentObsidianComments,
  isLineObsidianCommentDelimiter
} from "./pairs";
import { findContainingLatexRanges } from "./latex";

function isParagraphBoundaryLine(
  context: DocumentContext,
  lineIndex: number,
  includeObsidianComments = true
): boolean {
  if (lineIndex < 0 || lineIndex >= context.lines.length) return true;
  return (
    isBlankLine(context.lines[lineIndex].text) ||
    isLineInsideFence(context.fences, lineIndex) ||
    isLineInsideFrontmatter(context.frontmatter, lineIndex) ||
    headingLevelAt(context, lineIndex) !== null ||
    (includeObsidianComments && isLineObsidianCommentDelimiter(context, lineIndex))
  );
}

function isStandaloneBlankLine(context: DocumentContext, lineIndex: number): boolean {
  if (lineIndex < 0 || lineIndex >= context.lines.length) return false;
  return (
    isBlankLine(context.lines[lineIndex].text) &&
    !isLineInsideFence(context.fences, lineIndex) &&
    !isLineInsideFrontmatter(context.frontmatter, lineIndex)
  );
}

function expandParagraph(
  context: DocumentContext,
  range: TextRange,
  includeObsidianComments = true
): TextRange | null {
  const { text, lines } = context;
  if (lines.length === 0) return null;
  const startLine = lineNumberAt(text, range.from, lines);
  const endOffset = range.to > range.from ? range.to - 1 : range.from;
  const endLine = lineNumberAt(text, endOffset, lines);

  let allBlank = true;
  let hasBoundary = false;
  for (let lineIndex = startLine; lineIndex <= endLine; lineIndex += 1) {
    const insideFenceOrFm =
      isLineInsideFence(context.fences, lineIndex) ||
      isLineInsideFrontmatter(context.frontmatter, lineIndex);
    const blank = isBlankLine(lines[lineIndex].text);
    const standaloneBlank = blank && !insideFenceOrFm;
    if (!standaloneBlank) allBlank = false;
    if (
      blank ||
      insideFenceOrFm ||
      headingLevelAt(context, lineIndex) !== null ||
      (includeObsidianComments && isLineObsidianCommentDelimiter(context, lineIndex))
    ) {
      hasBoundary = true;
    }
    if (!allBlank && hasBoundary) return null;
  }

  if (allBlank) {
    let first = startLine;
    let last = endLine;
    while (first > 0 && isStandaloneBlankLine(context, first - 1)) first -= 1;
    while (last + 1 < lines.length && isStandaloneBlankLine(context, last + 1)) last += 1;
    const to = last + 1 < lines.length ? lines[last + 1].start : lines[last].end;
    return { from: lines[first].start, to };
  }

  if (hasBoundary) return null;
  let first = startLine;
  let last = endLine;
  while (first > 0 && !isParagraphBoundaryLine(context, first - 1, includeObsidianComments)) first -= 1;
  while (
    last + 1 < lines.length &&
    !isParagraphBoundaryLine(context, last + 1, includeObsidianComments)
  ) {
    last += 1;
  }
  return { from: lines[first].start, to: lines[last].end };
}

export function expandSelection(
  text: string,
  selection: SelectionState,
  inputRules: Partial<SelectionRules> = DEFAULT_RULES,
  sharedContext?: DocumentContext
): TextRange {
  const rules = normalizeSelectionRules(inputRules);
  const current = normalizeRange(getSelectionRange(selection), text.length);
  const context =
    sharedContext && sharedContext.text === text ? sharedContext : createDocumentContext(text);
  const candidates: Array<TextRange | null> = [];
  const cursor = current.from;
  const fenceContext = rules.code ? findContainingFenceContext(context, current) : null;
  const latexRanges = rules.latex && !fenceContext ? findContainingLatexRanges(context, current) : [];
  const lineIndex = lineNumberAt(text, clamp(current.from, 0, text.length), context.lines);
  const currentLine = context.lines[lineIndex];
  const listStructure = rules.list && !fenceContext ? getDocumentListStructure(context) : null;
  const listItemIndex = listStructure ? listStructure.lineToItemIndex[lineIndex] : null;
  const listItem = listStructure && listItemIndex !== null ? listStructure.items[listItemIndex] : null;
  const headings = rules.heading ? getDocumentHeadings(context) : [];
  const headingIdx = rules.heading ? findHeadingIndexAtOrBefore(headings, lineIndex) : -1;
  const isOnHeadingLine = headingIdx !== -1 && headings[headingIdx].line === lineIndex;
  const multilineCommentRanges =
    rules.pairs && !fenceContext ? findContainingMultilineObsidianCommentRanges(context, current) : [];
  const headingRanges: TextRange[] = [];
  for (let idx = headingIdx; idx !== -1; idx = headings[idx].parentIndex) {
    headingRanges.push(headings[idx].range);
  }

  if (current.from === current.to) candidates.push(expandWord(text, cursor, context.lineGraphemes));

  if (fenceContext) {
    const codeScope = fenceContext.contentRange ?? fenceContext.range;
    const codePairs = addCodePairRanges(text, current, codeScope, fenceContext.language);
    const codeLine = getCodeLineRange(text, current);
    const inlinePairs = codeLine
      ? codePairs.filter((pair) => rangeContains(codeLine, pair))
      : codePairs;
    const multilinePairs = codeLine
      ? codePairs.filter((pair) => !rangeContains(codeLine, pair))
      : [];
    candidates.push(...inlinePairs);
    candidates.push(codeLine);
    candidates.push(...multilinePairs);
    if (fenceContext.contentRange) candidates.push(fenceContext.contentRange);
    candidates.push(fenceContext.range);
  } else if (latexRanges.length > 0) {
    const latexScope = latexRanges[latexRanges.length - 1];
    candidates.push(
      ...sortRangesInnermostFirst([
        ...(rules.pairs ? addSurroundingPairRanges(text, current, false, latexScope) : []),
        ...latexRanges
      ])
    );
    const listRanges =
      listStructure && listItem
        ? getListExpansionRanges(context, listStructure, current, rules)
        : [];
    if (listRanges.some((range) => rangeContains(range, current))) {
      candidates.push(
        ...(multilineCommentRanges.length > 0
          ? sortRangesInnermostFirst([...listRanges, ...multilineCommentRanges])
          : listRanges)
      );
    } else if (rules.line) {
      candidates.push(getCodeLineRange(text, current));
      candidates.push(expandParagraph(context, current, rules.pairs));
    }
  } else if (listStructure && listItem && currentLine) {
    const listRanges = getListExpansionRanges(context, listStructure, current, rules);
    if (listRanges.some((range) => rangeContains(range, current))) {
      if (current.from !== current.to) {
        const startLine = context.lines[listItem.startLine];
        const itemEndLineIndex = getItemEndLineIndex(text, listItem, current, context.lines);
        const itemEndLine = context.lines[itemEndLineIndex];
        const itemContentScope = {
          from: startLine.start + listItem.contentStart,
          to: itemEndLine.end
        };
        if (rangeContains(itemContentScope, current)) {
          if (rules.pairs) {
            candidates.push(
              ...addSurroundingPairRanges(
                text,
                current,
                true,
                itemContentScope,
                true,
                true,
                getDocumentInlineCodeSpans(context),
                getDocumentObsidianComments(context)
              )
            );
          }
          candidates.push(expandWordRun(text, current, context.lineGraphemes));
        }
      }
      candidates.push(
        ...(multilineCommentRanges.length > 0
          ? sortRangesInnermostFirst([...listRanges, ...multilineCommentRanges])
          : listRanges)
      );
    } else {
      if (rules.pairs && current.from !== current.to) {
        const containingSpan = getDocumentInlineCodeSpans(context).find((span) =>
          rangeContains(span, current)
        );
        if (containingSpan) {
          candidates.push(
            ...addSurroundingPairRanges(
              text,
              current,
              true,
              containingSpan,
              false,
              true,
              [containingSpan]
            )
          );
        }
      }
      if (rules.line) {
        candidates.push(getCodeLineRange(text, current));
        candidates.push(expandParagraph(context, current, rules.pairs));
      }
    }
  } else if (isOnHeadingLine && currentLine) {
    const headingLineScope = { from: currentLine.start, to: currentLine.end };
    if (rangeContains(headingLineScope, current)) {
      if (current.from !== current.to) {
        if (rules.pairs) {
          candidates.push(
            ...addSurroundingPairRanges(
              text,
              current,
              true,
              headingLineScope,
              true,
              true,
              getDocumentInlineCodeSpans(context),
              getDocumentObsidianComments(context)
            )
          );
        }
        candidates.push(expandWordRun(text, current, context.lineGraphemes));
      }
      candidates.push(headingLineScope);
    } else if (rules.line) {
      candidates.push(getCodeLineRange(text, current));
      candidates.push(expandParagraph(context, current, rules.pairs));
    }
  } else {
    const paragraphRange = expandParagraph(context, current, rules.pairs);
    const endOffset = current.to > current.from ? current.to - 1 : current.from;
    const isSingleLine = lineNumberAt(text, endOffset, context.lines) === lineIndex;
    if (current.from !== current.to && (paragraphRange !== null || isSingleLine)) {
      const paragraphScope =
        paragraphRange ??
        (currentLine ? { from: currentLine.start, to: currentLine.end } : { from: 0, to: text.length });
      if (rules.pairs) {
        candidates.push(
          ...addSurroundingPairRanges(
            text,
            current,
            true,
            paragraphScope,
            true,
            true,
            getDocumentInlineCodeSpans(context),
            getDocumentObsidianComments(context)
          )
        );
      }
      candidates.push(expandAdjacentBoundaries(text, current, rules, context.lineGraphemes));
      candidates.push(expandBoundaryRun(text, current, rules, context.lineGraphemes));
      candidates.push(expandWordRun(text, current, context.lineGraphemes));
      candidates.push(expandToken(text, current, rules, context.lineGraphemes));
    }
    if (rules.line) {
      candidates.push(getCodeLineRange(text, current));
    }
    const blockCandidates: TextRange[] = [];
    if (rules.line && paragraphRange) {
      blockCandidates.push(paragraphRange);
    }
    if (multilineCommentRanges.length > 0) {
      blockCandidates.push(...multilineCommentRanges);
    }
    if (blockCandidates.length > 0) {
      candidates.push(...sortRangesInnermostFirst(blockCandidates));
    }
    if (listStructure) {
      candidates.push(...getContainingListRangesForNonItemLine(context, listStructure, current));
    }
  }

  if (multilineCommentRanges.length > 0) {
    candidates.push(...multilineCommentRanges);
  }

  if (headingRanges.length > 0) {
    candidates.push(...headingRanges);
  }

  if (context.frontmatter) {
    if (rangeContains(context.frontmatter.range, current)) {
      candidates.push(context.frontmatter.range);
    } else if (context.frontmatter.bodyRange && rangeContains(context.frontmatter.bodyRange, current)) {
      candidates.push(context.frontmatter.bodyRange);
    }
  }

  candidates.push(expandDocument(text));

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const normalized = normalizeRange(candidate, text.length);
    const key = `${normalized.from}:${normalized.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (rangeContains(normalized, current) && (normalized.from !== current.from || normalized.to !== current.to)) {
      return normalized;
    }
  }
  return current;
}
