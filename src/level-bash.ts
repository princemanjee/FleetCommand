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
import { homedir } from "node:os";
import {
  type AgentTemplate,
  builtinTemplates,
  type LoadedTemplate,
  loadedTemplate,
  REPO_TEMPLATES_DIR,
  toAgentTemplate,
} from "./agent-templates.ts";
import { defaultBase } from "./berth.ts";
import { getFleetHome } from "./fleet-home.ts";
import { secretsFile } from "./secret-store.ts";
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

/**
 * The git options a level may use: a short list of ones that only read (review 0013). An option
 * is allowed by its whole name and never by a start of it, so nothing that writes a file or runs
 * a program (`--output`, `--ext-diff`, `--textconv`, `-c`, `--exec-path`) has to be named here.
 */
const GIT_FLAGS: ReadonlySet<string> = new Set([
  "--oneline",
  "--stat",
  "--shortstat",
  "--numstat",
  "--summary",
  "--raw",
  "--name-only",
  "--name-status",
  "--graph",
  "--decorate",
  "--no-decorate",
  "--all",
  "--branches",
  "--tags",
  "--remotes",
  "--patch",
  "--no-patch",
  "--cached",
  "--staged",
  "--merges",
  "--no-merges",
  "--first-parent",
  "--reverse",
  "--follow",
  "--abbrev-commit",
  "--no-abbrev-commit",
  "--color",
  "--no-color",
  "--short",
  "--branch",
  "--porcelain",
  "--long",
  "--verbose",
  "--list",
  "--show-current",
  "--show-toplevel",
  "--show-prefix",
  "--abbrev-ref",
  "--symbolic-full-name",
  "--verify",
  "--quiet",
  "--is-inside-work-tree",
  "--git-dir",
  "--git-common-dir",
  "--ignore-all-space",
  "--ignore-space-change",
  "--ignore-blank-lines",
  "--word-diff",
  "--no-renames",
  "--find-renames",
  "--find-copies",
  "--no-ext-diff",
  "--no-textconv",
  "--exit-code",
  "--check",
  "--text",
  "--cc",
  "--full-history",
  "--date-order",
  "--topo-order",
  "--source",
  "--left-right",
  "--cherry-pick",
  "--root",
  "--ignored",
  "--untracked-files",
  "--regexp-ignore-case",
  "--fixed-strings",
  "--relative",
  "--no-relative",
  "--show-name",
  "--show-number",
  "--show-email",
  "-p",
  "-u",
  "-s",
  "-v",
  "-vv",
  "-a",
  "-r",
  "-l",
  "-q",
  "-w",
  "-b",
  "-e",
  "-t",
  "-z",
  "-m",
  "-i",
  "-sb",
  "-bs",
  "-M",
  "-C",
  "-n",
  "-L",
  "-S",
  "-G",
  "-U",
]);
/** The same, for the ones that carry a value (`--format=%h` or `--format %h`). */
const GIT_VALUED: ReadonlySet<string> = new Set([
  "--format",
  "--pretty",
  "--since",
  "--until",
  "--after",
  "--before",
  "--author",
  "--committer",
  "--grep",
  "--max-count",
  "--skip",
  "--date",
  "--diff-filter",
  "--abbrev",
  "--sort",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--unified",
  "--color",
  "--word-diff",
  "--decorate",
  "--untracked-files",
  "--porcelain",
  "--find-renames",
  "--find-copies",
  "--relative",
  "--ignore-submodules",
  "--short",
  "--stat",
]);
/** Short options written together with their value: `-5`, `-n5`, `-U3`, `-L1,9`, `-Sword`, `-M90%`. */
const GIT_SHORT_VALUED =
  /^-(?:\d+|n\d+|U\d+|L.+|S.+|G.+|[MC]\d+%?|u(?:no|all|normal))$/;

/** `git branch` has its own list: there `-m`, `-C`, `-u` and `-f` rename, copy and set, so only listing is on it. */
const GIT_BRANCH_FLAGS: ReadonlySet<string> = new Set([
  "--list",
  "-l",
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "--show-current",
  "--color",
  "--no-color",
]);
const GIT_BRANCH_VALUED: ReadonlySet<string> = new Set([
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--format",
  "--sort",
  "--points-at",
  "--color",
]);

/**
 * The first option in these words (the git command and what follows it) that is not on the
 * short list, if any. Words after `--` are paths.
 */
function gitUnlistedOption(words: readonly string[]): string | undefined {
  if (words[0] === "branch") {
    for (const w of words.slice(1)) {
      if (!w.startsWith("-")) continue;
      const eq = w.indexOf("=");
      const name = eq > 0 ? w.slice(0, eq) : w;
      if (
        eq > 0
          ? GIT_BRANCH_VALUED.has(name)
          : GIT_BRANCH_FLAGS.has(w) || GIT_BRANCH_VALUED.has(w)
      )
        continue;
      return w;
    }
    return undefined;
  }
  for (const w of words) {
    if (w === "--") return undefined;
    if (!w.startsWith("-") || w === "-") continue;
    const eq = w.indexOf("=");
    if (w.startsWith("--") && eq > 0) {
      if (GIT_VALUED.has(w.slice(0, eq))) continue;
      return w;
    }
    if (GIT_FLAGS.has(w) || GIT_VALUED.has(w) || GIT_SHORT_VALUED.test(w))
      continue;
    return w;
  }
  return undefined;
}

/** What a command is judged against besides its template (the hook fills these in). */
export interface LevelContext {
  /** The folder the command runs in. */
  cwd?: string;
  /** The user's home folder, for `~`. */
  home?: string;
  /** The fleet home's secrets file, which no level below the First Mate reads. */
  secrets?: string;
  /** Why a folder's own git settings would run a program, when they would. */
  repoConfig?: (dir: string) => string | undefined;
}

/** A path with forward slashes; git bash's `/c/Users` is `c:/Users` when the machine has drives. */
function slashes(p: string, drives: boolean): string {
  const s = p.replace(/\\/g, "/");
  const d = /^\/([a-zA-Z])(?=\/|$)/.exec(s);
  return drives && d !== null ? `${d[1]}:${s.slice(2)}` : s;
}

/** `p` as a whole path, read from the folder `dir`; `~` is the home folder. Lower case, for comparing. */
function wholePath(
  dir: string,
  p: string,
  home: string | undefined,
  drives: boolean,
): string {
  let s = slashes(p, drives);
  if (home !== undefined && (s === "~" || s.startsWith("~/")))
    s = slashes(home, drives) + s.slice(1);
  if (!s.startsWith("/") && !/^[a-zA-Z]:/.test(s))
    s = `${slashes(dir, drives)}/${s}`;
  const out: string[] = [];
  for (const seg of s.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return `${s.startsWith("/") ? "/" : ""}${out.join("/")}`.toLowerCase();
}

/** A path with shell pattern marks as a test of whole paths. */
function patternTest(path: string): RegExp {
  const body = path
    .replace(/\[[^\]]*\]?/g, "\u0000")
    .replace(/[.+^$(){}|\\]/g, "\\$&")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .split("\u0000")
    .join("[^/]");
  return new RegExp(`^${body}$`);
}

/**
 * Whether a word names the secrets file ("file") or a folder that holds it ("folder"), read
 * from any of the folders the command may run in. A pattern the shell would fill in counts when
 * it could become either.
 */
function secretHit(
  word: Word,
  dirs: readonly string[],
  c: LevelContext,
): "file" | "folder" | undefined {
  if (c.secrets === undefined) return undefined;
  const drives = /^[a-zA-Z]:/.test(c.secrets);
  const file = wholePath("/", c.secrets, c.home, drives);
  const folders: string[] = [];
  for (
    let at = file.lastIndexOf("/");
    at > 0;
    at = file.lastIndexOf("/", at - 1)
  )
    folders.push(file.slice(0, at));
  if (file.startsWith("/")) folders.push("/");
  const texts = [word.text];
  const eq = word.text.indexOf("=");
  if (word.text.startsWith("-") && eq > 0) texts.push(word.text.slice(eq + 1));
  let folder = false;
  for (const dir of dirs)
    for (const t of texts) {
      const full = wholePath(dir, t, c.home, drives);
      if (!word.glob) {
        if (full === file) return "file";
        if (folders.includes(full)) folder = true;
      } else {
        const re = patternTest(full);
        if (re.test(file)) return "file";
        if (folders.some((f) => re.test(f))) folder = true;
      }
    }
  return folder ? "folder" : undefined;
}

/** Whether a grep reads the folders it is given: `-r`, `-R`, `--recursive` and their kin. */
function grepIsRecursive(words: readonly string[]): boolean {
  return words.some(
    (w) =>
      /^-[a-zA-Z]*[rRd]/.test(w) ||
      w.startsWith("--recursive") ||
      w.startsWith("--dereference-recursive") ||
      w.startsWith("--directories"),
  );
}

const SECRETS_REFUSED =
  "it reads the fleet home's secrets file, which no level below the First Mate reads";

/** The keys of a repository's own git settings that make a reading command run a program. */
const REPO_CONFIG_KEYS =
  "^(core\\.pager|pager\\..*|core\\.fsmonitor|diff\\.external|diff\\..*\\.(textconv|command)|filter\\..*\\.(clean|smudge|process)|gpg\\..*program|log\\.showsignature)$";
const PLAIN_VALUE = /^(|true|false|yes|no|on|off|0|1|cat)$/i;

/**
 * Why git in this folder would run a program of the repository's own choosing (review 0014): a
 * pager, a file-watch program, an outside diff, a text converter, a filter or a signature check
 * set in the repository's own settings. The owner's settings for the whole machine are theirs
 * and are not judged. An alias needs no check: git never lets one stand in for a built-in
 * command, and a level runs built-in commands only.
 */
export function repoConfigRuns(dir: string): string | undefined {
  const r = spawnSync(
    "git",
    ["config", "--show-scope", "--get-regexp", REPO_CONFIG_KEYS],
    { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 20_000 },
  );
  // No such folder or no git: the command itself cannot run either. 1: no such setting.
  if (r.error !== undefined || r.status === 1) return undefined;
  if (r.status !== 0) return `its git settings cannot be read in ${dir}`;
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const scope = line.slice(0, tab);
    if (scope !== "local" && scope !== "worktree") continue;
    const rest = line.slice(tab + 1);
    const sp = rest.indexOf(" ");
    const key = sp < 0 ? rest : rest.slice(0, sp);
    const value = sp < 0 ? "" : rest.slice(sp + 1);
    const plainOnly =
      key === "core.fsmonitor" ||
      key === "core.pager" ||
      key.startsWith("pager.") ||
      key === "log.showsignature";
    if (
      plainOnly &&
      PLAIN_VALUE.test(value.trim()) &&
      !(key === "log.showsignature" && /^(true|yes|on|1)$/i.test(value.trim()))
    )
      continue;
    return `${key} is set in this repository's own git settings`;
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
  c: LevelContext = {},
): LevelVerdict {
  const split = commandParts(command);
  if ("refused" in split) return no(split.refused);
  // Every folder the parts may run in: where the command starts, and after each `cd`.
  const drives = /^[a-zA-Z]:/.test(c.secrets ?? c.cwd ?? "");
  let dirs: string[] = [wholePath("/", c.cwd ?? "/", c.home, drives)];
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
    // The secrets file, by any program and any spelling of its path.
    const recursive = words[0] === "grep" && grepIsRecursive(words.slice(1));
    for (const w of read.words.slice(1)) {
      const hit = secretHit(w, dirs, c);
      if (hit === "file" || (hit === "folder" && recursive))
        return no(
          hit === "file"
            ? SECRETS_REFUSED
            : `${SECRETS_REFUSED}, and this search goes through the folder that holds it; search a folder inside the project, for example src or docs`,
        );
    }
    if (words[0] === "cd") {
      const to = read.words[1];
      if (
        read.words.length !== 2 ||
        to === undefined ||
        to.glob ||
        to.text.startsWith("-")
      )
        return no(
          `"${shown}" does not name one plain folder, so where the next command runs cannot be read; write cd <folder>`,
        );
      // A cd in a pipe changes nothing, so the folders before it stay possible too.
      dirs = [
        ...new Set([
          ...dirs,
          ...dirs.map((d) => wholePath(d, to.text, c.home, drives)),
        ]),
      ];
      if (dirs.length > 32)
        return no("it changes folder too many times to be read");
    }
    if (words[0] === "git") {
      // `git -C <folder> log` and `git --no-pager log` are `git log`: where it reads, not what it does.
      let at = dirs;
      for (;;) {
        const folder = words[2];
        if (words[1] === "-C" && folder !== undefined) {
          at = at.map((d) => wholePath(d, folder, c.home, drives));
          words = ["git", ...words.slice(3)];
        } else if (words[1] === "--no-pager")
          words = ["git", ...words.slice(2)];
        else break;
      }
      const bad = gitUnlistedOption(words.slice(1));
      if (bad !== undefined)
        return no(
          `git's ${bad} is not on the short list of git options that only read; options that write a file or run a program are never allowed, so use a plain option such as --oneline, --stat, --name-only, -p or --format=`,
        );
      if (c.repoConfig !== undefined)
        for (const d of at) {
          const runs = c.repoConfig(d);
          if (runs !== undefined)
            return no(
              `git here would run a program of the repository's own choosing (${runs}), and an orchestrator runs none`,
            );
        }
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

/**
 * Whether a level may read with the Read or Grep tool what the call names: never the fleet
 * home's secrets file, and no search through the folder that holds it.
 */
export function checkLevelRead(
  tool: "Read" | "Grep",
  path: string | undefined,
  c: LevelContext,
): LevelVerdict {
  const at = [
    wholePath("/", c.cwd ?? "/", c.home, /^[a-zA-Z]:/.test(c.secrets ?? "")),
  ];
  const hit = secretHit({ text: path ?? ".", glob: false }, at, c);
  if (hit === "file") return no(SECRETS_REFUSED);
  if (hit === "folder" && tool === "Grep")
    return no(
      `${SECRETS_REFUSED}, and this search goes through the folder that holds it; give the search a folder inside the project, for example src or docs`,
    );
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
 * A level's template as text, or why it cannot be read (reviews 0011 and 0014). It is never
 * read from a file the level could write: the project's copy counts only as it is committed on
 * the base branch (`main`), read out of git; with none there, the built-in one holds. A copy in
 * the working folder that is not on the base branch is not looked at, by the guard or by the
 * start. A copy that names kits is refused, because kits are read from files.
 */
export function levelTemplateSource(
  level: string,
  repoRoot?: string,
): LoadedTemplate | string {
  try {
    const builtin = builtinTemplates().find((t) => t.slug === level);
    if (
      repoRoot !== undefined &&
      git(repoRoot, ["rev-parse", "--git-dir"]).ok
    ) {
      const path = `${REPO_TEMPLATES_DIR}/${level}.toml`;
      const base = defaultBase(repoRoot);
      const listed = git(repoRoot, [
        "ls-tree",
        "--name-only",
        base,
        "--",
        path,
      ]);
      if (!listed.ok) return `the base branch ${base} cannot be read`;
      if (listed.out.trim() !== "") {
        const shown = git(repoRoot, ["show", `${base}:${path}`]);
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
        return copy;
      }
    }
    return builtin ?? `no agent template named ${level}`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** The template that holds a level's shell, checked, or why it cannot be read. */
export function levelTemplateFor(
  level: string,
  o: { repoRoot?: string } = {},
): AgentTemplate | string {
  try {
    const source = levelTemplateSource(level, o.repoRoot);
    return typeof source === "string" ? source : toAgentTemplate(source);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * Judge one hook call (`fleetctl guard level --level <level> [--repo <root>]`): Claude Code's
 * JSON for a tool call on standard input. 0 lets it run; 2 refuses it, with the words for the
 * agent. A shell command is held to the template; Read and Grep are kept off the secrets file.
 * Anything that cannot be read is refused: this is a rule, not an accident net.
 */
export function runLevelHook(
  stdin: string,
  o: {
    level: string;
    repoRoot?: string;
    /** The user's home folder (tests). */
    home?: string;
    /** The fleet home (tests). */
    fleetHome?: string;
    /** Replaces the look at a repository's own git settings (tests). */
    repoConfig?: (dir: string) => string | undefined;
  },
): { code: 0 | 2; message?: string } {
  const refuse = (reason: string): { code: 2; message: string } => ({
    code: 2,
    message: levelRefusalMessage(o.level, reason),
  });
  let tool: unknown;
  let args: { command?: unknown; file_path?: unknown; path?: unknown };
  let cwd: unknown;
  try {
    const input = JSON.parse(stdin) as {
      tool_name?: unknown;
      tool_input?: typeof args;
      cwd?: unknown;
    };
    tool = input.tool_name;
    args = input.tool_input ?? {};
    cwd = input.cwd;
  } catch {
    return refuse("the command could not be read");
  }
  let c: LevelContext;
  try {
    const home = o.home ?? homedir();
    c = {
      cwd: typeof cwd === "string" && cwd !== "" ? cwd : process.cwd(),
      home,
      secrets: secretsFile(
        getFleetHome({
          ...(o.home === undefined ? {} : { home: o.home }),
          ...(o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome }),
        }),
      ),
      repoConfig: o.repoConfig ?? repoConfigRuns,
    };
  } catch (e) {
    return refuse(
      `the fleet home cannot be found (${e instanceof Error ? e.message : String(e)})`,
    );
  }
  if (tool === "Read" || tool === "Grep") {
    const path = tool === "Read" ? args.file_path : args.path;
    if (tool === "Read" && typeof path !== "string")
      return refuse("the file to read could not be read from the call");
    if (path !== undefined && typeof path !== "string")
      return refuse("the folder to search could not be read from the call");
    const v = checkLevelRead(tool, path, c);
    return v.allowed ? { code: 0 } : refuse(v.reason ?? "not allowed");
  }
  // The other tools are not judged here; the tools that edit files are off at launch.
  if (typeof tool === "string" && tool !== "Bash" && tool !== "PowerShell")
    return { code: 0 };
  if (typeof args.command !== "string")
    return refuse("the command could not be read");
  const template = levelTemplateFor(o.level, o);
  if (typeof template === "string")
    return refuse(`your template cannot be read (${template})`);
  const v = checkLevelCommand(
    args.command,
    bashPatterns(template.tools.allow),
    c,
  );
  return v.allowed ? { code: 0 } : refuse(v.reason ?? "not allowed");
}
