import assert from "node:assert/strict";
import test from "node:test";
import {
  expandWithHistory,
  shrinkWithHistory,
  type EditorHistory,
  type EditorSelectionAdapter
} from "../src/history";
import { getDefaultSelectionRules, getSelectionRange, type SelectionState } from "../src/selection";

const allRules = getDefaultSelectionRules();

function createMockEditor(
  text: string,
  initial: SelectionState[],
  options?: {
    clampSelection?: (selections: SelectionState[]) => SelectionState[];
  }
): EditorSelectionAdapter & { current: SelectionState[]; text: string } {
  const state = {
    text,
    current: initial,
    getText() {
      return state.text;
    },
    getSelections() {
      return state.current.map((selection) => ({ ...selection }));
    },
    setSelections(selections: SelectionState[]) {
      const next = options?.clampSelection ? options.clampSelection(selections) : selections;
      // Mimic CodeMirror merging identical/overlapping selections
      const merged: SelectionState[] = [];
      for (const item of next) {
        const range = getSelectionRange(item);
        const duplicate = merged.some((existing) => {
          const existingRange = getSelectionRange(existing);
          return existingRange.from === range.from && existingRange.to === range.to;
        });
        if (!duplicate) merged.push({ ...item });
      }
      state.current = merged;
    }
  };
  return state;
}

function selectedTexts(editor: { text: string; current: SelectionState[] }): string[] {
  return editor.current.map((selection) => {
    const range = getSelectionRange(selection);
    return editor.text.slice(range.from, range.to);
  });
}

test("shrinks step-by-step back from full-document selection to original cursor", () => {
  const text = "# Title\n\nhello (world)\n\n# Next";
  const cursor = text.indexOf("world");
  const editor = createMockEditor(text, [{ anchor: cursor, head: cursor }]);
  let history: EditorHistory | undefined;

  const forward: string[] = [];
  for (let index = 0; index < 10; index += 1) {
    history = expandWithHistory(history, editor, allRules);
    const value = selectedTexts(editor)[0];
    if (forward.at(-1) === value) break;
    forward.push(value);
  }
  assert.equal(forward.at(-1), text);

  // Pressing expand one extra time at full document must not corrupt history
  history = expandWithHistory(history, editor, allRules);
  assert.equal(selectedTexts(editor)[0], text);

  const backward: string[] = [];
  for (let index = 0; index < forward.length; index += 1) {
    history = shrinkWithHistory(history, editor);
    backward.push(selectedTexts(editor)[0]);
  }
  assert.deepEqual(backward, [...forward.slice(0, -1).reverse(), ""]);
});

test("preserves shrink history when editor clamps full-document selection past frontmatter", () => {
  const text = "---\ntitle: Demo\n---\n\nhello world";
  const bodyStart = text.indexOf("\nhello world");
  const cursor = text.indexOf("hello");
  const editor = createMockEditor(text, [{ anchor: cursor, head: cursor }], {
    clampSelection: (selections) =>
      selections.map((selection) => ({
        anchor: Math.max(bodyStart, selection.anchor),
        head: Math.max(bodyStart, selection.head)
      }))
  });

  let history: EditorHistory | undefined;
  history = expandWithHistory(history, editor, allRules); // hello
  history = expandWithHistory(history, editor, allRules); // "hello "
  history = expandWithHistory(history, editor, allRules); // "hello world"
  history = expandWithHistory(history, editor, allRules); // body "\nhello world"
  // Expanding again tries full doc 0..text.length, which editor clamps back to bodyStart..text.length
  history = expandWithHistory(history, editor, allRules);
  assert.equal(selectedTexts(editor)[0], "\nhello world");

  history = shrinkWithHistory(history, editor);
  assert.equal(selectedTexts(editor)[0], "hello world");
  history = shrinkWithHistory(history, editor);
  assert.equal(selectedTexts(editor)[0], "hello ");
  history = shrinkWithHistory(history, editor);
  assert.equal(selectedTexts(editor)[0], "hello");
});

test("preserves shrink history if editor asynchronously clamps full-doc selection after expand", () => {
  const text = "---\ntitle: Demo\n---\n\nhello world";
  const bodyStart = text.indexOf("\nhello world");
  const cursor = text.indexOf("hello");
  const editor = createMockEditor(text, [{ anchor: cursor, head: cursor }]);

  let history: EditorHistory | undefined;
  history = expandWithHistory(history, editor, allRules); // hello
  history = expandWithHistory(history, editor, allRules); // "hello "
  history = expandWithHistory(history, editor, allRules); // "hello world"
  history = expandWithHistory(history, editor, allRules); // body
  history = expandWithHistory(history, editor, allRules); // full doc 0..text.length
  assert.equal(selectedTexts(editor)[0], text);

  // Simulate async Live Preview clamping after render tick
  editor.current = [{ anchor: bodyStart, head: text.length }];

  history = shrinkWithHistory(history, editor);
  assert.equal(selectedTexts(editor)[0], "hello world");
});

test("supports multi-cursor expand, merge at full document, and full restore on shrink", () => {
  const text = "first apple line\n\nsecond banana line";
  const applePos = text.indexOf("apple");
  const bananaPos = text.indexOf("banana");
  const editor = createMockEditor(text, [
    { anchor: applePos, head: applePos },
    { anchor: bananaPos, head: bananaPos }
  ]);

  let history: EditorHistory | undefined;
  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), ["apple", "banana"]);

  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), [" apple ", " banana "]);

  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), ["first apple line", "second banana line"]);

  // Next step merges both cursors into a single full-document selection
  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), [text]);

  // Shrinking must restore BOTH cursors independently
  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), ["first apple line", "second banana line"]);

  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), [" apple ", " banana "]);

  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), ["apple", "banana"]);
});

test("shrinkWithHistory collapses a manual selection to its head when no history exists", () => {
  const text = "hello world";
  const editor = createMockEditor(text, [{ anchor: 2, head: 8 }]);
  const history = shrinkWithHistory(undefined, editor);
  assert.deepEqual(editor.current, [{ anchor: 8, head: 8 }]);
  assert.deepEqual(history.snapshots, [[{ anchor: 8, head: 8 }]]);

  // Backward selection collapses to head as well
  const backwardEditor = createMockEditor(text, [{ anchor: 8, head: 2 }]);
  shrinkWithHistory(undefined, backwardEditor);
  assert.deepEqual(backwardEditor.current, [{ anchor: 2, head: 2 }]);
});

test("supports multi-cursor expand and shrink across links, embeds, Obsidian comments, and nested tags", () => {
  const text = "See [docs](url) and ![[Note|Alias]] with %%secret note%% under #proj/sub/tag.";
  const cursors = [
    text.indexOf("docs"),
    text.indexOf("Note"),
    text.indexOf("secret"),
    text.indexOf("sub")
  ].map((pos) => ({ anchor: pos, head: pos }));
  const editor = createMockEditor(text, cursors);

  let history: EditorHistory | undefined;
  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), ["docs", "Note", "secret", "sub"]);

  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), ["[docs]", "Note|Alias", "secret note", "#proj/sub/tag"]);

  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), [
    "[docs](url)",
    "[[Note|Alias]]",
    "%%secret note%%",
    " #proj/sub/tag."
  ]);

  // Shrink restores every cursor step cleanly
  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), ["[docs]", "Note|Alias", "secret note", "#proj/sub/tag"]);

  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), ["docs", "Note", "secret", "sub"]);
});

test("supports multi-cursor expand and shrink across frontmatter, callout, and table", () => {
  const text = [
    "---",
    "title: Demo Note",
    "---",
    "",
    "> [!note] Callout",
    "> Quoted body",
    "",
    "| Col A | Col B |",
    "| --- | --- |",
    "| cell one | cell two |"
  ].join("\n");

  const cursors = [
    text.indexOf("Demo"),
    text.indexOf("Quoted"),
    text.indexOf("one")
  ].map((pos) => ({ anchor: pos, head: pos }));
  const editor = createMockEditor(text, cursors);

  let history: EditorHistory | undefined;
  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), ["Demo", "Quoted", "one"]);

  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), ["Demo Note", "Quoted body", "cell one"]);

  history = expandWithHistory(history, editor, allRules);
  assert.deepEqual(selectedTexts(editor), ["title: Demo Note", "> Quoted body", "| cell one |"]);

  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), ["Demo Note", "Quoted body", "cell one"]);

  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), ["Demo", "Quoted", "one"]);
});

test("supports multi-cursor expand and shrink with subword and sentence rules enabled", () => {
  const text = "Use getUserName here. Check quick_expand_selection too.";
  const rules = { ...allRules, subword: true, sentence: true };
  const cursors = [
    text.indexOf("User"),
    text.indexOf("expand")
  ].map((pos) => ({ anchor: pos, head: pos }));
  const editor = createMockEditor(text, cursors);

  let history: EditorHistory | undefined;
  history = expandWithHistory(history, editor, rules);
  assert.deepEqual(selectedTexts(editor), ["User", "expand"]);

  history = expandWithHistory(history, editor, rules);
  assert.deepEqual(selectedTexts(editor), ["getUserName", "quick_expand_selection"]);

  history = expandWithHistory(history, editor, rules);
  assert.deepEqual(selectedTexts(editor), [" getUserName ", " quick_expand_selection "]);

  history = expandWithHistory(history, editor, rules);
  assert.deepEqual(selectedTexts(editor), ["Use getUserName here.", "Check quick_expand_selection too."]);

  history = expandWithHistory(history, editor, rules);
  assert.deepEqual(selectedTexts(editor), [text]);

  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), ["Use getUserName here.", "Check quick_expand_selection too."]);

  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), [" getUserName ", " quick_expand_selection "]);

  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), ["getUserName", "quick_expand_selection"]);

  history = shrinkWithHistory(history, editor);
  assert.deepEqual(selectedTexts(editor), ["User", "expand"]);
});

test("shrinkWithHistory uses structured shrink fallback when enabled and preserves direction across multi-cursor", () => {
  const text = "See **bold** and (foo bar) today";
  const boldStart = text.indexOf("**bold**");
  const boldEnd = boldStart + "**bold**".length;
  const parenStart = text.indexOf("(foo bar)");
  const parenEnd = parenStart + "(foo bar)".length;

  // Forward first cursor, backward second cursor, NO expansion history
  const editor = createMockEditor(text, [
    { anchor: boldStart, head: boldEnd },
    { anchor: parenEnd, head: parenStart }
  ]);

  const opts = { structuredShrink: true };
  let history = shrinkWithHistory(undefined, editor, allRules, opts);
  assert.deepEqual(selectedTexts(editor), ["bold", "foo bar"]);
  // Direction preserved: first forward, second backward
  assert.ok(editor.current[0].anchor < editor.current[0].head);
  assert.ok(editor.current[1].anchor > editor.current[1].head);

  // Next shrink collapses "bold" to its head and peels "foo bar" -> "foo"
  history = shrinkWithHistory(history, editor, allRules, opts);
  assert.deepEqual(selectedTexts(editor), ["", "foo"]);
  assert.equal(editor.current[0].anchor, editor.current[0].head);
  assert.ok(editor.current[1].anchor > editor.current[1].head);

  // Final shrink collapses second cursor to its head too
  history = shrinkWithHistory(history, editor, allRules, opts);
  assert.deepEqual(selectedTexts(editor), ["", ""]);
  assert.equal(editor.current[1].anchor, editor.current[1].head);

  // Default (structuredShrink: false) still collapses immediately to head
  const defaultEditor = createMockEditor(text, [{ anchor: boldStart, head: boldEnd }]);
  shrinkWithHistory(undefined, defaultEditor, allRules);
  assert.deepEqual(defaultEditor.current, [{ anchor: boldEnd, head: boldEnd }]);
});
