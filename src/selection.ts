export {
  getDefaultSelectionRules,
  getSelectionRange,
  normalizeSelectionRules,
  type BlockquoteBlockNode,
  type BlockquoteLineInfo,
  type BlockquoteStructure,
  type DocumentContext,
  type FenceContext,
  type FrontmatterContext,
  type FrontmatterPropertyNode,
  type GraphemeRange,
  type HeadingContext,
  type InlineCodeSpan,
  type LineInfo,
  type ListBlockNode,
  type ListItemNode,
  type ListStructure,
  type ObsidianCommentRange,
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
