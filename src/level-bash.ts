// The shell commands an orchestrator below the First Mate may run (task P28.SS2.SH1.T1, review
// findings 4 and 5). An Admiral, a Commodore and a Captain plan and delegate through fleetctl and
// read; they change nothing themselves. Refusing Edit and Write by name is no guard while any
// shell command runs, so their shell is held to the command patterns of their own template
// (`Bash(fleetctl plan:*)`, `Bash(git log:*)`): every part of a command line must start with one
// of them. A command line is not parsed as bash: only one small plain form is accepted
// (`plainCommand`) and everything else is refused with a line that says what form to use. The
// shell runs a few programs only (`LEVEL_PROGRAMS`), none of which reads a file: files are read
// with the Read, Grep and Glob tools, and the same hook keeps Read and Grep off the fleet home's
// secrets file by what the file is, not by its name. Git commands and options are allowed by
// short lists, and a few
// fleetctl verbs are never theirs whatever the template says (secrets, teardown, merging and
// accepting). `fleetctl guard level` is the hook Claude Code runs before each shell command of
// such a launch; unlike the Berth's command guard, which is an accident net, it fails closed.
// Pure but for `runLevelHook`, which reads the level's template from the base branch in git or
// from the built-in set, never from a file the level could write.

import { spawnSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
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

/** The only programs the shell of these ranks runs, whatever a template names. Files are read with tools, not here. */
export const LEVEL_PROGRAMS: readonly string[] = [
  "fleetctl",
  "git",
  "ls",
  "pwd",
  "head",
  "tail",
  "grep",
  "wc",
];
/** Of those, the ones that only pass on what is piped into them: they are never given a file. */
const LEVEL_FILTERS: readonly string[] = ["head", "tail", "grep", "wc"];
/** The git commands these ranks run: all of them only read. */
export const GIT_READ_COMMANDS: readonly string[] = [
  "status",
  "log",
  "diff",
  "show",
  "blame",
  "rev-parse",
  "branch",
  "remote",
  "stash",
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
      const words = p.trim().split(/\s+/);
      const program = words[0] as string;
      if (!LEVEL_PROGRAMS.includes(program))
        out.push(
          `orchestrator-level template (rank ${rank}) allows the program ${program} (${entry}): its shell runs only ${LEVEL_PROGRAMS.join(", ")}; files are read with the Read, Grep and Glob tools`,
        );
      else if (program === "git" && !GIT_READ_COMMANDS.includes(words[1] ?? ""))
        out.push(
          `orchestrator-level template (rank ${rank}) allows ${words.slice(0, 2).join(" ")} (${entry}): of git it runs only ${GIT_READ_COMMANDS.join(", ")}`,
        );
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

/** One command of a line: its words, exactly as the program is handed them. */
export interface PlainPart {
  words: string[];
  /** It reads what the command before it wrote (it stands after a `|`). */
  piped: boolean;
}

/** The one line an agent reads when its command is not in the plain form. */
export const PLAIN_FORM =
  "write it in the plain form: one line; each word either made only of letters, digits and _ . / : = , @ % + - or else one text inside single quotes (no single quote or backslash inside it, so write do not for don't); commands joined only by && or |; the only redirects are the whole words 2>&1 and 2>/dev/null";

/** The characters of a word outside quotes. Not one of them means anything to a shell. */
const PLAIN_CHAR = /^[A-Za-z0-9_.\/:=,@%+-]$/;
/** The only redirects: stderr joined to stdout, and stderr dropped. */
const PLAIN_REDIRECTS = ["2>&1", "2>/dev/null"];

/**
 * A command line read in the one small form a level may write (reviews 0015 and 0016), as the
 * words of each command in it; anything outside the form is refused whole. This does not
 * imitate bash: it accepts only lines that mean the same to every shell. A word is plain
 * characters, or one text in single quotes; commands are joined by `&&` or `|`. There is no
 * escape character, no double quote, no comment, no variable, no pattern, no substitution, no
 * line break and no redirect but two fixed words, so there is nothing to interpret.
 */
export function plainCommand(
  command: string,
): { parts: PlainPart[] } | { refused: string } {
  const not = (what: string): { refused: string } => ({
    refused: `it ${what}; ${PLAIN_FORM}`,
  });
  // A line break, a tab or any other control character is refused wherever it stands, quoted or not.
  for (const ch of command) {
    const code = ch.codePointAt(0) as number;
    if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    )
      return not("holds a line break, a tab or another control character");
  }
  const parts: PlainPart[] = [];
  let words: string[] = [];
  let piped = false;
  const boundary = (at: number): boolean =>
    at >= command.length || " &|".includes(command[at] as string);
  for (let i = 0; i < command.length; ) {
    const ch = command[i] as string;
    if (ch === " ") {
      i++;
      continue;
    }
    if (ch === "&" || ch === "|") {
      const pipe = ch === "|";
      if (!pipe && command[i + 1] !== "&") return not("uses a single &");
      i += pipe ? 1 : 2;
      if (words.length === 0)
        return not("has a joining mark with no command before it");
      // A joining mark is followed by a command, never by another mark or the end.
      if (/^ *([&|]|$)/.test(command.slice(i)))
        return not(
          pipe && command[i] === "|"
            ? "uses ||, and commands are joined only by && or |"
            : "has a joining mark with no command after it",
        );
      parts.push({ words, piped });
      words = [];
      piped = pipe;
      continue;
    }
    if (ch === "'") {
      const close = command.indexOf("'", i + 1);
      if (close < 0) return not("leaves a quote open");
      const text = command.slice(i + 1, close);
      if (text.includes("\\"))
        return not("has a backslash inside single quotes");
      if (!boundary(close + 1))
        return not(
          "joins quoted text to other characters; a word is either plain or one text in single quotes",
        );
      words.push(text);
      i = close + 1;
      continue;
    }
    const redirect = PLAIN_REDIRECTS.find(
      (r) => command.startsWith(r, i) && boundary(i + r.length),
    );
    if (redirect !== undefined) {
      i += redirect.length;
      continue;
    }
    let end = i;
    while (end < command.length && PLAIN_CHAR.test(command[end] as string))
      end++;
    if (!boundary(end))
      return not(
        command[end] === "'"
          ? "joins quoted text to other characters; a word is either plain or one text in single quotes"
          : `uses ${command[end]} outside single quotes`,
      );
    words.push(command.slice(i, end));
    i = end;
  }
  if (words.length > 0) parts.push({ words, piped });
  return { parts };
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
  /^-(?:\d+|n\d+|U\d+|L[A-Za-z0-9_.\/:=,@%+-]+|S[A-Za-z0-9_.\/:=,@%+-]+|G[A-Za-z0-9_.\/:=,@%+-]+|[MC]\d+%?|u(?:no|all|normal))$/;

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
  // `git remote -v` and nothing else: every other word after `remote` changes the remotes.
  if (words[0] === "remote")
    return words.length === 2 && words[1] === "-v"
      ? undefined
      : (words.slice(1).find((w) => w !== "-v") ?? "remote");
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
  /** Whether that folder is inside a git repository's working folder. */
  insideRepo?: (dir: string) => boolean;
  /** Why a folder's own git settings would run a program, when they would. */
  repoConfig?: (dir: string) => string | undefined;
}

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
    const value = (sp < 0 ? "" : rest.slice(sp + 1)).trim();
    const signs = key === "log.showsignature";
    const plainOnly =
      signs ||
      key === "core.fsmonitor" ||
      key === "core.pager" ||
      key.startsWith("pager.");
    if (
      plainOnly &&
      PLAIN_VALUE.test(value) &&
      !(signs && /^(true|yes|on|1)$/i.test(value))
    )
      continue;
    return `${key} is set in this repository's own git settings`;
  }
  return undefined;
}

/** Whether a folder is inside a git repository's working folder. */
export function insideGitRepo(dir: string): boolean {
  const r = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: dir,
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  return r.status === 0 && (r.stdout ?? "").trim() === "true";
}

/** `a` begins with the words of `b`. */
function startsWithWords(a: readonly string[], b: readonly string[]): boolean {
  return b.length <= a.length && b.every((w, i) => a[i] === w);
}

/** A word of a git command that names a place outside the repository: a whole path, a drive, or a step up. */
function leavesRepo(word: string): boolean {
  if (word.startsWith("-")) return false;
  return (
    word.startsWith("/") ||
    /^[A-Za-z]:(\/|$)/.test(word) ||
    word.split(/[/:]/).includes("..")
  );
}

/**
 * Whether a level below the First Mate may run this shell command (reviews 0015 to 0017). The
 * line must be in the plain form; each command in it must be one of the few programs these
 * ranks run and start with one of the template's patterns; of git only commands and options
 * that read, inside this repository; and `head`, `tail`, `grep` and `wc` only on what is
 * piped into them, never on a file. Files are read with the Read, Grep and Glob tools.
 */
export function checkLevelCommand(
  command: string,
  patterns: readonly string[],
  c: LevelContext = {},
): LevelVerdict {
  const split = plainCommand(command);
  if ("refused" in split) return no(split.refused);
  for (const part of split.parts) {
    const words = [...part.words];
    const raw = words.join(" ");
    const shown = raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
    words[0] = (words[0] as string).replace(/\.exe$/i, "");
    const program = words[0];
    if (!LEVEL_PROGRAMS.includes(program))
      return no(
        `"${shown}" is not one of the commands your template allows (${patterns.join(", ") || "none"}); your shell runs only ${LEVEL_PROGRAMS.join(", ")}, and files are read with the Read, Grep and Glob tools`,
      );
    if (LEVEL_FILTERS.includes(program)) {
      // A filter passes on what is piped into it; given a file it would be a reader.
      if (!part.piped)
        return no(
          `${program} only narrows what another command prints (git log | ${program} ...); to read a file use the Read or Grep tool`,
        );
      const rest = words.slice(1);
      const option =
        program === "grep" ? /^-[ivcnEFwoxq]+$/ : /^-([A-Za-z]|n|c|\d+)$/;
      const texts = rest.filter((w) => !option.test(w));
      const fits =
        program === "grep"
          ? texts.length === 1
          : texts.every((w) => /^\d+$/.test(w));
      if (!fits)
        return no(
          program === "grep"
            ? "grep after a | takes its options (-i -v -c -n -E -F -w -o -x) and one text to look for, and no file; to search files use the Grep tool"
            : `${program} after a | takes only a count (${program} -5, ${program} -n 5), and no file; to read a file use the Read tool`,
        );
    }
    if (program === "git") {
      const sub = words[1] ?? "";
      if (!GIT_READ_COMMANDS.includes(sub))
        return no(
          `git ${sub} is not one of the git commands that only read (${GIT_READ_COMMANDS.join(", ")}); write git and the command first, with no option between them`,
        );
      if (sub === "stash" && words[2] !== "list")
        return no("of git stash only git stash list is yours");
      const bad = gitUnlistedOption(words.slice(1));
      if (bad !== undefined)
        return no(
          `git's ${bad} is not on the short list of git options that only read; options that write a file or run a program are never allowed, so use a plain option such as --oneline, --stat, --name-only, -p or --format=`,
        );
      const out = words.slice(2).find(leavesRepo);
      if (out !== undefined)
        return no(
          `git here reads this repository only, and ${out} names a place outside it; to read a file use the Read tool`,
        );
      if (c.cwd !== undefined) {
        // The settings first: no other git command runs in a repository whose own settings
        // would run a program.
        const runs = c.repoConfig?.(c.cwd);
        if (runs !== undefined)
          return no(
            `git here would run a program of the repository's own choosing (${runs}), and an orchestrator runs none`,
          );
        if (c.insideRepo !== undefined && !c.insideRepo(c.cwd))
          return no(
            "git here reads a repository only, and this folder is not inside one",
          );
      }
    }
    if (program === "fleetctl") {
      // The verb is read from its first words, so no option may stand between them
      // (`fleetctl task --json accept`).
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

const SECRETS_REFUSED =
  "it reads the fleet home's secrets file, which no level below the First Mate reads";

/** What the Read and Grep tools are judged with: the real file system, or a stand-in (tests). */
export interface ReadContext {
  cwd: string;
  /** The fleet home's secrets file. */
  secrets: string;
  /** Whether git ignores this file where a search of `dir` would look (so the search skips it). */
  ignored?: (dir: string, file: string) => boolean;
}

/**
 * Which file or folder a path really is, whatever it is called: its device and file number,
 * read through links, short names and the `\\\\?\\` and `\\\\localhost\\` spellings. Null when nothing
 * is there; the error's code when it cannot be told.
 */
function identity(path: string): string | null | { error: string } {
  try {
    const st = statSync(path, { bigint: true });
    return `${st.dev}:${st.ino}`;
  } catch (e) {
    const code = (e as { code?: string }).code ?? "unknown";
    return code === "ENOENT" || code === "ENOTDIR" ? null : { error: code };
  }
}

/** Whether git ignores `file` as seen from `dir` (a search there that honours ignore files skips it). */
export function gitIgnores(dir: string, file: string): boolean {
  const r = spawnSync("git", ["check-ignore", "-q", "--", file], {
    cwd: dir,
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  return r.status === 0;
}

/** Whether a search pattern for file names could pick the file: by its name or by its path under `dir`. */
function globReaches(glob: string, relative: string): boolean {
  if (glob.startsWith("!")) return false;
  try {
    const body = glob
      .replace(/[.+^$()|\\]/g, "\\$&")
      .replace(
        /\{([^{}]*)\}/g,
        (_, list: string) => `(${list.split(",").join("|")})`,
      )
      .replace(/\*\*\/?/g, "\u0001")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")
      .split("\u0001")
      .join(".*");
    const re = new RegExp(`^${body}$`, "i");
    const name = relative.split("/").pop() as string;
    return re.test(name) || re.test(relative);
  } catch {
    // A pattern that cannot be read is taken to reach it.
    return true;
  }
}

/**
 * Whether a level may read with the Read or Grep tool what the call names (review 0017). The
 * secrets file is known by what it is, not by its name: the path is resolved first, so a link,
 * a short name or another spelling of the path is the same file. A Grep through a folder that
 * holds it is allowed only when the search skips it: git ignores the file there, and no file
 * pattern or type of the call reaches it.
 */
export function checkLevelRead(
  tool: "Read" | "Grep",
  input: { path?: string; glob?: string; type?: string },
  c: ReadContext,
): LevelVerdict {
  const secret = identity(c.secrets);
  if (secret === null) return { allowed: true }; // no secrets file: nothing to keep
  if (typeof secret !== "string")
    return no(
      `the fleet home's secrets file cannot be looked at (${secret.error})`,
    );
  const target = resolve(c.cwd, input.path ?? ".");
  const at = identity(target);
  if (at === null) return { allowed: true }; // nothing there to read
  if (typeof at !== "string")
    return no(`what ${target} really is cannot be told (${at.error})`);
  if (at === secret) return no(SECRETS_REFUSED);
  if (tool === "Read") return { allowed: true };
  // Does the folder being searched hold the secrets file? Walk up from the file.
  let real: string;
  try {
    real = realpathSync.native(c.secrets);
  } catch (e) {
    return no(
      `the fleet home's secrets file cannot be looked at (${(e as { code?: string }).code ?? "unknown"})`,
    );
  }
  const steps: string[] = [];
  let holds = false;
  for (let dir = dirname(real), name = basename(real); ; ) {
    steps.unshift(name);
    const id = identity(dir);
    if (id === at) {
      holds = true;
      break;
    }
    const up = dirname(dir);
    if (up === dir) break;
    name = basename(dir);
    dir = up;
  }
  if (!holds) return { allowed: true };
  const way =
    "give the search a folder inside the project that does not hold the fleet home, for example src or docs";
  // A search started inside an ignored folder does not skip what is in it.
  if ((c.ignored ?? gitIgnores)(target, target))
    return no(
      `${SECRETS_REFUSED}, and this search starts in a folder git ignores, so it would not skip it; ${way}`,
    );
  if (!(c.ignored ?? gitIgnores)(target, real))
    return no(
      `${SECRETS_REFUSED}, and this search goes through the folder that holds it without skipping it; ${way}`,
    );
  if (input.type !== undefined && /^json/i.test(input.type))
    return no(
      `${SECRETS_REFUSED}, and a search of type ${input.type} through the folder that holds it reaches it; ${way}`,
    );
  if (input.glob !== undefined && globReaches(input.glob, steps.join("/")))
    return no(
      `${SECRETS_REFUSED}, and the file pattern ${input.glob} reaches it; ${way}`,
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
 * agent. A shell command is held to the plain form and the template; Read and Grep are kept off
 * the secrets file. Anything that cannot be read is refused: this is a rule, not an accident net.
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
  let args: Record<string, unknown>;
  let cwd: string;
  try {
    const input = JSON.parse(stdin) as {
      tool_name?: unknown;
      tool_input?: Record<string, unknown>;
      cwd?: unknown;
    };
    tool = input.tool_name;
    args = input.tool_input ?? {};
    cwd =
      typeof input.cwd === "string" && input.cwd !== ""
        ? input.cwd
        : process.cwd();
  } catch {
    return refuse("the command could not be read");
  }
  if (tool === "Read" || tool === "Grep") {
    const path = tool === "Read" ? args.file_path : args.path;
    if (tool === "Read" && typeof path !== "string")
      return refuse("the file to read could not be read from the call");
    for (const [name, value] of [
      ["path", path],
      ["glob", args.glob],
      ["type", args.type],
    ] as const)
      if (value !== undefined && typeof value !== "string")
        return refuse(`the ${name} of the call could not be read`);
    let secrets: string;
    try {
      secrets = secretsFile(
        getFleetHome({
          ...(o.home === undefined ? {} : { home: o.home }),
          ...(o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome }),
        }),
      );
    } catch (e) {
      return refuse(
        `the fleet home cannot be found (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    const v = checkLevelRead(
      tool,
      {
        ...(typeof path === "string" ? { path } : {}),
        ...(typeof args.glob === "string" ? { glob: args.glob } : {}),
        ...(typeof args.type === "string" ? { type: args.type } : {}),
      },
      { cwd, secrets },
    );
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
    {
      cwd,
      insideRepo: insideGitRepo,
      repoConfig: o.repoConfig ?? repoConfigRuns,
    },
  );
  return v.allowed ? { code: 0 } : refuse(v.reason ?? "not allowed");
}
