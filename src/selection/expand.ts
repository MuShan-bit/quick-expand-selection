import {
  DEFAULT_RULES,
  DEFAULT_SELECTION_OPTIONS,
  getSelectionRange,
  normalizeSelectionOptions,
  normalizeSelectionRules,
  parseCustomPairs,
  type DocumentContext,
  type SelectionOptions,
  type SelectionRules,
  type SelectionState,
  type TextRange
} from "./types";
import {
  clamp,
  expandDocument,
  getCodeLineRange,
  isBlankLine,
  isInlineWhitespace,
  lineNumberAt,
  normalizeRange,
  pushPairWithInner,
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
import { addCodePairRanges, findContainingFenceContext, isLineInsideFence, scanCodePairs } from "./code";
import {
  createDocumentContext,
  getFrontmatterExpansionInfo,
  isLineInsideFrontmatter
} from "./document";
import { findHeadingIndexAtOrBefore, getDocumentHeadings, headingLevelAt } from "./heading";
import {
  getContainingListRangesForNonItemLine,
  getDocumentListStructure,
  getItemEndLineIndex,
  getListExpansionRanges
} from "./list";
import {
  getBlockquoteBlockRangesForLine,
  getBlockquoteExpansionRanges,
  getBlockquoteLineContentScope,
  getBlockquoteParagraphScope,
  getDocumentBlockquoteStructure
} from "./blockquote";
import { getDocumentTableStructure, getTableExpansionRanges } from "./table";
import {
  addCustomPairRanges,
  addSurroundingPairRanges,
  findContainingMultilineObsidianCommentRanges,
  getDocumentInlineCodeSpans,
  getDocumentObsidianComments,
  isLineObsidianCommentDelimiter
} from "./pairs";
import { findContainingLatexRanges } from "./latex";
import { findContainingSentenceRanges } from "./sentence";

function clampCandidateToScope(
  candidate: TextRange | null,
  scope: TextRange | null,
  current: TextRange
): TextRange | null {
  if (!candidate || !scope || !rangeContains(scope, current)) return candidate;
  if (rangeContains(scope, candidate)) return candidate;
  const from = Math.max(candidate.from, scope.from);
  const to = Math.min(candidate.to, scope.to);
  if (from >= to) return null;
  const clamped = { from, to };
  if (!rangeContains(clamped, current) || (clamped.from === current.from && clamped.to === current.to)) {
    return null;
  }
  return clamped;
}

function pushContainerInlineCandidates(
  candidates: Array<TextRange | null>,
  pairRanges: readonly TextRange[],
  sentenceRanges: readonly TextRange[],
  wordRun: TextRange | null,
  current: TextRange
): void {
  const innermostSentence = sentenceRanges.length > 0 ? sentenceRanges[0] : null;
  if (!innermostSentence) {
    candidates.push(...pairRanges);
    candidates.push(wordRun);
    return;
  }
  const pairsInsideSentence = pairRanges.filter((pair) => rangeContains(innermostSentence, pair));
  const outerPairsAndSentences = sortRangesInnermostFirst([
    ...pairRanges.filter((pair) => !rangeContains(innermostSentence, pair)),
    ...sentenceRanges
  ]);
  candidates.push(...pairsInsideSentence);
  candidates.push(clampCandidateToScope(wordRun, innermostSentence, current));
  candidates.push(...outerPairsAndSentences);
}

function isParagraphBoundaryLine(
  context: DocumentContext,
  lineIndex: number,
  rules: SelectionRules
): boolean {
  if (lineIndex < 0 || lineIndex >= context.lines.length) return true;
  return (
    isBlankLine(context.lines[lineIndex].text) ||
    isLineInsideFence(context.fences, lineIndex) ||
    isLineInsideFrontmatter(context.frontmatter, lineIndex) ||
    headingLevelAt(context, lineIndex) !== null ||
    (rules.pairs && isLineObsidianCommentDelimiter(context, lineIndex)) ||
    (rules.blockquote && getDocumentBlockquoteStructure(context).lineInfos[lineIndex] !== null) ||
    (rules.table && getDocumentTableStructure(context).lineToRow[lineIndex] !== null)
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
  rules: SelectionRules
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
      (rules.pairs && isLineObsidianCommentDelimiter(context, lineIndex)) ||
      (rules.blockquote && getDocumentBlockquoteStructure(context).lineInfos[lineIndex] !== null) ||
      (rules.table && getDocumentTableStructure(context).lineToRow[lineIndex] !== null)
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
  while (first > 0 && !isParagraphBoundaryLine(context, first - 1, rules)) first -= 1;
  while (last + 1 < lines.length && !isParagraphBoundaryLine(context, last + 1, rules)) {
    last += 1;
  }
  return { from: lines[first].start, to: lines[last].end };
}

export function expandSelection(
  text: string,
  selection: SelectionState,
  inputRules: Partial<SelectionRules> = DEFAULT_RULES,
  sharedContext?: DocumentContext,
  inputOptions: Partial<SelectionOptions> = DEFAULT_SELECTION_OPTIONS
): TextRange {
  const rules = normalizeSelectionRules(inputRules);
  const options = normalizeSelectionOptions(inputOptions);
  const customPairs = rules.pairs ? parseCustomPairs(options.customPairs) : [];
  const current = normalizeRange(getSelectionRange(selection), text.length);
  const context =
    sharedContext && sharedContext.text === text ? sharedContext : createDocumentContext(text);
  const candidates: Array<TextRange | null> = [];
  const cursor = current.from;
  const fenceContext = rules.code ? findContainingFenceContext(context, current) : null;
  const frontmatterInfo =
    !fenceContext && context.frontmatter && rangeContains(context.frontmatter.range, current)
      ? getFrontmatterExpansionInfo(context, current)
      : null;
  const latexRanges =
    rules.latex && !fenceContext && !frontmatterInfo
      ? findContainingLatexRanges(context, current)
      : [];
  const lineIndex = lineNumberAt(text, clamp(current.from, 0, text.length), context.lines);
  const currentLine = context.lines[lineIndex];
  const tableStructure =
    rules.table && !fenceContext && !frontmatterInfo ? getDocumentTableStructure(context) : null;
  const tableInfo =
    tableStructure && tableStructure.lineToRow[lineIndex]
      ? getTableExpansionRanges(context, tableStructure, current)
      : null;
  const listStructure =
    rules.list && !fenceContext && !frontmatterInfo ? getDocumentListStructure(context) : null;
  const listItemIndex = listStructure ? listStructure.lineToItemIndex[lineIndex] : null;
  const listItem = listStructure && listItemIndex !== null ? listStructure.items[listItemIndex] : null;
  const blockquoteStructure =
    rules.blockquote && !fenceContext && !frontmatterInfo
      ? getDocumentBlockquoteStructure(context)
      : null;
  const blockquoteLineInfo = blockquoteStructure ? blockquoteStructure.lineInfos[lineIndex] : null;
  const headings = rules.heading ? getDocumentHeadings(context) : [];
  const headingIdx = rules.heading ? findHeadingIndexAtOrBefore(headings, lineIndex) : -1;
  const isOnHeadingLine = headingIdx !== -1 && headings[headingIdx].line === lineIndex;
  const multilineCommentRanges =
    rules.pairs && !fenceContext && !frontmatterInfo
      ? findContainingMultilineObsidianCommentRanges(context, current)
      : [];
  const headingRanges: TextRange[] = [];
  for (let idx = headingIdx; idx !== -1; idx = headings[idx].parentIndex) {
    const heading = headings[idx];
    if (options.headingTrailingBlankLines === "exclude") {
      if (rangeContains(heading.trimmedRange, current)) {
        headingRanges.push(heading.trimmedRange);
      } else {
        headingRanges.push(heading.range);
      }
    } else if (options.headingTrailingBlankLines === "two-stage") {
      if (
        heading.trimmedRange.to < heading.range.to &&
        rangeContains(heading.trimmedRange, current)
      ) {
        headingRanges.push(heading.trimmedRange);
      }
      headingRanges.push(heading.range);
    } else {
      headingRanges.push(heading.range);
    }
  }

  if (current.from === current.to) {
    candidates.push(expandWord(text, cursor, context.lineGraphemes, rules.subword));
  }

  if (fenceContext) {
    const codeScope = fenceContext.contentRange ?? fenceContext.range;
    if (rules.subword && current.from !== current.to) {
      const wordRun = expandWordRun(text, current, context.lineGraphemes);
      if (wordRun && rangeContains(codeScope, wordRun)) {
        candidates.push(wordRun);
      }
    }
    let codePairs: TextRange[];
    if (customPairs.length > 0) {
      const scan = scanCodePairs(text, current, codeScope, fenceContext.language, true);
      const claimedCustomSpans: TextRange[] = [];
      const customCodeRanges = addCustomPairRanges(
        text,
        codeScope,
        current,
        customPairs,
        scan.skippedSpans,
        claimedCustomSpans
      );
      const containingStringInner = scan.stringInnerScopes.find((inner) =>
        rangeContains(inner, current)
      );
      if (containingStringInner) {
        customCodeRanges.push(
          ...addCustomPairRanges(text, containingStringInner, current, customPairs)
        );
      }
      claimedCustomSpans.sort((a, b) => a.from - b.from || a.to - b.to);
      const mergedClaimed: TextRange[] = [];
      for (const span of claimedCustomSpans) {
        const last = mergedClaimed[mergedClaimed.length - 1];
        if (last && span.from <= last.to) {
          last.to = Math.max(last.to, span.to);
        } else {
          mergedClaimed.push({ from: span.from, to: span.to });
        }
      }
      const isOffsetClaimed = (offset: number): boolean => {
        let low = 0;
        let high = mergedClaimed.length - 1;
        while (low <= high) {
          const mid = (low + high) >>> 1;
          const span = mergedClaimed[mid];
          if (offset < span.from) {
            high = mid - 1;
          } else if (offset >= span.to) {
            low = mid + 1;
          } else {
            return true;
          }
        }
        return false;
      };
      codePairs = [...scan.ranges, ...customCodeRanges];
      for (const bp of scan.bracketPairs) {
        if (!isOffsetClaimed(bp.openPos) && !isOffsetClaimed(bp.closePos)) {
          pushPairWithInner(codePairs, bp.openPos, bp.openPos + 1, bp.closePos, bp.closePos + 1, current);
        }
      }
      sortRangesInnermostFirst(codePairs);
    } else {
      codePairs = addCodePairRanges(text, current, codeScope, fenceContext.language);
    }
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
  } else if (frontmatterInfo) {
    if (
      current.from !== current.to &&
      frontmatterInfo.inlineScope &&
      rangeContains(frontmatterInfo.inlineScope, current)
    ) {
      if (rules.subword) {
        const wordRun = expandWordRun(text, current, context.lineGraphemes);
        if (wordRun && rangeContains(frontmatterInfo.inlineScope, wordRun)) {
          candidates.push(wordRun);
        }
      }
      if (rules.pairs) {
        candidates.push(
          ...addSurroundingPairRanges(
            text,
            current,
            true,
            frontmatterInfo.inlineScope,
            false,
            false,
            undefined,
            undefined,
            customPairs
          )
        );
      }
      candidates.push(expandWordRun(text, current, context.lineGraphemes));
    }
    candidates.push(...frontmatterInfo.ranges);
  } else if (latexRanges.length > 0) {
    const latexScope = latexRanges[latexRanges.length - 1];
    if (rules.subword && current.from !== current.to) {
      const wordRun = expandWordRun(text, current, context.lineGraphemes);
      if (wordRun && rangeContains(latexScope, wordRun)) {
        candidates.push(wordRun);
      }
    }
    candidates.push(
      ...sortRangesInnermostFirst([
        ...(rules.pairs
          ? addSurroundingPairRanges(
              text,
              current,
              false,
              latexScope,
              true,
              true,
              undefined,
              undefined,
              customPairs
            )
          : []),
        ...latexRanges
      ])
    );
    const tableRanges =
      tableInfo && tableInfo.ranges.some((range) => rangeContains(range, current))
        ? tableInfo.ranges
        : [];
    const listRanges =
      listStructure && listItem
        ? getListExpansionRanges(context, listStructure, current, rules)
        : [];
    const quoteRanges =
      blockquoteStructure && blockquoteLineInfo
        ? getBlockquoteExpansionRanges(context, blockquoteStructure, current)
        : [];
    const containerRanges: TextRange[] = [];
    if (tableRanges.length > 0) containerRanges.push(...tableRanges);
    if (listRanges.some((range) => rangeContains(range, current))) {
      containerRanges.push(...listRanges);
    }
    if (quoteRanges.some((range) => rangeContains(range, current))) {
      containerRanges.push(...quoteRanges);
    }
    if (containerRanges.length > 0) {
      candidates.push(
        ...sortRangesInnermostFirst([...containerRanges, ...multilineCommentRanges])
      );
    } else if (rules.line) {
      candidates.push(getCodeLineRange(text, current));
      candidates.push(expandParagraph(context, current, rules));
    }
  } else if (tableInfo && tableInfo.ranges.some((range) => rangeContains(range, current))) {
    if (
      current.from !== current.to &&
      tableInfo.cell?.contentRange &&
      rangeContains(tableInfo.cell.contentRange, current)
    ) {
      const cellScope = tableInfo.cell.contentRange;
      if (rules.subword) {
        const wordRun = expandWordRun(text, current, context.lineGraphemes);
        if (wordRun && rangeContains(cellScope, wordRun)) {
          candidates.push(wordRun);
        }
      }
      const cellPairs = rules.pairs
        ? addSurroundingPairRanges(
            text,
            current,
            true,
            cellScope,
            false,
            true,
            getDocumentInlineCodeSpans(context),
            getDocumentObsidianComments(context),
            customPairs
          )
        : [];
      const cellSentences = rules.sentence
        ? findContainingSentenceRanges(context, current, cellScope)
        : [];
      pushContainerInlineCandidates(
        candidates,
        cellPairs,
        cellSentences,
        expandWordRun(text, current, context.lineGraphemes),
        current
      );
    }
    const tableBlockCandidates = [...tableInfo.ranges, ...multilineCommentRanges];
    if (blockquoteStructure && tableInfo.table.quoteDepth > 0) {
      tableBlockCandidates.push(
        ...getBlockquoteBlockRangesForLine(context, blockquoteStructure, lineIndex, current)
      );
    }
    if (listStructure && listItem) {
      tableBlockCandidates.push(
        ...getListExpansionRanges(context, listStructure, current, rules).filter((r) =>
          rangeContains(r, current)
        )
      );
    }
    candidates.push(...sortRangesInnermostFirst(tableBlockCandidates));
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
          if (rules.subword) {
            const wordRun = expandWordRun(text, current, context.lineGraphemes);
            if (wordRun && rangeContains(itemContentScope, wordRun)) {
              candidates.push(wordRun);
            }
          }
          const itemPairs = rules.pairs
            ? addSurroundingPairRanges(
                text,
                current,
                true,
                itemContentScope,
                true,
                true,
                getDocumentInlineCodeSpans(context),
                getDocumentObsidianComments(context),
                customPairs
              )
            : [];
          const itemSentences = rules.sentence
            ? findContainingSentenceRanges(context, current, itemContentScope)
            : [];
          pushContainerInlineCandidates(
            candidates,
            itemPairs,
            itemSentences,
            expandWordRun(text, current, context.lineGraphemes),
            current
          );
        }
      }
      const combinedListRanges: TextRange[] = [...listRanges, ...multilineCommentRanges];
      if (blockquoteStructure && blockquoteLineInfo) {
        combinedListRanges.push(
          ...getBlockquoteExpansionRanges(context, blockquoteStructure, current)
        );
      }
      candidates.push(
        ...(combinedListRanges.length > listRanges.length
          ? sortRangesInnermostFirst(combinedListRanges)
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
              [containingSpan],
              undefined,
              customPairs
            )
          );
        }
      }
      if (rules.line) {
        candidates.push(getCodeLineRange(text, current));
        candidates.push(expandParagraph(context, current, rules));
      }
    }
  } else if (blockquoteStructure && blockquoteLineInfo && currentLine) {
    const blockquoteRanges = getBlockquoteExpansionRanges(context, blockquoteStructure, current);
    if (blockquoteRanges.some((range) => rangeContains(range, current))) {
      const multilineQuoteSentences: TextRange[] = [];
      if (current.from !== current.to) {
        const lineContentScope = getBlockquoteLineContentScope(
          context,
          blockquoteStructure,
          lineIndex
        );
        if (rules.subword && lineContentScope && rangeContains(lineContentScope, current)) {
          const wordRun = expandWordRun(text, current, context.lineGraphemes);
          if (wordRun && rangeContains(lineContentScope, wordRun)) {
            candidates.push(wordRun);
          }
        }
        const quotePairScope = getBlockquoteParagraphScope(
          context,
          blockquoteStructure,
          lineIndex,
          (idx) =>
            (rules.table && tableStructure?.lineToRow[idx] !== null) ||
            (rules.pairs &&
              isLineObsidianCommentDelimiter(
                context,
                idx,
                blockquoteStructure.lineInfos[idx]?.prefixLength ?? 0
              ))
        );
        const quotePairs =
          rules.pairs && quotePairScope && rangeContains(quotePairScope, current)
            ? addSurroundingPairRanges(
                text,
                current,
                true,
                quotePairScope,
                true,
                true,
                getDocumentInlineCodeSpans(context),
                getDocumentObsidianComments(context),
                customPairs
              )
            : [];
        const singleLineQuoteSentences: TextRange[] = [];
        if (rules.sentence && quotePairScope) {
          const quoteFirstLine = lineNumberAt(text, quotePairScope.from, context.lines);
          const quoteSentenceScope: TextRange = {
            from: context.lines[quoteFirstLine].start,
            to: quotePairScope.to
          };
          if (rangeContains(quoteSentenceScope, current)) {
            const rawQuoteSentences = findContainingSentenceRanges(
              context,
              current,
              quoteSentenceScope
            );
            for (const rawSentence of rawQuoteSentences) {
              const sStartLine = lineNumberAt(text, rawSentence.from, context.lines);
              const sEndLine = lineNumberAt(
                text,
                Math.max(rawSentence.from, rawSentence.to - 1),
                context.lines
              );
              const sInfo = blockquoteStructure.lineInfos[sStartLine];
              const contentStart = sInfo
                ? context.lines[sStartLine].start + sInfo.prefixLength
                : rawSentence.from;
              let trimmedContentStart = contentStart;
              while (
                trimmedContentStart < rawSentence.to &&
                isInlineWhitespace(text[trimmedContentStart])
              ) {
                trimmedContentStart += 1;
              }
              if (sStartLine === sEndLine) {
                const adjusted: TextRange = {
                  from: Math.max(rawSentence.from, trimmedContentStart),
                  to: rawSentence.to
                };
                if (adjusted.from < adjusted.to && rangeContains(adjusted, current)) {
                  singleLineQuoteSentences.push(adjusted);
                }
              } else {
                const startsAtLineBeginning = rawSentence.from <= trimmedContentStart;
                const adjusted: TextRange = {
                  from: startsAtLineBeginning
                    ? context.lines[sStartLine].start
                    : rawSentence.from,
                  to: rawSentence.to
                };
                if (adjusted.from < adjusted.to && rangeContains(adjusted, current)) {
                  multilineQuoteSentences.push(adjusted);
                }
              }
            }
          }
        }
        const wordRun =
          lineContentScope && rangeContains(lineContentScope, current)
            ? expandWordRun(text, current, context.lineGraphemes)
            : null;
        pushContainerInlineCandidates(
          candidates,
          quotePairs,
          sortRangesInnermostFirst(singleLineQuoteSentences),
          wordRun,
          current
        );
      }
      const combinedQuoteRanges = [
        ...blockquoteRanges,
        ...multilineQuoteSentences,
        ...multilineCommentRanges
      ];
      candidates.push(
        ...(combinedQuoteRanges.length > blockquoteRanges.length
          ? sortRangesInnermostFirst(combinedQuoteRanges)
          : blockquoteRanges)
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
              [containingSpan],
              undefined,
              customPairs
            )
          );
        }
      }
      if (rules.line) {
        candidates.push(getCodeLineRange(text, current));
        candidates.push(expandParagraph(context, current, rules));
      }
    }
  } else if (isOnHeadingLine && currentLine) {
    const headingLineScope = { from: currentLine.start, to: currentLine.end };
    if (rangeContains(headingLineScope, current)) {
      if (current.from !== current.to) {
        if (rules.subword) {
          const wordRun = expandWordRun(text, current, context.lineGraphemes);
          if (wordRun && rangeContains(headingLineScope, wordRun)) {
            candidates.push(wordRun);
          }
        }
        const headingPairs = rules.pairs
          ? addSurroundingPairRanges(
              text,
              current,
              true,
              headingLineScope,
              true,
              true,
              getDocumentInlineCodeSpans(context),
              getDocumentObsidianComments(context),
              customPairs
            )
          : [];
        let headingSentences: TextRange[] = [];
        if (rules.sentence) {
          const prefixMatch = currentLine.text.match(/^ {0,3}#{1,6}[ \t]+/u);
          const headingTextScope: TextRange = {
            from: currentLine.start + (prefixMatch ? prefixMatch[0].length : 0),
            to: currentLine.end
          };
          if (rangeContains(headingTextScope, current)) {
            headingSentences = findContainingSentenceRanges(context, current, headingTextScope);
          }
        }
        pushContainerInlineCandidates(
          candidates,
          headingPairs,
          headingSentences,
          expandWordRun(text, current, context.lineGraphemes),
          current
        );
      }
      candidates.push(headingLineScope);
    } else if (rules.line) {
      candidates.push(getCodeLineRange(text, current));
      candidates.push(expandParagraph(context, current, rules));
    }
  } else {
    const paragraphRange = expandParagraph(context, current, rules);
    const endOffset = current.to > current.from ? current.to - 1 : current.from;
    const isSingleLine = lineNumberAt(text, endOffset, context.lines) === lineIndex;
    const codeLineRange = rules.line ? getCodeLineRange(text, current) : null;
    const multilineSentenceCandidates: TextRange[] = [];
    if (current.from !== current.to && (paragraphRange !== null || isSingleLine)) {
      const paragraphScope =
        paragraphRange ??
        (currentLine ? { from: currentLine.start, to: currentLine.end } : { from: 0, to: text.length });
      if (rules.subword) {
        const wordRun = expandWordRun(text, current, context.lineGraphemes);
        if (wordRun && rangeContains(paragraphScope, wordRun)) {
          candidates.push(wordRun);
        }
      }
      const pairRanges = rules.pairs
        ? addSurroundingPairRanges(
            text,
            current,
            true,
            paragraphScope,
            true,
            true,
            getDocumentInlineCodeSpans(context),
            getDocumentObsidianComments(context),
            customPairs
          )
        : [];
      const sentenceRanges = rules.sentence
        ? findContainingSentenceRanges(context, current, paragraphScope, !rules.line)
        : [];
      const innermostSentence = sentenceRanges.length > 0 ? sentenceRanges[0] : null;
      const pairsInsideSentence = innermostSentence
        ? pairRanges.filter((pair) => rangeContains(innermostSentence, pair))
        : pairRanges;
      const outerPairsAndSentences = innermostSentence
        ? sortRangesInnermostFirst([
            ...pairRanges.filter((pair) => !rangeContains(innermostSentence, pair)),
            ...sentenceRanges
          ])
        : [];

      candidates.push(...pairsInsideSentence);
      candidates.push(
        clampCandidateToScope(
          expandAdjacentBoundaries(text, current, rules, context.lineGraphemes),
          innermostSentence,
          current
        )
      );
      candidates.push(
        clampCandidateToScope(
          expandBoundaryRun(text, current, rules, context.lineGraphemes),
          innermostSentence,
          current
        )
      );
      candidates.push(
        clampCandidateToScope(
          expandWordRun(text, current, context.lineGraphemes),
          innermostSentence,
          current
        )
      );
      candidates.push(
        clampCandidateToScope(
          expandToken(text, current, rules, context.lineGraphemes),
          innermostSentence,
          current
        )
      );

      for (const item of outerPairsAndSentences) {
        if (!codeLineRange || rangeContains(codeLineRange, item)) {
          candidates.push(item);
        } else {
          multilineSentenceCandidates.push(item);
        }
      }
    }
    if (codeLineRange) {
      candidates.push(codeLineRange);
    }
    const blockCandidates: TextRange[] = [...multilineSentenceCandidates];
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
