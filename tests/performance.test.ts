import assert from "node:assert/strict";
import test from "node:test";
import { performance } from "node:perf_hooks";
import { createEditorAdapter } from "../src/adapter";
import { expandWithHistory, shrinkWithHistory, type EditorHistory } from "../src/history";
import {
  createDocumentContext,
  expandSelection,
  getDefaultSelectionRules,
  getDocumentBodyRange,
  getSelectionRange,
  offsetToPosition,
  positionToOffset,
  type SelectionState,
  type TextPosition
} from "../src/selection";

const allRules = getDefaultSelectionRules();

function buildLargeMarkdownDocument(sectionCount: number): {
  text: string;
  sampleOffsets: number[];
} {
  const parts: string[] = [
    "---\ntitle: Large Performance Benchmark Document\ntags: [perf, benchmark]\n---\n\n"
  ];
  const sampleOffsets: number[] = [];
  let length = parts[0].length;

  const append = (chunk: string): number => {
    const start = length;
    parts.push(chunk);
    length += chunk.length;
    return start;
  };

  for (let index = 0; index < sectionCount; index += 1) {
    const h1Start = append(`# Section ${index}\n\n`);
    const proseStart = append(
      `Paragraph ${index} with **bold_word_${index}** and \`inline_code(${index})\` plus (nested [items_${index}]) and $x_${index} + y_${index}$.\n`
    );
    append(
      `Second line of paragraph ${index} with ordinary prose, Chinese 性能测试_${index}, and emoji 😀.\n\n`
    );

    const subStart = append(`## Subsection ${index}\n\n`);
    const listStart = append(
      `- First item (${index}) with *italic_${index}*\n  - Nested child item_${index}\n- Second item_${index}\n\n`
    );

    const codeStart = append(
      `\`\`\`ts\nfunction compute_${index}(value: number) {\n  // comment with unmatched ( and $math$\n  return (value + ${index});\n}\n\`\`\`\n\n`
    );

    const latexStart = append(
      `$$\n\\begin{aligned}\na_${index} &= b_${index} + c_${index} \\\\\nd_${index} &= e_${index}\n\\end{aligned}\n$$\n\n`
    );

    if (index % 3 === 0) {
      sampleOffsets.push(proseStart + `Paragraph ${index} with **`.length + 2);
      sampleOffsets.push(codeStart + `\`\`\`ts\nfunction compute_${index}(`.length + 1);
      sampleOffsets.push(latexStart + `$$\n\\begin{aligned}\na_${index} &= `.length + 1);
      sampleOffsets.push(listStart + `- First item (`.length + 1);
      sampleOffsets.push(h1Start + 3);
      sampleOffsets.push(subStart + 5);
    }
  }

  return { text: parts.join(""), sampleOffsets };
}

test("DocumentContext lazily computes and caches latexRanges, inlineCodeSpans, and headings", () => {
  const text = [
    "# Title",
    "",
    "Some `code` and $a + b$ math.",
    "",
    "```ts",
    "const x = (1 + 2);",
    "```",
    "",
    "## Sub",
    "More $c + d$ math."
  ].join("\n");

  const context = createDocumentContext(text);
  assert.equal(context.latexRanges, undefined);
  assert.equal(context.inlineCodeSpans, undefined);
  assert.equal(context.headings, undefined);

  // Expanding with latex & heading rules disabled must keep those caches uncomputed
  const wordPos = text.indexOf("Some");
  expandSelection(
    text,
    { anchor: wordPos, head: wordPos },
    { ...allRules, latex: false, heading: false },
    context
  );
  assert.equal(context.latexRanges, undefined);
  assert.equal(context.inlineCodeSpans, undefined);
  assert.equal(context.headings, undefined);

  // Expanding inside a code block does not need LaTeX ranges even when rules.latex is true
  const codePos = text.indexOf("1 + 2");
  expandSelection(text, { anchor: codePos, head: codePos }, allRules, context);
  assert.equal(context.latexRanges, undefined);
  assert.equal(context.inlineCodeSpans, undefined);
  assert.ok(Array.isArray(context.headings));
  const cachedHeadings = context.headings;

  // Expanding in prose with rules.latex=true populates latexRanges & inlineCodeSpans once
  const mathPos1 = text.indexOf("a + b");
  const mathRange1 = expandSelection(text, { anchor: mathPos1, head: mathPos1 }, allRules, context);
  assert.equal(text.slice(mathRange1.from, mathRange1.to), "a");
  assert.ok(Array.isArray(context.latexRanges));
  assert.ok(Array.isArray(context.inlineCodeSpans));
  const cachedLatex = context.latexRanges;
  const cachedInlineCode = context.inlineCodeSpans;

  // Subsequent cursor shares exact same cached arrays without recomputation
  const mathPos2 = text.indexOf("c + d");
  const mathRange2 = expandSelection(
    text,
    { anchor: mathPos2, head: mathPos2 + 5 },
    allRules,
    context
  );
  assert.equal(text.slice(mathRange2.from, mathRange2.to), "$c + d$");
  assert.equal(context.latexRanges, cachedLatex);
  assert.equal(context.inlineCodeSpans, cachedInlineCode);
  assert.equal(context.headings, cachedHeadings);

  // Mismatched DocumentContext safely falls back to current text
  const otherText = "hello (world)";
  const otherPos = otherText.indexOf("world");
  const otherExpanded = expandSelection(
    otherText,
    { anchor: otherPos, head: otherPos + 5 },
    allRules,
    context
  );
  assert.equal(otherText.slice(otherExpanded.from, otherExpanded.to), "(world)");
});

test("offsetToPosition and positionToOffset binary search matches every offset on edge-case texts", () => {
  const samples = [
    "",
    "single line",
    "\n",
    "\n\n\n",
    "a\n\nb\n",
    "first\r\nsecond\r\n\r\nlast",
    "line0\nline1\nline2\nline3\nline4"
  ];

  for (const text of samples) {
    let expectedLine = 0;
    let expectedCh = 0;
    for (let offset = 0; offset <= text.length; offset += 1) {
      const pos = offsetToPosition(text, offset);
      assert.deepEqual(
        pos,
        { line: expectedLine, ch: expectedCh },
        `offsetToPosition mismatch at offset ${offset} for ${JSON.stringify(text)}`
      );
      assert.equal(
        positionToOffset(text, pos),
        offset,
        `positionToOffset roundtrip mismatch at offset ${offset}`
      );
      if (offset < text.length) {
        if (text[offset] === "\n") {
          expectedLine += 1;
          expectedCh = 0;
        } else {
          expectedCh += 1;
        }
      }
    }
  }

  // Out-of-bounds clamping
  assert.deepEqual(offsetToPosition("ab\ncd", -5), { line: 0, ch: 0 });
  assert.deepEqual(offsetToPosition("ab\ncd", 999), { line: 1, ch: 2 });
  assert.equal(positionToOffset("ab\ncd", { line: -1, ch: -1 }), 0);
  assert.equal(positionToOffset("ab\ncd", { line: 99, ch: 99 }), 5);
});

test("getDocumentBodyRange handles frontmatter edge cases without full-document line scan", () => {
  assert.equal(getDocumentBodyRange(""), null);
  assert.equal(getDocumentBodyRange("plain text\n---\nnot frontmatter"), null);
  assert.equal(getDocumentBodyRange("----\ntitle: x\n---\nbody"), null);
  assert.equal(getDocumentBodyRange("---\ntitle: x\nunclosed"), null);
  assert.equal(getDocumentBodyRange("---\ntitle: x\n---"), null);
  assert.deepEqual(getDocumentBodyRange("---\ntitle: x\n---\n"), { from: 17, to: 17 });
  assert.deepEqual(getDocumentBodyRange("---   \ntitle: x\n...\nbody"), { from: 20, to: 24 });
  assert.deepEqual(getDocumentBodyRange("---\r\ntitle: x\r\n---\r\nbody"), { from: 20, to: 24 });
});

test("shared DocumentContext produces identical expansions to unshared calls on a large document", () => {
  const { text, sampleOffsets } = buildLargeMarkdownDocument(60);
  const sharedContext = createDocumentContext(text);
  const cursors = sampleOffsets.slice(0, 60);

  for (const offset of cursors) {
    let sharedRange: SelectionState = { anchor: offset, head: offset };
    let unsharedRange: SelectionState = { anchor: offset, head: offset };

    for (let step = 0; step < 6; step += 1) {
      const nextShared = expandSelection(text, sharedRange, allRules, sharedContext);
      const nextUnshared = expandSelection(text, unsharedRange, allRules);
      assert.deepEqual(
        nextShared,
        nextUnshared,
        `step ${step} mismatch at offset ${offset}`
      );
      sharedRange = { anchor: nextShared.from, head: nextShared.to };
      unsharedRange = { anchor: nextUnshared.from, head: nextUnshared.to };
    }
  }
});

test("large document + multi-cursor expand/shrink uses single getValue per command and stays fast", () => {
  // ~100KB+ Markdown document with 150 sections (150 fences, 300 headings, 300 LaTeX ranges)
  const { text, sampleOffsets } = buildLargeMarkdownDocument(150);
  assert.ok(text.length > 50_000, `expected large document (>50KB), got ${text.length} bytes`);

  const cursors = sampleOffsets.slice(0, 50);
  assert.equal(cursors.length, 50);

  // Build native-like mock Obsidian editor with O(log L) pos/offset conversion via shared context
  const editorContext = createDocumentContext(text);
  const lines = editorContext.lines;
  const fastOffsetToPos = (offset: number): TextPosition => {
    const safe = Math.min(Math.max(offset, 0), text.length);
    let low = 0;
    let high = lines.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (safe < lines[mid].start) high = mid - 1;
      else if (safe > lines[mid].end) low = mid + 1;
      else return { line: mid, ch: safe - lines[mid].start };
    }
    return { line: lines.length - 1, ch: 0 };
  };
  const fastPosToOffset = (pos: TextPosition): number => {
    const line = lines[Math.min(Math.max(pos.line, 0), lines.length - 1)];
    return line.start + Math.min(Math.max(pos.ch, 0), line.end - line.start);
  };

  let getValueCalls = 0;
  let selections = cursors.map((offset) => {
    const pos = fastOffsetToPos(offset);
    return { anchor: pos, head: pos };
  });

  const adapter = createEditorAdapter({
    getValue() {
      getValueCalls += 1;
      return text;
    },
    getCursor(side) {
      return side === "anchor" ? selections[0].anchor : selections[0].head;
    },
    listSelections() {
      return selections.map((sel) => ({ anchor: { ...sel.anchor }, head: { ...sel.head } }));
    },
    setSelection(anchor, head) {
      selections = [{ anchor: { ...anchor }, head: { ...(head ?? anchor) } }];
    },
    setSelections(ranges) {
      selections = ranges.map((sel) => ({
        anchor: { ...sel.anchor },
        head: { ...(sel.head ?? sel.anchor) }
      }));
    },
    posToOffset: fastPosToOffset,
    offsetToPos: fastOffsetToPos
  });

  let history: EditorHistory | undefined;
  const start = performance.now();

  const expandSteps = 5;
  for (let step = 0; step < expandSteps; step += 1) {
    history = expandWithHistory(history, adapter, allRules);
  }
  const contextAfterExpand = history?.context;
  assert.ok(contextAfterExpand, "history should retain DocumentContext for unchanged document");

  for (let step = 0; step < expandSteps; step += 1) {
    history = shrinkWithHistory(history, adapter);
  }
  const elapsedMs = performance.now() - start;

  // Exactly 1 editor.getValue() call per expand/shrink command (5 + 5 = 10)
  assert.equal(getValueCalls, expandSteps * 2);
  // DocumentContext must be reused across all steps on the unchanged document
  assert.equal(history?.context, contextAfterExpand);

  // All 50 cursors restored back to their original collapsed offsets
  const finalOffsets = selections.map((sel) => {
    const range = getSelectionRange({
      anchor: fastPosToOffset(sel.anchor),
      head: fastPosToOffset(sel.head)
    });
    return range;
  });
  assert.deepEqual(
    finalOffsets,
    cursors.map((offset) => ({ from: offset, to: offset }))
  );

  // Regression guard: should finish well under 500ms (typically ~10-40ms)
  assert.ok(
    elapsedMs < 500,
    `50-cursor expand/shrink x${expandSteps} on ${(text.length / 1024).toFixed(1)}KB doc took ${elapsedMs.toFixed(1)}ms`
  );
});

test("history rebuilds DocumentContext when document text changes", () => {
  let text = "hello (world)";
  let selections: SelectionState[] = [{ anchor: 7, head: 7 }];
  const adapter = {
    getText: () => text,
    getSelections: () => selections.map((s) => ({ ...s })),
    setSelections: (next: SelectionState[]) => {
      selections = next.map((s) => ({ ...s }));
    }
  };

  let history = expandWithHistory(undefined, adapter, allRules);
  const firstContext = history.context;
  assert.ok(firstContext);
  assert.equal(text.slice(selections[0].anchor, selections[0].head), "world");

  // Same text -> same context reused
  history = expandWithHistory(history, adapter, allRules);
  assert.equal(history.context, firstContext);
  assert.equal(text.slice(selections[0].anchor, selections[0].head), "(world)");

  // Mutated text -> fresh DocumentContext created
  text = "goodbye [planet]";
  selections = [{ anchor: 9, head: 9 }];
  history = expandWithHistory(history, adapter, allRules);
  assert.notEqual(history.context, firstContext);
  assert.equal(history.context?.text, text);
  assert.equal(text.slice(selections[0].anchor, selections[0].head), "planet");
});

test("windowed grapheme segmentation on long single lines matches full-line Intl.Segmenter across Unicode boundaries", () => {
  // Build a >10KB single line placing ZWJ emoji, combining diacritics, flag RI chains,
  // and >1500-char non-BMP words right across the 512-char and 4096-char window boundaries.
  const pad = "alpha beta gamma ".repeat(260); // ~4420 chars (> 4096)
  const zwj = "👨‍👩‍👧‍👦";
  const flagChain = "🇨🇳🇺🇳🇺🇸🇯🇵🇬🇧".repeat(40);
  const combiningWord = `cafe${"\u0301\u0308".repeat(20)}word`;
  const longNonBmpWord = "𠀀𠀁𝐀𝐁".repeat(400); // > 3200 code units spanning multiple window expansions
  const longSingleLine =
    `${pad} ${zwj} ${flagChain} ${combiningWord} ${longNonBmpWord} ${pad}\r\nsecond line`;

  const probes: Array<{ label: string; offset: number }> = [
    { label: "ZWJ middle", offset: longSingleLine.indexOf(zwj) + 3 },
    { label: "flag chain middle", offset: longSingleLine.indexOf(flagChain) + 18 },
    { label: "combining word", offset: longSingleLine.indexOf(combiningWord) + 12 },
    { label: "long non-BMP word", offset: longSingleLine.indexOf(longNonBmpWord) + 1500 },
    { label: "CRLF line end", offset: longSingleLine.indexOf("\r\n") }
  ];

  // Compare windowed context against a context pre-populated with full-line Intl.Segmenter graphemes
  type IntlSegmenterCtor = new (
    locales?: string | string[],
    options?: { granularity?: "grapheme" | "word" | "sentence" }
  ) => { segment(input: string): Iterable<{ segment: string; index: number }> };
  const SegmenterCtor = (Intl as unknown as { Segmenter: IntlSegmenterCtor }).Segmenter;
  const fullSegmenter = new SegmenterCtor(undefined, { granularity: "grapheme" });
  const line0End = longSingleLine.indexOf("\n") + 1;
  const fullGraphemes = [...fullSegmenter.segment(longSingleLine.slice(0, line0End))].map((item) => ({
    from: item.index,
    to: item.index + item.segment.length,
    segment: item.segment
  }));

  for (const probe of probes) {
    const windowedContext = createDocumentContext(longSingleLine);
    const fullContext = createDocumentContext(longSingleLine);
    fullContext.lineGraphemes.set(0, fullGraphemes);

    let winSel: SelectionState = { anchor: probe.offset, head: probe.offset };
    let fullSel: SelectionState = { anchor: probe.offset, head: probe.offset };

    for (let step = 0; step < 5; step += 1) {
      const winNext = expandSelection(longSingleLine, winSel, allRules, windowedContext);
      const fullNext = expandSelection(longSingleLine, fullSel, allRules, fullContext);
      assert.deepEqual(winNext, fullNext, `${probe.label} step ${step} mismatch`);
      winSel = { anchor: winNext.from, head: winNext.to };
      fullSel = { anchor: fullNext.from, head: fullNext.to };
    }
  }

  // Huge (>4096) all-word manual selection on a long line still expands outward accurately
  const hugeWord = "a".repeat(6000);
  const hugeWordLine = `prefix ${hugeWord} suffix`;
  const innerSliceFrom = hugeWordLine.indexOf(hugeWord) + 50;
  const innerSliceTo = innerSliceFrom + 5000;
  const expandedHugeWord = expandSelection(
    hugeWordLine,
    { anchor: innerSliceFrom, head: innerSliceTo },
    { ...allRules, whitespace: false, punctuation: false }
  );
  assert.equal(hugeWordLine.slice(expandedHugeWord.from, expandedHugeWord.to), hugeWord);

  // Huge (>4096) mixed-content manual selection bails out cleanly without misclassifying as a word run
  const hugeMixed = `${pad} target ${pad}`;
  const mixedExpanded = expandSelection(
    hugeMixed,
    { anchor: 100, head: 6000 },
    { ...allRules, pairs: false }
  );
  assert.ok(mixedExpanded.from <= 100 && mixedExpanded.to >= 6000);

  // Regression: >4096 non-BMP word run with leftWin === rightWin window aliasing must not stale toIndex
  const aliasEmojis = "😀".repeat(4000);
  const aliasA1 = "a".repeat(600);
  const aliasNonBmp = "𠀀".repeat(2200); // 4400 code units (>4096), no safe split points
  const aliasA2 = "a".repeat(100);
  const aliasText = `xy${aliasEmojis}!${aliasA1}${aliasNonBmp}${aliasA2}! end`;
  const aliasRunStart = aliasText.indexOf(aliasA1);
  const aliasExpectedEnd = aliasRunStart + aliasA1.length + aliasNonBmp.length + aliasA2.length;
  const aliasExpanded = expandSelection(
    aliasText,
    { anchor: aliasRunStart + 550, head: aliasRunStart + aliasA1.length + aliasNonBmp.length - 10 },
    allRules
  );
  assert.deepEqual(aliasExpanded, { from: aliasRunStart, to: aliasExpectedEnd });

  // CJK word segmentation & EOF cursor on a >4096-char single line without trailing newline
  const cjkLongLine = `${"测试性能优化文本".repeat(600)} 快速扩选功能测试🚀`;
  const cjkTargetOffset = cjkLongLine.indexOf("扩选");
  const cjkWinCtx = createDocumentContext(cjkLongLine);
  const cjkFullCtx = createDocumentContext(cjkLongLine);
  cjkFullCtx.lineGraphemes.set(
    0,
    [...fullSegmenter.segment(cjkLongLine)].map((item) => ({
      from: item.index,
      to: item.index + item.segment.length,
      segment: item.segment
    }))
  );
  for (const offset of [cjkTargetOffset, cjkLongLine.length]) {
    let wSel: SelectionState = { anchor: offset, head: offset };
    let fSel: SelectionState = { anchor: offset, head: offset };
    for (let step = 0; step < 4; step += 1) {
      const wNext = expandSelection(cjkLongLine, wSel, allRules, cjkWinCtx);
      const fNext = expandSelection(cjkLongLine, fSel, allRules, cjkFullCtx);
      assert.deepEqual(wNext, fNext, `CJK/EOF offset ${offset} step ${step} mismatch`);
      wSel = { anchor: wNext.from, head: wNext.to };
      fSel = { anchor: fNext.from, head: fNext.to };
    }
  }

  // Fallback parity when Intl.Segmenter is unavailable on a >4096-char line
  const intlObject = Intl as unknown as { Segmenter?: unknown };
  const originalSegmenter = intlObject.Segmenter;
  try {
    intlObject.Segmenter = undefined;
    const fallbackLine = `${"alpha beta ".repeat(500)}foo𝐀𝐁bar 🚀`;
    const mathPos = fallbackLine.indexOf("𝐀") + 1;
    const emojiPos = fallbackLine.indexOf("🚀") + 1;
    const mathExpanded = expandSelection(fallbackLine, { anchor: mathPos, head: mathPos }, allRules);
    assert.equal(fallbackLine.slice(mathExpanded.from, mathExpanded.to), "foo𝐀𝐁bar");
    const emojiExpanded = expandSelection(fallbackLine, { anchor: emojiPos, head: emojiPos }, allRules);
    assert.equal(fallbackLine.slice(emojiExpanded.from, emojiExpanded.to), "🚀");
  } finally {
    intlObject.Segmenter = originalSegmenter;
  }
});

test("windowed grapheme segmentation keeps 400KB single-line collapsed cursor expand fast", () => {
  // Build a ~400KB single-line minified JSON payload
  const entry = '{"id":12345,"name":"alpha_beta_gamma","tags":["one","two","three"],"active":true},';
  const count = Math.ceil((400 * 1024) / entry.length);
  const bigLine = `[${entry.repeat(count)}null]`;
  const targetOffset = Math.floor(bigLine.length / 2);
  const wordOffset = bigLine.indexOf("alpha_beta_gamma", targetOffset) + 6;

  // Warm up Intl.Segmenter once on a tiny string so JIT/ICU init doesn't skew timing
  expandSelection("warmup word", { anchor: 2, head: 2 }, allRules);

  const context = createDocumentContext(bigLine);
  const startMs = performance.now();
  const wordRange = expandSelection(bigLine, { anchor: wordOffset, head: wordOffset }, allRules, context);
  const elapsedMs = performance.now() - startMs;

  assert.equal(bigLine.slice(wordRange.from, wordRange.to), "alpha_beta_gamma");
  // Full-line cache entry must NOT have been populated for a localized 400KB single-line lookup
  assert.equal(context.lineGraphemes.has(0), false);
  // Regression guard: previously ~71ms on 400KB single line; windowed should finish well under 15ms
  assert.ok(
    elapsedMs < 15,
    `400KB single-line first expand took ${elapsedMs.toFixed(2)}ms (expected < 15ms)`
  );
});
