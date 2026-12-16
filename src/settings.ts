import { App, PluginSettingTab, Setting, type SettingDefinitionItem } from "obsidian";
import type QuickExpandSelectionPlugin from "./main";
import {
  getDefaultSelectionOptions,
  getDefaultSelectionRules,
  isHeadingTrailingBlankLinesStrategy,
  type SelectionRules
} from "./selection";
import { getLocaleStrings } from "./i18n";

export class QuickExpandSelectionSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: QuickExpandSelectionPlugin) {
    super(app, plugin);
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    const strings = getLocaleStrings();
    const defaults = getDefaultSelectionRules();
    const optionDefaults = getDefaultSelectionOptions();
    const ruleKeys = Object.keys(defaults) as Array<keyof SelectionRules>;
    return [
      {
        type: "group",
        heading: strings.settings.heading,
        items: [
          {
            name: strings.settings.descriptionName,
            desc: strings.settings.description
          },
          ...ruleKeys.map((key) => {
            const description = strings.rules[key];
            return {
              name: description.name,
              desc: description.description,
              aliases: strings.settings.aliases,
              control: {
                type: "toggle" as const,
                key: `rules.${key}`,
                defaultValue: defaults[key]
              }
            };
          })
        ]
      },
      {
        type: "group",
        heading: strings.settings.advancedHeading,
        items: [
          {
            name: strings.settings.structuredShrink,
            desc: strings.settings.structuredShrinkDescription,
            aliases: strings.settings.aliases,
            control: {
              type: "toggle" as const,
              key: "structuredShrink",
              defaultValue: optionDefaults.structuredShrink
            }
          },
          {
            name: strings.settings.headingTrailingBlankLines,
            desc: strings.settings.headingTrailingBlankLinesDescription,
            aliases: strings.settings.aliases,
            control: {
              type: "dropdown" as const,
              key: "headingTrailingBlankLines",
              defaultValue: optionDefaults.headingTrailingBlankLines,
              options: strings.settings.headingTrailingBlankLinesOptions
            }
          },
          {
            name: strings.settings.customPairs,
            desc: strings.settings.customPairsDescription,
            aliases: strings.settings.aliases,
            control: {
              type: "textarea" as const,
              key: "customPairs",
              defaultValue: optionDefaults.customPairs,
              placeholder: strings.settings.customPairsPlaceholder,
              rows: 2
            }
          },
          {
            name: strings.settings.resetHistory,
            desc: strings.settings.resetHistoryDescription,
            action: () => this.plugin.clearSelectionHistory()
          }
        ]
      }
    ];
  }

  override getControlValue(key: string): unknown {
    const rule = this.getRuleKey(key);
    if (rule) {
      return this.plugin.settings.rules[rule] ?? getDefaultSelectionRules()[rule];
    }
    const optionDefaults = getDefaultSelectionOptions();
    if (key === "structuredShrink") {
      return this.plugin.settings.structuredShrink ?? optionDefaults.structuredShrink;
    }
    if (key === "headingTrailingBlankLines") {
      return (
        this.plugin.settings.headingTrailingBlankLines ??
        optionDefaults.headingTrailingBlankLines
      );
    }
    if (key === "customPairs") {
      return this.plugin.settings.customPairs ?? optionDefaults.customPairs;
    }
    return undefined;
  }

  override async setControlValue(key: string, value: unknown): Promise<void> {
    const rule = this.getRuleKey(key);
    if (rule) {
      if (typeof value !== "boolean") return;
      this.plugin.settings.rules[rule] = value;
      await this.plugin.saveSettings();
      return;
    }
    if (key === "structuredShrink" && typeof value === "boolean") {
      this.plugin.settings.structuredShrink = value;
      await this.plugin.saveSettings();
      return;
    }
    if (key === "headingTrailingBlankLines" && isHeadingTrailingBlankLinesStrategy(value)) {
      this.plugin.settings.headingTrailingBlankLines = value;
      await this.plugin.saveSettings();
      return;
    }
    if (key === "customPairs" && typeof value === "string") {
      this.plugin.settings.customPairs = value;
      await this.plugin.saveSettings();
    }
  }

  override display(): void {
    const strings = getLocaleStrings();
    const defaults = getDefaultSelectionRules();
    const optionDefaults = getDefaultSelectionOptions();
    const ruleKeys = Object.keys(defaults) as Array<keyof SelectionRules>;
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName(strings.settings.heading)
      .setHeading();
    containerEl.createEl("p", {
      text: strings.settings.description,
      cls: "setting-item-description"
    });

    ruleKeys.forEach((key) => {
      const description = strings.rules[key];
      new Setting(containerEl)
        .setName(description.name)
        .setDesc(description.description)
        .addToggle((toggle) => {
          toggle
            .setValue(this.plugin.settings.rules[key] ?? defaults[key])
            .onChange(async (value) => {
              this.plugin.settings.rules[key] = value;
              await this.plugin.saveSettings();
            });
        });
    });

    new Setting(containerEl)
      .setName(strings.settings.advancedHeading)
      .setHeading();

    new Setting(containerEl)
      .setName(strings.settings.structuredShrink)
      .setDesc(strings.settings.structuredShrinkDescription)
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.structuredShrink ?? optionDefaults.structuredShrink)
          .onChange(async (value) => {
            this.plugin.settings.structuredShrink = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName(strings.settings.headingTrailingBlankLines)
      .setDesc(strings.settings.headingTrailingBlankLinesDescription)
      .addDropdown((dropdown) => {
        dropdown
          .addOptions(strings.settings.headingTrailingBlankLinesOptions)
          .setValue(
            this.plugin.settings.headingTrailingBlankLines ??
              optionDefaults.headingTrailingBlankLines
          )
          .onChange(async (value) => {
            if (!isHeadingTrailingBlankLinesStrategy(value)) return;
            this.plugin.settings.headingTrailingBlankLines = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName(strings.settings.customPairs)
      .setDesc(strings.settings.customPairsDescription)
      .addTextArea((textarea) => {
        textarea
          .setPlaceholder(strings.settings.customPairsPlaceholder)
          .setValue(this.plugin.settings.customPairs ?? optionDefaults.customPairs)
          .onChange(async (value) => {
            this.plugin.settings.customPairs = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName(strings.settings.resetHistory)
      .setDesc(strings.settings.resetHistoryDescription)
      .addButton((button) => {
        button.setButtonText(strings.settings.resetButton).onClick(() => {
          this.plugin.clearSelectionHistory();
        });
      });
  }

  private getRuleKey(key: string): keyof SelectionRules | null {
    const prefix = "rules.";
    if (!key.startsWith(prefix)) return null;

    const rule = key.slice(prefix.length) as keyof SelectionRules;
    return Object.prototype.hasOwnProperty.call(getDefaultSelectionRules(), rule) ? rule : null;
  }
}
