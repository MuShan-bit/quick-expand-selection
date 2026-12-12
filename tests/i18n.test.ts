import assert from "node:assert/strict";
import test from "node:test";
import { getLocaleStringsForLanguage } from "../src/i18n-core";
import { getDefaultSelectionRules, type SelectionRules } from "../src/selection";

test("localizes Simplified Chinese only", () => {
  assert.equal(getLocaleStringsForLanguage("zh").commands.expandSelection, "扩选文本");
  assert.equal(getLocaleStringsForLanguage("zh-TW").commands.expandSelection, "Expand selection");
  assert.equal(getLocaleStringsForLanguage("en").commands.expandSelection, "Expand selection");
});

test("normalizes language codes before selecting a locale", () => {
  assert.equal(getLocaleStringsForLanguage("ZH").commands.shrinkSelection, "缩选文本");
  assert.equal(getLocaleStringsForLanguage("zh_TW").commands.shrinkSelection, "Shrink selection");
});

test("defines non-empty localized names and descriptions for all selection rules including pairs", () => {
  const ruleKeys = Object.keys(getDefaultSelectionRules()) as Array<keyof SelectionRules>;
  assert.ok(ruleKeys.includes("pairs"));

  for (const language of ["en", "zh"]) {
    const strings = getLocaleStringsForLanguage(language);
    assert.deepEqual(Object.keys(strings.rules), ruleKeys);
    for (const key of ruleKeys) {
      assert.ok(strings.rules[key].name.trim().length > 0, `missing ${language}.rules.${key}.name`);
      assert.ok(strings.rules[key].description.trim().length > 0, `missing ${language}.rules.${key}.description`);
    }
    assert.ok(!strings.rules.punctuation.description.includes("Markdown"));
  }
});
