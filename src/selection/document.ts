import type { DocumentContext, FrontmatterContext, LineInfo, TextRange } from "./types";
import { getLines } from "./utils";
import { parseFenceContexts } from "./code";

const FRONTMATTER_OPEN = /^---\s*$/u;
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)\s*$/u;

export function parseFrontmatter(lines: LineInfo[], textLength: number): FrontmatterContext | null {
  if (lines.length < 2 || !FRONTMATTER_OPEN.test(lines[0].text)) return null;
  for (let index = 1; index < lines.length; index += 1) {
    if (FRONTMATTER_CLOSE.test(lines[index].text)) {
      const range = { from: 0, to: lines[index].end };
      const bodyRange =
        index + 1 < lines.length
          ? { from: lines[index + 1].start, to: textLength }
          : null;
      return { range, bodyRange, endLine: index };
    }
  }
  return null;
}

export function isLineInsideFrontmatter(frontmatter: FrontmatterContext | null, lineIndex: number): boolean {
  return frontmatter !== null && lineIndex <= frontmatter.endLine;
}

export function createDocumentContext(text: string): DocumentContext {
  const lines = getLines(text);
  const fences = parseFenceContexts(lines, text.length);
  const frontmatter = parseFrontmatter(lines, text.length);
  return { text, lines, fences, frontmatter, lineGraphemes: new Map() };
}

export function getDocumentBodyRange(text: string): TextRange | null {
  if (!text.startsWith("---")) return null;
  const firstNewline = text.indexOf("\n");
  if (firstNewline === -1) return null;
  if (!FRONTMATTER_OPEN.test(text.slice(0, firstNewline))) return null;

  let start = firstNewline + 1;
  while (start <= text.length) {
    const end = text.indexOf("\n", start);
    const actualEnd = end === -1 ? text.length : end;
    if (FRONTMATTER_CLOSE.test(text.slice(start, actualEnd))) {
      return end !== -1 ? { from: end + 1, to: text.length } : null;
    }
    if (end === -1) break;
    start = end + 1;
  }
  return null;
}
