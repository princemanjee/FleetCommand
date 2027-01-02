// What a project scan will cost, said first, and what it did cost beside it (task P36.SS5.SH1.T1, spec part 5.3).
// Arithmetic and words only: src/project-scan.ts reads the repository and hands the sizes over.
import type { Tokens } from "./token-count.ts";

export type Depth = "quick" | "deep";

export interface ScanSizes {
  /** The characters of what is handed to the agent at the start: its rules and the records. */
  promptChars: number;
  commits: number;
  /** The docs handed over, which a quick scan reads. */
  docs: number;
  /** Every tracked text file, which a deep scan reads. */
  textFiles: number;
  textBytes: number;
}

export interface Estimate {
  files: number;
  commits: number;
  tokens: number;
}

// Rough figures, set against one real scan of each depth of a three-file repository (1 Jan 2027: quick used
// 11,233 tokens, deep 38,971). Nothing large was measured: the tokens used, kept beside each estimate, say how far off.
const CHARS_PER_TOKEN = 4;
/** The tools' descriptions and the agent program's own words, sent with every turn. */
const EACH_TURN = 4000;
/** An agent sends what it holds again with each turn. */
const TURNS = 2;
/** The proposal it writes: its frame, and an entry for each piece of finished work. */
const ANSWER = 2000;
const ANSWER_PER_COMMIT = 30;
/** What a deep scan's readers take before the files they read. */
const READERS = 25_000;

export function estimateScan(depth: Depth, sizes: ScanSizes): Estimate {
  const code = depth === "deep" ? sizes.textBytes : 0;
  const tokens =
    TURNS * (EACH_TURN + (sizes.promptChars + code) / CHARS_PER_TOKEN) +
    (depth === "deep" ? READERS : 0) +
    ANSWER +
    ANSWER_PER_COMMIT * sizes.commits;
  return {
    files: depth === "deep" ? sizes.textFiles : sizes.docs,
    commits: sizes.commits,
    tokens: Math.round(tokens / 100) * 100,
  };
}

const grouped = (n: number): string => n.toLocaleString("en-US");

export function estimateLine(depth: Depth, e: Estimate): string {
  const name = depth === "quick" ? "Quick (default)" : "Deep";
  const counted = (n: number, one: string) =>
    `${grouped(n)} ${one}${n === 1 ? "" : "s"}`;
  return `${name}: ${counted(e.files, "file")}, ${counted(e.commits, "commit")}, about ${grouped(e.tokens)} tokens (an estimate)`;
}

export type UsedTokens = Tokens & { total: number };

/** Every token of the run, cache reads among them. */
export const usedTokens = (t: Tokens): UsedTokens => ({
  ...t,
  total: t.input + t.cached + t.cacheWrite + t.output,
});

export const besideEstimate = (
  depth: Depth,
  estimate: Estimate,
  used: UsedTokens | undefined,
): string =>
  `${used ? `used ${grouped(used.total)} tokens` : "tokens used not known"}, estimate was ${grouped(estimate.tokens)} (${depth})`;
