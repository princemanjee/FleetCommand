// Prompt idle behind a background shell (plan task P10.SS1.SH1.T162). herdr-core reports a
// Claude Code agent `working` for as long as a background shell it started is running, even
// after its turn has ended and it sits at an empty prompt. Inbox delivery waited for `idle`, so
// such an agent (a hung background `bun run check`, a long `sleep`) never got its messages.
// This reads the screen instead: the turn is over when the last lines show a background shell
// still running and none of the signs of a turn in progress. Standard library only.

/** How many lines from the bottom of the screen are looked at. */
export const PROMPT_IDLE_LINES = 25;

/**
 * Signs a turn is in progress: the harness offers to interrupt it ("esc to interrupt",
 * OpenCode's "esc interrupt"), Claude Code's spinner line ("Doing… (1m 28s · ↓ 6.5k tokens)"),
 * Codex's "Working (3m 2s • esc to interrupt)".
 */
const TURN_SIGNS: RegExp[] = [
  /\besc(?:ape)?\s+(?:to\s+)?interrupt\b/i,
  /^\W*\p{L}[\p{L}-]*(?:…|\.\.\.)\s*\((?:\d+[hms]\s*)+/mu,
  /\bWorking\s*\((?:\d+[hms]\s*)+/,
];

/**
 * Signs of work left running in the background: Claude Code's "1 shell still running" (on the
 * line that ends a turn) and its footer's "· 1 shell" / "· 2 shells, 1 monitor".
 */
const BACKGROUND_SIGNS: RegExp[] = [
  /\b\d+ (?:local )?(?:shells?|background (?:tasks?|shells?)|monitors?) still running\b/i,
  /·\s*\d+ (?:shells?|monitors?|background (?:tasks?|shells?))\b/i,
];

/** An empty input prompt line: Claude Code's `❯`, Codex's `›`, a plain `>`. */
const EMPTY_PROMPT = /^\s*[❯›>]\s*$/m;

/**
 * True when the screen shows an agent at its empty prompt whose only activity is work left
 * running in the background: a background shell or monitor is shown, the input prompt is empty,
 * and nothing shows a turn in progress. Only the last `PROMPT_IDLE_LINES` lines count, so an
 * old spinner far up the scrollback is ignored. A screen with no background sign is false: a
 * plain idle prompt is herdr-core's to report, not this check's.
 */
export function screenWaitsOnlyOnShell(text: string): boolean {
  const tail = text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .slice(-PROMPT_IDLE_LINES)
    .join("\n");
  if (TURN_SIGNS.some((re) => re.test(tail))) return false;
  if (!BACKGROUND_SIGNS.some((re) => re.test(tail))) return false;
  return EMPTY_PROMPT.test(tail);
}
