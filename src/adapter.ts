import type { EditorSelectionAdapter } from "./history";
import {
  getLines,
  offsetToPositionFromLines,
  positionToOffsetFromLines,
  type LineInfo,
  type SelectionState,
  type TextPosition
} from "./selection";

export interface EditorAdapterTarget {
  getValue(): string;
  getCursor(side?: "from" | "to" | "head" | "anchor"): TextPosition;
  listSelections?(): Array<{ anchor: TextPosition; head: TextPosition }>;
  setSelection(anchor: TextPosition, head?: TextPosition): void;
  setSelections?(ranges: Array<{ anchor: TextPosition; head?: TextPosition }>): void;
  posToOffset?(pos: TextPosition): number;
  offsetToPos?(offset: number): TextPosition;
}

export function createEditorAdapter(editor: EditorAdapterTarget): EditorSelectionAdapter {
  return {
    getText: () => editor.getValue(),
    getSelections: () => {
      let cachedLines: LineInfo[] | null = null;
      const posToOffset = (pos: TextPosition): number => {
        if (typeof editor.posToOffset === "function") {
          return editor.posToOffset(pos);
        }
        if (cachedLines === null) {
          cachedLines = getLines(editor.getValue());
        }
        return positionToOffsetFromLines(cachedLines, pos);
      };

      const raw = typeof editor.listSelections === "function" ? editor.listSelections() : [];
      if (raw.length > 0) {
        return raw.map((selection) => ({
          anchor: posToOffset(selection.anchor),
          head: posToOffset(selection.head)
        }));
      }
      return [
        {
          anchor: posToOffset(editor.getCursor("anchor")),
          head: posToOffset(editor.getCursor("head"))
        }
      ];
    },
    setSelections: (selections: SelectionState[]) => {
      if (selections.length === 0) return;

      let cachedFallback: { lines: LineInfo[]; textLength: number } | null = null;
      const offsetToPos = (offset: number): TextPosition => {
        if (typeof editor.offsetToPos === "function") {
          return editor.offsetToPos(offset);
        }
        if (cachedFallback === null) {
          const text = editor.getValue();
          cachedFallback = { lines: getLines(text), textLength: text.length };
        }
        return offsetToPositionFromLines(cachedFallback.lines, cachedFallback.textLength, offset);
      };

      if (selections.length === 1 || typeof editor.setSelections !== "function") {
        const primary = selections[0];
        editor.setSelection(offsetToPos(primary.anchor), offsetToPos(primary.head));
        return;
      }
      editor.setSelections(
        selections.map((selection) => ({
          anchor: offsetToPos(selection.anchor),
          head: offsetToPos(selection.head)
        }))
      );
    }
  };
}
