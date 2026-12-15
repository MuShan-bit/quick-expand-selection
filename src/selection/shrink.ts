import {
  DEFAULT_RULES,
  DEFAULT_SELECTION_OPTIONS,
  getSelectionRange,
  normalizeSelectionOptions,
  normalizeSelectionRules,
  type DocumentContext,
  type SelectionOptions,
  type SelectionRules,
  type SelectionState,
  type TextRange
} from "./types";
import { normalizeRange, rangeContains, trimOuterWhitespace } from "./utils";
import { createDocumentContext } from "./document";
import { expandSelection } from "./expand";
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

  // 1. First word character inside range (skips leading syntax markers like **, [[, -, >, |, {{)
  const scanEnd = Math.min(range.to, range.from + SEED_SCAN_LIMIT);
  for (let pos = range.from; pos < scanEnd; ) {
    const cp = getCodePointAt(text, pos);
    if (!cp) break;
    if (isWord(cp)) {
      pushUnique(pos);
      break;
    }
    pos += cp.length;
  }

  // 2. Midpoint inside range (reaches body of callouts, fenced blocks, multi-line containers, empty-word pairs)
  const mid = Math.floor((range.from + range.to) / 2);
  pushUnique(mid);

  // 3. First word character near midpoint if midpoint landed on whitespace/punctuation
  const midScanEnd = Math.min(range.to, mid + SEED_SCAN_LIMIT);
  for (let pos = mid; pos < midScanEnd; ) {
    const cp = getCodePointAt(text, pos);
    if (!cp) break;
    if (isWord(cp)) {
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

  // 1. Peel trailing line break (e.g. Cmd+L line selection) or outer whitespace
  if (text[current.to - 1] === "\n") {
    const withoutNewlineEnd =
      current.to - 2 >= current.from && text[current.to - 2] === "\r"
        ? current.to - 2
        : current.to - 1;
    if (withoutNewlineEnd > current.from) {
      pushCandidate({ from: current.from, to: withoutNewlineEnd });
    }
  }
  const trimmed = trimOuterWhitespace(text, current);
  if (trimmed.from < trimmed.to && (trimmed.from > current.from || trimmed.to < current.to)) {
    pushCandidate(trimmed);
  }

  // 2. Replay expandSelection from interior seeds to find the exact largest structural layer inside `current`
  const seeds = collectSeedOffsets(text, current);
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

  // Pick the largest strictly-contained structural range
  candidates.sort(
    (left, right) => right.to - right.from - (left.to - left.from) || left.from - right.from
  );
  return candidates[0];
}
