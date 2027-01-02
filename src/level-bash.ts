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
import { readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  type AgentTemplate,
  builtinTemplates,
  type LoadedTemplate,
  loadedTemplate,
  REPO_TEMPLATES_DIR,
  toAgentTemplate,
} from "./agent-templates.ts";
import { oldSpelling } from "./args.ts";
import { defaultBase } from "./berth.ts";
import { getFleetHome } from "./fleet-home.ts";
import { toolName, toolPattern } from "./harness-limits.ts";
import { readPlan } from "./plan-store.ts";
import { SECRETS_SYNC_FILE, secretsFile } from "./secret-store.ts";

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
  "fleetctl plan accept",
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
      else {
        // The same check a command gets: a rule that names a command a level may not run is
        // refused here, before any launch (review 0022, point 6).
        const asCommand = LEVEL_FILTERS.includes(program)
          ? words.length === 1
            ? { allowed: true }
            : { allowed: false, reason: `${program} takes no words in a rule` }
          : program === "fleetctl" && words.length < 2
            ? {
                allowed: false,
                reason: "fleetctl alone is every fleetctl verb: name the verb",
              }
            : checkLevelCommand(words.join(" "), [words.join(" ")]);
        if (!asCommand.allowed)
          out.push(
            `orchestrator-level template (rank ${rank}) allows ${words.join(" ")} (${entry}): ${
              LEVEL_DENIED_COMMANDS.some((d) =>
                under(asRead(words).join(" "), d),
              )
                ? "only the First Mate or the owner runs it, so take it off tools.allow"
                : (asCommand.reason ?? "it is not a command these ranks run")
            }`,
          );
      }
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
const PLAIN_CHAR = /^[A-Za-z0-9_./:=,@%+-]$/;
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
 * The git options a level may use, per git command (reviews 0013 and 0020): a short list of
 * options that only read, and none that takes a file name. An option is allowed by its whole
 * name and never by a start of it, so nothing that writes a file or runs a program has to be
 * named here. `flags` stand alone; `valued` carry a value after `=` in the same word
 * (`'--format=%h %s'`); `short` are short options written together with a number or a word.
 */
interface GitOptions {
  flags: readonly string[];
  valued: readonly string[];
  /** Of those, the ones git also takes with the value as the next word (tried on git 2.54). */
  spaced?: readonly string[];
  short?: RegExp;
}
const SHOWS_COMMITS = [
  "--oneline",
  "--graph",
  "--decorate",
  "--no-decorate",
  "--abbrev-commit",
  "--no-abbrev-commit",
  "--no-color",
  "--stat",
  "--shortstat",
  "--numstat",
  "--name-only",
  "--name-status",
  "--summary",
  "--patch",
  "--no-patch",
  "-p",
  "-s",
  "--no-ext-diff",
  "--no-textconv",
  "--cc",
  "-m",
];
const PICKS_COMMITS = [
  "--all",
  "--branches",
  "--tags",
  "--remotes",
  "--merges",
  "--no-merges",
  "--first-parent",
  "--reverse",
  "--follow",
  "--full-history",
  "--date-order",
  "--topo-order",
  "--source",
  "--left-right",
  "--cherry-pick",
  "-i",
  "--regexp-ignore-case",
  "--fixed-strings",
  "-n",
];
const SHOWS_VALUED = [
  "--format",
  "--pretty",
  "--date",
  "--abbrev",
  "--diff-filter",
];
const PICKS_VALUED = [
  "--since",
  "--until",
  "--after",
  "--before",
  "--author",
  "--committer",
  "--grep",
  "--max-count",
  "--skip",
];
/**
 * `git log --since '2 days ago'`: git reads the next word as the value. Not `--format`, `--pretty`
 * or `--abbrev`: after those git itself reads the next word as a commit and fails.
 */
const PICKS_SPACED = [...PICKS_VALUED, "--date", "--diff-filter"];
const PLAIN_WORD = "[A-Za-z0-9_.\\/:=,@%+-]+";
const GIT_OPTIONS: Readonly<Record<string, GitOptions>> = {
  status: {
    flags: [
      "-s",
      "--short",
      "-b",
      "--branch",
      "-sb",
      "-bs",
      "--long",
      "--porcelain",
      "--ignored",
      "-uno",
      "-uall",
      "-unormal",
    ],
    valued: ["--porcelain", "--untracked-files"],
  },
  log: {
    flags: [...SHOWS_COMMITS, ...PICKS_COMMITS],
    valued: [...SHOWS_VALUED, ...PICKS_VALUED],
    spaced: PICKS_SPACED,
    short: new RegExp(`^-(?:\\d+|n\\d+|U\\d+|S${PLAIN_WORD}|G${PLAIN_WORD})$`),
  },
  show: {
    flags: SHOWS_COMMITS,
    valued: SHOWS_VALUED,
    spaced: ["--date", "--diff-filter"],
    short: /^-U\d+$/,
  },
  diff: {
    flags: [
      "--stat",
      "--shortstat",
      "--numstat",
      "--name-only",
      "--name-status",
      "--summary",
      "--raw",
      "--cached",
      "--staged",
      "--patch",
      "--no-patch",
      "-p",
      "-s",
      "-w",
      "-b",
      "--ignore-all-space",
      "--ignore-space-change",
      "--ignore-blank-lines",
      "--word-diff",
      "--no-renames",
      "--find-renames",
      "-M",
      "--no-ext-diff",
      "--no-textconv",
      "--exit-code",
      "--check",
      "--text",
      "--no-color",
      "--quiet",
    ],
    valued: ["--diff-filter", "--abbrev", "--unified", "--word-diff"],
    spaced: ["--diff-filter"],
    short: new RegExp(`^-(?:U\\d+|M\\d+%?|S${PLAIN_WORD}|G${PLAIN_WORD})$`),
  },
  // Of blame only -L: every other option of it either takes a file name (-S, --contents,
  // --ignore-revs-file) or is not needed to read who wrote a line.
  blame: { flags: ["-L"], valued: [], short: /^-L\d+(,\+?\d+)?$/ },
  "rev-parse": {
    flags: [
      "--show-toplevel",
      "--show-prefix",
      "--abbrev-ref",
      "--symbolic-full-name",
      "--short",
      "--verify",
      "-q",
      "--quiet",
      "--is-inside-work-tree",
      "--git-dir",
      "--git-common-dir",
    ],
    valued: ["--short"],
  },
  // Listing branches only: -m, -C, -u and -f rename, copy and set there.
  branch: {
    flags: [
      "--list",
      "-l",
      "-a",
      "--all",
      "-r",
      "--remotes",
      "-v",
      "-vv",
      "--verbose",
      "--no-color",
    ],
    valued: [
      "--contains",
      "--no-contains",
      "--merged",
      "--no-merged",
      "--format",
      "--sort",
      "--points-at",
    ],
    spaced: [
      "--contains",
      "--no-contains",
      "--merged",
      "--no-merged",
      "--format",
      "--sort",
      "--points-at",
    ],
  },
  remote: { flags: ["-v"], valued: [] },
  stash: {
    flags: ["--oneline", "--stat"],
    valued: ["--format"],
    short: /^-\d+$/,
  },
};

/** A count or a line range standing alone: the value of `-n` or `-L`. */
const NUMBER_WORD = /^\d+(,\+?\d+)?$/;
/** A file or folder inside the repository: these characters only, read from the repository's top. */
const REPO_PATH = /^[A-Za-z0-9._/-]+$/;
/** A commit by name: a branch, a tag, a hash, with `~2` or `^` after it, or two of them with dots between. */
const REVISION = /^[A-Za-z0-9._/~^-]+$/;
/** Names Windows gives to devices, in any folder and with any ending. */
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(\..*)?$/i;

/** Why a word is not a plain path inside the repository, or undefined when it is one. */
function pathProblem(path: string): string | undefined {
  if (!REPO_PATH.test(path))
    return "a path in a git command is made of letters, digits, dot, dash, underscore and slash only";
  if (path.startsWith("/"))
    return "a path in a git command starts at the repository's top, not at /";
  const segments = path.split("/");
  if (segments.includes(".."))
    return "a path in a git command does not step up with ..";
  if (segments.some((p) => DEVICE_NAME.test(p)))
    return "it names a device, not a file";
  if (segments.some((p) => p !== "." && p.endsWith(".")))
    return "a name in it ends in a dot";
  return undefined;
}

/**
 * Why a word of a git command that is not an option is refused (review 0019), or undefined. It
 * must be a count, a commit by name, a path inside the repository, or `<commit>:<path>` with a
 * commit git knows; a colon stands nowhere else, so `C:secrets.json` is no path. Every path is
 * also looked up as a real file and refused when it is a secret file.
 */
function gitWordProblem(
  word: string,
  branchPattern: boolean,
  c: LevelContext,
): string | undefined {
  if (NUMBER_WORD.test(word)) return undefined;
  let path: string | undefined;
  const colon = word.indexOf(":");
  if (colon >= 0) {
    const commit = word.slice(0, colon);
    path = word.slice(colon + 1);
    if (path.includes(":")) return "it has more than one colon";
    if (
      commit.length < 2 ||
      !REVISION.test(commit) ||
      commit.startsWith("-") ||
      commit.startsWith("~")
    )
      return `a colon stands only in <commit>:<path>, and ${commit === "" ? "nothing" : commit} is not a commit by name`;
    if (
      c.cwd !== undefined &&
      c.knownCommit !== undefined &&
      !c.knownCommit(c.cwd, commit)
    )
      return `a colon stands only in <commit>:<path>, and git knows no commit ${commit}`;
    const bad = pathProblem(path);
    if (bad !== undefined) return bad;
  } else if (branchPattern && /^[A-Za-z0-9._/*-]+$/.test(word))
    return undefined;
  else if (REVISION.test(word) && !word.startsWith("~")) {
    // A commit by name or a path: the same characters, so it is held to a path's rules too.
    if (REPO_PATH.test(word)) {
      const bad = pathProblem(word);
      if (bad !== undefined) return bad;
      path = word;
    } else if (word.startsWith("/") || word.split("/").includes(".."))
      return "a path in a git command starts at the repository's top and does not step up";
  } else
    return `it is not a count, a commit by name, a path inside the repository or <commit>:<path>; to give an option a value with other characters write both as one quoted word, for example '--format=%h %s' or '--since=2 days ago'`;
  if (
    path !== undefined &&
    c.cwd !== undefined &&
    c.secretFiles !== undefined
  ) {
    const at = identity(resolve(c.cwd, path));
    if (at !== null && typeof at !== "string")
      return `what ${path} really is cannot be told (${at.error})`;
    for (const secret of c.secretFiles)
      if (at !== null && identity(secret) === at)
        return SECRETS_REFUSED.slice(3);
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
  /** Whether git in that folder knows a commit by this name. */
  knownCommit?: (dir: string, name: string) => boolean;
  /** The fleet home's secret files, which no level below the First Mate reads. */
  secretFiles?: readonly string[];
  /** The plan items this level may set done: those below the item it holds. Undefined: none can be told. */
  ownItems?: ReadonlySet<string>;
  /** The rank: it sets done only what is below it. */
  level?: string;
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
 * command, and a level runs built-in commands only. When the settings cannot be read (git does
 * not start, or does not answer in time) that is a reason too: nothing is let through unread.
 */
export function repoConfigRuns(
  dir: string,
  run: typeof spawnSync = spawnSync,
): string | undefined {
  const r = run(
    "git",
    ["config", "--show-scope", "--get-regexp", REPO_CONFIG_KEYS],
    { cwd: dir, encoding: "utf8", windowsHide: true, timeout: timeLeft() },
  );
  if (r.error !== undefined || r.status === null)
    return `the repository's git settings could not be read (${(r.error as { code?: string } | undefined)?.code ?? "git did not answer"})`;
  if (r.status === 1) return undefined; // no such setting
  if (r.status !== 0)
    return `the repository's git settings could not be read in ${dir}`;
  for (const line of String(r.stdout ?? "").split(/\r?\n/)) {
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
  const r = git(dir, ["rev-parse", "--is-inside-work-tree"]);
  return r.ok && r.out.trim() === "true";
}

/** Whether git in a folder knows a commit by this name. */
export function gitKnowsCommit(dir: string, name: string): boolean {
  return git(dir, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${name}^{commit}`,
  ]).ok;
}

/** A command's words with fleetctl's own in the spelling it reads them in: `mission` is judged as `task`. */
function asRead(words: readonly string[]): string[] {
  const [program, ...rest] = words;
  return program === "fleetctl" ? [program, ...oldSpelling(rest)] : [...words];
}

/** `a` begins with the words of `b`. */
function startsWithWords(a: readonly string[], b: readonly string[]): boolean {
  return b.length <= a.length && b.every((w, i) => a[i] === w);
}

/** Why the words of one git command are refused, or undefined. `words` starts at the git command. */
function gitProblem(
  words: readonly string[],
  c: LevelContext,
): string | undefined {
  const sub = words[0] ?? "";
  const options = GIT_OPTIONS[sub];
  if (options === undefined)
    return `git ${sub} is not one of the git commands that only read (${GIT_READ_COMMANDS.join(", ")}); write git and the command first, with no option between them`;
  // Three of them run in one shape only: every other shape of them changes something.
  if (sub === "branch" && words[1] !== "--list")
    return "of git branch only git branch --list is yours";
  if (sub === "stash" && words[1] !== "list")
    return "of git stash only git stash list is yours";
  if (sub === "remote" && !(words.length === 2 && words[1] === "-v"))
    return "of git remote only git remote -v is yours, with nothing after it";
  let paths = false;
  const rest = words.slice(sub === "stash" ? 2 : 1);
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i] as string;
    if (!paths && w === "--") {
      paths = true;
      continue;
    }
    if (!paths && w.startsWith("-")) {
      const eq = w.indexOf("=");
      const fits =
        w.startsWith("--") && eq > 0
          ? options.valued.includes(w.slice(0, eq))
          : options.flags.includes(w) || (options.short?.test(w) ?? false);
      if (!fits && options.valued.includes(w)) {
        const value = rest[i + 1];
        if (
          options.spaced?.includes(w) === true &&
          value !== undefined &&
          value !== "" &&
          !value.startsWith("-")
        ) {
          i++; // git takes this word as the option's value, so it is no path and no commit
          continue;
        }
        return `git ${sub} takes ${w} only with its value in the same word${value === undefined || value.startsWith("-") ? "" : " (git itself reads a separate word there as a commit)"}: write ${w}=<value>, and put the whole word in single quotes when the value has a space or another mark, for example '--format=%h %s' or '--since=2 days ago'`;
      }
      if (!fits)
        return `git ${sub} does not take ${w} here: its options are ${[...options.flags, ...options.valued.map((v) => `${v}=`)].join(" ")}; options that write a file, run a program or take a file name are never allowed`;
      continue;
    }
    const bad = paths
      ? (pathProblem(w) ?? gitWordProblem(w, false, c))
      : gitWordProblem(w, sub === "branch", c);
    if (bad !== undefined) return `in git ${sub}, "${w}": ${bad}`;
  }
  return undefined;
}

/** What each level holds, in the words of a refusal. */
const HOLDS: Readonly<Record<string, string>> = {
  captain: "a Captain sets done only the Tasks of its own Ship",
  commodore: "a Commodore sets done only what is below its own Space Station",
  admiral: "an Admiral sets done only what is below its own Planet",
};

/** The fleetctl verbs that set a plan item done, and where the item's id stands. */
function setsDone(words: readonly string[]): string | undefined | null {
  const [, group, verb, id] = words;
  if (group !== "task" && group !== "plan") return null;
  if (verb === "done") return id;
  if (verb !== "set") return null;
  const status = words.findIndex(
    (w) => w === "--status" || w.startsWith("--status="),
  );
  if (status < 0) return null;
  const value = (words[status] as string).includes("=")
    ? (words[status] as string).slice("--status=".length)
    : words[status + 1];
  return value === "done" ? id : null;
}

/**
 * Whether a level below the First Mate may run this shell command (reviews 0015 to 0022). The
 * line must be in the plain form; each command in it must be one of the few programs these
 * ranks run and start with one of the template's patterns; of git only commands, options and
 * paths that read this repository; and `head`, `tail`, `grep` and `wc` only on what is piped
 * into them, never on a file. Files are read with the Read, Grep and Glob tools.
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
    words.splice(0, words.length, ...asRead(words));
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
        program === "grep" ? /^-[ivcnEFwoxq]+$/ : /^-([A-Za-z]|[nc]?\d+)$/;
      const texts = rest.filter((w) => !option.test(w));
      const fits =
        program === "grep"
          ? texts.length === 1
          : texts.every((w) => /^\d+$/.test(w));
      if (!fits)
        return no(
          program === "grep"
            ? "grep after a | takes its options (-i -v -c -n -E -F -w -o -x) and one text to look for, and no file; to search files use the Grep tool"
            : `${program} after a | takes only a count (${program} -5, ${program} -n5, ${program} -n 5), and no file; to read a file use the Read tool`,
        );
    }
    if (program === "ls") {
      const bad = words
        .slice(1)
        .find((w) => !/^-[A-Za-z]+$/.test(w) && pathProblem(w) !== undefined);
      if (bad !== undefined)
        return no(
          `ls lists folders inside the project only, and "${bad}" is not a plain path there`,
        );
    }
    if (program === "git") {
      const bad = gitProblem(words.slice(1), c);
      if (bad !== undefined) return no(bad);
      if (c.cwd !== undefined) {
        // The settings first: no other git command runs in a repository whose own settings
        // would run a program.
        const runs = c.repoConfig?.(c.cwd);
        if (runs !== undefined)
          return no(
            `git here would run a program of the repository's own choosing, or its settings could not be read (${runs}), and an orchestrator runs none`,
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
      const twoWordVerb =
        LEVEL_DENIED_COMMANDS.some((d) => {
          const dw = d.split(" ");
          return dw.length === 3 && dw[1] === words[1]?.toLowerCase();
        }) ||
        words[1] === "task" ||
        words[1] === "plan";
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
      // Each level sets done only what is below the item it holds in the plan of its own project.
      const holds = HOLDS[c.level ?? ""];
      if (holds !== undefined) {
        const id = setsDone(
          lower.map((w, i) => (i < 3 ? w : (words[i] as string))),
        );
        if (id !== null) {
          if (id === undefined || id.startsWith("-"))
            return no(
              `${holds}, and this names none (write the id right after done or set)`,
            );
          if (words.some((w) => w === "--root" || w.startsWith("--root=")))
            return no(
              `${holds}, in its own project, so take --root off the command`,
            );
          if (!(c.ownItems?.has(id) ?? false))
            return no(`${holds}, and ${id} is not one of them`);
        }
      }
    }
    if (
      !patterns.some((p) =>
        startsWithWords(words, asRead(p.trim().split(/\s+/))),
      )
    )
      return no(
        `"${shown}" is not one of the commands your template allows (${patterns.join(", ") || "none"})`,
      );
  }
  return { allowed: true };
}

const SECRETS_REFUSED =
  "it reads the fleet home's secrets file, which no level below the First Mate reads";
const HOME_REFUSED =
  "it searches the fleet home, which holds the secret files and which no level below the First Mate searches";

/** What the Read, Grep and Glob tools are judged with. */
export interface ReadContext {
  cwd: string;
  /** The fleet home: no search goes into or through it. */
  fleetHome: string;
  /** Its secret files: no Read takes one. */
  secretFiles: readonly string[];
  /** The machine's kind, for the path form (tests name both). */
  platform?: string;
}

/**
 * Which file or folder a path really is, whatever it is called: its device and file number,
 * read through links, junctions, hard links and every spelling of the path. Null when nothing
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

/** The one line a level reads when a path it gave a tool is not in the plain form. */
export const PLAIN_PATH_FORM =
  "give a plain path: either a whole path (C:\\folder\\file or C:/folder/file on Windows, /folder/file elsewhere) or one inside the project (src/file); no ~ and no /c/ form, no .. step, no letter outside plain English ones, no name that ends in a space or a dot, no colon after the drive, and no short name with ~1 in it";

/**
 * The characters of a path given to a tool: printable ASCII but for the marks a shell or Windows
 * acts on. Everything else is refused: a tool may trim a Unicode space (U+3000, U+00A0, U+FEFF)
 * off the end of a path and open the file the guard found missing.
 */
const PATH_CHAR = /^[A-Za-z0-9 _./\\:=,@+~#&;!'(){}[\]^-]$/;

/**
 * Why a path given to Read, Grep or Glob is not in the one plain form (review 0020, point 3),
 * or undefined. Only a form that every program reads the same way is taken, so the real file
 * can be found: a trailing space or dot, `~`, git bash's `/c/`, a stream after a colon, a short
 * 8.3 name and the `\\\\?\\` and `\\\\server\\` spellings are refused before anything is looked up.
 */
export function pathFormProblem(
  path: string,
  platform: string = process.platform,
): string | undefined {
  const not = (what: string) => `${what}; ${PLAIN_PATH_FORM}`;
  if (path === "") return not("the path is empty");
  for (const ch of path) {
    const code = ch.codePointAt(0) as number;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f))
      return not("the path holds a control character");
  }
  if (/[*?"<>|$`%]/.test(path))
    return not("the path holds a mark a shell or Windows acts on");
  for (const ch of path)
    if (!PATH_CHAR.test(ch))
      return not(
        `the path holds the character U+${(ch.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}, which is not a plain one`,
      );
  const win = platform === "win32";
  let rest = path;
  if (win) {
    if (path.startsWith("\\\\") || path.startsWith("//"))
      return not(
        "the path starts with two slashes (a server or \\\\?\\ spelling)",
      );
    const drive = /^[A-Za-z]:[\\/]/.exec(path);
    if (drive !== null) rest = path.slice(3);
    else if (/^[A-Za-z]:/.test(path))
      return not("the path names a drive with no slash after it");
    else if (path.startsWith("/") || path.startsWith("\\"))
      return not("the path starts with a slash and no drive");
  } else {
    if (path.includes("\\")) return not("the path holds a backslash");
    if (path.startsWith("/")) rest = path.slice(1);
  }
  if (rest.includes(":")) return not("the path holds a colon after its start");
  if (rest === "") return undefined;
  // One ./ (or .\ on Windows) at the start is the folder itself and nothing else.
  if (rest === path && (win ? /^\.[\\/]/ : /^\.\//).test(rest))
    rest = rest.slice(2);
  for (const segment of rest.split(win ? /[\\/]/ : /\//)) {
    if (segment === "")
      return not(
        "the path holds an empty name (two slashes together, or a slash at the end)",
      );
    if (segment === "..") return not("the path steps up with ..");
    if (segment === ".") return not("the path holds a lone dot");
    if (segment.startsWith("~") || /~\d/.test(segment))
      return not("the path holds ~ (the home folder or a short name)");
    if (/[ .]$/.test(segment))
      return not("a name in the path ends in a space or a dot");
    if (segment.startsWith(" "))
      return not("a name in the path starts with a space");
    if (DEVICE_NAME.test(segment)) return not("the path names a device");
  }
  return undefined;
}

/** How one real place stands to the fleet home: it is in it, it holds it, or neither. */
function againstHome(
  target: string,
  fleetHome: string,
): "inside" | "holds" | "apart" | { error: string } {
  const home = identity(fleetHome);
  if (home === null) return "apart"; // no fleet home: nothing to keep
  if (typeof home !== "string") return home;
  const at = identity(target);
  if (at === null) return "apart";
  if (typeof at !== "string") return at;
  if (at === home) return "inside";
  const up = (start: string, find: string): boolean | { error: string } => {
    let real: string;
    try {
      real = realpathSync.native(start);
    } catch (e) {
      return { error: (e as { code?: string }).code ?? "unknown" };
    }
    for (let dir = dirname(real); ; ) {
      if (identity(dir) === find) return true;
      const next = dirname(dir);
      if (next === dir) return false;
      dir = next;
    }
  };
  const inside = up(target, home);
  if (typeof inside === "object") return inside;
  if (inside) return "inside";
  const holds = up(fleetHome, at);
  if (typeof holds === "object") return holds;
  return holds ? "holds" : "apart";
}

/** One name of a file pattern: plain characters, `*`, `?` and at most one `{a,b}` list. */
const GLOB_SEGMENT = /^[A-Za-z0-9._*?-]*(?:\{[^{}]*\}[A-Za-z0-9._*?-]*)?$/;
/** One choice in a `{a,b}` list: it holds a letter or a digit, so no choice can spell `..`. */
const GLOB_CHOICE = /^[._*?-]*[A-Za-z0-9][A-Za-z0-9._*?-]*$/;

/** Whether a file pattern is in the plain form. */
function plainGlob(glob: string): boolean {
  return (
    glob !== "" &&
    glob.split("/").every((segment) => {
      if (!GLOB_SEGMENT.test(segment)) return false;
      const list = /\{([^{}]*)\}/.exec(segment);
      return (
        list === null ||
        (list[1] as string)
          .split(",")
          .every((choice) => GLOB_CHOICE.test(choice))
      );
    })
  );
}

/**
 * Whether a pattern only lists files of a named kind (`*.md`, `*.{ts,tsx}`) and can never match a
 * secret file. Glob prints names and no contents, so such a list may start above the fleet home.
 */
function listsOtherKinds(
  glob: string,
  secretFiles: readonly string[],
): boolean {
  if (!/^\*\.(?:[A-Za-z0-9]+|\{[A-Za-z0-9]+(?:,[A-Za-z0-9]+)*\})$/.test(glob))
    return false;
  const kinds = glob.slice(2).replace(/[{}]/g, "").toLowerCase().split(",");
  return !secretFiles.some((f) =>
    kinds.some((k) => basename(f).toLowerCase().endsWith(`.${k}`)),
  );
}

/** A path with only its plain letters left: what is the same but for odd characters is the same here. */
function bare(path: string): string {
  return path
    .normalize("NFKC")
    .replace(/\\/g, "/")
    .replace(/[^A-Za-z0-9_/-]/g, "")
    .toLowerCase();
}

/** Whether a path with nothing at it is a secret file's but for characters a tool may trim or fold. */
function nearlySecret(target: string, secretFiles: readonly string[]): boolean {
  const folder = identity(dirname(target));
  return secretFiles.some(
    (secret) =>
      bare(secret) === bare(target) ||
      (typeof folder === "string" &&
        bare(basename(secret)) === bare(basename(target)) &&
        identity(dirname(secret)) === folder),
  );
}

/** How many files and folders a search for a second name of a secret file looks at. */
const LINK_SEARCH_MAX = 20_000;

/**
 * Why a search from `root` would read a secret file through a second name of it (a hard link), or
 * undefined. A file's own link count says whether it has one, so nothing is walked when it has
 * not. A folder too big to look through, or one that cannot be read, is a reason too.
 */
function secretLinkedUnder(
  root: string,
  secretFiles: readonly string[],
  max = LINK_SEARCH_MAX,
): string | undefined {
  const linked = new Set<string>();
  const at = identity(root);
  for (const secret of secretFiles) {
    const id = identity(secret);
    if (id === null) continue;
    if (typeof id !== "string")
      return `the fleet home's secrets file cannot be looked at (${id.error})`;
    if (id === at) return SECRETS_REFUSED;
    try {
      if (statSync(secret, { bigint: true }).nlink > 1n) linked.add(id);
    } catch {
      return "the fleet home's secrets file cannot be looked at";
    }
  }
  if (linked.size === 0) return undefined;
  const folders = [root];
  let seen = 0;
  for (let dir = folders.pop(); dir !== undefined; dir = folders.pop()) {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      const code = (e as { code?: string }).code ?? "unknown";
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      return `${dir} cannot be looked through for a second name of the secrets file (${code})`;
    }
    for (const entry of entries) {
      if (++seen > max)
        return "the fleet home's secrets file has a second name (a hard link), and this folder is too big to look through for it; search a smaller folder";
      const path = join(dir, entry.name);
      // A search does not follow a link it meets, so only real files and folders count.
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isFile()) {
        const id = identity(path);
        if (typeof id === "string" && linked.has(id))
          return `${path} is the fleet home's secrets file under another name, which no level below the First Mate reads or searches`;
      }
    }
  }
  return undefined;
}

/**
 * Whether a level may use the Read, Grep or Glob tool on what the call names (reviews 0017,
 * 0020 and 0021). The path must be in the plain form; then the real file is found, and a secret
 * file is refused by what it is, not by its name. A search (Grep, Glob) never goes into the
 * fleet home or through a folder that holds it, nor over a hard link to a secret file: the guard
 * itself keeps it out and trusts no ignore file. The one exception is a Glob for files of a named
 * kind (`*.md`), which prints names only. A file pattern takes names, slashes, `*`, `?` and one
 * `{a,b}` list in a name, so it cannot hide a second pattern behind a comma or a space.
 */
export function checkLevelRead(
  tool: "Read" | "Grep" | "Glob",
  input: { path?: string; glob?: string },
  c: ReadContext,
): LevelVerdict {
  if (input.path !== undefined) {
    const bad = pathFormProblem(input.path, c.platform);
    if (bad !== undefined) return no(bad);
  }
  const target = resolve(c.cwd, input.path ?? ".");
  if (tool === "Read") {
    const at = identity(target);
    if (at === null)
      return nearlySecret(target, c.secretFiles)
        ? no(SECRETS_REFUSED)
        : { allowed: true }; // nothing there to read
    if (typeof at !== "string")
      return no(`what ${target} really is cannot be told (${at.error})`);
    for (const secret of c.secretFiles) {
      const id = identity(secret);
      if (id !== null && typeof id !== "string")
        return no(
          `the fleet home's secrets file cannot be looked at (${id.error})`,
        );
      if (id === at) return no(SECRETS_REFUSED);
    }
    return { allowed: true };
  }
  let root = target;
  if (input.glob !== undefined) {
    if (!plainGlob(input.glob))
      return no(
        "a file pattern takes letters, digits, dot, dash, underscore, slash, *, ? and one list such as {ts,tsx} in a name: no space, bracket or !, and no comma outside the list (search one pattern at a time)",
      );
    const segments = input.glob.split("/");
    if (input.glob.startsWith("/") || segments.includes(".."))
      return no(
        "a file pattern starts inside the folder searched and does not step up with ..",
      );
    // For Glob the names before the first * or ? narrow where it looks.
    if (tool === "Glob") {
      const lead: string[] = [];
      for (const p of segments.slice(0, -1)) {
        if (/[*?{]/.test(p)) break;
        lead.push(p);
      }
      root = resolve(target, ...lead);
    }
  }
  const where = againstHome(root, c.fleetHome);
  if (typeof where === "object")
    return no(`where ${root} really is cannot be told (${where.error})`);
  if (where === "apart") {
    const linked = secretLinkedUnder(root, c.secretFiles);
    return linked === undefined ? { allowed: true } : no(linked);
  }
  // Above the fleet home, a list of names of another kind of file shows nothing it keeps.
  if (
    where === "holds" &&
    tool === "Glob" &&
    listsOtherKinds(input.glob ?? "", c.secretFiles)
  )
    return { allowed: true };
  return no(
    `${HOME_REFUSED}; ${where === "inside" ? "search elsewhere" : "this search would go through the folder that holds it, so give it a folder inside the project that does not, for example src, docs or test"}`,
  );
}

/** The words an orchestrator reads when its command is refused. */
export function levelRefusalMessage(level: string, reason: string): string {
  return `Refused: ${reason}. You are an orchestrator (${level}): you plan and delegate through fleetctl and change nothing yourself. Do not try the same thing another way; if the work needs it, ask the rank above you in one line.`;
}

/** How long the guard may take over one call, git and all, before it refuses the call. */
export const LEVEL_GUARD_LIMIT_MS = 15_000;
/** When the call being judged runs out of time; no limit outside a hook call. */
let deadline = Number.POSITIVE_INFINITY;
/** What a git command of the guard may still take. */
const timeLeft = (): number =>
  Math.min(20_000, Math.max(1, Math.ceil(deadline - performance.now())));

/** Git, quietly, for reading a file from a branch. */
function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: timeLeft(),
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

/** The tools a level below the First Mate may use besides those its template names: they change nothing. */
export const LEVEL_ALWAYS_TOOLS: readonly string[] = [
  "Skill",
  "ToolSearch",
  "TodoWrite",
  // The harness's newer to-do list, and what a command left running has printed.
  "TaskCreate",
  "TaskUpdate",
  "TaskList",
  "TaskGet",
  "BashOutput",
];

/** The plan items below one (a Ship, a Space Station, a Planet), by id, or undefined when the plan cannot be read. */
function itemsBelow(
  repoRoot: string | undefined,
  holds: string | undefined,
  home?: string,
): Set<string> | undefined {
  if (repoRoot === undefined || holds === undefined) return undefined;
  try {
    const plan = readPlan(repoRoot, home === undefined ? {} : { home });
    if (plan === undefined) return undefined;
    const own = new Set<string>();
    for (let grew = true; grew; ) {
      grew = false;
      for (const item of plan.items)
        if (
          !own.has(item.id) &&
          item.parent != null &&
          (item.parent === holds || own.has(item.parent))
        ) {
          own.add(item.id);
          grew = true;
        }
    }
    return own;
  } catch {
    return undefined;
  }
}

/**
 * Judge one hook call (`fleetctl guard level --level <level> [--repo <root>] [--ship|--station|--planet <id>]`):
 * Claude Code's JSON for a tool call on standard input. 0 lets it run; 2 refuses it, with the
 * words for the agent. The hook runs before every tool (review 0021, point 5): a tool is let
 * through only when it is on the level's list, so a tool added to the harness later is refused
 * until it is added here. A shell command is held to the plain form and the template; Read,
 * Grep and Glob are kept off the secret files and the fleet home. Anything that cannot be read
 * is refused: this is a rule, not an accident net.
 */
export function runLevelHook(
  stdin: string,
  o: LevelHookOptions,
): { code: 0 | 2; message?: string } {
  const limit = o.limitMs ?? LEVEL_GUARD_LIMIT_MS;
  deadline = performance.now() + limit;
  try {
    const r = judgeLevelCall(stdin, o);
    // A git command cut off by the limit can look like "there is none": out of time is a refusal.
    if (performance.now() >= deadline)
      return {
        code: 2,
        message: levelRefusalMessage(
          o.level,
          `the guard could not finish its check in ${limit / 1000} s (git on this machine is slow or stuck), and nothing runs unchecked`,
        ),
      };
    return r;
  } finally {
    deadline = Number.POSITIVE_INFINITY;
  }
}

export interface LevelHookOptions {
  level: string;
  repoRoot?: string;
  /** The plan item the level holds: a Captain's Ship, a Commodore's Space Station, an Admiral's Planet. */
  holds?: string;
  /** The user's home folder (tests). */
  home?: string;
  /** The fleet home (tests). */
  fleetHome?: string;
  /** Replaces the look at a repository's own git settings (tests). */
  repoConfig?: (dir: string) => string | undefined;
  /** The machine's kind, for the path form (tests). */
  platform?: string;
  /** How long the whole check may take (tests). */
  limitMs?: number;
}

function judgeLevelCall(
  stdin: string,
  o: LevelHookOptions,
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
    return refuse("the call could not be read");
  }
  if (typeof tool !== "string" || tool === "")
    return refuse("the call names no tool");
  const template = levelTemplateFor(o.level, o);
  if (typeof template === "string")
    return refuse(`your template cannot be read (${template})`);
  // Only the tools on the level's list run: its template's, and a few that change nothing.
  const named = template.tools.allow.map(toolName);
  const mcp =
    tool.startsWith("mcp__") &&
    template.tools.mcp.includes(tool.split("__")[1] ?? "");
  if (!named.includes(tool) && !LEVEL_ALWAYS_TOOLS.includes(tool) && !mcp)
    return refuse(
      `the tool ${tool} is not on your list (${[...new Set(named), ...LEVEL_ALWAYS_TOOLS].join(", ")})`,
    );
  if (tool !== "Bash" && tool !== "Read" && tool !== "Grep" && tool !== "Glob")
    return { code: 0 };
  let fleetHome: string;
  try {
    fleetHome = getFleetHome({
      ...(o.home === undefined ? {} : { home: o.home }),
      ...(o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome }),
    });
  } catch (e) {
    return refuse(
      `the fleet home cannot be found (${e instanceof Error ? e.message : String(e)})`,
    );
  }
  const secretFiles = [
    secretsFile(fleetHome),
    join(fleetHome, SECRETS_SYNC_FILE),
  ];
  if (tool !== "Bash") {
    const path = tool === "Read" ? args.file_path : args.path;
    const glob = tool === "Glob" ? args.pattern : args.glob;
    if (tool === "Read" && typeof path !== "string")
      return refuse("the file to read could not be read from the call");
    if (tool === "Glob" && typeof glob !== "string")
      return refuse("the pattern of the call could not be read");
    for (const [name, value] of [
      ["path", path],
      ["file pattern", glob],
    ] as const)
      if (value !== undefined && typeof value !== "string")
        return refuse(`the ${name} of the call could not be read`);
    const v = checkLevelRead(
      tool,
      {
        ...(typeof path === "string" ? { path } : {}),
        ...(typeof glob === "string" ? { glob } : {}),
      },
      {
        cwd,
        fleetHome,
        secretFiles,
        ...(o.platform === undefined ? {} : { platform: o.platform }),
      },
    );
    return v.allowed ? { code: 0 } : refuse(v.reason ?? "not allowed");
  }
  if (typeof args.command !== "string")
    return refuse("the command could not be read");
  // The plan is read only for a command that could set an item done.
  const own = /\bdone\b/i.test(args.command)
    ? itemsBelow(o.repoRoot, o.holds, o.home)
    : undefined;
  const v = checkLevelCommand(
    args.command,
    bashPatterns(template.tools.allow),
    {
      cwd,
      level: o.level,
      insideRepo: insideGitRepo,
      repoConfig: o.repoConfig ?? repoConfigRuns,
      knownCommit: gitKnowsCommit,
      secretFiles,
      ...(own === undefined ? {} : { ownItems: own }),
    },
  );
  return v.allowed ? { code: 0 } : refuse(v.reason ?? "not allowed");
}
