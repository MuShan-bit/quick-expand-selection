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
