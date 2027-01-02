// The words for the plan's five levels (ticket P38.SS1.SH1.T1). The window keeps the same two tables in
// mods/fleet-view/planmodel.js, which cannot import this file; test/level-words.test.ts holds them together.
import type { Level } from "./plan-store.ts";

/** What each level is called when a project's owner gave it no name of their own. */
export const LEVEL_WORDS: Record<Level, string> = {
  epic: "Planet",
  feature: "Space Station",
  sprint: "Ship",
  task: "Mission",
  item: "Target",
};

/** A default that was renamed. A plan still holding it reads with today's word; its file is not rewritten. */
export const OLD_LEVEL_WORDS: Partial<Record<Level, string>> = {
  task: "Task",
};

/** The word a person reads for `level`, from the label the plan stores. */
export function levelWord(level: Level, stored: string): string {
  return stored === OLD_LEVEL_WORDS[level] ? LEVEL_WORDS[level] : stored;
}
