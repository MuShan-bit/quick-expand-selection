'use strict';

var obsidian = require('obsidian');

const DEFAULT_RULES = {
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
const DEFAULT_SELECTION_OPTIONS = {
    structuredShrink: false,
    headingTrailingBlankLines: "include",
    customPairs: ""
};
function getSelectionRange(selection) {
    return {
        from: Math.min(selection.anchor, selection.head),
        to: Math.max(selection.anchor, selection.head)
    };
}
function getDefaultSelectionRules() {
    return { ...DEFAULT_RULES };
}
function getDefaultSelectionOptions() {
    return { ...DEFAULT_SELECTION_OPTIONS };
}
function isHeadingTrailingBlankLinesStrategy(value) {
    return value === "include" || value === "exclude" || value === "two-stage";
}
function normalizeSelectionOptions(input) {
    const options = getDefaultSelectionOptions();
    if (!input)
        return options;
    if (typeof input.structuredShrink === "boolean") {
        options.structuredShrink = input.structuredShrink;
    }
    if (isHeadingTrailingBlankLinesStrategy(input.headingTrailingBlankLines)) {
        options.headingTrailingBlankLines = input.headingTrailingBlankLines;
    }
    if (typeof input.customPairs === "string") {
        options.customPairs = input.customPairs;
    }
    return options;
}
function parseCustomPairs(raw) {
    if (!raw || typeof raw !== "string")
        return [];
    const entries = raw.split(/[,;\n\r]+/u);
    const seen = new Set();
    const pairs = [];
    for (const rawEntry of entries) {
        const entry = rawEntry.trim();
        if (!entry)
            continue;
        let open = "";
        let close = "";
        const ellipsisMatch = entry.match(/^(.+?)(?:\.\.\.|…)(.+)$/u);
        if (ellipsisMatch) {
            open = ellipsisMatch[1].trim();
            close = ellipsisMatch[2].trim();
        }
        else {
            const parts = entry.split(/\s+/u).filter(Boolean);
            if (parts.length === 2) {
                open = parts[0];
                close = parts[1];
            }
        }
        if (!open || !close || /[\r\n]/u.test(open) || /[\r\n]/u.test(close))
            continue;
        const key = `${open}\0${close}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        pairs.push({ open, close });
    }
    // Prefer longer delimiters first so e.g. `{{...}}` / `<%...%>` are checked alongside `{...}` / `<...>`
    pairs.sort((a, b) => b.open.length + b.close.length - (a.open.length + a.close.length));
    return pairs;
}
function normalizeSelectionRules(input) {
    const rules = getDefaultSelectionRules();
    if (!input)
        return rules;
    for (const key of Object.keys(rules)) {
        const value = input[key];
        if (typeof value === "boolean") {
            rules[key] = value;
        }
    }
    return rules;
}

const WHITESPACE = /\s/u;
function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}
function normalizeRange(range, textLength) {
    return {
        from: clamp(Math.min(range.from, range.to), 0, textLength),
        to: clamp(Math.max(range.from, range.to), 0, textLength)
    };
}
function rangeContains(outer, inner) {
    return outer.from <= inner.from && outer.to >= inner.to;
}
function sortRangesInnermostFirst(ranges) {
    return ranges.sort((left, right) => left.to - left.from - (right.to - right.from) || right.from - left.from);
}
function isWhitespace(character) {
    return WHITESPACE.test(character);
}
function isInlineWhitespace(character) {
    return character === " " || character === "\t";
}
function isBlankLine(text) {
    return /^\s*$/u.test(text);
}
function getLineContentEnd(line) {
    return line.text.endsWith("\r") ? line.end - 1 : line.end;
}
function isEscaped(text, index) {
    let backslashes = 0;
    for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) {
        backslashes += 1;
    }
    return backslashes % 2 === 1;
}
function pushPairWithInner(ranges, openStart, openEnd, closeStart, closeEnd, target) {
    if (openEnd < closeStart) {
        const inner = { from: openEnd, to: closeStart };
        if (rangeContains(inner, target))
            ranges.push(inner);
    }
    const outer = { from: openStart, to: closeEnd };
    if (rangeContains(outer, target))
        ranges.push(outer);
}
function maskRanges(text, ranges) {
    if (ranges.length === 0)
        return text;
    const sorted = [...ranges].sort((left, right) => left.from - right.from || left.to - right.to);
    const chunks = [];
    let cursor = 0;
    for (const range of sorted) {
        const start = Math.max(cursor, clamp(range.from, 0, text.length));
        const end = Math.max(start, clamp(range.to, 0, text.length));
        if (start > cursor) {
            chunks.push(text.slice(cursor, start));
        }
        if (end > start) {
            chunks.push(text.slice(start, end).replace(/[^\n]/g, " "));
        }
        cursor = Math.max(cursor, end);
    }
    if (cursor < text.length) {
        chunks.push(text.slice(cursor));
    }
    return chunks.join("");
}
function trimOuterWhitespace(text, range) {
    let from = range.from;
    let to = range.to;
    while (from < to && isWhitespace(text[from] ?? ""))
        from += 1;
    while (to > from && isWhitespace(text[to - 1] ?? ""))
        to -= 1;
    return { from, to };
}
function lineStart(text, offset) {
    if (offset <= 0)
        return 0;
    const start = text.lastIndexOf("\n", offset - 1);
    return start === -1 ? 0 : start + 1;
}
function lineEnd(text, offset) {
    const end = text.indexOf("\n", offset);
    return end === -1 ? text.length : end;
}
function lineNumberAtLines(lines, offset) {
    if (lines.length <= 1 || offset <= 0)
        return 0;
    let low = 0;
    let high = lines.length - 1;
    if (offset >= lines[high].start)
        return high;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        const line = lines[mid];
        if (offset < line.start) {
            high = mid - 1;
        }
        else if (offset > line.end) {
            low = mid + 1;
        }
        else {
            return mid;
        }
    }
    return clamp(low, 0, lines.length - 1);
}
function lineNumberAt(text, offset, lines) {
    if (lines)
        return lineNumberAtLines(lines, offset);
    let line = 0;
    for (let index = 0; index < offset; index += 1) {
        if (text[index] === "\n")
            line += 1;
    }
    return line;
}
function getLines(text) {
    const lines = [];
    let start = 0;
    while (start <= text.length) {
        const end = text.indexOf("\n", start);
        const actualEnd = end === -1 ? text.length : end;
        lines.push({ start, end: actualEnd, text: text.slice(start, actualEnd) });
        if (end === -1)
            break;
        start = end + 1;
    }
    return lines;
}
function getCodeLineRange(text, range) {
    const start = lineStart(text, range.from);
    const endCursor = range.to > range.from && text[range.to - 1] === "\n" ? range.to - 1 : range.to;
    const end = lineEnd(text, Math.max(range.from, endCursor));
    return { from: start, to: end };
}
function expandDocument(text) {
    return { from: 0, to: text.length };
}
function positionToOffsetFromLines(lines, position) {
    const line = clamp(position.line, 0, Math.max(0, lines.length - 1));
    const target = lines[line];
    return target.start + clamp(position.ch, 0, target.end - target.start);
}
function offsetToPositionFromLines(lines, textLength, offset) {
    const safeOffset = clamp(offset, 0, textLength);
    const line = lineNumberAtLines(lines, safeOffset);
    return { line, ch: safeOffset - lines[line].start };
}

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
function normalizeFenceLanguageToken(raw) {
    return raw
        .trim()
        .replace(/^\.+/u, "")
        .toLowerCase()
        .replace(/^(?:language-|lang-)/u, "");
}
function scanPandocAttributeTokens(trimmed) {
    // Scan inside `{ ... }`, honoring single/double quoted strings with backslash escapes
    // so `}` or spaces inside quoted attribute values never break tokenization.
    const rawTokens = [];
    let cursor = 1;
    while (cursor < trimmed.length) {
        while (cursor < trimmed.length && /[\s,]/u.test(trimmed[cursor]))
            cursor += 1;
        if (cursor >= trimmed.length || trimmed[cursor] === "}")
            break;
        const start = cursor;
        let inQuote = null;
        while (cursor < trimmed.length) {
            const ch = trimmed[cursor];
            if (inQuote !== null) {
                if (ch === "\\" && cursor + 1 < trimmed.length) {
                    cursor += 2;
                    continue;
                }
                if (ch === inQuote)
                    inQuote = null;
                cursor += 1;
                continue;
            }
            if (ch === "\"" || ch === "'") {
                inQuote = ch;
                cursor += 1;
                continue;
            }
            if (/[\s,}]/u.test(ch))
                break;
            cursor += 1;
        }
        rawTokens.push(trimmed.slice(start, cursor));
    }
    // Filter out `key=value`, `key = value`, `=raw`, and `#id` tokens
    const filtered = [];
    for (let i = 0; i < rawTokens.length; i += 1) {
        const token = rawTokens[i];
        if (token.startsWith("#") || token.startsWith("="))
            continue;
        if (token.includes("=")) {
            // Handle `key= value` where value was split into next token
            if (token.endsWith("=") && i + 1 < rawTokens.length)
                i += 1;
            continue;
        }
        // Handle `key = value` or `key =value`
        if (i + 1 < rawTokens.length && rawTokens[i + 1].startsWith("=")) {
            if (rawTokens[i + 1] === "=" && i + 2 < rawTokens.length) {
                i += 2;
            }
            else {
                i += 1;
            }
            continue;
        }
        filtered.push(token);
    }
    return filtered;
}
function parseFenceLanguage(infoString) {
    const trimmed = infoString.trim();
    if (!trimmed)
        return "";
    if (trimmed.startsWith("{")) {
        const tokens = scanPandocAttributeTokens(trimmed);
        if (tokens.length === 0)
            return "";
        const classCandidates = [];
        const bareCandidates = [];
        for (const token of tokens) {
            if (token.startsWith(".")) {
                const normalized = normalizeFenceLanguageToken(token);
                if (normalized && !PANDOC_NON_LANGUAGE_CLASSES.has(normalized)) {
                    classCandidates.push(normalized);
                }
            }
            else {
                const normalized = normalizeFenceLanguageToken(token);
                if (normalized && !PANDOC_NON_LANGUAGE_CLASSES.has(normalized)) {
                    bareCandidates.push(normalized);
                }
            }
        }
        // Prefer a recognized language class, then first non-display class, then recognized/first bare token
        const knownClass = classCandidates.find((lang) => isKnownCodeLanguage(lang));
        if (knownClass)
            return knownClass;
        if (classCandidates.length > 0)
            return classCandidates[0];
        const knownBare = bareCandidates.find((lang) => isKnownCodeLanguage(lang));
        if (knownBare)
            return knownBare;
        return bareCandidates[0] ?? "";
    }
    const match = trimmed.match(/^[^\s,{:]+/u);
    if (!match)
        return "";
    return normalizeFenceLanguageToken(match[0]);
}
function parseFenceContexts(lines, textLength) {
    const contexts = [];
    let openStart = null;
    let openLine = -1;
    let fenceCharacter = "";
    let fenceLength = 0;
    let fenceLanguage = "";
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (openStart === null) {
            const openMatch = line.text.match(FENCE_OPEN_MARKER);
            if (!openMatch)
                continue;
            const marker = openMatch[1];
            const infoString = openMatch[2] ?? "";
            if (marker[0] === "`" && infoString.includes("`"))
                continue;
            openStart = line.start;
            openLine = index;
            fenceCharacter = marker[0];
            fenceLength = marker.length;
            fenceLanguage = parseFenceLanguage(infoString);
            continue;
        }
        const closeMatch = line.text.match(FENCE_CLOSE_MARKER);
        if (!closeMatch)
            continue;
        const marker = closeMatch[1];
        if (marker[0] === fenceCharacter && marker.length >= fenceLength) {
            const contentRange = openLine + 1 <= index - 1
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
        const contentRange = openLine + 1 < lines.length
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
function isLineInsideFence(fences, lineIndex) {
    let low = 0;
    let high = fences.length - 1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        const fence = fences[mid];
        if (lineIndex < fence.startLine) {
            high = mid - 1;
        }
        else if (lineIndex > fence.endLine) {
            low = mid + 1;
        }
        else {
            return true;
        }
    }
    return false;
}
function rangeOverlapsFence(fences, target) {
    let low = 0;
    let high = fences.length - 1;
    let candidateIndex = fences.length;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        if (fences[mid].range.to > target.from) {
            candidateIndex = mid;
            high = mid - 1;
        }
        else {
            low = mid + 1;
        }
    }
    return candidateIndex < fences.length && target.to > fences[candidateIndex].range.from;
}
function findContainingFenceContext(context, range) {
    const { fences } = context;
    let low = 0;
    let high = fences.length - 1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        const fence = fences[mid];
        if (range.from < fence.range.from) {
            high = mid - 1;
        }
        else if (range.from > fence.range.to) {
            low = mid + 1;
        }
        else {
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
function isKnownCodeLanguage(normalized) {
    return (SLASH_LINE_COMMENT_LANGUAGES.has(normalized) ||
        BLOCK_COMMENT_EXTRA_LANGUAGES.has(normalized) ||
        HASH_COMMENT_LANGUAGES.has(normalized) ||
        DASH_COMMENT_LANGUAGES.has(normalized) ||
        HASKELL_BLOCK_COMMENT_LANGUAGES.has(normalized) ||
        LUA_BLOCK_COMMENT_LANGUAGES.has(normalized));
}
function getHashCommentMode(normalized, isEmpty) {
    if (isEmpty)
        return "leading";
    if (normalized === "php")
        return "php";
    if (SHELL_HASH_COMMENT_LANGUAGES.has(normalized))
        return "shell";
    if (WHITESPACE_HASH_COMMENT_LANGUAGES.has(normalized))
        return "whitespace-or-line-start";
    if (HASH_COMMENT_LANGUAGES.has(normalized))
        return "any";
    return "none";
}
function getCodeLanguageSyntax(language) {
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
function isAtLineStart(text, index, scopeFrom) {
    for (let cursor = index - 1; cursor >= scopeFrom; cursor -= 1) {
        const previous = text[cursor];
        if (previous === "\n")
            return true;
        if (!isInlineWhitespace(previous))
            return false;
    }
    return true;
}
function isCssUrlOpenParen(text, parenIndex, scopeFrom) {
    if (parenIndex - 3 < scopeFrom)
        return false;
    const word = text.slice(parenIndex - 3, parenIndex).toLowerCase();
    if (word !== "url")
        return false;
    if (parenIndex - 4 >= scopeFrom && /[a-zA-Z0-9_-]/u.test(text[parenIndex - 4])) {
        return false;
    }
    return true;
}
function isSlashLineComment(text, index, scopeFrom, syntax) {
    if (!syntax.slashLineComment) {
        return syntax.leadingSlashLineComment && isAtLineStart(text, index, scopeFrom);
    }
    if (index === scopeFrom)
        return true;
    const previous = text[index - 1];
    if (syntax.cssPreprocessorSlashComment) {
        if (previous === ";" || previous === "{" || previous === "}")
            return true;
        if (!isWhitespace(previous))
            return false;
        // In SCSS/Less/Sass/Stylus, `url( //cdn/a.png )` has inline whitespace between `url(` and `//`
        // and is a protocol-relative URL, not a line comment; `calc( // ...` and `$m: ( // ...` remain comments.
        if (isInlineWhitespace(previous)) {
            for (let cursor = index - 1; cursor >= scopeFrom; cursor -= 1) {
                const ch = text[cursor];
                if (ch === "\n")
                    return true;
                if (!isInlineWhitespace(ch)) {
                    return !(ch === "(" && isCssUrlOpenParen(text, cursor, scopeFrom));
                }
            }
        }
        return true;
    }
    return previous !== ":" && previous !== "[";
}
function isLeadingHashComment(text, index, scopeFrom, scopeTo) {
    if (!isAtLineStart(text, index, scopeFrom))
        return false;
    if (index + 1 >= scopeTo)
        return true;
    const next = text[index + 1];
    return next === "\n" || isInlineWhitespace(next);
}
function isHashLineComment(text, index, scopeFrom, scopeTo, syntax) {
    switch (syntax.hashCommentMode) {
        case "any":
            return true;
        case "leading":
            return isLeadingHashComment(text, index, scopeFrom, scopeTo);
        case "php":
            return index + 1 >= scopeTo || text[index + 1] !== "[";
        case "shell": {
            if (index === scopeFrom)
                return true;
            const previous = text[index - 1];
            return (isWhitespace(previous) ||
                previous === ";" ||
                previous === "&" ||
                previous === "|" ||
                previous === "(");
        }
        case "whitespace-or-line-start":
            return index === scopeFrom || isWhitespace(text[index - 1]);
        case "none":
            return false;
    }
}
function skipToLineEnd(text, from, scopeTo) {
    const newlineIndex = text.indexOf("\n", from);
    return newlineIndex === -1 || newlineIndex >= scopeTo ? scopeTo : newlineIndex;
}
function findClosingBacktick(text, from, limit, allowEscape) {
    for (let index = from; index < limit; index += 1) {
        if (text[index] !== "`")
            continue;
        if (allowEscape && isEscaped(text, index))
            continue;
        if (index + 2 < limit && text[index + 1] === "`" && text[index + 2] === "`") {
            while (index + 1 < limit && text[index + 1] === "`")
                index += 1;
            continue;
        }
        return index;
    }
    return -1;
}
function findNestedBlockCommentEnd(text, openIndex, scopeTo, openFirst, openSecond, closeFirst, closeSecond) {
    const openStack = [openIndex];
    const fallbackCloseMap = new Map();
    for (let cursor = openIndex + 2; cursor + 1 < scopeTo; cursor += 1) {
        const ch = text[cursor];
        const next = text[cursor + 1];
        if (ch === openFirst && next === openSecond) {
            openStack.push(cursor);
            cursor += 1;
        }
        else if (ch === closeFirst && next === closeSecond) {
            const matchedOpen = openStack.pop();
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
function buildLuaCloseIndex(text, startFrom, scopeTo) {
    // Single O(N) scope-bounded scan collecting all `]=*]` closing positions per `=` level.
    // Advances cursor to the closing `]` so overlapping `]==]==]` both get indexed.
    const byLevel = new Map();
    for (let cursor = startFrom; cursor + 1 < scopeTo; cursor += 1) {
        if (text[cursor] !== "]")
            continue;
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
function findNextLuaCloseFromIndex(closeIndex, eqCount, minPos) {
    const positions = closeIndex.get(eqCount);
    if (!positions || positions.length === 0)
        return -1;
    let low = 0;
    let high = positions.length - 1;
    let result = -1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        if (positions[mid] >= minPos) {
            result = positions[mid];
            high = mid - 1;
        }
        else {
            low = mid + 1;
        }
    }
    return result;
}
function scanCodePairs(text, range, scope = { from: 0, to: text.length }, language = "", collectDetails = false) {
    const ranges = [];
    const bracketPairs = [];
    const skippedSpans = [];
    const stringInnerScopes = [];
    const bracketStack = [];
    const codeClosingToOpening = { ")": "(", "]": "[", "}": "{" };
    const syntax = getCodeLanguageSyntax(language);
    let activeQuote = null;
    let quoteStart = -1;
    let hasBlockCommentClose = true;
    let nestedBlockCloseFallback = null;
    let hasHaskellCommentClose = true;
    let haskellCloseFallback = null;
    let luaCloseIndex = null;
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
        if (isEscaped(text, index))
            continue;
        if (character === "/" &&
            index + 1 < scope.to &&
            text[index + 1] === "/" &&
            isSlashLineComment(text, index, scope.from, syntax)) {
            const commentStart = index;
            index = skipToLineEnd(text, index + 2, scope.to);
            if (collectDetails) {
                skippedSpans.push({ from: commentStart, to: Math.min(scope.to, index + 1) });
            }
            continue;
        }
        if (syntax.blockComment &&
            character === "/" &&
            index + 1 < scope.to &&
            text[index + 1] === "*") {
            if (syntax.nestedBlockComment) {
                if (nestedBlockCloseFallback !== null) {
                    const cachedEnd = nestedBlockCloseFallback.get(index);
                    if (cachedEnd !== undefined) {
                        if (collectDetails)
                            skippedSpans.push({ from: index, to: cachedEnd });
                        index = cachedEnd - 1;
                        continue;
                    }
                }
                else if (hasBlockCommentClose) {
                    const result = findNestedBlockCommentEnd(text, index, scope.to, "/", "*", "*", "/");
                    if (result.closedEnd !== -1) {
                        if (collectDetails)
                            skippedSpans.push({ from: index, to: result.closedEnd });
                        index = result.closedEnd - 1;
                        continue;
                    }
                    hasBlockCommentClose = false;
                    nestedBlockCloseFallback = result.fallbackCloseMap ?? new Map();
                }
            }
            else if (hasBlockCommentClose) {
                const closeComment = text.indexOf("*/", index + 2);
                if (closeComment !== -1 && closeComment + 2 <= scope.to) {
                    if (collectDetails)
                        skippedSpans.push({ from: index, to: closeComment + 2 });
                    index = closeComment + 1;
                    continue;
                }
                hasBlockCommentClose = false;
            }
        }
        if (syntax.haskellBlockComment &&
            character === "{" &&
            index + 1 < scope.to &&
            text[index + 1] === "-") {
            if (haskellCloseFallback !== null) {
                const cachedEnd = haskellCloseFallback.get(index);
                if (cachedEnd !== undefined) {
                    if (collectDetails)
                        skippedSpans.push({ from: index, to: cachedEnd });
                    index = cachedEnd - 1;
                    continue;
                }
                // Unclosed `{-`: consume opener so `{` is not pushed onto bracketStack
                index += 1;
                continue;
            }
            else if (hasHaskellCommentClose) {
                const result = findNestedBlockCommentEnd(text, index, scope.to, "{", "-", "-", "}");
                if (result.closedEnd !== -1) {
                    if (collectDetails)
                        skippedSpans.push({ from: index, to: result.closedEnd });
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
                    let closePos;
                    if (luaCloseIndex !== null) {
                        closePos = findNextLuaCloseFromIndex(luaCloseIndex, eqCount, searchStart);
                    }
                    else {
                        const closeDelim = `]${"=".repeat(eqCount)}]`;
                        const found = text.indexOf(closeDelim, searchStart);
                        if (found !== -1 && found + closeLen <= scope.to) {
                            closePos = found;
                        }
                        else {
                            // Build a single scope-bounded index on first unclosed Lua block comment so
                            // repeated unclosed openers across distinct `=` levels stay O(N log N).
                            luaCloseIndex = buildLuaCloseIndex(text, searchStart, scope.to);
                            closePos = -1;
                        }
                    }
                    if (closePos !== -1 && closePos + closeLen <= scope.to) {
                        if (collectDetails)
                            skippedSpans.push({ from: index, to: closePos + closeLen });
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
            while (index + 1 < scope.to && text[index + 1] === "`")
                index += 1;
            continue;
        }
        if (character === "`") {
            if (syntax.multilineBacktick && !hasMultilineBacktickClose) {
                continue;
            }
            const searchLimit = syntax.multilineBacktick
                ? scope.to
                : Math.min(scope.to, lineEnd(text, index));
            const closeBacktick = findClosingBacktick(text, index + 1, searchLimit, syntax.allowBacktickEscape);
            if (closeBacktick !== -1) {
                pushPairWithInner(ranges, index, index + 1, closeBacktick, closeBacktick + 1, range);
                if (collectDetails) {
                    skippedSpans.push({ from: index, to: closeBacktick + 1 });
                    if (index + 1 < closeBacktick) {
                        stringInnerScopes.push({ from: index + 1, to: closeBacktick });
                    }
                }
                index = closeBacktick;
            }
            else if (syntax.multilineBacktick) {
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
        if (!opening)
            continue;
        for (let stackIndex = bracketStack.length - 1; stackIndex >= 0; stackIndex -= 1) {
            if (bracketStack[stackIndex].opening !== opening)
                continue;
            const openIndex = bracketStack[stackIndex].index;
            if (collectDetails) {
                if (openIndex <= range.from && index + 1 >= range.to) {
                    bracketPairs.push({ openPos: openIndex, closePos: index });
                }
            }
            else {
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
function addCodePairRanges(text, range, scope = { from: 0, to: text.length }, language = "") {
    return scanCodePairs(text, range, scope, language, false).ranges;
}

const FRONTMATTER_OPEN = /^---\s*$/u;
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)\s*$/u;
const YAML_TOP_LEVEL_KEY = /^([^:\s#-][^:\r\n]*?)[ \t]*:(?:([ \t]+)(.*)|[ \t]*)$/u;
const YAML_BLOCK_SCALAR_HEADER = /^[|>][+-]?\d*[+-]?[ \t]*(?:#.*)?$/u;
const YAML_LIST_ITEM_VALUE = /^([ \t]*)-[ \t]+(.+)$/u;
const YAML_NESTED_KEY_VALUE = /^([ \t]+)([^:\s#-][^:\r\n]*?)[ \t]*:[ \t]+(.+)$/u;
function parseFrontmatter(lines, textLength) {
    if (lines.length < 2 || !FRONTMATTER_OPEN.test(lines[0].text))
        return null;
    for (let index = 1; index < lines.length; index += 1) {
        if (FRONTMATTER_CLOSE.test(lines[index].text)) {
            const range = { from: 0, to: lines[index].end };
            const contentRange = index >= 2 ? { from: lines[1].start, to: lines[index - 1].end } : null;
            const bodyRange = index + 1 < lines.length
                ? { from: lines[index + 1].start, to: textLength }
                : null;
            return { range, contentRange, bodyRange, endLine: index };
        }
    }
    return null;
}
function isLineInsideFrontmatter(frontmatter, lineIndex) {
    return frontmatter !== null && lineIndex <= frontmatter.endLine;
}
function updateYamlFlowDepth(lineText, initialDepth) {
    let depth = initialDepth;
    let quote = null;
    for (let i = 0; i < lineText.length; i += 1) {
        const ch = lineText[i];
        if (quote === '"') {
            if (ch === "\\") {
                i += 1;
            }
            else if (ch === '"') {
                quote = null;
            }
            continue;
        }
        if (quote === "'") {
            if (ch === "'" && lineText[i + 1] === "'") {
                i += 1;
            }
            else if (ch === "'") {
                quote = null;
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            const prev = i === 0 ? "" : lineText[i - 1];
            if (i === 0 ||
                isInlineWhitespace(prev) ||
                prev === "[" ||
                prev === "{" ||
                prev === "," ||
                prev === ":") {
                quote = ch;
            }
        }
        else if (ch === "#" && (i === 0 || isInlineWhitespace(lineText[i - 1]))) {
            break;
        }
        else if (ch === "[" || ch === "{") {
            depth += 1;
        }
        else if (ch === "]" || ch === "}") {
            depth = Math.max(0, depth - 1);
        }
    }
    return depth;
}
function findBalancedFlowCloseLine(lines, startLine, lastContentLine, initialDepth) {
    let depth = initialDepth;
    for (let idx = startLine; idx <= lastContentLine; idx += 1) {
        const raw = lines[idx].text;
        const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        depth = updateYamlFlowDepth(text, depth);
        if (depth === 0)
            return idx;
    }
    return null;
}
function parseFrontmatterProperties(lines, frontmatter) {
    const properties = [];
    const lastContentLine = frontmatter.endLine - 1;
    for (let lineIndex = 1; lineIndex <= lastContentLine; lineIndex += 1) {
        const raw = lines[lineIndex].text;
        const lineText = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        const keyMatch = lineText.match(YAML_TOP_LEVEL_KEY);
        if (!keyMatch)
            continue;
        const restAfterColon = keyMatch[3] ?? "";
        const trimmedRest = restAfterColon.trim();
        const isCommentOnly = trimmedRest.startsWith("#");
        const isBlockScalar = trimmedRest.length > 0 && YAML_BLOCK_SCALAR_HEADER.test(trimmedRest);
        const hasInlineValue = trimmedRest.length > 0 && !isBlockScalar && !isCommentOnly;
        let propEndLine = lineIndex;
        const inlineFlowDepth = hasInlineValue ? updateYamlFlowDepth(restAfterColon, 0) : 0;
        const balancedFlowCloseLine = inlineFlowDepth > 0
            ? findBalancedFlowCloseLine(lines, lineIndex + 1, lastContentLine, inlineFlowDepth)
            : null;
        if (balancedFlowCloseLine !== null) {
            propEndLine = balancedFlowCloseLine;
        }
        else {
            let cursor = lineIndex + 1;
            let lastNonBlankContinuation = lineIndex;
            while (cursor <= lastContentLine) {
                const nextRaw = lines[cursor].text;
                const nextText = nextRaw.endsWith("\r") ? nextRaw.slice(0, -1) : nextRaw;
                if (isBlankLine(nextText)) {
                    cursor += 1;
                    continue;
                }
                const isIndented = /^[ \t]+\S/u.test(nextText);
                const isColumnZeroListItem = !hasInlineValue && /^-(?:[ \t]+|$)/u.test(nextText);
                if (isIndented || isColumnZeroListItem) {
                    lastNonBlankContinuation = cursor;
                    cursor += 1;
                    continue;
                }
                break;
            }
            propEndLine = lastNonBlankContinuation;
        }
        let valueRange = null;
        if (propEndLine > lineIndex) {
            if (hasInlineValue) {
                const colonIdx = lineText.indexOf(":");
                let valueStart = colonIdx + 1;
                while (valueStart < lineText.length && isInlineWhitespace(lineText[valueStart])) {
                    valueStart += 1;
                }
                valueRange = {
                    from: lines[lineIndex].start + valueStart,
                    to: lines[propEndLine].end
                };
            }
            else {
                // Multi-line YAML list or block scalar value starts on the first continuation line
                let firstValueLine = lineIndex + 1;
                while (firstValueLine < propEndLine && isBlankLine(lines[firstValueLine].text)) {
                    firstValueLine += 1;
                }
                valueRange = {
                    from: lines[firstValueLine].start,
                    to: lines[propEndLine].end
                };
            }
        }
        else if (hasInlineValue) {
            const colonIdx = lineText.indexOf(":");
            let valueStart = colonIdx + 1;
            while (valueStart < lineText.length && isInlineWhitespace(lineText[valueStart])) {
                valueStart += 1;
            }
            const lineContentEnd = getLineContentEnd(lines[lineIndex]);
            let valueEnd = lineContentEnd;
            while (valueEnd > lines[lineIndex].start + valueStart &&
                isInlineWhitespace(lines[lineIndex].text[valueEnd - lines[lineIndex].start - 1])) {
                valueEnd -= 1;
            }
            if (lines[lineIndex].start + valueStart < valueEnd) {
                valueRange = {
                    from: lines[lineIndex].start + valueStart,
                    to: valueEnd
                };
            }
        }
        properties.push({
            startLine: lineIndex,
            endLine: propEndLine,
            range: { from: lines[lineIndex].start, to: lines[propEndLine].end },
            valueRange
        });
        lineIndex = propEndLine;
    }
    return properties;
}
function getDocumentFrontmatterProperties(context) {
    if (!context.frontmatter)
        return [];
    if (!context.frontmatterProperties) {
        context.frontmatterProperties = parseFrontmatterProperties(context.lines, context.frontmatter);
    }
    return context.frontmatterProperties;
}
function getFrontmatterExpansionInfo(context, range) {
    const { frontmatter, lines, text } = context;
    if (!frontmatter || !rangeContains(frontmatter.range, range))
        return null;
    const lineIndex = lineNumberAt(text, clamp(range.from, 0, text.length), lines);
    const currentLine = lines[lineIndex];
    const properties = getDocumentFrontmatterProperties(context);
    const property = properties.find((prop) => rangeContains(prop.range, range)) ?? null;
    const ranges = [];
    let inlineScope = null;
    if (property) {
        if (lineIndex > property.startLine && currentLine) {
            const rawLine = currentLine.text;
            const lineText = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
            const lineContentEnd = getLineContentEnd(currentLine);
            const listItemMatch = lineText.match(YAML_LIST_ITEM_VALUE);
            const nestedKeyMatch = !listItemMatch ? lineText.match(YAML_NESTED_KEY_VALUE) : null;
            let subValueStartOffset = -1;
            if (listItemMatch) {
                subValueStartOffset = lineText.indexOf(listItemMatch[2], listItemMatch[1].length + 1);
            }
            else if (nestedKeyMatch && !nestedKeyMatch[3].trimStart().startsWith("#")) {
                const colonIdx = lineText.indexOf(":", nestedKeyMatch[1].length);
                let valueOffset = colonIdx + 1;
                while (valueOffset < lineText.length && isInlineWhitespace(lineText[valueOffset])) {
                    valueOffset += 1;
                }
                subValueStartOffset = valueOffset;
            }
            if (subValueStartOffset >= 0) {
                let valueEnd = lineContentEnd;
                while (valueEnd > currentLine.start + subValueStartOffset &&
                    isInlineWhitespace(currentLine.text[valueEnd - currentLine.start - 1])) {
                    valueEnd -= 1;
                }
                const itemValueRange = {
                    from: currentLine.start + subValueStartOffset,
                    to: valueEnd
                };
                if (itemValueRange.from < itemValueRange.to && rangeContains(itemValueRange, range)) {
                    inlineScope = itemValueRange;
                    ranges.push(itemValueRange);
                }
            }
            const lineRange = { from: currentLine.start, to: currentLine.end };
            if (rangeContains(lineRange, range)) {
                if (!inlineScope)
                    inlineScope = lineRange;
                ranges.push(lineRange);
            }
        }
        if (property.valueRange && rangeContains(property.valueRange, range)) {
            if (!inlineScope)
                inlineScope = property.valueRange;
            ranges.push(property.valueRange);
        }
        if (lineIndex === property.startLine && currentLine && property.endLine > property.startLine) {
            const startLineRange = { from: currentLine.start, to: currentLine.end };
            if (rangeContains(startLineRange, range)) {
                if (!inlineScope)
                    inlineScope = startLineRange;
                ranges.push(startLineRange);
            }
        }
        if (!inlineScope && currentLine && rangeContains({ from: currentLine.start, to: currentLine.end }, range)) {
            inlineScope = { from: currentLine.start, to: currentLine.end };
        }
        ranges.push(property.range);
    }
    else if (currentLine && lineIndex > 0 && lineIndex < frontmatter.endLine) {
        const lineRange = { from: currentLine.start, to: currentLine.end };
        if (rangeContains(lineRange, range)) {
            inlineScope = lineRange;
            ranges.push(lineRange);
        }
    }
    else if (currentLine) {
        const lineRange = { from: currentLine.start, to: currentLine.end };
        if (rangeContains(lineRange, range)) {
            inlineScope = lineRange;
            ranges.push(lineRange);
        }
    }
    if (frontmatter.contentRange && rangeContains(frontmatter.contentRange, range)) {
        ranges.push(frontmatter.contentRange);
    }
    ranges.push(frontmatter.range);
    return { inlineScope, ranges };
}
function createDocumentContext(text) {
    const lines = getLines(text);
    const fences = parseFenceContexts(lines, text.length);
    const frontmatter = parseFrontmatter(lines, text.length);
    return { text, lines, fences, frontmatter, lineGraphemes: new Map() };
}
function getDocumentBodyRange(text) {
    if (!text.startsWith("---"))
        return null;
    const firstNewline = text.indexOf("\n");
    if (firstNewline === -1)
        return null;
    if (!FRONTMATTER_OPEN.test(text.slice(0, firstNewline)))
        return null;
    let start = firstNewline + 1;
    while (start <= text.length) {
        const end = text.indexOf("\n", start);
        const actualEnd = end === -1 ? text.length : end;
        if (FRONTMATTER_CLOSE.test(text.slice(start, actualEnd))) {
            return end !== -1 ? { from: end + 1, to: text.length } : null;
        }
        if (end === -1)
            break;
        start = end + 1;
    }
    return null;
}

const PUNCTUATION = /[\p{P}\p{S}]/u;
const WORD_START = /^[\p{L}\p{M}\p{N}_]/u;
const EMOJI_MARK = /[\uFE0F\u20E3]/u;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const UPPERCASE_LETTER = /^\p{Lu}/u;
const LOWERCASE_LETTER = /^\p{Ll}/u;
const DIGIT_CHAR = /^\p{N}/u;
const wordSegmenter = (() => {
    const intlWithSegmenter = Intl;
    return typeof intlWithSegmenter.Segmenter === "function"
        ? new intlWithSegmenter.Segmenter(undefined, { granularity: "word" })
        : null;
})();
let cachedGraphemeSegmenter = null;
function getGraphemeSegmenter() {
    const intlWithSegmenter = Intl;
    if (typeof intlWithSegmenter.Segmenter !== "function")
        return null;
    if (!cachedGraphemeSegmenter) {
        cachedGraphemeSegmenter = new intlWithSegmenter.Segmenter(undefined, { granularity: "grapheme" });
    }
    return cachedGraphemeSegmenter;
}
function isHighSurrogate(code) {
    return code >= 0xd800 && code <= 0xdbff;
}
function isLowSurrogate(code) {
    return code >= 0xdc00 && code <= 0xdfff;
}
function getCodePointAt(text, offset) {
    if (offset < 0 || offset >= text.length)
        return "";
    const code = text.charCodeAt(offset);
    if (isHighSurrogate(code) && offset + 1 < text.length && isLowSurrogate(text.charCodeAt(offset + 1))) {
        return text.slice(offset, offset + 2);
    }
    return text[offset];
}
function getCodePointBefore(text, offset) {
    if (offset <= 0 || offset > text.length)
        return "";
    const code = text.charCodeAt(offset - 1);
    if (isLowSurrogate(code) && offset >= 2 && isHighSurrogate(text.charCodeAt(offset - 2))) {
        return text.slice(offset - 2, offset);
    }
    return text[offset - 1];
}
function segmentGraphemesInSlice(text, sliceStart, sliceEnd) {
    const segments = [];
    if (sliceStart >= sliceEnd)
        return segments;
    const graphemeSegmenter = getGraphemeSegmenter();
    if (graphemeSegmenter) {
        const slice = text.slice(sliceStart, sliceEnd);
        for (const item of graphemeSegmenter.segment(slice)) {
            const from = sliceStart + item.index;
            segments.push({
                from,
                to: from + item.segment.length,
                segment: item.segment
            });
        }
        return segments;
    }
    // Fallback when Intl.Segmenter is unavailable: preserves UTF-16 surrogate pairs
    // (single code points); full multi-code-point cluster preservation (ZWJ / flags / VS16)
    // relies on Intl.Segmenter.
    let index = sliceStart;
    while (index < sliceEnd) {
        const codePoint = text.codePointAt(index);
        const length = codePoint !== undefined && codePoint > 0xffff && index + 2 <= sliceEnd ? 2 : 1;
        segments.push({
            from: index,
            to: index + length,
            segment: text.slice(index, index + length)
        });
        index += length;
    }
    return segments;
}
const LONG_LINE_GRAPHEME_THRESHOLD = 4096;
const GRAPHEME_WINDOW_INITIAL_RADIUS = 512;
const windowedGraphemeCache = new WeakMap();
function isSafeGraphemeBoundaryCodeUnit(code) {
    // Printable ASCII (0x20..0x7E) and CJK Unified Ideographs (0x4E00..0x9FFF) have UAX #29
    // GCB=Other, Extended_Pictographic=No, InCB=None; Tab (0x09) has GCB=Control (GB4/GB5).
    // Two adjacent code units from this set unconditionally form a grapheme cluster boundary
    // and reset all stateful UAX #29 lookback automata (RI parity, ZWJ, Hangul, Indic).
    return (code >= 0x20 && code <= 0x7e) || code === 0x09 || (code >= 0x4e00 && code <= 0x9fff);
}
function findSafeSplitLeft(text, lineStartOffset, target) {
    let pos = Math.max(lineStartOffset, target);
    while (pos > lineStartOffset) {
        if (isSafeGraphemeBoundaryCodeUnit(text.charCodeAt(pos - 1)) &&
            isSafeGraphemeBoundaryCodeUnit(text.charCodeAt(pos))) {
            return pos;
        }
        pos -= 1;
    }
    return lineStartOffset;
}
function findSafeSplitRight(text, lineStartOffset, lineEndOffset, target) {
    let pos = Math.max(lineStartOffset + 1, Math.min(lineEndOffset, target));
    while (pos < lineEndOffset) {
        if (isSafeGraphemeBoundaryCodeUnit(text.charCodeAt(pos - 1)) &&
            isSafeGraphemeBoundaryCodeUnit(text.charCodeAt(pos))) {
            return pos;
        }
        pos += 1;
    }
    return lineEndOffset;
}
function getWindowCacheFor(cache) {
    if (!cache)
        return undefined;
    let winMap = windowedGraphemeCache.get(cache);
    if (!winMap) {
        winMap = new Map();
        windowedGraphemeCache.set(cache, winMap);
    }
    return winMap;
}
function getGraphemeWindow(text, offset, cache, focusFrom, focusTo) {
    if (text.length === 0)
        return null;
    const safeOffset = clamp(offset, 0, text.length - 1);
    const start = lineStart(text, safeOffset);
    const end = Math.min(text.length, lineEnd(text, safeOffset) + 1);
    const cachedFull = cache?.get(start);
    if (cachedFull) {
        return {
            lineStart: start,
            lineEnd: end,
            winStart: start,
            winEnd: end,
            graphemes: cachedFull
        };
    }
    if (end - start <= LONG_LINE_GRAPHEME_THRESHOLD) {
        const graphemes = segmentGraphemesInSlice(text, start, end);
        cache?.set(start, graphemes);
        return {
            lineStart: start,
            lineEnd: end,
            winStart: start,
            winEnd: end,
            graphemes
        };
    }
    const needFrom = clamp(focusFrom ?? safeOffset, start, end - 1);
    const needTo = clamp(focusTo ?? safeOffset + 1, needFrom + 1, end);
    const winMap = getWindowCacheFor(cache);
    const cachedWin = winMap?.get(start);
    if (cachedWin && cachedWin.winStart <= needFrom && cachedWin.winEnd >= needTo) {
        return cachedWin;
    }
    const winStart = findSafeSplitLeft(text, start, needFrom - GRAPHEME_WINDOW_INITIAL_RADIUS);
    const winEnd = findSafeSplitRight(text, start, end, needTo + GRAPHEME_WINDOW_INITIAL_RADIUS);
    const graphemes = segmentGraphemesInSlice(text, winStart, winEnd);
    const win = {
        lineStart: start,
        lineEnd: end,
        winStart,
        winEnd,
        graphemes
    };
    if (winStart === start && winEnd === end) {
        cache?.set(start, graphemes);
        winMap?.delete(start);
    }
    else {
        winMap?.set(start, win);
    }
    return win;
}
function expandWindowLeft(text, win, cache, step) {
    if (win.winStart <= win.lineStart)
        return 0;
    const newWinStart = findSafeSplitLeft(text, win.lineStart, win.winStart - step);
    if (newWinStart >= win.winStart)
        return 0;
    const prefix = segmentGraphemesInSlice(text, newWinStart, win.winStart);
    win.graphemes = prefix.concat(win.graphemes);
    win.winStart = newWinStart;
    if (win.winStart === win.lineStart && win.winEnd === win.lineEnd) {
        cache?.set(win.lineStart, win.graphemes);
        getWindowCacheFor(cache)?.delete(win.lineStart);
    }
    return prefix.length;
}
function expandWindowRight(text, win, cache, step) {
    if (win.winEnd >= win.lineEnd)
        return 0;
    const newWinEnd = findSafeSplitRight(text, win.lineStart, win.lineEnd, win.winEnd + step);
    if (newWinEnd <= win.winEnd)
        return 0;
    const suffix = segmentGraphemesInSlice(text, win.winEnd, newWinEnd);
    for (let i = 0; i < suffix.length; i += 1) {
        win.graphemes.push(suffix[i]);
    }
    win.winEnd = newWinEnd;
    if (win.winStart === win.lineStart && win.winEnd === win.lineEnd) {
        cache?.set(win.lineStart, win.graphemes);
        getWindowCacheFor(cache)?.delete(win.lineStart);
    }
    return suffix.length;
}
function findGraphemeIndex(graphemes, offset) {
    let low = 0;
    let high = graphemes.length - 1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        const item = graphemes[mid];
        if (offset < item.from) {
            high = mid - 1;
        }
        else if (offset >= item.to) {
            low = mid + 1;
        }
        else {
            return mid;
        }
    }
    return -1;
}
function isPunctuationOrSymbol(character) {
    return PUNCTUATION.test(character) || EMOJI_MARK.test(character);
}
function isWord(character) {
    return WORD_START.test(character) && !EMOJI_MARK.test(character);
}
function isAllowedBoundaryCharacter(character, rules) {
    if (isPunctuationOrSymbol(character))
        return rules.punctuation;
    if (isInlineWhitespace(character))
        return rules.whitespace;
    return false;
}
function classifySubwordGrapheme(segment) {
    if (segment === "_")
        return "underscore";
    if (UPPERCASE_LETTER.test(segment))
        return "upper";
    if (LOWERCASE_LETTER.test(segment))
        return "lower";
    if (DIGIT_CHAR.test(segment))
        return "digit";
    if (CJK.test(segment))
        return "cjk";
    return "other";
}
function isSubwordBoundary(kinds, index) {
    if (index <= 0 || index >= kinds.length)
        return false;
    const prev = kinds[index - 1];
    const curr = kinds[index];
    const next = index + 1 < kinds.length ? kinds[index + 1] : null;
    if (curr === "underscore")
        return prev !== "underscore";
    if (prev === "underscore")
        return true;
    if (curr === "digit")
        return prev !== "digit";
    if (prev === "digit")
        return true;
    if (curr === "cjk")
        return prev !== "cjk";
    if (prev === "cjk")
        return true;
    if (curr === "upper") {
        if (prev === "lower" || prev === "other")
            return true;
        if (prev === "upper" && next === "lower")
            return true;
    }
    return false;
}
function findSubwordRangeInGraphemes(graphemes, fromIndex, toIndex, cursorIndex) {
    const count = toIndex - fromIndex + 1;
    if (count <= 1)
        return null;
    const kinds = new Array(count);
    for (let i = 0; i < count; i += 1) {
        kinds[i] = classifySubwordGrapheme(graphemes[fromIndex + i].segment);
    }
    const relCursor = cursorIndex - fromIndex;
    let segStart = relCursor;
    while (segStart > 0 && !isSubwordBoundary(kinds, segStart)) {
        segStart -= 1;
    }
    let segEnd = relCursor;
    while (segEnd + 1 < count && !isSubwordBoundary(kinds, segEnd + 1)) {
        segEnd += 1;
    }
    if (segStart === 0 && segEnd === count - 1)
        return null;
    return {
        from: graphemes[fromIndex + segStart].from,
        to: graphemes[fromIndex + segEnd].to
    };
}
function expandWord(text, offset, lineGraphemes, subword = false) {
    if (text.length === 0 || offset < 0)
        return null;
    const clampedOffset = offset >= text.length ? text.length - 1 : offset;
    const win = getGraphemeWindow(text, clampedOffset, lineGraphemes);
    if (!win)
        return null;
    let index = findGraphemeIndex(win.graphemes, clampedOffset);
    if (index === -1)
        return null;
    if (!isWord(win.graphemes[index].segment) &&
        (clampedOffset === win.graphemes[index].from || win.graphemes[index].segment === "\r\n")) {
        if (index === 0 && win.winStart > win.lineStart) {
            index += expandWindowLeft(text, win, lineGraphemes, GRAPHEME_WINDOW_INITIAL_RADIUS);
        }
        if (index > 0 && isWord(win.graphemes[index - 1].segment)) {
            index -= 1;
        }
    }
    const current = win.graphemes[index];
    if (isWord(current.segment)) {
        let fromIndex = index;
        let toIndex = index;
        let leftStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
        while (true) {
            while (fromIndex > 0 && isWord(win.graphemes[fromIndex - 1].segment)) {
                fromIndex -= 1;
            }
            if (fromIndex === 0 && win.winStart > win.lineStart) {
                const added = expandWindowLeft(text, win, lineGraphemes, leftStep);
                fromIndex += added;
                toIndex += added;
                leftStep *= 2;
                if (added > 0)
                    continue;
            }
            break;
        }
        let rightStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
        while (true) {
            while (toIndex + 1 < win.graphemes.length && isWord(win.graphemes[toIndex + 1].segment)) {
                toIndex += 1;
            }
            if (toIndex + 1 === win.graphemes.length && win.winEnd < win.lineEnd) {
                const added = expandWindowRight(text, win, lineGraphemes, rightStep);
                rightStep *= 2;
                if (added > 0)
                    continue;
            }
            break;
        }
        const from = win.graphemes[fromIndex].from;
        const to = win.graphemes[toIndex].to;
        if (subword) {
            const subRange = findSubwordRangeInGraphemes(win.graphemes, fromIndex, toIndex, index);
            if (subRange) {
                const subRun = text.slice(subRange.from, subRange.to);
                if (wordSegmenter && CJK.test(subRun)) {
                    const relativeOffset = current.from - subRange.from;
                    for (const segment of wordSegmenter.segment(subRun)) {
                        const segStart = segment.index;
                        const segEnd = segStart + segment.segment.length;
                        if (relativeOffset >= segStart && relativeOffset < segEnd) {
                            if (segEnd - segStart < subRun.length) {
                                return { from: subRange.from + segStart, to: subRange.from + segEnd };
                            }
                            break;
                        }
                    }
                }
                return subRange;
            }
        }
        const run = text.slice(from, to);
        if (wordSegmenter && CJK.test(run)) {
            const relativeOffset = current.from - from;
            for (const segment of wordSegmenter.segment(run)) {
                const segStart = segment.index;
                const segEnd = segStart + segment.segment.length;
                if (relativeOffset >= segStart && relativeOffset < segEnd) {
                    if (segEnd - segStart < run.length) {
                        return { from: from + segStart, to: from + segEnd };
                    }
                    break;
                }
            }
        }
        return { from, to };
    }
    return { from: current.from, to: current.to };
}
function expandRunByGrapheme(text, range, predicate, lineGraphemes) {
    const candidate = normalizeRange(range, text.length);
    if (candidate.from >= candidate.to)
        return null;
    const lineEndOffset = lineEnd(text, candidate.from);
    if (candidate.to > lineEndOffset)
        return null;
    // For huge selections on ultra-long lines, verify predicate in safe-split chunks so mismatches
    // bail out early without segmenting the entire selection.
    if (candidate.to - candidate.from > LONG_LINE_GRAPHEME_THRESHOLD) {
        const start = lineStart(text, candidate.from);
        const end = Math.min(text.length, lineEndOffset + 1);
        let chunkStart = findSafeSplitLeft(text, start, candidate.from);
        while (chunkStart < candidate.to) {
            const chunkEnd = findSafeSplitRight(text, start, end, Math.min(end, chunkStart + LONG_LINE_GRAPHEME_THRESHOLD));
            const chunkGraphemes = segmentGraphemesInSlice(text, chunkStart, chunkEnd);
            for (let i = 0; i < chunkGraphemes.length; i += 1) {
                const g = chunkGraphemes[i];
                if (g.to <= candidate.from)
                    continue;
                if (g.from >= candidate.to)
                    break;
                if (!predicate(g.segment))
                    return null;
            }
            if (chunkEnd <= chunkStart)
                break;
            chunkStart = chunkEnd;
        }
        const leftWin = getGraphemeWindow(text, candidate.from, lineGraphemes, candidate.from, candidate.from + 1);
        if (!leftWin)
            return null;
        let fromIndex = findGraphemeIndex(leftWin.graphemes, candidate.from);
        if (fromIndex === -1)
            return null;
        let leftStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
        while (true) {
            while (fromIndex > 0 && predicate(leftWin.graphemes[fromIndex - 1].segment)) {
                fromIndex -= 1;
            }
            if (fromIndex === 0 && leftWin.winStart > leftWin.lineStart) {
                const added = expandWindowLeft(text, leftWin, lineGraphemes, leftStep);
                fromIndex += added;
                leftStep *= 2;
                if (added > 0)
                    continue;
            }
            break;
        }
        const from = leftWin.graphemes[fromIndex].from;
        // Resolve rightWin and toIndex AFTER leftWin expansion so window aliasing (leftWin === rightWin)
        // cannot leave toIndex stale when expandWindowLeft prepends graphemes.
        const canReuseLeft = candidate.to - 1 >= leftWin.winStart && candidate.to - 1 < leftWin.winEnd;
        const rightWin = canReuseLeft
            ? leftWin
            : getGraphemeWindow(text, candidate.to - 1, lineGraphemes, candidate.to - 1, candidate.to);
        if (!rightWin)
            return null;
        let toIndex = findGraphemeIndex(rightWin.graphemes, candidate.to - 1);
        if (toIndex === -1)
            return null;
        let rightStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
        while (true) {
            while (toIndex + 1 < rightWin.graphemes.length && predicate(rightWin.graphemes[toIndex + 1].segment)) {
                toIndex += 1;
            }
            if (toIndex + 1 === rightWin.graphemes.length && rightWin.winEnd < rightWin.lineEnd) {
                const added = expandWindowRight(text, rightWin, lineGraphemes, rightStep);
                rightStep *= 2;
                if (added > 0)
                    continue;
            }
            break;
        }
        const to = rightWin.graphemes[toIndex].to;
        return from === candidate.from && to === candidate.to ? null : { from, to };
    }
    const win = getGraphemeWindow(text, candidate.from, lineGraphemes, candidate.from, candidate.to);
    if (!win)
        return null;
    const startIndex = findGraphemeIndex(win.graphemes, candidate.from);
    const endIndex = findGraphemeIndex(win.graphemes, candidate.to - 1);
    if (startIndex === -1 || endIndex === -1)
        return null;
    for (let index = startIndex; index <= endIndex; index += 1) {
        if (!predicate(win.graphemes[index].segment))
            return null;
    }
    let fromIndex = startIndex;
    let toIndex = endIndex;
    let leftStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
    while (true) {
        while (fromIndex > 0 && predicate(win.graphemes[fromIndex - 1].segment)) {
            fromIndex -= 1;
        }
        if (fromIndex === 0 && win.winStart > win.lineStart) {
            const added = expandWindowLeft(text, win, lineGraphemes, leftStep);
            fromIndex += added;
            toIndex += added;
            leftStep *= 2;
            if (added > 0)
                continue;
        }
        break;
    }
    let rightStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
    while (true) {
        while (toIndex + 1 < win.graphemes.length && predicate(win.graphemes[toIndex + 1].segment)) {
            toIndex += 1;
        }
        if (toIndex + 1 === win.graphemes.length && win.winEnd < win.lineEnd) {
            const added = expandWindowRight(text, win, lineGraphemes, rightStep);
            rightStep *= 2;
            if (added > 0)
                continue;
        }
        break;
    }
    const from = win.graphemes[fromIndex].from;
    const to = win.graphemes[toIndex].to;
    return from === candidate.from && to === candidate.to ? null : { from, to };
}
function expandEdgesByGrapheme(text, candidate, predicate, lineGraphemes) {
    let from = candidate.from;
    let to = candidate.to;
    const startsWithLineBreak = from < to && (text[from] === "\n" || (text[from] === "\r" && text[from + 1] === "\n"));
    const endsWithLineBreak = to > from && text[to - 1] === "\n";
    const leftWin = startsWithLineBreak
        ? null
        : getGraphemeWindow(text, candidate.from, lineGraphemes, candidate.from, candidate.from + 1);
    if (from > 0 && leftWin && leftWin.graphemes.length > 0) {
        let leftIndex = findGraphemeIndex(leftWin.graphemes, from);
        if (leftIndex !== -1) {
            if (leftWin.graphemes[leftIndex].from < from && predicate(leftWin.graphemes[leftIndex].segment)) {
                from = leftWin.graphemes[leftIndex].from;
            }
            if (leftWin.graphemes[leftIndex].from === from) {
                let leftStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
                while (true) {
                    while (leftIndex > 0 && predicate(leftWin.graphemes[leftIndex - 1].segment)) {
                        leftIndex -= 1;
                        from = leftWin.graphemes[leftIndex].from;
                    }
                    if (leftIndex === 0 && leftWin.winStart > leftWin.lineStart) {
                        const added = expandWindowLeft(text, leftWin, lineGraphemes, leftStep);
                        leftIndex += added;
                        leftStep *= 2;
                        if (added > 0)
                            continue;
                    }
                    break;
                }
            }
        }
    }
    if (to < text.length && !endsWithLineBreak) {
        const canReuseLeft = leftWin !== null && to >= leftWin.winStart && to < leftWin.winEnd;
        const rightWin = canReuseLeft
            ? leftWin
            : getGraphemeWindow(text, to, lineGraphemes, to, to + 1);
        if (rightWin && rightWin.graphemes.length > 0) {
            let rightIndex = findGraphemeIndex(rightWin.graphemes, to);
            if (rightIndex !== -1) {
                let rightStep = GRAPHEME_WINDOW_INITIAL_RADIUS;
                while (true) {
                    while (rightIndex < rightWin.graphemes.length &&
                        predicate(rightWin.graphemes[rightIndex].segment)) {
                        to = rightWin.graphemes[rightIndex].to;
                        rightIndex += 1;
                    }
                    if (rightIndex === rightWin.graphemes.length && rightWin.winEnd < rightWin.lineEnd) {
                        const added = expandWindowRight(text, rightWin, lineGraphemes, rightStep);
                        rightStep *= 2;
                        if (added > 0)
                            continue;
                    }
                    break;
                }
            }
        }
    }
    return { from, to };
}
function expandWordRun(text, range, lineGraphemes) {
    return expandRunByGrapheme(text, range, isWord, lineGraphemes);
}
function expandBoundaryRun(text, range, rules, lineGraphemes) {
    return expandRunByGrapheme(text, range, (grapheme) => isAllowedBoundaryCharacter(grapheme, rules), lineGraphemes);
}
function expandAdjacentBoundaries(text, range, rules, lineGraphemes) {
    const candidate = normalizeRange(range, text.length);
    if (candidate.from >= candidate.to)
        return null;
    const expanded = expandEdgesByGrapheme(text, candidate, (grapheme) => isAllowedBoundaryCharacter(grapheme, rules), lineGraphemes);
    return expanded.from === candidate.from && expanded.to === candidate.to ? null : expanded;
}
function expandToken(text, range, rules, lineGraphemes) {
    const candidate = trimOuterWhitespace(text, range);
    if (candidate.from >= candidate.to)
        return null;
    return expandEdgesByGrapheme(text, candidate, (grapheme) => !isWhitespace(grapheme) && (rules.punctuation || !isPunctuationOrSymbol(grapheme)), lineGraphemes);
}

const ATX_HEADING_LINE = /^\s{0,3}(#{1,6})(?:\s+|$)/u;
function headingLevelAt(context, index) {
    if (index < 0 || index >= context.lines.length)
        return null;
    if (isLineInsideFence(context.fences, index))
        return null;
    if (isLineInsideFrontmatter(context.frontmatter, index))
        return null;
    const match = context.lines[index].text.match(ATX_HEADING_LINE);
    return match ? match[1].length : null;
}
function getTrimmedSectionEndOffset(lines, startLine, endLine) {
    let lastNonBlank = endLine;
    while (lastNonBlank > startLine && isBlankLine(lines[lastNonBlank].text)) {
        lastNonBlank -= 1;
    }
    return lines[lastNonBlank].end;
}
function parseDocumentHeadings(context) {
    const { lines, fences, frontmatter } = context;
    const headings = [];
    const stack = [];
    const lastLineIndex = Math.max(0, lines.length - 1);
    const lastLineEnd = lines.length > 0 ? lines[lastLineIndex].end : 0;
    let fenceCursor = 0;
    for (let index = 0; index < lines.length; index += 1) {
        if (isLineInsideFrontmatter(frontmatter, index))
            continue;
        while (fenceCursor < fences.length && fences[fenceCursor].endLine < index) {
            fenceCursor += 1;
        }
        if (fenceCursor < fences.length && index >= fences[fenceCursor].startLine)
            continue;
        const line = lines[index];
        const match = line.text.match(ATX_HEADING_LINE);
        if (!match)
            continue;
        const level = match[1].length;
        const prevLineIndex = Math.max(0, index - 1);
        const prevLineEnd = index > 0 ? lines[prevLineIndex].end : line.start;
        while (stack.length > 0 && headings[stack[stack.length - 1]].level >= level) {
            const closedIndex = stack.pop();
            const closedHeading = headings[closedIndex];
            closedHeading.range = {
                from: closedHeading.range.from,
                to: prevLineEnd
            };
            closedHeading.trimmedRange = {
                from: closedHeading.range.from,
                to: getTrimmedSectionEndOffset(lines, closedHeading.line, prevLineIndex)
            };
        }
        const parentIndex = stack.length > 0 ? stack[stack.length - 1] : -1;
        const headingIndex = headings.length;
        headings.push({
            line: index,
            level,
            range: { from: line.start, to: lastLineEnd },
            trimmedRange: {
                from: line.start,
                to: lines.length > 0 ? getTrimmedSectionEndOffset(lines, index, lastLineIndex) : 0
            },
            parentIndex
        });
        stack.push(headingIndex);
    }
    return headings;
}
function getDocumentHeadings(context) {
    if (!context.headings) {
        context.headings = parseDocumentHeadings(context);
    }
    return context.headings;
}
function findHeadingIndexAtOrBefore(headings, lineIndex) {
    let low = 0;
    let high = headings.length - 1;
    let result = -1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        if (headings[mid].line <= lineIndex) {
            result = mid;
            low = mid + 1;
        }
        else {
            high = mid - 1;
        }
    }
    return result;
}

const LIST_MARKER = /^([ \t]*)(?:([-+*])|\d+([.)]))[ \t]+(?:\[[^\[\]\r\n]\][ \t]+)?/u;
const THEMATIC_BREAK_LINE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})\r?$/u;
const TAB_STOP = 4;
function getVisualIndentWidth(whitespace) {
    let column = 0;
    for (let index = 0; index < whitespace.length; index += 1) {
        if (whitespace[index] === "\t") {
            column += TAB_STOP - (column % TAB_STOP);
        }
        else {
            column += 1;
        }
    }
    return column;
}
function getListInfo(lineText) {
    const normalized = lineText.endsWith("\r") ? lineText.slice(0, -1) : lineText;
    if (THEMATIC_BREAK_LINE.test(normalized))
        return null;
    const match = normalized.match(LIST_MARKER);
    if (!match)
        return null;
    return {
        indentWidth: getVisualIndentWidth(match[1]),
        markerStart: match[1].length,
        contentStart: match[0].length,
        markerType: match[2] ?? match[3] ?? ""
    };
}
function parseListStructure(context) {
    const { lines, fences, frontmatter } = context;
    const items = [];
    const blocks = [];
    const lineToItemIndex = new Array(lines.length).fill(null);
    const stack = [];
    const extendAncestors = (lineIndex) => {
        for (let stackIndex = 0; stackIndex < stack.length; stackIndex += 1) {
            const frame = stack[stackIndex];
            blocks[frame.blockIndex].endLine = lineIndex;
        }
    };
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        const rawText = lines[lineIndex].text;
        const lineText = rawText.endsWith("\r") ? rawText.slice(0, -1) : rawText;
        if (isLineInsideFence(fences, lineIndex) ||
            isLineInsideFrontmatter(frontmatter, lineIndex) ||
            headingLevelAt(context, lineIndex) !== null ||
            THEMATIC_BREAK_LINE.test(lineText)) {
            stack.length = 0;
            continue;
        }
        if (isBlankLine(lineText)) {
            continue;
        }
        const marker = getListInfo(lineText);
        if (marker) {
            while (stack.length > 0 && blocks[stack[stack.length - 1].blockIndex].indentWidth > marker.indentWidth) {
                stack.pop();
            }
            let blockIndex;
            let parentItemIndex;
            if (stack.length > 0 &&
                blocks[stack[stack.length - 1].blockIndex].indentWidth === marker.indentWidth) {
                const topFrame = stack[stack.length - 1];
                const topBlock = blocks[topFrame.blockIndex];
                parentItemIndex = topBlock.parentItemIndex;
                stack.pop();
                if (topBlock.markerType === marker.markerType) {
                    blockIndex = topFrame.blockIndex;
                }
                else {
                    blockIndex = blocks.length;
                    blocks.push({
                        index: blockIndex,
                        indentWidth: marker.indentWidth,
                        markerType: marker.markerType,
                        startLine: lineIndex,
                        endLine: lineIndex,
                        parentItemIndex
                    });
                }
            }
            else {
                parentItemIndex = stack.length > 0 ? stack[stack.length - 1].itemIndex : null;
                if (parentItemIndex !== null) {
                    items[parentItemIndex].hasChildList = true;
                }
                blockIndex = blocks.length;
                blocks.push({
                    index: blockIndex,
                    indentWidth: marker.indentWidth,
                    markerType: marker.markerType,
                    startLine: lineIndex,
                    endLine: lineIndex,
                    parentItemIndex
                });
            }
            const itemIndex = items.length;
            items.push({
                index: itemIndex,
                startLine: lineIndex,
                ownEndLine: lineIndex,
                lastOwnLine: lineIndex,
                hasChildList: false,
                indentWidth: marker.indentWidth,
                markerStart: marker.markerStart,
                contentStart: marker.contentStart,
                blockIndex,
                parentItemIndex
            });
            stack.push({ blockIndex, itemIndex });
            extendAncestors(lineIndex);
            lineToItemIndex[lineIndex] = itemIndex;
            continue;
        }
        const leadingMatch = lineText.match(/^[ \t]*/u);
        const lineIndentWidth = getVisualIndentWidth(leadingMatch ? leadingMatch[0] : "");
        while (stack.length > 0 && items[stack[stack.length - 1].itemIndex].indentWidth >= lineIndentWidth) {
            stack.pop();
        }
        if (stack.length > 0) {
            const ownerItem = items[stack[stack.length - 1].itemIndex];
            ownerItem.lastOwnLine = lineIndex;
            if (!ownerItem.hasChildList) {
                ownerItem.ownEndLine = lineIndex;
            }
            extendAncestors(lineIndex);
            lineToItemIndex[lineIndex] = ownerItem.index;
        }
    }
    return { items, blocks, lineToItemIndex };
}
function getDocumentListStructure(context) {
    if (!context.listStructure) {
        context.listStructure = parseListStructure(context);
    }
    return context.listStructure;
}
function getItemEndLineIndex(text, item, range, lines) {
    const endOffset = range.to > range.from ? range.to - 1 : range.from;
    const endLineIndex = lineNumberAt(text, clamp(endOffset, 0, text.length), lines);
    return endLineIndex <= item.ownEndLine ? item.ownEndLine : item.lastOwnLine;
}
function getListExpansionRanges(context, structure, range, rules) {
    const { text, lines } = context;
    const lineIndex = lineNumberAt(text, clamp(range.from, 0, text.length), lines);
    const itemIndex = structure.lineToItemIndex[lineIndex];
    if (itemIndex === null || itemIndex === undefined)
        return [];
    const item = structure.items[itemIndex];
    const startLine = lines[item.startLine];
    const currentLine = lines[lineIndex];
    if (!startLine || !currentLine)
        return [];
    const itemEndLineIndex = getItemEndLineIndex(text, item, range, lines);
    const itemEndLine = lines[itemEndLineIndex];
    const ranges = [];
    const contentStart = startLine.start + item.contentStart;
    const hasFirstLineContent = contentStart < getLineContentEnd(startLine);
    if (lineIndex === item.startLine) {
        if (hasFirstLineContent) {
            ranges.push({ from: contentStart, to: startLine.end });
        }
    }
    else if (rules.line) {
        ranges.push({ from: currentLine.start, to: currentLine.end });
    }
    if (hasFirstLineContent && itemEndLineIndex > item.startLine) {
        ranges.push({ from: contentStart, to: itemEndLine.end });
    }
    const itemStart = startLine.start + item.markerStart;
    ranges.push({ from: itemStart, to: itemEndLine.end });
    let blockIndex = item.blockIndex;
    while (blockIndex !== null) {
        const block = structure.blocks[blockIndex];
        ranges.push({ from: lines[block.startLine].start, to: lines[block.endLine].end });
        blockIndex = block.parentItemIndex !== null ? structure.items[block.parentItemIndex].blockIndex : null;
    }
    return ranges;
}
function getContainingListRangesForNonItemLine(context, structure, range) {
    const { lines } = context;
    const ranges = [];
    for (const item of structure.items) {
        const itemRange = {
            from: lines[item.startLine].start + item.markerStart,
            to: lines[item.lastOwnLine].end
        };
        if (rangeContains(itemRange, range)) {
            ranges.push(itemRange);
        }
    }
    for (const block of structure.blocks) {
        const blockRange = {
            from: lines[block.startLine].start,
            to: lines[block.endLine].end
        };
        if (rangeContains(blockRange, range)) {
            ranges.push(blockRange);
        }
    }
    return sortRangesInnermostFirst(ranges);
}

const BLOCKQUOTE_PREFIX$1 = /^ {0,3}>[ \t]?/u;
const CALLOUT_HEADER = /^\[!([^\s\]\r\n]+)\]([+-])?(?:[ \t]+.*)?$/u;
function parseBlockquoteLinePrefix(lineText) {
    const normalized = lineText.endsWith("\r") ? lineText.slice(0, -1) : lineText;
    let quoteDepth = 0;
    let prefixLength = 0;
    let rest = normalized;
    while (true) {
        const match = rest.match(BLOCKQUOTE_PREFIX$1);
        if (!match)
            break;
        quoteDepth += 1;
        prefixLength += match[0].length;
        rest = rest.slice(match[0].length);
    }
    return { quoteDepth, prefixLength, innerText: rest };
}
function parseBlockquoteStructure(context) {
    const { lines, fences, frontmatter } = context;
    const blocks = [];
    const lineInfos = new Array(lines.length).fill(null);
    const stack = [];
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
        if (isLineInsideFence(fences, lineIndex) || isLineInsideFrontmatter(frontmatter, lineIndex)) {
            stack.length = 0;
            continue;
        }
        const { quoteDepth, prefixLength, innerText } = parseBlockquoteLinePrefix(lines[lineIndex].text);
        if (quoteDepth === 0) {
            stack.length = 0;
            continue;
        }
        // Pop any deeper blockquote blocks that ended
        while (stack.length > 0 && blocks[stack[stack.length - 1]].depth > quoteDepth) {
            stack.pop();
        }
        // Open new blockquote blocks for each increased depth level
        let currentDepth = stack.length > 0 ? blocks[stack[stack.length - 1]].depth : 0;
        while (currentDepth < quoteDepth) {
            currentDepth += 1;
            const parentBlockIndex = stack.length > 0 ? stack[stack.length - 1] : null;
            const isCallout = currentDepth === quoteDepth && CALLOUT_HEADER.test(innerText.trimEnd());
            const blockIndex = blocks.length;
            blocks.push({
                index: blockIndex,
                depth: currentDepth,
                startLine: lineIndex,
                endLine: lineIndex,
                isCallout,
                parentBlockIndex
            });
            stack.push(blockIndex);
        }
        // Extend all active enclosing blockquote blocks through this line
        for (let i = 0; i < stack.length; i += 1) {
            blocks[stack[i]].endLine = lineIndex;
        }
        lineInfos[lineIndex] = {
            quoteDepth,
            prefixLength,
            blockIndex: stack[stack.length - 1]
        };
    }
    return { blocks, lineInfos };
}
function getDocumentBlockquoteStructure(context) {
    if (!context.blockquoteStructure) {
        context.blockquoteStructure = parseBlockquoteStructure(context);
    }
    return context.blockquoteStructure;
}
function getBlockquoteLineContentScope(context, structure, lineIndex) {
    const lineInfo = structure.lineInfos[lineIndex];
    const line = context.lines[lineIndex];
    if (!lineInfo || !line)
        return null;
    const from = line.start + lineInfo.prefixLength;
    const to = getLineContentEnd(line);
    if (from >= to || isBlankLine(line.text.slice(lineInfo.prefixLength)))
        return null;
    return { from, to };
}
function getBlockquoteParagraphScope(context, structure, lineIndex, isExcludedLine) {
    const lineInfo = structure.lineInfos[lineIndex];
    if (!lineInfo)
        return null;
    const block = structure.blocks[lineInfo.blockIndex];
    if (!block)
        return null;
    const currentContent = getBlockquoteLineContentScope(context, structure, lineIndex);
    if (!currentContent)
        return null;
    if (isExcludedLine?.(lineIndex))
        return null;
    // Keep callout header lines isolated from callout body lines
    if (block.isCallout && lineIndex === block.startLine) {
        return currentContent;
    }
    const minLine = block.isCallout ? block.startLine + 1 : block.startLine;
    const maxLine = block.endLine;
    const canJoin = (idx) => {
        const info = structure.lineInfos[idx];
        if (!info || info.blockIndex !== lineInfo.blockIndex || info.quoteDepth !== lineInfo.quoteDepth) {
            return false;
        }
        if (isExcludedLine?.(idx))
            return false;
        return getBlockquoteLineContentScope(context, structure, idx) !== null;
    };
    let first = lineIndex;
    while (first > minLine && canJoin(first - 1))
        first -= 1;
    let last = lineIndex;
    while (last < maxLine && canJoin(last + 1))
        last += 1;
    const firstInfo = structure.lineInfos[first];
    return {
        from: context.lines[first].start + firstInfo.prefixLength,
        to: getLineContentEnd(context.lines[last])
    };
}
function getBlockquoteBlockRangesForLine(context, structure, lineIndex, range) {
    const lineInfo = structure.lineInfos[lineIndex];
    if (!lineInfo)
        return [];
    const { lines } = context;
    const ranges = [];
    let blockIndex = lineInfo.blockIndex;
    while (blockIndex !== null) {
        const block = structure.blocks[blockIndex];
        if (block.isCallout && block.endLine > block.startLine) {
            const bodyRange = {
                from: lines[block.startLine + 1].start,
                to: lines[block.endLine].end
            };
            if (rangeContains(bodyRange, range)) {
                ranges.push(bodyRange);
            }
        }
        const blockRange = {
            from: lines[block.startLine].start,
            to: lines[block.endLine].end
        };
        if (rangeContains(blockRange, range)) {
            ranges.push(blockRange);
        }
        blockIndex = block.parentBlockIndex;
    }
    return sortRangesInnermostFirst(ranges);
}
function getBlockquoteExpansionRanges(context, structure, range) {
    const { text, lines } = context;
    const lineIndex = lineNumberAt(text, clamp(range.from, 0, text.length), lines);
    const lineInfo = structure.lineInfos[lineIndex];
    const currentLine = lines[lineIndex];
    if (!lineInfo || !currentLine)
        return [];
    const ranges = [];
    const contentScope = getBlockquoteLineContentScope(context, structure, lineIndex);
    if (contentScope && rangeContains(contentScope, range)) {
        ranges.push(contentScope);
    }
    const fullLine = { from: currentLine.start, to: currentLine.end };
    if (rangeContains(fullLine, range)) {
        ranges.push(fullLine);
    }
    ranges.push(...getBlockquoteBlockRangesForLine(context, structure, lineIndex, range));
    return ranges;
}

function hasUnescapedPipe$1(lineText) {
    for (let i = 0; i < lineText.length; i += 1) {
        if (lineText[i] === "|" && !isEscaped(lineText, i))
            return true;
    }
    return false;
}
function getLeadingIndentWidth$1(lineText) {
    const match = lineText.match(/^[ \t]*/u);
    return getVisualIndentWidth(match ? match[0] : "");
}
function countTableHeaderCells(lineText) {
    const trimmed = lineText.trim();
    if (!trimmed)
        return 0;
    let pipeCount = 0;
    let parts = 1;
    for (let i = 0; i < trimmed.length; i += 1) {
        if (trimmed[i] === "|" && !isEscaped(trimmed, i)) {
            pipeCount += 1;
            parts += 1;
        }
    }
    if (pipeCount === 0)
        return 0;
    if (trimmed.startsWith("|"))
        parts -= 1;
    if (trimmed.endsWith("|") && !isEscaped(trimmed, trimmed.length - 1))
        parts -= 1;
    return Math.max(0, parts);
}
function getTableDelimiterColumns(lineText) {
    const trimmed = lineText.trim();
    if (!trimmed || !trimmed.includes("-") || !trimmed.includes("|"))
        return 0;
    const stripped = trimmed.replace(/^\|/u, "").replace(/\|$/u, "");
    const cells = stripped.split("|");
    if (cells.length === 0)
        return 0;
    for (const cell of cells) {
        if (!/^[ \t]*:?-+:?[ \t]*$/u.test(cell))
            return 0;
    }
    return cells.length;
}
function parseTableRowCells(text, rowFrom, rowContentEnd) {
    const pipes = [];
    for (let pos = rowFrom; pos < rowContentEnd; pos += 1) {
        if (text[pos] === "|" && !isEscaped(text, pos)) {
            pipes.push(pos);
        }
    }
    if (pipes.length === 0)
        return [];
    // Trim outer inline whitespace on row to see if leading/trailing pipes are outer borders
    let firstNonWs = rowFrom;
    while (firstNonWs < rowContentEnd && isInlineWhitespace(text[firstNonWs]))
        firstNonWs += 1;
    let lastNonWs = rowContentEnd - 1;
    while (lastNonWs >= firstNonWs && isInlineWhitespace(text[lastNonWs]))
        lastNonWs -= 1;
    const hasLeadingPipe = pipes[0] === firstNonWs;
    const hasTrailingPipe = pipes[pipes.length - 1] === lastNonWs;
    const boundaries = [];
    if (!hasLeadingPipe) {
        boundaries.push({
            leftPipe: null,
            rightPipe: pipes[0],
            rawFrom: firstNonWs,
            rawTo: pipes[0]
        });
    }
    for (let i = 0; i + 1 < pipes.length; i += 1) {
        boundaries.push({
            leftPipe: pipes[i],
            rightPipe: pipes[i + 1],
            rawFrom: pipes[i] + 1,
            rawTo: pipes[i + 1]
        });
    }
    if (!hasTrailingPipe) {
        const lastPipe = pipes[pipes.length - 1];
        boundaries.push({
            leftPipe: lastPipe,
            rightPipe: null,
            rawFrom: lastPipe + 1,
            rawTo: lastNonWs + 1
        });
    }
    const cells = [];
    for (const b of boundaries) {
        let contentFrom = b.rawFrom;
        let contentTo = b.rawTo;
        while (contentFrom < contentTo && isInlineWhitespace(text[contentFrom]))
            contentFrom += 1;
        while (contentTo > contentFrom && isInlineWhitespace(text[contentTo - 1]))
            contentTo -= 1;
        const contentRange = contentFrom < contentTo ? { from: contentFrom, to: contentTo } : null;
        const withPipesRange = {
            from: b.leftPipe !== null ? b.leftPipe : b.rawFrom,
            to: b.rightPipe !== null ? b.rightPipe + 1 : b.rawTo
        };
        cells.push({ contentRange, withPipesRange });
    }
    return cells;
}
function parseTableStructure(context) {
    const { text, lines, fences, frontmatter } = context;
    const tables = [];
    const lineToRow = new Array(lines.length).fill(null);
    if (!text.includes("|")) {
        return { tables, lineToRow };
    }
    for (let lineIndex = 0; lineIndex + 1 < lines.length; lineIndex += 1) {
        if (isLineInsideFence(fences, lineIndex) ||
            isLineInsideFrontmatter(frontmatter, lineIndex) ||
            isLineInsideFence(fences, lineIndex + 1) ||
            isLineInsideFrontmatter(frontmatter, lineIndex + 1)) {
            continue;
        }
        const headerQuote = parseBlockquoteLinePrefix(lines[lineIndex].text);
        if (isBlankLine(headerQuote.innerText) || getLeadingIndentWidth$1(headerQuote.innerText) > 3) {
            continue;
        }
        if (ATX_HEADING_LINE.test(headerQuote.innerText) ||
            THEMATIC_BREAK_LINE.test(headerQuote.innerText) ||
            getListInfo(headerQuote.innerText) !== null ||
            (headerQuote.quoteDepth > 0 && CALLOUT_HEADER.test(headerQuote.innerText.trimEnd()))) {
            continue;
        }
        const headerCols = countTableHeaderCells(headerQuote.innerText);
        if (headerCols === 0)
            continue;
        const delimQuote = parseBlockquoteLinePrefix(lines[lineIndex + 1].text);
        if (delimQuote.quoteDepth !== headerQuote.quoteDepth ||
            getLeadingIndentWidth$1(delimQuote.innerText) > 3) {
            continue;
        }
        if (getTableDelimiterColumns(delimQuote.innerText) !== headerCols)
            continue;
        const tableIndex = tables.length;
        const startLine = lineIndex;
        let endLine = lineIndex + 1;
        const addRow = (rowLineIndex, prefixLength) => {
            const line = lines[rowLineIndex];
            const rowFrom = line.start + prefixLength;
            const rowContentEnd = getLineContentEnd(line);
            const cells = parseTableRowCells(text, rowFrom, rowContentEnd);
            lineToRow[rowLineIndex] = {
                tableIndex,
                lineIndex: rowLineIndex,
                quoteDepth: headerQuote.quoteDepth,
                prefixLength,
                cells
            };
        };
        addRow(lineIndex, headerQuote.prefixLength);
        addRow(lineIndex + 1, delimQuote.prefixLength);
        let cursor = lineIndex + 2;
        while (cursor < lines.length) {
            if (isLineInsideFence(fences, cursor) || isLineInsideFrontmatter(frontmatter, cursor)) {
                break;
            }
            const rowQuote = parseBlockquoteLinePrefix(lines[cursor].text);
            if (rowQuote.quoteDepth !== headerQuote.quoteDepth ||
                isBlankLine(rowQuote.innerText) ||
                ATX_HEADING_LINE.test(rowQuote.innerText) ||
                THEMATIC_BREAK_LINE.test(rowQuote.innerText) ||
                getListInfo(rowQuote.innerText) !== null ||
                !hasUnescapedPipe$1(rowQuote.innerText)) {
                break;
            }
            addRow(cursor, rowQuote.prefixLength);
            endLine = cursor;
            cursor += 1;
        }
        tables.push({
            index: tableIndex,
            startLine,
            endLine,
            quoteDepth: headerQuote.quoteDepth
        });
        lineIndex = endLine;
    }
    return { tables, lineToRow };
}
function getDocumentTableStructure(context) {
    if (!context.tableStructure) {
        context.tableStructure = parseTableStructure(context);
    }
    return context.tableStructure;
}
function findContainingTableCell(row, range) {
    // Prefer a cell whose trimmed contentRange contains `range`, then fall back to withPipesRange
    for (const cell of row.cells) {
        if (cell.contentRange && rangeContains(cell.contentRange, range)) {
            return cell;
        }
    }
    for (const cell of row.cells) {
        if (rangeContains(cell.withPipesRange, range)) {
            return cell;
        }
    }
    return null;
}
function getTableExpansionRanges(context, structure, range) {
    const { text, lines } = context;
    const lineIndex = lineNumberAt(text, clamp(range.from, 0, text.length), lines);
    const row = structure.lineToRow[lineIndex];
    if (!row)
        return null;
    const table = structure.tables[row.tableIndex];
    const line = lines[lineIndex];
    const cell = findContainingTableCell(row, range);
    const ranges = [];
    if (cell) {
        if (cell.contentRange && rangeContains(cell.contentRange, range)) {
            ranges.push(cell.contentRange);
        }
        if (rangeContains(cell.withPipesRange, range)) {
            ranges.push(cell.withPipesRange);
        }
    }
    const lineContentEnd = getLineContentEnd(line);
    if (row.quoteDepth > 0) {
        const rowContentRange = { from: line.start + row.prefixLength, to: lineContentEnd };
        if (rangeContains(rowContentRange, range)) {
            ranges.push(rowContentRange);
        }
    }
    const singleCellCoversFullRow = cell !== null &&
        cell.withPipesRange.from === line.start &&
        cell.withPipesRange.to === lineContentEnd;
    const fullRowRange = {
        from: line.start,
        to: singleCellCoversFullRow ? lineContentEnd : line.end
    };
    if (rangeContains(fullRowRange, range)) {
        ranges.push(fullRowRange);
    }
    const tableRange = {
        from: lines[table.startLine].start,
        to: lines[table.endLine].end
    };
    if (rangeContains(tableRange, range)) {
        ranges.push(tableRange);
    }
    return { cell, ranges, table };
}

const ANY_LIST_ITEM_MARKER = /^([ \t]*)(?:([-+*])|(\d{1,9})([.)]))(?:([ \t]+)(.*)|()$)$/u;
const INTERRUPTING_LIST_MARKER = /^ {0,3}(?:[-+*]|1[.)])[ \t]+\S/u;
const BLOCKQUOTE_PREFIX = /^ {0,3}>[ \t]?/u;
const THEMATIC_OR_SETEXT_LINE = /^ {0,3}(?:=+[ \t]*|-+[ \t]*|(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u;
const HTML_BLOCK_TYPE1_START = /^ {0,3}<(pre|script|style|textarea)(?:[\s>]|$)/iu;
const HTML_BLOCK_TYPE1_END = /<\/(?:pre|script|style|textarea)>/iu;
const HTML_BLOCK_TYPE2_START = /^ {0,3}<!--/u;
const HTML_BLOCK_TYPE3_START = /^ {0,3}<\?/u;
const HTML_BLOCK_TYPE4_START = /^ {0,3}<![a-z]/iu;
const HTML_BLOCK_TYPE5_START = /^ {0,3}<!\[CDATA\[/u;
const HTML_BLOCK_TYPE6_START = /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s>]|\/?>|$)/iu;
function getVisualIndentWidthFromColumn(whitespace, startColumn) {
    let column = startColumn;
    for (let index = 0; index < whitespace.length; index += 1) {
        if (whitespace[index] === "\t") {
            column += 4 - (column % 4);
        }
        else {
            column += 1;
        }
    }
    return column - startColumn;
}
function getLeadingIndentWidth(lineText) {
    const match = lineText.match(/^[ \t]*/u);
    return getVisualIndentWidth(match ? match[0] : "");
}
function parseListItemMarkerAtIndent(lineText, baseIndent = 0) {
    if (THEMATIC_BREAK_LINE.test(lineText))
        return null;
    const match = lineText.match(ANY_LIST_ITEM_MARKER);
    if (!match)
        return null;
    const leadingWhitespace = match[1] ?? "";
    const leadingWidth = getVisualIndentWidthFromColumn(leadingWhitespace, baseIndent);
    if (leadingWidth > 3)
        return null;
    const bullet = match[2];
    const digits = match[3];
    const orderedDelim = match[4];
    const spacesAfter = match[5] ?? "";
    const rest = match[6] ?? "";
    const itemIndent = baseIndent + leadingWidth;
    const markerText = bullet ?? `${digits}${orderedDelim}`;
    const hasContent = /\S/u.test(rest);
    const afterMarkerCol = itemIndent + markerText.length;
    const rawSpaceWidth = getVisualIndentWidthFromColumn(spacesAfter, afterMarkerCol);
    // CommonMark §5.2: empty list item or >=5 columns of space after marker gives contentIndent = afterMarker + 1
    const spaceWidth = !hasContent || rawSpaceWidth >= 5 ? 1 : Math.max(1, rawSpaceWidth);
    const contentIndent = afterMarkerCol + spaceWidth;
    return {
        itemIndent,
        contentIndent,
        markerType: bullet ?? orderedDelim ?? "",
        isOrdered: bullet === undefined,
        orderedNumber: digits !== undefined ? Number(digits) : 0,
        hasContent
    };
}
function detectHtmlBlockStart(innerText) {
    if (HTML_BLOCK_TYPE1_START.test(innerText))
        return 1;
    if (HTML_BLOCK_TYPE2_START.test(innerText))
        return 2;
    if (HTML_BLOCK_TYPE3_START.test(innerText))
        return 3;
    if (HTML_BLOCK_TYPE4_START.test(innerText))
        return 4;
    if (HTML_BLOCK_TYPE5_START.test(innerText))
        return 5;
    if (HTML_BLOCK_TYPE6_START.test(innerText))
        return 6;
    return null;
}
function isHtmlBlockEndLine(type, innerText) {
    switch (type) {
        case 1:
            return HTML_BLOCK_TYPE1_END.test(innerText);
        case 2:
            return innerText.includes("-->");
        case 3:
            return innerText.includes("?>");
        case 4:
            return innerText.includes(">");
        case 5:
            return innerText.includes("]]>");
        case 6:
            return false;
    }
}
function hasUnescapedPipe(lineText) {
    for (let i = 0; i < lineText.length; i += 1) {
        if (lineText[i] === "|" && !isEscaped(lineText, i))
            return true;
    }
    return false;
}
function countGfmTableCells(lineText) {
    const trimmed = lineText.trim();
    if (!trimmed)
        return 0;
    let pipeCount = 0;
    let parts = 1;
    for (let i = 0; i < trimmed.length; i += 1) {
        if (trimmed[i] === "|" && !isEscaped(trimmed, i)) {
            pipeCount += 1;
            parts += 1;
        }
    }
    if (pipeCount === 0)
        return 0;
    if (trimmed.startsWith("|"))
        parts -= 1;
    if (trimmed.endsWith("|") && !isEscaped(trimmed, trimmed.length - 1))
        parts -= 1;
    return Math.max(0, parts);
}
function getGfmTableDelimiterColumns(lineText) {
    const trimmed = lineText.trim();
    if (!trimmed || !trimmed.includes("-") || !trimmed.includes("|"))
        return 0;
    const stripped = trimmed.replace(/^\|/u, "").replace(/\|$/u, "");
    const cells = stripped.split("|");
    if (cells.length === 0)
        return 0;
    for (const cell of cells) {
        if (!/^[ \t]*:?-+:?[ \t]*$/u.test(cell))
            return 0;
    }
    return cells.length;
}
function stripLeadingIndentColumns(lineText, columns) {
    let consumed = 0;
    let index = 0;
    let expandedPrefix = "";
    while (index < lineText.length && consumed < columns) {
        const ch = lineText[index];
        if (ch === " ") {
            consumed += 1;
            index += 1;
        }
        else if (ch === "\t") {
            const tabWidth = 4 - (consumed % 4);
            if (consumed + tabWidth > columns) {
                const remainingSpaces = consumed + tabWidth - columns;
                expandedPrefix = " ".repeat(remainingSpaces);
                consumed += tabWidth;
                index += 1;
                break;
            }
            consumed += tabWidth;
            index += 1;
        }
        else {
            break;
        }
    }
    // Expand any immediately following leading tabs into spaces relative to their true column
    while (index < lineText.length && (lineText[index] === " " || lineText[index] === "\t")) {
        if (lineText[index] === " ") {
            expandedPrefix += " ";
            consumed += 1;
        }
        else {
            const tabWidth = 4 - (consumed % 4);
            expandedPrefix += " ".repeat(tabWidth);
            consumed += tabWidth;
        }
        index += 1;
    }
    return expandedPrefix + lineText.slice(index);
}
function findInlineCodeSpansInTableRow(text, lineStartOffset, lineEndOffset) {
    const spans = [];
    let cellStart = lineStartOffset;
    for (let i = lineStartOffset; i < lineEndOffset; i += 1) {
        if (text[i] === "|" && !isEscaped(text, i)) {
            if (cellStart < i) {
                spans.push(...findInlineCodeSpansInRange(text, cellStart, i));
            }
            cellStart = i + 1;
        }
    }
    if (cellStart < lineEndOffset) {
        spans.push(...findInlineCodeSpansInRange(text, cellStart, lineEndOffset));
    }
    return spans;
}
// Per CommonMark, opening backticks respect backslash escaping (isEscaped),
// whereas backslashes inside inline code spans are literal and do not escape closing backticks.
function findInlineCodeSpansInRange(text, start, end) {
    const spans = [];
    let index = text.indexOf("`", start);
    while (index !== -1 && index < end) {
        if (isEscaped(text, index)) {
            index = text.indexOf("`", index + 1);
            continue;
        }
        let ticks = 1;
        while (index + ticks < end && text[index + ticks] === "`")
            ticks += 1;
        let search = text.indexOf("`", index + ticks);
        let close = -1;
        while (search !== -1 && search <= end - ticks) {
            let closeTicks = 1;
            while (search + closeTicks < end && text[search + closeTicks] === "`")
                closeTicks += 1;
            if (closeTicks === ticks) {
                close = search;
                break;
            }
            search = text.indexOf("`", search + closeTicks);
        }
        if (close !== -1) {
            spans.push({
                from: index,
                to: close + ticks,
                contentFrom: index + ticks,
                contentTo: close
            });
            index = text.indexOf("`", close + ticks);
            continue;
        }
        index = text.indexOf("`", index + ticks);
    }
    return spans;
}
function stripBlockquoteMarkers(lineText, maxDepth = Number.POSITIVE_INFINITY) {
    let quoteDepth = 0;
    let innerText = lineText;
    const markerIndents = [];
    while (quoteDepth < maxDepth) {
        const match = innerText.match(BLOCKQUOTE_PREFIX);
        if (!match)
            break;
        markerIndents.push(match[0].indexOf(">"));
        quoteDepth += 1;
        innerText = innerText.slice(match[0].length);
    }
    return { quoteDepth, innerText, markerIndents };
}
function collectInlineCodeSpans(text, lines, shouldSkipLine) {
    const spans = [];
    let runStart = null;
    let runEnd = 0;
    let currentQuoteDepth = 0;
    const listStack = [];
    let activeHtmlBlock = null;
    let activeTable = null;
    let activeIndentedCode = null;
    const flushRunOnly = () => {
        if (runStart !== null) {
            spans.push(...findInlineCodeSpansInRange(text, runStart, runEnd));
            runStart = null;
        }
    };
    const flushRunAndLists = () => {
        flushRunOnly();
        listStack.length = 0;
    };
    const trimListStackToQuoteAndIndent = (quoteDepth, lineIndent) => {
        while (listStack.length > 0 &&
            (listStack[listStack.length - 1].quoteDepth > quoteDepth ||
                (listStack[listStack.length - 1].quoteDepth === quoteDepth &&
                    listStack[listStack.length - 1].contentIndent > lineIndent))) {
            listStack.pop();
        }
    };
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        const lineText = line.text.endsWith("\r") ? line.text.slice(0, -1) : line.text;
        const skipped = Boolean(shouldSkipLine?.(index));
        if (skipped || isBlankLine(lineText)) {
            if (skipped) {
                flushRunAndLists();
                activeHtmlBlock = null;
            }
            else {
                // A raw blank line exits all blockquotes (pop quoteDepth > 0 frames) while preserving
                // top-level list frames so loose/nested lists are not misclassified as 4-space indented code.
                flushRunOnly();
                while (listStack.length > 0 && listStack[listStack.length - 1].quoteDepth > 0) {
                    listStack.pop();
                }
                if (activeHtmlBlock && (activeHtmlBlock.type === 6 || activeHtmlBlock.quoteDepth > 0)) {
                    activeHtmlBlock = null;
                }
            }
            currentQuoteDepth = 0;
            activeTable = null;
            activeIndentedCode = null;
            continue;
        }
        const isAtLineStart = line.start === 0 || text[line.start - 1] === "\n";
        if (!isAtLineStart) {
            if (runStart === null) {
                const fullStart = lineStart(text, line.start);
                const fullLineRaw = text.slice(fullStart, line.end);
                const fullLineText = fullLineRaw.endsWith("\r") ? fullLineRaw.slice(0, -1) : fullLineRaw;
                const { quoteDepth, innerText } = stripBlockquoteMarkers(fullLineText);
                currentQuoteDepth = quoteDepth;
                const marker = parseListItemMarkerAtIndent(innerText);
                if (marker) {
                    listStack.push({
                        quoteDepth,
                        itemIndent: marker.itemIndent,
                        contentIndent: marker.contentIndent,
                        markerType: marker.markerType
                    });
                }
                runStart = line.start;
            }
            runEnd = line.end;
            continue;
        }
        // Check active HTML block BEFORE stripping blockquote markers beyond activeHtmlBlock.quoteDepth,
        // so a literal '>' line inside a top-level HTML block is not stripped as a blockquote marker.
        if (activeHtmlBlock !== null) {
            const { quoteDepth: htmlQuoteDepth, innerText: htmlInnerText } = stripBlockquoteMarkers(lineText, activeHtmlBlock.quoteDepth);
            if (htmlQuoteDepth < activeHtmlBlock.quoteDepth) {
                activeHtmlBlock = null;
            }
            else if (isBlankLine(htmlInnerText)) {
                if (activeHtmlBlock.type === 6) {
                    activeHtmlBlock = null;
                }
                continue;
            }
            else if (activeHtmlBlock.baseIndent > 0 &&
                getLeadingIndentWidth(htmlInnerText) < activeHtmlBlock.baseIndent) {
                // Dedented below the enclosing list item's contentIndent: terminates the HTML block.
                activeHtmlBlock = null;
            }
            else {
                if (isHtmlBlockEndLine(activeHtmlBlock.type, htmlInnerText)) {
                    activeHtmlBlock = null;
                }
                continue;
            }
        }
        const { quoteDepth, innerText, markerIndents } = stripBlockquoteMarkers(lineText);
        if (activeIndentedCode !== null) {
            if (quoteDepth === activeIndentedCode.quoteDepth &&
                !isBlankLine(innerText) &&
                getLeadingIndentWidth(innerText) >= activeIndentedCode.minIndent) {
                continue;
            }
            activeIndentedCode = null;
        }
        if (activeTable !== null) {
            const tableLineIndent = getLeadingIndentWidth(innerText);
            const tableRelText = activeTable.baseIndent > 0 && tableLineIndent >= activeTable.baseIndent
                ? stripLeadingIndentColumns(innerText, activeTable.baseIndent)
                : innerText;
            const tableBroken = quoteDepth !== activeTable.quoteDepth ||
                tableLineIndent < activeTable.baseIndent ||
                isBlankLine(innerText) ||
                THEMATIC_OR_SETEXT_LINE.test(tableRelText) ||
                ATX_HEADING_LINE.test(tableRelText) ||
                detectHtmlBlockStart(tableRelText) !== null ||
                parseListItemMarkerAtIndent(tableRelText, activeTable.baseIndent) !== null ||
                !hasUnescapedPipe(tableRelText);
            if (!tableBroken) {
                spans.push(...findInlineCodeSpansInTableRow(text, line.start, line.end));
                continue;
            }
            activeTable = null;
        }
        const quoteDropped = runStart !== null && quoteDepth < currentQuoteDepth;
        if (runStart === null) {
            currentQuoteDepth = quoteDepth;
        }
        else if (quoteDepth > currentQuoteDepth) {
            // Only flush the active run; outer list frames survive if each '>' marker is indented
            // inside that outer list item's contentIndent (e.g. Obsidian callout nested in a list).
            flushRunOnly();
            currentQuoteDepth = quoteDepth;
        }
        // When not lazily continuing a deeper quote, pop list frames from deeper quote levels
        // and check outer list frames against the leading indent before each '>' marker.
        if (!quoteDropped) {
            while (listStack.length > 0 && listStack[listStack.length - 1].quoteDepth > quoteDepth) {
                listStack.pop();
            }
            for (let d = 0; d < quoteDepth; d += 1) {
                const markerIndent = markerIndents[d];
                const brokenOuterIdx = listStack.findIndex((frame) => frame.quoteDepth === d && frame.contentIndent > markerIndent);
                if (brokenOuterIdx !== -1) {
                    flushRunOnly();
                    listStack.length = brokenOuterIdx;
                    break;
                }
            }
        }
        if (isBlankLine(innerText)) {
            // Blockquote blank line (e.g. `>`) flushes the current paragraph run while preserving
            // list frames at or shallower than quoteDepth for loose/nested lists inside blockquotes.
            flushRunOnly();
            while (listStack.length > 0 && listStack[listStack.length - 1].quoteDepth > quoteDepth) {
                listStack.pop();
            }
            currentQuoteDepth = quoteDepth;
            continue;
        }
        const lineIndent = getLeadingIndentWidth(innerText);
        // Compute enclosing list base indent from frames at the current quoteDepth only
        let depthStartIdx = listStack.length;
        while (depthStartIdx > 0 && listStack[depthStartIdx - 1].quoteDepth === quoteDepth) {
            depthStartIdx -= 1;
        }
        let activeBaseIndent = 0;
        let fitFramesAtDepth = listStack.length;
        if (depthStartIdx < listStack.length) {
            while (fitFramesAtDepth > depthStartIdx &&
                lineIndent < listStack[fitFramesAtDepth - 1].contentIndent) {
                fitFramesAtDepth -= 1;
            }
            activeBaseIndent =
                fitFramesAtDepth > depthStartIdx ? listStack[fitFramesAtDepth - 1].contentIndent : 0;
        }
        const relIndent = lineIndent - activeBaseIndent;
        const relInnerText = activeBaseIndent > 0 ? stripLeadingIndentColumns(innerText, activeBaseIndent) : innerText;
        // 4-space indented code block (relative to enclosing list contentIndent or 0; cannot interrupt an open paragraph)
        if (runStart === null && relIndent >= 4) {
            trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
            activeIndentedCode = { quoteDepth, minIndent: activeBaseIndent + 4 };
            currentQuoteDepth = quoteDepth;
            continue;
        }
        if (relIndent <= 3 && THEMATIC_OR_SETEXT_LINE.test(relInnerText)) {
            flushRunOnly();
            trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
            currentQuoteDepth = quoteDepth;
            continue;
        }
        if (relIndent <= 3 && ATX_HEADING_LINE.test(relInnerText)) {
            flushRunOnly();
            trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
            currentQuoteDepth = quoteDepth;
            spans.push(...findInlineCodeSpansInRange(text, line.start, line.end));
            continue;
        }
        // HTML block (CommonMark Types 1-6: requires <=3 leading spaces relative to base)
        const htmlType = relIndent <= 3 ? detectHtmlBlockStart(relInnerText) : null;
        if (htmlType !== null) {
            flushRunOnly();
            trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
            currentQuoteDepth = quoteDepth;
            if (!isHtmlBlockEndLine(htmlType, relInnerText)) {
                activeHtmlBlock = { type: htmlType, quoteDepth, baseIndent: activeBaseIndent };
            }
            continue;
        }
        // GFM table header + delimiter row (requires <=3 leading spaces relative to base on both rows)
        const headerColumns = relIndent <= 3 ? countGfmTableCells(relInnerText) : 0;
        if (headerColumns > 0 && index + 1 < lines.length && !shouldSkipLine?.(index + 1)) {
            const nextRaw = lines[index + 1].text;
            const nextLineText = nextRaw.endsWith("\r") ? nextRaw.slice(0, -1) : nextRaw;
            const nextQuote = stripBlockquoteMarkers(nextLineText);
            const nextIndent = getLeadingIndentWidth(nextQuote.innerText);
            const nextRelIndent = nextIndent - activeBaseIndent;
            const nextRelText = activeBaseIndent > 0
                ? stripLeadingIndentColumns(nextQuote.innerText, activeBaseIndent)
                : nextQuote.innerText;
            if (nextQuote.quoteDepth === quoteDepth &&
                nextRelIndent >= 0 &&
                nextRelIndent <= 3 &&
                getGfmTableDelimiterColumns(nextRelText) === headerColumns) {
                flushRunOnly();
                trimListStackToQuoteAndIndent(quoteDepth, lineIndent);
                currentQuoteDepth = quoteDepth;
                spans.push(...findInlineCodeSpansInTableRow(text, line.start, line.end));
                activeTable = { quoteDepth, baseIndent: activeBaseIndent };
                index += 1;
                continue;
            }
        }
        // List item start / sibling / nested list handling (scoped strictly to frames at quoteDepth)
        let startsListItem = false;
        let nextListFrame = null;
        let keepListFrames = depthStartIdx;
        if (quoteDropped) {
            const marker = parseListItemMarkerAtIndent(innerText);
            if (marker) {
                startsListItem = true;
                nextListFrame = {
                    quoteDepth,
                    itemIndent: marker.itemIndent,
                    contentIndent: marker.contentIndent,
                    markerType: marker.markerType
                };
                keepListFrames = 0;
            }
        }
        else if (runStart === null) {
            // Starting fresh (doc start or after blank line): allow nested list inside active list frame
            // at quoteDepth, sibling/ancestor list at a shallower indent at quoteDepth, or top-level list.
            const parentContentIndent = activeBaseIndent;
            const stripped = relInnerText;
            const marker = parseListItemMarkerAtIndent(stripped, parentContentIndent);
            if (marker) {
                startsListItem = true;
                nextListFrame = {
                    quoteDepth,
                    itemIndent: marker.itemIndent,
                    contentIndent: marker.contentIndent,
                    markerType: marker.markerType
                };
                keepListFrames = fitFramesAtDepth;
            }
            else {
                // Plain paragraph line after blank line: discard only quoteDepth frames deeper than lineIndent
                listStack.length = fitFramesAtDepth;
            }
        }
        else if (depthStartIdx < listStack.length) {
            const topFrame = listStack[listStack.length - 1];
            if (lineIndent >= topFrame.contentIndent) {
                // Indented inside current list item's content: only a nested interrupting list marker
                // with 0-3 columns relative to contentIndent can interrupt the item's paragraph.
                const stripped = stripLeadingIndentColumns(innerText, topFrame.contentIndent);
                if (INTERRUPTING_LIST_MARKER.test(stripped)) {
                    const marker = parseListItemMarkerAtIndent(stripped, topFrame.contentIndent);
                    if (marker) {
                        startsListItem = true;
                        nextListFrame = {
                            quoteDepth,
                            itemIndent: marker.itemIndent,
                            contentIndent: marker.contentIndent,
                            markerType: marker.markerType
                        };
                        keepListFrames = listStack.length;
                    }
                }
            }
            else {
                // At or outside current list item's marker column: check enclosing/sibling frames at quoteDepth.
                let matchingFrameIndex = -1;
                for (let f = listStack.length - 1; f >= depthStartIdx; f -= 1) {
                    if (lineIndent < listStack[f].contentIndent) {
                        matchingFrameIndex = f;
                    }
                    else {
                        break;
                    }
                }
                const parentContentIndent = matchingFrameIndex > depthStartIdx ? listStack[matchingFrameIndex - 1].contentIndent : 0;
                const stripped = parentContentIndent > 0
                    ? stripLeadingIndentColumns(innerText, parentContentIndent)
                    : innerText;
                const marker = parseListItemMarkerAtIndent(stripped, parentContentIndent);
                if (marker) {
                    const siblingFrame = matchingFrameIndex >= depthStartIdx ? listStack[matchingFrameIndex] : null;
                    const isSameListSibling = siblingFrame !== null && marker.markerType === siblingFrame.markerType;
                    const isInterrupting = (!marker.isOrdered || marker.orderedNumber === 1) && marker.hasContent;
                    if (isSameListSibling || isInterrupting) {
                        startsListItem = true;
                        nextListFrame = {
                            quoteDepth,
                            itemIndent: marker.itemIndent,
                            contentIndent: marker.contentIndent,
                            markerType: marker.markerType
                        };
                        keepListFrames = Math.max(depthStartIdx, matchingFrameIndex);
                    }
                }
            }
        }
        else if (INTERRUPTING_LIST_MARKER.test(innerText)) {
            const marker = parseListItemMarkerAtIndent(innerText);
            if (marker) {
                startsListItem = true;
                nextListFrame = {
                    quoteDepth,
                    itemIndent: marker.itemIndent,
                    contentIndent: marker.contentIndent,
                    markerType: marker.markerType
                };
                keepListFrames = depthStartIdx;
            }
        }
        if (startsListItem && nextListFrame) {
            const savedFrames = listStack.slice(0, keepListFrames);
            flushRunAndLists();
            listStack.push(...savedFrames, nextListFrame);
            currentQuoteDepth = quoteDepth;
            runStart = line.start;
            runEnd = line.end;
            continue;
        }
        if (runStart === null)
            runStart = line.start;
        runEnd = line.end;
    }
    flushRunAndLists();
    return spans;
}
function findInlineCodeSpansInScope(text, scope) {
    const lines = [];
    let lineStartOffset = scope.from;
    while (lineStartOffset < scope.to) {
        const newlineIndex = text.indexOf("\n", lineStartOffset);
        const lineEndOffset = newlineIndex === -1 || newlineIndex > scope.to ? scope.to : newlineIndex;
        lines.push({
            start: lineStartOffset,
            end: lineEndOffset,
            text: text.slice(lineStartOffset, lineEndOffset)
        });
        if (newlineIndex === -1 || newlineIndex >= scope.to)
            break;
        lineStartOffset = newlineIndex + 1;
    }
    return collectInlineCodeSpans(text, lines);
}
function parseDocumentInlineCodeSpans(text, lines, fences, frontmatter) {
    if (!text.includes("`"))
        return [];
    return collectInlineCodeSpans(text, lines, (index) => isLineInsideFence(fences, index) || isLineInsideFrontmatter(frontmatter, index));
}
function getDocumentInlineCodeSpans(context) {
    if (!context.inlineCodeSpans) {
        context.inlineCodeSpans = parseDocumentInlineCodeSpans(context.text, context.lines, context.fences, context.frontmatter);
    }
    return context.inlineCodeSpans;
}
const ASYMMETRIC_OPENERS = new Set(["(", "[", "{", "（", "【", "「", "『", "《", "“", "‘"]);
const ASYMMETRIC_CLOSING_TO_OPENING = {
    ")": "(",
    "]": "[",
    "}": "{",
    "）": "（",
    "】": "【",
    "」": "「",
    "』": "『",
    "》": "《",
    "”": "“",
    "’": "‘"
};
function addAsymmetricPairRanges(text, scope, range, skippedSpans = [], includeMarkdownLinks = false, tagExcludedSpans) {
    const ranges = [];
    const stack = [];
    // Maps offset immediately after `]` to the matching `[` openIndex for Markdown links/images
    const bracketOpenByAfterClose = new Map();
    let spanIndex = 0;
    for (let index = scope.from; index < scope.to; index += 1) {
        while (spanIndex < skippedSpans.length && skippedSpans[spanIndex].to <= index) {
            spanIndex += 1;
        }
        if (spanIndex < skippedSpans.length && skippedSpans[spanIndex].from <= index) {
            index = skippedSpans[spanIndex].to - 1;
            spanIndex += 1;
            continue;
        }
        if (isEscaped(text, index))
            continue;
        const character = text[index];
        if (ASYMMETRIC_OPENERS.has(character)) {
            stack.push({ opening: character, index });
            continue;
        }
        if (character === "’" &&
            index > scope.from &&
            index + 1 < scope.to &&
            /[\p{Script=Latin}\p{N}]/u.test(getCodePointBefore(text, index)) &&
            /[\p{Script=Latin}]/u.test(getCodePointAt(text, index + 1))) {
            continue;
        }
        const opening = ASYMMETRIC_CLOSING_TO_OPENING[character];
        if (!opening)
            continue;
        for (let stackIndex = stack.length - 1; stackIndex >= 0; stackIndex -= 1) {
            if (stack[stackIndex].opening !== opening)
                continue;
            const openIndex = stack[stackIndex].index;
            stack.splice(stackIndex, 1);
            // Skip the half-bracket pair inside Obsidian wikilinks like [[Note|Alias]]
            const isInnerOfWikilink = opening === "[" &&
                openIndex > scope.from &&
                index + 1 < scope.to &&
                text[openIndex - 1] === "[" &&
                text[index + 1] === "]";
            if (isInnerOfWikilink) {
                if (openIndex + 1 < index) {
                    const inner = { from: openIndex + 1, to: index };
                    if (rangeContains(inner, range))
                        ranges.push(inner);
                }
                break;
            }
            const isOuterOfWikilink = opening === "[" &&
                openIndex + 1 < index &&
                text[openIndex + 1] === "[" &&
                text[index - 1] === "]";
            if (isOuterOfWikilink) {
                pushPairWithInner(ranges, openIndex, openIndex + 2, index - 1, index + 1, range);
                tagExcludedSpans?.push({ from: openIndex, to: index + 1 });
                // Obsidian embed: ![[Note|Alias]]
                if (includeMarkdownLinks &&
                    openIndex > scope.from &&
                    text[openIndex - 1] === "!" &&
                    !isEscaped(text, openIndex - 1)) {
                    const embedOuter = { from: openIndex - 1, to: index + 1 };
                    if (rangeContains(embedOuter, range))
                        ranges.push(embedOuter);
                }
                break;
            }
            pushPairWithInner(ranges, openIndex, openIndex + 1, index, index + 1, range);
            if (includeMarkdownLinks) {
                if (opening === "[") {
                    bracketOpenByAfterClose.set(index + 1, openIndex);
                }
                else if (opening === "(") {
                    const linkBracketOpen = bracketOpenByAfterClose.get(openIndex);
                    if (linkBracketOpen !== undefined) {
                        tagExcludedSpans?.push({ from: openIndex, to: index + 1 });
                        const hasLeadingBang = linkBracketOpen > scope.from &&
                            text[linkBracketOpen - 1] === "!" &&
                            !isEscaped(text, linkBracketOpen - 1);
                        const fullStart = hasLeadingBang ? linkBracketOpen - 1 : linkBracketOpen;
                        const fullOuter = { from: fullStart, to: index + 1 };
                        if (rangeContains(fullOuter, range))
                            ranges.push(fullOuter);
                    }
                }
            }
            break;
        }
    }
    return ranges;
}
const OBSIDIAN_TAG_PATTERN = /#([\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*)/gu;
const TAG_HAS_NON_DIGIT = /[^\p{N}]/u;
function isInsideSkippedSpans(pos, end, skippedSpans) {
    for (let i = 0; i < skippedSpans.length; i += 1) {
        const span = skippedSpans[i];
        if (span.from >= end)
            break;
        if (span.to > pos)
            return true;
    }
    return false;
}
function mergeSortedRanges(ranges) {
    if (ranges.length <= 1)
        return ranges.map((r) => ({ from: r.from, to: r.to }));
    const sorted = [...ranges].sort((a, b) => a.from - b.from || a.to - b.to);
    const merged = [{ from: sorted[0].from, to: sorted[0].to }];
    for (let i = 1; i < sorted.length; i += 1) {
        const prev = merged[merged.length - 1];
        const curr = sorted[i];
        if (curr.from <= prev.to) {
            if (curr.to > prev.to)
                prev.to = curr.to;
        }
        else {
            merged.push({ from: curr.from, to: curr.to });
        }
    }
    return merged;
}
function addObsidianTagRanges(text, scope, range, skippedSpans = []) {
    const ranges = [];
    // Obsidian tags cannot contain whitespace or span across lines
    for (let i = range.from; i < range.to; i += 1) {
        if (isWhitespace(text[i]))
            return ranges;
    }
    // Restrict scan to the single line containing `range` clamped to `scope`
    const lineStartOffset = Math.max(scope.from, lineStart(text, range.from));
    const newlineIndex = text.indexOf("\n", range.from);
    const lineEndOffset = Math.min(scope.to, newlineIndex === -1 ? text.length : newlineIndex);
    if (lineStartOffset >= lineEndOffset)
        return ranges;
    const lineSlice = text.slice(lineStartOffset, lineEndOffset);
    if (!lineSlice.includes("#"))
        return ranges;
    for (const match of lineSlice.matchAll(OBSIDIAN_TAG_PATTERN)) {
        const tagBody = match[1];
        if (!TAG_HAS_NON_DIGIT.test(tagBody))
            continue;
        const absStart = lineStartOffset + (match.index ?? 0);
        const absEnd = absStart + match[0].length;
        if (range.from < absStart || range.to > absEnd)
            continue;
        if (isEscaped(text, absStart))
            continue;
        if (isInsideSkippedSpans(absStart, absEnd, skippedSpans))
            continue;
        // Per Obsidian tag rules, `#` must appear at start of document/line or immediately after whitespace
        if (absStart > 0 && !isWhitespace(getCodePointBefore(text, absStart))) {
            continue;
        }
        // Do not match if immediately followed by `#` (e.g. `#foo#bar`)
        if (absEnd < text.length && text[absEnd] === "#")
            continue;
        ranges.push({ from: absStart, to: absEnd });
    }
    return ranges;
}
function getObsidianCommentInnerRange(text, openEnd, closeStart, isMultiline) {
    if (openEnd >= closeStart)
        return null;
    if (!isMultiline) {
        return { from: openEnd, to: closeStart };
    }
    let from = openEnd;
    let to = closeStart;
    let lead = from;
    while (lead < to && isInlineWhitespace(text[lead]))
        lead += 1;
    if (lead < to && text[lead] === "\r" && lead + 1 < to && text[lead + 1] === "\n") {
        from = lead + 2;
    }
    else if (lead < to && text[lead] === "\n") {
        from = lead + 1;
    }
    // Keep `\r` before `\n` on CRLF lines so innerRange.to aligns with lines[last].end / getCodeLineRange
    let trail = to;
    while (trail > from && isInlineWhitespace(text[trail - 1]))
        trail -= 1;
    if (trail > from && text[trail - 1] === "\n") {
        to = trail - 1;
    }
    if (from >= to)
        return null;
    for (let i = from; i < to; i += 1) {
        if (!isWhitespace(text[i]))
            return { from, to };
    }
    return null;
}
function parseObsidianCommentsInMaskedText(text, maskedText, startOffset, endOffset) {
    const comments = [];
    let open = -1;
    let pos = maskedText.indexOf("%%", startOffset);
    while (pos !== -1 && pos + 2 <= endOffset) {
        if (isEscaped(text, pos)) {
            pos = maskedText.indexOf("%%", pos + 1);
            continue;
        }
        if (open === -1) {
            open = pos;
            pos = maskedText.indexOf("%%", pos + 2);
        }
        else {
            const closeEnd = pos + 2;
            const isMultiline = text.slice(open + 2, pos).includes("\n");
            const innerRange = getObsidianCommentInnerRange(text, open + 2, pos, isMultiline);
            let outerFrom = open;
            if (isMultiline) {
                // If opening `%%` is on a standalone indented delimiter line, anchor outerFrom to line start
                // (consistent with FenceContext.range) so expanding from `  %%` reaches the full comment block.
                const openLineStartOffset = lineStart(text, open);
                const openNewline = text.indexOf("\n", open + 2);
                const openLineEndOffset = openNewline === -1 ? text.length : openNewline;
                if (/^[ \t]*%%[ \t]*\r?$/u.test(text.slice(openLineStartOffset, openLineEndOffset))) {
                    outerFrom = openLineStartOffset;
                }
            }
            comments.push({
                from: outerFrom,
                to: closeEnd,
                innerRange,
                isMultiline
            });
            open = -1;
            pos = maskedText.indexOf("%%", closeEnd);
        }
    }
    return comments;
}
function getDocumentObsidianComments(context) {
    if (!context.obsidianComments) {
        if (!context.text.includes("%%")) {
            context.obsidianComments = [];
        }
        else {
            const excluded = [
                ...context.fences.map((fence) => fence.range),
                ...(context.frontmatter ? [context.frontmatter.range] : []),
                ...getDocumentInlineCodeSpans(context)
            ];
            const masked = maskRanges(context.text, excluded);
            context.obsidianComments = parseObsidianCommentsInMaskedText(context.text, masked, 0, context.text.length);
        }
    }
    return context.obsidianComments;
}
function isLineObsidianCommentDelimiter(context, lineIndex, prefixLength = 0) {
    if (lineIndex < 0 || lineIndex >= context.lines.length)
        return false;
    const line = context.lines[lineIndex];
    const content = prefixLength > 0 ? line.text.slice(prefixLength) : line.text;
    if (!/^\s*%%\s*\r?$/u.test(content))
        return false;
    const comments = getDocumentObsidianComments(context);
    for (const comment of comments) {
        if (!comment.isMultiline)
            continue;
        if ((comment.from >= line.start && comment.from <= line.end) ||
            (comment.to >= line.start && comment.to <= line.end)) {
            return true;
        }
    }
    return false;
}
function findContainingMultilineObsidianCommentRanges(context, range) {
    const comments = getDocumentObsidianComments(context);
    if (comments.length === 0)
        return [];
    const ranges = [];
    for (const comment of comments) {
        if (!comment.isMultiline)
            continue;
        if (comment.from > range.from)
            break;
        if (!rangeContains(comment, range))
            continue;
        if (comment.innerRange && rangeContains(comment.innerRange, range)) {
            ranges.push(comment.innerRange);
        }
        ranges.push({ from: comment.from, to: comment.to });
    }
    return sortRangesInnermostFirst(ranges);
}
function addInlineMarkdownDelimiterRanges(text, scope, range, skippedSpans = [], skipListMarker = true) {
    const ranges = [];
    const scopeText = text.slice(scope.from, scope.to);
    const lines = getLines(scopeText);
    let lineSpanStart = 0;
    for (const line of lines) {
        const lineAbsStart = scope.from + line.start;
        const lineAbsEnd = scope.from + line.end;
        if (range.to < lineAbsStart || range.from > lineAbsEnd)
            continue;
        // Skip leading list marker so "* item" does not act as an italic delimiter
        const listInfo = skipListMarker ? getListInfo(line.text) : null;
        const contentOffset = listInfo ? listInfo.contentStart : 0;
        const startIdx = lineAbsStart + contentOffset;
        while (lineSpanStart < skippedSpans.length && skippedSpans[lineSpanStart].to <= startIdx) {
            lineSpanStart += 1;
        }
        // Emphasis / highlight / strikethrough delimiters (longest first)
        const delimiters = ["***", "___", "**", "__", "~~", "==", "*", "_", "~"];
        for (const delimiter of delimiters) {
            const len = delimiter.length;
            const ch = delimiter[0];
            let open = -1;
            let spanIndex = lineSpanStart;
            for (let pos = startIdx; pos <= lineAbsEnd - len; pos += 1) {
                while (spanIndex < skippedSpans.length && skippedSpans[spanIndex].to <= pos) {
                    spanIndex += 1;
                }
                if (spanIndex < skippedSpans.length && skippedSpans[spanIndex].from <= pos) {
                    pos = skippedSpans[spanIndex].to - 1;
                    spanIndex += 1;
                    continue;
                }
                if (!text.startsWith(delimiter, pos) || isEscaped(text, pos))
                    continue;
                // Require exact run length so "**" is not also matched as two "*"
                if (pos > startIdx && text[pos - 1] === ch)
                    continue;
                if (pos + len < lineAbsEnd && text[pos + len] === ch)
                    continue;
                // Avoid matching intra-word underscores like foo_bar_baz
                if (ch === "_" &&
                    pos > startIdx &&
                    pos + len < lineAbsEnd &&
                    isWord(getCodePointBefore(text, pos)) &&
                    isWord(getCodePointAt(text, pos + len))) {
                    continue;
                }
                if (open === -1) {
                    const nextChar = text[pos + len];
                    if (nextChar && !isWhitespace(nextChar)) {
                        open = pos;
                        pos += len - 1;
                    }
                }
                else {
                    const prevChar = text[pos - 1];
                    if (prevChar && !isWhitespace(prevChar)) {
                        pushPairWithInner(ranges, open, open + len, pos, pos + len, range);
                        open = -1;
                        pos += len - 1;
                    }
                }
            }
        }
        // Straight quotes on the same line, ignoring apostrophes like don't
        for (const quote of ["\"", "'"]) {
            let open = -1;
            let spanIndex = lineSpanStart;
            for (let pos = startIdx; pos < lineAbsEnd; pos += 1) {
                while (spanIndex < skippedSpans.length && skippedSpans[spanIndex].to <= pos) {
                    spanIndex += 1;
                }
                if (spanIndex < skippedSpans.length && skippedSpans[spanIndex].from <= pos) {
                    pos = skippedSpans[spanIndex].to - 1;
                    spanIndex += 1;
                    continue;
                }
                if (text[pos] !== quote || isEscaped(text, pos))
                    continue;
                if (quote === "'" &&
                    pos > startIdx &&
                    pos + 1 < lineAbsEnd &&
                    isWord(getCodePointBefore(text, pos)) &&
                    isWord(getCodePointAt(text, pos + 1))) {
                    continue;
                }
                if (open === -1) {
                    open = pos;
                }
                else {
                    pushPairWithInner(ranges, open, open + 1, pos, pos + 1, range);
                    open = -1;
                }
            }
        }
    }
    return ranges;
}
function getOverlappingSpans(spans, scope) {
    if (spans.length === 0)
        return [];
    let low = 0;
    let high = spans.length - 1;
    let first = spans.length;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        if (spans[mid].to > scope.from) {
            first = mid;
            high = mid - 1;
        }
        else {
            low = mid + 1;
        }
    }
    const overlapping = [];
    for (let index = first; index < spans.length && spans[index].from < scope.to; index += 1) {
        overlapping.push(spans[index]);
    }
    return overlapping;
}
function isSingleRepeatedChar(token) {
    if (token.length === 0)
        return false;
    const ch = token[0];
    for (let i = 1; i < token.length; i += 1) {
        if (token[i] !== ch)
            return false;
    }
    return true;
}
function overlapsSortedSpans(pos, end, spans, startIndex) {
    for (let i = startIndex; i < spans.length; i += 1) {
        const span = spans[i];
        if (span.from >= end)
            return false;
        if (span.to > pos)
            return true;
    }
    return false;
}
function countUnescapedRun(text, pos, limit, ch, skippedSpans, spanIndex) {
    let count = 0;
    while (pos + count < limit &&
        text[pos + count] === ch &&
        !isEscaped(text, pos + count) &&
        !overlapsSortedSpans(pos + count, pos + count + 1, skippedSpans, spanIndex)) {
        count += 1;
    }
    return count;
}
function addCustomPairRanges(text, scope, range, customPairs, skippedSpans = [], claimedDelimiterSpansOut) {
    if (customPairs.length === 0 || scope.from >= scope.to)
        return [];
    const ranges = [];
    let effectiveSkipped = skippedSpans.length > 0 ? mergeSortedRanges(skippedSpans) : [];
    for (const { open, close } of customPairs) {
        const openLen = open.length;
        const closeLen = close.length;
        if (openLen === 0 || closeLen === 0)
            continue;
        const newlyClaimed = [];
        if (open === close) {
            const uniform = isSingleRepeatedChar(open);
            const ch = open[0];
            let openPos = -1;
            let spanIndex = 0;
            for (let pos = scope.from; pos + openLen <= scope.to; pos += 1) {
                while (spanIndex < effectiveSkipped.length && effectiveSkipped[spanIndex].to <= pos) {
                    spanIndex += 1;
                }
                if (spanIndex < effectiveSkipped.length && effectiveSkipped[spanIndex].from <= pos) {
                    pos = effectiveSkipped[spanIndex].to - 1;
                    spanIndex += 1;
                    continue;
                }
                if (!text.startsWith(open, pos) || isEscaped(text, pos))
                    continue;
                if (overlapsSortedSpans(pos, pos + openLen, effectiveSkipped, spanIndex))
                    continue;
                if (uniform) {
                    if (pos > scope.from && text[pos - 1] === ch && !isEscaped(text, pos - 1))
                        continue;
                    if (pos + openLen < scope.to && text[pos + openLen] === ch)
                        continue;
                }
                if (openPos === -1) {
                    openPos = pos;
                    pos += openLen - 1;
                }
                else {
                    pushPairWithInner(ranges, openPos, openPos + openLen, pos, pos + openLen, range);
                    newlyClaimed.push({ from: openPos, to: openPos + openLen });
                    newlyClaimed.push({ from: pos, to: pos + openLen });
                    openPos = -1;
                    pos += openLen - 1;
                }
            }
        }
        else {
            const openUniform = openLen >= 2 && isSingleRepeatedChar(open);
            const closeBeforeOpen = closeLen > openLen && close.startsWith(open);
            const stack = [];
            let spanIndex = 0;
            let cachedRunEnd = -1;
            const tryMatchOpen = (pos) => {
                if (pos + openLen > scope.to || !text.startsWith(open, pos))
                    return false;
                if (overlapsSortedSpans(pos, pos + openLen, effectiveSkipped, spanIndex))
                    return false;
                if (openUniform) {
                    // For uniform multi-char openers like `{{` in `{{{foo}}}`, leave extra remainder
                    // chars (e.g. outer `{`) for shorter/built-in pairs so inner `{{foo}}` stays balanced.
                    // Cache the contiguous run end so long opener runs stay strictly O(N).
                    if (pos >= cachedRunEnd) {
                        cachedRunEnd =
                            pos + countUnescapedRun(text, pos, scope.to, open[0], effectiveSkipped, spanIndex);
                    }
                    if ((cachedRunEnd - pos) % openLen !== 0)
                        return false;
                }
                stack.push(pos);
                return true;
            };
            const tryMatchClose = (pos) => {
                if (stack.length === 0 || pos + closeLen > scope.to || !text.startsWith(close, pos)) {
                    return false;
                }
                if (overlapsSortedSpans(pos, pos + closeLen, effectiveSkipped, spanIndex))
                    return false;
                const openPos = stack.pop();
                pushPairWithInner(ranges, openPos, openPos + openLen, pos, pos + closeLen, range);
                // Preserve built-in Markdown link `[text](url)`, wikilink `[[...]]`, and embed `![[...]]`
                // detection if user explicitly duplicates `(`, `[`, or `[[` in customPairs.
                const isBuiltInLinkBracket = (open === "(" && close === ")") ||
                    (open === "[" && close === "]") ||
                    (open === "[[" &&
                        close === "]]" &&
                        openPos > scope.from &&
                        text[openPos - 1] === "!" &&
                        !isEscaped(text, openPos - 1));
                if (!isBuiltInLinkBracket) {
                    newlyClaimed.push({ from: openPos, to: openPos + openLen });
                    newlyClaimed.push({ from: pos, to: pos + closeLen });
                }
                return true;
            };
            for (let pos = scope.from; pos < scope.to; pos += 1) {
                while (spanIndex < effectiveSkipped.length && effectiveSkipped[spanIndex].to <= pos) {
                    spanIndex += 1;
                }
                if (spanIndex < effectiveSkipped.length && effectiveSkipped[spanIndex].from <= pos) {
                    pos = effectiveSkipped[spanIndex].to - 1;
                    spanIndex += 1;
                    continue;
                }
                if (isEscaped(text, pos))
                    continue;
                if (closeBeforeOpen) {
                    if (tryMatchClose(pos)) {
                        pos += closeLen - 1;
                        continue;
                    }
                    if (tryMatchOpen(pos)) {
                        pos += openLen - 1;
                    }
                }
                else {
                    if (tryMatchOpen(pos)) {
                        pos += openLen - 1;
                        continue;
                    }
                    if (tryMatchClose(pos)) {
                        pos += closeLen - 1;
                    }
                }
            }
        }
        if (newlyClaimed.length > 0) {
            if (claimedDelimiterSpansOut) {
                claimedDelimiterSpansOut.push(...newlyClaimed);
            }
            effectiveSkipped = mergeSortedRanges([...effectiveSkipped, ...newlyClaimed]);
        }
    }
    return ranges;
}
function addSurroundingPairRanges(text, range, includeMarkdownDelimiters = true, scope = { from: 0, to: text.length }, skipListMarker = true, includeInlineCode = true, documentInlineCodeSpans, documentObsidianComments, customPairs) {
    if (!includeMarkdownDelimiters) {
        const claimedCustom = [];
        const customRanges = customPairs && customPairs.length > 0
            ? addCustomPairRanges(text, scope, range, customPairs, [], claimedCustom)
            : [];
        const asymSkipped = claimedCustom.length > 0 ? mergeSortedRanges(claimedCustom) : [];
        const base = addAsymmetricPairRanges(text, scope, range, asymSkipped, false);
        if (customRanges.length > 0) {
            base.push(...customRanges);
        }
        return sortRangesInnermostFirst(base);
    }
    const inlineCodeSpans = includeInlineCode
        ? documentInlineCodeSpans
            ? getOverlappingSpans(documentInlineCodeSpans, scope)
            : findInlineCodeSpansInScope(text, scope)
        : [];
    const overlappingComments = includeInlineCode
        ? documentObsidianComments
            ? getOverlappingSpans(documentObsidianComments, scope)
            : text.slice(scope.from, scope.to).includes("%%")
                ? parseObsidianCommentsInMaskedText(text, maskRanges(text, inlineCodeSpans), scope.from, scope.to)
                : []
        : [];
    // Isolate unmatched delimiters inside Obsidian comments from surrounding prose pairs/links/emphasis
    const outerSkippedSpans = overlappingComments.length > 0
        ? mergeSortedRanges([...inlineCodeSpans, ...overlappingComments])
        : inlineCodeSpans;
    const claimedCustomDelimiters = [];
    const customRanges = customPairs && customPairs.length > 0
        ? addCustomPairRanges(text, scope, range, customPairs, outerSkippedSpans, claimedCustomDelimiters)
        : [];
    const builtInSkippedSpans = claimedCustomDelimiters.length > 0
        ? mergeSortedRanges([...outerSkippedSpans, ...claimedCustomDelimiters])
        : outerSkippedSpans;
    const tagExcludedSpans = [];
    const ranges = addAsymmetricPairRanges(text, scope, range, builtInSkippedSpans, includeInlineCode, includeInlineCode ? tagExcludedSpans : undefined);
    ranges.push(...addInlineMarkdownDelimiterRanges(text, scope, range, builtInSkippedSpans, skipListMarker));
    if (customRanges.length > 0) {
        ranges.push(...customRanges);
    }
    if (includeInlineCode) {
        const allTagSkipped = tagExcludedSpans.length > 0
            ? mergeSortedRanges([...outerSkippedSpans, ...tagExcludedSpans])
            : outerSkippedSpans;
        ranges.push(...addObsidianTagRanges(text, scope, range, allTagSkipped));
        for (const comment of overlappingComments) {
            if (!comment.isMultiline) {
                if (comment.innerRange && rangeContains(comment.innerRange, range)) {
                    ranges.push(comment.innerRange);
                }
                const outer = { from: comment.from, to: comment.to };
                if (rangeContains(outer, range))
                    ranges.push(outer);
            }
        }
        // If selection lies inside an Obsidian comment's innerRange, allow local inline expansion
        // scoped to the intersection of `scope` and `comment.innerRange`.
        const containingComment = overlappingComments.find((comment) => comment.innerRange !== null && rangeContains(comment.innerRange, range));
        if (containingComment?.innerRange) {
            const localScope = {
                from: Math.max(scope.from, containingComment.innerRange.from),
                to: Math.min(scope.to, containingComment.innerRange.to)
            };
            if (localScope.from < localScope.to) {
                ranges.push(...addSurroundingPairRanges(text, range, true, localScope, false, true, documentInlineCodeSpans, [], customPairs));
            }
        }
    }
    for (const span of inlineCodeSpans) {
        pushPairWithInner(ranges, span.from, span.contentFrom, span.contentTo, span.to, range);
    }
    const containingInlineCode = inlineCodeSpans.find((span) => rangeContains({ from: span.contentFrom, to: span.contentTo }, range));
    if (containingInlineCode) {
        const contentScope = {
            from: containingInlineCode.contentFrom,
            to: containingInlineCode.contentTo
        };
        if (contentScope.from < contentScope.to) {
            ranges.push(...addSurroundingPairRanges(text, range, true, contentScope, false, false, undefined, undefined, customPairs));
        }
    }
    return sortRangesInnermostFirst(ranges);
}

const LATEX_ENV_TOKEN = /\\(?:begin\{([^}\r\n]+)\}|end\{([^}\r\n]+)\}|\[|\])/gu;
const LATEX_INLINE_PATTERN = /(?<![\\$])\$\$(?:[^\\$]|\\[\s\S]|\$(?!\$))*?\$\$(?!\$)|(?<!\\)\\\((?:[^\\]|\\[^)])*?\\\)|(?<![\\$])\$(?!\$|\s)(?:[^$\n\\]|\\.)*?(?<!\s|\\)\$(?!\$|\d)/gu;
// For multi-line LaTeX blocks, strip only the delimiter-line newlines while preserving
// line indentation and internal blank lines (consistent with FenceContext.contentRange).
// For single-line LaTeX forms, trim inline whitespace adjacent to the delimiters.
function getLatexInnerRange(text, openEnd, closeStart) {
    if (openEnd >= closeStart)
        return null;
    let from = openEnd;
    let to = closeStart;
    let lead = from;
    while (lead < to && isInlineWhitespace(text[lead]))
        lead += 1;
    if (lead < to && text[lead] === "\r" && lead + 1 < to && text[lead + 1] === "\n") {
        from = lead + 2;
    }
    else if (lead < to && text[lead] === "\n") {
        from = lead + 1;
    }
    else {
        from = lead;
    }
    let trail = to;
    while (trail > from && isInlineWhitespace(text[trail - 1]))
        trail -= 1;
    if (trail > from && text[trail - 1] === "\n") {
        to = trail - 1;
        if (to > from && text[to - 1] === "\r")
            to -= 1;
    }
    else {
        to = trail;
    }
    if (from >= to)
        return null;
    for (let index = from; index < to; index += 1) {
        if (!isWhitespace(text[index]))
            return { from, to };
    }
    return null;
}
function pushLatexRanges(ranges, text, openStart, openEnd, closeStart, closeEnd) {
    const outer = { from: openStart, to: closeEnd };
    const inner = getLatexInnerRange(text, openEnd, closeStart);
    if (inner) {
        ranges.push(inner);
    }
    ranges.push(outer);
}
function parseAllLatexRanges(context) {
    const { text, lines, fences } = context;
    const hasDollar = text.includes("$");
    const hasBackslash = text.includes("\\");
    if (!hasDollar && !hasBackslash) {
        return [];
    }
    const inlineCodeSpans = getDocumentInlineCodeSpans(context);
    const ranges = [];
    // Mask fenced code blocks and inline code spans to spaces so `$` / `$$` /
    // `\[` / `\begin{...}` inside code cannot act as LaTeX delimiters. Only reject
    // candidates that overlap a fenced code block so real math containing backticks
    // (e.g. `$a `b` c$`) still matches.
    const excludedRanges = [
        ...fences.map((fence) => fence.range),
        ...inlineCodeSpans
    ];
    const maskedText = maskRanges(text, excludedRanges);
    if (hasBackslash) {
        const stack = [];
        let fenceCursor = 0;
        for (let index = 0; index < lines.length; index += 1) {
            while (fenceCursor < fences.length && fences[fenceCursor].endLine < index) {
                fenceCursor += 1;
            }
            if (fenceCursor < fences.length && index >= fences[fenceCursor].startLine)
                continue;
            const line = lines[index];
            const maskedLine = maskedText.slice(line.start, line.end);
            if (!maskedLine.includes("\\"))
                continue;
            for (const tokenMatch of maskedLine.matchAll(LATEX_ENV_TOKEN)) {
                const tokenStart = line.start + (tokenMatch.index ?? 0);
                if (isEscaped(text, tokenStart))
                    continue;
                const tokenEnd = tokenStart + tokenMatch[0].length;
                const beginEnv = tokenMatch[1];
                const endEnv = tokenMatch[2];
                if (beginEnv !== undefined || tokenMatch[0] === "\\[") {
                    stack.push({
                        openStart: tokenStart,
                        openEnd: tokenEnd,
                        environment: beginEnv ?? null
                    });
                    continue;
                }
                const targetEnvironment = endEnv ?? null;
                for (let stackIndex = stack.length - 1; stackIndex >= 0; stackIndex -= 1) {
                    if (stack[stackIndex].environment !== targetEnvironment)
                        continue;
                    const opening = stack[stackIndex];
                    stack.length = stackIndex;
                    const outer = { from: opening.openStart, to: tokenEnd };
                    if (!rangeOverlapsFence(fences, outer)) {
                        pushLatexRanges(ranges, text, opening.openStart, opening.openEnd, tokenStart, tokenEnd);
                    }
                    break;
                }
            }
        }
        while (stack.length > 0) {
            const opening = stack.pop();
            if (!opening)
                continue;
            const outer = { from: opening.openStart, to: text.length };
            if (!rangeOverlapsFence(fences, outer)) {
                pushLatexRanges(ranges, text, opening.openStart, opening.openEnd, text.length, text.length);
            }
        }
    }
    if (maskedText.includes("$") || maskedText.includes("\\(")) {
        for (const match of maskedText.matchAll(LATEX_INLINE_PATTERN)) {
            const matched = match[0];
            const from = match.index ?? 0;
            const to = from + matched.length;
            const candidate = { from, to };
            if (rangeOverlapsFence(fences, candidate))
                continue;
            const delimiterLength = matched.startsWith("$$") || matched.startsWith("\\(") ? 2 : 1;
            pushLatexRanges(ranges, text, from, from + delimiterLength, to - delimiterLength, to);
        }
    }
    return sortRangesInnermostFirst(ranges);
}
function getDocumentLatexRanges(context) {
    if (!context.latexRanges) {
        context.latexRanges = parseAllLatexRanges(context);
    }
    return context.latexRanges;
}
function findContainingLatexRanges(context, range) {
    const allRanges = getDocumentLatexRanges(context);
    if (allRanges.length === 0)
        return [];
    const containing = [];
    for (const candidate of allRanges) {
        if (rangeContains(candidate, range)) {
            containing.push(candidate);
        }
    }
    return containing;
}

let cachedSentenceSegmenter = null;
function getSentenceSegmenter() {
    const intlWithSegmenter = Intl;
    if (typeof intlWithSegmenter.Segmenter !== "function")
        return null;
    if (!cachedSentenceSegmenter) {
        cachedSentenceSegmenter = new intlWithSegmenter.Segmenter(undefined, {
            granularity: "sentence"
        });
    }
    return cachedSentenceSegmenter;
}
const KNOWN_ABBREVIATION_END = /(?:^|[\s([{"'“‘（【「『《])(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|prof|sr|jr|st|no|fig|vol|al|inc|ltd|corp|dept|est|approx|misc|p|pp|u\.s|u\.k|a\.m|p\.m)\.$/iu;
const SINGLE_INITIAL_END = /(?:^|[\s([{"'“‘（【「『《])[\p{Lu}]\.$/u;
const CLOSING_TRAILERS = new Set([
    '"',
    "'",
    "”",
    "’",
    ")",
    "）",
    "]",
    "】",
    "}",
    "》",
    "」",
    "』"
]);
const INLINE_MARKERS = ["***", "___", "**", "__", "~~", "==", "*", "_", "~"];
const INLINE_MARKER_CHARS = new Set(["*", "_", "~", "=", "`"]);
const TERMINAL_PUNCTUATION_END = /(?:[.!?。！？；…]["'”’)\]）】}》」』*~_`]*)$/u;
const TERMINAL_CHAR = /[.!?。！？…]/u;
const LATIN_OR_DIGIT_BEFORE_APOS = /[\p{Script=Latin}\p{N}]/u;
const LATIN_AFTER_APOS = /[\p{Script=Latin}]/u;
const WORD_CHAR_BEFORE_OPEN_QUOTE = /[\p{L}\p{N}]/u;
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
// Stop URLs before whitespace, angle/paren delimiters, and CJK / fullwidth characters & punctuation
const URL_PATTERN = /https?:\/\/[^\s<>()\u3000-\u303f\uff00-\uffef\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
const URL_TRAILING_PUNCT = /[.,!?;:]+$/u;
const MD_LINK_DEST_PATTERN = /\]\(([^)\r\n]+)\)/gu;
const DOTTED_NUMBER_OR_VERSION_PATTERN = /\b[vV]?\d+(?:\.\d+)+\b/gu;
// Require at least one letter or digit in each dotted segment so Markdown `_em._` / `__bold.__` are not matched
const DOTTED_IDENTIFIER_PATTERN = /\b[\p{L}_][\p{L}\p{N}_]*(?:\.(?:_*[\p{L}\p{N}][\p{L}\p{N}_]*))+\b/gu;
const PAIR_OPEN_TO_CLOSE = {
    "(": ")",
    "[": "]",
    "{": "}",
    "（": "）",
    "【": "】",
    "「": "」",
    "『": "』",
    "《": "》",
    "“": "”",
    "‘": "’"
};
const PAIR_CLOSERS = new Set(Object.values(PAIR_OPEN_TO_CLOSE));
const MAX_SENTENCE_SCOPE_LENGTH = 16384;
function isIntrawordApostrophe(text, idx) {
    if (idx <= 0 || idx + 1 >= text.length)
        return false;
    return LATIN_OR_DIGIT_BEFORE_APOS.test(text[idx - 1]) && LATIN_AFTER_APOS.test(text[idx + 1]);
}
function collectProtectedSpans(context, scope, scopeText) {
    const spans = [];
    const inlineCodeSpans = [];
    const pushGlobal = (from, to) => {
        if (to <= scope.from || from >= scope.to)
            return;
        spans.push({
            from: Math.max(0, from - scope.from),
            to: Math.min(scopeText.length, to - scope.from)
        });
    };
    for (const span of getDocumentInlineCodeSpans(context)) {
        if (span.to <= scope.from || span.from >= scope.to)
            continue;
        const relFrom = Math.max(0, span.from - scope.from);
        const relTo = Math.min(scopeText.length, span.to - scope.from);
        const relContentTo = Math.max(relFrom, Math.min(relTo, span.contentTo - scope.from));
        spans.push({ from: relFrom, to: relTo });
        inlineCodeSpans.push({ from: relFrom, to: relTo, contentTo: relContentTo });
    }
    for (const comment of getDocumentObsidianComments(context)) {
        pushGlobal(comment.from, comment.to);
    }
    for (const latex of getDocumentLatexRanges(context)) {
        pushGlobal(latex.from, latex.to);
    }
    URL_PATTERN.lastIndex = 0;
    let urlMatch;
    while ((urlMatch = URL_PATTERN.exec(scopeText)) !== null) {
        const trimmed = urlMatch[0].replace(URL_TRAILING_PUNCT, "");
        if (trimmed.length > 0) {
            spans.push({ from: urlMatch.index, to: urlMatch.index + trimmed.length });
        }
    }
    for (const pattern of [
        MD_LINK_DEST_PATTERN,
        DOTTED_NUMBER_OR_VERSION_PATTERN,
        DOTTED_IDENTIFIER_PATTERN
    ]) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(scopeText)) !== null) {
            if (match[0].length > 0) {
                spans.push({ from: match.index, to: match.index + match[0].length });
            }
        }
    }
    if (spans.length <= 1)
        return { protectedSpans: spans, inlineCodeSpans };
    spans.sort((a, b) => a.from - b.from || a.to - b.to);
    const merged = [spans[0]];
    for (let i = 1; i < spans.length; i += 1) {
        const prev = merged[merged.length - 1];
        const next = spans[i];
        if (next.from <= prev.to) {
            prev.to = Math.max(prev.to, next.to);
        }
        else {
            merged.push(next);
        }
    }
    return { protectedSpans: merged, inlineCodeSpans };
}
function isSplitInProtectedSpan(spans, pos) {
    let low = 0;
    let high = spans.length - 1;
    while (low <= high) {
        const mid = (low + high) >>> 1;
        const span = spans[mid];
        if (pos <= span.from) {
            high = mid - 1;
        }
        else if (pos >= span.to) {
            low = mid + 1;
        }
        else {
            return true;
        }
    }
    return false;
}
function findInlineCodeEndingSplit(scopeText, inlineCodeSpans, splitPos) {
    for (let i = 0; i < inlineCodeSpans.length; i += 1) {
        const span = inlineCodeSpans[i];
        if (splitPos < span.from)
            break;
        if (splitPos > span.from && splitPos <= span.contentTo) {
            // Allow split when terminal punctuation sits immediately before closing backtick(s)
            // (e.g. "Run `code.` Next sentence."), leaving internal dots like "`a. b`" protected
            let afterPunct = splitPos;
            while (afterPunct < span.contentTo && isInlineWhitespace(scopeText[afterPunct])) {
                afterPunct += 1;
            }
            if (afterPunct !== span.contentTo)
                return null;
            const beforeChar = scopeText[splitPos - 1];
            if (!beforeChar || !TERMINAL_CHAR.test(beforeChar))
                return null;
            let nextPos = span.to;
            while (nextPos < scopeText.length && CLOSING_TRAILERS.has(scopeText[nextPos])) {
                nextPos += 1;
            }
            let lookahead = nextPos;
            while (lookahead < scopeText.length &&
                (INLINE_MARKER_CHARS.has(scopeText[lookahead]) || CLOSING_TRAILERS.has(scopeText[lookahead]))) {
                lookahead += 1;
            }
            if (lookahead < scopeText.length &&
                !isWhitespace(scopeText[lookahead]) &&
                !CJK_CHAR.test(scopeText[lookahead])) {
                return null;
            }
            while (nextPos < scopeText.length && isInlineWhitespace(scopeText[nextPos])) {
                nextPos += 1;
            }
            return nextPos;
        }
    }
    return null;
}
function collectFallbackSplits(scopeText) {
    const splits = [];
    const len = scopeText.length;
    for (let i = 0; i < len; i += 1) {
        const ch = scopeText[i];
        if (ch === "\n") {
            splits.push(i + 1);
            continue;
        }
        const isCjkTerm = ch === "。" || ch === "！" || ch === "？" || ch === "；" || ch === "…";
        const isAsciiTerm = ch === "." || ch === "!" || ch === "?";
        if (!isCjkTerm && !isAsciiTerm)
            continue;
        // Consume repeated terminal punctuation (e.g. "...", "?!", "！！")
        let end = i + 1;
        while (end < len &&
            (scopeText[end] === "." ||
                scopeText[end] === "!" ||
                scopeText[end] === "?" ||
                scopeText[end] === "。" ||
                scopeText[end] === "！" ||
                scopeText[end] === "？" ||
                scopeText[end] === "…")) {
            end += 1;
        }
        // Consume immediately following closing quotes/brackets
        while (end < len && CLOSING_TRAILERS.has(scopeText[end])) {
            end += 1;
        }
        if (isAsciiTerm) {
            // Look past any closing Markdown inline formatting markers (e.g. `**bold.** Next.`)
            // before checking whether ASCII terminal punctuation is followed by whitespace / CJK / EOF
            let lookahead = end;
            while (lookahead < len && (INLINE_MARKER_CHARS.has(scopeText[lookahead]) || CLOSING_TRAILERS.has(scopeText[lookahead]))) {
                lookahead += 1;
            }
            if (lookahead < len && !isWhitespace(scopeText[lookahead]) && !CJK_CHAR.test(scopeText[lookahead])) {
                i = end - 1;
                continue;
            }
        }
        // Consume trailing inline whitespace so split boundary matches Intl.Segmenter style
        while (end < len && isInlineWhitespace(scopeText[end])) {
            end += 1;
        }
        splits.push(end);
        i = end - 1;
    }
    return splits;
}
function collectRawSplits(scopeText) {
    const splitSet = new Set();
    const segmenter = getSentenceSegmenter();
    if (segmenter) {
        for (const seg of segmenter.segment(scopeText)) {
            const end = seg.index + seg.segment.length;
            if (end > 0 && end < scopeText.length) {
                splitSet.add(end);
            }
        }
    }
    else {
        for (const pos of collectFallbackSplits(scopeText)) {
            if (pos > 0 && pos < scopeText.length) {
                splitSet.add(pos);
            }
        }
    }
    // Always add Chinese fullwidth semicolon `；` boundaries (Intl.Segmenter does not break on `；`)
    for (let i = 0; i < scopeText.length; i += 1) {
        if (scopeText[i] !== "；")
            continue;
        let end = i + 1;
        while (end < scopeText.length && CLOSING_TRAILERS.has(scopeText[end])) {
            end += 1;
        }
        while (end < scopeText.length && isInlineWhitespace(scopeText[end])) {
            end += 1;
        }
        if (end > 0 && end < scopeText.length) {
            splitSet.add(end);
        }
    }
    return [...splitSet].sort((a, b) => a - b);
}
function countMarkerOccurrences(text, from, to, marker) {
    let count = 0;
    let pos = from;
    while (pos + marker.length <= to) {
        const idx = text.indexOf(marker, pos);
        if (idx === -1 || idx + marker.length > to)
            break;
        count += 1;
        pos = idx + marker.length;
    }
    return count;
}
function hasNonWhitespaceFrom(text, from) {
    for (let i = from; i < text.length; i += 1) {
        if (!isWhitespace(text[i]))
            return true;
    }
    return false;
}
function buildLastCloserIndex(scopeText, protectedSpans) {
    const lastIndex = new Map();
    let spanIdx = 0;
    for (let i = 0; i < scopeText.length; i += 1) {
        while (spanIdx < protectedSpans.length && protectedSpans[spanIdx].to <= i) {
            spanIdx += 1;
        }
        if (spanIdx < protectedSpans.length && protectedSpans[spanIdx].from <= i) {
            i = protectedSpans[spanIdx].to - 1;
            continue;
        }
        const ch = scopeText[i];
        if (ch === '"') {
            lastIndex.set(ch, i);
        }
        else if (ch === "'") {
            if (!isIntrawordApostrophe(scopeText, i))
                lastIndex.set(ch, i);
        }
        else if (ch === "’") {
            if (!isIntrawordApostrophe(scopeText, i))
                lastIndex.set(ch, i);
        }
        else if (PAIR_CLOSERS.has(ch)) {
            lastIndex.set(ch, i);
        }
    }
    return lastIndex;
}
function splitScopeIntoSentences(scopeText, protectedSpans, inlineCodeSpans) {
    if (scopeText.length === 0)
        return [];
    const rawSplits = collectRawSplits(scopeText);
    if (rawSplits.length === 0) {
        let start = 0;
        let end = scopeText.length;
        while (start < end && isWhitespace(scopeText[start]))
            start += 1;
        while (end > start && isWhitespace(scopeText[end - 1]))
            end -= 1;
        return start < end ? [{ from: start, to: end }] : [];
    }
    const lastCloserIndex = buildLastCloserIndex(scopeText, protectedSpans);
    const sentences = [];
    let segStart = 0;
    // Incremental O(N) pair/quote balance tracker across segStart..scanPos
    const balanceStack = [];
    let inDoubleQuote = false;
    let inSingleQuote = false;
    let scanPos = 0;
    let spanIdx = 0;
    const advanceBalanceTo = (targetPos) => {
        while (scanPos < targetPos) {
            while (spanIdx < protectedSpans.length && protectedSpans[spanIdx].to <= scanPos) {
                spanIdx += 1;
            }
            if (spanIdx < protectedSpans.length && protectedSpans[spanIdx].from <= scanPos) {
                scanPos = Math.min(targetPos, protectedSpans[spanIdx].to);
                continue;
            }
            const ch = scopeText[scanPos];
            if (ch === '"') {
                inDoubleQuote = !inDoubleQuote;
            }
            else if (ch === "'") {
                if (!isIntrawordApostrophe(scopeText, scanPos)) {
                    if (inSingleQuote ||
                        scanPos === 0 ||
                        !WORD_CHAR_BEFORE_OPEN_QUOTE.test(scopeText[scanPos - 1])) {
                        inSingleQuote = !inSingleQuote;
                    }
                }
            }
            else if (PAIR_OPEN_TO_CLOSE[ch]) {
                balanceStack.push(PAIR_OPEN_TO_CLOSE[ch]);
            }
            else if (PAIR_CLOSERS.has(ch)) {
                if (ch === "’" && isIntrawordApostrophe(scopeText, scanPos)) {
                    scanPos += 1;
                    continue;
                }
                if (balanceStack.length > 0 && balanceStack[balanceStack.length - 1] === ch) {
                    balanceStack.pop();
                }
            }
            scanPos += 1;
        }
    };
    const hasPendingUnclosedPair = (splitPos) => {
        if (inDoubleQuote && (lastCloserIndex.get('"') ?? -1) >= splitPos)
            return true;
        if (inSingleQuote && (lastCloserIndex.get("'") ?? -1) >= splitPos)
            return true;
        for (let i = balanceStack.length - 1; i >= 0; i -= 1) {
            if ((lastCloserIndex.get(balanceStack[i]) ?? -1) >= splitPos)
                return true;
        }
        return false;
    };
    for (let idx = 0; idx < rawSplits.length; idx += 1) {
        let splitPos = rawSplits[idx];
        if (splitPos <= segStart || splitPos >= scopeText.length)
            continue;
        // 1. Never split inside inline code, comments, LaTeX, URLs, versions, or dotted identifiers,
        //    except when terminal punctuation sits right before an inline code closing backtick
        if (isSplitInProtectedSpan(protectedSpans, splitPos)) {
            const codeEndSplit = findInlineCodeEndingSplit(scopeText, inlineCodeSpans, splitPos);
            if (codeEndSplit === null || codeEndSplit >= scopeText.length)
                continue;
            splitPos = codeEndSplit;
        }
        // 2. Pull any immediately following Markdown inline closing markers (e.g. `**bold.** Next.`)
        //    or closing quote/bracket trailers attached without whitespace onto the current sentence
        let pulled = true;
        while (pulled && splitPos < scopeText.length) {
            pulled = false;
            for (const marker of INLINE_MARKERS) {
                if (scopeText.startsWith(marker, splitPos)) {
                    if (countMarkerOccurrences(scopeText, segStart, splitPos, marker) % 2 === 1) {
                        splitPos += marker.length;
                        while (splitPos < scopeText.length && isInlineWhitespace(scopeText[splitPos])) {
                            splitPos += 1;
                        }
                        pulled = true;
                        break;
                    }
                }
            }
            if (!pulled && CLOSING_TRAILERS.has(scopeText[splitPos])) {
                const prevChar = scopeText[splitPos - 1];
                if (prevChar && !isWhitespace(prevChar)) {
                    splitPos += 1;
                    while (splitPos < scopeText.length && isInlineWhitespace(scopeText[splitPos])) {
                        splitPos += 1;
                    }
                    pulled = true;
                }
            }
        }
        if (splitPos >= scopeText.length)
            break;
        // 3. Check newline splits: merge soft-wrapped lines unless line before \n ends with terminal punctuation
        if (scopeText[splitPos - 1] === "\n") {
            let beforeNewline = splitPos - 1;
            while (beforeNewline > segStart &&
                (scopeText[beforeNewline - 1] === "\r" || isInlineWhitespace(scopeText[beforeNewline - 1]))) {
                beforeNewline -= 1;
            }
            const lineSegment = scopeText.slice(segStart, beforeNewline);
            if (!TERMINAL_PUNCTUATION_END.test(lineSegment)) {
                continue;
            }
        }
        // 4. Trim trailing whitespace on the candidate sentence to inspect its ending token
        let trimmedEnd = splitPos;
        while (trimmedEnd > segStart && isWhitespace(scopeText[trimmedEnd - 1])) {
            trimmedEnd -= 1;
        }
        const candidateBefore = scopeText.slice(segStart, trimmedEnd);
        // Avoid splitting on common abbreviations or single-letter initials
        if (KNOWN_ABBREVIATION_END.test(candidateBefore) ||
            (SINGLE_INITIAL_END.test(candidateBefore) && hasNonWhitespaceFrom(scopeText, splitPos))) {
            continue;
        }
        // 5. Avoid splitting in the middle of a balanced quote or bracket pair (incremental O(N))
        advanceBalanceTo(splitPos);
        if (hasPendingUnclosedPair(splitPos)) {
            continue;
        }
        // Emit trimmed sentence span
        let trimmedStart = segStart;
        while (trimmedStart < trimmedEnd && isWhitespace(scopeText[trimmedStart])) {
            trimmedStart += 1;
        }
        if (trimmedStart < trimmedEnd) {
            sentences.push({ from: trimmedStart, to: trimmedEnd });
        }
        segStart = splitPos;
        balanceStack.length = 0;
        inDoubleQuote = false;
        inSingleQuote = false;
        scanPos = splitPos;
    }
    // Final trailing segment
    let finalStart = segStart;
    let finalEnd = scopeText.length;
    while (finalStart < finalEnd && isWhitespace(scopeText[finalStart]))
        finalStart += 1;
    while (finalEnd > finalStart && isWhitespace(scopeText[finalEnd - 1]))
        finalEnd -= 1;
    if (finalStart < finalEnd) {
        sentences.push({ from: finalStart, to: finalEnd });
    }
    return sentences;
}
function findEnclosingQuotedScopes(scopeText, relRange, protectedSpans) {
    const results = [];
    const stack = [];
    let doubleQuoteOpenEnd = -1;
    let singleQuoteOpenEnd = -1;
    let spanIdx = 0;
    for (let i = 0; i < scopeText.length; i += 1) {
        while (spanIdx < protectedSpans.length && protectedSpans[spanIdx].to <= i) {
            spanIdx += 1;
        }
        if (spanIdx < protectedSpans.length && protectedSpans[spanIdx].from <= i) {
            i = protectedSpans[spanIdx].to - 1;
            continue;
        }
        const ch = scopeText[i];
        if (ch === '"') {
            if (doubleQuoteOpenEnd === -1) {
                doubleQuoteOpenEnd = i + 1;
            }
            else {
                const inner = { from: doubleQuoteOpenEnd, to: i };
                if (inner.from < inner.to && rangeContains(inner, relRange)) {
                    results.push(inner);
                }
                doubleQuoteOpenEnd = -1;
            }
            continue;
        }
        if (ch === "'") {
            if (isIntrawordApostrophe(scopeText, i))
                continue;
            if (singleQuoteOpenEnd === -1) {
                if (i === 0 || !WORD_CHAR_BEFORE_OPEN_QUOTE.test(scopeText[i - 1])) {
                    singleQuoteOpenEnd = i + 1;
                }
            }
            else {
                const inner = { from: singleQuoteOpenEnd, to: i };
                if (inner.from < inner.to && rangeContains(inner, relRange)) {
                    results.push(inner);
                }
                singleQuoteOpenEnd = -1;
            }
            continue;
        }
        const expectedClose = PAIR_OPEN_TO_CLOSE[ch];
        if (expectedClose) {
            stack.push({ close: expectedClose, openEnd: i + 1 });
        }
        else if (PAIR_CLOSERS.has(ch)) {
            if (ch === "’" && isIntrawordApostrophe(scopeText, i))
                continue;
            for (let s = stack.length - 1; s >= 0; s -= 1) {
                if (stack[s].close === ch) {
                    const entry = stack[s];
                    stack.length = s;
                    const inner = { from: entry.openEnd, to: i };
                    if (inner.from < inner.to && rangeContains(inner, relRange)) {
                        results.push(inner);
                    }
                    break;
                }
            }
        }
    }
    return sortRangesInnermostFirst(results);
}
/**
 * Finds sentence ranges containing `range` within `scope`, sorted innermost-first.
 * Handles both outer sentences and inner sentences inside multi-sentence quotes/brackets.
 */
function findContainingSentenceRanges(context, range, scope, includeSingleSentence = false) {
    if (scope.from >= scope.to || !rangeContains(scope, range))
        return [];
    if (scope.to - scope.from > MAX_SENTENCE_SCOPE_LENGTH)
        return [];
    const scopeText = context.text.slice(scope.from, scope.to);
    if (scopeText.trim().length === 0)
        return [];
    const relRange = {
        from: range.from - scope.from,
        to: range.to - scope.from
    };
    const { protectedSpans, inlineCodeSpans } = collectProtectedSpans(context, scope, scopeText);
    const candidates = [];
    const outerSentences = splitScopeIntoSentences(scopeText, protectedSpans, inlineCodeSpans);
    if (outerSentences.length > 1 || (includeSingleSentence && outerSentences.length === 1)) {
        for (const s of outerSentences) {
            if (rangeContains(s, relRange)) {
                candidates.push({ from: scope.from + s.from, to: scope.from + s.to });
                break;
            }
        }
    }
    // Also check inner sentences inside multi-sentence quotes/brackets (e.g. `他说：“第一句。第二句。”然后走了。`)
    const enclosingQuotes = findEnclosingQuotedScopes(scopeText, relRange, protectedSpans);
    for (const q of enclosingQuotes) {
        const subText = scopeText.slice(q.from, q.to);
        const subProtected = [];
        for (const sp of protectedSpans) {
            if (sp.to <= q.from || sp.from >= q.to)
                continue;
            subProtected.push({
                from: Math.max(0, sp.from - q.from),
                to: Math.min(subText.length, sp.to - q.from)
            });
        }
        const subInlineCode = [];
        for (const sp of inlineCodeSpans) {
            if (sp.to <= q.from || sp.from >= q.to)
                continue;
            const relFrom = Math.max(0, sp.from - q.from);
            const relTo = Math.min(subText.length, sp.to - q.from);
            subInlineCode.push({
                from: relFrom,
                to: relTo,
                contentTo: Math.max(relFrom, Math.min(relTo, sp.contentTo - q.from))
            });
        }
        const subSentences = splitScopeIntoSentences(subText, subProtected, subInlineCode);
        if (subSentences.length > 1) {
            const subRel = {
                from: relRange.from - q.from,
                to: relRange.to - q.from
            };
            for (const s of subSentences) {
                if (rangeContains(s, subRel)) {
                    candidates.push({
                        from: scope.from + q.from + s.from,
                        to: scope.from + q.from + s.to
                    });
                    break;
                }
            }
        }
    }
    return sortRangesInnermostFirst(candidates);
}

function clampCandidateToScope(candidate, scope, current) {
    if (!candidate || !scope || !rangeContains(scope, current))
        return candidate;
    if (rangeContains(scope, candidate))
        return candidate;
    const from = Math.max(candidate.from, scope.from);
    const to = Math.min(candidate.to, scope.to);
    if (from >= to)
        return null;
    const clamped = { from, to };
    if (!rangeContains(clamped, current) || (clamped.from === current.from && clamped.to === current.to)) {
        return null;
    }
    return clamped;
}
function pushContainerInlineCandidates(candidates, pairRanges, sentenceRanges, wordRun, current) {
    const innermostSentence = sentenceRanges.length > 0 ? sentenceRanges[0] : null;
    if (!innermostSentence) {
        candidates.push(...pairRanges);
        candidates.push(wordRun);
        return;
    }
    const pairsInsideSentence = pairRanges.filter((pair) => rangeContains(innermostSentence, pair));
    const outerPairsAndSentences = sortRangesInnermostFirst([
        ...pairRanges.filter((pair) => !rangeContains(innermostSentence, pair)),
        ...sentenceRanges
    ]);
    candidates.push(...pairsInsideSentence);
    candidates.push(clampCandidateToScope(wordRun, innermostSentence, current));
    candidates.push(...outerPairsAndSentences);
}
function isParagraphBoundaryLine(context, lineIndex, rules) {
    if (lineIndex < 0 || lineIndex >= context.lines.length)
        return true;
    return (isBlankLine(context.lines[lineIndex].text) ||
        isLineInsideFence(context.fences, lineIndex) ||
        isLineInsideFrontmatter(context.frontmatter, lineIndex) ||
        headingLevelAt(context, lineIndex) !== null ||
        (rules.pairs && isLineObsidianCommentDelimiter(context, lineIndex)) ||
        (rules.blockquote && getDocumentBlockquoteStructure(context).lineInfos[lineIndex] !== null) ||
        (rules.table && getDocumentTableStructure(context).lineToRow[lineIndex] !== null));
}
function isStandaloneBlankLine(context, lineIndex) {
    if (lineIndex < 0 || lineIndex >= context.lines.length)
        return false;
    return (isBlankLine(context.lines[lineIndex].text) &&
        !isLineInsideFence(context.fences, lineIndex) &&
        !isLineInsideFrontmatter(context.frontmatter, lineIndex));
}
function expandParagraph(context, range, rules) {
    const { text, lines } = context;
    if (lines.length === 0)
        return null;
    const startLine = lineNumberAt(text, range.from, lines);
    const endOffset = range.to > range.from ? range.to - 1 : range.from;
    const endLine = lineNumberAt(text, endOffset, lines);
    let allBlank = true;
    let hasBoundary = false;
    for (let lineIndex = startLine; lineIndex <= endLine; lineIndex += 1) {
        const insideFenceOrFm = isLineInsideFence(context.fences, lineIndex) ||
            isLineInsideFrontmatter(context.frontmatter, lineIndex);
        const blank = isBlankLine(lines[lineIndex].text);
        const standaloneBlank = blank && !insideFenceOrFm;
        if (!standaloneBlank)
            allBlank = false;
        if (blank ||
            insideFenceOrFm ||
            headingLevelAt(context, lineIndex) !== null ||
            (rules.pairs && isLineObsidianCommentDelimiter(context, lineIndex)) ||
            (rules.blockquote && getDocumentBlockquoteStructure(context).lineInfos[lineIndex] !== null) ||
            (rules.table && getDocumentTableStructure(context).lineToRow[lineIndex] !== null)) {
            hasBoundary = true;
        }
        if (!allBlank && hasBoundary)
            return null;
    }
    if (allBlank) {
        let first = startLine;
        let last = endLine;
        while (first > 0 && isStandaloneBlankLine(context, first - 1))
            first -= 1;
        while (last + 1 < lines.length && isStandaloneBlankLine(context, last + 1))
            last += 1;
        const to = last + 1 < lines.length ? lines[last + 1].start : lines[last].end;
        return { from: lines[first].start, to };
    }
    if (hasBoundary)
        return null;
    let first = startLine;
    let last = endLine;
    while (first > 0 && !isParagraphBoundaryLine(context, first - 1, rules))
        first -= 1;
    while (last + 1 < lines.length && !isParagraphBoundaryLine(context, last + 1, rules)) {
        last += 1;
    }
    return { from: lines[first].start, to: lines[last].end };
}
function expandSelection(text, selection, inputRules = DEFAULT_RULES, sharedContext, inputOptions = DEFAULT_SELECTION_OPTIONS) {
    const rules = normalizeSelectionRules(inputRules);
    const options = normalizeSelectionOptions(inputOptions);
    const customPairs = rules.pairs ? parseCustomPairs(options.customPairs) : [];
    const current = normalizeRange(getSelectionRange(selection), text.length);
    const context = sharedContext && sharedContext.text === text ? sharedContext : createDocumentContext(text);
    const candidates = [];
    const cursor = current.from;
    const fenceContext = rules.code ? findContainingFenceContext(context, current) : null;
    const frontmatterInfo = !fenceContext && context.frontmatter && rangeContains(context.frontmatter.range, current)
        ? getFrontmatterExpansionInfo(context, current)
        : null;
    const latexRanges = rules.latex && !fenceContext && !frontmatterInfo
        ? findContainingLatexRanges(context, current)
        : [];
    const lineIndex = lineNumberAt(text, clamp(current.from, 0, text.length), context.lines);
    const currentLine = context.lines[lineIndex];
    const tableStructure = rules.table && !fenceContext && !frontmatterInfo ? getDocumentTableStructure(context) : null;
    const tableInfo = tableStructure && tableStructure.lineToRow[lineIndex]
        ? getTableExpansionRanges(context, tableStructure, current)
        : null;
    const listStructure = rules.list && !fenceContext && !frontmatterInfo ? getDocumentListStructure(context) : null;
    const listItemIndex = listStructure ? listStructure.lineToItemIndex[lineIndex] : null;
    const listItem = listStructure && listItemIndex !== null ? listStructure.items[listItemIndex] : null;
    const blockquoteStructure = rules.blockquote && !fenceContext && !frontmatterInfo
        ? getDocumentBlockquoteStructure(context)
        : null;
    const blockquoteLineInfo = blockquoteStructure ? blockquoteStructure.lineInfos[lineIndex] : null;
    const headings = rules.heading ? getDocumentHeadings(context) : [];
    const headingIdx = rules.heading ? findHeadingIndexAtOrBefore(headings, lineIndex) : -1;
    const isOnHeadingLine = headingIdx !== -1 && headings[headingIdx].line === lineIndex;
    const multilineCommentRanges = rules.pairs && !fenceContext && !frontmatterInfo
        ? findContainingMultilineObsidianCommentRanges(context, current)
        : [];
    const headingRanges = [];
    for (let idx = headingIdx; idx !== -1; idx = headings[idx].parentIndex) {
        const heading = headings[idx];
        if (options.headingTrailingBlankLines === "exclude") {
            if (rangeContains(heading.trimmedRange, current)) {
                headingRanges.push(heading.trimmedRange);
            }
            else {
                headingRanges.push(heading.range);
            }
        }
        else if (options.headingTrailingBlankLines === "two-stage") {
            if (heading.trimmedRange.to < heading.range.to &&
                rangeContains(heading.trimmedRange, current)) {
                headingRanges.push(heading.trimmedRange);
            }
            headingRanges.push(heading.range);
        }
        else {
            headingRanges.push(heading.range);
        }
    }
    if (current.from === current.to) {
        candidates.push(expandWord(text, cursor, context.lineGraphemes, rules.subword));
    }
    if (fenceContext) {
        const codeScope = fenceContext.contentRange ?? fenceContext.range;
        if (rules.subword && current.from !== current.to) {
            const wordRun = expandWordRun(text, current, context.lineGraphemes);
            if (wordRun && rangeContains(codeScope, wordRun)) {
                candidates.push(wordRun);
            }
        }
        let codePairs;
        if (customPairs.length > 0) {
            const scan = scanCodePairs(text, current, codeScope, fenceContext.language, true);
            const claimedCustomSpans = [];
            const customCodeRanges = addCustomPairRanges(text, codeScope, current, customPairs, scan.skippedSpans, claimedCustomSpans);
            const containingStringInner = scan.stringInnerScopes.find((inner) => rangeContains(inner, current));
            if (containingStringInner) {
                customCodeRanges.push(...addCustomPairRanges(text, containingStringInner, current, customPairs));
            }
            claimedCustomSpans.sort((a, b) => a.from - b.from || a.to - b.to);
            const mergedClaimed = [];
            for (const span of claimedCustomSpans) {
                const last = mergedClaimed[mergedClaimed.length - 1];
                if (last && span.from <= last.to) {
                    last.to = Math.max(last.to, span.to);
                }
                else {
                    mergedClaimed.push({ from: span.from, to: span.to });
                }
            }
            const isOffsetClaimed = (offset) => {
                let low = 0;
                let high = mergedClaimed.length - 1;
                while (low <= high) {
                    const mid = (low + high) >>> 1;
                    const span = mergedClaimed[mid];
                    if (offset < span.from) {
                        high = mid - 1;
                    }
                    else if (offset >= span.to) {
                        low = mid + 1;
                    }
                    else {
                        return true;
                    }
                }
                return false;
            };
            codePairs = [...scan.ranges, ...customCodeRanges];
            for (const bp of scan.bracketPairs) {
                if (!isOffsetClaimed(bp.openPos) && !isOffsetClaimed(bp.closePos)) {
                    pushPairWithInner(codePairs, bp.openPos, bp.openPos + 1, bp.closePos, bp.closePos + 1, current);
                }
            }
            sortRangesInnermostFirst(codePairs);
        }
        else {
            codePairs = addCodePairRanges(text, current, codeScope, fenceContext.language);
        }
        const codeLine = getCodeLineRange(text, current);
        const inlinePairs = codeLine
            ? codePairs.filter((pair) => rangeContains(codeLine, pair))
            : codePairs;
        const multilinePairs = codeLine
            ? codePairs.filter((pair) => !rangeContains(codeLine, pair))
            : [];
        candidates.push(...inlinePairs);
        candidates.push(codeLine);
        candidates.push(...multilinePairs);
        if (fenceContext.contentRange)
            candidates.push(fenceContext.contentRange);
        candidates.push(fenceContext.range);
    }
    else if (frontmatterInfo) {
        if (current.from !== current.to &&
            frontmatterInfo.inlineScope &&
            rangeContains(frontmatterInfo.inlineScope, current)) {
            if (rules.subword) {
                const wordRun = expandWordRun(text, current, context.lineGraphemes);
                if (wordRun && rangeContains(frontmatterInfo.inlineScope, wordRun)) {
                    candidates.push(wordRun);
                }
            }
            if (rules.pairs) {
                candidates.push(...addSurroundingPairRanges(text, current, true, frontmatterInfo.inlineScope, false, false, undefined, undefined, customPairs));
            }
            candidates.push(expandWordRun(text, current, context.lineGraphemes));
        }
        candidates.push(...frontmatterInfo.ranges);
    }
    else if (latexRanges.length > 0) {
        const latexScope = latexRanges[latexRanges.length - 1];
        if (rules.subword && current.from !== current.to) {
            const wordRun = expandWordRun(text, current, context.lineGraphemes);
            if (wordRun && rangeContains(latexScope, wordRun)) {
                candidates.push(wordRun);
            }
        }
        candidates.push(...sortRangesInnermostFirst([
            ...(rules.pairs
                ? addSurroundingPairRanges(text, current, false, latexScope, true, true, undefined, undefined, customPairs)
                : []),
            ...latexRanges
        ]));
        const tableRanges = tableInfo && tableInfo.ranges.some((range) => rangeContains(range, current))
            ? tableInfo.ranges
            : [];
        const listRanges = listStructure && listItem
            ? getListExpansionRanges(context, listStructure, current, rules)
            : [];
        const quoteRanges = blockquoteStructure && blockquoteLineInfo
            ? getBlockquoteExpansionRanges(context, blockquoteStructure, current)
            : [];
        const containerRanges = [];
        if (tableRanges.length > 0)
            containerRanges.push(...tableRanges);
        if (listRanges.some((range) => rangeContains(range, current))) {
            containerRanges.push(...listRanges);
        }
        if (quoteRanges.some((range) => rangeContains(range, current))) {
            containerRanges.push(...quoteRanges);
        }
        if (containerRanges.length > 0) {
            candidates.push(...sortRangesInnermostFirst([...containerRanges, ...multilineCommentRanges]));
        }
        else if (rules.line) {
            candidates.push(getCodeLineRange(text, current));
            candidates.push(expandParagraph(context, current, rules));
        }
    }
    else if (tableInfo && tableInfo.ranges.some((range) => rangeContains(range, current))) {
        if (current.from !== current.to &&
            tableInfo.cell?.contentRange &&
            rangeContains(tableInfo.cell.contentRange, current)) {
            const cellScope = tableInfo.cell.contentRange;
            if (rules.subword) {
                const wordRun = expandWordRun(text, current, context.lineGraphemes);
                if (wordRun && rangeContains(cellScope, wordRun)) {
                    candidates.push(wordRun);
                }
            }
            const cellPairs = rules.pairs
                ? addSurroundingPairRanges(text, current, true, cellScope, false, true, getDocumentInlineCodeSpans(context), getDocumentObsidianComments(context), customPairs)
                : [];
            const cellSentences = rules.sentence
                ? findContainingSentenceRanges(context, current, cellScope)
                : [];
            pushContainerInlineCandidates(candidates, cellPairs, cellSentences, expandWordRun(text, current, context.lineGraphemes), current);
        }
        const tableBlockCandidates = [...tableInfo.ranges, ...multilineCommentRanges];
        if (blockquoteStructure && tableInfo.table.quoteDepth > 0) {
            tableBlockCandidates.push(...getBlockquoteBlockRangesForLine(context, blockquoteStructure, lineIndex, current));
        }
        if (listStructure && listItem) {
            tableBlockCandidates.push(...getListExpansionRanges(context, listStructure, current, rules).filter((r) => rangeContains(r, current)));
        }
        candidates.push(...sortRangesInnermostFirst(tableBlockCandidates));
    }
    else if (listStructure && listItem && currentLine) {
        const listRanges = getListExpansionRanges(context, listStructure, current, rules);
        if (listRanges.some((range) => rangeContains(range, current))) {
            if (current.from !== current.to) {
                const startLine = context.lines[listItem.startLine];
                const itemEndLineIndex = getItemEndLineIndex(text, listItem, current, context.lines);
                const itemEndLine = context.lines[itemEndLineIndex];
                const itemContentScope = {
                    from: startLine.start + listItem.contentStart,
                    to: itemEndLine.end
                };
                if (rangeContains(itemContentScope, current)) {
                    if (rules.subword) {
                        const wordRun = expandWordRun(text, current, context.lineGraphemes);
                        if (wordRun && rangeContains(itemContentScope, wordRun)) {
                            candidates.push(wordRun);
                        }
                    }
                    const itemPairs = rules.pairs
                        ? addSurroundingPairRanges(text, current, true, itemContentScope, true, true, getDocumentInlineCodeSpans(context), getDocumentObsidianComments(context), customPairs)
                        : [];
                    const itemSentences = rules.sentence
                        ? findContainingSentenceRanges(context, current, itemContentScope)
                        : [];
                    pushContainerInlineCandidates(candidates, itemPairs, itemSentences, expandWordRun(text, current, context.lineGraphemes), current);
                }
            }
            const combinedListRanges = [...listRanges, ...multilineCommentRanges];
            if (blockquoteStructure && blockquoteLineInfo) {
                combinedListRanges.push(...getBlockquoteExpansionRanges(context, blockquoteStructure, current));
            }
            candidates.push(...(combinedListRanges.length > listRanges.length
                ? sortRangesInnermostFirst(combinedListRanges)
                : listRanges));
        }
        else {
            if (rules.pairs && current.from !== current.to) {
                const containingSpan = getDocumentInlineCodeSpans(context).find((span) => rangeContains(span, current));
                if (containingSpan) {
                    candidates.push(...addSurroundingPairRanges(text, current, true, containingSpan, false, true, [containingSpan], undefined, customPairs));
                }
            }
            if (rules.line) {
                candidates.push(getCodeLineRange(text, current));
                candidates.push(expandParagraph(context, current, rules));
            }
        }
    }
    else if (blockquoteStructure && blockquoteLineInfo && currentLine) {
        const blockquoteRanges = getBlockquoteExpansionRanges(context, blockquoteStructure, current);
        if (blockquoteRanges.some((range) => rangeContains(range, current))) {
            const multilineQuoteSentences = [];
            if (current.from !== current.to) {
                const lineContentScope = getBlockquoteLineContentScope(context, blockquoteStructure, lineIndex);
                if (rules.subword && lineContentScope && rangeContains(lineContentScope, current)) {
                    const wordRun = expandWordRun(text, current, context.lineGraphemes);
                    if (wordRun && rangeContains(lineContentScope, wordRun)) {
                        candidates.push(wordRun);
                    }
                }
                const quotePairScope = getBlockquoteParagraphScope(context, blockquoteStructure, lineIndex, (idx) => (rules.table && tableStructure?.lineToRow[idx] !== null) ||
                    (rules.pairs &&
                        isLineObsidianCommentDelimiter(context, idx, blockquoteStructure.lineInfos[idx]?.prefixLength ?? 0)));
                const quotePairs = rules.pairs && quotePairScope && rangeContains(quotePairScope, current)
                    ? addSurroundingPairRanges(text, current, true, quotePairScope, true, true, getDocumentInlineCodeSpans(context), getDocumentObsidianComments(context), customPairs)
                    : [];
                const singleLineQuoteSentences = [];
                if (rules.sentence && quotePairScope) {
                    const quoteFirstLine = lineNumberAt(text, quotePairScope.from, context.lines);
                    const quoteSentenceScope = {
                        from: context.lines[quoteFirstLine].start,
                        to: quotePairScope.to
                    };
                    if (rangeContains(quoteSentenceScope, current)) {
                        const rawQuoteSentences = findContainingSentenceRanges(context, current, quoteSentenceScope);
                        for (const rawSentence of rawQuoteSentences) {
                            const sStartLine = lineNumberAt(text, rawSentence.from, context.lines);
                            const sEndLine = lineNumberAt(text, Math.max(rawSentence.from, rawSentence.to - 1), context.lines);
                            const sInfo = blockquoteStructure.lineInfos[sStartLine];
                            const contentStart = sInfo
                                ? context.lines[sStartLine].start + sInfo.prefixLength
                                : rawSentence.from;
                            let trimmedContentStart = contentStart;
                            while (trimmedContentStart < rawSentence.to &&
                                isInlineWhitespace(text[trimmedContentStart])) {
                                trimmedContentStart += 1;
                            }
                            if (sStartLine === sEndLine) {
                                const adjusted = {
                                    from: Math.max(rawSentence.from, trimmedContentStart),
                                    to: rawSentence.to
                                };
                                if (adjusted.from < adjusted.to && rangeContains(adjusted, current)) {
                                    singleLineQuoteSentences.push(adjusted);
                                }
                            }
                            else {
                                const startsAtLineBeginning = rawSentence.from <= trimmedContentStart;
                                const adjusted = {
                                    from: startsAtLineBeginning
                                        ? context.lines[sStartLine].start
                                        : rawSentence.from,
                                    to: rawSentence.to
                                };
                                if (adjusted.from < adjusted.to && rangeContains(adjusted, current)) {
                                    multilineQuoteSentences.push(adjusted);
                                }
                            }
                        }
                    }
                }
                const wordRun = lineContentScope && rangeContains(lineContentScope, current)
                    ? expandWordRun(text, current, context.lineGraphemes)
                    : null;
                pushContainerInlineCandidates(candidates, quotePairs, sortRangesInnermostFirst(singleLineQuoteSentences), wordRun, current);
            }
            const combinedQuoteRanges = [
                ...blockquoteRanges,
                ...multilineQuoteSentences,
                ...multilineCommentRanges
            ];
            candidates.push(...(combinedQuoteRanges.length > blockquoteRanges.length
                ? sortRangesInnermostFirst(combinedQuoteRanges)
                : blockquoteRanges));
        }
        else {
            if (rules.pairs && current.from !== current.to) {
                const containingSpan = getDocumentInlineCodeSpans(context).find((span) => rangeContains(span, current));
                if (containingSpan) {
                    candidates.push(...addSurroundingPairRanges(text, current, true, containingSpan, false, true, [containingSpan], undefined, customPairs));
                }
            }
            if (rules.line) {
                candidates.push(getCodeLineRange(text, current));
                candidates.push(expandParagraph(context, current, rules));
            }
        }
    }
    else if (isOnHeadingLine && currentLine) {
        const headingLineScope = { from: currentLine.start, to: currentLine.end };
        if (rangeContains(headingLineScope, current)) {
            if (current.from !== current.to) {
                if (rules.subword) {
                    const wordRun = expandWordRun(text, current, context.lineGraphemes);
                    if (wordRun && rangeContains(headingLineScope, wordRun)) {
                        candidates.push(wordRun);
                    }
                }
                const headingPairs = rules.pairs
                    ? addSurroundingPairRanges(text, current, true, headingLineScope, true, true, getDocumentInlineCodeSpans(context), getDocumentObsidianComments(context), customPairs)
                    : [];
                let headingSentences = [];
                if (rules.sentence) {
                    const prefixMatch = currentLine.text.match(/^ {0,3}#{1,6}[ \t]+/u);
                    const headingTextScope = {
                        from: currentLine.start + (prefixMatch ? prefixMatch[0].length : 0),
                        to: currentLine.end
                    };
                    if (rangeContains(headingTextScope, current)) {
                        headingSentences = findContainingSentenceRanges(context, current, headingTextScope);
                    }
                }
                pushContainerInlineCandidates(candidates, headingPairs, headingSentences, expandWordRun(text, current, context.lineGraphemes), current);
            }
            candidates.push(headingLineScope);
        }
        else if (rules.line) {
            candidates.push(getCodeLineRange(text, current));
            candidates.push(expandParagraph(context, current, rules));
        }
    }
    else {
        const paragraphRange = expandParagraph(context, current, rules);
        const endOffset = current.to > current.from ? current.to - 1 : current.from;
        const isSingleLine = lineNumberAt(text, endOffset, context.lines) === lineIndex;
        const codeLineRange = rules.line ? getCodeLineRange(text, current) : null;
        const multilineSentenceCandidates = [];
        if (current.from !== current.to && (paragraphRange !== null || isSingleLine)) {
            const paragraphScope = paragraphRange ??
                (currentLine ? { from: currentLine.start, to: currentLine.end } : { from: 0, to: text.length });
            if (rules.subword) {
                const wordRun = expandWordRun(text, current, context.lineGraphemes);
                if (wordRun && rangeContains(paragraphScope, wordRun)) {
                    candidates.push(wordRun);
                }
            }
            const pairRanges = rules.pairs
                ? addSurroundingPairRanges(text, current, true, paragraphScope, true, true, getDocumentInlineCodeSpans(context), getDocumentObsidianComments(context), customPairs)
                : [];
            const sentenceRanges = rules.sentence
                ? findContainingSentenceRanges(context, current, paragraphScope, !rules.line)
                : [];
            const innermostSentence = sentenceRanges.length > 0 ? sentenceRanges[0] : null;
            const pairsInsideSentence = innermostSentence
                ? pairRanges.filter((pair) => rangeContains(innermostSentence, pair))
                : pairRanges;
            const outerPairsAndSentences = innermostSentence
                ? sortRangesInnermostFirst([
                    ...pairRanges.filter((pair) => !rangeContains(innermostSentence, pair)),
                    ...sentenceRanges
                ])
                : [];
            candidates.push(...pairsInsideSentence);
            candidates.push(clampCandidateToScope(expandAdjacentBoundaries(text, current, rules, context.lineGraphemes), innermostSentence, current));
            candidates.push(clampCandidateToScope(expandBoundaryRun(text, current, rules, context.lineGraphemes), innermostSentence, current));
            candidates.push(clampCandidateToScope(expandWordRun(text, current, context.lineGraphemes), innermostSentence, current));
            candidates.push(clampCandidateToScope(expandToken(text, current, rules, context.lineGraphemes), innermostSentence, current));
            for (const item of outerPairsAndSentences) {
                if (!codeLineRange || rangeContains(codeLineRange, item)) {
                    candidates.push(item);
                }
                else {
                    multilineSentenceCandidates.push(item);
                }
            }
        }
        if (codeLineRange) {
            candidates.push(codeLineRange);
        }
        const blockCandidates = [...multilineSentenceCandidates];
        if (rules.line && paragraphRange) {
            blockCandidates.push(paragraphRange);
        }
        if (multilineCommentRanges.length > 0) {
            blockCandidates.push(...multilineCommentRanges);
        }
        if (blockCandidates.length > 0) {
            candidates.push(...sortRangesInnermostFirst(blockCandidates));
        }
        if (listStructure) {
            candidates.push(...getContainingListRangesForNonItemLine(context, listStructure, current));
        }
    }
    if (multilineCommentRanges.length > 0) {
        candidates.push(...multilineCommentRanges);
    }
    if (headingRanges.length > 0) {
        candidates.push(...headingRanges);
    }
    if (context.frontmatter) {
        if (rangeContains(context.frontmatter.range, current)) {
            candidates.push(context.frontmatter.range);
        }
        else if (context.frontmatter.bodyRange && rangeContains(context.frontmatter.bodyRange, current)) {
            candidates.push(context.frontmatter.bodyRange);
        }
    }
    candidates.push(expandDocument(text));
    const seen = new Set();
    for (const candidate of candidates) {
        if (!candidate)
            continue;
        const normalized = normalizeRange(candidate, text.length);
        const key = `${normalized.from}:${normalized.to}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        if (rangeContains(normalized, current) && (normalized.from !== current.from || normalized.to !== current.to)) {
            return normalized;
        }
    }
    return current;
}

const MAX_REPLAY_STEPS = 32;
const SEED_SCAN_LIMIT = 256;
function snapOffLowSurrogate(text, offset, min) {
    if (offset > min && offset < text.length) {
        const code = text.charCodeAt(offset);
        if (code >= 0xdc00 && code <= 0xdfff) {
            return offset - 1;
        }
    }
    return offset;
}
function collectSeedOffsets(text, range) {
    const seeds = [];
    const pushUnique = (offset) => {
        const safe = snapOffLowSurrogate(text, offset, range.from);
        if (safe >= range.from && safe < range.to && !seeds.includes(safe)) {
            seeds.push(safe);
        }
    };
    // 1. First non-underscore word character inside range (skips leading syntax markers like **, __, [[, -, >, |, {{)
    const scanEnd = Math.min(range.to, range.from + SEED_SCAN_LIMIT);
    for (let pos = range.from; pos < scanEnd;) {
        const cp = getCodePointAt(text, pos);
        if (!cp)
            break;
        if (isWord(cp) && cp !== "_") {
            pushUnique(pos);
            break;
        }
        pos += cp.length;
    }
    // 2. Midpoint inside range (reaches body of callouts, fenced blocks, multi-line containers, empty-word pairs)
    const mid = Math.floor((range.from + range.to) / 2);
    pushUnique(mid);
    // 3. First non-underscore word character near midpoint if midpoint landed on whitespace/punctuation
    const midScanEnd = Math.min(range.to, mid + SEED_SCAN_LIMIT);
    for (let pos = mid; pos < midScanEnd;) {
        const cp = getCodePointAt(text, pos);
        if (!cp)
            break;
        if (isWord(cp) && cp !== "_") {
            pushUnique(pos);
            break;
        }
        pos += cp.length;
    }
    return seeds;
}
function isTrivialSingleSymbolPeel(text, outer, inner) {
    if (outer.to - outer.from !== 2 || inner.to - inner.from !== 1)
        return false;
    const cp = getCodePointAt(text, inner.from);
    return cp.length > 0 && !isWord(cp);
}
/**
 * Peels inward by one structural layer strictly contained inside `selection`
 * when no expansion history exists. Returns `null` if no smaller structural
 * range can be found (signaling the caller to collapse to `head`).
 */
function shrinkSelection(text, selection, inputRules = DEFAULT_RULES, sharedContext, inputOptions = DEFAULT_SELECTION_OPTIONS) {
    const current = normalizeRange(getSelectionRange(selection), text.length);
    if (current.to - current.from <= 1)
        return null;
    const baseRules = normalizeSelectionRules(inputRules);
    // Disable intermediate whitespace/punctuation boundary expansion during structured shrink
    // replay so shrinking never lands on ragged boundary fragments like "(a) + (" or "foo ".
    const rules = {
        ...baseRules,
        whitespace: false,
        punctuation: false
    };
    const options = normalizeSelectionOptions(inputOptions);
    const customPairs = baseRules.pairs ? parseCustomPairs(options.customPairs) : [];
    const context = sharedContext && sharedContext.text === text ? sharedContext : createDocumentContext(text);
    const candidates = [];
    const pushCandidate = (candidate) => {
        if (!candidate)
            return;
        if (candidate.from >= candidate.to)
            return;
        if (!rangeContains(current, candidate))
            return;
        if (candidate.from === current.from && candidate.to === current.to)
            return;
        if (isTrivialSingleSymbolPeel(text, current, candidate))
            return;
        candidates.push(candidate);
    };
    // 1. Peel single trailing line break (e.g. Cmd+L line selection) unless multiple trailing
    //    newlines are present (in which case outer whitespace / trimmed heading range peels cleanly).
    if (text[current.to - 1] === "\n") {
        const withoutNewlineEnd = current.to - 2 >= current.from && text[current.to - 2] === "\r"
            ? current.to - 2
            : current.to - 1;
        if (withoutNewlineEnd > current.from && text[withoutNewlineEnd - 1] !== "\n") {
            pushCandidate({ from: current.from, to: withoutNewlineEnd });
        }
    }
    const trimmed = trimOuterWhitespace(text, current);
    if (trimmed.from < trimmed.to && (trimmed.from > current.from || trimmed.to < current.to)) {
        pushCandidate(trimmed);
    }
    // 2. Direct matched-pair outer peeling in prose (handles underscore emphasis like `__bold__`,
    //    `_italic_`, `___both___`, `__a b__`, and word-char custom pairs that `expandWord` treats as a single word).
    //    Skip Markdown emphasis peeling inside fenced code blocks, LaTeX math, and YAML frontmatter.
    const seeds = collectSeedOffsets(text, current);
    const insideNonProseBlock = (baseRules.code && findContainingFenceContext(context, current) !== null) ||
        (context.frontmatter !== null && rangeContains(context.frontmatter.range, current)) ||
        (baseRules.latex && findContainingLatexRanges(context, current).length > 0);
    if (baseRules.pairs && current.to - current.from > 2 && !insideNonProseBlock) {
        const probeOffset = snapOffLowSurrogate(text, Math.floor((current.from + current.to) / 2), current.from);
        const probeEnd = Math.min(current.to, probeOffset + Math.max(1, getCodePointAt(text, probeOffset).length));
        const pairRanges = addSurroundingPairRanges(text, { from: probeOffset, to: probeEnd }, true, current, false, true, getDocumentInlineCodeSpans(context), getDocumentObsidianComments(context), customPairs);
        const hasExactOuterPair = pairRanges.some((r) => r.from === current.from && r.to === current.to);
        if (hasExactOuterPair) {
            for (const r of pairRanges) {
                if (r.from > current.from && r.to < current.to) {
                    pushCandidate(r);
                }
            }
        }
    }
    // 3. Replay expandSelection from interior seeds to find the exact largest structural layer inside `current`
    for (const seed of seeds) {
        let state = { anchor: seed, head: seed };
        let lastInside = null;
        let reachedExactCurrent = false;
        for (let step = 0; step < MAX_REPLAY_STEPS; step += 1) {
            const next = expandSelection(text, state, rules, context, options);
            if (next.from === state.anchor && next.to === state.head)
                break;
            if (next.from === current.from && next.to === current.to) {
                reachedExactCurrent = true;
                break;
            }
            if (!rangeContains(current, next)) {
                break;
            }
            lastInside = next;
            state = { anchor: next.from, head: next.to };
        }
        if (lastInside) {
            if (reachedExactCurrent) {
                pushCandidate(lastInside);
            }
            else {
                // When replay escaped a partial manual selection (e.g. "foo bar"), avoid returning a
                // dangling whitespace-padded fragment like "foo " if trimming yields a clean inner token.
                const cleanInside = trimOuterWhitespace(text, lastInside);
                pushCandidate(cleanInside.from < cleanInside.to ? cleanInside : lastInside);
            }
        }
    }
    if (candidates.length === 0)
        return null;
    // Pick the largest strictly-contained structural range, breaking length ties in favor of
    // strictly interior ranges (e.g. `a b` over `__a` inside `__a b__`).
    candidates.sort((left, right) => {
        const lengthDiff = right.to - right.from - (left.to - left.from);
        if (lengthDiff !== 0)
            return lengthDiff;
        const leftInterior = left.from > current.from && left.to < current.to ? 1 : 0;
        const rightInterior = right.from > current.from && right.to < current.to ? 1 : 0;
        if (rightInterior !== leftInterior)
            return rightInterior - leftInterior;
        return left.from - right.from;
    });
    return candidates[0];
}

function createEditorAdapter(editor) {
    return {
        getText: () => editor.getValue(),
        getSelections: () => {
            let cachedLines = null;
            const posToOffset = (pos) => {
                if (typeof editor.posToOffset === "function") {
                    return editor.posToOffset(pos);
                }
                if (cachedLines === null) {
                    cachedLines = getLines(editor.getValue());
                }
                return positionToOffsetFromLines(cachedLines, pos);
            };
            const raw = typeof editor.listSelections === "function" ? editor.listSelections() : [];
            if (raw.length > 0) {
                return raw.map((selection) => ({
                    anchor: posToOffset(selection.anchor),
                    head: posToOffset(selection.head)
                }));
            }
            return [
                {
                    anchor: posToOffset(editor.getCursor("anchor")),
                    head: posToOffset(editor.getCursor("head"))
                }
            ];
        },
        setSelections: (selections) => {
            if (selections.length === 0)
                return;
            let cachedFallback = null;
            const offsetToPos = (offset) => {
                if (typeof editor.offsetToPos === "function") {
                    return editor.offsetToPos(offset);
                }
                if (cachedFallback === null) {
                    const text = editor.getValue();
                    cachedFallback = { lines: getLines(text), textLength: text.length };
                }
                return offsetToPositionFromLines(cachedFallback.lines, cachedFallback.textLength, offset);
            };
            if (selections.length === 1 || typeof editor.setSelections !== "function") {
                const primary = selections[0];
                editor.setSelection(offsetToPos(primary.anchor), offsetToPos(primary.head));
                return;
            }
            editor.setSelections(selections.map((selection) => ({
                anchor: offsetToPos(selection.anchor),
                head: offsetToPos(selection.head)
            })));
        }
    };
}

function snapshotsEqual(left, right) {
    if (left.length !== right.length)
        return false;
    for (let index = 0; index < left.length; index += 1) {
        const leftRange = getSelectionRange(left[index]);
        const rightRange = getSelectionRange(right[index]);
        if (leftRange.from !== rightRange.from || leftRange.to !== rightRange.to) {
            return false;
        }
    }
    return true;
}
function isClampedFullDocumentMatch(text, expected, actual, context) {
    if (expected.length !== 1 || actual.length !== 1)
        return false;
    const expectedRange = getSelectionRange(expected[0]);
    const actualRange = getSelectionRange(actual[0]);
    const bodyRange = context && context.text === text
        ? context.frontmatter?.bodyRange ?? null
        : getDocumentBodyRange(text);
    const expectedIsFullDoc = expectedRange.from === 0 && expectedRange.to === text.length;
    const expectedIsFullBody = bodyRange !== null &&
        expectedRange.from === bodyRange.from &&
        expectedRange.to === bodyRange.to;
    if (!expectedIsFullDoc && !expectedIsFullBody)
        return false;
    const actualReachesEnd = actualRange.to >= Math.max(0, text.length - 1);
    const actualStartsAtDocOrBody = actualRange.from === 0 || (bodyRange !== null && actualRange.from === bodyRange.from);
    return actualReachesEnd && actualStartsAtDocOrBody && actualRange.from < actualRange.to;
}
function collapseSelections(selections) {
    return selections.map((selection) => ({
        anchor: selection.head,
        head: selection.head
    }));
}
function ensureEditorHistory(existing, text, current) {
    const existingContext = existing?.text === text && existing.context?.text === text ? existing.context : undefined;
    const existingTop = existing?.snapshots.at(-1);
    if (!existing ||
        existing.text !== text ||
        !existingTop ||
        (!snapshotsEqual(existingTop, current) &&
            !isClampedFullDocumentMatch(text, existingTop, current, existingContext))) {
        return existingContext
            ? { text, snapshots: [current], context: existingContext }
            : { text, snapshots: [current] };
    }
    return existing;
}
function expandWithHistory(existing, adapter, rules, options = getDefaultSelectionOptions()) {
    const text = adapter.getText();
    const current = adapter.getSelections();
    if (current.length === 0) {
        return existing ?? { text, snapshots: [] };
    }
    const history = ensureEditorHistory(existing, text, current);
    const context = history.context && history.context.text === text
        ? history.context
        : createDocumentContext(text);
    history.context = context;
    const next = current.map((selection) => {
        const nextRange = expandSelection(text, selection, rules, context, options);
        return selection.anchor <= selection.head
            ? { anchor: nextRange.from, head: nextRange.to }
            : { anchor: nextRange.to, head: nextRange.from };
    });
    adapter.setSelections(next);
    // Read back the actual selection applied by the editor (handles Live Preview / Properties
    // clamping and automatic merging of overlapping multi-cursor selections).
    const applied = adapter.getSelections();
    const recorded = applied.length > 0 ? applied : next;
    const previous = history.snapshots.at(-1);
    if (!previous || !snapshotsEqual(previous, recorded)) {
        history.snapshots.push(recorded);
    }
    return history;
}
function shrinkWithoutHistory(text, current, history, rules, options) {
    if (!options.structuredShrink || !current.some((s) => Math.abs(s.head - s.anchor) > 1)) {
        return { next: collapseSelections(current), context: history.context };
    }
    const context = history.context && history.context.text === text
        ? history.context
        : createDocumentContext(text);
    const next = current.map((selection) => {
        const shrunk = shrinkSelection(text, selection, rules, context, options);
        if (!shrunk) {
            return { anchor: selection.head, head: selection.head };
        }
        return selection.anchor <= selection.head
            ? { anchor: shrunk.from, head: shrunk.to }
            : { anchor: shrunk.to, head: shrunk.from };
    });
    return { next, context };
}
function shrinkWithHistory(existing, adapter, rules = getDefaultSelectionRules(), inputOptions = getDefaultSelectionOptions()) {
    const text = adapter.getText();
    const current = adapter.getSelections();
    if (current.length === 0) {
        return existing ?? { text, snapshots: [] };
    }
    const options = normalizeSelectionOptions(inputOptions);
    const history = ensureEditorHistory(existing, text, current);
    if (history.snapshots.length <= 1) {
        const { next, context } = shrinkWithoutHistory(text, current, history, rules, options);
        adapter.setSelections(next);
        const applied = adapter.getSelections();
        const recorded = applied.length > 0 ? applied : next;
        return context
            ? { text, snapshots: [recorded], context }
            : { text, snapshots: [recorded] };
    }
    // Pop current snapshot and find the most recent distinct prior snapshot
    history.snapshots.pop();
    let target = null;
    while (history.snapshots.length > 0) {
        const candidate = history.snapshots[history.snapshots.length - 1];
        if (!snapshotsEqual(candidate, current)) {
            target = candidate;
            break;
        }
        history.snapshots.pop();
    }
    if (!target) {
        const { next, context } = shrinkWithoutHistory(text, current, history, rules, options);
        adapter.setSelections(next);
        const applied = adapter.getSelections();
        const recorded = applied.length > 0 ? applied : next;
        return context
            ? { text, snapshots: [recorded], context }
            : { text, snapshots: [recorded] };
    }
    adapter.setSelections(target);
    const applied = adapter.getSelections();
    if (applied.length > 0 && history.snapshots.length > 0) {
        history.snapshots[history.snapshots.length - 1] = applied;
    }
    return history;
}

const en = {
    commands: {
        expandSelection: "Expand selection",
        shrinkSelection: "Shrink selection"
    },
    rules: {
        whitespace: { name: "Whitespace", description: "Treat consecutive spaces, line breaks, and tabs as expansion boundaries." },
        punctuation: { name: "Punctuation and symbols", description: "Treat adjacent punctuation and symbols as intermediate expansion boundaries." },
        pairs: { name: "Pairs and inline syntax", description: "Expand inner-then-outer across paired brackets, quotes, links, embeds, comments, tags, and Markdown inline formatting." },
        subword: { name: "Subwords (CamelCase / snake_case)", description: "Select individual subwords inside CamelCase, PascalCase, and snake_case identifiers before expanding to the full word." },
        sentence: { name: "Sentences", description: "Expand to the enclosing sentence before expanding to the full line or paragraph." },
        line: { name: "Paragraphs and lines", description: "Expand to the current line, then to consecutive paragraphs." },
        list: { name: "List hierarchy", description: "Within a list, expand through list-item content and then the current list block." },
        blockquote: { name: "Blockquotes and callouts", description: "Expand through blockquote line content, callout body, and nested blockquote blocks." },
        table: { name: "Tables", description: "Within a Markdown table, expand through cell content, cell with pipes, table row, and full table." },
        code: { name: "Code blocks", description: "Use IDE-style expansion inside fenced code blocks, including the whole code block." },
        latex: { name: "LaTeX", description: "Recognize inline math, \\(...\\), \\[...\\], and $...$." },
        heading: { name: "Heading hierarchy", description: "Expand the current heading, then the content under that heading." }
    },
    settings: {
        heading: "Expansion rules",
        advancedHeading: "Advanced behavior",
        descriptionName: "About",
        description: "Expand and shrink selection commands appear in Obsidian's Hotkeys settings. The rules below affect their expansion order.",
        aliases: ["Expansion rules", "Selection range"],
        structuredShrink: "Structured shrink without history",
        structuredShrinkDescription: "When shrinking a manual selection with no expansion history, peel inward by one structural layer before collapsing to the cursor.",
        headingTrailingBlankLines: "Heading section trailing blank lines",
        headingTrailingBlankLinesDescription: "Choose whether expanding a heading section includes blank lines before the next heading.",
        headingTrailingBlankLinesOptions: {
            include: "Include trailing blank lines (default)",
            exclude: "Exclude trailing blank lines",
            "two-stage": "Two-stage (exclude first, then include)"
        },
        customPairs: "Custom paired delimiters",
        customPairsDescription: "Additional delimiter pairs separated by commas or newlines (e.g. <...>, {{...}}, ::...::, <%...%>).",
        customPairsPlaceholder: "<...>, {{...}}, ::...::",
        resetHistory: "Reset expansion history",
        resetHistoryDescription: "Clear the expansion history for the current editor.",
        resetButton: "Reset"
    },
    notices: {
        expansionHistoryReset: "Expansion history reset."
    }
};
const zhCn = {
    commands: {
        expandSelection: "扩选文本",
        shrinkSelection: "缩选文本"
    },
    rules: {
        whitespace: { name: "空白字符", description: "将连续空格、换行和制表符作为扩选边界。" },
        punctuation: { name: "标点和符号", description: "将相邻标点与符号作为中间扩选边界。" },
        pairs: { name: "成对符号与行内语法", description: "由内到外扩选成对括号、引号、链接、双链嵌入、注释、嵌套标签及 Markdown 行内格式。" },
        subword: { name: "子词（CamelCase / snake_case）", description: "在驼峰与下划线标识符中先选中单个子词，再扩选到完整标识符。" },
        sentence: { name: "句子层级", description: "在扩选到整行或整段之前，先选中当前所在的句子。" },
        line: { name: "段落和整行", description: "扩选到当前行，再扩选到连续的段落。" },
        list: { name: "列表层级", description: "在列表中依次扩选列表项内容、当前列表块。" },
        blockquote: { name: "引用块与 Callout", description: "在引用块与 Obsidian Callout 中依次扩选行内容、Callout 正文及嵌套引用块。" },
        table: { name: "表格", description: "在 Markdown 表格中依次扩选单元格内容、含竖线单元格、表格行与完整表格。" },
        code: { name: "代码段", description: "在 fenced code block 内按 IDE 风格扩选，并支持整个代码段。" },
        latex: { name: "LaTeX", description: "识别行级数学环境、\\(...\\)、\\[...\\] 和 $...$。" },
        heading: { name: "标题层级", description: "在标题中扩选当前标题，再扩选到该标题的内容区域。" }
    },
    settings: {
        heading: "扩选规则",
        advancedHeading: "高级行为",
        descriptionName: "说明",
        description: "扩选和缩选命令会出现在 Obsidian 的快捷键设置中。下面的规则会影响扩选顺序。",
        aliases: ["扩选规则", "选择范围"],
        structuredShrink: "无历史时结构化缩选",
        structuredShrinkDescription: "对手动选中的文本直接执行缩选且无扩选历史时，先向内剥离一层结构，再在无更小结构时折叠回光标。",
        headingTrailingBlankLines: "标题章节尾部空行策略",
        headingTrailingBlankLinesDescription: "控制扩选标题章节时是否包含下一个标题之前的尾部空行。",
        headingTrailingBlankLinesOptions: {
            include: "包含尾部空行（默认）",
            exclude: "不包含尾部空行",
            "two-stage": "两段式（先不含尾部空行，再包含）"
        },
        customPairs: "自定义成对定界符",
        customPairsDescription: "使用逗号或换行分隔额外的成对符号（例如 <...>、{{...}}、::...::、<%...%>）。",
        customPairsPlaceholder: "<...>, {{...}}, ::...::",
        resetHistory: "重置扩选历史",
        resetHistoryDescription: "清除当前编辑器中的扩选层级记录。",
        resetButton: "重置"
    },
    notices: {
        expansionHistoryReset: "已重置扩选历史"
    }
};
const zhTw = {
    commands: {
        expandSelection: "擴大選取文字",
        shrinkSelection: "縮小選取文字"
    },
    rules: {
        whitespace: { name: "空白字元", description: "將連續空格、換行與定位字元作為擴大選取邊界。" },
        punctuation: { name: "標點與符號", description: "將相鄰標點與符號作為中間擴大選取邊界。" },
        pairs: { name: "成對符號與行內語法", description: "由內到外擴大選取成對括號、引號、連結、雙向連結嵌入、註解、巢狀標籤與 Markdown 行內格式。" },
        subword: { name: "子詞（CamelCase / snake_case）", description: "在駝峰與底線識別字中先選取單一子詞，再擴大到完整識別字。" },
        sentence: { name: "句子層級", description: "在擴大到整行或整段之前，先選取目前所在的句子。" },
        line: { name: "段落與整行", description: "先擴大選取到目前這一行，再擴大到連續段落。" },
        list: { name: "清單層級", description: "在清單中依序擴大選取清單項目內容與目前清單區塊。" },
        blockquote: { name: "引用區塊與 Callout", description: "在引用區塊與 Obsidian Callout 中依序擴大選取行內容、Callout 正文與巢狀引用區塊。" },
        table: { name: "表格", description: "在 Markdown 表格中依序擴大選取儲存格內容、含直線儲存格、表格列與完整表格。" },
        code: { name: "程式碼區塊", description: "在圍欄程式碼區塊內依 IDE 風格擴大選取，並支援整個程式碼區塊。" },
        latex: { name: "LaTeX", description: "辨識行內數學公式、\\(...\\)、\\[...\\] 與 $...$。" },
        heading: { name: "標題層級", description: "在標題中先選取目前標題，再擴大到該標題的內容區域。" }
    },
    settings: {
        heading: "擴大選取規則",
        advancedHeading: "進階行為",
        descriptionName: "說明",
        description: "擴大選取與縮小選取命令會出現在 Obsidian 的快速鍵設定中。下方規則會影響擴大選取順序。",
        aliases: ["擴大選取規則", "選取範圍"],
        structuredShrink: "無紀錄時結構化縮小選取",
        structuredShrinkDescription: "對手動選取的文字直接縮小選取且無擴大紀錄時，先向內剝離一層結構，無更小結構時再摺疊回游標。",
        headingTrailingBlankLines: "標題章節尾端空行策略",
        headingTrailingBlankLinesDescription: "控制擴大選取標題章節時是否包含下一個標題之前的尾端空行。",
        headingTrailingBlankLinesOptions: {
            include: "包含尾端空行（預設）",
            exclude: "不包含尾端空行",
            "two-stage": "兩段式（先不含尾端空行，再包含）"
        },
        customPairs: "自訂成對定界符號",
        customPairsDescription: "使用逗號或換行分隔額外的成對符號（例如 <...>、{{...}}、::...::、<%...%>）。",
        customPairsPlaceholder: "<...>, {{...}}, ::...::",
        resetHistory: "重設擴大選取紀錄",
        resetHistoryDescription: "清除目前編輯器中的擴大選取層級紀錄。",
        resetButton: "重設"
    },
    notices: {
        expansionHistoryReset: "已重設擴大選取紀錄。"
    }
};
const SIMPLIFIED_CHINESE_REGIONS = new Set(["cn", "sg", "my"]);
const TRADITIONAL_CHINESE_REGIONS = new Set(["tw", "hk", "mo"]);
function getLocaleStringsForLanguage(rawLanguage) {
    const normalized = (typeof rawLanguage === "string" ? rawLanguage : "").trim().toLowerCase().replace(/_/g, "-");
    if (!normalized) {
        return en;
    }
    const [primary, ...rest] = normalized.split("-").filter(Boolean);
    if (primary !== "zh") {
        return en;
    }
    // Stop before BCP-47 singleton extension / private-use subtags (e.g. "-u-", "-x-").
    const coreSubtags = [];
    for (const subtag of rest) {
        if (subtag.length === 1) {
            break;
        }
        coreSubtags.push(subtag);
    }
    if (coreSubtags.length === 0) {
        return zhCn;
    }
    // Explicit BCP-47 script subtag takes precedence over region subtag.
    if (coreSubtags.includes("hant")) {
        return zhTw;
    }
    if (coreSubtags.includes("hans")) {
        return zhCn;
    }
    if (coreSubtags.some((subtag) => TRADITIONAL_CHINESE_REGIONS.has(subtag))) {
        return zhTw;
    }
    if (coreSubtags.some((subtag) => SIMPLIFIED_CHINESE_REGIONS.has(subtag))) {
        return zhCn;
    }
    return en;
}

function getLocaleStrings() {
    const language = typeof obsidian.getLanguage === "function" ? obsidian.getLanguage() : "en";
    return getLocaleStringsForLanguage(language);
}

class QuickExpandSelectionSettingTab extends obsidian.PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }
    getSettingDefinitions() {
        const strings = getLocaleStrings();
        const defaults = getDefaultSelectionRules();
        const optionDefaults = getDefaultSelectionOptions();
        const ruleKeys = Object.keys(defaults);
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
                                type: "toggle",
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
                            type: "toggle",
                            key: "structuredShrink",
                            defaultValue: optionDefaults.structuredShrink
                        }
                    },
                    {
                        name: strings.settings.headingTrailingBlankLines,
                        desc: strings.settings.headingTrailingBlankLinesDescription,
                        aliases: strings.settings.aliases,
                        control: {
                            type: "dropdown",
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
                            type: "textarea",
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
    getControlValue(key) {
        const rule = this.getRuleKey(key);
        if (rule) {
            return this.plugin.settings.rules[rule] ?? getDefaultSelectionRules()[rule];
        }
        const optionDefaults = getDefaultSelectionOptions();
        if (key === "structuredShrink") {
            return this.plugin.settings.structuredShrink ?? optionDefaults.structuredShrink;
        }
        if (key === "headingTrailingBlankLines") {
            return (this.plugin.settings.headingTrailingBlankLines ??
                optionDefaults.headingTrailingBlankLines);
        }
        if (key === "customPairs") {
            return this.plugin.settings.customPairs ?? optionDefaults.customPairs;
        }
        return undefined;
    }
    async setControlValue(key, value) {
        const rule = this.getRuleKey(key);
        if (rule) {
            if (typeof value !== "boolean")
                return;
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
    display() {
        const strings = getLocaleStrings();
        const defaults = getDefaultSelectionRules();
        const optionDefaults = getDefaultSelectionOptions();
        const ruleKeys = Object.keys(defaults);
        const { containerEl } = this;
        containerEl.empty();
        new obsidian.Setting(containerEl)
            .setName(strings.settings.heading)
            .setHeading();
        containerEl.createEl("p", {
            text: strings.settings.description,
            cls: "setting-item-description"
        });
        ruleKeys.forEach((key) => {
            const description = strings.rules[key];
            new obsidian.Setting(containerEl)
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
        new obsidian.Setting(containerEl)
            .setName(strings.settings.advancedHeading)
            .setHeading();
        new obsidian.Setting(containerEl)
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
        new obsidian.Setting(containerEl)
            .setName(strings.settings.headingTrailingBlankLines)
            .setDesc(strings.settings.headingTrailingBlankLinesDescription)
            .addDropdown((dropdown) => {
            dropdown
                .addOptions(strings.settings.headingTrailingBlankLinesOptions)
                .setValue(this.plugin.settings.headingTrailingBlankLines ??
                optionDefaults.headingTrailingBlankLines)
                .onChange(async (value) => {
                if (!isHeadingTrailingBlankLinesStrategy(value))
                    return;
                this.plugin.settings.headingTrailingBlankLines = value;
                await this.plugin.saveSettings();
            });
        });
        new obsidian.Setting(containerEl)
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
        new obsidian.Setting(containerEl)
            .setName(strings.settings.resetHistory)
            .setDesc(strings.settings.resetHistoryDescription)
            .addButton((button) => {
            button.setButtonText(strings.settings.resetButton).onClick(() => {
                this.plugin.clearSelectionHistory();
            });
        });
    }
    getRuleKey(key) {
        const prefix = "rules.";
        if (!key.startsWith(prefix))
            return null;
        const rule = key.slice(prefix.length);
        return Object.prototype.hasOwnProperty.call(getDefaultSelectionRules(), rule) ? rule : null;
    }
}

const DEFAULT_SETTINGS = {
    rules: getDefaultSelectionRules(),
    ...getDefaultSelectionOptions()
};
class QuickExpandSelectionPlugin extends obsidian.Plugin {
    constructor() {
        super(...arguments);
        this.settings = {
            rules: getDefaultSelectionRules(),
            ...getDefaultSelectionOptions()
        };
        this.historyByEditor = new WeakMap();
    }
    async onload() {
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
    onunload() {
        // WeakMap history is released with its editor instances.
    }
    async onExternalSettingsChange() {
        await this.loadSettings();
    }
    async loadSettings() {
        const saved = (await this.loadData());
        this.settings = {
            ...DEFAULT_SETTINGS,
            ...normalizeSelectionOptions(saved),
            rules: normalizeSelectionRules(saved?.rules)
        };
    }
    async saveSettings() {
        await this.saveData(this.settings);
    }
    clearSelectionHistory() {
        this.historyByEditor = new WeakMap();
        new obsidian.Notice(getLocaleStrings().notices.expansionHistoryReset);
    }
    getSelectionOptions() {
        return {
            structuredShrink: this.settings.structuredShrink,
            headingTrailingBlankLines: this.settings.headingTrailingBlankLines,
            customPairs: this.settings.customPairs
        };
    }
    createAdapter(editor) {
        return createEditorAdapter(editor);
    }
    expand(editor) {
        const adapter = this.createAdapter(editor);
        const updated = expandWithHistory(this.historyByEditor.get(editor), adapter, this.settings.rules, this.getSelectionOptions());
        this.historyByEditor.set(editor, updated);
    }
    shrink(editor) {
        const adapter = this.createAdapter(editor);
        const updated = shrinkWithHistory(this.historyByEditor.get(editor), adapter, this.settings.rules, this.getSelectionOptions());
        this.historyByEditor.set(editor, updated);
    }
}

module.exports = QuickExpandSelectionPlugin;
