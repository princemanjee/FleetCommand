// The shell commands an orchestrator below the First Mate may run (task P28.SS2.SH1.T1, review
// findings 4 and 5). An Admiral, a Commodore and a Captain plan and delegate through fleetctl and
// read; they change nothing themselves. Refusing Edit and Write by name is no guard while any
// shell command runs, so their shell is held to the command patterns of their own template
// (`Bash(fleetctl plan:*)`, `Bash(git log:*)`): every part of a command line must start with one
// of them, nothing may be redirected into a file or run through a substitution, and a few
// fleetctl verbs are never theirs whatever the template says (secrets, teardown, merging and
// accepting). `fleetctl guard level` is the hook Claude Code runs before each shell command of
// such a launch; unlike the Berth's command guard, which is an accident net, it fails closed.
// Pure but for `runLevelHook`, which reads the level's template.

import {
  type AgentTemplate,
  loadTemplates,
  toAgentTemplate,
} from "./agent-templates.ts";
import { toolName, toolPattern } from "./harness-limits.ts";

/** The ranks whose shell is held to their template's patterns: the levels below the First Mate. */
export const BASH_LIMITED_RANKS: readonly string[] = [
  "admiral",
  "commodore",
  "captain",
];

/** fleetctl commands no level below the First Mate runs, whatever its template allows. */
export const LEVEL_DENIED_COMMANDS: readonly string[] = [
  "fleetctl secret",
  "fleetctl teardown",
  "fleetctl ship merge",
  "fleetctl task accept",
  "fleetctl accept",
  "fleetctl land",
  "fleetctl guard",
];

/** `a` is the command `b` or one of its longer forms (`fleetctl task accept T1` under `fleetctl task accept`). */
function under(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b} `);
}

/**
 * The command patterns of a tool list: `Bash(fleetctl plan:*)` gives `fleetctl plan`. A bare
 * `Bash` gives none (and is refused for these ranks by the template check).
 */
export function bashPatterns(allow: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of allow) {
    if (toolName(entry) !== "Bash") continue;
    const p = toolPattern(entry);
    if (p !== null && p !== "") out.push(p.replace(/\s+/g, " "));
  }
  return out;
}

/**
 * What the template check says about the shell entries of a tool list for a rank below the
 * First Mate: a bare `Bash` (any command) and a pattern for a command that is never theirs.
 */
export function levelBashProblems(
  rank: string,
  allow: readonly string[],
): string[] {
  if (!BASH_LIMITED_RANKS.includes(rank)) return [];
  const out: string[] = [];
  for (const entry of allow) {
    if (toolName(entry) !== "Bash") continue;
    const p = toolPattern(entry);
    if (p === null || p === "")
      out.push(
        `orchestrator-level template (rank ${rank}) allows any shell command (${entry}): name the fleetctl verbs and read-only commands it needs, for example Bash(fleetctl plan:*)`,
      );
    else {
      const denied = LEVEL_DENIED_COMMANDS.find((d) =>
        under(p.replace(/\s+/g, " "), d),
      );
      if (denied !== undefined)
        out.push(
          `orchestrator-level template (rank ${rank}) allows ${denied} (${entry}): only the First Mate or the owner runs it, so take it off tools.allow`,
        );
    }
  }
  return out;
}

export interface LevelVerdict {
  allowed: boolean;
  /** Why not, in plain words. */
  reason?: string;
}

const no = (reason: string): LevelVerdict => ({ allowed: false, reason });

/**
 * The parts of a command line that each run a program, split on `;`, `&&`, `||`, `|`, `&` and
 * line ends outside quotes; or the reason the line is refused whole: a substitution, or output
 * sent to a file. `2>&1` and a redirect to the null device are let through.
 */
export function commandParts(
  command: string,
): { parts: string[] } | { refused: string } {
  // Harmless redirects are taken out first, so what is left of `<` and `>` is a real one.
  const text = command
    .replace(/\d?>&\d/g, " ")
    .replace(/\d?>>?\s*(\/dev\/null|NUL|\$null)\b/gi, " ");
  const parts: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const next = text[i + 1];
    if (quote === "'") {
      cur += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === "`" || (ch === "$" && next === "("))
      return {
        refused:
          "it runs another command inside itself (a backtick or $( ); to send such marks as text, put the words in single quotes",
      };
    if (quote === '"') {
      cur += ch;
      if (ch === "\\" && next !== undefined) cur += text[++i];
      else if (ch === '"') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "\\" && next !== undefined) {
      cur += ch + text[++i];
    } else if (ch === ">" || ch === "<")
      return { refused: "it sends output to a file or reads one in (< or >)" };
    else if (
      ch === ";" ||
      ch === "\n" ||
      ch === "\r" ||
      ch === "|" ||
      ch === "&"
    ) {
      if ((ch === "|" || ch === "&") && next === ch) i++;
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (quote !== null) return { refused: "a quote is left open" };
  parts.push(cur);
  return {
    parts: parts
      .map((p) => p.trim().replace(/\s+/g, " "))
      .filter((p) => p !== ""),
  };
}

/** The part with its program named plainly: `fleetctl.exe` and a quoted `"fleetctl"` are `fleetctl`. */
function plain(part: string): string {
  const m = /^(?:"([^"]+)"|'([^']+)'|(\S+))(.*)$/s.exec(part);
  if (m === null) return part;
  const program = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\.exe$/i, "");
  let rest = m[4] ?? "";
  // `git -C <folder> log` and `git --no-pager log` are `git log`: where it reads, not what it does.
  if (program === "git")
    for (;;) {
      const o = /^\s+(?:-C\s+(?:"[^"]*"|'[^']*'|\S+)|--no-pager)(?=\s|$)/.exec(
        rest,
      );
      if (o === null) break;
      rest = rest.slice(o[0].length);
    }
  return `${program}${rest}`;
}

/** A read-only command's own way of writing a file: `git log --output=f`. */
function writesFile(part: string): boolean {
  return /^git\b/.test(part) && /(^|\s)--output(=|\s|$)/.test(part);
}

/**
 * Whether a level below the First Mate may run this shell command: every part of it starts
 * with one of the template's patterns and none is a command that is never theirs.
 */
export function checkLevelCommand(
  command: string,
  patterns: readonly string[],
): LevelVerdict {
  const split = commandParts(command);
  if ("refused" in split) return no(split.refused);
  for (const raw of split.parts) {
    const part = plain(raw);
    const denied = LEVEL_DENIED_COMMANDS.find((d) => under(part, d));
    if (denied !== undefined)
      return no(
        `${denied} is run only by the First Mate or the owner; ask for it up the chain`,
      );
    if (writesFile(part))
      return no("--output writes a file, and an orchestrator changes none");
    if (!patterns.some((p) => under(part, p)))
      return no(
        `"${raw.length > 80 ? `${raw.slice(0, 80)}…` : raw}" is not one of the commands your template allows (${patterns.join(", ") || "none"})`,
      );
  }
  return { allowed: true };
}

/** The words an orchestrator reads when its command is refused. */
export function levelRefusalMessage(level: string, reason: string): string {
  return `Refused: ${reason}. You are an orchestrator (${level}): you plan and delegate through fleetctl and change nothing yourself. Do not try the same thing another way; if the work needs it, ask the rank above you in one line.`;
}

/** The level's template in force for a repo (the project's copy wins), or why it cannot be read. */
export function levelTemplateFor(
  level: string,
  o: { repoRoot?: string; home?: string } = {},
): AgentTemplate | string {
  try {
    const found = loadTemplates({
      ...(o.repoRoot === undefined ? {} : { repoRoot: o.repoRoot }),
      ...(o.home === undefined ? {} : { home: o.home }),
    }).find((t) => t.slug === level);
    if (found === undefined) return `no agent template named ${level}`;
    return toAgentTemplate(found);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * Judge one hook call (`fleetctl guard level --level <level> [--repo <root>]`): Claude Code's
 * JSON for a shell command on standard input. 0 lets it run; 2 refuses it, with the words for
 * the agent. Anything that cannot be read is refused: this is a rule, not an accident net.
 */
export function runLevelHook(
  stdin: string,
  o: { level: string; repoRoot?: string; home?: string },
): { code: 0 | 2; message?: string } {
  const refuse = (reason: string): { code: 2; message: string } => ({
    code: 2,
    message: levelRefusalMessage(o.level, reason),
  });
  let command: unknown;
  let tool: unknown;
  try {
    const input = JSON.parse(stdin) as {
      tool_name?: unknown;
      tool_input?: { command?: unknown };
    };
    tool = input.tool_name;
    command = input.tool_input?.command;
  } catch {
    return refuse("the command could not be read");
  }
  // Only shell commands are judged here; the tools that edit files are off at launch.
  if (typeof tool === "string" && tool !== "Bash" && tool !== "PowerShell")
    return { code: 0 };
  if (typeof command !== "string")
    return refuse("the command could not be read");
  const template = levelTemplateFor(o.level, o);
  if (typeof template === "string")
    return refuse(`your template cannot be read (${template})`);
  const v = checkLevelCommand(command, bashPatterns(template.tools.allow));
  return v.allowed ? { code: 0 } : refuse(v.reason ?? "not allowed");
}
