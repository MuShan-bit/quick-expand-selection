import assert from "node:assert/strict";
import test from "node:test";
import {
  expandSelection,
  getDefaultSelectionOptions,
  getDefaultSelectionRules,
  getSelectionRange,
  normalizeSelectionOptions,
  normalizeSelectionRules,
  offsetToPosition,
  parseCustomPairs,
  positionToOffset,
  shrinkSelection,
  type SelectionOptions,
  type SelectionRules,
  type SelectionState
} from "../src/selection";
import type { TextRange } from "../src/selection";

const allRules: SelectionRules = {
  whitespace: true,
  punctuation: true,
  pairs: true,
  subword: false,
  sentence: false,
  line: true,
  list: true,
  blockquote: true,
  table: true,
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
  const b = at(nestedLatex, "b", 1);
  const innerContent = expandSelection(nestedLatex, b, allRules);
  const innerEnv = expandSelection(nestedLatex, { anchor: innerContent.from, head: innerContent.to }, allRules);
  const outerBlock = expandSelection(nestedLatex, { anchor: innerEnv.from, head: innerEnv.to }, allRules);
  assert.equal(selected(nestedLatex, innerContent), "a + b = c");
  assert.equal(selected(nestedLatex, innerEnv), "\\begin{aligned}\na + b = c\n\\end{aligned}");
  assert.equal(selected(nestedLatex, outerBlock), nestedLatex);

  const onBegin = expandSelection(nestedLatex, at(nestedLatex, "begin"), allRules);
  assert.equal(selected(nestedLatex, onBegin), "\\begin{aligned}\na + b = c\n\\end{aligned}");

  const currency = "苹果 $5 和香蕉 $10 都很好吃。";
  const middle = at(currency, "和香蕉");
  const next = expandSelection(currency, middle, allRules);
  assert.notEqual(selected(currency, next), "$5 和香蕉 $");
});

test("closes single-line LaTeX bracket and environment blocks without leaking to EOF", () => {
  const bracketDoc = "\\[ x + y \\]\n\n正文段落一\n\n正文段落二";
  const x = at(bracketDoc, "x");
  const innerMath = expandSelection(bracketDoc, x, allRules);
  const outerMath = expandSelection(bracketDoc, { anchor: innerMath.from, head: innerMath.to }, allRules);
  assert.equal(selected(bracketDoc, innerMath), "x + y");
  assert.equal(selected(bracketDoc, outerMath), "\\[ x + y \\]");

  const paraWord = at(bracketDoc, "正文");
  const paraLine = expandSelection(bracketDoc, paraWord, allRules);
  assert.equal(selected(bracketDoc, paraLine), "正文段落一");

  const envDoc = "\\begin{equation}x + y\\end{equation}\n\n正文段落一";
  const envX = at(envDoc, "x");
  const envInner = expandSelection(envDoc, envX, allRules);
  const envOuter = expandSelection(envDoc, { anchor: envInner.from, head: envInner.to }, allRules);
  assert.equal(selected(envDoc, envInner), "x + y");
  assert.equal(selected(envDoc, envOuter), "\\begin{equation}x + y\\end{equation}");

  const envPara = expandSelection(envDoc, at(envDoc, "正文"), allRules);
  assert.equal(selected(envDoc, envPara), "正文段落一");
});

test("expands LaTeX delimiters inner-then-outer across inline and block forms", () => {
  const inlineDollar = "公式 $a + b$ 很有用";
  const dollarInner = expandSelection(inlineDollar, at(inlineDollar, "a"), allRules);
  const dollarOuter = expandSelection(inlineDollar, { anchor: dollarInner.from, head: dollarInner.to }, allRules);
  assert.equal(selected(inlineDollar, dollarInner), "a + b");
  assert.equal(selected(inlineDollar, dollarOuter), "$a + b$");

  const doubleDollar = "$$a + b$$";
  const doubleInner = expandSelection(doubleDollar, at(doubleDollar, "a"), allRules);
  const doubleOuter = expandSelection(doubleDollar, { anchor: doubleInner.from, head: doubleInner.to }, allRules);
  assert.equal(selected(doubleDollar, doubleInner), "a + b");
  assert.equal(selected(doubleDollar, doubleOuter), "$$a + b$$");

  const inlineParen = "行内 \\( a + b \\) 公式";
  const parenInner = expandSelection(inlineParen, at(inlineParen, "a"), allRules);
  const parenOuter = expandSelection(inlineParen, { anchor: parenInner.from, head: parenInner.to }, allRules);
  assert.equal(selected(inlineParen, parenInner), "a + b");
  assert.equal(selected(inlineParen, parenOuter), "\\( a + b \\)");

  const multilineBlock = "\\[\nx^2 + y^2\n\\]";
  const blockInner = expandSelection(multilineBlock, at(multilineBlock, "x"), allRules);
  const blockOuter = expandSelection(multilineBlock, { anchor: blockInner.from, head: blockInner.to }, allRules);
  assert.equal(selected(multilineBlock, blockInner), "x^2 + y^2");
  assert.equal(selected(multilineBlock, blockOuter), multilineBlock);

  const multilineEnv = "\\begin{align*}\na + b = c\n\\end{align*}";
  const envInner = expandSelection(multilineEnv, at(multilineEnv, "a", 1), allRules);
  const envOuter = expandSelection(multilineEnv, { anchor: envInner.from, head: envInner.to }, allRules);
  assert.equal(selected(multilineEnv, envInner), "a + b = c");
  assert.equal(selected(multilineEnv, envOuter), multilineEnv);
});

test("handles nested single-line/multi-line LaTeX environments and escaped line breaks", () => {
  const singleLineNested = "\\begin{equation}\\begin{split}x + y\\end{split}\\end{equation}";
  const splitInner = expandSelection(singleLineNested, at(singleLineNested, "x"), allRules);
  const splitOuter = expandSelection(singleLineNested, { anchor: splitInner.from, head: splitInner.to }, allRules);
  const eqOuter = expandSelection(singleLineNested, { anchor: splitOuter.from, head: splitOuter.to }, allRules);
  assert.equal(selected(singleLineNested, splitInner), "x + y");
  assert.equal(selected(singleLineNested, splitOuter), "\\begin{split}x + y\\end{split}");
  assert.equal(selected(singleLineNested, eqOuter), singleLineNested);

  const multilineNested = "\\[\n\\begin{aligned}\na + b = c\n\\end{aligned}\n+ d\n\\]";
  const alignedInner = expandSelection(multilineNested, at(multilineNested, "b", 1), allRules);
  const alignedOuter = expandSelection(multilineNested, { anchor: alignedInner.from, head: alignedInner.to }, allRules);
  const bracketInner = expandSelection(multilineNested, { anchor: alignedOuter.from, head: alignedOuter.to }, allRules);
  const bracketOuter = expandSelection(multilineNested, { anchor: bracketInner.from, head: bracketInner.to }, allRules);
  assert.equal(selected(multilineNested, alignedInner), "a + b = c");
  assert.equal(selected(multilineNested, alignedOuter), "\\begin{aligned}\na + b = c\n\\end{aligned}");
  assert.equal(selected(multilineNested, bracketInner), "\\begin{aligned}\na + b = c\n\\end{aligned}\n+ d");
  assert.equal(selected(multilineNested, bracketOuter), multilineNested);

  const escapedBreak = "\\begin{aligned}\na &= 1 \\\\[4pt]\nb &= 2\n\\end{aligned}\n\n正文段落";
  const alignedBody = expandSelection(escapedBreak, at(escapedBreak, "a", 1), allRules);
  const alignedBlock = expandSelection(escapedBreak, { anchor: alignedBody.from, head: alignedBody.to }, allRules);
  assert.equal(selected(escapedBreak, alignedBody), "a &= 1 \\\\[4pt]\nb &= 2");
  assert.equal(selected(escapedBreak, alignedBlock), "\\begin{aligned}\na &= 1 \\\\[4pt]\nb &= 2\n\\end{aligned}");
  assert.equal(selected(escapedBreak, expandSelection(escapedBreak, at(escapedBreak, "正文"), allRules)), "正文段落");

  const bracketMatrix = "\\[ \\begin{pmatrix}a & b\\end{pmatrix} \\]";
  const matrixInner = expandSelection(bracketMatrix, at(bracketMatrix, "b", 1), allRules);
  const matrixOuter = expandSelection(bracketMatrix, { anchor: matrixInner.from, head: matrixInner.to }, allRules);
  const bracketOuterSingle = expandSelection(bracketMatrix, { anchor: matrixOuter.from, head: matrixOuter.to }, allRules);
  assert.equal(selected(bracketMatrix, matrixInner), "a & b");
  assert.equal(selected(bracketMatrix, matrixOuter), "\\begin{pmatrix}a & b\\end{pmatrix}");
  assert.equal(selected(bracketMatrix, bracketOuterSingle), bracketMatrix);
});

test("ignores LaTeX delimiters inside fenced code blocks", () => {
  const text = "```latex\n\\begin{equation}\nx + y\n```\n\n正文段落";
  const para = expandSelection(text, at(text, "正文"), allRules);
  assert.equal(selected(text, para), "正文段落");
});

test("preserves line indentation and internal blank lines for multi-line LaTeX block inner ranges", () => {
  const indented = "\\[\n  a + b\n\\]";
  const indentedInner = expandSelection(indented, at(indented, "a"), allRules);
  const indentedOuter = expandSelection(indented, { anchor: indentedInner.from, head: indentedInner.to }, allRules);
  assert.equal(selected(indented, indentedInner), "  a + b");
  assert.equal(selected(indented, indentedOuter), indented);

  const indentedMultiline = "\\[\n  a + b\n\n  c + d\n\\]";
  const multiInner = expandSelection(indentedMultiline, at(indentedMultiline, "a"), allRules);
  const multiOuter = expandSelection(indentedMultiline, { anchor: multiInner.from, head: multiInner.to }, allRules);
  assert.equal(selected(indentedMultiline, multiInner), "  a + b\n\n  c + d");
  assert.equal(selected(indentedMultiline, multiOuter), indentedMultiline);
});

test("handles unclosed LaTeX blocks extending to EOF without swallowing fenced code blocks", () => {
  const unclosedEnv = "前文\n\n\\begin{equation}\nx + y";
  const envInner = expandSelection(unclosedEnv, at(unclosedEnv, "x"), allRules);
  const envOuter = expandSelection(unclosedEnv, { anchor: envInner.from, head: envInner.to }, allRules);
  assert.equal(selected(unclosedEnv, envInner), "x + y");
  assert.equal(selected(unclosedEnv, envOuter), "\\begin{equation}\nx + y");

  const unclosedBracket = "前文\n\n\\[\nx + y";
  const bracketInner = expandSelection(unclosedBracket, at(unclosedBracket, "x"), allRules);
  const bracketOuter = expandSelection(unclosedBracket, { anchor: bracketInner.from, head: bracketInner.to }, allRules);
  assert.equal(selected(unclosedBracket, bracketInner), "x + y");
  assert.equal(selected(unclosedBracket, bracketOuter), "\\[\nx + y");

  const unclosedBeforeFence = "\\begin{equation}\nx + y\n\n```ts\nconst val = 1;\n```";
  const beforeFenceLine = expandSelection(unclosedBeforeFence, at(unclosedBeforeFence, "x + y"), allRules);
  assert.equal(selected(unclosedBeforeFence, beforeFenceLine), "\\begin{equation}\nx + y");

  const codeLine = expandSelection(unclosedBeforeFence, at(unclosedBeforeFence, "val"), allRules);
  const codeFence = expandSelection(unclosedBeforeFence, { anchor: codeLine.from, head: codeLine.to }, allRules);
  assert.equal(selected(unclosedBeforeFence, codeLine), "const val = 1;");
  assert.equal(selected(unclosedBeforeFence, codeFence), "```ts\nconst val = 1;\n```");
});

test("ignores unmatched LaTeX end tokens and cross-fence LaTeX brackets", () => {
  const unmatchedEnd = "\\begin{equation}\nx + y\n\\end{aligned}\nz = 1\n\\end{equation}";
  const inner = expandSelection(unmatchedEnd, at(unmatchedEnd, "x"), allRules);
  const outer = expandSelection(unmatchedEnd, { anchor: inner.from, head: inner.to }, allRules);
  assert.equal(selected(unmatchedEnd, inner), "x + y\n\\end{aligned}\nz = 1");
  assert.equal(selected(unmatchedEnd, outer), unmatchedEnd);

  const crossFence = "\\[\na + b\n\n```ts\nconst x = 1;\n```\n\nc + d\n\\]";
  const beforeFence = expandSelection(crossFence, at(crossFence, "a + b"), allRules);
  assert.equal(selected(crossFence, beforeFence), "\\[\na + b");

  const codeLine = expandSelection(crossFence, at(crossFence, "x"), allRules);
  const codeFence = expandSelection(crossFence, { anchor: codeLine.from, head: codeLine.to }, allRules);
  assert.equal(selected(crossFence, codeLine), "const x = 1;");
  assert.equal(selected(crossFence, codeFence), "```ts\nconst x = 1;\n```");
});

test("handles CRLF line endings in single-line and multi-line LaTeX blocks", () => {
  const crlfSingle = "\\[ x + y \\]\r\n\r\n正文段落";
  const singleInner = expandSelection(crlfSingle, at(crlfSingle, "x"), allRules);
  const singleOuter = expandSelection(crlfSingle, { anchor: singleInner.from, head: singleInner.to }, allRules);
  assert.equal(selected(crlfSingle, singleInner), "x + y");
  assert.equal(selected(crlfSingle, singleOuter), "\\[ x + y \\]");

  const crlfBracket = "\\[\r\n  x + y\r\n\\]";
  const bracketInner = expandSelection(crlfBracket, at(crlfBracket, "x"), allRules);
  const bracketOuter = expandSelection(crlfBracket, { anchor: bracketInner.from, head: bracketInner.to }, allRules);
  assert.equal(selected(crlfBracket, bracketInner), "  x + y");
  assert.equal(selected(crlfBracket, bracketOuter), crlfBracket);

  const crlfDollar = "$$\r\nx + y\r\n$$";
  const dollarInner = expandSelection(crlfDollar, at(crlfDollar, "x"), allRules);
  const dollarOuter = expandSelection(crlfDollar, { anchor: dollarInner.from, head: dollarInner.to }, allRules);
  assert.equal(selected(crlfDollar, dollarInner), "x + y");
  assert.equal(selected(crlfDollar, dollarOuter), crlfDollar);
});

test("handles $$ edge cases adjacent to inline $ and escaped delimiters", () => {
  const adjacent = "$$a + c$$ $b + d$";
  const displayInner = expandSelection(adjacent, at(adjacent, "a"), allRules);
  const displayOuter = expandSelection(adjacent, { anchor: displayInner.from, head: displayInner.to }, allRules);
  assert.equal(selected(adjacent, displayInner), "a + c");
  assert.equal(selected(adjacent, displayOuter), "$$a + c$$");

  const inlineInner = expandSelection(adjacent, at(adjacent, "b"), allRules);
  const inlineOuter = expandSelection(adjacent, { anchor: inlineInner.from, head: inlineInner.to }, allRules);
  assert.equal(selected(adjacent, inlineInner), "b + d");
  assert.equal(selected(adjacent, inlineOuter), "$b + d$");

  const compact = "$$a$$ $b$";
  assert.equal(selected(compact, expandSelection(compact, at(compact, "a"), allRules)), "$$a$$");
  assert.equal(selected(compact, expandSelection(compact, at(compact, "b"), allRules)), "$b$");

  const escapedOpen = "prefix \\$$a + b$$ suffix";
  const fromA = expandSelection(escapedOpen, at(escapedOpen, "a"), allRules);
  assert.notEqual(selected(escapedOpen, fromA), "a + b");
  assert.notEqual(selected(escapedOpen, fromA), "$$a + b$$");

  const escapedInside = "$$a \\$ b$$";
  const escapedInner = expandSelection(escapedInside, at(escapedInside, "a"), allRules);
  const escapedOuter = expandSelection(escapedInside, { anchor: escapedInner.from, head: escapedInner.to }, allRules);
  assert.equal(selected(escapedInside, escapedInner), "a \\$ b");
  assert.equal(selected(escapedInside, escapedOuter), escapedInside);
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

test("skips Python hash comments with apostrophes and brackets when scanning code pairs", () => {
  const text = "```python\n# don't break parsing\nmsg = 'hello'\nval = fn(arg) # unmatched (\nnext_val = other(item)\n```";
  const hello = at(text, "hello");
  const quoted = expandSelection(text, hello, allRules);
  assert.equal(selected(text, quoted), "'hello'");

  const item = at(text, "item");
  const pair = expandSelection(text, item, allRules);
  assert.equal(selected(text, pair), "(item)");

  const listWithCommentCloser = "```python\nvalues = [\n  1, # ]\n  2,\n]\n```";
  const twoLine = expandSelection(listWithCommentCloser, at(listWithCommentCloser, "2"), allRules);
  assert.equal(selected(listWithCommentCloser, twoLine), "  2,");
  const listInner = expandSelection(
    listWithCommentCloser,
    { anchor: twoLine.from, head: twoLine.to },
    allRules
  );
  assert.equal(selected(listWithCommentCloser, listInner), "\n  1, # ]\n  2,\n");
  const listOuter = expandSelection(
    listWithCommentCloser,
    { anchor: listInner.from, head: listInner.to },
    allRules
  );
  assert.equal(selected(listWithCommentCloser, listOuter), "[\n  1, # ]\n  2,\n]");
});

test("skips TypeScript line and block comments with unmatched brackets and backticks", () => {
  const lineComment = "```ts\n// open paren ( in comment\nconst value = fn(arg);\n```";
  const argInLineComment = at(lineComment, "arg");
  const pairAfterLineComment = expandSelection(lineComment, argInLineComment, allRules);
  assert.equal(selected(lineComment, pairAfterLineComment), "(arg)");

  const blockComment = "```ts\n/* ( */\n/*\n * don't break (\n */\nconst value = fn(arg);\n```";
  const argInBlockComment = at(blockComment, "arg");
  const pairAfterBlockComment = expandSelection(blockComment, argInBlockComment, allRules);
  assert.equal(selected(blockComment, pairAfterBlockComment), "(arg)");

  const backtickComment = "```ts\n// use `foo for something\nconst value = fn(arg);\n```";
  const argInBacktickComment = at(backtickComment, "arg");
  const pairAfterBacktickComment = expandSelection(backtickComment, argInBacktickComment, allRules);
  assert.equal(selected(backtickComment, pairAfterBacktickComment), "(arg)");
});

test("skips SQL dash and block comments when scanning code pairs", () => {
  const text = "```sql\n-- don't break (\n/* also ( */\nSELECT fn(arg) FROM users;\n```";
  const arg = at(text, "arg");
  const pair = expandSelection(text, arg, allRules);
  assert.equal(selected(text, pair), "(arg)");

  const exprWithCommentCloser = "```sql\nSELECT (\n  a -- )\n  + b\n)\n```";
  const bLine = expandSelection(exprWithCommentCloser, at(exprWithCommentCloser, "b"), allRules);
  assert.equal(selected(exprWithCommentCloser, bLine), "  + b");
  const exprInner = expandSelection(
    exprWithCommentCloser,
    { anchor: bLine.from, head: bLine.to },
    allRules
  );
  assert.equal(selected(exprWithCommentCloser, exprInner), "\n  a -- )\n  + b\n");
  const exprOuter = expandSelection(
    exprWithCommentCloser,
    { anchor: exprInner.from, head: exprInner.to },
    allRules
  );
  assert.equal(selected(exprWithCommentCloser, exprOuter), "(\n  a -- )\n  + b\n)");
});

test("does not let unclosed backticks swallow subsequent lines across languages", () => {
  const tsText = "```ts\nconst broken = `oops\nconst value = fn(arg);\n```";
  const tsArg = at(tsText, "arg");
  assert.equal(selected(tsText, expandSelection(tsText, tsArg, allRules)), "(arg)");

  const pyText = "```python\nx = `first\nmsg = fn(arg)\ny = `second\n```";
  const pyArg = at(pyText, "arg");
  assert.equal(selected(pyText, expandSelection(pyText, pyArg, allRules)), "(arg)");

  const sqlText = "```sql\nSELECT `oops\nSELECT fn(arg) FROM `users`;\n```";
  const sqlArg = at(sqlText, "arg");
  assert.equal(selected(sqlText, expandSelection(sqlText, sqlArg, allRules)), "(arg)");
  const sqlUsers = at(sqlText, "users");
  assert.equal(selected(sqlText, expandSelection(sqlText, sqlUsers, allRules)), "`users`");

  const bashText = "```bash\necho `first\nres=(one two)\necho `second\n```";
  const bashOne = at(bashText, "one");
  const bashInner = expandSelection(bashText, bashOne, allRules);
  const bashOuter = expandSelection(bashText, { anchor: bashInner.from, head: bashInner.to }, allRules);
  assert.equal(selected(bashText, bashInner), "one two");
  assert.equal(selected(bashText, bashOuter), "(one two)");
});

test("expands valid multi-line template literals in TypeScript", () => {
  const text = "```ts\nconst msg = `\n  hello world\n`;\nconst value = fn(arg);\n```";
  const hello = at(text, "hello");
  const line = expandSelection(text, hello, allRules);
  const inner = expandSelection(text, { anchor: line.from, head: line.to }, allRules);
  const outer = expandSelection(text, { anchor: inner.from, head: inner.to }, allRules);
  assert.equal(selected(text, line), "  hello world");
  assert.equal(selected(text, inner), "\n  hello world\n");
  assert.equal(selected(text, outer), "`\n  hello world\n`");

  const arg = at(text, "arg");
  assert.equal(selected(text, expandSelection(text, arg, allRules)), "(arg)");
});

test("avoids false-positive comment skipping based on language syntax and strings", () => {
  const cppText = "```cpp\n#define CALL(x) fn(arg)\n```";
  assert.equal(selected(cppText, expandSelection(cppText, at(cppText, "arg"), allRules)), "(arg)");

  const tsPrivate = "```ts\nconst value = obj.#fn(arg);\n```";
  assert.equal(selected(tsPrivate, expandSelection(tsPrivate, at(tsPrivate, "arg"), allRules)), "(arg)");

  const cssText = "```css\n.box { color: #fff; background: rgb(arg); }\n```";
  assert.equal(selected(cssText, expandSelection(cssText, at(cssText, "arg"), allRules)), "(arg)");

  const pyFloorDiv = "```python\nvalue = fn(a // b)\n```";
  const pyInner = expandSelection(pyFloorDiv, at(pyFloorDiv, "b"), allRules);
  assert.equal(selected(pyFloorDiv, pyInner), "a // b");
  assert.equal(
    selected(pyFloorDiv, expandSelection(pyFloorDiv, { anchor: pyInner.from, head: pyInner.to }, allRules)),
    "(a // b)"
  );

  const tsDecrement = "```ts\nconst value = fn(count--);\n```";
  const decInner = expandSelection(tsDecrement, at(tsDecrement, "count"), allRules);
  assert.equal(selected(tsDecrement, decInner), "count--");
  assert.equal(
    selected(tsDecrement, expandSelection(tsDecrement, { anchor: decInner.from, head: decInner.to }, allRules)),
    "(count--)"
  );

  const urlInString = "```ts\nconst url = \"https://example.com\"; const value = fn(arg);\n```";
  assert.equal(selected(urlInString, expandSelection(urlInString, at(urlInString, "arg"), allRules)), "(arg)");

  const unlabeled = "```\n// don't break (\n# also don't break (\nconst value = fn(arg);\n```";
  assert.equal(selected(unlabeled, expandSelection(unlabeled, at(unlabeled, "arg"), allRules)), "(arg)");
});

test("handles slash comments conservatively in CSS preprocessors, JS regexes, and unlabeled code blocks", () => {
  const scssUrl = "```scss\n.x { background: url(https://cdn/a.png); color: rgb(arg); }\n```";
  assert.equal(selected(scssUrl, expandSelection(scssUrl, at(scssUrl, "arg"), allRules)), "(arg)");

  const lessProtocolRelative = "```less\n.x { background: url(//cdn/a.png); color: rgb(arg); }\n```";
  assert.equal(
    selected(lessProtocolRelative, expandSelection(lessProtocolRelative, at(lessProtocolRelative, "arg"), allRules)),
    "(arg)"
  );

  const scssValidComment = "```scss\n.x {\n  // }\n  color: red; // }\n  background: rgb(arg);\n}\n```";
  const scssPair = expandSelection(scssValidComment, at(scssValidComment, "arg"), allRules);
  assert.equal(selected(scssValidComment, scssPair), "(arg)");
  const scssLine = expandSelection(scssValidComment, { anchor: scssPair.from, head: scssPair.to }, allRules);
  assert.equal(selected(scssValidComment, scssLine), "  background: rgb(arg);");
  const scssBlockInner = expandSelection(scssValidComment, { anchor: scssLine.from, head: scssLine.to }, allRules);
  assert.equal(selected(scssValidComment, scssBlockInner), "\n  // }\n  color: red; // }\n  background: rgb(arg);\n");
  const scssBlockOuter = expandSelection(
    scssValidComment,
    { anchor: scssBlockInner.from, head: scssBlockInner.to },
    allRules
  );
  assert.equal(selected(scssValidComment, scssBlockOuter), "{\n  // }\n  color: red; // }\n  background: rgb(arg);\n}");

  const jsRegex = "```js\nconst re = /[//]/; const value = fn(arg);\n```";
  assert.equal(selected(jsRegex, expandSelection(jsRegex, at(jsRegex, "arg"), allRules)), "(arg)");

  const unlabeledFloorDiv = "```\nvalue = fn(a // b)\n```";
  const unlabeledInner = expandSelection(unlabeledFloorDiv, at(unlabeledFloorDiv, "b"), allRules);
  assert.equal(selected(unlabeledFloorDiv, unlabeledInner), "a // b");
  assert.equal(
    selected(
      unlabeledFloorDiv,
      expandSelection(unlabeledFloorDiv, { anchor: unlabeledInner.from, head: unlabeledInner.to }, allRules)
    ),
    "(a // b)"
  );

  const unlabeledLeadingSlash = "```\nfn(\n  // )\n  arg\n)\n```";
  const argLine = expandSelection(unlabeledLeadingSlash, at(unlabeledLeadingSlash, "arg"), allRules);
  assert.equal(selected(unlabeledLeadingSlash, argLine), "  arg");
  const callInner = expandSelection(unlabeledLeadingSlash, { anchor: argLine.from, head: argLine.to }, allRules);
  assert.equal(selected(unlabeledLeadingSlash, callInner), "\n  // )\n  arg\n");
  const callOuter = expandSelection(unlabeledLeadingSlash, { anchor: callInner.from, head: callInner.to }, allRules);
  assert.equal(selected(unlabeledLeadingSlash, callOuter), "(\n  // )\n  arg\n)");
});

test("applies language-aware hash comment rules for Bash, PHP, and YAML", () => {
  const bashParamLen = "```bash\necho ${#var} && echo (arg)\n```";
  const bashVarInner = expandSelection(bashParamLen, at(bashParamLen, "var"), allRules);
  assert.equal(selected(bashParamLen, bashVarInner), "#var");
  const bashVarOuter = expandSelection(bashParamLen, { anchor: bashVarInner.from, head: bashVarInner.to }, allRules);
  assert.equal(selected(bashParamLen, bashVarOuter), "{#var}");
  assert.equal(selected(bashParamLen, expandSelection(bashParamLen, at(bashParamLen, "arg"), allRules)), "(arg)");

  const bashValidComment = "```bash\nitems=(\n  one # )\n  two;# )\n)\n```";
  const bashTwoLine = expandSelection(bashValidComment, at(bashValidComment, "two"), allRules);
  assert.equal(selected(bashValidComment, bashTwoLine), "  two;# )");
  const bashArrayInner = expandSelection(
    bashValidComment,
    { anchor: bashTwoLine.from, head: bashTwoLine.to },
    allRules
  );
  assert.equal(selected(bashValidComment, bashArrayInner), "\n  one # )\n  two;# )\n");
  const bashArrayOuter = expandSelection(
    bashValidComment,
    { anchor: bashArrayInner.from, head: bashArrayInner.to },
    allRules
  );
  assert.equal(selected(bashValidComment, bashArrayOuter), "(\n  one # )\n  two;# )\n)");

  const phpAttr = "```php\n#[Route('/x')]\nfunction run($arg) { return ($arg); }\n```";
  const phpQuoted = expandSelection(phpAttr, at(phpAttr, "/x"), allRules);
  assert.equal(selected(phpAttr, phpQuoted), "'/x'");
  const phpCall = expandSelection(phpAttr, { anchor: phpQuoted.from, head: phpQuoted.to }, allRules);
  assert.equal(selected(phpAttr, phpCall), "('/x')");
  const phpAttrInner = expandSelection(phpAttr, { anchor: phpCall.from, head: phpCall.to }, allRules);
  assert.equal(selected(phpAttr, phpAttrInner), "Route('/x')");
  const phpAttrOuter = expandSelection(phpAttr, { anchor: phpAttrInner.from, head: phpAttrInner.to }, allRules);
  assert.equal(selected(phpAttr, phpAttrOuter), "[Route('/x')]");

  const phpValidComment = "```php\n$items = [\n  1, # ]\n  2,\n];\n```";
  const phpTwoLine = expandSelection(phpValidComment, at(phpValidComment, "2"), allRules);
  assert.equal(selected(phpValidComment, phpTwoLine), "  2,");
  const phpArrayInner = expandSelection(
    phpValidComment,
    { anchor: phpTwoLine.from, head: phpTwoLine.to },
    allRules
  );
  assert.equal(selected(phpValidComment, phpArrayInner), "\n  1, # ]\n  2,\n");
  const phpArrayOuter = expandSelection(
    phpValidComment,
    { anchor: phpArrayInner.from, head: phpArrayInner.to },
    allRules
  );
  assert.equal(selected(phpValidComment, phpArrayOuter), "[\n  1, # ]\n  2,\n]");

  const yamlUrl = "```yaml\nurls: [https://a/#x, https://b]\n```";
  const yamlInner = expandSelection(yamlUrl, at(yamlUrl, "https://b"), allRules);
  assert.equal(selected(yamlUrl, yamlInner), "https://a/#x, https://b");
  const yamlOuter = expandSelection(yamlUrl, { anchor: yamlInner.from, head: yamlInner.to }, allRules);
  assert.equal(selected(yamlUrl, yamlOuter), "[https://a/#x, https://b]");

  const yamlValidComment = "```yaml\nitems: [\n  one, # ]\n  two\n]\n```";
  const yamlTwoLine = expandSelection(yamlValidComment, at(yamlValidComment, "two"), allRules);
  assert.equal(selected(yamlValidComment, yamlTwoLine), "  two");
  const yamlListInner = expandSelection(
    yamlValidComment,
    { anchor: yamlTwoLine.from, head: yamlTwoLine.to },
    allRules
  );
  assert.equal(selected(yamlValidComment, yamlListInner), "\n  one, # ]\n  two\n");
  const yamlListOuter = expandSelection(
    yamlValidComment,
    { anchor: yamlListInner.from, head: yamlListInner.to },
    allRules
  );
  assert.equal(selected(yamlValidComment, yamlListOuter), "[\n  one, # ]\n  two\n]");
});

test("handles repeated unclosed block comments in linear time without O(N^2) degradation or breaking subsequent pairs", () => {
  // Guards against O(N^2) rescanning when many unclosed block-comment openers precede valid pairs.
  const startMs = performance.now();
  const manyUnclosedTs = "```ts\n" + "/* ".repeat(5000) + "\nconst value = fn(arg);\n```";
  assert.equal(selected(manyUnclosedTs, expandSelection(manyUnclosedTs, at(manyUnclosedTs, "arg"), allRules)), "(arg)");

  const manyUnclosedRust = "```rust\n" + "/* ".repeat(5000) + "/* inner ( */ fn run(arg) {}\n```";
  assert.equal(
    selected(manyUnclosedRust, expandSelection(manyUnclosedRust, at(manyUnclosedRust, "arg"), allRules)),
    "(arg)"
  );

  const manyUnclosedHaskell = "```haskell\n" + "{- ".repeat(5000) + "{- inner ( -} f (arg)\n```";
  assert.equal(
    selected(manyUnclosedHaskell, expandSelection(manyUnclosedHaskell, at(manyUnclosedHaskell, "arg"), allRules)),
    "(arg)"
  );

  // Unclosed Haskell `{-` must NOT push `{` onto bracketStack (prevents O(N^2) unmatched-closer scans)
  const manyUnclosedHaskellUnmatched =
    "```haskell\n" + "{- ".repeat(5000) + ") ".repeat(5000) + "f (arg)\n```";
  assert.equal(
    selected(
      manyUnclosedHaskellUnmatched,
      expandSelection(manyUnclosedHaskellUnmatched, at(manyUnclosedHaskellUnmatched, "arg"), allRules)
    ),
    "(arg)"
  );

  // Multi-line Lua unclosed `--[[` (one per line so skipToLineEnd does not bypass repeated checks)
  const manyUnclosedLua = "```lua\n" + "--[[\n".repeat(3000) + "local x = fn(arg)\n```";
  assert.equal(selected(manyUnclosedLua, expandSelection(manyUnclosedLua, at(manyUnclosedLua, "arg"), allRules)), "(arg)");

  // Distinct Lua `=` levels (`--[=[`, `--[==[`, ...) also stay sub-quadratic
  const distinctLuaLevels =
    "```lua\n" +
    Array.from({ length: 400 }, (_, i) => `--[${"=".repeat(i + 1)}[`).join("\n") +
    "\nlocal x = fn(arg)\n```";
  assert.equal(
    selected(distinctLuaLevels, expandSelection(distinctLuaLevels, at(distinctLuaLevels, "arg"), allRules)),
    "(arg)"
  );

  // All repeated unclosed-comment scans combined should stay well under 250ms (O(N), not O(N^2))
  assert.ok(performance.now() - startMs < 250);
});

test("handles CSS preprocessor url( //...) spacing, Pandoc fence attributes, and MySQL/Haskell/Lua/Nix/Rust/Swift comments", () => {
  // 1. CSS preprocessors: `url( //...)` / `URL( //...)` with spaces or tabs after `(` is not a `//` line comment,
  // while `calc( // ...`, `fn( // ...`, and SCSS map `$m: ( // ...` REMAIN line comments
  for (const lang of ["scss", "less", "sass", "stylus"]) {
    const scssUrl = `\`\`\`${lang}\n.x { background: url( //cdn/a.png ); color: rgb(arg); }\n\`\`\``;
    assert.equal(selected(scssUrl, expandSelection(scssUrl, at(scssUrl, "arg"), allRules)), "(arg)");

    const scssUpperUrl = `\`\`\`${lang}\n.x { background: URL(\t //cdn/a.png ); color: rgb(arg); }\n\`\`\``;
    assert.equal(selected(scssUpperUrl, expandSelection(scssUpperUrl, at(scssUpperUrl, "arg"), allRules)), "(arg)");

    for (const commentSnippet of [
      `$v: fn(\n  // unmatched )\n  arg\n);`,
      `$w: calc( // unmatched )\n  arg\n);`,
      `$m: ( // unmatched )\n  a: arg\n);`
    ]) {
      const doc = `\`\`\`${lang}\n${commentSnippet}\n\`\`\``;
      const argLine = expandSelection(doc, at(doc, "arg"), allRules);
      const callInner = expandSelection(doc, { anchor: argLine.from, head: argLine.to }, allRules);
      const callOuter = expandSelection(doc, { anchor: callInner.from, head: callInner.to }, allRules);
      const expectedOuter = commentSnippet.slice(commentSnippet.indexOf("("), commentSnippet.lastIndexOf(")") + 1);
      assert.equal(selected(doc, callOuter), expectedOuter);
    }
  }

  // 2. Pandoc fence info attributes: `{.python}`, `{.sourceCode .python}`, `{ts}`, `{#id .rust .numberLines}`,
  // `{r, echo=FALSE}`, quoted attrs with `}` and escaped quotes, `echo = FALSE`, `{=html}`, `{.c++}`, `{.c#}`, `{}`
  for (const pythonInfo of [
    "{.python}",
    "{ .python }",
    "{.sourceCode .python}",
    "{.lineAnchors .python}",
    "{.language-python}",
    '{title="fn() { return 1; }" .python}',
    '{title ="fn() { return 1; }" .python}',
    "python {linenos=true}"
  ]) {
    const doc = `\`\`\`${pythonInfo}\nx = 1 # unmatched (\ny = fn(arg)\n\`\`\``;
    assert.equal(
      selected(doc, expandSelection(doc, at(doc, "arg"), allRules)),
      "(arg)",
      `failed for info string: ${pythonInfo}`
    );
  }

  for (const rustInfo of [
    '{#fig1 .numberLines .rust title="my python example"}',
    '{.sourceCode .numberLines .rust}',
    '{title="say \\"hello\\" .python" .rust}'
  ]) {
    const doc = `\`\`\`${rustInfo}\n/* outer /* inner ) */ still ) */\nlet x = fn(arg);\n\`\`\``;
    assert.equal(
      selected(doc, expandSelection(doc, at(doc, "arg"), allRules)),
      "(arg)",
      `failed for info string: ${rustInfo}`
    );
  }

  for (const tsInfo of ["{ts}", '{title="say \\"hi\\"" ts}', "{.c++}", "{.c#}"]) {
    const doc = `\`\`\`${tsInfo}\nconst a = 1; // unmatched (\nconst b = fn(arg);\n\`\`\``;
    assert.equal(
      selected(doc, expandSelection(doc, at(doc, "arg"), allRules)),
      "(arg)",
      `failed for info string: ${tsInfo}`
    );
  }

  for (const rInfo of ["{r, echo=FALSE}", "{echo = FALSE, r}"]) {
    const doc = `\`\`\`${rInfo}\nx <- 1 # unmatched (\ny <- fn(arg)\n\`\`\``;
    assert.equal(selected(doc, expandSelection(doc, at(doc, "arg"), allRules)), "(arg)");
  }

  for (const emptyLikeInfo of ["{.numberLines}", "{.sourceCode}", "{=html}", "{}"]) {
    const doc = `\`\`\`${emptyLikeInfo}\n// (\nfn(arg)\n\`\`\``;
    assert.equal(
      selected(doc, expandSelection(doc, at(doc, "arg"), allRules)),
      "(arg)",
      `failed for unlabeled-fallback info: ${emptyLikeInfo}`
    );
  }

  // 3. MySQL / MariaDB `#` line comments
  for (const lang of ["mysql", "mariadb"]) {
    const doc = `\`\`\`${lang}\nSELECT 1 # unmatched (\nFROM t WHERE id = fn(arg);\n\`\`\``;
    assert.equal(selected(doc, expandSelection(doc, at(doc, "arg"), allRules)), "(arg)");
  }

  // 4. Nix `/* ... */` block comments (in addition to `#` line comments)
  const nixBlock = "```nix\nlet\n  /* unmatched (\n     and 'quote */\n  x = (arg);\nin x\n```";
  assert.equal(selected(nixBlock, expandSelection(nixBlock, at(nixBlock, "arg"), allRules)), "(arg)");

  // 5. Haskell / Agda / Idris nested `{- ... -}` block comments, `--` line comments, and unclosed `{-` safety
  const haskellNested = "```haskell\n{- outer {- inner ) -} still unmatched ( -}\nf = (arg)\n```";
  assert.equal(
    selected(haskellNested, expandSelection(haskellNested, at(haskellNested, "arg"), allRules)),
    "(arg)"
  );

  // Overlapping nested tokens `{-{-}-}` and unclosed `{-}` must not mispair `{` with `}`
  const haskellOverlap = "```haskell\n{-{-}-} {-}\nf = (arg)\n```";
  assert.equal(
    selected(haskellOverlap, expandSelection(haskellOverlap, at(haskellOverlap, "arg"), allRules)),
    "(arg)"
  );

  const haskellUnclosedBrace = "```haskell\n{- unclosed\nx = fn(arg)\n}\n```";
  const hsArg = expandSelection(haskellUnclosedBrace, at(haskellUnclosedBrace, "arg"), allRules);
  assert.equal(selected(haskellUnclosedBrace, hsArg), "(arg)");
  const hsLine = expandSelection(haskellUnclosedBrace, { anchor: hsArg.from, head: hsArg.to }, allRules);
  assert.equal(selected(haskellUnclosedBrace, hsLine), "x = fn(arg)");
  const hsContent = expandSelection(haskellUnclosedBrace, { anchor: hsLine.from, head: hsLine.to }, allRules);
  assert.equal(selected(haskellUnclosedBrace, hsContent), "{- unclosed\nx = fn(arg)\n}");

  for (const lang of ["agda", "idris"]) {
    const dashDoc = `\`\`\`${lang}\nf = (\n  -- unmatched )\n  arg\n)\n\`\`\``;
    const argLine = expandSelection(dashDoc, at(dashDoc, "arg"), allRules);
    const inner = expandSelection(dashDoc, { anchor: argLine.from, head: argLine.to }, allRules);
    const outer = expandSelection(dashDoc, { anchor: inner.from, head: inner.to }, allRules);
    assert.equal(selected(dashDoc, outer), "(\n  -- unmatched )\n  arg\n)");
  }

  // 6. Lua `--[[ ... ]]` and `--[=[ ... ]=]` block comments (plus overlapping `]==]==]`)
  const luaBlock = "```lua\n--[[\n  unmatched (\n  and 'quote\n]]\nlocal x = fn(arg)\n```";
  assert.equal(selected(luaBlock, expandSelection(luaBlock, at(luaBlock, "arg"), allRules)), "(arg)");

  const luaEqBlock = "```lua\n--[=[\n  contains ]] and unmatched (\n]=]\nlocal x = fn(arg)\n```";
  assert.equal(selected(luaEqBlock, expandSelection(luaEqBlock, at(luaEqBlock, "arg"), allRules)), "(arg)");

  // 7. Swift, Rust, and Kotlin nested `/* ... */` block comments (plus overlapping `/*/` and `*/*/`)
  for (const lang of ["swift", "rs", "kt", "kotlin"]) {
    const doc = `\`\`\`${lang}\n/*/*/ /* outer /* inner ) */ unmatched ( */\nlet x = fn(arg)\n\`\`\``;
    assert.equal(selected(doc, expandSelection(doc, at(doc, "arg"), allRules)), "(arg)");
  }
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

test("isolates inline code spans from same-line Markdown delimiters and quotes", () => {
  const noBoundaryRules: SelectionRules = { ...allRules, whitespace: false, punctuation: false };

  const spacedText = "Use `a * b` and `c * d` here";
  const spacedMiddle = at(spacedText, "and");
  assert.equal(selected(spacedText, expandSelection(spacedText, spacedMiddle, noBoundaryRules)), spacedText);

  const tightText = "Use `a*b` and `c*d` here";
  const tightMiddle = at(tightText, "and");
  assert.equal(selected(tightText, expandSelection(tightText, tightMiddle, noBoundaryRules)), tightText);

  const separated = "Use `a*b` foo and bar `c*d` here";
  const separatedMiddle = at(separated, "and");
  const separatedNext = expandSelection(separated, separatedMiddle, allRules);
  const separatedLine = expandSelection(
    separated,
    { anchor: separatedNext.from, head: separatedNext.to },
    allRules
  );
  assert.equal(selected(separated, separatedNext), " and ");
  assert.equal(selected(separated, separatedLine), separated);

  const boldCode = "Use `**a` foo and bar `b**` here";
  const boldMiddle = at(boldCode, "and");
  const boldNext = expandSelection(boldCode, boldMiddle, allRules);
  const boldLine = expandSelection(boldCode, { anchor: boldNext.from, head: boldNext.to }, allRules);
  assert.equal(selected(boldCode, boldNext), " and ");
  assert.equal(selected(boldCode, boldLine), boldCode);

  const inside = at(spacedText, "b");
  const innerCode = expandSelection(spacedText, inside, allRules);
  const outerCode = expandSelection(spacedText, { anchor: innerCode.from, head: innerCode.to }, allRules);
  assert.equal(selected(spacedText, innerCode), "a * b");
  assert.equal(selected(spacedText, outerCode), "`a * b`");

  const wrappedEmphasis = "See *italic `a*b` text* end";
  const italicWord = at(wrappedEmphasis, "italic");
  const emphasisInner = expandSelection(wrappedEmphasis, italicWord, allRules);
  const emphasisOuter = expandSelection(
    wrappedEmphasis,
    { anchor: emphasisInner.from, head: emphasisInner.to },
    allRules
  );
  assert.equal(selected(wrappedEmphasis, emphasisInner), "italic `a*b` text");
  assert.equal(selected(wrappedEmphasis, emphasisOuter), "*italic `a*b` text*");

  const quoted = "Say \"hello `\"` world\" now";
  const quoteWord = at(quoted, "hello");
  const quoteInner = expandSelection(quoted, quoteWord, allRules);
  const quoteOuter = expandSelection(quoted, { anchor: quoteInner.from, head: quoteInner.to }, allRules);
  assert.equal(selected(quoted, quoteInner), "hello `\"` world");
  assert.equal(selected(quoted, quoteOuter), "\"hello `\"` world\"");
});

test("isolates inline code spans from asymmetric bracket pairing", () => {
  const text = "Type `(` to open a group (hello world).";
  const hello = at(text, "hello");
  const groupInner = expandSelection(text, hello, allRules);
  const groupOuter = expandSelection(text, { anchor: groupInner.from, head: groupInner.to }, allRules);
  assert.equal(selected(text, groupInner), "hello world");
  assert.equal(selected(text, groupOuter), "(hello world)");

  const openWord = at(text, "open");
  const openWithSpaces = expandSelection(text, openWord, allRules);
  const openLine = expandSelection(text, { anchor: openWithSpaces.from, head: openWithSpaces.to }, allRules);
  assert.equal(selected(text, openWithSpaces), " open ");
  assert.equal(selected(text, openLine), text);

  const nestedOpen = "Wrap (prefix `(` suffix) cleanly.";
  const prefix = at(nestedOpen, "prefix");
  const nestedOpenInner = expandSelection(nestedOpen, prefix, allRules);
  const nestedOpenOuter = expandSelection(
    nestedOpen,
    { anchor: nestedOpenInner.from, head: nestedOpenInner.to },
    allRules
  );
  assert.equal(selected(nestedOpen, nestedOpenInner), "prefix `(` suffix");
  assert.equal(selected(nestedOpen, nestedOpenOuter), "(prefix `(` suffix)");

  const nestedClose = "Wrap (prefix `)` suffix) cleanly.";
  const suffix = at(nestedClose, "suffix");
  const nestedCloseInner = expandSelection(nestedClose, suffix, allRules);
  const nestedCloseOuter = expandSelection(
    nestedClose,
    { anchor: nestedCloseInner.from, head: nestedCloseInner.to },
    allRules
  );
  assert.equal(selected(nestedClose, nestedCloseInner), "prefix `)` suffix");
  assert.equal(selected(nestedClose, nestedCloseOuter), "(prefix `)` suffix)");
});

test("isolates inline code spans from LaTeX detection", () => {
  const text = "Use `$$` to start math, and `$$` to end it.";
  const startWord = at(text, "start");
  const withSpaces = expandSelection(text, startWord, allRules);
  const line = expandSelection(text, { anchor: withSpaces.from, head: withSpaces.to }, allRules);
  assert.equal(selected(text, withSpaces), " start ");
  assert.equal(selected(text, line), text);

  const inlineDollar = "Use `$` for inline math, like $a + b$ here.";
  const inlineWord = at(inlineDollar, "inline");
  const inlineWithSpaces = expandSelection(inlineDollar, inlineWord, allRules);
  assert.equal(selected(inlineDollar, inlineWithSpaces), " inline ");

  const mathContent = at(inlineDollar, "a + b");
  const mathOuter = expandSelection(inlineDollar, mathContent, allRules);
  assert.equal(selected(inlineDollar, mathOuter), "$a + b$");

  const blockAfterCode = "Use `$$` to write $$x + y$$ in Markdown.";
  const blockContent = at(blockAfterCode, "x + y");
  const blockOuter = expandSelection(blockAfterCode, blockContent, allRules);
  assert.equal(selected(blockAfterCode, blockOuter), "$$x + y$$");

  const multilineInlineCodeMath = "Start with `$$` here.\n\nMiddle text.\n\nEnd with `$$` here.";
  const middleWord = at(multilineInlineCodeMath, "Middle");
  const middleWithSpace = expandSelection(multilineInlineCodeMath, middleWord, allRules);
  const middleLine = expandSelection(
    multilineInlineCodeMath,
    { anchor: middleWithSpace.from, head: middleWithSpace.to },
    allRules
  );
  assert.equal(selected(multilineInlineCodeMath, middleLine), "Middle text.");

  const inlineCodeLatexEnv = "Use `\\[` and `\\begin{equation}` to open math.\n\nNext paragraph.";
  const nextWord = at(inlineCodeLatexEnv, "Next");
  const nextWithSpace = expandSelection(inlineCodeLatexEnv, nextWord, allRules);
  const nextLine = expandSelection(
    inlineCodeLatexEnv,
    { anchor: nextWithSpace.from, head: nextWithSpace.to },
    allRules
  );
  assert.equal(selected(inlineCodeLatexEnv, nextWithSpace), "Next ");
  assert.equal(selected(inlineCodeLatexEnv, nextLine), "Next paragraph.");
});

test("supports local pairing inside inline code spans and multi-backtick spans", () => {
  const localPairs = "Call `fn(\"hello\")` and `other(x)` here";
  const hello = at(localPairs, "hello");
  const quoted = expandSelection(localPairs, hello, allRules);
  const parens = expandSelection(localPairs, { anchor: quoted.from, head: quoted.to }, allRules);
  const innerCode = expandSelection(localPairs, { anchor: parens.from, head: parens.to }, allRules);
  const outerCode = expandSelection(localPairs, { anchor: innerCode.from, head: innerCode.to }, allRules);
  assert.equal(selected(localPairs, quoted), "\"hello\"");
  assert.equal(selected(localPairs, parens), "(\"hello\")");
  assert.equal(selected(localPairs, innerCode), "fn(\"hello\")");
  assert.equal(selected(localPairs, outerCode), "`fn(\"hello\")`");

  const unmatchedAcross = "Use `fn(a` and `b)` here";
  const arg = at(unmatchedAcross, "a", 0);
  const innerUnmatched = expandSelection(unmatchedAcross, arg, allRules);
  const outerUnmatched = expandSelection(
    unmatchedAcross,
    { anchor: innerUnmatched.from, head: innerUnmatched.to },
    allRules
  );
  assert.equal(selected(unmatchedAcross, innerUnmatched), "fn(a");
  assert.equal(selected(unmatchedAcross, outerUnmatched), "`fn(a`");

  const noBoundaryRules: SelectionRules = { ...allRules, whitespace: false, punctuation: false };

  const multiBacktick = "Use ``a `b` *c`` and ``d* e`` here";
  const between = at(multiBacktick, "and");
  assert.equal(selected(multiBacktick, expandSelection(multiBacktick, between, noBoundaryRules)), multiBacktick);

  const tripleInline = "```a*b``` and ```c*d```";
  const tripleMiddle = at(tripleInline, "and");
  assert.equal(selected(tripleInline, expandSelection(tripleInline, tripleMiddle, noBoundaryRules)), tripleInline);

  const doubleBacktick = "Use ``a `b` c`` here";
  const innerB = at(doubleBacktick, "b");
  const doubleInner = expandSelection(doubleBacktick, innerB, allRules);
  const doubleOuter = expandSelection(
    doubleBacktick,
    { anchor: doubleInner.from, head: doubleInner.to },
    allRules
  );
  assert.equal(selected(doubleBacktick, doubleInner), "a `b` c");
  assert.equal(selected(doubleBacktick, doubleOuter), "``a `b` c``");
});

test("handles multi-line inline code spans and paragraph boundaries without leaking backticks", () => {
  const noBoundaryRules: SelectionRules = { ...allRules, whitespace: false, punctuation: false };

  const multilineSpanMath = "Use `$$\nto start math` and `$$` to end it.";
  const andWord = at(multilineSpanMath, "and");
  assert.equal(
    selected(multilineSpanMath, expandSelection(multilineSpanMath, andWord, noBoundaryRules)),
    "to start math` and `$$` to end it."
  );

  const insideSpan = at(multilineSpanMath, "start");
  const spanInner = expandSelection(multilineSpanMath, insideSpan, allRules);
  const spanOuter = expandSelection(
    multilineSpanMath,
    { anchor: spanInner.from, head: spanInner.to },
    allRules
  );
  assert.equal(selected(multilineSpanMath, spanInner), "$$\nto start math");
  assert.equal(selected(multilineSpanMath, spanOuter), "`$$\nto start math`");

  const unclosedParaLatex = "First paragraph with `unclosed\n\nSecond `$$` and `$$` here";
  const paraLatexAnd = at(unclosedParaLatex, "and");
  assert.equal(
    selected(unclosedParaLatex, expandSelection(unclosedParaLatex, paraLatexAnd, noBoundaryRules)),
    "Second `$$` and `$$` here"
  );

  const unclosedParaDelimiters = "First paragraph with `unclosed\n\nSecond `a * b` and `c * d` here";
  const paraDelimsAnd = at(unclosedParaDelimiters, "and");
  assert.equal(
    selected(unclosedParaDelimiters, expandSelection(unclosedParaDelimiters, paraDelimsAnd, noBoundaryRules)),
    "Second `a * b` and `c * d` here"
  );
});

test("preserves LaTeX math containing backticks while isolating dollar signs inside inline code", () => {
  const noBoundaryRules: SelectionRules = { ...allRules, whitespace: false, punctuation: false };

  const inlineMathWithBackticks = "Formula $a `b` c$ here.";
  const inlineVarA = at(inlineMathWithBackticks, "a", 1);
  const inlineInner = expandSelection(inlineMathWithBackticks, inlineVarA, allRules);
  const inlineOuter = expandSelection(
    inlineMathWithBackticks,
    { anchor: inlineInner.from, head: inlineInner.to },
    allRules
  );
  assert.equal(selected(inlineMathWithBackticks, inlineInner), "a `b` c");
  assert.equal(selected(inlineMathWithBackticks, inlineOuter), "$a `b` c$");

  const displayMathWithBackticks = "Block $$a `b` c$$ here.";
  const displayVarA = at(displayMathWithBackticks, "a");
  const displayInner = expandSelection(displayMathWithBackticks, displayVarA, allRules);
  const displayOuter = expandSelection(
    displayMathWithBackticks,
    { anchor: displayInner.from, head: displayInner.to },
    allRules
  );
  assert.equal(selected(displayMathWithBackticks, displayInner), "a `b` c");
  assert.equal(selected(displayMathWithBackticks, displayOuter), "$$a `b` c$$");

  const inlineCodeDollars = "Use `$` and `$` here.";
  const betweenDollars = at(inlineCodeDollars, "and");
  assert.equal(
    selected(inlineCodeDollars, expandSelection(inlineCodeDollars, betweenDollars, noBoundaryRules)),
    inlineCodeDollars
  );
});

test("flushes inline code runs at list, blockquote, and setext/thematic-break boundaries", () => {
  const noBoundaryRules: SelectionRules = { ...allRules, whitespace: false, punctuation: false };

  // List item boundary: unclosed backtick in item 1 must not pair across into item 2
  const listBoundary = "- `foo\n- bar $x$ and `y`";
  assert.equal(
    selected(listBoundary, expandSelection(listBoundary, at(listBoundary, "x"), allRules)),
    "$x$"
  );
  assert.equal(
    selected(listBoundary, expandSelection(listBoundary, at(listBoundary, "y"), allRules)),
    "`y`"
  );
  // Also verify findInlineCodeSpansInScope flushes at list boundaries when paragraph scope spans both items
  const listBoundaryNoList: SelectionRules = { ...allRules, list: false };
  assert.equal(
    selected(listBoundary, expandSelection(listBoundary, at(listBoundary, "y"), listBoundaryNoList)),
    "`y`"
  );

  // Blockquote boundary: unclosed backtick before quote must not mask emphasis or math inside quote
  const quoteBoundary = "para `a\n> quote *em* and $x$ with `b";
  assert.equal(
    selected(quoteBoundary, expandSelection(quoteBoundary, at(quoteBoundary, "x"), allRules)),
    "$x$"
  );
  assert.equal(
    selected(quoteBoundary, expandSelection(quoteBoundary, at(quoteBoundary, "em"), allRules)),
    "*em*"
  );

  // Setext underline / thematic break boundary
  const setextBoundary = "Head `a\n---\npara *em* and $x$ with `b";
  assert.equal(
    selected(setextBoundary, expandSelection(setextBoundary, at(setextBoundary, "x"), allRules)),
    "$x$"
  );
  assert.equal(
    selected(setextBoundary, expandSelection(setextBoundary, at(setextBoundary, "em"), allRules)),
    "*em*"
  );

  // Valid multi-line inline code span inside a blockquote still works
  const multilineInQuote = "> Use `$$\n> to start` and `$$`";
  const quoteStartInner = expandSelection(multilineInQuote, at(multilineInQuote, "start"), allRules);
  const quoteStartOuter = expandSelection(
    multilineInQuote,
    { anchor: quoteStartInner.from, head: quoteStartInner.to },
    allRules
  );
  assert.equal(selected(multilineInQuote, quoteStartInner), "$$\n> to start");
  assert.equal(selected(multilineInQuote, quoteStartOuter), "`$$\n> to start`");
  const quoteLineContent = expandSelection(multilineInQuote, at(multilineInQuote, "and"), noBoundaryRules);
  assert.equal(selected(multilineInQuote, quoteLineContent), "to start` and `$$`");
  assert.equal(
    selected(
      multilineInQuote,
      expandSelection(
        multilineInQuote,
        { anchor: quoteLineContent.from, head: quoteLineContent.to },
        noBoundaryRules
      )
    ),
    "> to start` and `$$`"
  );

  // Valid multi-line inline code span inside a single list item continuation still works
  // even when preceded by a sibling list item with an unclosed backtick
  const multilineInListItem = "- `unclosed\n- Use `$$\n  to start` and `$$`";
  const listStartInner = expandSelection(multilineInListItem, at(multilineInListItem, "start"), allRules);
  const listStartOuter = expandSelection(
    multilineInListItem,
    { anchor: listStartInner.from, head: listStartInner.to },
    listBoundaryNoList
  );
  assert.equal(selected(multilineInListItem, listStartInner), "$$\n  to start");
  assert.equal(selected(multilineInListItem, listStartOuter), "`$$\n  to start`");
  assert.equal(
    selected(
      multilineInListItem,
      expandSelection(multilineInListItem, at(multilineInListItem, "and"), noBoundaryRules)
    ),
    "  to start` and `$$`"
  );

  // CommonMark lazy blockquote continuation preserves multi-line inline code span
  const lazyQuoteCode = "> Note that `$x$\nis inline code` here.";
  const lazyQuoteInner = expandSelection(lazyQuoteCode, at(lazyQuoteCode, "x"), noBoundaryRules);
  const lazyQuoteOuter = expandSelection(
    lazyQuoteCode,
    { anchor: lazyQuoteInner.from, head: lazyQuoteInner.to },
    noBoundaryRules
  );
  assert.equal(selected(lazyQuoteCode, lazyQuoteInner), "$x$\nis inline code");
  assert.equal(selected(lazyQuoteCode, lazyQuoteOuter), "`$x$\nis inline code`");

  // Mid-paragraph non-interrupting ordered list numbers (2., 10.) do not split inline code spans
  const noBoundaryNoList: SelectionRules = { ...noBoundaryRules, list: false };
  const nonInterruptingTwo = "The steps are `first\n2. $x$ second` done.";
  // Must not treat $x$ as LaTeX math (even with allRules)
  assert.notEqual(
    selected(nonInterruptingTwo, expandSelection(nonInterruptingTwo, at(nonInterruptingTwo, "x"), allRules)),
    "$x$"
  );
  const nonInterruptingTwoInner = expandSelection(
    nonInterruptingTwo,
    at(nonInterruptingTwo, "x"),
    noBoundaryNoList
  );
  const nonInterruptingTwoOuter = expandSelection(
    nonInterruptingTwo,
    { anchor: nonInterruptingTwoInner.from, head: nonInterruptingTwoInner.to },
    noBoundaryNoList
  );
  assert.equal(selected(nonInterruptingTwo, nonInterruptingTwoInner), "first\n2. $x$ second");
  assert.equal(selected(nonInterruptingTwo, nonInterruptingTwoOuter), "`first\n2. $x$ second`");

  const nonInterruptingTen = "The steps are `first\n10. $x$ second` done.";
  assert.notEqual(
    selected(nonInterruptingTen, expandSelection(nonInterruptingTen, at(nonInterruptingTen, "x"), allRules)),
    "$x$"
  );
  const nonInterruptingTenInner = expandSelection(
    nonInterruptingTen,
    at(nonInterruptingTen, "first"),
    allRules
  );
  const nonInterruptingTenOuter = expandSelection(
    nonInterruptingTen,
    { anchor: nonInterruptingTenInner.from, head: nonInterruptingTenInner.to },
    allRules
  );
  assert.equal(selected(nonInterruptingTen, nonInterruptingTenInner), "first\n10. $x$ second");
  assert.equal(selected(nonInterruptingTen, nonInterruptingTenOuter), "`first\n10. $x$ second`");

  // Ordered list sibling items still flush at item boundaries
  const orderedListBoundary = "1. `foo\n2. bar $x$ and `y`";
  assert.equal(
    selected(orderedListBoundary, expandSelection(orderedListBoundary, at(orderedListBoundary, "x"), allRules)),
    "$x$"
  );
  assert.equal(
    selected(
      orderedListBoundary,
      expandSelection(orderedListBoundary, at(orderedListBoundary, "y"), listBoundaryNoList)
    ),
    "`y`"
  );

  const orderedListFromTwo = "2. `foo\n3. bar $x$ and `y`";
  assert.equal(
    selected(orderedListFromTwo, expandSelection(orderedListFromTwo, at(orderedListFromTwo, "x"), allRules)),
    "$x$"
  );
  assert.equal(
    selected(
      orderedListFromTwo,
      expandSelection(orderedListFromTwo, at(orderedListFromTwo, "y"), listBoundaryNoList)
    ),
    "`y`"
  );

  // Interrupting unordered and 1. list items flush an unclosed backtick from a preceding paragraph
  const paraToBullet = "para `a\n- item $x$ and `b`";
  assert.equal(
    selected(paraToBullet, expandSelection(paraToBullet, at(paraToBullet, "x"), allRules)),
    "$x$"
  );
  assert.equal(
    selected(paraToBullet, expandSelection(paraToBullet, at(paraToBullet, "b"), listBoundaryNoList)),
    "`b`"
  );

  // CRLF thematic breaks (*** and ___) flush preceding unclosed backticks
  const crlfAsterisks = "Head `a\r\n***\r\npara *em* and $x$ with `b";
  assert.equal(
    selected(crlfAsterisks, expandSelection(crlfAsterisks, at(crlfAsterisks, "x"), allRules)),
    "$x$"
  );
  assert.equal(
    selected(crlfAsterisks, expandSelection(crlfAsterisks, at(crlfAsterisks, "em"), allRules)),
    "*em*"
  );

  const crlfUnderscores = "Head `a\r\n___\r\npara *em* and $x$ with `b";
  assert.equal(
    selected(crlfUnderscores, expandSelection(crlfUnderscores, at(crlfUnderscores, "x"), allRules)),
    "$x$"
  );
  assert.equal(
    selected(crlfUnderscores, expandSelection(crlfUnderscores, at(crlfUnderscores, "em"), allRules)),
    "*em*"
  );
});

test("refines inline code span flush on quote depth drop, list continuations, HTML/indented/table blocks, and lazy list spans", () => {
  const noBoundaryRules: SelectionRules = { ...allRules, whitespace: false, punctuation: false };

  // 1. Blockquote depth drop into non-1 ordered list, empty list item, HTML block, or GFM table flushes
  const dropToNonOneList = ">> foo `a\n2. bar $x$ and `b";
  assert.equal(
    selected(dropToNonOneList, expandSelection(dropToNonOneList, at(dropToNonOneList, "x"), allRules)),
    "$x$"
  );

  const dropToEmptyList = ">> foo `a\n+ \nbar $x$ and `b";
  assert.equal(
    selected(dropToEmptyList, expandSelection(dropToEmptyList, at(dropToEmptyList, "x"), allRules)),
    "$x$"
  );

  const dropToHtmlBlock = ">> foo `a\n<div>block</div>\n\nbar $x$ and `b";
  assert.equal(
    selected(dropToHtmlBlock, expandSelection(dropToHtmlBlock, at(dropToHtmlBlock, "x"), allRules)),
    "$x$"
  );

  const dropToPlainLazy = ">> foo `$x$\nbar` baz";
  assert.notEqual(
    selected(dropToPlainLazy, expandSelection(dropToPlainLazy, at(dropToPlainLazy, "x"), allRules)),
    "$x$"
  );
  assert.equal(
    selected(dropToPlainLazy, expandSelection(dropToPlainLazy, at(dropToPlainLazy, "x"), noBoundaryRules)),
    "$x$\nbar"
  );

  // 2. Indented continuation line inside a list item starting with non-1 ordered number (2.) does NOT flush
  const listContinuationNonOne = "- foo `a\n  2. bar $x$ and `b";
  assert.notEqual(
    selected(
      listContinuationNonOne,
      expandSelection(listContinuationNonOne, at(listContinuationNonOne, "x"), allRules)
    ),
    "$x$"
  );
  const contInner = expandSelection(listContinuationNonOne, at(listContinuationNonOne, "x"), noBoundaryRules);
  assert.equal(selected(listContinuationNonOne, contInner), "a\n  2. bar $x$ and ");

  // Nested interrupting bullet / 1. list item inside a list item DOES flush
  const nestedBulletFlush = "- foo `a\n  - nested $x$ and `b";
  assert.equal(
    selected(nestedBulletFlush, expandSelection(nestedBulletFlush, at(nestedBulletFlush, "x"), allRules)),
    "$x$"
  );

  // 3. Paragraph continuation indented by >= 4 spaces with a list marker does NOT flush
  const fourSpaceListInPara = "para `a\n    - item $x$ and `b";
  assert.notEqual(
    selected(fourSpaceListInPara, expandSelection(fourSpaceListInPara, at(fourSpaceListInPara, "x"), allRules)),
    "$x$"
  );
  const fourSpaceInner = expandSelection(
    fourSpaceListInPara,
    at(fourSpaceListInPara, "x"),
    { ...noBoundaryRules, list: false }
  );
  assert.equal(selected(fourSpaceListInPara, fourSpaceInner), "a\n    - item $x$ and ");

  // 4a. HTML blocks (comment, <script>, <div>) flush preceding unclosed backticks and do not leak
  const htmlCommentBoundary = "para `a\n<!-- comment `b -->\nbar $x$ and `c";
  assert.equal(
    selected(htmlCommentBoundary, expandSelection(htmlCommentBoundary, at(htmlCommentBoundary, "x"), allRules)),
    "$x$"
  );

  const htmlDivBoundary = "para `a\n<div>\n  raw `b\n</div>\n\nbar $x$ and `c";
  assert.equal(
    selected(htmlDivBoundary, expandSelection(htmlDivBoundary, at(htmlDivBoundary, "x"), allRules)),
    "$x$"
  );

  // 4b. 4-space indented code block at block start does not leak backtick into following paragraph
  const indentedCodeBoundary = "    const s = `unclosed\npara $x$ and `b";
  assert.equal(
    selected(
      indentedCodeBoundary,
      expandSelection(indentedCodeBoundary, at(indentedCodeBoundary, "x"), allRules)
    ),
    "$x$"
  );

  // 4c. GFM table interrupts paragraph and isolates rows from cross-row backtick leakage
  const tableBoundary = "para `a\n| Col 1 | Col 2 |\n| --- | --- |\n| `row1 | cell |\n| $x$ | `row2 |";
  assert.equal(
    selected(tableBoundary, expandSelection(tableBoundary, at(tableBoundary, "x"), allRules)),
    "$x$"
  );
  const tableInlineCode = "| Col 1 | Col 2 |\n| --- | --- |\n| `foo` | bar |";
  assert.equal(
    selected(tableInlineCode, expandSelection(tableInlineCode, at(tableInlineCode, "foo"), allRules)),
    "`foo`"
  );

  // 5. Multi-line inline code span starting on a list marker line with unindented lazy continuation
  // produces consistent inner/outer and local pair scopes from both the marker line and continuation line
  const lazyListSpan = "- foo `(a\nb)` bar";
  const fromMarker1 = expandSelection(lazyListSpan, at(lazyListSpan, "a"), allRules);
  const fromMarker2 = expandSelection(lazyListSpan, { anchor: fromMarker1.from, head: fromMarker1.to }, allRules);
  const fromMarker3 = expandSelection(lazyListSpan, { anchor: fromMarker2.from, head: fromMarker2.to }, allRules);
  assert.equal(selected(lazyListSpan, fromMarker1), "a\nb");
  assert.equal(selected(lazyListSpan, fromMarker2), "(a\nb)");
  assert.equal(selected(lazyListSpan, fromMarker3), "`(a\nb)`");

  const fromCont1 = expandSelection(lazyListSpan, at(lazyListSpan, "b"), allRules);
  const fromCont2 = expandSelection(lazyListSpan, { anchor: fromCont1.from, head: fromCont1.to }, allRules);
  const fromCont3 = expandSelection(lazyListSpan, { anchor: fromCont2.from, head: fromCont2.to }, allRules);
  assert.equal(selected(lazyListSpan, fromCont1), "a\nb");
  assert.equal(selected(lazyListSpan, fromCont2), "(a\nb)");
  assert.equal(selected(lazyListSpan, fromCont3), "`(a\nb)`");

  // Indented multi-line inline code span inside a list item is also symmetric from marker & continuation lines
  const indentedListSpan = "- foo `(a\n  b)` bar";
  assert.equal(selected(indentedListSpan, expandSelection(indentedListSpan, at(indentedListSpan, "a"), allRules)), "a\n  b");
  assert.equal(selected(indentedListSpan, expandSelection(indentedListSpan, at(indentedListSpan, "b"), allRules)), "a\n  b");

  // 6. Loose lists & nested lists after blank lines must NOT be misclassified as 4-space indented code
  const looseTabChild = "- parent\n\n\t- child `$x$`";
  const looseTabStep1 = expandSelection(looseTabChild, at(looseTabChild, "x"), allRules);
  const looseTabStep2 = expandSelection(
    looseTabChild,
    { anchor: looseTabStep1.from, head: looseTabStep1.to },
    allRules
  );
  assert.equal(selected(looseTabChild, looseTabStep1), "$x$");
  assert.equal(selected(looseTabChild, looseTabStep2), "`$x$`");

  const looseOrderedPara = "10. item\n\n    para `b`";
  assert.equal(
    selected(looseOrderedPara, expandSelection(looseOrderedPara, at(looseOrderedPara, "b"), allRules)),
    "`b`"
  );

  const looseNestedTabPara = "- outer\n\t- inner `a\n\n\t  para `b`";
  assert.equal(
    selected(looseNestedTabPara, expandSelection(looseNestedTabPara, at(looseNestedTabPara, "b"), allRules)),
    "`b`"
  );

  const looseDeepList = "- l1\n  - l2\n\n    - l3 `foo`";
  assert.equal(
    selected(looseDeepList, expandSelection(looseDeepList, at(looseDeepList, "foo"), allRules)),
    "`foo`"
  );

  // 7. Type 1-5 HTML blocks inside blockquotes terminate on blank lines; standalone '>' lines inside HTML work
  const quoteHtmlComment = "> <!-- unclosed\n\n> `$x$`";
  const qhc1 = expandSelection(quoteHtmlComment, at(quoteHtmlComment, "x"), allRules);
  const qhc2 = expandSelection(quoteHtmlComment, { anchor: qhc1.from, head: qhc1.to }, allRules);
  assert.equal(selected(quoteHtmlComment, qhc1), "$x$");
  assert.equal(selected(quoteHtmlComment, qhc2), "`$x$`");

  const quoteHtmlPre = "> <pre>\n> code\n\n> `$x$`";
  const qhp1 = expandSelection(quoteHtmlPre, at(quoteHtmlPre, "x"), allRules);
  const qhp2 = expandSelection(quoteHtmlPre, { anchor: qhp1.from, head: qhp1.to }, allRules);
  assert.equal(selected(quoteHtmlPre, qhp1), "$x$");
  assert.equal(selected(quoteHtmlPre, qhp2), "`$x$`");

  const doctypeMultiLine = "<!DOCTYPE html\n>\npara `$x$`";
  const dt1 = expandSelection(doctypeMultiLine, at(doctypeMultiLine, "x"), allRules);
  const dt2 = expandSelection(doctypeMultiLine, { anchor: dt1.from, head: dt1.to }, allRules);
  assert.equal(selected(doctypeMultiLine, dt1), "$x$");
  assert.equal(selected(doctypeMultiLine, dt2), "`$x$`");

  const divMultiLineOpenTag = '<div\n  class="a"\n>\nraw `a\n$x$ and `b\n</div>';
  assert.equal(
    selected(divMultiLineOpenTag, expandSelection(divMultiLineOpenTag, at(divMultiLineOpenTag, "x"), allRules)),
    "$x$"
  );

  // Bare slash tag `<p/foo>` is NOT a Type 6 HTML block
  const bareSlashTag = "para `a\n<p/foo> $x$ and `b";
  assert.notEqual(
    selected(bareSlashTag, expandSelection(bareSlashTag, at(bareSlashTag, "x"), allRules)),
    "$x$"
  );

  // 8. Cross-line code spans closing on a list-like line must not corrupt subsequent code spans on that line
  const afterCrossSpan1 = "para `a\n    - item` and `baz`";
  assert.equal(
    selected(afterCrossSpan1, expandSelection(afterCrossSpan1, at(afterCrossSpan1, "baz"), allRules)),
    "`baz`"
  );

  const afterCrossSpan2 = "para `a\n    - item` and (`baz`)";
  const ac2Step1 = expandSelection(afterCrossSpan2, at(afterCrossSpan2, "baz"), allRules);
  const ac2Step2 = expandSelection(afterCrossSpan2, { anchor: ac2Step1.from, head: ac2Step1.to }, allRules);
  assert.equal(selected(afterCrossSpan2, ac2Step1), "`baz`");
  assert.equal(selected(afterCrossSpan2, ac2Step2), "(`baz`)");

  const afterCrossSpan3 = "- foo `a\n  2. bar` and `baz`";
  assert.equal(
    selected(afterCrossSpan3, expandSelection(afterCrossSpan3, at(afterCrossSpan3, "baz"), allRules)),
    "`baz`"
  );

  // 9. 4-space indented pipe rows are NOT GFM tables, and same-row cross-cell backticks do not leak
  const indentedTableCode = "    | Col 1 | Col 2 |\n    | --- | --- |\n    | `a` | $x$ |";
  assert.equal(
    selected(indentedTableCode, expandSelection(indentedTableCode, at(indentedTableCode, "x"), allRules)),
    "$x$"
  );

  const indentedTableInPara = "para `a\n    | Col 1 | Col 2 |\n    | --- | --- |\nbar $x$ and `b";
  assert.notEqual(
    selected(indentedTableInPara, expandSelection(indentedTableInPara, at(indentedTableInPara, "x"), allRules)),
    "$x$"
  );

  const crossCellTable = "| Col 1 | Col 2 | Col 3 |\n| --- | --- | --- |\n| `a | $x$ | `b |";
  assert.equal(
    selected(crossCellTable, expandSelection(crossCellTable, at(crossCellTable, "x"), allRules)),
    "$x$"
  );

  // 10. Tab-indented nested lists and tab-after-marker list items flush properly
  const spaceTabNested = "- foo `a\n  \t- nested $x$ and `b";
  assert.equal(
    selected(spaceTabNested, expandSelection(spaceTabNested, at(spaceTabNested, "x"), allRules)),
    "$x$"
  );

  const orderedSpaceTabNested = "1. foo `a\n   \t- nested $x$ and `b";
  assert.equal(
    selected(
      orderedSpaceTabNested,
      expandSelection(orderedSpaceTabNested, at(orderedSpaceTabNested, "x"), allRules)
    ),
    "$x$"
  );

  const tabAfterMarker = "-\tfoo `a\n    - bar $x$ and `b";
  assert.equal(
    selected(tabAfterMarker, expandSelection(tabAfterMarker, at(tabAfterMarker, "x"), allRules)),
    "$x$"
  );

  // CRLF table + quote drop
  const crlfQuoteDrop = ">> foo `a\r\n2. bar $x$ and `b";
  assert.equal(
    selected(crlfQuoteDrop, expandSelection(crlfQuoteDrop, at(crlfQuoteDrop, "x"), allRules)),
    "$x$"
  );

  // 11. Blockquote raw blank line vs blockquote blank line listStack symmetry
  const rawBlankExitsQuoteList = "> - item 1\n\n>     const s = `unclosed\n> para $x$ and `b";
  assert.equal(
    selected(
      rawBlankExitsQuoteList,
      expandSelection(rawBlankExitsQuoteList, at(rawBlankExitsQuoteList, "x"), allRules)
    ),
    "$x$"
  );

  const quoteLooseTabChild = "> - parent\n>\n> \t- child `$x$`";
  const qlt1 = expandSelection(quoteLooseTabChild, at(quoteLooseTabChild, "x"), allRules);
  const qlt2 = expandSelection(quoteLooseTabChild, { anchor: qlt1.from, head: qlt1.to }, allRules);
  assert.equal(selected(quoteLooseTabChild, qlt1), "$x$");
  assert.equal(selected(quoteLooseTabChild, qlt2), "`$x$`");

  const quoteLooseOrderedPara = "> 10. item\n>\n>     para `b`";
  assert.equal(
    selected(
      quoteLooseOrderedPara,
      expandSelection(quoteLooseOrderedPara, at(quoteLooseOrderedPara, "b"), allRules)
    ),
    "`b`"
  );

  // 12. Unquoted lazy continuation of a list item inside a blockquote preserves listStack for next sibling
  const quoteLazyListSibling = "> 1. foo `a\nbar\n> 2. baz $x$ and `b";
  assert.equal(
    selected(
      quoteLazyListSibling,
      expandSelection(quoteLazyListSibling, at(quoteLazyListSibling, "x"), allRules)
    ),
    "$x$"
  );

  // 13. HTML blocks and GFM tables nested inside list items preserve enclosing listStack
  const listWithNestedHtml = "- parent\n\t<!-- note -->\n\t- child `foo`";
  assert.equal(
    selected(
      listWithNestedHtml,
      expandSelection(listWithNestedHtml, at(listWithNestedHtml, "foo"), allRules)
    ),
    "`foo`"
  );

  const listWithNestedTable = "- parent\n\t| A | B |\n\t| --- | --- |\n\t| 1 | 2 |\n\n\t- child `foo`";
  assert.equal(
    selected(
      listWithNestedTable,
      expandSelection(listWithNestedTable, at(listWithNestedTable, "foo"), allRules)
    ),
    "`foo`"
  );

  // 14. Multi-line HTML blocks nested inside list items/blockquotes terminate on dedented sibling/paragraph
  for (const doc of [
    "- parent\n  <div>\n  hello\n- sibling `$x$`",
    "- parent\n  <!--\n  hello\n- sibling `$x$`",
    "- parent\n  <!--\n  hello\n\n- sibling `$x$`"
  ]) {
    const s1 = expandSelection(doc, at(doc, "x"), allRules);
    const s2 = expandSelection(doc, { anchor: s1.from, head: s1.to }, allRules);
    assert.equal(selected(doc, s1), "$x$");
    assert.equal(selected(doc, s2), "`$x$`");
  }

  for (const doc of [
    "- parent\n  <div>\n  hello\npara `foo`",
    "> - parent\n>   <div>\n>   hello\n> - sibling `foo`",
    "> - parent\n>   <!--\n>   hello\n>\n> - sibling `foo`"
  ]) {
    assert.equal(selected(doc, expandSelection(doc, at(doc, "foo"), allRules)), "`foo`");
  }

  // 15. Cross-quoteDepth listStack isolation, col-0 blockquote exit, and nested callout inside list
  const quoteOrderedAfterBullet = "- item 1\n\n>   1. foo `a\n> 2. bar $x$ and `b";
  assert.equal(
    selected(
      quoteOrderedAfterBullet,
      expandSelection(quoteOrderedAfterBullet, at(quoteOrderedAfterBullet, "x"), allRules)
    ),
    "$x$"
  );

  for (const doc of [
    "1. item 1\n\n>    - foo `a\n> 2. bar $x$ and `b",
    "1. item 1\n\n>    foo `a\n> 2. bar $x$ and `b"
  ]) {
    assert.notEqual(selected(doc, expandSelection(doc, at(doc, "x"), allRules)), "$x$");
  }

  const colZeroQuoteExitsList = "- Step 1\n\n>   quote\n\n    const s = `unclosed\npara $x$ and `b";
  assert.equal(
    selected(
      colZeroQuoteExitsList,
      expandSelection(colZeroQuoteExitsList, at(colZeroQuoteExitsList, "x"), allRules)
    ),
    "$x$"
  );

  for (const doc of [
    "- Step 1\n  > [!note] Remember\n  > Some note\n\n\t- Substep `foo`",
    "- Step 1\n\n  > [!note] Remember\n\n\t- Substep `foo`"
  ]) {
    assert.equal(selected(doc, expandSelection(doc, at(doc, "foo"), allRules)), "`foo`");
  }

  // 16. ATX headings and thematic breaks inside nested lists flush properly and preserve outer listStack
  const nestedListHeading = "- l1\n  - l2 `a\n    # Heading $x$ and `b";
  assert.equal(
    selected(nestedListHeading, expandSelection(nestedListHeading, at(nestedListHeading, "x"), allRules)),
    "$x$"
  );

  const nestedListBreak = "- l1\n  - l2 `a\n    ---\n    para $x$ and `b";
  assert.equal(
    selected(nestedListBreak, expandSelection(nestedListBreak, at(nestedListBreak, "x"), allRules)),
    "$x$"
  );

  for (const doc of [
    "- parent\n  # Heading `a`\n\n\t- child `foo`",
    "- parent\n  ---\n\n\t- child `foo`"
  ]) {
    assert.equal(selected(doc, expandSelection(doc, at(doc, "foo"), allRules)), "`foo`");
  }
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

test("does not merge adjacent paragraphs when expanding from single or consecutive blank lines", () => {
  const topLevel = "第一段内容。\n\n第二段内容。\n\n第三段内容。";
  const topBlankOffset = topLevel.indexOf("\n\n") + 1;
  const topFirst = expandSelection(topLevel, { anchor: topBlankOffset, head: topBlankOffset }, allRules);
  assert.equal(selected(topLevel, topFirst), "\n");
  const topSecond = expandSelection(topLevel, { anchor: topFirst.from, head: topFirst.to }, allRules);
  assert.equal(selected(topLevel, topSecond), topLevel);

  const underHeading = "# Title\n\n第一段内容。\n\n第二段内容。\n\n# Next";
  const headingBlankOffset = underHeading.indexOf("第一段内容。\n\n") + "第一段内容。\n".length;
  const h1 = expandSelection(underHeading, { anchor: headingBlankOffset, head: headingBlankOffset }, allRules);
  const h2 = expandSelection(underHeading, { anchor: h1.from, head: h1.to }, allRules);
  const h3 = expandSelection(underHeading, { anchor: h2.from, head: h2.to }, allRules);
  assert.equal(selected(underHeading, h1), "\n");
  assert.equal(selected(underHeading, h2), "# Title\n\n第一段内容。\n\n第二段内容。\n");
  assert.equal(selected(underHeading, h3), underHeading);

  const multiBlank = "# Title\n\n第一段内容。\n\n\n第二段内容。\n\n# Next";
  const firstBlank = multiBlank.indexOf("第一段内容。\n\n\n") + "第一段内容。\n".length;
  const secondBlank = firstBlank + 1;
  for (const offset of [firstBlank, secondBlank]) {
    const step1 = expandSelection(multiBlank, { anchor: offset, head: offset }, allRules);
    const step2 = expandSelection(multiBlank, { anchor: step1.from, head: step1.to }, allRules);
    const step3 = expandSelection(multiBlank, { anchor: step2.from, head: step2.to }, allRules);
    const step4 = expandSelection(multiBlank, { anchor: step3.from, head: step3.to }, allRules);
    assert.equal(selected(multiBlank, step1), "\n");
    assert.equal(selected(multiBlank, step2), "\n\n");
    assert.equal(selected(multiBlank, step3), "# Title\n\n第一段内容。\n\n\n第二段内容。\n");
    assert.equal(selected(multiBlank, step4), multiBlank);
  }

  const leadingBlanks = "\n\nabc";
  const lead1 = expandSelection(leadingBlanks, { anchor: 0, head: 0 }, allRules);
  const lead2 = expandSelection(leadingBlanks, { anchor: lead1.from, head: lead1.to }, allRules);
  const lead3 = expandSelection(leadingBlanks, { anchor: lead2.from, head: lead2.to }, allRules);
  assert.equal(selected(leadingBlanks, lead1), "\n");
  assert.equal(selected(leadingBlanks, lead2), "\n\n");
  assert.equal(selected(leadingBlanks, lead3), leadingBlanks);

  const trailingBlanks = "第一段内容。\n\n\n";
  const trailStart = trailingBlanks.indexOf("\n\n\n") + 1;
  const trail1 = expandSelection(trailingBlanks, { anchor: trailStart, head: trailStart }, allRules);
  const trail2 = expandSelection(trailingBlanks, { anchor: trail1.from, head: trail1.to }, allRules);
  const trail3 = expandSelection(trailingBlanks, { anchor: trail2.from, head: trail2.to }, allRules);
  assert.equal(selected(trailingBlanks, trail1), "\n");
  assert.equal(selected(trailingBlanks, trail2), "\n\n");
  assert.equal(selected(trailingBlanks, trail3), trailingBlanks);

  const crlfBlanks = "# Title\r\n\r\n第一段。\r\n\r\n\r\n第二段。\r\n\r\n# Next";
  const crlfOffset = crlfBlanks.indexOf("第一段。\r\n\r\n\r\n") + "第一段。\r\n".length;
  const crlf1 = expandSelection(crlfBlanks, { anchor: crlfOffset, head: crlfOffset }, allRules);
  const crlf2 = expandSelection(crlfBlanks, { anchor: crlf1.from, head: crlf1.to }, allRules);
  const crlf3 = expandSelection(crlfBlanks, { anchor: crlf2.from, head: crlf2.to }, allRules);
  assert.equal(selected(crlfBlanks, crlf1), "\r\n");
  assert.equal(selected(crlfBlanks, crlf2), "\r\n\r\n");
  assert.equal(selected(crlfBlanks, crlf3), "# Title\r\n\r\n第一段。\r\n\r\n\r\n第二段。\r\n\r");

  const whitespaceBlanks = "# Title\n\n第一段。\n  \n\n第二段。\n\n# Next";
  const wsOffset = whitespaceBlanks.indexOf("  ");
  const ws1 = expandSelection(whitespaceBlanks, { anchor: wsOffset, head: wsOffset }, allRules);
  const ws2 = expandSelection(whitespaceBlanks, { anchor: ws1.from, head: ws1.to }, allRules);
  const ws3 = expandSelection(whitespaceBlanks, { anchor: ws2.from, head: ws2.to }, allRules);
  const ws4 = expandSelection(whitespaceBlanks, { anchor: ws3.from, head: ws3.to }, allRules);
  assert.equal(selected(whitespaceBlanks, ws1), " ");
  assert.equal(selected(whitespaceBlanks, ws2), "  ");
  assert.equal(selected(whitespaceBlanks, ws3), "  \n\n");
  assert.equal(selected(whitespaceBlanks, ws4), "# Title\n\n第一段。\n  \n\n第二段。\n");

  const parensAcrossBlank = "# Title\n\n(第一段\n\n第二段)\n\n# Next";
  const parenBlankOffset = parensAcrossBlank.indexOf("(第一段\n\n") + "(第一段\n".length;
  const p1 = expandSelection(parensAcrossBlank, { anchor: parenBlankOffset, head: parenBlankOffset }, allRules);
  const p2 = expandSelection(parensAcrossBlank, { anchor: p1.from, head: p1.to }, allRules);
  assert.equal(selected(parensAcrossBlank, p1), "\n");
  assert.equal(selected(parensAcrossBlank, p2), "# Title\n\n(第一段\n\n第二段)\n");

  const withFrontmatter = "---\ntitle: Note\n\nauthor: Me\n---\n\n\nbody";
  const fmBlank = withFrontmatter.indexOf("title: Note\n\n") + "title: Note\n".length;
  const fm1 = expandSelection(withFrontmatter, { anchor: fmBlank, head: fmBlank }, allRules);
  const fm2 = expandSelection(withFrontmatter, { anchor: fm1.from, head: fm1.to }, allRules);
  const fm3 = expandSelection(withFrontmatter, { anchor: fm2.from, head: fm2.to }, allRules);
  assert.equal(selected(withFrontmatter, fm1), "\n");
  assert.equal(selected(withFrontmatter, fm2), "title: Note\n\nauthor: Me");
  assert.equal(selected(withFrontmatter, fm3), "---\ntitle: Note\n\nauthor: Me\n---");

  const afterFmBlank = withFrontmatter.indexOf("---\n\n\n") + "---\n".length;
  const afterFm1 = expandSelection(withFrontmatter, { anchor: afterFmBlank, head: afterFmBlank }, allRules);
  const afterFm2 = expandSelection(withFrontmatter, { anchor: afterFm1.from, head: afterFm1.to }, allRules);
  const afterFm3 = expandSelection(withFrontmatter, { anchor: afterFm2.from, head: afterFm2.to }, allRules);
  assert.equal(selected(withFrontmatter, afterFm1), "\n");
  assert.equal(selected(withFrontmatter, afterFm2), "\n\n");
  assert.equal(selected(withFrontmatter, afterFm3), "\n\nbody");
});

test("does not merge paragraphs across blank lines for manual boundary-spanning selections", () => {
  const doc = "# Title\n\n第一段第一行\n第一段第二行\n\n第二段第一行\n第二段第二行\n\n第三段。\n\n# Next";
  const section = "# Title\n\n第一段第一行\n第一段第二行\n\n第二段第一行\n第二段第二行\n\n第三段。\n";

  const blankToPara = at(doc, "\n第二段第一");
  const blankToParaStep1 = expandSelection(doc, blankToPara, allRules);
  const blankToParaStep2 = expandSelection(
    doc,
    { anchor: blankToParaStep1.from, head: blankToParaStep1.to },
    allRules
  );
  assert.equal(selected(doc, blankToParaStep1), "\n第二段第一行");
  assert.equal(selected(doc, blankToParaStep2), section);

  const paraToBlank = at(doc, "第一段第二行\n\n");
  const paraToBlankNext = expandSelection(doc, paraToBlank, allRules);
  assert.equal(selected(doc, paraToBlankNext), section);

  const acrossBlank = at(doc, "第二行\n\n第二段");
  const acrossStep1 = expandSelection(doc, acrossBlank, allRules);
  const acrossStep2 = expandSelection(doc, { anchor: acrossStep1.from, head: acrossStep1.to }, allRules);
  assert.equal(selected(doc, acrossStep1), "第一段第二行\n\n第二段第一行");
  assert.equal(selected(doc, acrossStep2), section);

  const wsBlankDoc = "# Title\n\n第一段第一行\n第一段第二行\n  \n第二段内容。\n\n# Next";
  const paraToWsBlank = at(wsBlankDoc, "第二行\n ");
  const wsStep1 = expandSelection(wsBlankDoc, paraToWsBlank, allRules);
  const wsStep2 = expandSelection(wsBlankDoc, { anchor: wsStep1.from, head: wsStep1.to }, allRules);
  assert.equal(selected(wsBlankDoc, wsStep1), "第一段第二行\n  ");
  assert.equal(selected(wsBlankDoc, wsStep2), "# Title\n\n第一段第一行\n第一段第二行\n  \n第二段内容。\n");
});

test("completes spanned lines before section for manual cross-block selections from lists and headings", () => {
  const listToPara = "# Title\n\n- item 1\n- item 2\n\n正文第一行\n正文第二行\n\n# Next";
  const listSection = "# Title\n\n- item 1\n- item 2\n\n正文第一行\n正文第二行\n";

  for (const fragment of ["item 2\n\n正文第一", "- item 2\n\n正文第一", "item 2\n\n正文第一行"]) {
    const partial = at(listToPara, fragment);
    const lineCompleted = expandSelection(listToPara, partial, allRules);
    const section = expandSelection(listToPara, { anchor: lineCompleted.from, head: lineCompleted.to }, allRules);
    const full = expandSelection(listToPara, { anchor: section.from, head: section.to }, allRules);
    assert.equal(selected(listToPara, lineCompleted), "- item 2\n\n正文第一行");
    assert.equal(selected(listToPara, section), listSection);
    assert.equal(selected(listToPara, full), listToPara);
  }

  const fullLinesCrossBlock = at(listToPara, "- item 2\n\n正文第一行");
  assert.equal(selected(listToPara, expandSelection(listToPara, fullLinesCrossBlock, allRules)), listSection);

  const noLineRules: SelectionRules = { ...allRules, line: false };
  assert.equal(
    selected(listToPara, expandSelection(listToPara, at(listToPara, "item 2\n\n正文第一"), noLineRules)),
    listSection
  );

  const adjacentListToPara = "# Title\n\n- item 1\n- item 2\n正文第一行\n正文第二行\n\n# Next";
  const adjacentPartial = at(adjacentListToPara, "item 2\n正文第一");
  const adjacentLine = expandSelection(adjacentListToPara, adjacentPartial, allRules);
  const adjacentBlock = expandSelection(
    adjacentListToPara,
    { anchor: adjacentLine.from, head: adjacentLine.to },
    allRules
  );
  const adjacentSection = expandSelection(
    adjacentListToPara,
    { anchor: adjacentBlock.from, head: adjacentBlock.to },
    allRules
  );
  assert.equal(selected(adjacentListToPara, adjacentLine), "- item 2\n正文第一行");
  assert.equal(selected(adjacentListToPara, adjacentBlock), "- item 1\n- item 2\n正文第一行\n正文第二行");
  assert.equal(
    selected(adjacentListToPara, adjacentSection),
    "# Title\n\n- item 1\n- item 2\n正文第一行\n正文第二行\n"
  );

  const nestedListToPara = "# Title\n\n- item 1\n  - nested 1\n  - nested 2\n- item 2\n\n正文第一行\n\n# Next";
  const nestedPartial = at(nestedListToPara, "nested 2\n- item 2\n\n正文第一");
  const nestedLine = expandSelection(nestedListToPara, nestedPartial, allRules);
  const nestedSection = expandSelection(
    nestedListToPara,
    { anchor: nestedLine.from, head: nestedLine.to },
    allRules
  );
  assert.equal(selected(nestedListToPara, nestedLine), "  - nested 2\n- item 2\n\n正文第一行");
  assert.equal(
    selected(nestedListToPara, nestedSection),
    "# Title\n\n- item 1\n  - nested 1\n  - nested 2\n- item 2\n\n正文第一行\n"
  );

  const paraToList = "# Title\n\n正文第一行\n正文第二行\n\n- item 1\n- item 2\n\n# Next";
  const paraToListPartial = at(paraToList, "第二行\n\n- item");
  const paraToListLine = expandSelection(paraToList, paraToListPartial, allRules);
  const paraToListSection = expandSelection(
    paraToList,
    { anchor: paraToListLine.from, head: paraToListLine.to },
    allRules
  );
  assert.equal(selected(paraToList, paraToListLine), "正文第二行\n\n- item 1");
  assert.equal(
    selected(paraToList, paraToListSection),
    "# Title\n\n正文第一行\n正文第二行\n\n- item 1\n- item 2\n"
  );

  const headingToPara = "# Title\n\n正文第一行\n正文第二行\n\n# Next";
  const headingPartial = at(headingToPara, "Title\n\n正文第一");
  const headingLine = expandSelection(headingToPara, headingPartial, allRules);
  const headingSection = expandSelection(
    headingToPara,
    { anchor: headingLine.from, head: headingLine.to },
    allRules
  );
  assert.equal(selected(headingToPara, headingLine), "# Title\n\n正文第一行");
  assert.equal(selected(headingToPara, headingSection), "# Title\n\n正文第一行\n正文第二行\n");

  const listLatex = "# Title\n\n- $$\na + b\n$$\n\n正文\n\n# Next";
  const latexOuter = at(listLatex, "$$\na + b\n$$");
  const latexLine = expandSelection(listLatex, latexOuter, allRules);
  const latexSection = expandSelection(listLatex, { anchor: latexLine.from, head: latexLine.to }, allRules);
  assert.equal(selected(listLatex, latexLine), "- $$\na + b\n$$");
  assert.equal(selected(listLatex, latexSection), "# Title\n\n- $$\na + b\n$$\n\n正文\n");
});

test("keeps single-line boundary pair scanning scoped to the current line when expandParagraph returns null", () => {
  // 1. YAML frontmatter with unclosed parenthesis must not leak past --- into body
  const fmDoc = "---\ntitle: (draft\n---\n\nBody (ok) extra )";
  const fmNext = expandSelection(fmDoc, at(fmDoc, "draft"), allRules);
  assert.equal(selected(fmDoc, fmNext), "(draft");
  const fmProp = expandSelection(fmDoc, { anchor: fmNext.from, head: fmNext.to }, allRules);
  assert.equal(selected(fmDoc, fmProp), "title: (draft");

  // 2. Heading line with rules.heading disabled must not match across blank line
  const headingDoc = "# Heading (open\n\nBody close)";
  const headingNext = expandSelection(headingDoc, at(headingDoc, "open"), {
    ...allRules,
    heading: false
  });
  assert.equal(selected(headingDoc, headingNext), " (open");

  // 3. Fenced code line with rules.code disabled must not pair across fence backticks
  const fenceDoc = "```js\nconst x = (foo\n```\n\nBody bar)";
  const fenceNext = expandSelection(fenceDoc, at(fenceDoc, "foo"), {
    ...allRules,
    code: false
  });
  assert.equal(selected(fenceDoc, fenceNext), " = (foo");
});

test("does not leak across line breaks into adjacent punctuation or whitespace from blank lines", () => {
  // 1. Consecutive blank lines before a list item
  const beforeList = "# Title\n\n第一段。\n\n\n- item 1\n\n# Next";
  const secondBlankOffset = beforeList.indexOf("第一段。\n\n\n") + "第一段。\n\n".length;
  assert.deepEqual(expandSteps(beforeList, { anchor: secondBlankOffset, head: secondBlankOffset }), [
    "\n",
    "\n\n",
    "# Title\n\n第一段。\n\n\n- item 1\n",
    beforeList
  ]);

  // 2. Blank line before next heading must not leak into `# Next`
  const beforeHeading = "# Title\n\n第一段。\n\n# Next";
  const beforeHeadingBlank = beforeHeading.indexOf("第一段。\n\n") + "第一段。\n".length;
  assert.deepEqual(expandSteps(beforeHeading, { anchor: beforeHeadingBlank, head: beforeHeadingBlank }), [
    "\n",
    beforeHeading
  ]);

  // 3. Blank line before Markdown-formatted paragraph (`**bold**`, `(paren)`, etc.)
  const beforeBold = "# Title\n\n第一段。\n\n**第二段**\n\n# Next";
  const beforeBoldBlank = beforeBold.indexOf("第一段。\n\n") + "第一段。\n".length;
  assert.deepEqual(expandSteps(beforeBold, { anchor: beforeBoldBlank, head: beforeBoldBlank }), [
    "\n",
    "# Title\n\n第一段。\n\n**第二段**\n",
    beforeBold
  ]);

  // 4. Blank line inside frontmatter before closing `---`
  const fmBeforeClose = "---\ntitle: Note\n\n---\n\nbody";
  const fmBlank = fmBeforeClose.indexOf("title: Note\n\n") + "title: Note\n".length;
  assert.deepEqual(expandSteps(fmBeforeClose, { anchor: fmBlank, head: fmBlank }), [
    "\n",
    "---\ntitle: Note\n\n---",
    fmBeforeClose
  ]);

  // 5. CRLF and whitespace-only blank lines before `- item 1`
  const crlfBeforeList = "# Title\r\n\r\n第一段。\r\n\r\n- item 1\r\n\r\n# Next";
  const crlfBlank = crlfBeforeList.indexOf("第一段。\r\n\r\n") + "第一段。\r\n".length;
  assert.deepEqual(expandSteps(crlfBeforeList, { anchor: crlfBlank, head: crlfBlank }), [
    "\r\n",
    "# Title\r\n\r\n第一段。\r\n\r\n- item 1\r\n\r",
    crlfBeforeList
  ]);

  const wsBeforeList = "# Title\n\n第一段。\n  \n- item 1\n\n# Next";
  const wsBlank = wsBeforeList.indexOf("  ");
  assert.deepEqual(expandSteps(wsBeforeList, { anchor: wsBlank, head: wsBlank }), [
    " ",
    "  ",
    "  \n",
    "# Title\n\n第一段。\n  \n- item 1\n",
    wsBeforeList
  ]);

  // 6. Manual newline-bounded selections must not leak across `\n`
  const fmManual = "---\nfoo\n---\n\nbar";
  assert.equal(selected(fmManual, expandSelection(fmManual, at(fmManual, "foo\n"), allRules)), "---\nfoo\n---");

  const leftLeak = "第一段。\n第二段";
  assert.equal(selected(leftLeak, expandSelection(leftLeak, at(leftLeak, "\n第二段"), allRules)), leftLeak);
});

test("expands blank lines inside loose lists and multi-paragraph list items into enclosing list structures", () => {
  const looseTasks = "# Title\n\n- [ ] item one\n\n- [x] item two\n\n# Next";
  const looseBlank = looseTasks.indexOf("item one\n\n") + "item one\n".length;
  assert.deepEqual(expandSteps(looseTasks, { anchor: looseBlank, head: looseBlank }), [
    "\n",
    "- [ ] item one\n\n- [x] item two",
    "# Title\n\n- [ ] item one\n\n- [x] item two\n",
    looseTasks
  ]);

  const multiParaItem = "# Title\n\n- [ ] first paragraph\n\n  second paragraph\n\n- [x] next task\n\n# Next";
  const itemBlank = multiParaItem.indexOf("first paragraph\n\n") + "first paragraph\n".length;
  assert.deepEqual(expandSteps(multiParaItem, { anchor: itemBlank, head: itemBlank }), [
    "\n",
    "- [ ] first paragraph\n\n  second paragraph",
    "- [ ] first paragraph\n\n  second paragraph\n\n- [x] next task",
    "# Title\n\n- [ ] first paragraph\n\n  second paragraph\n\n- [x] next task\n",
    multiParaItem
  ]);
});

function expandSteps(text: string, initial: SelectionState, maxSteps = 12): string[] {
  let current = initial;
  const steps: string[] = [];
  for (let index = 0; index < maxSteps; index += 1) {
    const next = expandSelection(text, current, allRules);
    if (next.from === current.anchor && next.to === current.head) break;
    steps.push(selected(text, next));
    current = { anchor: next.from, head: next.to };
  }
  return steps;
}

function collectExpansionChain(
  text: string,
  start: SelectionState,
  rules: Partial<SelectionRules>,
  maxSteps = 12
): string[] {
  let current = start;
  const steps: string[] = [selected(text, current)];
  for (let index = 0; index < maxSteps; index += 1) {
    const next = expandSelection(text, current, rules);
    if (next.from === current.anchor && next.to === current.head) break;
    current = { anchor: next.from, head: next.to };
    steps.push(selected(text, current));
  }
  return steps;
}

test("expands task list items across standard and custom Obsidian checkboxes without treating brackets as pairs", () => {
  const text = [
    "- [ ] buy milk and eggs",
    "- [x] send report",
    "- [/] in progress",
    "- [-] cancelled task",
    "- [>] deferred task",
    "- [!] urgent task",
    "- [?] open question",
    "- [*] starred *item* here",
    "- [X] uppercase done"
  ].join("\n");

  assert.deepEqual(expandSteps(text, at(text, "milk")), [
    "buy milk and eggs",
    "- [ ] buy milk and eggs",
    text
  ]);

  // Cursor inside the checkbox must not expand to "[x]" as an ordinary bracket pair
  const insideCheckbox = expandSelection(text, at(text, "x"), allRules);
  assert.equal(selected(text, insideCheckbox), "- [x] send report");

  const insideOpenCheckbox = expandSelection(text, { anchor: 3, head: 4 }, allRules);
  assert.equal(selected(text, insideOpenCheckbox), "- [ ] buy milk and eggs");

  // Custom checkbox statuses skip checkbox prefix first, and [*] does not break *emphasis*
  assert.deepEqual(expandSteps(text, at(text, "progress")), [
    "in progress",
    "- [/] in progress",
    text
  ]);
  assert.deepEqual(expandSteps(text, at(text, "cancelled")), [
    "cancelled task",
    "- [-] cancelled task",
    text
  ]);
  assert.deepEqual(expandSteps(text, at(text, "deferred")), [
    "deferred task",
    "- [>] deferred task",
    text
  ]);
  assert.deepEqual(expandSteps(text, at(text, "urgent")), [
    "urgent task",
    "- [!] urgent task",
    text
  ]);
  assert.deepEqual(expandSteps(text, at(text, "question")), [
    "open question",
    "- [?] open question",
    text
  ]);
  assert.deepEqual(expandSteps(text, at(text, "item")), [
    "*item*",
    "starred *item* here",
    "- [*] starred *item* here",
    text
  ]);

  // Ordered task list items
  const orderedTasks = "1. [ ] first task\n2. [x] second task";
  assert.deepEqual(expandSteps(orderedTasks, at(orderedTasks, "first")), [
    "first task",
    "1. [ ] first task",
    orderedTasks
  ]);
});

test("expands multi-line list items and continuation lines cleanly", () => {
  const text = [
    "- [ ] buy milk and eggs",
    "  continued description line",
    "- [x] send report"
  ].join("\n");

  // From first line: skips "[ ] " for line content -> full item content -> full item -> list block
  assert.deepEqual(expandSteps(text, at(text, "milk")), [
    "buy milk and eggs",
    "buy milk and eggs\n  continued description line",
    "- [ ] buy milk and eggs\n  continued description line",
    text
  ]);

  // From continuation line: current line -> full item content -> full item -> list block
  assert.deepEqual(expandSteps(text, at(text, "continued")), [
    "  continued description line",
    "buy milk and eggs\n  continued description line",
    "- [ ] buy milk and eggs\n  continued description line",
    text
  ]);

  // Ordered list with 2-space continuation
  const ordered = "1. first item\n  continued line\n2. second item";
  assert.deepEqual(expandSteps(ordered, at(ordered, "continued")), [
    "  continued line",
    "first item\n  continued line",
    "1. first item\n  continued line",
    ordered
  ]);

  // Multi-paragraph list item (blank line + indented continuation paragraph)
  const multiPara = [
    "- [ ] first paragraph",
    "",
    "  second paragraph line",
    "- [x] next task"
  ].join("\n");
  assert.deepEqual(expandSteps(multiPara, at(multiPara, "second")), [
    "  second paragraph line",
    "first paragraph\n\n  second paragraph line",
    "- [ ] first paragraph\n\n  second paragraph line",
    multiPara
  ]);

  // Multi-line continuation with inline pair and LaTeX + CRLF line endings
  const withLatex = "- [ ] compute formula\r\n  result $a + b$\r\n- [x] verify";
  assert.deepEqual(expandSteps(withLatex, at(withLatex, "a", 1)), [
    "a + b",
    "$a + b$",
    "  result $a + b$\r",
    "compute formula\r\n  result $a + b$\r",
    "- [ ] compute formula\r\n  result $a + b$\r",
    withLatex
  ]);
});

test("expands loose lists and nested loose lists without swallowing outer blank lines", () => {
  const loose = [
    "",
    "- [ ] item one",
    "",
    "- [x] item two",
    "",
    "- [ ] item three",
    ""
  ].join("\n");

  const expectedBlock = "- [ ] item one\n\n- [x] item two\n\n- [ ] item three";
  assert.deepEqual(expandSteps(loose, at(loose, "one")), [
    "item one",
    "- [ ] item one",
    expectedBlock,
    loose
  ]);
  assert.deepEqual(expandSteps(loose, at(loose, "two")), [
    "item two",
    "- [x] item two",
    expectedBlock,
    loose
  ]);

  // Nested loose list
  const nestedLoose = [
    "- parent one",
    "",
    "  - child one",
    "    child one detail",
    "",
    "  - child two",
    "",
    "- parent two"
  ].join("\n");
  assert.deepEqual(expandSteps(nestedLoose, at(nestedLoose, "detail")), [
    "    child one detail",
    "child one\n    child one detail",
    "- child one\n    child one detail",
    "  - child one\n    child one detail\n\n  - child two",
    nestedLoose
  ]);

  // Different list marker types separated by blank line remain distinct list blocks
  const mixedLists = "- bullet 1\n- bullet 2\n\n1. ordered 1\n2. ordered 2";
  assert.deepEqual(expandSteps(mixedLists, at(mixedLists, "bullet", 0)), [
    "bullet 1",
    "- bullet 1",
    "- bullet 1\n- bullet 2",
    mixedLists
  ]);
  assert.deepEqual(expandSteps(mixedLists, at(mixedLists, "ordered", 0)), [
    "ordered 1",
    "1. ordered 1",
    "1. ordered 1\n2. ordered 2",
    mixedLists
  ]);
});

test("normalizes mixed Tab and space indentation using 4-column tab stops", () => {
  const mixedIndent = [
    "- root",
    "  - two spaces",
    "\t- one tab",
    "    - four spaces",
    "  \t- two spaces and tab",
    "\t  - tab and two spaces",
    "  - two spaces sibling",
    "- root sibling"
  ].join("\n");

  // One tab (width 4) is nested under two spaces (width 2), and shares level with
  // four spaces (width 4) and two spaces + tab (width 4).
  // Tab + two spaces (width 6) is nested under the width-4 block.
  assert.deepEqual(expandSteps(mixedIndent, at(mixedIndent, "tab", 2)), [
    "tab and two spaces",
    "- tab and two spaces",
    "\t  - tab and two spaces",
    "\t- one tab\n    - four spaces\n  \t- two spaces and tab\n\t  - tab and two spaces",
    "  - two spaces\n\t- one tab\n    - four spaces\n  \t- two spaces and tab\n\t  - tab and two spaces\n  - two spaces sibling",
    mixedIndent
  ]);

  // Verify character offset (markerStart) vs visual width (indentWidth) on tab-indented item
  assert.deepEqual(expandSteps(mixedIndent, at(mixedIndent, "one")), [
    "one tab",
    "- one tab",
    "\t- one tab\n    - four spaces\n  \t- two spaces and tab\n\t  - tab and two spaces",
    "  - two spaces\n\t- one tab\n    - four spaces\n  \t- two spaces and tab\n\t  - tab and two spaces\n  - two spaces sibling",
    mixedIndent
  ]);

  // Tab continuation line under 2-space nested list item
  const tabContinuation = [
    "- parent",
    "  - child",
    "\tcontinued with tab",
    "  - sibling"
  ].join("\n");
  assert.deepEqual(expandSteps(tabContinuation, at(tabContinuation, "continued")), [
    "\tcontinued with tab",
    "child\n\tcontinued with tab",
    "- child\n\tcontinued with tab",
    "  - child\n\tcontinued with tab\n  - sibling",
    tabContinuation
  ]);
});

test("prevents false-positive checkbox matches and terminates lists cleanly at block boundaries", () => {
  // Wikilink and Markdown links must not be confused with task checkboxes
  const wikilinkList = "- [[wikilink]]\n- [link](url)\n- [a](url)\n- [ab] text\n- [] empty\n- [[]] nested";
  assert.deepEqual(expandSteps(wikilinkList, at(wikilinkList, "wikilink")), [
    "[[wikilink]]",
    "- [[wikilink]]",
    wikilinkList
  ]);
  assert.deepEqual(expandSteps(wikilinkList, at(wikilinkList, "link", 1)), [
    "[link]",
    "[link](url)",
    "- [link](url)",
    wikilinkList
  ]);
  assert.deepEqual(expandSteps(wikilinkList, at(wikilinkList, "a", 0)), [
    "[a]",
    "[a](url)",
    "- [a](url)",
    wikilinkList
  ]);
  assert.deepEqual(expandSteps(wikilinkList, at(wikilinkList, "text")), [
    "[ab] text",
    "- [ab] text",
    wikilinkList
  ]);
  assert.deepEqual(expandSteps(wikilinkList, at(wikilinkList, "empty")), [
    "[] empty",
    "- [] empty",
    wikilinkList
  ]);
  assert.deepEqual(expandSteps(wikilinkList, at(wikilinkList, "nested")), [
    "[[]] nested",
    "- [[]] nested",
    wikilinkList
  ]);

  // List followed by blank line and normal paragraph: paragraph is excluded, no trailing blank line
  const listThenPara = "- [ ] item one\n- [x] item two\n\nNormal paragraph here.";
  assert.deepEqual(expandSteps(listThenPara, at(listThenPara, "one")), [
    "item one",
    "- [ ] item one",
    "- [ ] item one\n- [x] item two",
    listThenPara
  ]);
  assert.equal(
    selected(listThenPara, expandSelection(listThenPara, at(listThenPara, "Normal"), { ...allRules, whitespace: false })),
    "Normal paragraph here."
  );

  // List followed immediately by unindented paragraph must not swallow it as continuation
  const listImmediatePara = "- item one\nNormal line";
  assert.deepEqual(expandSteps(listImmediatePara, at(listImmediatePara, "one")), [
    "item one",
    "- item one",
    listImmediatePara
  ]);

  // Fenced code block (including indented code lines) must not be treated as list continuation
  const listBeforeFence = [
    "- item one",
    "```ts",
    "  const value = 1;",
    "```",
    "- item two"
  ].join("\n");
  assert.deepEqual(expandSteps(listBeforeFence, at(listBeforeFence, "one")), [
    "item one",
    "- item one",
    listBeforeFence
  ]);
  assert.deepEqual(expandSteps(listBeforeFence, at(listBeforeFence, "value")), [
    "  const value = 1;",
    "```ts\n  const value = 1;\n```",
    listBeforeFence
  ]);

  // Heading (including indented heading) and thematic break terminate list cleanly
  const listBeforeHeading = "# Section\n\n- item one\n  ## Subheading\n- item two";
  assert.deepEqual(expandSteps(listBeforeHeading, at(listBeforeHeading, "one")), [
    "item one",
    "- item one",
    listBeforeHeading
  ]);

  const listWithBreak = "- item one\n\n---\n\n- item two";
  assert.deepEqual(expandSteps(listWithBreak, at(listWithBreak, "one")), [
    "item one",
    "- item one",
    listWithBreak
  ]);

  // Standalone indented text after normal paragraph is not treated as a list continuation
  const standaloneIndented = "Normal paragraph\n\n  indented prose";
  assert.deepEqual(expandSteps(standaloneIndented, at(standaloneIndented, "indented")), [
    "  indented ",
    "  indented prose",
    standaloneIndented
  ]);

  // Spaced thematic break ("- - -") terminates list and is not parsed as a list item
  const spacedBreak = "- item one\n- - -\n- item two";
  assert.deepEqual(expandSteps(spacedBreak, at(spacedBreak, "one")), [
    "item one",
    "- item one",
    spacedBreak
  ]);

  // Indented fenced code block is not treated as a list continuation
  const indentedFence = "- item one\n  ```ts\n  const value = 1;\n  ```\n- item two";
  assert.deepEqual(expandSteps(indentedFence, at(indentedFence, "one")), [
    "item one",
    "- item one",
    indentedFence
  ]);
  assert.deepEqual(expandSteps(indentedFence, at(indentedFence, "value")), [
    "  const value = 1;",
    "  ```ts\n  const value = 1;\n  ```",
    indentedFence
  ]);

  // Parent continuation line after nested child list attaches to parent, not child
  const parentContAfterChild = [
    "- parent one",
    "  - child one",
    "  parent continuation",
    "- parent two"
  ].join("\n");
  assert.deepEqual(expandSteps(parentContAfterChild, at(parentContAfterChild, "child")), [
    "child one",
    "- child one",
    "  - child one",
    parentContAfterChild
  ]);
  assert.deepEqual(expandSteps(parentContAfterChild, at(parentContAfterChild, "continuation")), [
    "  parent continuation",
    "parent one\n  - child one\n  parent continuation",
    "- parent one\n  - child one\n  parent continuation",
    parentContAfterChild
  ]);

  // Frontmatter lists do not leak into document body lists
  const frontmatterList = "---\ntags:\n  - alpha\n---\n\n- beta\n- gamma";
  assert.deepEqual(expandSteps(frontmatterList, at(frontmatterList, "beta")), [
    "- beta",
    "- beta\n- gamma",
    "\n- beta\n- gamma",
    frontmatterList
  ]);
});

test("punctuation: false with pairs: true skips punctuation boundaries while keeping pairs and inline syntax", () => {
  const rules: SelectionRules = { ...allRules, punctuation: false, pairs: true };

  // Plain punctuation boundary is skipped
  const sentence = "中文。下一句";
  assert.equal(selected(sentence, expandSelection(sentence, at(sentence, "中文"), rules)), sentence);

  // Markdown inline formatting still expands inner-then-outer
  const boldText = "这里有 **bold text** 测试。";
  const boldInner = expandSelection(boldText, at(boldText, "bold"), rules);
  const boldOuter = expandSelection(boldText, { anchor: boldInner.from, head: boldInner.to }, rules);
  assert.equal(selected(boldText, boldInner), "bold text");
  assert.equal(selected(boldText, boldOuter), "**bold text**");

  const strikeText = "这里有 ~~strike text~~ 测试。";
  const strikeInner = expandSelection(strikeText, at(strikeText, "strike"), rules);
  const strikeOuter = expandSelection(strikeText, { anchor: strikeInner.from, head: strikeInner.to }, rules);
  assert.equal(selected(strikeText, strikeInner), "strike text");
  assert.equal(selected(strikeText, strikeOuter), "~~strike text~~");

  const highlightText = "这里有 ==highlight text== 测试。";
  const highlightInner = expandSelection(highlightText, at(highlightText, "highlight"), rules);
  const highlightOuter = expandSelection(highlightText, { anchor: highlightInner.from, head: highlightInner.to }, rules);
  assert.equal(selected(highlightText, highlightInner), "highlight text");
  assert.equal(selected(highlightText, highlightOuter), "==highlight text==");

  // Wikilink, brackets, quotes, and inline code still expand inner-then-outer
  const wikilinkText = "参考 [[My Note|My Alias]] 说明";
  const wikiInner = expandSelection(wikilinkText, at(wikilinkText, "My"), rules);
  const wikiOuter = expandSelection(wikilinkText, { anchor: wikiInner.from, head: wikiInner.to }, rules);
  assert.equal(selected(wikilinkText, wikiInner), "My Note|My Alias");
  assert.equal(selected(wikilinkText, wikiOuter), "[[My Note|My Alias]]");

  const parenText = "prefix (grouped terms) suffix";
  const parenInner = expandSelection(parenText, at(parenText, "grouped"), rules);
  const parenOuter = expandSelection(parenText, { anchor: parenInner.from, head: parenInner.to }, rules);
  assert.equal(selected(parenText, parenInner), "grouped terms");
  assert.equal(selected(parenText, parenOuter), "(grouped terms)");

  const quoteText = "prefix \"quoted terms\" suffix";
  const quoteInner = expandSelection(quoteText, at(quoteText, "quoted"), rules);
  const quoteOuter = expandSelection(quoteText, { anchor: quoteInner.from, head: quoteInner.to }, rules);
  assert.equal(selected(quoteText, quoteInner), "quoted terms");
  assert.equal(selected(quoteText, quoteOuter), "\"quoted terms\"");

  const codeText = "prefix `inline code` suffix";
  const codeInner = expandSelection(codeText, at(codeText, "inline"), rules);
  const codeOuter = expandSelection(codeText, { anchor: codeInner.from, head: codeInner.to }, rules);
  assert.equal(selected(codeText, codeInner), "inline code");
  assert.equal(selected(codeText, codeOuter), "`inline code`");
});

test("pairs: false with punctuation: true skips pairs and Markdown inline delimiters while keeping punctuation boundaries", () => {
  const rules: SelectionRules = { ...allRules, pairs: false, punctuation: true };

  // Plain punctuation boundaries still work
  const sentence = "中文。下一句";
  assert.equal(selected(sentence, expandSelection(sentence, at(sentence, "中文"), rules)), "中文。");

  // Markdown inline delimiters and paired brackets/quotes/wikilinks/inline code are not paired
  const cases: Array<{ text: string; seed: string; forbidden: string[] }> = [
    { text: "prefix **bold text** suffix", seed: "bold", forbidden: ["bold text", "**bold text**"] },
    { text: "prefix ~~strike text~~ suffix", seed: "strike", forbidden: ["strike text", "~~strike text~~"] },
    { text: "prefix ==highlight text== suffix", seed: "highlight", forbidden: ["highlight text", "==highlight text=="] },
    { text: "prefix [[My Note|My Alias]] suffix", seed: "My", forbidden: ["My Note|My Alias", "[[My Note|My Alias]]"] },
    { text: "prefix (grouped terms) suffix", seed: "grouped", forbidden: ["grouped terms", "(grouped terms)"] },
    { text: "prefix \"quoted terms\" suffix", seed: "quoted", forbidden: ["quoted terms", "\"quoted terms\""] },
    { text: "prefix `inline code` suffix", seed: "inline", forbidden: ["inline code", "`inline code`"] },
    { text: "前缀（中文 词组）后缀", seed: "中文", forbidden: ["中文 词组", "（中文 词组）"] }
  ];

  for (const { text, seed, forbidden } of cases) {
    const chain = collectExpansionChain(text, at(text, seed), rules);
    for (const rangeText of forbidden) {
      assert.ok(
        !chain.includes(rangeText),
        `expected pairs: false to skip ${JSON.stringify(rangeText)} in ${JSON.stringify(chain)}`
      );
    }
    assert.equal(chain.at(-1), text);
  }

  // Adjacent punctuation boundary still works when pairs is disabled
  const noWsRules: SelectionRules = { ...rules, whitespace: false };
  const boldText = "prefix **bold text** suffix";
  assert.equal(selected(boldText, expandSelection(boldText, at(boldText, "bold"), noWsRules)), "**bold");

  // List items, headings, and LaTeX also skip addSurroundingPairRanges when pairs is false
  const listText = "- item with (grouped terms) here";
  const listStep = expandSelection(listText, at(listText, "grouped"), rules);
  assert.equal(selected(listText, listStep), "item with (grouped terms) here");

  const headingText = "## Heading (grouped terms) title\nbody";
  const headingStep = expandSelection(headingText, at(headingText, "grouped"), rules);
  assert.equal(selected(headingText, headingStep), "## Heading (grouped terms) title");

  const latexText = "$$\\frac{a}{b}$$";
  const latexStep = expandSelection(latexText, at(latexText, "a", 1), rules);
  assert.equal(selected(latexText, latexStep), "\\frac{a}{b}");
});

test("pairs: false with punctuation: false skips both pairs and punctuation boundaries", () => {
  const rules: SelectionRules = { ...allRules, pairs: false, punctuation: false };
  const noWsRules: SelectionRules = { ...rules, whitespace: false };

  const sentence = "中文。下一句";
  assert.equal(selected(sentence, expandSelection(sentence, at(sentence, "中文"), rules)), sentence);

  const boldText = "prefix **bold text** suffix";
  assert.equal(selected(boldText, expandSelection(boldText, at(boldText, "bold"), rules)), "bold ");
  assert.equal(selected(boldText, expandSelection(boldText, at(boldText, "bold"), noWsRules)), boldText);

  const parenText = "prefix (grouped terms) suffix";
  assert.equal(selected(parenText, expandSelection(parenText, at(parenText, "grouped"), noWsRules)), parenText);

  const wikiText = "prefix [[My Note|My Alias]] suffix";
  assert.equal(selected(wikiText, expandSelection(wikiText, at(wikiText, "My"), noWsRules)), wikiText);
});

test("code block IDE-style pair expansion remains governed by rules.code rather than rules.pairs", () => {
  const codeDoc = "```js\nconst value = fn(arg);\n```";
  const arg = at(codeDoc, "arg");

  // When rules.code is on, fenced code blocks keep their own IDE-style pair expansion
  const withCodeOn = expandSelection(codeDoc, arg, { ...allRules, pairs: false, code: true });
  assert.equal(selected(codeDoc, withCodeOn), "(arg)");

  // When rules.code is off, fenced code content falls through to prose rules where pairs: false applies
  const withCodeOff = expandSelection(codeDoc, arg, {
    ...allRules,
    code: false,
    pairs: false,
    punctuation: false,
    whitespace: false
  });
  assert.equal(selected(codeDoc, withCodeOff), "const value = fn(arg);");
});

test("defaults missing pairs rule to true for backward compatibility with v1.1.1 saved settings", () => {
  const legacySavedRules = {
    whitespace: true,
    punctuation: false,
    line: true,
    list: true,
    code: true,
    latex: true,
    heading: false
  };

  assert.deepEqual(normalizeSelectionRules(legacySavedRules), {
    ...getDefaultSelectionRules(),
    punctuation: false,
    pairs: true,
    blockquote: true,
    table: true,
    heading: false
  });

  // Handles null, undefined, and invalid non-boolean values safely
  assert.deepEqual(normalizeSelectionRules(null), getDefaultSelectionRules());
  assert.deepEqual(normalizeSelectionRules(undefined), getDefaultSelectionRules());
  assert.deepEqual(
    normalizeSelectionRules({ pairs: undefined, punctuation: "yes" as unknown as boolean }),
    getDefaultSelectionRules()
  );
  assert.equal(normalizeSelectionRules({ pairs: false }).pairs, false);

  // expandSelection itself defaults omitted pairs to true
  const text = "prefix **bold text** suffix";
  const next = expandSelection(text, at(text, "bold"), legacySavedRules);
  assert.equal(selected(text, next), "bold text");
});

test("expands Markdown links, images, and Obsidian embeds inner-then-outer", () => {
  // Markdown link from text: text -> [text] -> [text](url)
  const linkDoc = "Visit [Obsidian docs](https://help.obsidian.md) today.";
  assert.deepEqual(expandSteps(linkDoc, { anchor: linkDoc.indexOf("Obsidian"), head: linkDoc.indexOf("Obsidian") }), [
    "Obsidian",
    "Obsidian docs",
    "[Obsidian docs]",
    "[Obsidian docs](https://help.obsidian.md)",
    " [Obsidian docs](https://help.obsidian.md) ",
    linkDoc
  ]);

  // Markdown link from url: url -> (url) -> [text](url)
  const simpleLink = "See [guide](url) now.";
  assert.deepEqual(expandSteps(simpleLink, { anchor: simpleLink.indexOf("url"), head: simpleLink.indexOf("url") }), [
    "url",
    "(url)",
    "[guide](url)",
    " [guide](url) ",
    simpleLink
  ]);

  // Nested parens inside link URL
  const wikiUrl = "Read [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) end.";
  const barPos = wikiUrl.indexOf("bar");
  const w1 = expandSelection(wikiUrl, { anchor: barPos, head: barPos }, allRules);
  const w2 = expandSelection(wikiUrl, { anchor: w1.from, head: w1.to }, allRules);
  const w3 = expandSelection(wikiUrl, { anchor: w2.from, head: w2.to }, allRules);
  const w4 = expandSelection(wikiUrl, { anchor: w3.from, head: w3.to }, allRules);
  const w5 = expandSelection(wikiUrl, { anchor: w4.from, head: w4.to }, allRules);
  assert.equal(selected(wikiUrl, w1), "bar");
  assert.equal(selected(wikiUrl, w2), "(bar)");
  assert.equal(selected(wikiUrl, w3), "https://en.wikipedia.org/wiki/Foo_(bar)");
  assert.equal(selected(wikiUrl, w4), "(https://en.wikipedia.org/wiki/Foo_(bar))");
  assert.equal(selected(wikiUrl, w5), "[Foo](https://en.wikipedia.org/wiki/Foo_(bar))");

  // Markdown image: alt -> [alt] -> ![alt](url)
  const imgDoc = "Here is ![diagram](img.png) inline.";
  assert.deepEqual(expandSteps(imgDoc, { anchor: imgDoc.indexOf("diagram"), head: imgDoc.indexOf("diagram") }), [
    "diagram",
    "[diagram]",
    "![diagram](img.png)",
    " ![diagram](img.png) ",
    imgDoc
  ]);

  // Linked image: alt -> [alt] -> ![alt](img.png) -> [![alt](img.png)] -> [![alt](img.png)](https://a.b)
  const linkedImg = "Click [![logo](logo.png)](https://example.com) now.";
  assert.deepEqual(expandSteps(linkedImg, { anchor: linkedImg.indexOf("logo"), head: linkedImg.indexOf("logo") }), [
    "logo",
    "[logo]",
    "![logo](logo.png)",
    "[![logo](logo.png)]",
    "[![logo](logo.png)](https://example.com)",
    " [![logo](logo.png)](https://example.com) ",
    linkedImg
  ]);

  // Obsidian embed: Note|Alias -> [[Note|Alias]] -> ![[Note|Alias]]
  const embedDoc = "See ![[Note|Alias]] here.";
  assert.deepEqual(expandSteps(embedDoc, { anchor: embedDoc.indexOf("Note"), head: embedDoc.indexOf("Note") }), [
    "Note",
    "Note|Alias",
    "[[Note|Alias]]",
    "![[Note|Alias]]",
    " ![[Note|Alias]] ",
    embedDoc
  ]);

  // Escaped bang does not attach to embed or image
  const escapedBang = "Not \\![[Note]] here.";
  const escSteps = expandSteps(escapedBang, at(escapedBang, "Note"));
  assert.ok(escSteps.includes("[[Note]]"));
  assert.ok(!escSteps.includes("![[Note]]"));

  // LaTeX `$f[x](y)$` must NOT treat `[x](y)` as a Markdown link
  const latexBrackets = "$f[x](y)$";
  const latexSteps = expandSteps(latexBrackets, at(latexBrackets, "x"));
  assert.ok(!latexSteps.includes("[x](y)"));
});

test("expands Obsidian single-line and multi-line comments (%%...%%) and nested tags (#nested/tag)", () => {
  // Single-line Obsidian comment: inner -> outer
  const inlineComment = "Before %%hidden note%% after.";
  assert.deepEqual(
    expandSteps(inlineComment, { anchor: inlineComment.indexOf("hidden"), head: inlineComment.indexOf("hidden") }),
    [
      "hidden",
      "hidden note",
      "%%hidden note%%",
      " %%hidden note%% ",
      inlineComment
    ]
  );

  // Single-line comment composed with surrounding brackets
  const nestedComment = "Text (%%secret idea%%) end.";
  assert.deepEqual(
    expandSteps(nestedComment, { anchor: nestedComment.indexOf("secret"), head: nestedComment.indexOf("secret") }),
    [
      "secret",
      "secret idea",
      "%%secret idea%%",
      "(%%secret idea%%)",
      " (%%secret idea%%) ",
      nestedComment
    ]
  );

  // Multi-line Obsidian comment with internal blank line
  const multilineComment = "# Title\n\n%%\npara one\n\npara two\n%%\n\nafter";
  const p1Pos = multilineComment.indexOf("one");
  assert.deepEqual(expandSteps(multilineComment, { anchor: p1Pos, head: p1Pos }), [
    "one",
    " one",
    "para one",
    "para one\n\npara two",
    "%%\npara one\n\npara two\n%%",
    multilineComment
  ]);

  // Multi-line Obsidian comment adjacent to surrounding text
  const adjacentComment = "before\n%%\nline 1\nline 2\n%%\nafter";
  const l1Pos = adjacentComment.indexOf("line 1");
  assert.deepEqual(expandSteps(adjacentComment, { anchor: l1Pos, head: l1Pos }), [
    "line",
    "line ",
    "line 1",
    "line 1\nline 2",
    "%%\nline 1\nline 2\n%%",
    adjacentComment
  ]);

  // Multi-line Obsidian comment with CRLF line endings (from both first and last paragraphs)
  const crlfComment = "%%\r\npara 1\r\n\r\npara 2\r\n%%";
  assert.deepEqual(
    expandSteps(crlfComment, { anchor: crlfComment.indexOf("para 1"), head: crlfComment.indexOf("para 1") }),
    [
      "para",
      "para ",
      "para 1\r",
      "para 1\r\n\r\npara 2\r",
      crlfComment
    ]
  );
  assert.deepEqual(
    expandSteps(crlfComment, { anchor: crlfComment.indexOf("para 2"), head: crlfComment.indexOf("para 2") }),
    [
      "para",
      "para ",
      "para 2\r",
      "para 1\r\n\r\npara 2\r",
      crlfComment
    ]
  );

  // Multi-line Obsidian comment inside a list item (and indented comment from opening `%%`)
  const listComment = "- item 1\n  %%\n  hidden 1\n  hidden 2\n  %%\n- item 2";
  assert.deepEqual(
    expandSteps(listComment, { anchor: listComment.indexOf("hidden 1"), head: listComment.indexOf("hidden 1") }),
    [
      "hidden",
      "  hidden 1",
      "  hidden 1\n  hidden 2",
      "  %%\n  hidden 1\n  hidden 2\n  %%",
      "item 1\n  %%\n  hidden 1\n  hidden 2\n  %%",
      "- item 1\n  %%\n  hidden 1\n  hidden 2\n  %%",
      listComment
    ]
  );

  const indentedComment = "before\n  %%\n  line 1\n  line 2\n  %%\nafter";
  const openPercentPos = indentedComment.indexOf("%%");
  assert.deepEqual(expandSteps(indentedComment, { anchor: openPercentPos, head: openPercentPos }), [
    "%",
    "  %%",
    "  %%\n  line 1\n  line 2\n  %%",
    indentedComment
  ]);

  // Unmatched delimiters inside Obsidian comments must NOT corrupt surrounding pairs, links, emphasis, or quotes
  const unmatchedParenInComment = "Text (before %% ( %% after) end.";
  assert.equal(
    selected(unmatchedParenInComment, expandSelection(unmatchedParenInComment, at(unmatchedParenInComment, "before"), allRules)),
    "before %% ( %% after"
  );
  assert.equal(
    selected(unmatchedParenInComment, expandSelection(unmatchedParenInComment, at(unmatchedParenInComment, "after"), allRules)),
    "before %% ( %% after"
  );

  const unmatchedCloseInComment = "Text (before %% ) %% after) end.";
  assert.equal(
    selected(unmatchedCloseInComment, expandSelection(unmatchedCloseInComment, at(unmatchedCloseInComment, "before"), allRules)),
    "before %% ) %% after"
  );

  const unmatchedBracketLink = "Before [outer %% [ %% text](url) after.";
  const linkStep1 = expandSelection(unmatchedBracketLink, at(unmatchedBracketLink, "outer"), allRules);
  const linkStep2 = expandSelection(unmatchedBracketLink, { anchor: linkStep1.from, head: linkStep1.to }, allRules);
  const linkStep3 = expandSelection(unmatchedBracketLink, { anchor: linkStep2.from, head: linkStep2.to }, allRules);
  assert.equal(selected(unmatchedBracketLink, linkStep1), "outer %% [ %% text");
  assert.equal(selected(unmatchedBracketLink, linkStep2), "[outer %% [ %% text]");
  assert.equal(selected(unmatchedBracketLink, linkStep3), "[outer %% [ %% text](url)");

  const unmatchedBoldComment = "Text **bold %%foo**%% more** end.";
  assert.equal(
    selected(unmatchedBoldComment, expandSelection(unmatchedBoldComment, at(unmatchedBoldComment, "bold"), allRules)),
    "bold %%foo**%% more"
  );

  const unmatchedQuoteComment = 'Text "before %% " %% after" end.';
  assert.equal(
    selected(unmatchedQuoteComment, expandSelection(unmatchedQuoteComment, at(unmatchedQuoteComment, "before"), allRules)),
    'before %% " %% after'
  );

  // Valid pairs inside Obsidian comments still expand locally
  const localPairInComment = "Before %%say (hello world)%% after.";
  assert.deepEqual(
    expandSteps(localPairInComment, { anchor: localPairInComment.indexOf("hello"), head: localPairInComment.indexOf("hello") }),
    [
      "hello",
      "hello world",
      "(hello world)",
      "say (hello world)",
      "%%say (hello world)%%",
      " %%say (hello world)%% ",
      localPairInComment
    ]
  );

  // Comments inside inline code or fenced code are ignored
  const codeComment = "Use `%%literal%%` here.";
  assert.deepEqual(expandSteps(codeComment, at(codeComment, "literal")), [
    "%%literal%%",
    "`%%literal%%`",
    " `%%literal%%` ",
    codeComment
  ]);

  // Obsidian nested tags: word -> full #nested/tag without being truncated at '/'
  const nestedTagDoc = "Filed under #project/obsidian/plugin today.";
  assert.deepEqual(
    expandSteps(nestedTagDoc, { anchor: nestedTagDoc.indexOf("obsidian"), head: nestedTagDoc.indexOf("obsidian") }),
    [
      "obsidian",
      "#project/obsidian/plugin",
      " #project/obsidian/plugin ",
      nestedTagDoc
    ]
  );

  // CJK nested tag and hyphenated/alphanumeric tags
  const cjkTagDoc = "分类 #知识库/2026-笔记/v2 完成";
  assert.equal(
    selected(cjkTagDoc, expandSelection(cjkTagDoc, at(cjkTagDoc, "笔记"), allRules)),
    "#知识库/2026-笔记/v2"
  );

  // Pure numeric `#1984`, URL fragment, HTML entity `&#123;`, punctuation-adjacent `#`,
  // wikilink/embed heading refs, Markdown anchor links, and inline code `#code/tag` are NOT tags
  const nonTags = "Issue #1984 and https://a.com/#frag and &#123; and a,#tag and color:#fff and `prefix #code/tag suffix` end.";
  assert.notEqual(selected(nonTags, expandSelection(nonTags, at(nonTags, "1984"), allRules)), "#1984");
  assert.notEqual(selected(nonTags, expandSelection(nonTags, at(nonTags, "frag"), allRules)), "#frag");
  assert.notEqual(selected(nonTags, expandSelection(nonTags, at(nonTags, "123"), allRules)), "#123");
  assert.notEqual(selected(nonTags, expandSelection(nonTags, at(nonTags, "tag"), allRules)), "#tag");
  assert.notEqual(selected(nonTags, expandSelection(nonTags, at(nonTags, "fff"), allRules)), "#fff");
  assert.notEqual(selected(nonTags, expandSelection(nonTags, at(nonTags, "code"), allRules)), "#code/tag");

  for (const [doc, seed] of [
    ["See [[#Heading|Alias]] here.", "Heading"],
    ["See ![[#Heading|Alias]] here.", "Heading"],
    ["See [[Note #Heading]] here.", "Heading"],
    ["See [text](url #heading) here.", "heading"],
    ["See [text](https://a.com/?#tag) here.", "tag"]
  ] as const) {
    assert.notEqual(
      selected(doc, expandSelection(doc, at(doc, seed), allRules)),
      `#${seed}`,
      `should not match #${seed} as tag in: ${doc}`
    );
  }

  // Respects rules.pairs: false
  const noPairs: SelectionRules = { ...allRules, pairs: false };
  const noPairTagSteps = expandSteps(nestedTagDoc, at(nestedTagDoc, "obsidian"), 12);
  assert.ok(noPairTagSteps.includes("#project/obsidian/plugin"));
  assert.notEqual(
    selected(nestedTagDoc, expandSelection(nestedTagDoc, at(nestedTagDoc, "obsidian"), noPairs)),
    "#project/obsidian/plugin"
  );
});

test("expands blockquotes, nested blockquotes, and Obsidian Callouts layer by layer", () => {
  // Simple multi-line blockquote separated from surrounding paragraphs
  const quoteDoc = "Intro paragraph\n\n> First quoted line\n> Second quoted line\n\nOutro paragraph";
  assert.deepEqual(
    expandSteps(quoteDoc, { anchor: quoteDoc.indexOf("First"), head: quoteDoc.indexOf("First") }),
    [
      "First",
      "First quoted line",
      "> First quoted line",
      "> First quoted line\n> Second quoted line",
      quoteDoc
    ]
  );

  // Nested blockquote: inner line -> inner block -> outer block -> document
  const nestedQuote = [
    "> Outer top",
    "> > Inner first line",
    "> > Inner second line",
    "> Outer bottom"
  ].join("\n");
  assert.deepEqual(
    expandSteps(nestedQuote, { anchor: nestedQuote.indexOf("Inner"), head: nestedQuote.indexOf("Inner") }),
    [
      "Inner",
      "Inner first line",
      "> > Inner first line",
      "> > Inner first line\n> > Inner second line",
      nestedQuote
    ]
  );

  // Obsidian Callout (with foldable marker): word -> body line -> callout body -> full callout -> document
  const calloutDoc = [
    "Before",
    "",
    "> [!tip]+ Quick Tip",
    "> First body line",
    "> Second body line",
    "",
    "After"
  ].join("\n");
  assert.deepEqual(
    expandSteps(calloutDoc, { anchor: calloutDoc.indexOf("First"), head: calloutDoc.indexOf("First") }),
    [
      "First",
      "First body line",
      "> First body line",
      "> First body line\n> Second body line",
      "> [!tip]+ Quick Tip\n> First body line\n> Second body line",
      calloutDoc
    ]
  );

  // Nested callout inside an outer blockquote
  const nestedCallout = [
    "> Outer intro",
    "> > [!warning] Watch out",
    "> > Nested line one",
    "> > Nested line two",
    "> Outer end"
  ].join("\n");
  assert.deepEqual(
    expandSteps(nestedCallout, { anchor: nestedCallout.indexOf("Nested"), head: nestedCallout.indexOf("Nested") }),
    [
      "Nested",
      "Nested line one",
      "> > Nested line one",
      "> > Nested line one\n> > Nested line two",
      "> > [!warning] Watch out\n> > Nested line one\n> > Nested line two",
      nestedCallout
    ]
  );

  // CRLF blockquote must not emit a phantom 1-byte \r step
  const crlfQuote = "> hello\r\n> world";
  assert.deepEqual(
    expandSteps(crlfQuote, { anchor: crlfQuote.indexOf("hello"), head: crlfQuote.indexOf("hello") }),
    ["hello", "> hello\r", crlfQuote]
  );

  // Disabled blockquote rule falls back to normal paragraph expansion
  const noQuoteRules: SelectionRules = { ...allRules, blockquote: false };
  const plainSteps: string[] = [];
  let state: SelectionState = { anchor: quoteDoc.indexOf("First"), head: quoteDoc.indexOf("First") };
  for (let i = 0; i < 6; i += 1) {
    const next = expandSelection(quoteDoc, state, noQuoteRules);
    if (next.from === state.anchor && next.to === state.head) break;
    plainSteps.push(selected(quoteDoc, next));
    state = { anchor: next.from, head: next.to };
  }
  assert.ok(!plainSteps.includes("First quoted line"));
  assert.ok(plainSteps.includes("> First quoted line"));
  assert.ok(plainSteps.includes("> First quoted line\n> Second quoted line"));
});

test("expands Markdown tables from cell content to cell, row, and full table", () => {
  const tableDoc = [
    "Intro",
    "",
    "| Name | Description |",
    "| --- | :---: |",
    "| Alpha | **bold value** here |",
    "| Beta | escaped \\| pipe |",
    "",
    "Outro"
  ].join("\n");

  // Cell with Markdown formatting -> bold -> cell content -> cell with pipes -> row -> table -> doc
  assert.deepEqual(
    expandSteps(tableDoc, { anchor: tableDoc.indexOf("bold"), head: tableDoc.indexOf("bold") }),
    [
      "bold",
      "bold value",
      "**bold value**",
      "**bold value** here",
      "| **bold value** here |",
      "| Alpha | **bold value** here |",
      [
        "| Name | Description |",
        "| --- | :---: |",
        "| Alpha | **bold value** here |",
        "| Beta | escaped \\| pipe |"
      ].join("\n"),
      tableDoc
    ]
  );

  // Escaped pipe inside a table cell does not split the cell
  assert.deepEqual(
    expandSteps(tableDoc, { anchor: tableDoc.indexOf("escaped"), head: tableDoc.indexOf("escaped") }),
    [
      "escaped",
      "escaped \\| pipe",
      "| escaped \\| pipe |",
      "| Beta | escaped \\| pipe |",
      [
        "| Name | Description |",
        "| --- | :---: |",
        "| Alpha | **bold value** here |",
        "| Beta | escaped \\| pipe |"
      ].join("\n"),
      tableDoc
    ]
  );

  // Pipe-less outer borders table
  const outerlessTable = "Col A | Col B\n--- | ---\nval one | val two";
  assert.deepEqual(
    expandSteps(outerlessTable, { anchor: outerlessTable.indexOf("one"), head: outerlessTable.indexOf("one") }),
    [
      "one",
      "val one",
      "val one |",
      "val one | val two",
      outerlessTable
    ]
  );

  // Table nested inside a blockquote
  const quotedTable = [
    "> Notes:",
    "> | Key | Val |",
    "> | --- | --- |",
    "> | k1 | v1 v2 |"
  ].join("\n");
  assert.deepEqual(
    expandSteps(quotedTable, { anchor: quotedTable.indexOf("v1"), head: quotedTable.indexOf("v1") }),
    [
      "v1",
      "v1 v2",
      "| v1 v2 |",
      "| k1 | v1 v2 |",
      "> | k1 | v1 v2 |",
      "> | Key | Val |\n> | --- | --- |\n> | k1 | v1 v2 |",
      quotedTable
    ]
  );

  // 1-column CRLF table has no phantom 1-byte \r step
  const crlfSingleCol = "| Header |\r\n| --- |\r\n| Cell |";
  assert.deepEqual(
    expandSteps(crlfSingleCol, { anchor: crlfSingleCol.indexOf("Header"), head: crlfSingleCol.indexOf("Header") }),
    ["Header", "| Header |", crlfSingleCol]
  );

  // Disabled table rule skips cell/table layers
  const noTable: SelectionRules = { ...allRules, table: false };
  const firstAfterWord = expandSelection(tableDoc, at(tableDoc, "Alpha"), noTable);
  assert.notEqual(selected(tableDoc, firstAfterWord), "| Alpha |");
  assert.equal(selected(tableDoc, firstAfterWord), "| Alpha | **");
});

test("expands YAML frontmatter properties, lists, nested values, and block content", () => {
  const fmDoc = [
    "---",
    "title: Quick Expand Selection",
    "tags:",
    "  - obsidian plugin",
    "  - markdown",
    "meta:",
    "  author: Alice Smith",
    "  version: 2",
    "aliases: [qes, expand]",
    "---",
    "",
    "Body text"
  ].join("\n");
  const fmContent = fmDoc.slice(4, fmDoc.indexOf("\n---"));
  const fmFull = fmDoc.slice(0, fmDoc.indexOf("\n---") + 4);

  // Single-line property value -> key-value -> frontmatter content -> frontmatter block -> doc
  assert.deepEqual(
    expandSteps(fmDoc, { anchor: fmDoc.indexOf("Expand"), head: fmDoc.indexOf("Expand") }),
    [
      "Expand",
      "Quick Expand Selection",
      "title: Quick Expand Selection",
      fmContent,
      fmFull,
      fmDoc
    ]
  );

  // Multi-line YAML list item value -> list item line -> full list value -> key-value -> content -> block
  assert.deepEqual(
    expandSteps(fmDoc, { anchor: fmDoc.indexOf("obsidian"), head: fmDoc.indexOf("obsidian") }),
    [
      "obsidian",
      "obsidian plugin",
      "  - obsidian plugin",
      "  - obsidian plugin\n  - markdown",
      "tags:\n  - obsidian plugin\n  - markdown",
      fmContent,
      fmFull,
      fmDoc
    ]
  );

  // Nested YAML object property value -> nested line -> object value -> parent key-value -> content -> block
  assert.deepEqual(
    expandSteps(fmDoc, { anchor: fmDoc.indexOf("Alice"), head: fmDoc.indexOf("Alice") }),
    [
      "Alice",
      "Alice Smith",
      "  author: Alice Smith",
      "  author: Alice Smith\n  version: 2",
      "meta:\n  author: Alice Smith\n  version: 2",
      fmContent,
      fmFull,
      fmDoc
    ]
  );

  // Inline YAML array supports pair expansion before full property
  assert.deepEqual(
    expandSteps(fmDoc, { anchor: fmDoc.indexOf("qes"), head: fmDoc.indexOf("qes") }),
    [
      "qes",
      "qes, expand",
      "[qes, expand]",
      "aliases: [qes, expand]",
      fmContent,
      fmFull,
      fmDoc
    ]
  );

  // CRLF frontmatter single-word property value has no phantom \r step
  const crlfFm = "---\r\ntitle: Note\r\nauthor: Me\r\n---\r\n\r\nBody";
  assert.deepEqual(
    expandSteps(crlfFm, { anchor: crlfFm.indexOf("Note"), head: crlfFm.indexOf("Note") }),
    [
      "Note",
      "title: Note\r",
      "title: Note\r\nauthor: Me\r",
      "---\r\ntitle: Note\r\nauthor: Me\r\n---\r",
      crlfFm
    ]
  );

  // YAML comment after key does not break column-0 lists, indented lists, or empty keys
  const commentColZeroList = "---\ntags: # my tags\n- alpha one\n- beta two\nauthor: Bob\n---\nBody";
  assert.deepEqual(
    expandSteps(commentColZeroList, {
      anchor: commentColZeroList.indexOf("alpha"),
      head: commentColZeroList.indexOf("alpha")
    }),
    [
      "alpha",
      "alpha one",
      "- alpha one",
      "- alpha one\n- beta two",
      "tags: # my tags\n- alpha one\n- beta two",
      "tags: # my tags\n- alpha one\n- beta two\nauthor: Bob",
      "---\ntags: # my tags\n- alpha one\n- beta two\nauthor: Bob\n---",
      commentColZeroList
    ]
  );

  const commentIndentedList = "---\ntags: # my tags\n  - alpha one\n  - beta two\nauthor: Bob\n---\nBody";
  assert.deepEqual(
    expandSteps(commentIndentedList, {
      anchor: commentIndentedList.indexOf("alpha"),
      head: commentIndentedList.indexOf("alpha")
    }),
    [
      "alpha",
      "alpha one",
      "  - alpha one",
      "  - alpha one\n  - beta two",
      "tags: # my tags\n  - alpha one\n  - beta two",
      "tags: # my tags\n  - alpha one\n  - beta two\nauthor: Bob",
      "---\ntags: # my tags\n  - alpha one\n  - beta two\nauthor: Bob\n---",
      commentIndentedList
    ]
  );

  // Multi-line YAML flow array with column-0 closing bracket (and unclosed safety)
  const multilineFlow = "---\ntags: [\n  alpha,\n  beta\n]\nauthor: Bob\n---\nBody";
  assert.deepEqual(
    expandSteps(multilineFlow, {
      anchor: multilineFlow.indexOf("alpha"),
      head: multilineFlow.indexOf("alpha")
    }),
    [
      "alpha",
      "  alpha,",
      "[\n  alpha,\n  beta\n]",
      "tags: [\n  alpha,\n  beta\n]",
      "tags: [\n  alpha,\n  beta\n]\nauthor: Bob",
      "---\ntags: [\n  alpha,\n  beta\n]\nauthor: Bob\n---",
      multilineFlow
    ]
  );

  const unclosedFlow = "---\ntitle: [draft\nauthor: Bob\n---\nBody";
  assert.deepEqual(
    expandSteps(unclosedFlow, {
      anchor: unclosedFlow.indexOf("draft"),
      head: unclosedFlow.indexOf("draft")
    }),
    [
      "draft",
      "[draft",
      "title: [draft",
      "title: [draft\nauthor: Bob",
      "---\ntitle: [draft\nauthor: Bob\n---",
      unclosedFlow
    ]
  );

  // Mid-word apostrophe in plain YAML flow scalar does not open single-quoted mode
  const apostropheFlow = "---\ntags: [don't]\nnote: see 1]\n---\nBody";
  assert.deepEqual(
    expandSteps(apostropheFlow, {
      anchor: apostropheFlow.indexOf("don"),
      head: apostropheFlow.indexOf("don")
    }),
    [
      "don",
      "don't",
      "[don't]",
      "tags: [don't]",
      "tags: [don't]\nnote: see 1]",
      "---\ntags: [don't]\nnote: see 1]\n---",
      apostropheFlow
    ]
  );
});

test("isolates blockquote pair scanning across callout, blank quote, nested quote, and table boundaries", () => {
  // 1. Callout title unmatched delimiter must not leak into callout body
  const calloutLeak = "> [!note] Title (draft\n> Body line with note)";
  assert.deepEqual(
    expandSteps(calloutLeak, { anchor: calloutLeak.indexOf("note)"), head: calloutLeak.indexOf("note)") }),
    ["note", "Body line with note)", "> Body line with note)", calloutLeak]
  );

  // 2. Blank `>` line separates quoted paragraphs for pair scanning
  const blankQuoteSep = "> Para 1 (open\n>\n> Para 2 close)";
  assert.deepEqual(
    expandSteps(blankQuoteSep, { anchor: blankQuoteSep.indexOf("open"), head: blankQuoteSep.indexOf("open") }),
    ["open", "Para 1 (open", "> Para 1 (open", blankQuoteSep]
  );

  // 3. Outer blockquote unmatched delimiter must not leak into nested `> >` blockquote
  const nestedLeak = "> Outer 1 (open\n> > Inner close)\n> Outer 2";
  assert.deepEqual(
    expandSteps(nestedLeak, { anchor: nestedLeak.indexOf("open"), head: nestedLeak.indexOf("open") }),
    ["open", "Outer 1 (open", "> Outer 1 (open", nestedLeak]
  );

  // 4. Outer blockquote unmatched delimiter must not leak into an embedded table
  const tableLeak = "> Before (open\n> | A | B |\n> | - | - |\n> | close) | x |";
  assert.deepEqual(
    expandSteps(tableLeak, { anchor: tableLeak.indexOf("open"), head: tableLeak.indexOf("open") }),
    ["open", "Before (open", "> Before (open", tableLeak]
  );

  // 5. Legitimate multi-line pair inside the same quoted paragraph still expands
  const validMultiLine = "> Start (hello\n> world) end";
  assert.deepEqual(
    expandSteps(validMultiLine, { anchor: validMultiLine.indexOf("hello"), head: validMultiLine.indexOf("hello") }),
    ["hello", "hello\n> world", "(hello\n> world)", validMultiLine]
  );

  // 6. Callout header containing `|` followed by delimiter-like line is NOT misparsed as a GFM table
  const calloutWithPipe = "> [!note] A | B\n> --- | ---\n> 1 | 2";
  assert.deepEqual(
    expandSteps(calloutWithPipe, { anchor: calloutWithPipe.indexOf("1"), head: calloutWithPipe.indexOf("1") }),
    ["1", "1 | 2", "> 1 | 2", "> --- | ---\n> 1 | 2", calloutWithPipe]
  );

  // 7. Blank blockquote separator line with trailing spaces still isolates quoted paragraphs
  const blankQuoteWithSpaces = "> Para 1 (open\n>   \n> Para 2 close)";
  assert.deepEqual(
    expandSteps(blankQuoteWithSpaces, {
      anchor: blankQuoteWithSpaces.indexOf("open"),
      head: blankQuoteWithSpaces.indexOf("open")
    }),
    ["open", "Para 1 (open", "> Para 1 (open", blankQuoteWithSpaces]
  );

  // 8. Quoted multiline Obsidian comment delimiter isolates surrounding blockquote lines
  const quotedComment = "> Before (open\n> %%\n> secret\n> %%\n> After close)";
  assert.deepEqual(
    expandSteps(quotedComment, {
      anchor: quotedComment.indexOf("open"),
      head: quotedComment.indexOf("open")
    }),
    ["open", "Before (open", "> Before (open", quotedComment]
  );
});

test("expands CamelCase, PascalCase, acronyms, digits, and snake_case subwords when rules.subword is enabled", () => {
  const subwordRules: SelectionRules = { ...allRules, subword: true };

  const expandWith = (doc: string, pos: number, rules: SelectionRules, limit = 10): string[] => {
    const steps: string[] = [];
    let state: SelectionState = { anchor: pos, head: pos };
    for (let i = 0; i < limit; i += 1) {
      const next = expandSelection(doc, state, rules);
      if (next.from === state.anchor && next.to === state.head) break;
      steps.push(selected(doc, next));
      state = { anchor: next.from, head: next.to };
    }
    return steps;
  };

  // CamelCase in prose: subword -> full identifier -> boundaries -> line
  const camelDoc = "Call getUserName now";
  assert.deepEqual(expandWith(camelDoc, camelDoc.indexOf("User"), subwordRules), [
    "User",
    "getUserName",
    " getUserName ",
    camelDoc
  ]);

  // First subword of CamelCase must still expand to full identifier before adjacent space
  assert.deepEqual(expandWith(camelDoc, camelDoc.indexOf("get"), subwordRules), [
    "get",
    "getUserName",
    " getUserName ",
    camelDoc
  ]);

  // Acronym boundary: XMLHttpRequest -> XML / Http / Request -> XMLHttpRequest
  const acronymDoc = "Use XMLHttpRequest here";
  assert.deepEqual(expandWith(acronymDoc, acronymDoc.indexOf("XML"), subwordRules).slice(0, 2), [
    "XML",
    "XMLHttpRequest"
  ]);
  assert.deepEqual(expandWith(acronymDoc, acronymDoc.indexOf("Http"), subwordRules).slice(0, 2), [
    "Http",
    "XMLHttpRequest"
  ]);
  assert.deepEqual(expandWith(acronymDoc, acronymDoc.indexOf("Request"), subwordRules).slice(0, 2), [
    "Request",
    "XMLHttpRequest"
  ]);

  // snake_case & SCREAMING_SNAKE_CASE & digits
  const snakeDoc = "Plugin quick_expand_selection v1_2_3 foo2Bar MAX_RETRY_COUNT";
  assert.deepEqual(expandWith(snakeDoc, snakeDoc.indexOf("expand"), subwordRules).slice(0, 2), [
    "expand",
    "quick_expand_selection"
  ]);
  assert.deepEqual(expandWith(snakeDoc, snakeDoc.indexOf("2Bar"), subwordRules).slice(0, 2), [
    "2",
    "foo2Bar"
  ]);
  assert.deepEqual(expandWith(snakeDoc, snakeDoc.indexOf("RETRY"), subwordRules).slice(0, 2), [
    "RETRY",
    "MAX_RETRY_COUNT"
  ]);

  // Fenced code block supports subword -> full identifier -> code pairs -> code line
  const codeDoc = "```ts\nconst val = parseHTMLDocument(quick_expand_selection);\n```";
  assert.deepEqual(expandWith(codeDoc, codeDoc.indexOf("HTML"), subwordRules), [
    "HTML",
    "parseHTMLDocument",
    "const val = parseHTMLDocument(quick_expand_selection);",
    codeDoc
  ]);
  assert.deepEqual(expandWith(codeDoc, codeDoc.indexOf("expand"), subwordRules), [
    "expand",
    "quick_expand_selection",
    "(quick_expand_selection)",
    "const val = parseHTMLDocument(quick_expand_selection);",
    codeDoc
  ]);

  // Default rules (subword: false) keep selecting full identifier on first press
  assert.equal(selected(camelDoc, expandSelection(camelDoc, { anchor: camelDoc.indexOf("User"), head: camelDoc.indexOf("User") }, allRules)), "getUserName");
  assert.equal(selected(snakeDoc, expandSelection(snakeDoc, { anchor: snakeDoc.indexOf("expand"), head: snakeDoc.indexOf("expand") }, allRules)), "quick_expand_selection");
});

test("expands sentences cleanly across English, CJK, quotes, abbreviations, versions, and Markdown formatting when rules.sentence is enabled", () => {
  const sentenceRules: SelectionRules = { ...allRules, sentence: true };

  const expandWith = (doc: string, pos: number, rules: SelectionRules, limit = 12): string[] => {
    const steps: string[] = [];
    let state: SelectionState = { anchor: pos, head: pos };
    for (let i = 0; i < limit; i += 1) {
      const next = expandSelection(doc, state, rules);
      if (next.from === state.anchor && next.to === state.head) break;
      steps.push(selected(doc, next));
      state = { anchor: next.from, head: next.to };
    }
    return steps;
  };

  // Multi-sentence English line (start word, end word, second sentence start)
  const enDoc = "First sentence. Second sentence.";
  assert.deepEqual(expandWith(enDoc, enDoc.indexOf("First"), sentenceRules), [
    "First",
    "First ",
    "First sentence.",
    enDoc
  ]);
  assert.deepEqual(expandWith(enDoc, enDoc.indexOf("sentence"), sentenceRules), [
    "sentence",
    " sentence.",
    "First sentence.",
    enDoc
  ]);
  assert.deepEqual(expandWith(enDoc, enDoc.indexOf("Second"), sentenceRules), [
    "Second",
    "Second ",
    "Second sentence.",
    enDoc
  ]);

  // Multi-sentence CJK line including `。`, `？`, `！`, `；`
  const cjkDoc = "第一句。第二句？第三句！";
  assert.deepEqual(expandWith(cjkDoc, cjkDoc.indexOf("第二"), sentenceRules), [
    "第二",
    "第二句",
    "第二句？",
    cjkDoc
  ]);
  const cjkSemiDoc = "第一句；第二句。第三句！";
  assert.deepEqual(expandWith(cjkSemiDoc, cjkSemiDoc.indexOf("第一"), sentenceRules), [
    "第",
    "第一句",
    "第一句；",
    cjkSemiDoc
  ]);

  // Quotes wrapping sentence endings (Chinese and English)
  const cjkQuote = "他说：“你好。”然后走了。";
  assert.deepEqual(expandWith(cjkQuote, cjkQuote.indexOf("你好"), sentenceRules), [
    "你好",
    "你好。",
    "“你好。”",
    "：“你好。”",
    "他说：“你好。”",
    cjkQuote
  ]);

  // Multiple sentences inside quotes expand inner sentence -> quote -> outer sentence -> line
  const multiInsideQuote = "他说：“第一句。第二句。”然后走了。";
  assert.deepEqual(expandWith(multiInsideQuote, multiInsideQuote.indexOf("第二"), sentenceRules), [
    "第二",
    "第二句",
    "第二句。",
    "第一句。第二句。",
    "“第一句。第二句。”",
    "：“第一句。第二句。”",
    "他说：“第一句。第二句。”",
    multiInsideQuote
  ]);

  const enQuote = 'She said "Hello." Then she left.';
  assert.deepEqual(expandWith(enQuote, enQuote.indexOf("Hello"), sentenceRules), [
    "Hello",
    "Hello.",
    '"Hello."',
    ' "Hello."',
    'She said "Hello."',
    enQuote
  ]);

  // Abbreviations, decimals, versions, dotted identifiers, URLs, and inline formatting do NOT cause false breaks
  const trickyDoc = "Use e.g. This tool and Dr. Smith noted pi is 3.14 in v1.1.0 via foo.bar() and https://a.com/v1.0. Next sentence.";
  const trickySteps = expandWith(trickyDoc, trickyDoc.indexOf("Smith"), sentenceRules);
  assert.ok(
    trickySteps.includes("Use e.g. This tool and Dr. Smith noted pi is 3.14 in v1.1.0 via foo.bar() and https://a.com/v1.0."),
    `expected full first sentence without abbreviation/decimal split, got: ${JSON.stringify(trickySteps)}`
  );

  // Markdown bold wrapping trailing period stays attached to the sentence
  const boldSentence = "Check **bold.** Next sentence.";
  assert.deepEqual(expandWith(boldSentence, boldSentence.indexOf("bold"), sentenceRules), [
    "bold",
    "bold.",
    "**bold.**",
    " **bold.**",
    "Check **bold.**",
    boldSentence
  ]);

  // Soft-wrapped multi-line sentence comes after single line and before full paragraph
  const wrappedDoc = "First sentence starts here\nand continues here. Second sentence.";
  assert.deepEqual(expandWith(wrappedDoc, wrappedDoc.indexOf("starts"), sentenceRules), [
    "starts",
    " starts ",
    "First sentence starts here",
    "First sentence starts here\nand continues here.",
    wrappedDoc
  ]);

  // Sentences inside lists, blockquotes, and table cells
  const listSent = "- First item sentence. Second item sentence.";
  assert.deepEqual(expandWith(listSent, listSent.indexOf("First"), sentenceRules), [
    "First",
    "First item sentence.",
    "First item sentence. Second item sentence.",
    listSent
  ]);

  const quoteSent = "> First quote sentence. Second quote sentence.";
  assert.deepEqual(expandWith(quoteSent, quoteSent.indexOf("First"), sentenceRules), [
    "First",
    "First quote sentence.",
    "First quote sentence. Second quote sentence.",
    quoteSent
  ]);

  const tableSent = "| First cell sentence. Second cell sentence. | Other |\n| --- | --- |";
  assert.deepEqual(expandWith(tableSent, tableSent.indexOf("First"), sentenceRules).slice(0, 4), [
    "First",
    "First cell sentence.",
    "First cell sentence. Second cell sentence.",
    "| First cell sentence. Second cell sentence. |"
  ]);

  // Works even when Intl.Segmenter is unavailable (fallback splitter)
  const intlObj = Intl as unknown as { Segmenter?: unknown };
  const originalSegmenter = intlObj.Segmenter;
  try {
    intlObj.Segmenter = undefined;
    assert.deepEqual(expandWith(enDoc, enDoc.indexOf("First"), sentenceRules), [
      "First",
      "First ",
      "First sentence.",
      enDoc
    ]);
    assert.deepEqual(expandWith(cjkQuote, cjkQuote.indexOf("你好"), sentenceRules), [
      "你好",
      "你好。",
      "“你好。”",
      "：“你好。”",
      "他说：“你好。”",
      cjkQuote
    ]);
  } finally {
    intlObj.Segmenter = originalSegmenter;
  }

  // Default rules (sentence: false) skip sentence layer
  assert.deepEqual(expandWith(enDoc, enDoc.indexOf("First"), allRules), [
    "First",
    "First ",
    enDoc
  ]);

  // Multi-line blockquote & callout sentences strip `> ` on single-line sentences and preserve line content
  const multiQuoteSent = "> First sentence.\n> Second sentence.";
  assert.deepEqual(expandWith(multiQuoteSent, multiQuoteSent.indexOf("Second"), sentenceRules), [
    "Second",
    "Second sentence.",
    "> Second sentence.",
    multiQuoteSent
  ]);
  const wrappedQuoteSent = "> First line\n> continues here. Second sentence.";
  assert.deepEqual(expandWith(wrappedQuoteSent, wrappedQuoteSent.indexOf("First"), sentenceRules), [
    "First",
    "First line",
    "> First line",
    "> First line\n> continues here.",
    wrappedQuoteSent
  ]);

  // CJK prose with URL followed directly by `。` splits cleanly
  const cjkUrl = "访问 https://a.com/x.y。下一句。";
  assert.deepEqual(expandWith(cjkUrl, cjkUrl.indexOf("访问"), sentenceRules), [
    "访问",
    "访问 ",
    "访问 https://a.com/x.y。",
    cjkUrl
  ]);

  // Underscore italic/bold wrapping trailing period splits cleanly
  const underscoreBold = "Check __bold.__ Next sentence.";
  assert.ok(expandWith(underscoreBold, underscoreBold.indexOf("bold"), sentenceRules).includes("Check __bold.__"));
  const underscoreEm = "Check _em._ Next sentence.";
  assert.ok(expandWith(underscoreEm, underscoreEm.indexOf("em"), sentenceRules).includes("Check _em._"));

  // Inline code ending with sentence punctuation splits cleanly while internal dots stay protected
  const codeEndSent = "Run `code.` Next sentence.";
  assert.ok(expandWith(codeEndSent, codeEndSent.indexOf("Run"), sentenceRules).includes("Run `code.`"));
  const codeInternalDot = "Run `a. b` today. Next sentence.";
  assert.ok(expandWith(codeInternalDot, codeInternalDot.indexOf("Run"), sentenceRules).includes("Run `a. b` today."));

  // Single-quoted multi-sentence spans and curly apostrophes inside curly quotes
  const singleQuoteMulti = "She said 'First. Second.' Then she left.";
  const sqSteps = expandWith(singleQuoteMulti, singleQuoteMulti.indexOf("First"), sentenceRules);
  assert.ok(sqSteps.includes("First."));
  assert.ok(sqSteps.includes("First. Second."));
  assert.ok(sqSteps.includes("'First. Second.'"));
  assert.ok(sqSteps.includes("She said 'First. Second.'"));

  const curlyAposQuote = "She said ‘I don’t know. Really.’ Next.";
  const caSteps = expandWith(curlyAposQuote, curlyAposQuote.indexOf("know"), sentenceRules);
  assert.ok(caSteps.includes("I don’t know."));
  assert.ok(caSteps.includes("I don’t know. Really."));
  assert.ok(caSteps.includes("She said ‘I don’t know. Really.’"));

  // CJK word-run step is preserved before sentence in lists, blockquotes, tables, and headings
  const cjkList = "- 写作很重要。下一句。";
  assert.deepEqual(expandWith(cjkList, cjkList.indexOf("写"), sentenceRules), [
    "写作",
    "写作很重要",
    "写作很重要。",
    "写作很重要。下一句。",
    cjkList
  ]);

  // Single-sentence paragraph still expands to sentence when rules.line is disabled
  const singleSentPara = "Only one sentence here.\n\nSecond paragraph.";
  const sentenceNoLine: SelectionRules = { ...sentenceRules, line: false };
  assert.deepEqual(expandWith(singleSentPara, singleSentPara.indexOf("Only"), sentenceNoLine), [
    "Only",
    "Only ",
    "Only one sentence here.",
    singleSentPara
  ]);

  // Fallback splitter without Intl.Segmenter handles Markdown formatting around sentence endings
  const intlObj2 = Intl as unknown as { Segmenter?: unknown };
  const originalSegmenter2 = intlObj2.Segmenter;
  try {
    intlObj2.Segmenter = undefined;
    assert.ok(expandWith(boldSentence, boldSentence.indexOf("bold"), sentenceRules).includes("Check **bold.**"));
    assert.ok(expandWith(underscoreEm, underscoreEm.indexOf("em"), sentenceRules).includes("Check _em._"));
  } finally {
    intlObj2.Segmenter = originalSegmenter2;
  }

  // Performance regression guard: 15KB quoted multi-sentence paragraph stays linear and fast
  const longQuoted = `"${"Check v1.2.3 and foo.bar. ".repeat(600)}" Next.`;
  const startMs = performance.now();
  expandSelection(longQuoted, { anchor: 10, head: 15 }, sentenceRules);
  assert.ok(performance.now() - startMs < 250, "expected O(N) sentence splitting on 15KB quoted paragraph");

  // CJK single quotes `‘…’` surrounded by Hanzi must still pair (both default rules and sentence: true)
  const cjkSingleQuoteBaseline = "他读了‘红楼 梦’这本书。";
  const cjkSqBaselineSteps = expandWith(cjkSingleQuoteBaseline, cjkSingleQuoteBaseline.indexOf("红楼"), allRules);
  assert.ok(cjkSqBaselineSteps.includes("红楼 梦"));
  assert.ok(cjkSqBaselineSteps.includes("‘红楼 梦’"));

  const cjkSingleQuoteSent = "她说‘你好！再见’然后走了。下一句。";
  const cjkSqSentSteps = expandWith(cjkSingleQuoteSent, cjkSingleQuoteSent.indexOf("你好"), sentenceRules);
  assert.ok(cjkSqSentSteps.includes("你好！"));
  assert.ok(cjkSqSentSteps.includes("你好！再见"));
  assert.ok(cjkSqSentSteps.includes("‘你好！再见’"));
  assert.ok(cjkSqSentSteps.includes("她说‘你好！再见’然后走了。"));

  // Mid-line multi-line blockquote sentence must not swallow preceding sentence on line 0
  const midLineQuoteSent = "> First sentence. Second sentence starts\n> and finishes here. Third sentence.";
  const midLineSteps = expandWith(midLineQuoteSent, midLineQuoteSent.indexOf("starts"), sentenceRules);
  assert.ok(!midLineSteps.includes("> First sentence. Second sentence starts\n> and finishes here."));

  // Extra leading spaces after `>` are trimmed on single-line blockquote sentences
  const spacedQuoteSent = "> First sentence.\n>    Second sentence.";
  assert.deepEqual(expandWith(spacedQuoteSent, spacedQuoteSent.indexOf("Second"), sentenceRules), [
    "Second",
    "Second sentence.",
    "   Second sentence.",
    ">    Second sentence.",
    spacedQuoteSent
  ]);

  // Trailing possessive apostrophes (`students'`, `teachers'`) do not open fake single-quoted spans
  const possessiveDoc = "The students' work is done. Next sentence. The teachers' work too.";
  assert.ok(expandWith(possessiveDoc, possessiveDoc.indexOf("work"), sentenceRules).includes("The students' work is done."));

  // Inline code wrapped in bold at sentence end splits cleanly
  const boldCodeSent = "Run **`code.`** Next.";
  assert.ok(expandWith(boldCodeSent, boldCodeSent.indexOf("Run"), sentenceRules).includes("Run **`code.`**"));
});

test("supports heading trailing blank-line strategies (include, exclude, two-stage)", () => {
  const doc = [
    "# Section One",
    "",
    "Paragraph body.",
    "",
    "",
    "# Section Two",
    "",
    "Next body."
  ].join("\n");

  const expandWithOpts = (pos: number, options: Partial<SelectionOptions>): string[] => {
    const steps: string[] = [];
    let state: SelectionState = { anchor: pos, head: pos };
    for (let i = 0; i < 10; i += 1) {
      const next = expandSelection(doc, state, allRules, undefined, options);
      if (next.from === state.anchor && next.to === state.head) break;
      steps.push(selected(doc, next));
      state = { anchor: next.from, head: next.to };
    }
    return steps;
  };

  const pos = doc.indexOf("body");
  const trimmedSection = "# Section One\n\nParagraph body.";
  const fullSection = "# Section One\n\nParagraph body.\n\n";

  // Default ("include"): includes trailing blank lines before next heading
  const includeSteps = expandWithOpts(pos, { headingTrailingBlankLines: "include" });
  assert.ok(!includeSteps.includes(trimmedSection));
  assert.ok(includeSteps.includes(fullSection));

  // "exclude": trims trailing blank lines from heading section
  const excludeSteps = expandWithOpts(pos, { headingTrailingBlankLines: "exclude" });
  assert.ok(excludeSteps.includes(trimmedSection));
  assert.ok(!excludeSteps.includes(fullSection));

  // "two-stage": selects trimmed section first, then full section with trailing blank lines
  const twoStageSteps = expandWithOpts(pos, { headingTrailingBlankLines: "two-stage" });
  const trimmedIdx = twoStageSteps.indexOf(trimmedSection);
  const fullIdx = twoStageSteps.indexOf(fullSection);
  assert.ok(trimmedIdx !== -1 && fullIdx !== -1 && trimmedIdx < fullIdx);

  // Nested headings in two-stage mode:
  // 1. When Parent has a second child, Parent itself expands two-stage (trimmed -> full)
  const nestedTwoStageDoc = [
    "# Parent",
    "",
    "## Child 1",
    "",
    "Child 1 body.",
    "",
    "## Child 2",
    "",
    "Child 2 body.",
    "",
    "",
    "# Sibling"
  ].join("\n");
  const nestedSteps: string[] = [];
  let nestedState: SelectionState = {
    anchor: nestedTwoStageDoc.indexOf("Child 1 body"),
    head: nestedTwoStageDoc.indexOf("Child 1 body")
  };
  for (let i = 0; i < 14; i += 1) {
    const next = expandSelection(nestedTwoStageDoc, nestedState, allRules, undefined, {
      headingTrailingBlankLines: "two-stage"
    });
    if (next.from === nestedState.anchor && next.to === nestedState.head) break;
    nestedSteps.push(selected(nestedTwoStageDoc, next));
    nestedState = { anchor: next.from, head: next.to };
  }
  const child1TrimmedIdx = nestedSteps.indexOf("## Child 1\n\nChild 1 body.");
  const child1FullIdx = nestedSteps.indexOf("## Child 1\n\nChild 1 body.\n");
  const parentTrimmedIdx = nestedSteps.indexOf(
    "# Parent\n\n## Child 1\n\nChild 1 body.\n\n## Child 2\n\nChild 2 body."
  );
  const parentFullIdx = nestedSteps.indexOf(
    "# Parent\n\n## Child 1\n\nChild 1 body.\n\n## Child 2\n\nChild 2 body.\n\n"
  );
  assert.ok(child1TrimmedIdx !== -1 && child1FullIdx !== -1 && child1TrimmedIdx < child1FullIdx);
  assert.ok(parentTrimmedIdx !== -1 && parentFullIdx !== -1 && parentTrimmedIdx < parentFullIdx);

  // 2. When Child is the last child sharing trailing blank lines with Parent, expansion stays monotonic
  const sharedBlankDoc = "# Parent\n\n## Child\n\nChild body.\n\n# Sibling";
  const sharedSteps: string[] = [];
  let sharedState: SelectionState = {
    anchor: sharedBlankDoc.indexOf("body"),
    head: sharedBlankDoc.indexOf("body")
  };
  for (let i = 0; i < 12; i += 1) {
    const next = expandSelection(sharedBlankDoc, sharedState, allRules, undefined, {
      headingTrailingBlankLines: "two-stage"
    });
    if (next.from === sharedState.anchor && next.to === sharedState.head) break;
    sharedSteps.push(selected(sharedBlankDoc, next));
    sharedState = { anchor: next.from, head: next.to };
  }
  const sharedChildTrimmed = sharedSteps.indexOf("## Child\n\nChild body.");
  const sharedChildFull = sharedSteps.indexOf("## Child\n\nChild body.\n");
  const sharedParentFull = sharedSteps.indexOf("# Parent\n\n## Child\n\nChild body.\n");
  assert.ok(sharedChildTrimmed !== -1 && sharedChildFull !== -1 && sharedChildTrimmed < sharedChildFull);
  assert.ok(sharedParentFull !== -1 && sharedChildFull < sharedParentFull);
});

test("supports custom paired delimiters in prose, nested expressions, and fenced code blocks", () => {
  // Parser handles ellipsis, space-separated, comma/semicolon/newline separators, and ignores invalid entries
  assert.deepEqual(parseCustomPairs("<...>, {{...}};\n::...::\n<% %>\ninvalid\n"), [
    { open: "{{", close: "}}" },
    { open: "::", close: "::" },
    { open: "<%", close: "%>" },
    { open: "<", close: ">" }
  ]);

  // Options normalization defaults cleanly for backward compatibility
  assert.deepEqual(normalizeSelectionOptions(null), getDefaultSelectionOptions());
  assert.deepEqual(
    normalizeSelectionOptions({
      structuredShrink: "yes" as unknown as boolean,
      headingTrailingBlankLines: "bogus" as unknown as "include",
      customPairs: 123 as unknown as string
    }),
    getDefaultSelectionOptions()
  );

  const customOpts: Partial<SelectionOptions> = {
    customPairs: "<...>, {{...}}, ::...::, <%...%>"
  };

  const expandWithOpts = (doc: string, pos: number, opts: Partial<SelectionOptions> = customOpts): string[] => {
    const steps: string[] = [];
    let state: SelectionState = { anchor: pos, head: pos };
    for (let i = 0; i < 10; i += 1) {
      const next = expandSelection(doc, state, allRules, undefined, opts);
      if (next.from === state.anchor && next.to === state.head) break;
      steps.push(selected(doc, next));
      state = { anchor: next.from, head: next.to };
    }
    return steps;
  };

  // Mustache / Templater double-braces without broken half-brace step
  const mustacheDoc = "Hello {{user name}} world";
  assert.deepEqual(expandWithOpts(mustacheDoc, mustacheDoc.indexOf("user")), [
    "user",
    "user name",
    "{{user name}}",
    " {{user name}} ",
    mustacheDoc
  ]);

  // Nested custom asymmetric delimiters (`{{outer {{inner}}}}`)
  const nestedMustache = "Wrap {{outer {{inner}}}} end";
  const nestedSteps = expandWithOpts(nestedMustache, nestedMustache.indexOf("inner"));
  assert.ok(nestedSteps.includes("{{inner}}"));
  assert.ok(nestedSteps.includes("outer {{inner}}"));
  assert.ok(nestedSteps.includes("{{outer {{inner}}}}"));

  // Templater `<%...%>` and Dataview symmetric `::...::` and HTML `<...>` without broken half-delimiters
  const templateDoc = "Run <% tp.date.now() %> and ::inline note:: and <span class='x'>ok</span>.";
  const tpSteps = expandWithOpts(templateDoc, templateDoc.indexOf("date"));
  assert.ok(tpSteps.includes(" tp.date.now() "));
  assert.ok(tpSteps.includes("<% tp.date.now() %>"));
  assert.ok(!tpSteps.includes("% tp.date.now() %"));

  // Overlapping custom pairs (`<...>` + `<!--...-->` + `<<...>>`) do not emit broken inner fragments
  const overlapComment = "Before <!-- comment text --> after";
  const commentSteps = expandWithOpts(overlapComment, overlapComment.indexOf("comment"), {
    customPairs: "<...>, <!--...-->"
  });
  assert.ok(commentSteps.includes(" comment text "));
  assert.ok(commentSteps.includes("<!-- comment text -->"));
  assert.ok(!commentSteps.includes("!-- comment text --"));

  const overlapAngles = "Value <<inner>> here";
  const angleSteps = expandWithOpts(overlapAngles, overlapAngles.indexOf("inner"), {
    customPairs: "<...>, <<...>>"
  });
  assert.ok(angleSteps.includes("<<inner>>"));
  assert.ok(!angleSteps.includes("<inner>"));

  // Escaped opener `\{{foo}}` keeps valid `{foo}` and triple-brace `{{{foo}}}` stays balanced
  const escapedCustom = "Test \\{{foo}} end";
  const escapedSteps = expandWithOpts(escapedCustom, escapedCustom.indexOf("foo"), {
    customPairs: "{{...}}"
  });
  assert.ok(escapedSteps.includes("{foo}"));

  const tripleBraces = "Test {{{foo}}} end";
  assert.deepEqual(
    expandWithOpts(tripleBraces, tripleBraces.indexOf("foo"), { customPairs: "{{...}}" }).slice(0, 3),
    ["foo", "{{foo}}", "{{{foo}}}"]
  );

  // Skipped-span boundary isolation: `<%` cannot steal `%` from `%% comment %%`
  const commentBleed = "a <%% comment %% foo %> b";
  const bleedSteps = expandWithOpts(commentBleed, commentBleed.indexOf("foo"), {
    customPairs: "<%...%>"
  });
  assert.ok(!bleedSteps.includes("% comment %% foo "));
  assert.ok(!bleedSteps.includes("<%% comment %% foo %>"));

  // Asymmetric pair where `close.startsWith(open)` (e.g. `a...ab`, `|...|>`)
  const prefixClose = "Hello | foo |> end";
  const prefixCloseSteps = expandWithOpts(prefixClose, prefixClose.indexOf("foo"), {
    customPairs: "|...|>"
  });
  assert.ok(prefixCloseSteps.includes(" foo "));
  assert.ok(prefixCloseSteps.includes("| foo |>"));

  const dvSteps = expandWithOpts(templateDoc, templateDoc.indexOf("inline"));
  assert.ok(dvSteps.includes("inline note"));
  assert.ok(dvSteps.includes("::inline note::"));

  const tagSteps = expandWithOpts(templateDoc, templateDoc.indexOf("span"));
  assert.ok(tagSteps.includes("span class='x'"));
  assert.ok(tagSteps.includes("<span class='x'>"));

  // Respects inline code isolation and rules.pairs: false
  const codeIsolated = "Code `{{not custom}}` outside {{real value}}.";
  assert.deepEqual(expandWithOpts(codeIsolated, codeIsolated.indexOf("real")).slice(0, 3), [
    "real",
    "real value",
    "{{real value}}"
  ]);
  const noPairsResult = expandSelection(
    mustacheDoc,
    at(mustacheDoc, "user"),
    { ...allRules, pairs: false },
    undefined,
    customOpts
  );
  assert.notEqual(selected(mustacheDoc, noPairsResult), "user name");

  // Works inside fenced code blocks without half-braces AND respects code comments/strings
  const fencedTemplate = "```jinja\nHello {{ title }}\n```";
  const fencedSteps = expandWithOpts(fencedTemplate, fencedTemplate.indexOf("title"));
  assert.ok(fencedSteps.includes(" title "));
  assert.ok(fencedSteps.includes("{{ title }}"));
  assert.ok(!fencedSteps.includes("{ title }"));

  const fencedCommentCustom = "```ts\n// note :: here\nconst x = ::real value::;\n```";
  const fencedCommentSteps = expandWithOpts(fencedCommentCustom, fencedCommentCustom.indexOf("real"), {
    customPairs: "::...::"
  });
  assert.ok(fencedCommentSteps.includes("real value"));
  assert.ok(fencedCommentSteps.includes("::real value::"));

  const fencedStringCustom = '```ts\nconst x = <%\n  const s = "%>";\n  real value\n%>;\n```';
  const fencedStringSteps = expandWithOpts(fencedStringCustom, fencedStringCustom.indexOf("real"), {
    customPairs: "<%...%>"
  });
  assert.ok(fencedStringSteps.includes('<%\n  const s = "%>";\n  real value\n%>'));

  // Lazy multiline inline code inside list/blockquote still applies customPairs
  const listInlineCode = "- item `{{foo\nbar}}` end";
  const listInlineSteps = expandWithOpts(listInlineCode, listInlineCode.indexOf("foo"), {
    customPairs: "{{...}}"
  });
  assert.ok(listInlineSteps.includes("{{foo\nbar}}"));
  assert.ok(!listInlineSteps.includes("{foo\nbar}"));

  // Duplicating built-in `(...)` or `[...]` in customPairs must NOT break Markdown links `[text](url)`
  const linkDoc = "See [text](url) here";
  for (const dupCustom of ["(...)", "[...]"]) {
    const dupSteps = expandWithOpts(linkDoc, linkDoc.indexOf("text"), { customPairs: dupCustom });
    assert.ok(dupSteps.includes("[text](url)"), `expected [text](url) with customPairs=${dupCustom}`);
  }

  // Performance regression guards: large TSX fence and 20k uniform custom openers stay strictly linear
  const largeTsx = "```tsx\n" + "const f = (x: Array<number>) => { return <div>{x}</div>; };\n".repeat(1500) + "```";
  const tsxStart = performance.now();
  expandSelection(
    largeTsx,
    { anchor: largeTsx.indexOf("number"), head: largeTsx.indexOf("number") + 6 },
    allRules,
    undefined,
    { customPairs: "<...>, {{...}}" }
  );
  assert.ok(performance.now() - tsxStart < 150, "expected O(N) custom pair scanning on 90KB TSX fence");

  const longBraces = `${"{".repeat(20000)}a${"}".repeat(20000)}`;
  const bracesStart = performance.now();
  expandSelection(
    longBraces,
    { anchor: 20000, head: 20001 },
    allRules,
    undefined,
    { customPairs: "{{...}}" }
  );
  assert.ok(performance.now() - bracesStart < 150, "expected O(N) uniform opener run scanning");
});

test("shrinkSelection peels structural layers inward without history and returns null at innermost token", () => {
  // Bold Markdown: **bold** -> bold -> null
  const boldDoc = "Prefix **bold** suffix";
  const bold1 = shrinkSelection(boldDoc, at(boldDoc, "**bold**"), allRules);
  assert.ok(bold1);
  assert.equal(selected(boldDoc, bold1), "bold");
  assert.equal(shrinkSelection(boldDoc, { anchor: bold1.from, head: bold1.to }, allRules), null);

  // Parentheses and outer whitespace: " (foo bar) " -> "(foo bar)" -> "foo bar" -> "foo" -> null
  const parenDoc = "Start (foo bar) end";
  const p1 = shrinkSelection(parenDoc, at(parenDoc, " (foo bar) "), allRules);
  assert.equal(selected(parenDoc, p1!), "(foo bar)");
  const p2 = shrinkSelection(parenDoc, { anchor: p1!.from, head: p1!.to }, allRules);
  assert.equal(selected(parenDoc, p2!), "foo bar");
  const p3 = shrinkSelection(parenDoc, { anchor: p2!.from, head: p2!.to }, allRules);
  assert.equal(selected(parenDoc, p3!), "foo");
  assert.equal(shrinkSelection(parenDoc, { anchor: p3!.from, head: p3!.to }, allRules), null);

  // Cmd+L full-line selection with trailing newline peels newline -> content -> word
  const lineDoc = "  - [x] buy milk\nNext line";
  const l1 = shrinkSelection(lineDoc, at(lineDoc, "  - [x] buy milk\n"), allRules);
  assert.equal(selected(lineDoc, l1!), "  - [x] buy milk");
  const l2 = shrinkSelection(lineDoc, { anchor: l1!.from, head: l1!.to }, allRules);
  assert.equal(selected(lineDoc, l2!), "- [x] buy milk");
  const l3 = shrinkSelection(lineDoc, { anchor: l2!.from, head: l2!.to }, allRules);
  assert.equal(selected(lineDoc, l3!), "buy milk");

  // Unmatched outer-looking brackets `(a) + (b)` must NOT peel into broken `a) + (b`
  const multiParen = "(a) + (b)";
  const mp1 = shrinkSelection(multiParen, at(multiParen, "(a) + (b)"), allRules);
  assert.ok(mp1);
  assert.notEqual(selected(multiParen, mp1), "a) + (b");
  assert.equal(selected(multiParen, mp1), "(a)");

  // Empty 2-char pair `()` returns null (collapses directly to cursor)
  assert.equal(shrinkSelection("()", { anchor: 0, head: 2 }, allRules), null);

  // Respects customPairs during structured shrink
  const customDoc = "Hello {{user name}}!";
  const c1 = shrinkSelection(customDoc, at(customDoc, "{{user name}}"), allRules, undefined, {
    customPairs: "{{...}}"
  });
  assert.equal(selected(customDoc, c1!), "user name");

  // Underscore Markdown emphasis peels cleanly (`__bold__`, `_italic_`, `___both___`, `__a b__`, `_a b_`)
  for (const [doc, target, expected] of [
    ["Prefix __bold__ suffix", "__bold__", "bold"],
    ["Prefix _italic_ suffix", "_italic_", "italic"],
    ["Prefix ___both___ suffix", "___both___", "both"],
    ["Prefix __a b__ suffix", "__a b__", "a b"],
    ["Prefix _a b_ suffix", "_a b_", "a b"]
  ] as const) {
    const shrunk = shrinkSelection(doc, at(doc, target), allRules);
    assert.ok(shrunk, `expected shrinkSelection to peel ${target}`);
    assert.equal(selected(doc, shrunk), expected);
  }

  // Python dunder inside fenced code block, YAML frontmatter value, and LaTeX subscripts are NOT peeled as Markdown emphasis
  const pyCode = "```python\ndef __init__(self):\n    pass\n```";
  assert.equal(shrinkSelection(pyCode, at(pyCode, "__init__"), allRules), null);

  const fmDunder = "---\nname: __init__\n---\nBody";
  assert.equal(shrinkSelection(fmDunder, at(fmDunder, "__init__"), allRules), null);

  const latexSub = "$x_{1} + y_{2}$";
  const latexShrunk = shrinkSelection(latexSub, at(latexSub, "_{1} + y_"), allRules);
  assert.notEqual(latexShrunk ? selected(latexSub, latexShrunk) : null, "{1} + y");

  // Multiple trailing blank lines peel cleanly to trimmed content instead of one \n at a time
  const headingBlanks = "# Section One\n\nParagraph body.\n\n\n# Section Two\n\nNext.";
  const hbShrunk = shrinkSelection(
    headingBlanks,
    at(headingBlanks, "# Section One\n\nParagraph body.\n\n"),
    allRules,
    undefined,
    { headingTrailingBlankLines: "two-stage" }
  );
  assert.equal(selected(headingBlanks, hbShrunk!), "# Section One\n\nParagraph body.");
});
