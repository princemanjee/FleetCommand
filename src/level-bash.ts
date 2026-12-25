// The shell commands an orchestrator below the First Mate may run (task P28.SS2.SH1.T1, review
// findings 4 and 5). An Admiral, a Commodore and a Captain plan and delegate through fleetctl and
// read; they change nothing themselves. Refusing Edit and Write by name is no guard while any
// shell command runs, so their shell is held to the command patterns of their own template
// (`Bash(fleetctl plan:*)`, `Bash(git log:*)`): every part of a command line must start with one
// of them after bash's own quoting, nothing may be redirected into a file or run through a
// substitution, a variable or braces, git's options that write or run are refused, and a few
// fleetctl verbs are never theirs whatever the template says (secrets, teardown, merging and
// accepting). `fleetctl guard level` is the hook Claude Code runs before each shell command of
// such a launch; unlike the Berth's command guard, which is an accident net, it fails closed.
// Pure but for `runLevelHook`, which reads the level's template from the base branch in git or
// from the built-in set, never from a file the level could write.

import { spawnSync } from "node:child_process";
import {
  type AgentTemplate,
  builtinTemplates,
  loadedTemplate,
  REPO_TEMPLATES_DIR,
  toAgentTemplate,
} from "./agent-templates.ts";
import { defaultBase } from "./berth.ts";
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

/** One word of a command as the shell would hand it to the program. */
interface Word {
  text: string;
  /** It holds a pattern mark (`*`, `?`, `[`) outside quotes, which the shell may swap for file names. */
  glob: boolean;
}

/**
 * The words of one part of a command line after bash's own quoting: `"accept"`, `ac\cept` and
 * `ac''cept` are all the word `accept` (review 0012). What cannot be read without running the
 * shell is refused whole: a variable (`$`) and braces outside single quotes.
 */
export function commandWords(
  part: string,
): { words: Word[] } | { refused: string } {
  const words: Word[] = [];
  let cur: Word | null = null;
  const add = (ch: string): Word => {
    cur ??= { text: "", glob: false };
    cur.text += ch;
    return cur;
  };
  const variable = {
    refused:
      "it uses a shell variable ($), which cannot be read before it runs; write the value itself, or put the words in single quotes to send $ as text",
  };
  for (let i = 0; i < part.length; i++) {
    const ch = part[i] as string;
    const next = part[i + 1];
    if (ch === "'") {
      const end = part.indexOf("'", i + 1);
      if (end < 0) return { refused: "a quote is left open" };
      add(part.slice(i + 1, end));
      i = end;
    } else if (ch === '"') {
      add("");
      for (i++; ; i++) {
        const c = part[i];
        if (c === undefined) return { refused: "a quote is left open" };
        if (c === '"') break;
        if (c === "$") return variable;
        if (c === "\\" && /[$`"\\]/.test(part[i + 1] ?? ""))
          add(part[++i] as string);
        else add(c);
      }
    } else if (ch === "\\") {
      if (next === undefined)
        return { refused: "it ends in a backslash, so it cannot be read" };
      add(next);
      i++;
    } else if (ch === "$") return variable;
    else if (ch === "{" || ch === "}")
      return {
        refused:
          "it uses braces ({ }), which the shell turns into other words; write each word out, or put the words in quotes",
      };
    else if (/\s/.test(ch)) {
      if (cur !== null) words.push(cur);
      cur = null;
    } else if (ch === "#" && cur === null)
      break; // a comment: the shell reads no further
    else {
      const w = add(ch);
      if (ch === "*" || ch === "?" || ch === "[") w.glob = true;
    }
  }
  if (cur !== null) words.push(cur);
  return { words };
}

/** Git options that write a file or run a program, by the name git reads them under. */
const GIT_WRITING_OPTIONS = [
  "--output",
  "--ext-diff",
  "--textconv",
  "--exec-path",
  "--config-env",
  "--open-files-in-pager",
];
/** Whole options that only look like the start of one above. */
const GIT_SAFE_LOOKALIKES = ["--text"];

/**
 * The git option in these words that writes a file or runs a program, if any (review 0011):
 * `--output` wrote any file, even a template that opened the whole shell. Git takes a long
 * option by any unmistakable start of its name (`--outp=x`), so a start is refused too; `-o`
 * and `-c` are refused in every spelling. Words after `--` are paths, not options.
 */
function gitWritingOption(words: readonly string[]): string | undefined {
  for (const w of words) {
    if (w === "--") return undefined;
    if (!w.startsWith("-")) continue;
    if (!w.startsWith("--")) {
      if (w.startsWith("-o") || w.startsWith("-c")) return w;
      continue;
    }
    const name = w.split("=")[0] as string;
    if (GIT_SAFE_LOOKALIKES.includes(name)) continue;
    if (name.length >= 3 && GIT_WRITING_OPTIONS.some((o) => o.startsWith(name)))
      return w;
  }
  return undefined;
}

/** `a` begins with the words of `b`. */
function startsWithWords(a: readonly string[], b: readonly string[]): boolean {
  return b.length <= a.length && b.every((w, i) => a[i] === w);
}

/**
 * Whether a level below the First Mate may run this shell command: every part of it, read as
 * the shell would read it, starts with one of the template's patterns, and none is a command
 * that is never theirs. What cannot be read is refused.
 */
export function checkLevelCommand(
  command: string,
  patterns: readonly string[],
): LevelVerdict {
  const split = commandParts(command);
  if ("refused" in split) return no(split.refused);
  for (const raw of split.parts) {
    const read = commandWords(raw);
    if ("refused" in read) return no(read.refused);
    if (read.words.length === 0) continue;
    const shown = raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
    const globbed = (n: number): boolean =>
      read.words.slice(0, n).some((w) => w.glob);
    if (globbed(1))
      return no(
        `"${shown}" names its program with a pattern (* ? [), which cannot be read`,
      );
    let words = read.words.map((w) => w.text);
    words[0] = (words[0] as string).replace(/\.exe$/i, "");
    if (words[0] === "git") {
      // `git -C <folder> log` and `git --no-pager log` are `git log`: where it reads, not what it does.
      for (;;) {
        if (words[1] === "-C" && words[2] !== undefined)
          words = ["git", ...words.slice(3)];
        else if (words[1] === "--no-pager") words = ["git", ...words.slice(2)];
        else break;
      }
      const bad = gitWritingOption(words.slice(1));
      if (bad !== undefined)
        return no(
          `git's ${bad} writes a file or runs a program, and an orchestrator does neither`,
        );
    }
    if (words[0] === "fleetctl") {
      // The verb is read from its first words, so nothing may stand between them: an option
      // (`fleetctl task --json accept`) or a pattern the shell fills in.
      if (globbed(3))
        return no(
          `"${shown}" names its fleetctl verb with a pattern (* ? [), which cannot be read`,
        );
      const optionAt = words.slice(1, 3).findIndex((w) => w.startsWith("-"));
      const twoWordVerb = LEVEL_DENIED_COMMANDS.some((d) => {
        const dw = d.split(" ");
        return dw.length === 3 && dw[1] === words[1]?.toLowerCase();
      });
      if (optionAt === 0 || (optionAt === 1 && twoWordVerb))
        return no(
          `"${shown}" puts an option before the fleetctl verb is complete, so the verb cannot be read; write the verb first and its options after`,
        );
      const lower = words.map((w) => w.toLowerCase());
      const denied = LEVEL_DENIED_COMMANDS.find((d) =>
        startsWithWords(lower, d.split(" ")),
      );
      if (denied !== undefined)
        return no(
          `${denied} is run only by the First Mate or the owner; ask for it up the chain`,
        );
    }
    if (!patterns.some((p) => startsWithWords(words, p.trim().split(/\s+/))))
      return no(
        `"${shown}" is not one of the commands your template allows (${patterns.join(", ") || "none"})`,
      );
  }
  return { allowed: true };
}

/** The words an orchestrator reads when its command is refused. */
export function levelRefusalMessage(level: string, reason: string): string {
  return `Refused: ${reason}. You are an orchestrator (${level}): you plan and delegate through fleetctl and change nothing yourself. Do not try the same thing another way; if the work needs it, ask the rank above you in one line.`;
}

/** Git, quietly, for reading a file from a branch. */
function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  return { ok: r.status === 0, out: r.stdout ?? "" };
}

/**
 * The template that holds a level's shell, or why it cannot be read (review 0011). It is never
 * read from a file the level could write: the project's copy counts only as it is committed on
 * the base branch (`main`), read out of git; with none there, the built-in one holds. A copy in
 * the working folder that is not on the base branch is not looked at. A copy that names kits is
 * refused, because kits are read from files.
 */
export function levelTemplateFor(
  level: string,
  o: { repoRoot?: string; home?: string } = {},
): AgentTemplate | string {
  try {
    const builtin = builtinTemplates().find((t) => t.slug === level);
    if (
      o.repoRoot !== undefined &&
      git(o.repoRoot, ["rev-parse", "--git-dir"]).ok
    ) {
      const path = `${REPO_TEMPLATES_DIR}/${level}.toml`;
      const base = defaultBase(o.repoRoot);
      const listed = git(o.repoRoot, [
        "ls-tree",
        "--name-only",
        base,
        "--",
        path,
      ]);
      if (!listed.ok) return `the base branch ${base} cannot be read`;
      if (listed.out.trim() !== "") {
        const shown = git(o.repoRoot, ["show", `${base}:${path}`]);
        if (!shown.ok) return `${path} on ${base} cannot be read`;
        const copy = loadedTemplate(
          level,
          "repo",
          `${base}:${path}`,
          shown.out,
          builtin !== undefined,
        );
        if (copy.table?.kits !== undefined)
          return `${path} on ${base} names kits, and kits are read from files; list the tools in the template itself`;
        return toAgentTemplate(copy);
      }
    }
    if (builtin === undefined) return `no agent template named ${level}`;
    return toAgentTemplate(builtin);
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
