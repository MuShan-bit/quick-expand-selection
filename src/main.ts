import { Editor, Notice, Plugin } from "obsidian";
import { createEditorAdapter } from "./adapter";
import {
  getDefaultSelectionOptions,
  getDefaultSelectionRules,
  normalizeSelectionOptions,
  normalizeSelectionRules,
  type HeadingTrailingBlankLinesStrategy,
  type SelectionOptions,
  type SelectionRules
} from "./selection";
import {
  expandWithHistory,
  shrinkWithHistory,
  type EditorHistory,
  type EditorSelectionAdapter
} from "./history";
import { QuickExpandSelectionSettingTab } from "./settings";
import { getLocaleStrings } from "./i18n";

export interface QuickExpandSelectionSettings extends SelectionOptions {
  rules: SelectionRules;
  structuredShrink: boolean;
  headingTrailingBlankLines: HeadingTrailingBlankLinesStrategy;
  customPairs: string;
}

const DEFAULT_SETTINGS: QuickExpandSelectionSettings = {
  rules: getDefaultSelectionRules(),
  ...getDefaultSelectionOptions()
};

export default class QuickExpandSelectionPlugin extends Plugin {
  override settings: QuickExpandSelectionSettings = {
    rules: getDefaultSelectionRules(),
    ...getDefaultSelectionOptions()
  };
  private historyByEditor = new WeakMap<Editor, EditorHistory>();

  override async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new QuickExpandSelectionSettingTab(this.app, this));
    const strings = getLocaleStrings();

    this.addCommand({
      id: "expand-selection",
      name: strings.commands.expandSelection,
      repeatable: true,
      editorCallback: (editor) => this.expand(editor)
    });
    this.addCommand({
      id: "shrink-selection",
      name: strings.commands.shrinkSelection,
      repeatable: true,
      editorCallback: (editor) => this.shrink(editor)
    });
  }

  override onunload(): void {
    // WeakMap history is released with its editor instances.
  }

  override async onExternalSettingsChange(): Promise<void> {
    await this.loadSettings();
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<QuickExpandSelectionSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...normalizeSelectionOptions(saved),
      rules: normalizeSelectionRules(saved?.rules)
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  clearSelectionHistory(): void {
    this.historyByEditor = new WeakMap<Editor, EditorHistory>();
    new Notice(getLocaleStrings().notices.expansionHistoryReset);
  }

  private getSelectionOptions(): SelectionOptions {
    return {
      structuredShrink: this.settings.structuredShrink,
      headingTrailingBlankLines: this.settings.headingTrailingBlankLines,
      customPairs: this.settings.customPairs
    };
  }

  private createAdapter(editor: Editor): EditorSelectionAdapter {
    return createEditorAdapter(editor);
  }

  private expand(editor: Editor): void {
    const adapter = this.createAdapter(editor);
    const updated = expandWithHistory(
      this.historyByEditor.get(editor),
      adapter,
      this.settings.rules,
      this.getSelectionOptions()
    );
    this.historyByEditor.set(editor, updated);
  }

  private shrink(editor: Editor): void {
    const adapter = this.createAdapter(editor);
    const updated = shrinkWithHistory(
      this.historyByEditor.get(editor),
      adapter,
      this.settings.rules,
      this.getSelectionOptions()
    );
    this.historyByEditor.set(editor, updated);
  }
}
