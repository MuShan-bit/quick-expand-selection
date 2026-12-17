import type {
  DocumentContext,
  TableBlockNode,
  TableCellNode,
  TableRowNode,
  TableStructure,
  TextRange
} from "./types";
import {
  clamp,
  getLineContentEnd,
  isBlankLine,
  isEscaped,
  isInlineWhitespace,
  lineNumberAt,
  rangeContains
} from "./utils";
import { isLineInsideFence } from "./code";
import { isLineInsideFrontmatter } from "./document";
import { ATX_HEADING_LINE } from "./heading";
import { getListInfo, getVisualIndentWidth, THEMATIC_BREAK_LINE } from "./list";
import { CALLOUT_HEADER, parseBlockquoteLinePrefix } from "./blockquote";

function hasUnescapedPipe(lineText: string): boolean {
  for (let i = 0; i < lineText.length; i += 1) {
    if (lineText[i] === "|" && !isEscaped(lineText, i)) return true;
  }
  return false;
}

function getLeadingIndentWidth(lineText: string): number {
  const match = lineText.match(/^[ \t]*/u);
  return getVisualIndentWidth(match ? match[0] : "");
}

function countTableHeaderCells(lineText: string): number {
  const trimmed = lineText.trim();
  if (!trimmed) return 0;
  let pipeCount = 0;
  let parts = 1;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "|" && !isEscaped(trimmed, i)) {
      pipeCount += 1;
      parts += 1;
    }
  }
  if (pipeCount === 0) return 0;
  if (trimmed.startsWith("|")) parts -= 1;
  if (trimmed.endsWith("|") && !isEscaped(trimmed, trimmed.length - 1)) parts -= 1;
  return Math.max(0, parts);
}

function getTableDelimiterColumns(lineText: string): number {
  const trimmed = lineText.trim();
  if (!trimmed || !trimmed.includes("-") || !trimmed.includes("|")) return 0;
  const stripped = trimmed.replace(/^\|/u, "").replace(/\|$/u, "");
  const cells = stripped.split("|");
  if (cells.length === 0) return 0;
  for (const cell of cells) {
    if (!/^[ \t]*:?-+:?[ \t]*$/u.test(cell)) return 0;
  }
  return cells.length;
}

function parseTableRowCells(
  text: string,
  rowFrom: number,
  rowContentEnd: number
): TableCellNode[] {
  const pipes: number[] = [];
  for (let pos = rowFrom; pos < rowContentEnd; pos += 1) {
    if (text[pos] === "|" && !isEscaped(text, pos)) {
      pipes.push(pos);
    }
  }
  if (pipes.length === 0) return [];

  // Trim outer inline whitespace on row to see if leading/trailing pipes are outer borders
  let firstNonWs = rowFrom;
  while (firstNonWs < rowContentEnd && isInlineWhitespace(text[firstNonWs])) firstNonWs += 1;
  let lastNonWs = rowContentEnd - 1;
  while (lastNonWs >= firstNonWs && isInlineWhitespace(text[lastNonWs])) lastNonWs -= 1;

  const hasLeadingPipe = pipes[0] === firstNonWs;
  const hasTrailingPipe = pipes[pipes.length - 1] === lastNonWs;

  const boundaries: Array<{ leftPipe: number | null; rightPipe: number | null; rawFrom: number; rawTo: number }> = [];

  if (!hasLeadingPipe) {
    boundaries.push({
      leftPipe: null,
      rightPipe: pipes[0],
      rawFrom: firstNonWs,
      rawTo: pipes[0]
    });
  }

  for (let i = 0; i + 1 < pipes.length; i += 1) {
    boundaries.push({
      leftPipe: pipes[i],
      rightPipe: pipes[i + 1],
      rawFrom: pipes[i] + 1,
      rawTo: pipes[i + 1]
    });
  }

  if (!hasTrailingPipe) {
    const lastPipe = pipes[pipes.length - 1];
    boundaries.push({
      leftPipe: lastPipe,
      rightPipe: null,
      rawFrom: lastPipe + 1,
      rawTo: lastNonWs + 1
    });
  }

  const cells: TableCellNode[] = [];
  for (const b of boundaries) {
    let contentFrom = b.rawFrom;
    let contentTo = b.rawTo;
    while (contentFrom < contentTo && isInlineWhitespace(text[contentFrom])) contentFrom += 1;
    while (contentTo > contentFrom && isInlineWhitespace(text[contentTo - 1])) contentTo -= 1;
    const contentRange = contentFrom < contentTo ? { from: contentFrom, to: contentTo } : null;
    const withPipesRange: TextRange = {
      from: b.leftPipe !== null ? b.leftPipe : b.rawFrom,
      to: b.rightPipe !== null ? b.rightPipe + 1 : b.rawTo
    };
    cells.push({ contentRange, withPipesRange });
  }
  return cells;
}

function parseTableStructure(context: DocumentContext): TableStructure {
  const { text, lines, fences, frontmatter } = context;
  const tables: TableBlockNode[] = [];
  const lineToRow: Array<TableRowNode | null> = new Array<TableRowNode | null>(lines.length).fill(null);

  if (!text.includes("|")) {
    return { tables, lineToRow };
  }

  for (let lineIndex = 0; lineIndex + 1 < lines.length; lineIndex += 1) {
    if (
      isLineInsideFence(fences, lineIndex) ||
      isLineInsideFrontmatter(frontmatter, lineIndex) ||
      isLineInsideFence(fences, lineIndex + 1) ||
      isLineInsideFrontmatter(frontmatter, lineIndex + 1)
    ) {
      continue;
    }

    const headerQuote = parseBlockquoteLinePrefix(lines[lineIndex].text);
    if (isBlankLine(headerQuote.innerText) || getLeadingIndentWidth(headerQuote.innerText) > 3) {
      continue;
    }
    if (
      ATX_HEADING_LINE.test(headerQuote.innerText) ||
      THEMATIC_BREAK_LINE.test(headerQuote.innerText) ||
      getListInfo(headerQuote.innerText) !== null ||
      (headerQuote.quoteDepth > 0 && CALLOUT_HEADER.test(headerQuote.innerText.trimEnd()))
    ) {
      continue;
    }

    const headerCols = countTableHeaderCells(headerQuote.innerText);
    if (headerCols === 0) continue;

    const delimQuote = parseBlockquoteLinePrefix(lines[lineIndex + 1].text);
    if (
      delimQuote.quoteDepth !== headerQuote.quoteDepth ||
      getLeadingIndentWidth(delimQuote.innerText) > 3
    ) {
      continue;
    }
    if (getTableDelimiterColumns(delimQuote.innerText) !== headerCols) continue;

    const tableIndex = tables.length;
    const startLine = lineIndex;
    let endLine = lineIndex + 1;

    const addRow = (rowLineIndex: number, prefixLength: number): void => {
      const line = lines[rowLineIndex];
      const rowFrom = line.start + prefixLength;
      const rowContentEnd = getLineContentEnd(line);
      const cells = parseTableRowCells(text, rowFrom, rowContentEnd);
      lineToRow[rowLineIndex] = {
        tableIndex,
        lineIndex: rowLineIndex,
        quoteDepth: headerQuote.quoteDepth,
        prefixLength,
        cells
      };
    };

    addRow(lineIndex, headerQuote.prefixLength);
    addRow(lineIndex + 1, delimQuote.prefixLength);

    let cursor = lineIndex + 2;
    while (cursor < lines.length) {
      if (isLineInsideFence(fences, cursor) || isLineInsideFrontmatter(frontmatter, cursor)) {
        break;
      }
      const rowQuote = parseBlockquoteLinePrefix(lines[cursor].text);
      if (
        rowQuote.quoteDepth !== headerQuote.quoteDepth ||
        isBlankLine(rowQuote.innerText) ||
        ATX_HEADING_LINE.test(rowQuote.innerText) ||
        THEMATIC_BREAK_LINE.test(rowQuote.innerText) ||
        getListInfo(rowQuote.innerText) !== null ||
        !hasUnescapedPipe(rowQuote.innerText)
      ) {
        break;
      }
      addRow(cursor, rowQuote.prefixLength);
      endLine = cursor;
      cursor += 1;
    }

    tables.push({
      index: tableIndex,
      startLine,
      endLine,
      quoteDepth: headerQuote.quoteDepth
    });
    lineIndex = endLine;
  }

  return { tables, lineToRow };
}

export function getDocumentTableStructure(context: DocumentContext): TableStructure {
  if (!context.tableStructure) {
    context.tableStructure = parseTableStructure(context);
  }
  return context.tableStructure;
}

export function findContainingTableCell(
  row: TableRowNode,
  range: TextRange
): TableCellNode | null {
  // Prefer a cell whose trimmed contentRange contains `range`, then fall back to withPipesRange
  for (const cell of row.cells) {
    if (cell.contentRange && rangeContains(cell.contentRange, range)) {
      return cell;
    }
  }
  for (const cell of row.cells) {
    if (rangeContains(cell.withPipesRange, range)) {
      return cell;
    }
  }
  return null;
}

export function getTableExpansionRanges(
  context: DocumentContext,
  structure: TableStructure,
  range: TextRange
): { cell: TableCellNode | null; ranges: TextRange[]; table: TableBlockNode } | null {
  const { text, lines } = context;
  const lineIndex = lineNumberAt(text, clamp(range.from, 0, text.length), lines);
  const row = structure.lineToRow[lineIndex];
  if (!row) return null;

  const table = structure.tables[row.tableIndex];
  const line = lines[lineIndex];
  const cell = findContainingTableCell(row, range);
  const ranges: TextRange[] = [];

  if (cell) {
    if (cell.contentRange && rangeContains(cell.contentRange, range)) {
      ranges.push(cell.contentRange);
    }
    if (rangeContains(cell.withPipesRange, range)) {
      ranges.push(cell.withPipesRange);
    }
  }

  const lineContentEnd = getLineContentEnd(line);
  if (row.quoteDepth > 0) {
    const rowContentRange: TextRange = { from: line.start + row.prefixLength, to: lineContentEnd };
    if (rangeContains(rowContentRange, range)) {
      ranges.push(rowContentRange);
    }
  }
  const singleCellCoversFullRow =
    cell !== null &&
    cell.withPipesRange.from === line.start &&
    cell.withPipesRange.to === lineContentEnd;
  const fullRowRange: TextRange = {
    from: line.start,
    to: singleCellCoversFullRow ? lineContentEnd : line.end
  };
  if (rangeContains(fullRowRange, range)) {
    ranges.push(fullRowRange);
  }

  const tableRange: TextRange = {
    from: lines[table.startLine].start,
    to: lines[table.endLine].end
  };
  if (rangeContains(tableRange, range)) {
    ranges.push(tableRange);
  }

  return { cell, ranges, table };
}
