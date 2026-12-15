export {
  getDefaultSelectionOptions,
  getDefaultSelectionRules,
  getSelectionRange,
  isHeadingTrailingBlankLinesStrategy,
  normalizeSelectionOptions,
  normalizeSelectionRules,
  parseCustomPairs,
  type BlockquoteBlockNode,
  type BlockquoteLineInfo,
  type BlockquoteStructure,
  type CustomPairDelimiter,
  type DocumentContext,
  type FenceContext,
  type FrontmatterContext,
  type FrontmatterPropertyNode,
  type GraphemeRange,
  type HeadingContext,
  type HeadingTrailingBlankLinesStrategy,
  type InlineCodeSpan,
  type LineInfo,
  type ListBlockNode,
  type ListItemNode,
  type ListStructure,
  type ObsidianCommentRange,
  type SelectionOptions,
  type SelectionRules,
  type SelectionState,
  type TableBlockNode,
  type TableCellNode,
  type TableRowNode,
  type TableStructure,
  type TextPosition,
  type TextRange
} from "./selection/types";
export {
  getLines,
  offsetToPosition,
  offsetToPositionFromLines,
  positionToOffset,
  positionToOffsetFromLines
} from "./selection/utils";
export { createDocumentContext, getDocumentBodyRange } from "./selection/document";
export { expandSelection } from "./selection/expand";
export { shrinkSelection } from "./selection/shrink";
