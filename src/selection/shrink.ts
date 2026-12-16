import {
  DEFAULT_RULES,
  DEFAULT_SELECTION_OPTIONS,
  getSelectionRange,
  normalizeSelectionOptions,
  normalizeSelectionRules,
  parseCustomPairs,
  type DocumentContext,
  type SelectionOptions,
  type SelectionRules,
  type SelectionState,
  type TextRange
} from "./types";
import { normalizeRange, rangeContains, trimOuterWhitespace } from "./utils";
import { createDocumentContext } from "./document";
import { findContainingFenceContext } from "./code";
import { findContainingLatexRanges } from "./latex";
import { expandSelection } from "./expand";
import {
  addSurroundingPairRanges,
  getDocumentInlineCodeSpans,
  getDocumentObsidianComments
} from "./pairs";
import { getCodePointAt, isWord } from "./word";

const MAX_REPLAY_STEPS = 32;
const SEED_SCAN_LIMIT = 256;

function snapOffLowSurrogate(text: string, offset: number, min: number): number {
  if (offset > min && offset < text.length) {
    const code = text.charCodeAt(offset);
    if (code >= 0xdc00 && code <= 0xdfff) {
      return offset - 1;
    }
  }
  return offset;
}

function collectSeedOffsets(text: string, range: TextRange): number[] {
  const seeds: number[] = [];
  const pushUnique = (offset: number): void => {
    const safe = snapOffLowSurrogate(text, offset, range.from);
    if (safe >= range.from && safe < range.to && !seeds.includes(safe)) {
      seeds.push(safe);
    }
  };

  // 1. First non-underscore word character inside range (skips leading syntax markers like **, __, [[, -, >, |, {{)
  const scanEnd = Math.min(range.to, range.from + SEED_SCAN_LIMIT);
  for (let pos = range.from; pos < scanEnd; ) {
    const cp = getCodePointAt(text, pos);
    if (!cp) break;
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
  for (let pos = mid; pos < midScanEnd; ) {
    const cp = getCodePointAt(text, pos);
    if (!cp) break;
    if (isWord(cp) && cp !== "_") {
      pushUnique(pos);
      break;
    }
    pos += cp.length;
  }

  return seeds;
}

function isTrivialSingleSymbolPeel(text: string, outer: TextRange, inner: TextRange): boolean {
  if (outer.to - outer.from !== 2 || inner.to - inner.from !== 1) return false;
  const cp = getCodePointAt(text, inner.from);
  return cp.length > 0 && !isWord(cp);
}

/**
 * Peels inward by one structural layer strictly contained inside `selection`
 * when no expansion history exists. Returns `null` if no smaller structural
 * range can be found (signaling the caller to collapse to `head`).
 */
export function shrinkSelection(
  text: string,
  selection: SelectionState,
  inputRules: Partial<SelectionRules> = DEFAULT_RULES,
  sharedContext?: DocumentContext,
  inputOptions: Partial<SelectionOptions> = DEFAULT_SELECTION_OPTIONS
): TextRange | null {
  const current = normalizeRange(getSelectionRange(selection), text.length);
  if (current.to - current.from <= 1) return null;

  const baseRules = normalizeSelectionRules(inputRules);
  // Disable intermediate whitespace/punctuation boundary expansion during structured shrink
  // replay so shrinking never lands on ragged boundary fragments like "(a) + (" or "foo ".
  const rules: SelectionRules = {
    ...baseRules,
    whitespace: false,
    punctuation: false
  };
  const options = normalizeSelectionOptions(inputOptions);
  const customPairs = baseRules.pairs ? parseCustomPairs(options.customPairs) : [];
  const context =
    sharedContext && sharedContext.text === text ? sharedContext : createDocumentContext(text);

  const candidates: TextRange[] = [];
  const pushCandidate = (candidate: TextRange | null): void => {
    if (!candidate) return;
    if (candidate.from >= candidate.to) return;
    if (!rangeContains(current, candidate)) return;
    if (candidate.from === current.from && candidate.to === current.to) return;
    if (isTrivialSingleSymbolPeel(text, current, candidate)) return;
    candidates.push(candidate);
  };

  // 1. Peel single trailing line break (e.g. Cmd+L line selection) unless multiple trailing
  //    newlines are present (in which case outer whitespace / trimmed heading range peels cleanly).
  if (text[current.to - 1] === "\n") {
    const withoutNewlineEnd =
      current.to - 2 >= current.from && text[current.to - 2] === "\r"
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
  const insideNonProseBlock =
    (baseRules.code && findContainingFenceContext(context, current) !== null) ||
    (context.frontmatter !== null && rangeContains(context.frontmatter.range, current)) ||
    (baseRules.latex && findContainingLatexRanges(context, current).length > 0);
  if (baseRules.pairs && current.to - current.from > 2 && !insideNonProseBlock) {
    const probeOffset = snapOffLowSurrogate(
      text,
      Math.floor((current.from + current.to) / 2),
      current.from
    );
    const probeEnd = Math.min(current.to, probeOffset + Math.max(1, getCodePointAt(text, probeOffset).length));
    const pairRanges = addSurroundingPairRanges(
      text,
      { from: probeOffset, to: probeEnd },
      true,
      current,
      false,
      true,
      getDocumentInlineCodeSpans(context),
      getDocumentObsidianComments(context),
      customPairs
    );
    const hasExactOuterPair = pairRanges.some(
      (r) => r.from === current.from && r.to === current.to
    );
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
    let state: SelectionState = { anchor: seed, head: seed };
    let lastInside: TextRange | null = null;
    let reachedExactCurrent = false;

    for (let step = 0; step < MAX_REPLAY_STEPS; step += 1) {
      const next = expandSelection(text, state, rules, context, options);
      if (next.from === state.anchor && next.to === state.head) break;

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
      } else {
        // When replay escaped a partial manual selection (e.g. "foo bar"), avoid returning a
        // dangling whitespace-padded fragment like "foo " if trimming yields a clean inner token.
        const cleanInside = trimOuterWhitespace(text, lastInside);
        pushCandidate(cleanInside.from < cleanInside.to ? cleanInside : lastInside);
      }
    }
  }

  if (candidates.length === 0) return null;

  // Pick the largest strictly-contained structural range, breaking length ties in favor of
  // strictly interior ranges (e.g. `a b` over `__a` inside `__a b__`).
  candidates.sort((left, right) => {
    const lengthDiff = right.to - right.from - (left.to - left.from);
    if (lengthDiff !== 0) return lengthDiff;
    const leftInterior = left.from > current.from && left.to < current.to ? 1 : 0;
    const rightInterior = right.from > current.from && right.to < current.to ? 1 : 0;
    if (rightInterior !== leftInterior) return rightInterior - leftInterior;
    return left.from - right.from;
  });
  return candidates[0];
}
