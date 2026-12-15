import assert from "node:assert/strict";
import test from "node:test";
import { getLocaleStringsForLanguage, type LocaleStrings } from "../src/i18n-core";
import { getDefaultSelectionRules, type SelectionRules } from "../src/selection";

function assertCompleteLocale(locale: LocaleStrings): void {
  assert.ok(locale.commands.expandSelection.length > 0);
  assert.ok(locale.commands.shrinkSelection.length > 0);
  for (const rule of Object.values(locale.rules)) {
    assert.ok(rule.name.length > 0);
    assert.ok(rule.description.length > 0);
  }
  assert.ok(locale.settings.heading.length > 0);
  assert.ok(locale.settings.advancedHeading.length > 0);
  assert.ok(locale.settings.descriptionName.length > 0);
  assert.ok(locale.settings.description.length > 0);
  assert.ok(locale.settings.aliases.length > 0);
  assert.ok(locale.settings.structuredShrink.length > 0);
  assert.ok(locale.settings.structuredShrinkDescription.length > 0);
  assert.ok(locale.settings.headingTrailingBlankLines.length > 0);
  assert.ok(locale.settings.headingTrailingBlankLinesDescription.length > 0);
  assert.ok(locale.settings.headingTrailingBlankLinesOptions.include.length > 0);
  assert.ok(locale.settings.headingTrailingBlankLinesOptions.exclude.length > 0);
  assert.ok(locale.settings.headingTrailingBlankLinesOptions["two-stage"].length > 0);
  assert.ok(locale.settings.customPairs.length > 0);
  assert.ok(locale.settings.customPairsDescription.length > 0);
  assert.ok(locale.settings.customPairsPlaceholder.length > 0);
  assert.ok(locale.settings.resetHistory.length > 0);
  assert.ok(locale.settings.resetHistoryDescription.length > 0);
  assert.ok(locale.settings.resetButton.length > 0);
  assert.ok(locale.notices.expansionHistoryReset.length > 0);
}

test("maps Simplified Chinese language tags to zh-CN strings", () => {
  const simplifiedTags = [
    "zh",
    "ZH",
    " zh ",
    "zh-CN",
    "zh-cn",
    "zh_CN",
    "zh-SG",
    "zh_SG",
    "zh-MY",
    "zh-Hans",
    "zh_Hans",
    "zh-hans-cn",
    "zh-Hans-SG",
    "zh-Hans-HK",
    "zh-cmn-Hans-CN",
    "zh-u-ca-chinese"
  ];

  for (const tag of simplifiedTags) {
    const strings = getLocaleStringsForLanguage(tag);
    assert.equal(strings.commands.expandSelection, "扩选文本", `expected zh-CN expandSelection for ${tag}`);
    assert.equal(strings.commands.shrinkSelection, "缩选文本", `expected zh-CN shrinkSelection for ${tag}`);
  }
});

test("maps Traditional Chinese language tags to zh-TW strings", () => {
  const traditionalTags = [
    "zh-TW",
    "zh-tw",
    "zh_TW",
    " zh-TW ",
    "zh-HK",
    "zh_HK",
    "zh-MO",
    "zh-Hant",
    "zh_Hant",
    "zh-hant-tw",
    "zh-Hant-HK",
    "zh-Hant-MO",
    "zh-Hant-CN",
    "zh-cmn-Hant-TW",
    "zh-Hant-TW-x-custom"
  ];

  for (const tag of traditionalTags) {
    const strings = getLocaleStringsForLanguage(tag);
    assert.equal(strings.commands.expandSelection, "擴大選取文字", `expected zh-TW expandSelection for ${tag}`);
    assert.equal(strings.commands.shrinkSelection, "縮小選取文字", `expected zh-TW shrinkSelection for ${tag}`);
  }
});

test("falls back to English for non-Chinese and unsupported subtags", () => {
  const englishFallbackTags = [
    "en",
    "en-US",
    "ja",
    "fr-FR",
    "",
    "   ",
    "zh-Latn",
    "zh-unknown"
  ];

  for (const tag of englishFallbackTags) {
    const strings = getLocaleStringsForLanguage(tag);
    assert.equal(strings.commands.expandSelection, "Expand selection", `expected en expandSelection for ${JSON.stringify(tag)}`);
    assert.equal(strings.commands.shrinkSelection, "Shrink selection", `expected en shrinkSelection for ${JSON.stringify(tag)}`);
  }
});

test("ignores BCP-47 extension and private-use subtags when matching locale", () => {
  assert.equal(getLocaleStringsForLanguage("zh-x-hant").commands.expandSelection, "扩选文本");
  assert.equal(getLocaleStringsForLanguage("zh-CN-x-tw").commands.expandSelection, "扩选文本");
  assert.equal(getLocaleStringsForLanguage("zh-TW-x-cn").commands.expandSelection, "擴大選取文字");
});

test("provides complete locale strings for English, Simplified Chinese, and Traditional Chinese", () => {
  assertCompleteLocale(getLocaleStringsForLanguage("en"));
  assertCompleteLocale(getLocaleStringsForLanguage("zh-CN"));
  assertCompleteLocale(getLocaleStringsForLanguage("zh-TW"));
});

test("defines non-empty localized names and descriptions for all selection rules including pairs, subword, sentence, blockquote, and table", () => {
  const ruleKeys = Object.keys(getDefaultSelectionRules()) as Array<keyof SelectionRules>;
  assert.ok(ruleKeys.includes("pairs"));
  assert.ok(ruleKeys.includes("subword"));
  assert.ok(ruleKeys.includes("sentence"));
  assert.ok(ruleKeys.includes("blockquote"));
  assert.ok(ruleKeys.includes("table"));

  for (const language of ["en", "zh", "zh-TW"]) {
    const strings = getLocaleStringsForLanguage(language);
    assert.deepEqual(Object.keys(strings.rules), ruleKeys);
    for (const key of ruleKeys) {
      assert.ok(strings.rules[key].name.trim().length > 0, `missing ${language}.rules.${key}.name`);
      assert.ok(strings.rules[key].description.trim().length > 0, `missing ${language}.rules.${key}.description`);
    }
    assert.ok(!strings.rules.punctuation.description.includes("Markdown"));
  }
});
