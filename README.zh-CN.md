# Quick Expand Selection

[English](README.md) | 简体中文

**Quick Expand Selection** 为 Obsidian 带来类似 IDE、具备 Markdown 语义感知能力的**扩选文本（Expand Selection）**与**缩选文本（Shrink Selection）**命令——无需伸手操作鼠标，即可逐级精准扩大或缩小文本选区。

![Quick Expand Selection 演示](assets/demo.gif)

---

## 功能特性

- **分层级的 Markdown 语义扩选** — 从最内层的词元平滑向外逐级扩展，依次覆盖行内格式、当前行、段落、列表、引用块/Callout、表格、代码块、LaTeX 数学公式、YAML frontmatter 属性、标题章节、文档正文直至整篇文档。
- **由内到外的成对符号匹配** — 先选中内部内容，再包含外层定界符，支持：
  - 英文括号与引号：`(...)`、`[...]`、`{...}`、`"..."`、`'...'`
  - Markdown 行内语法：`**bold**`、`__underline__`、`~~strikethrough~~`、`==highlight==`、`` `code` ``、```` ``code`` ````、链接 `[text](url)`、图片 `![alt](url)`、链接图片 `[![alt](img)](url)`
  - Obsidian 专属语法：双链 `[[Note|Alias]]`、嵌入 `![[Note|Alias]]`、单行与多行注释 `%%...%%`、嵌套标签 `#nested/tag`
  - 中文/全角括号与引号：`（…）`、`【…】`、`「…」`、`『…』`、`《…》`、`“…”`、`‘…’`
- **引用块、Callout、表格与 YAML Frontmatter** — 支持嵌套引用块 `> >` 与 Obsidian Callout（`> [!note]`）、GFM 表格（单元格内容 → 单元格 → 整行 → 完整表格）以及 YAML frontmatter 属性（属性值 → 键值对 → 属性区内容 → 完整 frontmatter）。
- **IDE 风格的围栏代码块支持** — 安全处理字符串引号（即便包含撇号如 `"don't"`），区分单行与多行括号块，先选中代码主体再选中完整代码块（含围栏），并自动忽略代码中的 `#` 注释，避免误断 Markdown 标题层级。
- **嵌套 LaTeX 数学公式支持** — 对嵌套环境由内向外依次扩选（例如 `$$...$$` 内部的 `\begin{aligned}`），同时自动忽略普通货币金额（如 `$5 ... $10`）。
- **可选的子词与句子层级** — 支持开启 **子词（CamelCase / snake_case）** 实现类似 JetBrains CamelHumps 的标识符切分（`getUserName`、`XMLHttpRequest`、`quick_expand_selection`），以及开启 **句子层级** 进行中英文句子级扩选（兼容引号包裹句尾、常见缩写如 `e.g.`/`Dr.`、小数 `3.14`、版本号 `v1.1.0` 与中文句末标点 `。！？；`）。
- **中日文分词支持** — 基于 `Intl.Segmenter`，当光标停留在中文或日文文本中时，先选中单个词语，再扩展至整段连续字符。
- **完整的多光标支持** — 每个光标独立扩选与缩选，扩选至全文时平滑合并，缩选返回时完整恢复原有全部光标位置。
- **可靠的缩选历史** — 可沿每一级扩选记录准确回退（包括从全文选区回退，以及包含 YAML frontmatter / 实时阅览属性的笔记），当没有更早记录时自动折叠回光标。
- **灵活可配置与多语言界面** — 每条扩选规则均可在设置中单独开关；界面语言自动跟随 Obsidian（默认英文，支持简体中文与繁体中文）；同时支持桌面端与移动端。

---

## 命令与快捷键

| 命令（简体中文） | 命令（English） | 说明 |
| :--- | :--- | :--- |
| `扩选文本` | `Expand selection` | 将当前选区扩大到下一级更大的结构范围。 |
| `缩选文本` | `Shrink selection` | 回退到历史中的上一级选区，若无更早记录则折叠为光标。 |

插件默认不绑定任何快捷键，以避免与 Obsidian 内置或你已有的自定义快捷键冲突。你可以在 **设置 → 快捷键** 中自行分配常用快捷键，例如：

- **macOS（JetBrains 风格）**：`Option + ↑`（扩选） / `Option + ↓`（缩选）
- **Windows / Linux（VS Code 风格）**：`Shift + Alt + →`（扩选） / `Shift + Alt + ←`（缩选）

---

## 扩选递进示例

### Markdown 正文与标题

在 `## Markdown Prose` 章节下的笔记中，从 `grouped` 内部的光标位置开始：

```text
grouped
  → grouped terms              （内层成对符号内容）
  → (grouped terms)            （包含外层括号）
  → " (grouped terms) "        （相邻空白字符 / 标点符号）
  → 当前行
  → 当前段落
  → 所属标题章节                （## Markdown Prose …）
  → 文档正文                    （若存在 YAML frontmatter 则跳过）
  → 整篇文档
```

### 围栏代码块

从 `const out = format('hello');` 中的 `hello` 开始：

```text
hello
  → 'hello'                    （带引号的字符串）
  → ('hello')                  （行内括号）
  → const out = format('hello');（代码行）
  → 所属多行代码块              （如存在）
  → 代码主体                    （不含 ``` 围栏的内部代码行）
  → 完整围栏代码块              （包含 ``` 围栏）
  → 所属标题章节
  → 整篇文档
```

### 嵌套列表

从 `  - Nested (inline) item` 中的 `inline` 开始：

```text
inline
  → (inline)                   （行内成对符号）
  → Nested (inline) item       （列表项内容）
  → - Nested (inline) item     （含标记的完整列表项）
  → 嵌套列表块
  → 父级列表块
  → 所属标题章节
  → 整篇文档
```

### LaTeX 数学公式

从 `$$\n\begin{aligned}\na + b = c\n\end{aligned}\n$$` 中的 `b` 开始：

```text
b
  → \begin{aligned} ... \end{aligned}  （内层数学环境）
  → $$ ... $$                          （外层块级公式）
  → 所属标题章节
  → 整篇文档
```

### 中文文本

当光标位于 `写作很重要。下一句。` 中的 `写` 与 `作` 之间时：

```text
写作
  → 写作很重要                 （完整中文词串）
  → 写作很重要。               （相邻标点符号）
  → 写作很重要。下一句。       （当前行 / 完整句段）
  → 段落 → 标题章节 → 整篇文档
```

---

## 设置

打开 **设置 → Quick Expand Selection** 可按需开启或关闭各项扩选规则：

| 规则 | 默认状态 | 行为说明 |
| :--- | :---: | :--- |
| **空白字符** | 开启 | 将连续空格和制表符作为中间扩选边界。 |
| **标点和符号** | 开启 | 将相邻标点与符号作为中间扩选边界（并在非空白词元扩选中包含标点与符号）。 |
| **成对符号与行内语法** | 开启 | 由内到外扩选括号、引号、Markdown 链接与图片（`[text](url)`、`![alt](url)`）、Obsidian 双链/嵌入/注释/嵌套标签（`[[...]]`、`![[...]]`、`%%...%%`、`#nested/tag`）及 Markdown 行内格式（`**...**`、`~~...~~`、`==...==`、`` `...` ``）。 |
| **子词（CamelCase / snake_case）** | 关闭 | 在驼峰、缩写（`XMLHttpRequest`）与下划线标识符中先选中单个子词，再扩选到完整标识符。 |
| **句子层级** | 关闭 | 在扩选到整行或整段之前先选中当前句子，兼容引号包裹句尾、常见缩写、小数/版本号与中文句末标点（`。！？；`）。 |
| **段落和整行** | 开启 | 先扩选到当前行，再扩选到所属段落。 |
| **列表层级** | 开启 | 依次扩选列表项内容、含标记的列表项、嵌套列表块及父级列表块。 |
| **引用块与 Callout** | 开启 | 依次扩选引用行内容、完整引用行、Obsidian Callout 主体以及嵌套引用块。 |
| **表格** | 开启 | 依次扩选单元格内容、含竖线的单元格、表格行以及完整表格块。 |
| **代码段** | 开启 | 在围栏代码块内启用 IDE 风格的成对符号 / 代码行 / 代码主体 / 完整代码块扩选。 |
| **LaTeX** | 开启 | 识别行内公式（`$...$`、`\(...\)`）、块级公式（`$$...$$`、`\[...\]`）及 `\begin{...}...\end{...}` 环境。 |
| **标题层级** | 开启 | 先扩选当前标题行，再逐级向外扩选所属标题章节。 |

你也可以在设置中点击 **重置扩选历史**，清除当前已打开编辑器中保存的扩选层级记录。

---

## 安装

### 手动安装（GitHub Releases）

1. 从 [最新 Release](https://github.com/MuShan-bit/quick-expand-selection/releases/latest) 下载 `main.js` 和 `manifest.json`。
2. 创建文件夹 `<vault>/.obsidian/plugins/quick-expand-selection/`，并将上述两个文件复制到该目录中。
3. 重新加载 Obsidian，在 **设置 → 第三方插件** 中启用 **Quick Expand Selection**。
4. 在 **设置 → 快捷键** 中为插件命令绑定快捷键。

---

## 本地开发

```bash
npm install
npx tsc --noEmit
npm test
npm run build
```

将构建生成的 `main.js` 和 `manifest.json` 复制到以下目录：

```text
<vault>/.obsidian/plugins/quick-expand-selection/
```
