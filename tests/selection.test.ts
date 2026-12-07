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

test("handles repeated unclosed block comments without breaking subsequent pairs", () => {
  const manyUnclosed = "```ts\n" + "/* ".repeat(3000) + "\nconst value = fn(arg);\n```";
  assert.equal(selected(manyUnclosed, expandSelection(manyUnclosed, at(manyUnclosed, "arg"), allRules)), "(arg)");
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
