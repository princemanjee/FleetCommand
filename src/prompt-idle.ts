// Prompt idle behind background work (plan task P10.SS1.SH1.T162). herdr-core reports a
// Claude Code agent `working` for as long as a background shell it started is running, even
// after its turn has ended and it sits at an empty prompt. Inbox delivery waited for `idle`, so
// such an agent (a hung background `bun run check`, a long `sleep`) never got its messages.
// This reads the screen instead: the turn is over when the last lines show background work
// still running and none of the signs of a turn in progress.
// It also says what the prompt holds (task P30.SS1.SH1.T39): Claude Code writes a suggested line
// of its own there, dim, which on the plain screen looks typed. Only the painted screen tells
// the two apart; text that cannot be told is never called a suggestion. Standard library only.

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
 * Claude Code's "1 shell still running", "1 MCP task still running" (an MCP tool call it left in the
 * background, such as a question waiting for the owner), on the line that ends a turn.
 */
export const STILL_RUNNING =
  /\b\d+ (?:local )?(?:shells?|background (?:tasks?|shells?)|monitors?|MCP tasks?) still running\b/i;

/** Signs of work left running in the background: `STILL_RUNNING` and the footer's "· 1 shell", "· 2 shells, 1 monitor", "· 1 MCP task". */
const BACKGROUND_SIGNS: RegExp[] = [
  STILL_RUNNING,
  /·\s*\d+ (?:shells?|monitors?|background (?:tasks?|shells?)|MCP tasks?)\b/i,
];

/** An empty input prompt line: Claude Code's `❯`, Codex's `›`, a plain `>`. */
const EMPTY_PROMPT = /^\s*[❯›>]\s*$/m;

/** The lines above and below Claude Code's input. */
const RULE = /^\s*─{10,}/;
const PROMPT_MARK = /^\s*[❯>]/;

/**
 * What stands in an agent's prompt. `suggestion`: only the harness's own dim suggested line, which
 * nobody typed. `unknown`: text, with no painted screen to say whose. `no prompt`: none is shown.
 */
export type PromptText =
  | "nothing"
  | "suggestion"
  | "typed"
  | "unknown"
  | "no prompt";

/** The first and last line (exclusive) of Claude Code's input, between the screen's last two rules. */
function inputLines(lines: string[]): [number, number] | undefined {
  const rules = lines.flatMap((l, i) => (RULE.test(l) ? [i] : []));
  const [first, last] = rules.slice(-2);
  if (first === undefined || last === undefined) return undefined;
  return PROMPT_MARK.test(lines[first + 1] as string)
    ? [first + 1, last]
    : undefined;
}

interface Cell {
  ch: string;
  dim: boolean;
  inverse: boolean;
}

/** Apply one SGR sequence's numbers; an extended colour's own numbers are skipped (`38;2;r;g;b`, `38;5;n`). */
function restyle(style: { dim: boolean; inverse: boolean }, codes: string) {
  const p = codes.split(";").map((c) => (c === "" ? "0" : c));
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "38" || c === "48" || c === "58") i += p[i + 1] === "2" ? 4 : 2;
    else if (c === "0") style.dim = style.inverse = false;
    else if (c === "2") style.dim = true;
    else if (c === "22") style.dim = false;
    else if (c === "7") style.inverse = true;
    else if (c === "27") style.inverse = false;
  }
}

const PAINT_TOKEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a painted screen is made of escape sequences
  /\x1b[\]P_^X][\s\S]*?(?:\x07|\x1b\\)|\x1b\[([0-?]*)[ -/]*([@-~])|\x1b[ -/]*[0-~]|\r?\n|[\s\S]/gu;

/**
 * The rows of a first paint, each character with its styling; what the program drew after it is left
 * out. A program on the alternate screen is painted second, after the main screen under it.
 */
function paintedRows(paint: string): Cell[][] {
  let rows: Cell[][] = [[]];
  let over = false;
  const style = { dim: false, inverse: false };
  for (const m of paint.matchAll(PAINT_TOKEN)) {
    const t = m[0];
    if (m[1] === "?1049" && m[2] === "h") {
      rows = [[]];
      over = false;
    } else if (over) continue;
    else if (t.endsWith("\n")) rows.push([]);
    else if (m[2] === "m") restyle(style, m[1] as string);
    // A screen's paint ends by putting the cursor in its place.
    else if (m[2] === "H" && m[1] !== "") over = true;
    else if (t >= " " && t[0] !== "\x1b")
      rows.at(-1)?.push({ ch: t, ...style });
  }
  return rows;
}

const squeeze = (lines: string[]) =>
  lines.join("").replace(PROMPT_MARK, "").replace(/\s/g, "");

/**
 * What the prompt on the plain screen `text` holds. `paint` is the same screen with its styling
 * (`readPaint`): text is a suggestion only when all of it is dim there and it is the same text. The
 * first letter may be inverse instead, being under the cursor, as long as dim text follows it.
 */
export function promptHolds(text: string, paint?: string): PromptText {
  const lines = text.split(/\r?\n/);
  const at = inputLines(lines);
  if (at === undefined)
    return EMPTY_PROMPT.test(tailOf(text)) ? "nothing" : "no prompt";
  const held = squeeze(lines.slice(...at));
  if (held === "") return "nothing";
  if (paint === undefined) return "unknown";
  const rows = paintedRows(paint);
  const painted = rows.map((r) => r.map((c) => c.ch).join(""));
  const box = inputLines(painted);
  if (box === undefined || squeeze(painted.slice(...box)) !== held)
    return "unknown";
  const cells = rows
    .slice(...box)
    .flat()
    .filter((c) => c.ch.trim() !== "")
    .slice(1); // the prompt mark
  const [head, ...rest] = cells as [Cell, ...Cell[]];
  const dim = rest.every((c) => c.dim);
  return dim && (head.dim || (head.inverse && rest.length > 0))
    ? "suggestion"
    : "typed";
}

/** The screen without what stands unsent in its prompt, for text that is passed on: nobody said it. */
export function withoutPromptText(text: string): string {
  const lines = text.split(/\r?\n/);
  const at = inputLines(lines);
  if (at === undefined) return text;
  const mark = /^\s*[❯>]/.exec(lines[at[0]] as string)?.[0] ?? "";
  return [...lines.slice(0, at[0]), mark, ...lines.slice(at[1])].join("\n");
}

function tailOf(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .slice(-PROMPT_IDLE_LINES)
    .join("\n");
}

/**
 * Whether the last lines show work left running in the background (a shell, a monitor, an MCP
 * task), with a turn in progress or without. An agent with such work is not idle for the idle
 * sleep (task P30.SS1.SH1.T71): closing its terminal would end the run.
 */
export function screenShowsBackgroundWork(text: string): boolean {
  const tail = tailOf(text);
  return BACKGROUND_SIGNS.some((re) => re.test(tail));
}

/** Whether the last lines show background work and no turn in progress, whatever the prompt holds. */
function onlyBackgroundWork(text: string): boolean {
  const tail = tailOf(text);
  return (
    !TURN_SIGNS.some((re) => re.test(tail)) &&
    BACKGROUND_SIGNS.some((re) => re.test(tail))
  );
}

/**
 * True when the screen shows an agent at its empty prompt whose only activity is work left
 * running in the background: a background shell, monitor or MCP task is shown, the input prompt
 * is empty or (by the painted screen) holds only a suggestion, and nothing shows a turn in
 * progress. Only the last `PROMPT_IDLE_LINES` lines count, so an old spinner far up the
 * scrollback is ignored. A screen with no background sign is false: a plain idle prompt is
 * herdr-core's to report, not this check's.
 */
export function screenWaitsOnlyOnShell(text: string, paint?: string): boolean {
  if (!onlyBackgroundWork(text)) return false;
  const held = promptHolds(text, paint);
  return held === "nothing" || held === "suggestion";
}

/** How a terminal's screen is read: its plain text and, where the core can give it, its painted screen. */
export interface ScreenReaders {
  readScreen: (address: string) => Promise<string>;
  readPaint?: (address: string) => Promise<string>;
}

/**
 * Look at an agent's screen once: whether it waits at its prompt behind background work, and
 * whether somebody's typed text stands there. The painted screen is read only when there is text
 * to judge. An unreadable screen is neither.
 */
export async function lookAtPrompt(
  address: string,
  r: ScreenReaders,
): Promise<{ waits: boolean; typed: boolean }> {
  const text = await r.readScreen(address).catch(() => "");
  const paint =
    promptHolds(text) === "unknown"
      ? await r.readPaint?.(address).catch(() => undefined)
      : undefined;
  return {
    waits: screenWaitsOnlyOnShell(text, paint),
    typed: promptHolds(text, paint) === "typed",
  };
}
