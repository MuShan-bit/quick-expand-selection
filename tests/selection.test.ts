import assert from "node:assert/strict";
import test from "node:test";
import {
  expandSelection,
  getSelectionRange,
  offsetToPosition,
  positionToOffset,
  shrinkSelection,
  type SelectionRules,
  type SelectionState
} from "../src/selection";
import type { TextRange } from "../src/selection";

const allRules: SelectionRules = {
  whitespace: true,
  punctuation: true,
  line: true,
  list: true,
  code: true,
  latex: true,
  heading: true
};

function selected(text: string, selection: SelectionState | TextRange): string {
  const range = "anchor" in selection ? getSelectionRange(selection) : selection;
  return text.slice(range.from, range.to);
}

function at(text: string, fragment: string, occurrence = 0): SelectionState {
  let from = -1;
  let searchFrom = 0;
  for (let index = 0; index <= occurrence; index += 1) {
    from = text.indexOf(fragment, searchFrom);
    searchFrom = from + fragment.length;
  }
  assert.notEqual(from, -1, `fragment not found: ${fragment}`);
  return { anchor: from, head: from + fragment.length };
}

test("expands regular Markdown text from word to punctuation, token, line, paragraph, document", () => {
  const text = "写作很重要。下一句。\n\n另一段。";
  let current = at(text, "很重要");
  const selections: string[] = [];
  for (let index = 0; index < 5; index += 1) {
    selections.push(selected(text, current));
    const next = expandSelection(text, current, allRules);
    if (next.from === current.anchor && next.to === current.head) break;
    current = { anchor: next.from, head: next.to };
  }
  assert.deepEqual(selections.slice(0, 3), ["很重要", "很重要。", "写作很重要。下一句。"]);
});

test("expands code content before the whole fenced code block", () => {
  const text = "```ts\nconst value = fn(arg);\n```";
  const word = at(text, "value");
  const line = expandSelection(text, word, allRules);
  const fence = expandSelection(text, { anchor: line.from, head: line.to }, allRules);
  assert.equal(selected(text, line), "const value = fn(arg);");
  assert.equal(selected(text, fence), text);
});

test("uses IDE-like delimiter levels inside code", () => {
  const text = "```js\nconst value = fn(arg);\n```";
  const argument = at(text, "arg");
  const pair = expandSelection(text, argument, allRules);
  const line = expandSelection(text, { anchor: pair.from, head: pair.to }, allRules);
  assert.equal(selected(text, pair), "(arg)");
  assert.equal(selected(text, line), "const value = fn(arg);");
});

test("expands list items and nested list blocks", () => {
  const text = "- first\n  - nested\n  - second\n- last";
  const nested = at(text, "nested");
  const item = expandSelection(text, nested, allRules);
  const block = expandSelection(text, { anchor: item.from, head: item.to }, allRules);
  const parent = expandSelection(text, { anchor: block.from, head: block.to }, allRules);
  assert.equal(selected(text, item), "- nested");
  assert.equal(selected(text, block), "  - nested\n  - second");
  assert.equal(selected(text, parent), text);
});

test("expands heading to its section", () => {
  const text = "# Title\nintro\n## Child\nchild text\n# Next";
  const heading = at(text, "Title");
  const line = expandSelection(text, heading, allRules);
  const section = expandSelection(text, { anchor: line.from, head: line.to }, allRules);
  assert.equal(selected(text, line), "# Title");
  assert.equal(selected(text, section), "# Title\nintro\n## Child\nchild text");
});

test("expands inline and block LaTeX", () => {
  const inline = "公式 $a + b$ 很有用";
  const inlineContent = at(inline, "a + b");
  const inlineMath = expandSelection(inline, inlineContent, allRules);
  assert.equal(selected(inline, inlineMath), "$a + b$");

  const block = "\\[\nx^2 + y^2\n\\]";
  const blockContent = at(block, "x^2 + y^2");
  const blockMath = expandSelection(block, blockContent, allRules);
  assert.equal(selected(block, blockMath), block);

  const nested = "$$\\frac{a}{b}$$";
  const numerator = at(nested, "a", 1);
  const fraction = expandSelection(nested, numerator, allRules);
  assert.equal(selected(nested, fraction), "{a}");
});

test("disabled rules are respected", () => {
  const text = "# Title\ncontent";
  const heading = at(text, "Title");
  const rules: SelectionRules = { ...allRules, heading: false, line: false };
  const next = expandSelection(text, heading, rules);
  assert.equal(selected(text, next), "# Title");
});

test("whitespace and punctuation toggles change their boundaries", () => {
  const punctuationText = "中文。下一句";
  const punctuation = at(punctuationText, "中文");
  const withoutPunctuation = expandSelection(punctuationText, punctuation, { ...allRules, punctuation: false });
  assert.equal(selected(punctuationText, withoutPunctuation), "中文。下一句");

  const whitespaceText = "one two";
  const word = at(whitespaceText, "one");
  const withWhitespace = expandSelection(whitespaceText, word, allRules);
  const withoutWhitespace = expandSelection(whitespaceText, word, { ...allRules, whitespace: false });
  assert.equal(selected(whitespaceText, withWhitespace), "one ");
  assert.equal(selected(whitespaceText, withoutWhitespace), "one two");
});

test("shrink returns the prior selection and then collapses the cursor", () => {
  const history: SelectionState[] = [
    { anchor: 4, head: 8 },
    { anchor: 0, head: 12 },
    { anchor: 0, head: 20 }
  ];
  assert.deepEqual(shrinkSelection(history.slice(0, -1), history[2]), history[1]);
  assert.deepEqual(shrinkSelection([], history[0]), { anchor: 8, head: 8 });
});

test("converts between line/ch positions and offsets", () => {
  const text = "ab\n中文";
  assert.equal(positionToOffset(text, { line: 1, ch: 1 }), 4);
  assert.deepEqual(offsetToPosition(text, 4), { line: 1, ch: 1 });
});

test("ignores hash comments inside fenced code blocks when computing heading sections", () => {
  const text = "## Section\n\n```python\n# not a heading\nx = 1\n```\n\nafter code\n\n## Next";
  const heading = at(text, "Section");
  const headingLine = expandSelection(text, heading, allRules);
  const section = expandSelection(text, { anchor: headingLine.from, head: headingLine.to }, allRules);
  assert.equal(selected(text, headingLine), "## Section");
  assert.equal(selected(text, section), "## Section\n\n```python\n# not a heading\nx = 1\n```\n\nafter code\n");
});

test("expands multi-line code block body before including fences and requires clean closing fences", () => {
  const text = "````markdown\n```ts\nconst x = 1;\n```\n````";
  const value = at(text, "x");
  const line = expandSelection(text, value, allRules);
  const body = expandSelection(text, { anchor: line.from, head: line.to }, allRules);
  const fence = expandSelection(text, { anchor: body.from, head: body.to }, allRules);
  assert.equal(selected(text, line), "const x = 1;");
  assert.equal(selected(text, body), "```ts\nconst x = 1;\n```");
  assert.equal(selected(text, fence), text);
});

test("expands nested LaTeX environments innermost-first and ignores currency dollars", () => {
  const nestedLatex = "$$\n\\begin{aligned}\na + b = c\n\\end{aligned}\n$$";
  const b = at(nestedLatex, "b");
  const innerEnv = expandSelection(nestedLatex, b, allRules);
  const outerBlock = expandSelection(nestedLatex, { anchor: innerEnv.from, head: innerEnv.to }, allRules);
  assert.equal(selected(nestedLatex, innerEnv), "\\begin{aligned}\na + b = c\n\\end{aligned}");
  assert.equal(selected(nestedLatex, outerBlock), nestedLatex);

  const currency = "苹果 $5 和香蕉 $10 都很好吃。";
  const middle = at(currency, "和香蕉");
  const next = expandSelection(currency, middle, allRules);
  assert.notEqual(selected(currency, next), "$5 和香蕉 $");
});

test("handles leading blank lines without lineStart overflow", () => {
  const text = "\nabc";
  const first = expandSelection(text, { anchor: 0, head: 0 }, allRules);
  assert.equal(selected(text, first), "\n");
  const second = expandSelection(text, { anchor: first.from, head: first.to }, allRules);
  assert.equal(selected(text, second), "\nabc");
});

test("matches multi-character Markdown delimiters inner-then-outer", () => {
  const text = "这里有 **bold text** 和 ~~strike text~~ 和 ==highlight text== 测试。";
  const bold = at(text, "bold");
  const inner = expandSelection(text, bold, allRules);
  const outer = expandSelection(text, { anchor: inner.from, head: inner.to }, allRules);
  assert.equal(selected(text, inner), "bold text");
  assert.equal(selected(text, outer), "**bold text**");

  const strike = at(text, "strike");
  const strikeInner = expandSelection(text, strike, allRules);
  const strikeOuter = expandSelection(text, { anchor: strikeInner.from, head: strikeInner.to }, allRules);
  assert.equal(selected(text, strikeInner), "strike text");
  assert.equal(selected(text, strikeOuter), "~~strike text~~");
});

test("matches CJK brackets and Obsidian wikilinks inner-then-outer", () => {
  const text = "参考（中文括号）和 [[Note|Alias]] 链接";
  const cjk = at(text, "中文");
  const cjkInner = expandSelection(text, cjk, allRules);
  const cjkOuter = expandSelection(text, { anchor: cjkInner.from, head: cjkInner.to }, allRules);
  assert.equal(selected(text, cjkInner), "中文括号");
  assert.equal(selected(text, cjkOuter), "（中文括号）");

  const alias = at(text, "Alias");
  const wikiInner = expandSelection(text, alias, allRules);
  const wikiOuter = expandSelection(text, { anchor: wikiInner.from, head: wikiInner.to }, allRules);
  assert.equal(selected(text, wikiInner), "Note|Alias");
  assert.equal(selected(text, wikiOuter), "[[Note|Alias]]");
});

test("handles apostrophes inside double-quoted strings in code blocks", () => {
  const text = "```ts\nconst msg = \"don't break quotes\";\nconst word = 'hello';\n```";
  const hello = at(text, "hello");
  const quoted = expandSelection(text, hello, allRules);
  assert.equal(selected(text, quoted), "'hello'");
});

test("expands prose under headings through pair, line, paragraph, then section", () => {
  const text = "# Title\n\n这是正文里的 (target) 单词。\n第二行内容。\n\n另一段。\n\n# Next";
  const cursorOffset = text.indexOf("target");
  let current: SelectionState = { anchor: cursorOffset, head: cursorOffset };
  const steps: string[] = [];
  for (let index = 0; index < 7; index += 1) {
    const next = expandSelection(text, current, allRules);
    if (next.from === current.anchor && next.to === current.head) break;
    steps.push(selected(text, next));
    current = { anchor: next.from, head: next.to };
  }
  assert.deepEqual(steps, [
    "target",
    "(target)",
    " (target) ",
    "这是正文里的 (target) 单词。",
    "这是正文里的 (target) 单词。\n第二行内容。",
    "# Title\n\n这是正文里的 (target) 单词。\n第二行内容。\n\n另一段。\n",
    text
  ]);
});

test("expands inline pairs inside list items and composes into enclosing heading section", () => {
  const text = "# Section\n\n- first\n  - item (nested) **bold**\n  - second\n- last\n\n# Next";
  const nested = at(text, "nested");
  let current = nested;
  const steps: string[] = [];
  for (let index = 0; index < 7; index += 1) {
    const next = expandSelection(text, current, allRules);
    if (next.from === current.anchor && next.to === current.head) break;
    steps.push(selected(text, next));
    current = { anchor: next.from, head: next.to };
  }
  assert.deepEqual(steps, [
    "(nested)",
    "item (nested) **bold**",
    "- item (nested) **bold**",
    "  - item (nested) **bold**\n  - second",
    "- first\n  - item (nested) **bold**\n  - second\n- last",
    "# Section\n\n- first\n  - item (nested) **bold**\n  - second\n- last\n",
    text
  ]);
});

test("segments CJK words on collapsed cursor before expanding to full CJK run", () => {
  const text = "写作很重要。下一句。";
  const cursor = { anchor: 1, head: 1 };
  const word = expandSelection(text, cursor, allRules);
  assert.equal(selected(text, word), "写作");
  const run = expandSelection(text, { anchor: word.from, head: word.to }, allRules);
  assert.equal(selected(text, run), "写作很重要");
});

test("expands body before including YAML frontmatter", () => {
  const text = "---\ntitle: Note\n---\n\nhello world";
  const hello = at(text, "hello");
  const withSpace = expandSelection(text, hello, allRules);
  const line = expandSelection(text, { anchor: withSpace.from, head: withSpace.to }, allRules);
  const body = expandSelection(text, { anchor: line.from, head: line.to }, allRules);
  const full = expandSelection(text, { anchor: body.from, head: body.to }, allRules);
  assert.equal(selected(text, line), "hello world");
  assert.equal(selected(text, body), "\nhello world");
  assert.equal(selected(text, full), text);
});

test("selects full emoji grapheme clusters without splitting surrogate pairs or ZWJ sequences", () => {
  const text = "测试 🚀 表情和 👨‍👩‍👧‍👦 与 🇨🇳 以及 ❤️ 结尾";

  const rocketOffset = text.indexOf("🚀");
  const rocketFromStart = expandSelection(text, { anchor: rocketOffset, head: rocketOffset }, allRules);
  assert.equal(selected(text, rocketFromStart), "🚀");
  assert.equal(rocketFromStart.to - rocketFromStart.from, "🚀".length);

  const rocketFromMiddle = expandSelection(
    text,
    { anchor: rocketOffset + 1, head: rocketOffset + 1 },
    allRules
  );
  assert.equal(selected(text, rocketFromMiddle), "🚀");

  const familyOffset = text.indexOf("👨‍👩‍👧‍👦");
  const familyFromStart = expandSelection(text, { anchor: familyOffset, head: familyOffset }, allRules);
  assert.equal(selected(text, familyFromStart), "👨‍👩‍👧‍👦");
  const familyFromMiddle = expandSelection(
    text,
    { anchor: familyOffset + 5, head: familyOffset + 5 },
    allRules
  );
  assert.equal(selected(text, familyFromMiddle), "👨‍👩‍👧‍👦");

  const flagOffset = text.indexOf("🇨🇳");
  const flagFromStart = expandSelection(text, { anchor: flagOffset, head: flagOffset }, allRules);
  assert.equal(selected(text, flagFromStart), "🇨🇳");
  const flagFromSecond = expandSelection(text, { anchor: flagOffset + 2, head: flagOffset + 2 }, allRules);
  assert.equal(selected(text, flagFromSecond), "🇨🇳");

  const heartOffset = text.indexOf("❤️");
  const heartFromStart = expandSelection(text, { anchor: heartOffset, head: heartOffset }, allRules);
  assert.equal(selected(text, heartFromStart), "❤️");

  const trailingEmoji = "测试 🚀";
  const atEnd = expandSelection(
    trailingEmoji,
    { anchor: trailingEmoji.length, head: trailingEmoji.length },
    allRules
  );
  assert.equal(selected(trailingEmoji, atEnd), "🚀");

  const adjacentHeart = "hello❤️world";
  const hello = expandSelection(adjacentHeart, { anchor: 0, head: 0 }, allRules);
  assert.equal(selected(adjacentHeart, hello), "hello");
  const withHeart = expandSelection(adjacentHeart, { anchor: hello.from, head: hello.to }, allRules);
  assert.equal(selected(adjacentHeart, withHeart), "hello❤️");

  const paddedHeart = "!! hello❤️world !!!";
  const world = at(paddedHeart, "world");
  const withPunctuation = expandSelection(paddedHeart, world, allRules);
  assert.deepEqual(withPunctuation, { from: paddedHeart.indexOf("❤️"), to: paddedHeart.length });
  assert.equal(selected(paddedHeart, withPunctuation), "❤️world !!!");
  const withoutPunctuation = expandSelection(paddedHeart, world, { ...allRules, punctuation: false });
  assert.deepEqual(withoutPunctuation, { from: world.anchor, to: world.head + 1 });
  assert.equal(selected(paddedHeart, withoutPunctuation), "world ");
  const withoutPunctuationOrWhitespace = expandSelection(paddedHeart, world, {
    ...allRules,
    punctuation: false,
    whitespace: false
  });
  assert.deepEqual(withoutPunctuationOrWhitespace, { from: 0, to: paddedHeart.length });
  assert.equal(selected(paddedHeart, withoutPunctuationOrWhitespace), paddedHeart);
});

test("matches baseline EOF non-word behavior and CRLF consistency alongside EOF emojis", () => {
  const lf = "abc\n";
  assert.deepEqual(expandSelection(lf, { anchor: 3, head: 3 }, allRules), { from: 0, to: 3 });
  assert.deepEqual(expandSelection(lf, { anchor: lf.length, head: lf.length }, allRules), {
    from: 0,
    to: lf.length
  });

  const bang = "hello!";
  assert.deepEqual(expandSelection(bang, { anchor: 5, head: 5 }, allRules), { from: 0, to: 5 });
  assert.deepEqual(expandSelection(bang, { anchor: bang.length, head: bang.length }, allRules), {
    from: 0,
    to: bang.length
  });

  const trailingSpace = "hello ";
  assert.deepEqual(expandSelection(trailingSpace, { anchor: 5, head: 5 }, allRules), { from: 0, to: 5 });
  assert.deepEqual(
    expandSelection(trailingSpace, { anchor: trailingSpace.length, head: trailingSpace.length }, allRules),
    { from: 0, to: trailingSpace.length }
  );

  const crlf = "abc\r\n";
  assert.deepEqual(expandSelection(crlf, { anchor: 3, head: 3 }, allRules), { from: 0, to: 3 });
  assert.deepEqual(expandSelection(crlf, { anchor: 4, head: 4 }, allRules), { from: 0, to: 4 });
  assert.deepEqual(expandSelection(crlf, { anchor: crlf.length, head: crlf.length }, allRules), {
    from: 0,
    to: crlf.length
  });

  const spacedEmoji = "测试 🚀";
  assert.equal(
    selected(spacedEmoji, expandSelection(spacedEmoji, { anchor: spacedEmoji.length, head: spacedEmoji.length }, allRules)),
    "🚀"
  );

  const adjacentEmoji = "测试🚀";
  assert.equal(
    selected(
      adjacentEmoji,
      expandSelection(adjacentEmoji, { anchor: adjacentEmoji.length, head: adjacentEmoji.length }, allRules)
    ),
    "🚀"
  );

  const trailingFamily = "测试👨‍👩‍👧‍👦";
  assert.equal(
    selected(
      trailingFamily,
      expandSelection(trailingFamily, { anchor: trailingFamily.length, head: trailingFamily.length }, allRules)
    ),
    "👨‍👩‍👧‍👦"
  );
});

test("classifies keycap emoji as a non-word symbol boundary consistently with other emojis", () => {
  const keycapText = "a1️⃣b";
  const keycap = "1️⃣";
  const a = expandSelection(keycapText, { anchor: 0, head: 0 }, allRules);
  assert.equal(selected(keycapText, a), "a");
  const withKeycap = expandSelection(keycapText, { anchor: a.from, head: a.to }, allRules);
  assert.equal(selected(keycapText, withKeycap), `a${keycap}`);
  const fullToken = expandSelection(keycapText, { anchor: withKeycap.from, head: withKeycap.to }, allRules);
  assert.equal(selected(keycapText, fullToken), keycapText);

  const insideKeycap = expandSelection(keycapText, { anchor: 2, head: 2 }, allRules);
  assert.equal(selected(keycapText, insideKeycap), keycap);

  const trailingKeycap = `a${keycap}`;
  const atKeycapEnd = expandSelection(
    trailingKeycap,
    { anchor: trailingKeycap.length, head: trailingKeycap.length },
    allRules
  );
  assert.equal(selected(trailingKeycap, atKeycapEnd), keycap);

  const paddedKeycap = "!! a1️⃣b !!!";
  const b = at(paddedKeycap, "b");
  const withPunctuation = expandSelection(paddedKeycap, b, allRules);
  assert.deepEqual(withPunctuation, { from: paddedKeycap.indexOf(keycap), to: paddedKeycap.length });
  assert.equal(selected(paddedKeycap, withPunctuation), `${keycap}b !!!`);
  const withoutPunctuation = expandSelection(paddedKeycap, b, { ...allRules, punctuation: false });
  assert.deepEqual(withoutPunctuation, { from: b.anchor, to: b.head + 1 });
  assert.equal(selected(paddedKeycap, withoutPunctuation), "b ");
  const withoutPunctuationOrWhitespace = expandSelection(paddedKeycap, b, {
    ...allRules,
    punctuation: false,
    whitespace: false
  });
  assert.deepEqual(withoutPunctuationOrWhitespace, { from: 0, to: paddedKeycap.length });
  assert.equal(selected(paddedKeycap, withoutPunctuationOrWhitespace), paddedKeycap);
});

test("recognizes non-BMP CJK Extension B and mathematical letters as words", () => {
  const sample = "测试 🚀 表情和 𠀀 生僻字";
  const rareOffset = sample.indexOf("𠀀");
  const rareFromStart = expandSelection(sample, { anchor: rareOffset, head: rareOffset }, allRules);
  assert.equal(selected(sample, rareFromStart), "𠀀");

  const rareFromAfter = expandSelection(
    sample,
    { anchor: rareOffset + "𠀀".length, head: rareOffset + "𠀀".length },
    allRules
  );
  assert.equal(selected(sample, rareFromAfter), "𠀀");

  const cjkRun = "测试𠀀生僻字";
  const cjkOffset = cjkRun.indexOf("𠀀");
  const cjkWord = expandSelection(cjkRun, { anchor: cjkOffset, head: cjkOffset }, allRules);
  assert.equal(selected(cjkRun, cjkWord), "𠀀");
  const fullCjkRun = expandSelection(cjkRun, { anchor: cjkWord.from, head: cjkWord.to }, allRules);
  assert.equal(selected(cjkRun, fullCjkRun), "测试𠀀生僻字");

  const mathText = "prefix 𝐀𝐁 suffix";
  const mathOffset = mathText.indexOf("𝐀");
  const mathWord = expandSelection(mathText, { anchor: mathOffset, head: mathOffset }, allRules);
  assert.equal(selected(mathText, mathWord), "𝐀𝐁");

  const singleMath = at(mathText, "𝐀");
  const expandedMath = expandSelection(mathText, singleMath, { ...allRules, whitespace: false });
  assert.equal(selected(mathText, expandedMath), "𝐀𝐁");

  const mixedMath = "foo𝐀𝐁bar";
  const mixedWord = expandSelection(mixedMath, { anchor: 0, head: 0 }, allRules);
  assert.equal(selected(mixedMath, mixedWord), "foo𝐀𝐁bar");
  const expandedMixedFromNonBmp = expandSelection(mixedMath, at(mixedMath, "𝐀"), allRules);
  assert.equal(selected(mixedMath, expandedMixedFromNonBmp), "foo𝐀𝐁bar");
});

test("falls back to single code-point / surrogate-pair preservation when Intl.Segmenter is unavailable", () => {
  // Without Intl.Segmenter, segmentation preserves single UTF-16 surrogate pairs
  // rather than full multi-code-point grapheme clusters (ZWJ / flags / VS16).
  const intlObject = Intl as unknown as { Segmenter?: unknown };
  const originalSegmenter = intlObject.Segmenter;
  intlObject.Segmenter = undefined;
  try {
    const emojiText = "测试 🚀 𠀀 foo𝐀𝐁bar";
    const rocketOffset = emojiText.indexOf("🚀");
    const rocket = expandSelection(emojiText, { anchor: rocketOffset, head: rocketOffset }, allRules);
    assert.equal(selected(emojiText, rocket), "🚀");

    const rareOffset = emojiText.indexOf("𠀀");
    const rare = expandSelection(emojiText, { anchor: rareOffset, head: rareOffset }, allRules);
    assert.equal(selected(emojiText, rare), "𠀀");

    const mathOffset = emojiText.indexOf("𝐀");
    const math = expandSelection(emojiText, { anchor: mathOffset, head: mathOffset }, allRules);
    assert.equal(selected(emojiText, math), "foo𝐀𝐁bar");
  } finally {
    intlObject.Segmenter = originalSegmenter;
  }
});
