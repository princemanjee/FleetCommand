// Ticket 37b, wired (plan task P9.SS1.SH2.T15): the suggested options of a decision are asked for once and
// kept in <fleet home>/decision-suggestions.json, so a screen refresh never asks the model again.
// A model that did not answer is remembered for NO_ANSWER_MS, so a model that is down is not asked on every
// refresh either, and the decision can say so.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  type DecisionOption,
  ensureOptions,
  type SuggestDeps,
} from "./decision-options.ts";
import { getFleetHome } from "./fleet-home.ts";
import { joinPath, type Platform } from "./paths.ts";

export const NO_ANSWER_MS = 10 * 60 * 1000;
export const SUGGESTIONS_FILE = "decision-suggestions.json";

export interface SuggestEntry {
  at: string;
  /** The suggested options, or null when no model answered. */
  options: DecisionOption[] | null;
}

export interface Suggestion {
  options: DecisionOption[] | null;
  /** True when the answer came from the cache, not from a model. */
  cached: boolean;
}

function cacheFile(d: SuggestDeps): string {
  return joinPath(
    { platform: (d.platform ?? process.platform) as Platform },
    getFleetHome(d),
    SUGGESTIONS_FILE,
  );
}

function readCache(file: string): Record<string, SuggestEntry> {
  if (!existsSync(file)) return {};
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return v !== null && typeof v === "object"
      ? (v as Record<string, SuggestEntry>)
      : {};
  } catch {
    return {};
  }
}

function writeCache(file: string, all: Record<string, SuggestEntry>): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(all, null, 1)}\n`);
  renameSync(tmp, file);
}

/** The suggested options for the decision `key`, from the cache or, once, from the cheap model. */
export async function suggestedFor(
  key: string,
  prompt: string,
  d: SuggestDeps & { now?: Date } = {},
): Promise<Suggestion> {
  const file = cacheFile(d);
  const now = d.now ?? new Date();
  const hit = readCache(file)[key];
  if (hit !== undefined) {
    if (hit.options !== null) return { options: hit.options, cached: true };
    if (now.getTime() - Date.parse(hit.at) < NO_ANSWER_MS)
      return { options: null, cached: true };
  }
  const got = await ensureOptions({ prompt, options: [] }, d);
  const options = got.options.length >= 2 ? got.options : null;
  const all = readCache(file);
  all[key] = { at: now.toISOString(), options };
  writeCache(file, all);
  return { options, cached: false };
}
