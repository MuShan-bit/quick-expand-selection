import assert from "node:assert/strict";
import test from "node:test";
import { createEditorAdapter, type EditorAdapterTarget } from "../src/adapter";
import { expandWithHistory, shrinkWithHistory, type EditorHistory } from "../src/history";
import {
  getDefaultSelectionRules,
  getSelectionRange,
  offsetToPosition,
  positionToOffset,
  type SelectionState,
  type TextPosition
} from "../src/selection";

const allRules = getDefaultSelectionRules();

interface MockObsidianEditor extends EditorAdapterTarget {
  text: string;
  selections: Array<{ anchor: TextPosition; head: TextPosition }>;
  getValueCount: number;
  resetCounts(): void;
}

function createMockObsidianEditor(
  text: string,
  initialOffsets: SelectionState[],
  options?: {
    hasNativePosToOffset?: boolean;
    hasNativeOffsetToPos?: boolean;
    hasListSelections?: boolean;
    hasSetSelections?: boolean;
  }
): MockObsidianEditor {
  const hasNativePosToOffset = options?.hasNativePosToOffset ?? true;
  const hasNativeOffsetToPos = options?.hasNativeOffsetToPos ?? true;
  const hasListSelections = options?.hasListSelections ?? true;
  const hasSetSelections = options?.hasSetSelections ?? true;

  const editor: MockObsidianEditor = {
    text,
    selections: initialOffsets.map((sel) => ({
      anchor: offsetToPosition(text, sel.anchor),
      head: offsetToPosition(text, sel.head)
    })),
    getValueCount: 0,
    resetCounts() {
      editor.getValueCount = 0;
    },
    getValue() {
      editor.getValueCount += 1;
      return editor.text;
    },
    getCursor(side?: "from" | "to" | "head" | "anchor") {
      const primary = editor.selections[0] ?? { anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 0 } };
      if (side === "anchor") return { ...primary.anchor };
      return { ...primary.head };
    },
    setSelection(anchor: TextPosition, head?: TextPosition) {
      editor.selections = [{ anchor: { ...anchor }, head: { ...(head ?? anchor) } }];
    }
  };

  if (hasListSelections) {
    editor.listSelections = () =>
      editor.selections.map((sel) => ({
        anchor: { ...sel.anchor },
        head: { ...sel.head }
      }));
  }

  if (hasSetSelections) {
    editor.setSelections = (ranges) => {
      editor.selections = ranges.map((sel) => ({
        anchor: { ...sel.anchor },
        head: { ...(sel.head ?? sel.anchor) }
      }));
    };
  }

  if (hasNativePosToOffset) {
    editor.posToOffset = (pos) => positionToOffset(editor.text, pos);
  }

  if (hasNativeOffsetToPos) {
    editor.offsetToPos = (offset) => offsetToPosition(editor.text, offset);
  }

  return editor;
}

function getSelectedSlices(editor: MockObsidianEditor): string[] {
  return editor.selections.map((sel) => {
    const anchor = positionToOffset(editor.text, sel.anchor);
    const head = positionToOffset(editor.text, sel.head);
    const range = getSelectionRange({ anchor, head });
    return editor.text.slice(range.from, range.to);
  });
}

test("native editor adapter calls getValue exactly once per expand and shrink", () => {
  const text = "# Heading\n\nfirst (alpha) line\n\nsecond (beta) line";
  const alphaOffset = text.indexOf("alpha");
  const betaOffset = text.indexOf("beta");
  const editor = createMockObsidianEditor(text, [
    { anchor: alphaOffset, head: alphaOffset },
    { anchor: betaOffset, head: betaOffset }
  ]);
  const adapter = createEditorAdapter(editor);

  // Direct getSelections / setSelections must not touch editor.getValue() when native converters exist
  const initialSelections = adapter.getSelections();
  assert.equal(editor.getValueCount, 0);
  adapter.setSelections(initialSelections);
  assert.equal(editor.getValueCount, 0);

  let history: EditorHistory | undefined;

  // Each expandWithHistory should call editor.getValue() exactly once
  for (let step = 1; step <= 4; step += 1) {
    editor.resetCounts();
    history = expandWithHistory(history, adapter, allRules);
    assert.equal(editor.getValueCount, 1, `expand step ${step} should read editor.getValue() once`);
  }

  // Each shrinkWithHistory should also call editor.getValue() exactly once
  for (let step = 1; step <= 4; step += 1) {
    editor.resetCounts();
    history = shrinkWithHistory(history, adapter);
    assert.equal(editor.getValueCount, 1, `shrink step ${step} should read editor.getValue() once`);
  }

  assert.deepEqual(getSelectedSlices(editor), ["", ""]);
});

test("fallback adapter lazily calls getValue at most once per method and handles multi-cursor", () => {
  const text = "alpha line\n\nbeta line\n\ngamma line";
  const offsets: SelectionState[] = [
    { anchor: text.indexOf("alpha"), head: text.indexOf("alpha") + 5 },
    { anchor: text.indexOf("beta"), head: text.indexOf("beta") + 4 },
    { anchor: text.indexOf("gamma"), head: text.indexOf("gamma") + 5 }
  ];
  const editor = createMockObsidianEditor(text, offsets, {
    hasNativePosToOffset: false,
    hasNativeOffsetToPos: false
  });
  const adapter = createEditorAdapter(editor);

  // Empty setSelections must not call getValue even on fallback path
  adapter.setSelections([]);
  assert.equal(editor.getValueCount, 0);

  // Multi-cursor getSelections reads getValue at most once
  const readSelections = adapter.getSelections();
  assert.equal(editor.getValueCount, 1);
  assert.deepEqual(readSelections, offsets);

  // Multi-cursor setSelections reads getValue at most once
  editor.resetCounts();
  const updated: SelectionState[] = [
    { anchor: 0, head: 10 },
    { anchor: 12, head: 21 },
    { anchor: 23, head: 33 }
  ];
  adapter.setSelections(updated);
  assert.equal(editor.getValueCount, 1);
  assert.deepEqual(getSelectedSlices(editor), ["alpha line", "beta line", "gamma line"]);

  // Reusing the same adapter after document text changes reflects new text (no stale cache)
  editor.text = "one\ntwo\nthree";
  editor.selections = [{ anchor: { line: 2, ch: 0 }, head: { line: 2, ch: 5 } }];
  editor.resetCounts();
  assert.deepEqual(adapter.getSelections(), [{ anchor: 8, head: 13 }]);
  assert.equal(editor.getValueCount, 1);
});

test("fallback adapter handles partial native APIs and getCursor fallback lazily", () => {
  const text = "hello world\nsecond line";
  const start = text.indexOf("world");

  // Case 1: has native posToOffset, missing offsetToPos, missing listSelections & setSelections
  const editor1 = createMockObsidianEditor(text, [{ anchor: start, head: start + 5 }], {
    hasNativePosToOffset: true,
    hasNativeOffsetToPos: false,
    hasListSelections: false,
    hasSetSelections: false
  });
  const adapter1 = createEditorAdapter(editor1);
  assert.deepEqual(adapter1.getSelections(), [{ anchor: start, head: start + 5 }]);
  assert.equal(editor1.getValueCount, 0);

  adapter1.setSelections([{ anchor: 0, head: 11 }]);
  assert.equal(editor1.getValueCount, 1);
  assert.deepEqual(getSelectedSlices(editor1), ["hello world"]);

  // Case 2: missing posToOffset, has native offsetToPos, missing listSelections
  const editor2 = createMockObsidianEditor(text, [{ anchor: start, head: start + 5 }], {
    hasNativePosToOffset: false,
    hasNativeOffsetToPos: true,
    hasListSelections: false
  });
  const adapter2 = createEditorAdapter(editor2);
  assert.deepEqual(adapter2.getSelections(), [{ anchor: start, head: start + 5 }]);
  assert.equal(editor2.getValueCount, 1);

  editor2.resetCounts();
  adapter2.setSelections([{ anchor: 12, head: 23 }]);
  assert.equal(editor2.getValueCount, 0);
  assert.deepEqual(getSelectedSlices(editor2), ["second line"]);
});
