// The permission mode an agent runs in, so a resume can start it in the same one (task
// P30.SS1.SH1.T30). Claude Code picks its mode at launch from its settings and the model, and a
// `claude --resume` picks again: on the Mac an agent dispatched in auto mode came back in manual
// mode and stopped at a prompt nobody saw. Dispatch reads the mode from the agent's own screen and
// records it. The session file is not asked first: it says `default` for a session whose screen says
// `auto mode on` (Claude Code 2.1.358 in a folder it has just been told to trust).
// Standard library only.

import { readFileSync } from "node:fs";

/** Claude Code's words for each mode, under its input box, and the value `--permission-mode` takes. */
const CLAUDE_MODES: readonly (readonly [RegExp, string])[] = [
  [/^auto mode on\b/i, "auto"],
  [/^manual mode on\b/i, "manual"],
  [/^plan mode on\b/i, "plan"],
  [/^accept edits on\b/i, "acceptEdits"],
  [/^bypass permissions on\b/i, "bypassPermissions"],
  [/^don't ask on\b/i, "dontAsk"],
];

/**
 * The mode Claude Code's screen shows, or null. Only the lines under the input box's lower rule are
 * read, so text the agent printed is never taken for it.
 */
export function claudeShownMode(screen: string): string | null {
  const lines = screen.split(/\r?\n/);
  let rule = lines.length - 1;
  while (rule >= 0 && !/^\s*─{10,}/.test(lines[rule] as string)) rule--;
  if (rule < 0) return null;
  for (const l of lines.slice(rule + 1)) {
    const words = l.replace(/^[^A-Za-z]+/, "");
    for (const [re, mode] of CLAUDE_MODES) if (re.test(words)) return mode;
  }
  return null;
}

/**
 * The mode a Claude Code session file recorded first, for an agent dispatched before dispatch
 * recorded one. `default` is no answer (see above), and gives null like an unreadable file.
 */
export function claudeRecordedMode(file: string): string | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  for (const line of text.split("\n")) {
    if (!line.includes('"permission-mode"')) continue;
    try {
      const l = JSON.parse(line) as {
        type?: unknown;
        permissionMode?: unknown;
      };
      if (l.type !== "permission-mode") continue;
      return typeof l.permissionMode === "string" &&
        l.permissionMode !== "default"
        ? l.permissionMode
        : null;
    } catch {
      // a half-written line
    }
  }
  return null;
}

/**
 * The arguments that start Claude Code in `mode`. None for `bypassPermissions`: the ledger and the
 * session file can be written by the agent itself, and a line there must never lift every check.
 * Claude Code then picks the mode from its settings, as at dispatch.
 */
export function claudeModeArgs(mode: string): string[] {
  return CLAUDE_MODES.some(([, m]) => m === mode) &&
    mode !== "bypassPermissions"
    ? ["--permission-mode", mode]
    : [];
}
