/** A ledger line is at most 500 characters (src/report.ts MAX_LINE); the chat cuts at 480 (FleetView's CHAT_LINE_MAX). */
export const CHAT_LINE_MAX = 480;

/** A long text as ledger lines, cut between words; line breaks become spaces (the same as FleetView's chatChunks). */
export function chatChunks(text: string, max = CHAT_LINE_MAX): string[] {
  const flat = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const out: string[] = [];
  let rest = flat;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** An answer copied from a turn is one message, whole up to this many characters (task P30.SS2.SH4.T10). */
export const ANSWER_MAX = 20_000;
/** What stands at the end of an answer that was longer. */
export const ANSWER_MORE = "(more in the terminal)";

const ESC = String.fromCharCode(27);
const COLOUR = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const CONTROL = /[^\P{Cc}\n\t]/gu;

/**
 * An agent's answer as the ledger keeps it: its lines as they were written, without what only a terminal reads (colours,
 * control characters). One longer than `max` ends at a line, with ANSWER_MORE under it.
 */
export function answerText(text: string, max = ANSWER_MAX): string {
  const whole = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(COLOUR, "")
    .replace(CONTROL, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "");
  if (whole.length <= max) return whole;
  // Room for the note, the empty line over it and the end of a code block.
  const room = max - ANSWER_MORE.length - 8;
  const line = whole.lastIndexOf("\n", room);
  const word = whole.lastIndexOf(" ", room);
  const at = line > room / 2 ? line : word > room / 2 ? word : room;
  const cut = whole.slice(0, at).trimEnd();
  const open = (cut.match(/^\s*```/gm) ?? []).length % 2 === 1;
  return `${cut}${open ? "\n```" : ""}\n\n${ANSWER_MORE}`;
}

/** `text` as one line, to be an argument of a command: a line break is written `\n`, a backslash twice (lib.js has the same). */
export const oneArgument = (text: string): string =>
  text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n");
/** What `oneArgument` was given. */
export const fromArgument = (text: string): string =>
  text.replace(/\\([n\\])/g, (_m, c) => (c === "n" ? "\n" : "\\"));
