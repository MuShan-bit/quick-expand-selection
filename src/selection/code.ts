import type { DocumentContext, FenceContext, LineInfo, TextRange } from "./types";
import {
  isEscaped,
  isInlineWhitespace,
  isWhitespace,
  lineEnd,
  pushPairWithInner,
  rangeContains,
  sortRangesInnermostFirst
} from "./utils";

const FENCE_OPEN_MARKER = /^\s{0,3}(`{3,}|~{3,})(.*)$/u;
const FENCE_CLOSE_MARKER = /^\s{0,3}(`{3,}|~{3,})\s*$/u;
const PANDOC_NON_LANGUAGE_CLASSES = new Set([
  "sourcecode",
  "numberlines",
  "number-lines",
  "line-numbers",
  "linenumbers",
  "lineanchors",
  "line-anchors",
  "fold",
  "collapsed"
]);

function normalizeFenceLanguageToken(raw: string): string {
  return raw
    .trim()
    .replace(/^\.+/u, "")
    .toLowerCase()
    .replace(/^(?:language-|lang-)/u, "");
}

function scanPandocAttributeTokens(trimmed: string): string[] {
  // Scan inside `{ ... }`, honoring single/double quoted strings with backslash escapes
  // so `}` or spaces inside quoted attribute values never break tokenization.
  const rawTokens: string[] = [];
  let cursor = 1;
  while (cursor < trimmed.length) {
    while (cursor < trimmed.length && /[\s,]/u.test(trimmed[cursor])) cursor += 1;
    if (cursor >= trimmed.length || trimmed[cursor] === "}") break;

    const start = cursor;
    let inQuote: "\"" | "'" | null = null;
    while (cursor < trimmed.length) {
      const ch = trimmed[cursor];
      if (inQuote !== null) {
        if (ch === "\\" && cursor + 1 < trimmed.length) {
          cursor += 2;
          continue;
        }
        if (ch === inQuote) inQuote = null;
        cursor += 1;
        continue;
      }
      if (ch === "\"" || ch === "'") {
        inQuote = ch;
        cursor += 1;
        continue;
      }
      if (/[\s,}]/u.test(ch)) break;
      cursor += 1;
    }
    rawTokens.push(trimmed.slice(start, cursor));
  }

  // Filter out `key=value`, `key = value`, `=raw`, and `#id` tokens
  const filtered: string[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const token = rawTokens[i];
    if (token.startsWith("#") || token.startsWith("=")) continue;
    if (token.includes("=")) {
      // Handle `key= value` where value was split into next token
      if (token.endsWith("=") && i + 1 < rawTokens.length) i += 1;
      continue;
    }
    // Handle `key = value` or `key =value`
    if (i + 1 < rawTokens.length && rawTokens[i + 1].startsWith("=")) {
      if (rawTokens[i + 1] === "=" && i + 2 < rawTokens.length) {
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    filtered.push(token);
  }
  return filtered;
}

export function parseFenceLanguage(infoString: string): string {
  const trimmed = infoString.trim();
  if (!trimmed) return "";

  if (trimmed.startsWith("{")) {
    const tokens = scanPandocAttributeTokens(trimmed);
    if (tokens.length === 0) return "";

    const classCandidates: string[] = [];
    const bareCandidates: string[] = [];
    for (const token of tokens) {
      if (token.startsWith(".")) {
        const normalized = normalizeFenceLanguageToken(token);
        if (normalized && !PANDOC_NON_LANGUAGE_CLASSES.has(normalized)) {
          classCandidates.push(normalized);
        }
      } else {
        const normalized = normalizeFenceLanguageToken(token);
        if (normalized && !PANDOC_NON_LANGUAGE_CLASSES.has(normalized)) {
          bareCandidates.push(normalized);
        }
      }
    }

    // Prefer a recognized language class, then first non-display class, then recognized/first bare token
    const knownClass = classCandidates.find((lang) => isKnownCodeLanguage(lang));
    if (knownClass) return knownClass;
    if (classCandidates.length > 0) return classCandidates[0];
    const knownBare = bareCandidates.find((lang) => isKnownCodeLanguage(lang));
    if (knownBare) return knownBare;
    return bareCandidates[0] ?? "";
  }

  const match = trimmed.match(/^[^\s,{:]+/u);
  if (!match) return "";
  return normalizeFenceLanguageToken(match[0]);
}

export function parseFenceContexts(lines: LineInfo[], textLength: number): FenceContext[] {
  const contexts: FenceContext[] = [];
  let openStart: number | null = null;
  let openLine = -1;
  let fenceCharacter = "";
  let fenceLength = 0;
  let fenceLanguage = "";

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (openStart === null) {
      const openMatch = line.text.match(FENCE_OPEN_MARKER);
      if (!openMatch) continue;
      const marker = openMatch[1];
      const infoString = openMatch[2] ?? "";
      if (marker[0] === "`" && infoString.includes("`")) continue;
      openStart = line.start;
      openLine = index;
      fenceCharacter = marker[0];
      fenceLength = marker.length;
      fenceLanguage = parseFenceLanguage(infoString);
      continue;
    }

    const closeMatch = line.text.match(FENCE_CLOSE_MARKER);
    if (!closeMatch) continue;
    const marker = closeMatch[1];
    if (marker[0] === fenceCharacter && marker.length >= fenceLength) {
      const contentRange =
        openLine + 1 <= index - 1
          ? { from: lines[openLine + 1].start, to: lines[index - 1].end }
          : null;
      contexts.push({
        range: { from: openStart, to: line.end },
        contentRange,
        startLine: openLine,
        endLine: index,
        language: fenceLanguage
      });
      openStart = null;
      openLine = -1;
      fenceCharacter = "";
      fenceLength = 0;
      fenceLanguage = "";
    }
  }

  if (openStart !== null) {
    const contentRange =
      openLine + 1 < lines.length
        ? { from: lines[openLine + 1].start, to: textLength }
        : null;
    contexts.push({
      range: { from: openStart, to: textLength },
      contentRange,
      startLine: openLine,
      endLine: Math.max(openLine, lines.length - 1),
      language: fenceLanguage
    });
  }
  return contexts;
}

export function isLineInsideFence(fences: readonly FenceContext[], lineIndex: number): boolean {
  let low = 0;
  let high = fences.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const fence = fences[mid];
    if (lineIndex < fence.startLine) {
      high = mid - 1;
    } else if (lineIndex > fence.endLine) {
      low = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

export function rangeOverlapsFence(fences: readonly FenceContext[], target: TextRange): boolean {
  let low = 0;
  let high = fences.length - 1;
  let candidateIndex = fences.length;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (fences[mid].range.to > target.from) {
      candidateIndex = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return candidateIndex < fences.length && target.to > fences[candidateIndex].range.from;
}

export function findContainingFenceContext(context: DocumentContext, range: TextRange): FenceContext | null {
  const { fences } = context;
  let low = 0;
  let high = fences.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const fence = fences[mid];
    if (range.from < fence.range.from) {
      high = mid - 1;
    } else if (range.from > fence.range.to) {
      low = mid + 1;
    } else {
      return rangeContains(fence.range, range) ? fence : null;
    }
  }
  return null;
}

const SLASH_LINE_COMMENT_LANGUAGES = new Set([
  "js",
  "javascript",
  "mjs",
  "cjs",
  "ts",
  "typescript",
  "mts",
  "cts",
  "jsx",
  "tsx",
  "c",
  "h",
  "cpp",
  "c++",
  "cc",
  "cxx",
  "hpp",
  "hh",
  "hxx",
  "cs",
  "csharp",
  "c#",
  "java",
  "kt",
  "kotlin",
  "kts",
  "scala",
  "groovy",
  "dart",
  "go",
  "golang",
  "rs",
  "rust",
  "swift",
  "objc",
  "objective-c",
  "obj-c",
  "mm",
  "php",
  "zig",
  "v",
  "d",
  "odin",
  "sol",
  "solidity",
  "proto",
  "protobuf",
  "glsl",
  "hlsl",
  "wgsl",
  "scss",
  "sass",
  "less",
  "stylus",
  "jsonc",
  "json5",
  "fs",
  "fsharp",
  "f#"
]);

const BLOCK_COMMENT_EXTRA_LANGUAGES = new Set([
  "css",
  "nix",
  "sql",
  "mysql",
  "postgresql",
  "postgres",
  "psql",
  "sqlite",
  "tsql",
  "plsql",
  "mariadb",
  "bigquery",
  "snowflake",
  "duckdb"
]);

const NESTED_BLOCK_COMMENT_LANGUAGES = new Set([
  "rs",
  "rust",
  "swift",
  "kt",
  "kotlin",
  "kts"
]);

const HASKELL_BLOCK_COMMENT_LANGUAGES = new Set([
  "hs",
  "haskell",
  "elm",
  "purs",
  "purescript",
  "agda",
  "idris"
]);

const LUA_BLOCK_COMMENT_LANGUAGES = new Set(["lua", "luau"]);

const HASH_COMMENT_LANGUAGES = new Set([
  "py",
  "python",
  "python3",
  "py3",
  "sh",
  "bash",
  "zsh",
  "shell",
  "fish",
  "ksh",
  "dash",
  "ash",
  "console",
  "shellsession",
  "rb",
  "ruby",
  "yml",
  "yaml",
  "toml",
  "pl",
  "perl",
  "r",
  "dockerfile",
  "docker",
  "makefile",
  "make",
  "mk",
  "cmake",
  "ini",
  "cfg",
  "conf",
  "dotenv",
  "env",
  "properties",
  "graphql",
  "gql",
  "ex",
  "exs",
  "elixir",
  "nim",
  "cr",
  "crystal",
  "ps1",
  "powershell",
  "pwsh",
  "awk",
  "sed",
  "tcl",
  "hcl",
  "tf",
  "terraform",
  "nix",
  "mysql",
  "mariadb",
  "php",
  "jl",
  "julia",
  "coffee",
  "coffeescript",
  "nginx",
  "apache",
  "gitignore",
  "editorconfig"
]);

const DASH_COMMENT_LANGUAGES = new Set([
  "sql",
  "mysql",
  "postgresql",
  "postgres",
  "psql",
  "sqlite",
  "tsql",
  "plsql",
  "mariadb",
  "bigquery",
  "snowflake",
  "duckdb",
  "lua",
  "luau",
  "hs",
  "haskell",
  "elm",
  "purs",
  "purescript",
  "agda",
  "idris",
  "ada",
  "vhdl",
  "applescript"
]);

const MULTILINE_BACKTICK_LANGUAGES = new Set([
  "js",
  "javascript",
  "mjs",
  "cjs",
  "ts",
  "typescript",
  "mts",
  "cts",
  "jsx",
  "tsx",
  "go",
  "golang"
]);

const CSS_PREPROCESSOR_LANGUAGES = new Set(["scss", "sass", "less", "stylus"]);

const SHELL_HASH_COMMENT_LANGUAGES = new Set([
  "sh",
  "bash",
  "zsh",
  "shell",
  "fish",
  "ksh",
  "dash",
  "ash",
  "console",
  "shellsession"
]);

const WHITESPACE_HASH_COMMENT_LANGUAGES = new Set([
  "yml",
  "yaml",
  "ini",
  "cfg",
  "conf",
  "properties",
  "editorconfig",
  "nginx",
  "apache"
]);

const RAW_BACKTICK_LANGUAGES = new Set(["go", "golang"]);

function isKnownCodeLanguage(normalized: string): boolean {
  return (
    SLASH_LINE_COMMENT_LANGUAGES.has(normalized) ||
    BLOCK_COMMENT_EXTRA_LANGUAGES.has(normalized) ||
    HASH_COMMENT_LANGUAGES.has(normalized) ||
    DASH_COMMENT_LANGUAGES.has(normalized) ||
    HASKELL_BLOCK_COMMENT_LANGUAGES.has(normalized) ||
    LUA_BLOCK_COMMENT_LANGUAGES.has(normalized)
  );
}

type HashCommentMode = "none" | "any" | "shell" | "php" | "whitespace-or-line-start" | "leading";

interface CodeLanguageSyntax {
  slashLineComment: boolean;
  leadingSlashLineComment: boolean;
  cssPreprocessorSlashComment: boolean;
  blockComment: boolean;
  nestedBlockComment: boolean;
  haskellBlockComment: boolean;
  luaBlockComment: boolean;
  hashCommentMode: HashCommentMode;
  dashLineComment: boolean;
  multilineBacktick: boolean;
  allowBacktickEscape: boolean;
}

function getHashCommentMode(normalized: string, isEmpty: boolean): HashCommentMode {
  if (isEmpty) return "leading";
  if (normalized === "php") return "php";
  if (SHELL_HASH_COMMENT_LANGUAGES.has(normalized)) return "shell";
  if (WHITESPACE_HASH_COMMENT_LANGUAGES.has(normalized)) return "whitespace-or-line-start";
  if (HASH_COMMENT_LANGUAGES.has(normalized)) return "any";
  return "none";
}

function getCodeLanguageSyntax(language: string): CodeLanguageSyntax {
  const normalized = language.trim().toLowerCase();
  const isEmpty = normalized === "";
  const slashLineComment = SLASH_LINE_COMMENT_LANGUAGES.has(normalized);
  return {
    slashLineComment,
    leadingSlashLineComment: isEmpty,
    cssPreprocessorSlashComment: CSS_PREPROCESSOR_LANGUAGES.has(normalized),
    blockComment: isEmpty || slashLineComment || BLOCK_COMMENT_EXTRA_LANGUAGES.has(normalized),
    nestedBlockComment: NESTED_BLOCK_COMMENT_LANGUAGES.has(normalized),
    haskellBlockComment: HASKELL_BLOCK_COMMENT_LANGUAGES.has(normalized),
    luaBlockComment: LUA_BLOCK_COMMENT_LANGUAGES.has(normalized),
    hashCommentMode: getHashCommentMode(normalized, isEmpty),
    dashLineComment: DASH_COMMENT_LANGUAGES.has(normalized),
    multilineBacktick: MULTILINE_BACKTICK_LANGUAGES.has(normalized),
    allowBacktickEscape: !RAW_BACKTICK_LANGUAGES.has(normalized)
  };
}

function isAtLineStart(text: string, index: number, scopeFrom: number): boolean {
  for (let cursor = index - 1; cursor >= scopeFrom; cursor -= 1) {
    const previous = text[cursor];
    if (previous === "\n") return true;
    if (!isInlineWhitespace(previous)) return false;
  }
  return true;
}

function isCssUrlOpenParen(text: string, parenIndex: number, scopeFrom: number): boolean {
  if (parenIndex - 3 < scopeFrom) return false;
  const word = text.slice(parenIndex - 3, parenIndex).toLowerCase();
  if (word !== "url") return false;
  if (parenIndex - 4 >= scopeFrom && /[a-zA-Z0-9_-]/u.test(text[parenIndex - 4])) {
    return false;
  }
  return true;
}

function isSlashLineComment(
  text: string,
  index: number,
  scopeFrom: number,
  syntax: CodeLanguageSyntax
): boolean {
  if (!syntax.slashLineComment) {
    return syntax.leadingSlashLineComment && isAtLineStart(text, index, scopeFrom);
  }
  if (index === scopeFrom) return true;
  const previous = text[index - 1];
  if (syntax.cssPreprocessorSlashComment) {
    if (previous === ";" || previous === "{" || previous === "}") return true;
    if (!isWhitespace(previous)) return false;
    // In SCSS/Less/Sass/Stylus, `url( //cdn/a.png )` has inline whitespace between `url(` and `//`
    // and is a protocol-relative URL, not a line comment; `calc( // ...` and `$m: ( // ...` remain comments.
    if (isInlineWhitespace(previous)) {
      for (let cursor = index - 1; cursor >= scopeFrom; cursor -= 1) {
        const ch = text[cursor];
        if (ch === "\n") return true;
        if (!isInlineWhitespace(ch)) {
          return !(ch === "(" && isCssUrlOpenParen(text, cursor, scopeFrom));
        }
      }
    }
    return true;
  }
  return previous !== ":" && previous !== "[";
}

function isLeadingHashComment(text: string, index: number, scopeFrom: number, scopeTo: number): boolean {
  if (!isAtLineStart(text, index, scopeFrom)) return false;
  if (index + 1 >= scopeTo) return true;
  const next = text[index + 1];
  return next === "\n" || isInlineWhitespace(next);
}

function isHashLineComment(
  text: string,
  index: number,
  scopeFrom: number,
  scopeTo: number,
  syntax: CodeLanguageSyntax
): boolean {
  switch (syntax.hashCommentMode) {
    case "any":
      return true;
    case "leading":
      return isLeadingHashComment(text, index, scopeFrom, scopeTo);
    case "php":
      return index + 1 >= scopeTo || text[index + 1] !== "[";
    case "shell": {
      if (index === scopeFrom) return true;
      const previous = text[index - 1];
      return (
        isWhitespace(previous) ||
        previous === ";" ||
        previous === "&" ||
        previous === "|" ||
        previous === "("
      );
    }
    case "whitespace-or-line-start":
      return index === scopeFrom || isWhitespace(text[index - 1]);
    case "none":
      return false;
  }
}

function skipToLineEnd(text: string, from: number, scopeTo: number): number {
  const newlineIndex = text.indexOf("\n", from);
  return newlineIndex === -1 || newlineIndex >= scopeTo ? scopeTo : newlineIndex;
}

function findClosingBacktick(
  text: string,
  from: number,
  limit: number,
  allowEscape: boolean
): number {
  for (let index = from; index < limit; index += 1) {
    if (text[index] !== "`") continue;
    if (allowEscape && isEscaped(text, index)) continue;
    if (index + 2 < limit && text[index + 1] === "`" && text[index + 2] === "`") {
      while (index + 1 < limit && text[index + 1] === "`") index += 1;
      continue;
    }
    return index;
  }
  return -1;
}

function findNestedBlockCommentEnd(
  text: string,
  openIndex: number,
  scopeTo: number,
  openFirst: string,
  openSecond: string,
  closeFirst: string,
  closeSecond: string
): { closedEnd: number; fallbackCloseMap?: Map<number, number> } {
  const openStack: number[] = [openIndex];
  const fallbackCloseMap = new Map<number, number>();
  for (let cursor = openIndex + 2; cursor + 1 < scopeTo; cursor += 1) {
    const ch = text[cursor];
    const next = text[cursor + 1];
    if (ch === openFirst && next === openSecond) {
      openStack.push(cursor);
      cursor += 1;
    } else if (ch === closeFirst && next === closeSecond) {
      const matchedOpen = openStack.pop()!;
      const closeEnd = cursor + 2;
      if (openStack.length === 0) {
        return { closedEnd: closeEnd };
      }
      fallbackCloseMap.set(matchedOpen, closeEnd);
      cursor += 1;
    }
  }
  return { closedEnd: -1, fallbackCloseMap };
}

function buildLuaCloseIndex(
  text: string,
  startFrom: number,
  scopeTo: number
): Map<number, number[]> {
  // Single O(N) scope-bounded scan collecting all `]=*]` closing positions per `=` level.
  // Advances cursor to the closing `]` so overlapping `]==]==]` both get indexed.
  const byLevel = new Map<number, number[]>();
  for (let cursor = startFrom; cursor + 1 < scopeTo; cursor += 1) {
    if (text[cursor] !== "]") continue;
    let eqCount = 0;
    while (cursor + 1 + eqCount < scopeTo && text[cursor + 1 + eqCount] === "=") {
      eqCount += 1;
    }
    const closeEndIndex = cursor + 1 + eqCount;
    if (closeEndIndex < scopeTo && text[closeEndIndex] === "]") {
      let list = byLevel.get(eqCount);
      if (!list) {
        list = [];
        byLevel.set(eqCount, list);
      }
      list.push(cursor);
      // Advance to the closing `]` (minus 1 because loop increments cursor), so a shared `]` can start the next close token
      cursor = closeEndIndex - 1;
    }
  }
  return byLevel;
}

function findNextLuaCloseFromIndex(
  closeIndex: Map<number, number[]>,
  eqCount: number,
  minPos: number
): number {
  const positions = closeIndex.get(eqCount);
  if (!positions || positions.length === 0) return -1;
  let low = 0;
  let high = positions.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (positions[mid] >= minPos) {
      result = positions[mid];
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return result;
}

export interface CodePairScanResult {
  ranges: TextRange[];
  bracketPairs: Array<{ openPos: number; closePos: number }>;
  skippedSpans: TextRange[];
  stringInnerScopes: TextRange[];
}

export function scanCodePairs(
  text: string,
  range: TextRange,
  scope: TextRange = { from: 0, to: text.length },
  language = "",
  collectDetails = false
): CodePairScanResult {
  const ranges: TextRange[] = [];
  const bracketPairs: Array<{ openPos: number; closePos: number }> = [];
  const skippedSpans: TextRange[] = [];
  const stringInnerScopes: TextRange[] = [];
  const bracketStack: Array<{ opening: string; index: number }> = [];
  const codeClosingToOpening: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  const syntax = getCodeLanguageSyntax(language);
  let activeQuote: "\"" | "'" | null = null;
  let quoteStart = -1;
  let hasBlockCommentClose = true;
  let nestedBlockCloseFallback: Map<number, number> | null = null;
  let hasHaskellCommentClose = true;
  let haskellCloseFallback: Map<number, number> | null = null;
  let luaCloseIndex: Map<number, number[]> | null = null;
  let hasMultilineBacktickClose = true;

  for (let index = scope.from; index < scope.to; index += 1) {
    const character = text[index];

    if (activeQuote !== null) {
      if (character === "\n") {
        activeQuote = null;
        quoteStart = -1;
        continue;
      }
      if (character === activeQuote && !isEscaped(text, index)) {
        pushPairWithInner(ranges, quoteStart, quoteStart + 1, index, index + 1, range);
        if (collectDetails) {
          skippedSpans.push({ from: quoteStart, to: index + 1 });
          if (quoteStart + 1 < index) {
            stringInnerScopes.push({ from: quoteStart + 1, to: index });
          }
        }
        activeQuote = null;
        quoteStart = -1;
      }
      continue;
    }

    if (isEscaped(text, index)) continue;

    if (
      character === "/" &&
      index + 1 < scope.to &&
      text[index + 1] === "/" &&
      isSlashLineComment(text, index, scope.from, syntax)
    ) {
      const commentStart = index;
      index = skipToLineEnd(text, index + 2, scope.to);
      if (collectDetails) {
        skippedSpans.push({ from: commentStart, to: Math.min(scope.to, index + 1) });
      }
      continue;
    }

    if (
      syntax.blockComment &&
      character === "/" &&
      index + 1 < scope.to &&
      text[index + 1] === "*"
    ) {
      if (syntax.nestedBlockComment) {
        if (nestedBlockCloseFallback !== null) {
          const cachedEnd = nestedBlockCloseFallback.get(index);
          if (cachedEnd !== undefined) {
            if (collectDetails) skippedSpans.push({ from: index, to: cachedEnd });
            index = cachedEnd - 1;
            continue;
          }
        } else if (hasBlockCommentClose) {
          const result = findNestedBlockCommentEnd(text, index, scope.to, "/", "*", "*", "/");
          if (result.closedEnd !== -1) {
            if (collectDetails) skippedSpans.push({ from: index, to: result.closedEnd });
            index = result.closedEnd - 1;
            continue;
          }
          hasBlockCommentClose = false;
          nestedBlockCloseFallback = result.fallbackCloseMap ?? new Map();
        }
      } else if (hasBlockCommentClose) {
        const closeComment = text.indexOf("*/", index + 2);
        if (closeComment !== -1 && closeComment + 2 <= scope.to) {
          if (collectDetails) skippedSpans.push({ from: index, to: closeComment + 2 });
          index = closeComment + 1;
          continue;
        }
        hasBlockCommentClose = false;
      }
    }

    if (
      syntax.haskellBlockComment &&
      character === "{" &&
      index + 1 < scope.to &&
      text[index + 1] === "-"
    ) {
      if (haskellCloseFallback !== null) {
        const cachedEnd = haskellCloseFallback.get(index);
        if (cachedEnd !== undefined) {
          if (collectDetails) skippedSpans.push({ from: index, to: cachedEnd });
          index = cachedEnd - 1;
          continue;
        }
        // Unclosed `{-`: consume opener so `{` is not pushed onto bracketStack
        index += 1;
        continue;
      } else if (hasHaskellCommentClose) {
        const result = findNestedBlockCommentEnd(text, index, scope.to, "{", "-", "-", "}");
        if (result.closedEnd !== -1) {
          if (collectDetails) skippedSpans.push({ from: index, to: result.closedEnd });
          index = result.closedEnd - 1;
          continue;
        }
        hasHaskellCommentClose = false;
        haskellCloseFallback = result.fallbackCloseMap ?? new Map();
        // Unclosed `{-`: consume opener so `{` is not pushed onto bracketStack
        index += 1;
        continue;
      }
    }

    if (character === "#" && isHashLineComment(text, index, scope.from, scope.to, syntax)) {
      const commentStart = index;
      index = skipToLineEnd(text, index + 1, scope.to);
      if (collectDetails) {
        skippedSpans.push({ from: commentStart, to: Math.min(scope.to, index + 1) });
      }
      continue;
    }

    if (syntax.dashLineComment && character === "-" && index + 1 < scope.to && text[index + 1] === "-") {
      if (syntax.luaBlockComment && index + 2 < scope.to && text[index + 2] === "[") {
        let eqCount = 0;
        while (index + 3 + eqCount < scope.to && text[index + 3 + eqCount] === "=") {
          eqCount += 1;
        }
        if (index + 3 + eqCount < scope.to && text[index + 3 + eqCount] === "[") {
          const searchStart = index + 4 + eqCount;
          const closeLen = eqCount + 2;
          let closePos: number;
          if (luaCloseIndex !== null) {
            closePos = findNextLuaCloseFromIndex(luaCloseIndex, eqCount, searchStart);
          } else {
            const closeDelim = `]${"=".repeat(eqCount)}]`;
            const found = text.indexOf(closeDelim, searchStart);
            if (found !== -1 && found + closeLen <= scope.to) {
              closePos = found;
            } else {
              // Build a single scope-bounded index on first unclosed Lua block comment so
              // repeated unclosed openers across distinct `=` levels stay O(N log N).
              luaCloseIndex = buildLuaCloseIndex(text, searchStart, scope.to);
              closePos = -1;
            }
          }
          if (closePos !== -1 && closePos + closeLen <= scope.to) {
            if (collectDetails) skippedSpans.push({ from: index, to: closePos + closeLen });
            index = closePos + closeLen - 1;
            continue;
          }
        }
      }
      const commentStart = index;
      index = skipToLineEnd(text, index + 2, scope.to);
      if (collectDetails) {
        skippedSpans.push({ from: commentStart, to: Math.min(scope.to, index + 1) });
      }
      continue;
    }

    if (character === "`" && index + 2 < scope.to && text[index + 1] === "`" && text[index + 2] === "`") {
      while (index + 1 < scope.to && text[index + 1] === "`") index += 1;
      continue;
    }

    if (character === "`") {
      if (syntax.multilineBacktick && !hasMultilineBacktickClose) {
        continue;
      }
      const searchLimit = syntax.multilineBacktick
        ? scope.to
        : Math.min(scope.to, lineEnd(text, index));
      const closeBacktick = findClosingBacktick(
        text,
        index + 1,
        searchLimit,
        syntax.allowBacktickEscape
      );
      if (closeBacktick !== -1) {
        pushPairWithInner(ranges, index, index + 1, closeBacktick, closeBacktick + 1, range);
        if (collectDetails) {
          skippedSpans.push({ from: index, to: closeBacktick + 1 });
          if (index + 1 < closeBacktick) {
            stringInnerScopes.push({ from: index + 1, to: closeBacktick });
          }
        }
        index = closeBacktick;
      } else if (syntax.multilineBacktick) {
        hasMultilineBacktickClose = false;
      }
      continue;
    }

    if (character === "\"" || character === "'") {
      activeQuote = character;
      quoteStart = index;
      continue;
    }

    if (character === "(" || character === "[" || character === "{") {
      bracketStack.push({ opening: character, index });
      continue;
    }

    const opening = codeClosingToOpening[character];
    if (!opening) continue;
    for (let stackIndex = bracketStack.length - 1; stackIndex >= 0; stackIndex -= 1) {
      if (bracketStack[stackIndex].opening !== opening) continue;
      const openIndex = bracketStack[stackIndex].index;
      if (collectDetails) {
        if (openIndex <= range.from && index + 1 >= range.to) {
          bracketPairs.push({ openPos: openIndex, closePos: index });
        }
      } else {
        pushPairWithInner(ranges, openIndex, openIndex + 1, index, index + 1, range);
      }
      bracketStack.splice(stackIndex, 1);
      break;
    }
  }

  return {
    ranges: collectDetails ? ranges : sortRangesInnermostFirst(ranges),
    bracketPairs,
    skippedSpans,
    stringInnerScopes
  };
}

export function addCodePairRanges(
  text: string,
  range: TextRange,
  scope: TextRange = { from: 0, to: text.length },
  language = ""
): TextRange[] {
  return scanCodePairs(text, range, scope, language, false).ranges;
}
