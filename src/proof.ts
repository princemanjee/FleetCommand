// Proof on done (task P29.SS2.SH1.T1; the owner's D8: a truthful "I don't know" over a guess). `fleetctl proof run`
// runs the Task's try-it commands and writes `.fleet/proof/<task>.json` in its isolated copy: each command, its exit
// code and the end of its output. `fleetctl report done` on a build Task needs that file (src/report.ts), and
// `fleetctl proof check` and `fleetctl task accept` run the same commands again (src/proof-cli.ts).
//
//   * The commands always run in a fresh copy of the commit, never in the isolated copy itself, so one that leaves a
//     file behind ends the same the second time, and nothing uncommitted can hold a proof up.
//   * Only commands that read or test are run (`whyNotRun`): a description is text, and an accept runs it.
//   * Every command must end with exit 0. A step that shows a refusal is written `! <command>`.
//   * One of them must show the work (`prove`): it fails on the default branch without it, and is a try-it step or a test
//     file that covers what the branch changes. A command that passes there too proves nothing. Two kinds of honest work
//     cannot fail that way and have a proof of their own, named as such (`Shows`): documents, and a refactor.
//   * The file's hash is in the ledger (`task.proof_run`), so a file written or changed by hand is no proof.
//
// The commands are the backticked ones in the description's "Try it" steps. `<task>` and `<id>` become the Task's id.
// What is not run is kept in the proof with the reason, so nothing is left out unsaid.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, posix } from "node:path";
import { COMMANDER_ENV } from "./command-guard-hook.ts";
import { forkPoint } from "./fork-point.ts";
import { runGitHidden } from "./git-run.ts";
import type { LedgerRecord } from "./ledger.ts";
import { processTreeEnd } from "./proc.ts";
import { holdsSecret, redactSecrets } from "./secrets-check.ts";

export class ProofError extends Error {}

/** How much of the end of a command's output a proof keeps. */
export const OUTPUT_TAIL = 4000;
/** A command still running after this is ended and counts as exit 124. The landing runs the whole check, not a proof. */
export const COMMAND_TIMEOUT_MS = 5 * 60_000;
/** The exit code of a command ended at its limit. */
export const TIMED_OUT = 124;
/** The ledger kind of a proof `fleetctl proof run` wrote: its hash, its commit and how many commands it holds. */
export const PROOF_RUN_EVENT = "task.proof_run";
/** Set to the isolated copy whose proof is being run, so a proof's command cannot report or prove that same Task. */
export const PROOF_ENV = "FLEETCTL_PROOF_RUN";

export interface ProofCommand {
  /** The try-it step it is from; none when it was named with `--command`. */
  step?: number;
  command: string;
  exit: number;
  /** The end of its output, standard output and error together. */
  output: string;
  /** Its exit code on the default branch without this Task's work; none when it failed on the branch already. */
  main?: number;
  /** Whether it shows anything of the work. */
  counts?: boolean;
  /** What it shows; none when it shows nothing. */
  shows?: Shows;
}

export interface NotRun {
  step?: number;
  command?: string;
  why: string;
}

/** A picture of a step marked by eye (src/try-it-steps.ts), kept beside the proof. */
export interface ProofPicture {
  step: number;
  /** From the isolated copy's top folder. */
  file: string;
  sha256: string;
}

export interface Proof {
  schema_version: 1;
  task: string;
  at: string;
  /** The commit the commands ran on. */
  commit: string;
  commands: ProofCommand[];
  not_run: NotRun[];
  pictures?: ProofPicture[];
  /** Set for a Task held to the two newer rules (src/task-tried.ts), with each test its branch adds. */
  rules?: 1;
  new_tests?: NewTest[];
}

/** The proof's place in the Task's isolated copy, as `report done --proof` takes it. */
export function proofFile(task: string): string {
  return `.fleet/proof/${task}.json`;
}

// ---------------------------------------------------------------------------
// The commands of the try-it steps

/** The try-it part of a description, or undefined when it has none. */
function tryItSection(desc: string): string | undefined {
  const marks = [...desc.matchAll(/\btry it\b(?:\*\*)?[ \t]*[:.]/gi)];
  const m = marks.at(-1) ?? /^#{1,6}[ \t]+try it\b/im.exec(desc);
  if (m === null || m === undefined) return undefined;
  const rest = desc.slice(m.index + m[0].length);
  const end = rest.search(
    /\n#{1,6} |(?:^|\s)(?:Ticket|Spec|Acceptance|Done when):/,
  );
  return end < 0 ? rest : rest.slice(0, end);
}

/** The steps of a try-it part: `(1) ...`, `1. ...` or `1) ...`; the whole text when nothing is numbered. */
function stepsOf(section: string): { step: number; text: string }[] {
  // Numbers inside a command are not step marks.
  const masked = section.replace(/`[^`]*`/g, (s) => "`".repeat(s.length));
  const marks = [
    ...masked.matchAll(/(?:^|\s)(?:\((\d{1,2})\)|(\d{1,2})[.)])(?=\s)/g),
  ];
  if (marks.length === 0) return [{ step: 1, text: section }];
  return marks.map((m, i) => ({
    step: Number(m[1] ?? m[2]),
    text: section.slice(
      m.index + m[0].length,
      marks[i + 1]?.index ?? section.length,
    ),
  }));
}

/** The word a command line starts, past a `!` and any `NAME=value` before it. */
function programOf(command: string): string {
  return (
    command
      .trim()
      .split(/\s+/)
      .find((w) => w !== "!" && !/^[A-Za-z_]\w*=/.test(w)) ?? ""
  );
}

const known = new Map<string, boolean>();
/**
 * Whether the text can be started here. The shell that runs the steps is asked, not this process's PATH: started from
 * PowerShell, `cat` and `grep` are not on that PATH and were left out of a proof, though the shell has them.
 */
function startsProgram(command: string): boolean {
  const word = programOf(command);
  if (/^\.{1,2}\/./.test(word)) return true;
  if (!/^(?:\[|[a-z0-9_][\w.+-]*)$/.test(word)) return false; // a label, a key or a path in the prose
  let found = known.get(word);
  if (found === undefined) {
    const r = spawnSync(commandShell(), ["-c", 'command -v "$1"', "sh", word], {
      windowsHide: true,
      stdio: "ignore",
    });
    found = r.status === 0;
    known.set(word, found);
  }
  return found;
}

/** Why a command may not be part of a proof, or undefined: it would report, prove, accept or land the Task itself. */
export function ownTaskCommand(command: string): string | undefined {
  return /(?:\bfleetctl|\bsrc\/cli\.ts)\s+(?:report|proof|land|teardown|task\s+(?:accept|reject|done)|ship\s+(?:merge|land)|berth\s+merge)\b/.test(
    command,
  )
    ? "it reports, proves, accepts or lands the Task itself"
    : undefined;
}

/**
 * A command line as its simple commands, each a list of words with the quotes taken off. Undefined when it does more
 * than join simple commands with `&&`, `||`, `;` and `|`: a command inside a command, a file written, a job left running.
 */
function simpleCommands(line: string): string[][] | undefined {
  const out: string[][] = [[]];
  let word: string | undefined;
  let quote = "";
  const end = () => {
    if (word !== undefined) out.at(-1)?.push(word);
    word = undefined;
  };
  // Output thrown away or joined writes no file.
  const text = line.replace(
    /\s(?:[12&]?>\s*\/dev\/null|2>&1)(?=\s|$|[;|&])/g,
    " ",
  );
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quote !== "'" && (c === "`" || (c === "$" && text[i + 1] === "(")))
      return undefined;
    if (quote !== "") {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"') word += text[++i] ?? "";
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (c === "\\") word = (word ?? "") + (text[++i] ?? "");
    else if (/[<>(){}\n]/.test(c)) return undefined;
    else if (c === "&" && text[i + 1] !== "&") return undefined;
    else if (c === "&" || c === "|" || c === ";") {
      if (text[i + 1] === c) i++;
      end();
      out.push([]);
    } else if (/\s/.test(c)) end();
    else word = (word ?? "") + c;
  }
  end();
  return quote === "" ? out.filter((w) => w.length > 0) : undefined;
}

const READERS = new Set(
  "cat head tail wc ls stat file pwd echo true false cd cut tr cmp diff which".split(
    " ",
  ),
);
const GIT_READS = new Set(
  "status log show diff rev-parse rev-list ls-files ls-tree cat-file merge-base describe blame grep".split(
    " ",
  ),
);
/** Package scripts by their usual names for a check; any other script may do anything. */
const CHECK_SCRIPT =
  /^(?:tests?|check|lint|types?|typecheck|type-check|tsc|format:check|fmt:check)(?::(?!.*(?:deploy|publish|release|fix|write|update))[\w:.-]+)?$/;
const has = (args: string[], re: RegExp) => args.some((a) => re.test(a));

/** A tool that checks code and writes nothing with these arguments. */
function isCheckTool(name: string, args: string[]): boolean {
  if (has(args, /^--?(?:fix|write|unsafe|apply|update-?snapshots?|u)\b/))
    return false;
  if (name === "tsc") return args.includes("--noEmit");
  if (name === "prettier") return has(args, /^(?:--check|-c)$/);
  if (name === "biome") return /^(?:check|lint|format|ci)$/.test(args[0] ?? "");
  return /^(?:eslint|vitest|jest|pytest|mypy|ctest)$/.test(name);
}

/** What one simple command does: tests the work, only reads, or neither (undefined). */
function commandSort(words: string[]): "test" | "read" | undefined {
  const [name = "", ...args] = words[0] === "!" ? words.slice(1) : words;
  const verb = args[0] ?? "";
  if (args.length === 1 && /^(?:--version|--help)$/.test(verb)) return "read";
  if (/^(?:test|\[)$/.test(name)) return "test";
  if (/^(?:grep|egrep|fgrep)$/.test(name)) return "test";
  if (name === "rg")
    return has(args, /^--(?:pre|hostname-bin)\b/) ? undefined : "test";
  if (READERS.has(name)) return "read";
  if (name === "find")
    return has(args, /^-(?:exec|ok|delete|fprint|fls)/) ? undefined : "read";
  if (name === "git") {
    if (
      !GIT_READS.has(verb) ||
      has(args, /^(?:--output|--ext-diff|--textconv|--open-files|-O)/)
    )
      return undefined;
    const checks =
      verb === "grep" ||
      (verb === "cat-file" && args.includes("-e")) ||
      (verb === "diff" && has(args, /^--(?:exit-code|quiet|check)$/)) ||
      (verb === "merge-base" && args.includes("--is-ancestor"));
    return checks ? "test" : "read";
  }
  if (/^(?:bun|npm|pnpm|yarn)$/.test(name)) {
    if (has(args, /^(?:-u|--update-snapshots)$/)) return undefined;
    if (verb === "test") return "test";
    return verb === "run" && CHECK_SCRIPT.test(args[1] ?? "")
      ? "test"
      : undefined;
  }
  if (name === "bunx" || name === "npx")
    return isCheckTool(verb, args.slice(1)) ? "test" : undefined;
  const tests =
    isCheckTool(name, args) ||
    (name === "node" && verb === "--test") ||
    (/^python3?$/.test(name) &&
      verb === "-m" &&
      /^(?:pytest|unittest|mypy)$/.test(args[1] ?? "")) ||
    (name === "cargo" &&
      /^(?:test|check|clippy|nextest)$/.test(verb) &&
      !args.includes("--fix")) ||
    (name === "go" && /^(?:test|vet)$/.test(verb)) ||
    (name === "deno" && /^(?:test|check|lint)$/.test(verb)) ||
    ((name === "dotnet" || name === "swift") && verb === "test") ||
    (name === "make" &&
      args.length === 1 &&
      /^(?:test|check|lint)$/.test(verb));
  return tests ? "test" : undefined;
}

/** Whether a command can show that work fails: a part of it tests something, and no part does anything but read. */
export function isTestCommand(command: string): boolean {
  const parts = simpleCommands(command)?.map(commandSort) ?? [];
  return parts.includes("test") && !parts.includes(undefined);
}

/** Why a proof does not run this command, or undefined when it does. */
export function whyNotRun(command: string): string | undefined {
  if (holdsSecret(command)) return "it holds a secret";
  const own = ownTaskCommand(command);
  if (own !== undefined) return own;
  const hole = /<[a-z][^<>|&;]*>/i.exec(command)?.[0];
  if (hole !== undefined) return `nothing says what ${hole} is`;
  if (!startsProgram(command))
    return "it does not start a program on this machine";
  const parts = simpleCommands(command);
  return parts === undefined ||
    parts.length === 0 ||
    parts.some((w) => commandSort(w) === undefined)
    ? "only commands that read or test are run"
    : undefined;
}

/** A Task's description, or the Task: one that was prepared is judged by the steps it was prepared with (src/brief.ts). */
export type Judged =
  | string
  | { desc: string; prepared?: { try: readonly string[] } };

/** The try-it steps a Task is judged by. */
export function judgedSteps(by: Judged): { step: number; text: string }[] {
  if (typeof by !== "string" && by.prepared !== undefined)
    return by.prepared.try.map((text, i) => ({ step: i + 1, text }));
  const section = tryItSection(typeof by === "string" ? by : by.desc);
  return section === undefined || section.trim() === "" ? [] : stepsOf(section);
}

/**
 * A step that is nothing but a test command, written without backticks, as in `1. bun test test/x.test.ts 2. ...`.
 * Only a test runner counts, and every word after its verb looks like an option or a path, so a sentence that starts
 * like a command is not run.
 */
function bareCommand(text: string): string | undefined {
  const line = (text.split(/\n[ \t]*\n|\n(?=Files:)/)[0] ?? "")
    .trim()
    .replace(/(?<=[^\s.])\.$/, "");
  if (line.includes("\n")) return undefined;
  const words = line.split(/\s+/);
  if (words[0] === "!") words.shift();
  const runner =
    /^(?:bun|bunx|npm|npx|pnpm|yarn|node|python3?|cargo|go|deno|dotnet|swift|make)$/;
  if (!runner.test(words[0] ?? "")) return undefined;
  const rest = words.slice(/^(?:run|-m)$/.test(words[1] ?? "") ? 3 : 2);
  if (!rest.every((w) => /^-|[./:=]/.test(w))) return undefined;
  return isTestCommand(line) && whyNotRun(line) === undefined
    ? line
    : undefined;
}

/** The commands in a Task's try-it steps, and what of them is not run and why. */
export function tryItCommands(
  by: Judged,
  task: string,
): { commands: { step: number; command: string }[]; notRun: NotRun[] } {
  const commands: { step: number; command: string }[] = [];
  const notRun: NotRun[] = [];
  for (const { step, text } of judgedSteps(by)) {
    const spans = [
      ...text.matchAll(/```[^\n]*\n([\s\S]*?)```|`([^`\n]+)`/g),
    ].flatMap((m) =>
      m[1] === undefined
        ? [m[2] as string]
        : m[1].split("\n").filter((l) => l.trim() !== ""),
    );
    if (spans.length === 0) {
      const bare = bareCommand(text.replace(/<(?:task|id)>/gi, task));
      if (bare === undefined) notRun.push({ step, why: "it names no command" });
      else commands.push({ step, command: bare });
    }
    for (const span of spans) {
      const command = span.trim().replace(/<(?:task|id)>/gi, task);
      const why = whyNotRun(command);
      if (why === undefined) commands.push({ step, command });
      else notRun.push({ step, command: redactSecrets(command), why });
    }
  }
  return { commands, notRun };
}

// ---------------------------------------------------------------------------
// Running

/** Git's own bash on Windows (never WSL's), so a command runs the same in every shell it is started from. */
function gitBash(): string | undefined {
  const r = spawnSync("git", ["--exec-path"], {
    encoding: "utf8",
    windowsHide: true,
  });
  // <Git>/mingw64/libexec/git-core
  const bash = join((r.stdout ?? "").trim(), "..", "..", "..", "bin/bash.exe");
  return r.status === 0 && existsSync(bash) ? bash : undefined;
}

let shell: string | undefined;
/** The one shell every step runs in: bash, on every system. Without it nothing is run in another shell instead. */
function commandShell(): string {
  shell ??=
    process.platform === "win32"
      ? gitBash()
      : ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash"].find((f) =>
          existsSync(f),
        );
  if (shell === undefined)
    throw new ProofError(
      "a proof's commands run in bash, which is not on this machine (on Windows it comes with Git)",
    );
  return shell;
}

/** What a program needs of this machine to start; everything else (tokens, sessions, the fleet's own) stays out. */
const KEPT_ENV =
  /^(?:PATH|PATHEXT|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|USER|USERNAME|LOGNAME|SHELL|TERM|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|OS|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|XDG_(?:CACHE|DATA|CONFIG)_HOME|BUN_INSTALL|CARGO_HOME|RUSTUP_HOME|GOPATH|GOROOT|JAVA_HOME)$/i;

/**
 * The environment of a proof's commands: a clean one, whoever runs them, marked as an agent's and with a fleet home
 * of its own. The programs of the isolated copy's packages are on its PATH, as the fresh copy has none installed.
 */
export function proofEnv(
  task: string,
  berth: string,
  copy: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  let path = "PATH";
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || !KEPT_ENV.test(k)) continue;
    if (k.toUpperCase() === "PATH") path = k;
    env[k] = v;
  }
  env[path] = [env[path] ?? "", join(berth, "node_modules", ".bin")].join(
    delimiter,
  );
  env.FLEET_HOME = join(copy, ".fleet", "home");
  env[COMMANDER_ENV] = task;
  env[PROOF_ENV] = berth;
  return env;
}

/** Run one command line and keep its exit code and the end of its output. */
export function runShellCommand(
  command: string,
  o: { cwd: string; env?: Record<string, string>; timeoutMs?: number },
): Promise<{ exit: number; output: string }> {
  const limit = o.timeoutMs ?? COMMAND_TIMEOUT_MS;
  return new Promise((resolve) => {
    let text = "";
    let timedOut = false;
    let settled = false;
    const p = spawn(commandShell(), ["-c", command], {
      cwd: o.cwd,
      env: o.env ?? process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (p.pid !== undefined) processTreeEnd(p.pid);
    }, limit);
    const finish = (code: number, more = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const said = timedOut
        ? `\nended after ${Math.round(limit / 1000)} s`
        : more;
      const whole = Bun.stripANSI(`${text.trimEnd()}${said}`)
        .replace(/\r\n/g, "\n")
        .trim();
      // Secrets go before the cut, so half of one never stays.
      resolve({
        exit: timedOut ? TIMED_OUT : code,
        output: redactSecrets(whole).slice(-OUTPUT_TAIL),
      });
    };
    const keep = (d: string) => {
      text = (text + d).slice(-OUTPUT_TAIL * 8);
    };
    for (const s of [p.stdout, p.stderr]) {
      s?.setEncoding("utf8");
      s?.on("data", keep);
    }
    p.on("error", (e) => finish(127, `\n${e.message}`));
    p.on("close", (code) => finish(code ?? 1));
    // A program it left running may hold the output open: the command itself has ended.
    p.on("exit", (code) => setTimeout(() => finish(code ?? 1), 2000));
  });
}

/** Git in the isolated copy; throws a {@link ProofError} with git's own words. */
function gitIn(dir: string, args: string[]): string {
  const g = runGitHidden(dir, args);
  if (g.code !== 0)
    throw new ProofError(
      `git ${args[0]} in ${dir}: ${g.err.trim() || `it was stopped or ended with no message (exit ${g.code}); run this again`}`,
    );
  return g.out.trim();
}

// What fleetctl keeps in a copy (.fleet) is not the Task's work, ignored or not.
const WORK = ["--", ".", ":(exclude).fleet"];

/** The commit the isolated copy is on, and whether it has changes that are not committed. */
export function copyState(berth: string): { head: string; dirty: boolean } {
  return {
    head: gitIn(berth, ["rev-parse", "HEAD"]),
    dirty: gitIn(berth, ["status", "--porcelain", ...WORK]) !== "",
  };
}

/**
 * Run `list`, one after another, in a fresh copy of the isolated copy's commit, and remove that copy again. It is made
 * inside the isolated copy, so the packages installed there are found. With `uncommitted`, what is not committed there
 * is in the fresh copy too, so breaking the code shows (`fleetctl proof check`).
 */
export async function runCommands(
  task: string,
  berth: string,
  list: readonly { step?: number; command: string }[],
  o: {
    each?: (c: ProofCommand) => void;
    uncommitted?: boolean;
    timeoutMs?: number;
    /** The commit to run on; default the one `berth` is on. */
    commit?: string;
    /** Files taken from another commit into the fresh copy: the branch's tests, to run them on the default branch. */
    overlay?: { from: string; files: string[] };
    /** Files written into the fresh copy, by their path. */
    written?: Map<string, string>;
  } = {},
): Promise<ProofCommand[]> {
  const top = join(berth, ".fleet", "proof");
  mkdirSync(top, { recursive: true });
  const dir = mkdtempSync(join(top, "copy-"));
  try {
    // `stash create` makes a commit of the changed files and touches neither the files nor the stash list.
    const changed =
      o.uncommitted === true
        ? gitIn(berth, [
            "-c",
            "user.name=fleetctl",
            "-c",
            "user.email=fleetctl@localhost",
            "stash",
            "create",
          ])
        : "";
    gitIn(berth, [
      "worktree",
      "add",
      "--detach",
      "--force",
      "--quiet",
      dir,
      changed === "" ? (o.commit ?? "HEAD") : changed,
    ]);
    if (o.overlay !== undefined && o.overlay.files.length > 0)
      gitIn(dir, [
        "checkout",
        "--quiet",
        o.overlay.from,
        "--",
        ...o.overlay.files,
      ]);
    for (const [f, text] of o.written ?? []) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    if (o.uncommitted === true)
      for (const f of gitIn(berth, [
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
        ...WORK,
      ])
        .split("\0")
        .filter(Boolean)) {
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        copyFileSync(join(berth, f), join(dir, f));
      }
    const env = proofEnv(task, berth, dir);
    const out: ProofCommand[] = [];
    for (const c of list) {
      const r = await runShellCommand(c.command, {
        cwd: dir,
        env,
        ...(o.timeoutMs === undefined ? {} : { timeoutMs: o.timeoutMs }),
      });
      const done: ProofCommand = {
        ...(c.step === undefined ? {} : { step: c.step }),
        command: c.command,
        ...r,
      };
      out.push(done);
      o.each?.(done);
    }
    return out;
  } finally {
    runGitHidden(berth, ["worktree", "remove", "--force", "--force", dir]);
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      runGitHidden(berth, ["worktree", "prune"]);
    } catch {
      // a program still ending may hold a file a moment longer; .fleet is never committed
    }
  }
}

/** Why a proof of commands that all pass can still prove nothing. */
export const NOTHING_SHOWN =
  "no command in this proof shows the work: one must be a try-it step, or a test file that asserts something and covers what the branch changes, and must fail on the default branch without the work";
/** The two kinds of work that cannot fail that way, and how each is shown. */
export const OTHER_PROOFS =
  'Work that changes only documents: fleetctl proof run --command "grep -q <words> <document>". A refactor, which changes nothing one can see: fleetctl proof run --refactor --command "bun test <a test file that covers it>"';

const TEST_FILE =
  /(?:[._-](?:test|spec)\.[cm]?[jt]sx?|_test\.\w+|(?:^|\/)test_[^/]*\.py)$/;
const inTests = (f: string) =>
  TEST_FILE.test(f) || /(?:^|\/)(?:tests?|__tests__|spec)\//.test(f);
const stem = (f: string) => f.replace(/\.[cm]?[jt]sx?$/, "");

/** The one test file a command names and does nothing but run, or undefined. */
function testFileOf(command: string): string | undefined {
  const parts = simpleCommands(command) ?? [];
  const words = parts[0] ?? [];
  if (parts.length !== 1 || words[0] === "!" || commandSort(words) !== "test")
    return undefined;
  if (/^(?:test|\[|e?f?grep|rg|git)$/.test(words[0] ?? "")) return undefined;
  return words
    .slice(1)
    .map((w) => w.replaceAll("\\", "/").replace(/^\.\//, ""))
    .find((w) => !w.startsWith("-") && TEST_FILE.test(w));
}

/** The file at a commit, or undefined when it is not there. */
function fileAt(dir: string, commit: string, file: string): string | undefined {
  const r = runGitHidden(dir, ["show", `${commit}:${file}`]);
  return r.code === 0 ? r.out : undefined;
}

/** The files of the repository a file imports by a relative path, without their endings. */
const importsOf = (file: string, text: string): string[] =>
  [
    ...text.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'](\.[^"']+)/g),
  ].map((m) => stem(posix.join(posix.dirname(file), m[1] as string)));

const ASSERTS =
  /\b(?:expect|assert\w*|should|raises|require\.\w+|t\.(?:Error|Fatal|Fail)\w*)\b/;
/** Whether a test file asserts something, itself or through a helper of the tests; its comments do not count. */
function asserts(file: string, text: string): boolean {
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*(?:\/\/|#).*$/gm, "")
    .replace(/^\s*import\b[^;]*;?\s*$/gm, "");
  return ASSERTS.test(code) || importsOf(file, text).some(inTests);
}

/** Whether a command runs a test file that asserts, and that the branch changes or that imports a file it changes. */
function coversChange(
  dir: string,
  commit: string,
  command: string,
  changed: readonly string[],
): boolean {
  const file = testFileOf(command);
  const text = file === undefined ? undefined : fileAt(dir, commit, file);
  if (file === undefined || text === undefined || !asserts(file, text))
    return false;
  const stems = new Set(changed.map(stem));
  return (
    changed.includes(file) || importsOf(file, text).some((f) => stems.has(f))
  );
}

const SCRIPT = /\.([cm]?[jt]sx?)$/;
function exportsOf(file: string, text: string): string[] {
  const ext = SCRIPT.exec(file)?.[1] ?? "ts";
  try {
    return new Bun.Transpiler({
      loader: ext.endsWith("x") ? "tsx" : ext.includes("j") ? "js" : "ts",
    }).scan(text).exports;
  } catch {
    return [];
  }
}

/**
 * The branch's code files as they are without its work, with every name the branch exports there and doing nothing. A
 * test that imports a new file fails on the default branch for that alone, whatever it asserts; with the names there,
 * it fails only when it looks at what the work does. `all`: the names that were there before do nothing either.
 */
function emptied(
  dir: string,
  fork: string,
  commit: string,
  changed: readonly string[],
  all: boolean,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of changed) {
    if (!SCRIPT.test(f) || f.endsWith(".d.ts") || inTests(f)) continue;
    const was = all ? "" : (fileAt(dir, fork, f) ?? "");
    const had = new Set(exportsOf(f, was));
    const names = exportsOf(f, fileAt(dir, commit, f) ?? "").filter(
      (n) => !had.has(n),
    );
    if (names.length > 0)
      out.set(
        f,
        `${was}\nconst __nothing = () => undefined;\nexport { ${names.map((n) => `__nothing as ${n}`).join(", ")} };\n`,
      );
  }
  return out;
}

/** Strings a language or its library asks for by name, which name nothing of the program's own. */
const LANGUAGE_WORDS = new Set(
  "string number boolean object function undefined symbol bigint utf8 utf-8 hex base64 default use strict".split(
    " ",
  ),
);

/** `text` at the same length, with what stands in comments, strings and regular expressions as spaces. */
function blanked(text: string): string {
  return text.replace(
    /\/\*[\s\S]*?\*\/|\/\/.*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|\$\{(?:[^{}]|\{[^{}]*\})*\}|[^`\\])*`|(?<=[(,=:[!&|?{};]\s*|\breturn\s+)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//g,
    (m) => m.replace(/[^\n]/g, " "),
  );
}

/** Where the bracket opened at `at` closes in blanked code. */
function closeOf(code: string, at: number): number {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    if ("([{".includes(code[i] as string)) depth++;
    else if (")]}".includes(code[i] as string) && --depth === 0) return i;
  }
  return code.length;
}

/** The names a class or an object body (between its braces) gives its members, an object inside one included. */
function membersIn(
  text: string,
  code: string,
  from: number,
  to: number,
  isClass: boolean,
): string[] {
  const out: string[] = [];
  let start = from;
  const take = (end: number) => {
    const m =
      /^\s*(?:@[\w$.]+(?:\([^()]*\))?\s*)*((?:(?:public|private|protected|static|async|override|readonly|abstract|accessor|declare|get|set)\s+(?=[\w$#"'[*]))*)\*?\s*(#?[\w$]+|"[^"\n]+"|'[^'\n]+')/.exec(
        text.slice(start, end),
      );
    // What the class keeps to itself is nothing one can ask for.
    if (
      m === null ||
      /\b(?:private|protected)\b/.test(m[1] as string) ||
      /^(?:#.*|constructor|static|as|satisfies)$/.test(m[2] as string)
    )
      return;
    const name = (m[2] as string).replace(/["']/g, "");
    out.push(name);
    const inner = /^\s*:\s*\{/.exec(code.slice(start + m[0].length, end));
    if (!isClass && inner !== null) {
      const open = start + m[0].length + inner[0].length - 1;
      for (const n of membersIn(
        text,
        code,
        open + 1,
        closeOf(code, open),
        false,
      ))
        out.push(`${name}.${n}`);
    }
  };
  for (let i = from; i < to; i++) {
    const c = code[i] as string;
    if ("([{".includes(c)) {
      i = closeOf(code, i);
      if (!(isClass && c === "{")) continue;
    } else if (c !== (isClass ? ";" : ",")) continue;
    take(Math.min(i + 1, to));
    start = i + 1;
  }
  take(to);
  return out;
}

/** The members of the classes and objects a code file exports, as `Name.member`; private ones are left out. */
function exportedMembers(file: string, text: string): Set<string> {
  // Comments go first, so that one before a member does not hide its name.
  const plain = text.replace(
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)|\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*/gm,
    (m, kept?: string) => kept ?? m.replace(/[^\n]/g, " "),
  );
  const code = blanked(plain);
  const shown = new Set(exportsOf(file, text));
  for (const m of code.matchAll(/\bexport\s*\{([^}]*)\}/g))
    for (const n of (m[1] as string).split(","))
      shown.add(n.trim().split(/\s+/)[0] as string);
  for (const m of code.matchAll(/\bexport\s+default\s+([\w$]+)/g))
    shown.add(m[1] as string);
  // An exported `new Store()` shows what the class has, exported or not.
  for (const m of code.matchAll(
    /\b(?:const|let|var)\s+([\w$]+)[^=;]*=\s*new\s+([\w$]+)/g,
  ))
    if (shown.has(m[1] as string)) shown.add(m[2] as string);
  for (const m of code.matchAll(/\bexport\s+default\s+new\s+([\w$]+)/g))
    shown.add(m[1] as string);
  const out = new Set<string>();
  const add = (name: string, open: number, isClass: boolean) => {
    for (const n of membersIn(
      plain,
      code,
      open + 1,
      closeOf(code, open),
      isClass,
    ))
      out.add(`${name}.${n}`);
  };
  for (const m of code.matchAll(
    /(\bexport\s+default\s+)?(?:\babstract\s+)?\bclass\b\s*([\w$]*)[^{]*\{/g,
  ))
    if (m[1] !== undefined || shown.has(m[2] as string))
      add(m[2] || "default", m.index + m[0].length - 1, true);
  for (const m of code.matchAll(
    /(?:\b(?:const|let|var)\s+([\w$]+)(?:\s*:(?:=>|[^=;])*)?\s*=|\bexport\s+default)\s*(?:Object\.\w+\s*\(\s*)?\{/g,
  ))
    if (m[1] === undefined || shown.has(m[1]))
      add(m[1] ?? "default", m.index + m[0].length - 1, false);
  // A member put on from outside: `Store.prototype.wipe = ...`, `api.wipe = ...`.
  for (const m of code.matchAll(
    /(?<![\w$.])([\w$]+)(?:\.prototype)?\.([\w$]+)\s*=(?![=>])/g,
  ))
    if (shown.has(m[1] as string)) out.add(`${m[1]}.${m[2]}`);
  return out;
}

/**
 * What a code file names to the outside: exports, the members of an exported class or object, options, and words that
 * stand where a command, a page or a route is named (compared with, a `case`, a table's `name`, a route's call). A
 * one-word string anywhere else names nothing.
 */
export function namesOf(file: string, text: string): Map<string, string> {
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s\/\/ .*$/gm, "");
  const out = new Map<string, string>();
  const add = (kind: string, name: string) =>
    out.set(`${kind} ${name}`, `the ${kind} \`${name}\``);
  for (const n of exportsOf(file, text)) add("exported name", n);
  for (const m of code.matchAll(/\bexport\s*\*[^"'\n]*["']([^"']+)/g))
    add("exported name", `* from ${m[1]}`);
  for (const m of code.matchAll(/\bexports\.([A-Za-z_$][\w$]*)\s*=[^=]/g))
    add("exported name", m[1] as string);
  for (const m of code.matchAll(/(?<![\w-])--[a-z][\w-]*/g))
    add("option", m[0]);
  const strings = code.replace(
    /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'][^"']+["']/g,
    "",
  );
  for (const n of exportedMembers(file, text)) add("member", n);
  const word = `(["'\`])([a-z/][\\w:/.-]*)`;
  for (const named of [
    `(?:[=!]==?|\\bcase|\\b(?:name|id|command|page|path|route)["']?\\s*:|\\.(?:get|post|put|patch|delete|all|use|route|page|command|includes|has)\\()\\s*${word}\\1`,
    `${word}\\1\\s*[=!]==?`,
  ])
    for (const m of strings.matchAll(new RegExp(named, "gi")))
      if (!LANGUAGE_WORDS.has(m[2] as string))
        add("command, page or other name", m[2] as string);
  // A list that is asked whether it holds a word: ["list", "wipe"].includes(c).
  for (const m of strings.matchAll(/\[([^[\]]*)\]\s*\)?\.(?:includes|has)\(/g))
    for (const w of (m[1] as string).matchAll(/(["'`])([a-z/][\w:/.-]*)\1/gi))
      add("command, page or other name", w[2] as string);
  // A table of commands or pages: a name with a function as its value.
  for (const m of strings.matchAll(
    /(?:^|[{,])\s*([A-Za-z_$][\w$]*)\s*:\s*(?:async\b|function\b|\([^()]*\)\s*(?::[^=\n]+)?=>|[A-Za-z_$][\w$]*\s*=>)/gm,
  ))
    add("command, page or other name", m[1] as string);
  return out;
}

/**
 * Why a change is no refactor, or undefined: it adds something one can ask for, an exported name, a command, an option
 * or a page. A name that only moved to another changed file is not new. A file that cannot be read for names (another
 * language, a page, settings) may add one, so it is no refactor either.
 */
function notRefactor(
  dir: string,
  fork: string,
  commit: string,
  files: readonly string[],
): string | undefined {
  const before = new Map<string, string>();
  const after = new Map<string, string>();
  for (const f of files) {
    if (inTests(f) || DOCUMENT.test(f)) continue;
    if (!SCRIPT.test(f))
      return `it changes ${f}, which cannot be read for new commands, options or pages`;
    for (const [at, into] of [
      [fork, before],
      [commit, after],
    ] as const)
      for (const [k, words] of namesOf(f, fileAt(dir, at, f) ?? ""))
        into.set(k, words);
  }
  const added = [...after].filter(([k]) => !before.has(k)).map(([, w]) => w);
  return added.length === 0
    ? undefined
    : `it adds ${added.slice(0, 3).join(", ")}${added.length > 3 ? ` and ${added.length - 3} more` : ""}`;
}

const DOCUMENT = /\.(?:md|mdx|markdown|rst|adoc)$/i;

/** Whether a command does nothing but look for words in documents, one of `files` among them. */
function looksForText(command: string, files: readonly string[]): boolean {
  const parts = simpleCommands(command) ?? [];
  return (
    parts.length > 0 &&
    parts.every((w) => {
      const args = w[0] === "git" ? w.slice(1) : w;
      const [words, ...where] = args
        .slice(1)
        .filter((a) => !a.startsWith("-"))
        .map((a) => a.replaceAll("\\", "/").replace(/^\.\//, ""));
      return (
        /^(?:grep|egrep|fgrep|rg)$/.test(args[0] ?? "") &&
        /[\p{L}\p{N}]{3}/u.test(words ?? "") &&
        where.some((f) => files.includes(f))
      );
    })
  );
}

/**
 * What a proof shows. `work`: a command fails without the work. `text`: the branch changes only documents, and the
 * words looked for are there because of it. `refactor`: the agent says the work changes nothing one can see, and tests
 * that cover it pass before and after, and fail once the changed code does nothing.
 */
export type Shows = "work" | "text" | "refactor";

/** What a proof as a whole shows, or undefined when it shows nothing. */
export function proofShows(
  commands: readonly ProofCommand[],
): Shows | undefined {
  return (["work", "text", "refactor"] as const).find((s) =>
    commands.some((c) => c.shows === s),
  );
}

/**
 * Run a proof's commands on `commit`, and those that pass once more on the default branch as it was without the work,
 * since a command that passes there too shows nothing of it. The branch's own tests are put into that second copy,
 * beside its new names doing nothing (`emptied`), so a test of the new work fails there for want of the work, and a
 * test of nothing passes. A branch that changes only tests is compared without them: the tests are its work.
 * `refactor`: tests that pass on both sides count too, when they fail once the changed code does nothing.
 */
export async function prove(
  task: string,
  dir: string,
  commit: string,
  base: string,
  list: readonly { step?: number; command: string }[],
  o: {
    each?: (c: ProofCommand) => void;
    onMain?: (c: ProofCommand) => void;
    refactor?: boolean;
  } = {},
): Promise<ProofCommand[]> {
  const fork = forkPoint(dir, base, commit);
  if (fork === undefined)
    throw new ProofError(`cannot tell where ${commit} left ${base} in ${dir}`);
  const names = (filter: string) =>
    gitIn(dir, [
      "diff",
      "--name-only",
      "--no-renames",
      filter,
      "-z",
      fork,
      commit,
    ])
      .split("\0")
      .filter(Boolean);
  const changed = names("--diff-filter=d");
  const every = names("--diff-filter=ACDMT");
  if (o.refactor === true) {
    const why = notRefactor(dir, fork, commit, every);
    if (why !== undefined)
      throw new ProofError(
        `this is no refactor: ${why}. Write a test of what is new and run fleetctl proof run --command "bun test <file>" without --refactor`,
      );
  }
  const ran = await runCommands(task, dir, list, { each: o.each, commit });
  if (ran.some((c) => c.exit !== 0 && c.exit !== TIMED_OUT)) return ran;
  const good = ran.filter((c) => c.exit === 0);
  if (good.length === 0) return ran;
  const code = every.some((f) => !inTests(f) && !DOCUMENT.test(f));
  const documents = every.length > 0 && every.every((f) => DOCUMENT.test(f));
  const overlay = { from: commit, files: code ? changed.filter(inTests) : [] };
  /** Each command's exit code in a copy of the default branch without the work. */
  const exitsOf = async (
    list: ProofCommand[],
    written?: Map<string, string>,
  ): Promise<Map<ProofCommand, number>> => {
    if (list.length === 0) return new Map();
    const done = await runCommands(task, dir, list, {
      commit: fork,
      overlay,
      written,
    });
    return new Map(list.map((c, i) => [c, (done[i] as ProofCommand).exit]));
  };
  // Only a test file sees the empty names: a step that looks for a name in the code would find it there.
  const tests = good.filter((c) => testFileOf(c.command) !== undefined);
  const onMain = new Map([
    ...(await exitsOf(good.filter((c) => !tests.includes(c)))),
    ...(await exitsOf(tests, emptied(dir, fork, commit, changed, false))),
  ]);
  const covers = (c: ProofCommand, files: readonly string[]) =>
    coversChange(dir, commit, c.command, files);
  const source = changed.filter((f) => !inTests(f) && !DOCUMENT.test(f));
  const same =
    o.refactor === true
      ? tests.filter((c) => onMain.get(c) === 0 && covers(c, source))
      : [];
  const hollow = emptied(dir, fork, commit, changed, true);
  const onNothing =
    hollow.size > 0 ? await exitsOf(same, hollow) : new Map<never, number>();
  const failed = (n: number | undefined) =>
    n !== undefined && n !== 0 && n !== TIMED_OUT;
  return ran.map((c) => {
    const main = onMain.get(c);
    if (main === undefined) return c;
    const shows: Shows | undefined = failed(main)
      ? documents && looksForText(c.command, changed)
        ? "text"
        : c.step !== undefined || covers(c, changed)
          ? "work"
          : undefined
      : failed(onNothing.get(c as never))
        ? "refactor"
        : undefined;
    const done: ProofCommand = {
      ...c,
      main,
      counts: shows !== undefined,
      ...(shows === undefined ? {} : { shows }),
    };
    o.onMain?.(done);
    return done;
  });
}

// ---------------------------------------------------------------------------
// Every new test, one by one (task P32.SS1.SH2.T53)

/** A test the branch adds, and how it ended on the default branch without the work. */
export interface NewTest {
  file: string;
  /** Its describe blocks and its own name; "" for a file whose tests cannot be told apart here. */
  name: string;
  /**
   * `unknown`: the run ran out of time. `not-run`: the file cannot be run test by test. `skipped`: it did not run on
   * this system, so it was not run on the default branch either; it needs a pass from another machine.
   */
  main: "failed" | "passed" | "unknown" | "not-run" | "skipped";
  /** For one that passed there: how it ended once the changed code does nothing. Only `failed` lets it count. */
  nothing?: "failed" | "not-failed";
  /** For `not-run`: the branch adds the file, so it may not be done. */
  added?: true;
  /** For `not-run` on a file that was there before: its list of tests grew. */
  grew?: true;
  /** For `not-run` on a Python file: why, in plain words. */
  why?: string;
}

type Ended = "passed" | "failed" | "skipped";

const xmlText = (s: string) =>
  s.replace(
    /&(amp|lt|gt|quot|apos|#\d+);/g,
    (_, e: string) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e] ??
      String.fromCodePoint(Number(e.slice(1))),
  );

/** Each test of a JUnit report as bun writes it, by its full name. */
export function testCases(xml: string): Map<string, Ended> {
  const out = new Map<string, Ended>();
  for (const m of xml.matchAll(
    /<testcase\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g,
  )) {
    const attr = (name: string) =>
      xmlText(
        new RegExp(`\\s${name}="([^"]*)"`).exec(m[1] as string)?.[1] ?? "",
      );
    // bun names the describe blocks from the innermost out.
    const within = xmlText(attr("classname")).split(" > ").reverse();
    const full = [...within, attr("name")].filter(Boolean).join(" > ");
    let key = full;
    for (let n = 2; out.has(key); n++) key = `${full} #${n}`;
    const body = m[2] ?? "";
    out.set(
      key,
      /<(?:failure|error)\b/.test(body)
        ? "failed"
        : /<skipped\b/.test(body)
          ? "skipped"
          : "passed",
    );
  }
  return out;
}

const BUN_TEST = /[._-](?:test|spec)\.[cm]?[jt]sx?$/;

/** A test's declaration, as the languages of `TEST_FILE` write one. */
const DECLARED =
  /^\s*(?:async\s+)?def\s+test\w*|^func\s+(?:Test|Fuzz)\w*|#\[(?:\w+::)*test\]|(?<![\w.$])(?:test|it)(?:\.\w+)*\s*(?:\([^()]*\)\s*)?\(/gm;
const declared = (text: string) => blanked(text).match(DECLARED)?.length ?? 0;

// ---------------------------------------------------------------------------
// Python tests, run by name with Python's own unittest (task P32.SS1.SH2.T66)

const PY_TEST = /(?:^|\/)test_[^/]*\.py$/;

/**
 * Runs one test file and writes what each of its tests did. `loose`: what is named like a test and unittest does not
 * run, as pytest's plain functions.
 */
const PY_RUNNER = `import importlib, inspect, json, os, sys, unittest

path, out = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
said = {"tests": {}, "loose": []}
names = {}

def words(e):
    return " ".join(f"{type(e).__name__}: {e}".split())[:300]

def each(suite):
    for t in suite:
        if isinstance(t, unittest.TestSuite):
            yield from each(t)
        else:
            yield t

class Record(unittest.TestResult):
    def mark(self, test, state):
        name = names.get(id(test))
        if name is not None and said["tests"][name] != "failed":
            said["tests"][name] = state

    def addSuccess(self, test):
        self.mark(test, "passed")

    def addExpectedFailure(self, test, err):
        self.mark(test, "passed")

    def addUnexpectedSuccess(self, test):
        self.mark(test, "failed")

    def addFailure(self, test, err):
        self.mark(test, "failed")

    def addError(self, test, err):
        if id(test) in names:
            self.mark(test, "failed")
        else:
            said["trouble"] = f"{test}: {words(err[1])}"

    def addSubTest(self, test, subtest, err):
        if err is not None:
            self.mark(test, "failed")

    def addSkip(self, test, reason):
        if id(test) in names:
            return self.mark(test, "skipped")
        # A class or a module skipped while it was set up: none of its tests runs.
        within = str(test).partition("(")[2].rstrip(")")
        for t in loaded:
            if t.id().startswith(within + "."):
                self.mark(t, "skipped")

loaded = []
try:
    folder = os.path.dirname(path)
    parts = [os.path.splitext(os.path.basename(path))[0]]
    while folder != os.getcwd() and os.path.isfile(os.path.join(folder, "__init__.py")):
        parts.insert(0, os.path.basename(folder))
        folder = os.path.dirname(folder)
    sys.path[0] = folder
    sys.path.insert(1, os.getcwd())
    sys.argv = [path]
    module = importlib.import_module(".".join(parts))
    suite = unittest.defaultTestLoader.loadTestsFromModule(module)
    loaded = list(each(suite))
    for t in loaded:
        if type(t).__module__ == "unittest.loader":
            raise t._exception
        method = getattr(t, "_testMethodName", "")
        full = t.id() if method in ("", "runTest") else f"{type(t).__qualname__}.{method}"
        name, n = full, 2
        while name in said["tests"]:
            name, n = f"{full} #{n}", n + 1
        names[id(t)] = name
        said["tests"][name] = "unrun"
    run = {c for t in loaded for c in type(t).__mro__}
    for name, value in list(vars(module).items()):
        if getattr(value, "__module__", None) != module.__name__:
            continue
        if name.startswith("test") and inspect.isfunction(value):
            said["loose"].append(name)
        elif name.startswith("Test") and inspect.isclass(value) and value not in run:
            if not issubclass(value, unittest.TestCase):
                said["loose"] += [f"{name}.{m}" for m in vars(value) if m.startswith("test")]
    suite.run(Record())
except unittest.SkipTest as e:
    said["skip"] = words(e)
except BaseException as e:
    said["load"] = words(e)
with open(out, "w", encoding="utf-8") as f:
    json.dump(said, f)
`;

interface PyRun {
  /** Why Python could not load the file. */
  load?: string;
  /** Why the whole file skipped itself. */
  skip?: string;
  /** What stopped tests from running, as a class that could not be set up. */
  trouble?: string;
  tests: Record<string, Ended | "unrun">;
  loose: string[];
}

/** The word that starts a Python 3 on this machine, or undefined. */
function pythonProgram(): string | undefined {
  return ["python3", "python", "py -3"].find(
    (p) =>
      spawnSync(
        commandShell(),
        ["-c", `${p} -c 'import sys; sys.exit(sys.version_info[0] != 3)'`],
        { windowsHide: true, stdio: "ignore", timeout: 30_000 },
      ).status === 0,
  );
}

/** The names a Python file gives at its top level. */
const pythonNames = (text: string): string[] =>
  [
    ...text
      .replace(/("""|''')[\s\S]*?\1/g, '""')
      .matchAll(
        /^(?:(?:async[ \t]+)?def[ \t]+(\w+)|class[ \t]+(\w+)|(\w+)[ \t]*(?::[^=\n]+)?=(?!=))/gm,
      ),
  ]
    .map((m) => (m[1] ?? m[2] ?? m[3]) as string)
    .filter((n) => !n.startsWith("__"));

/** {@link emptied} for Python: a new file or name is there to import, and does nothing. */
function emptiedPython(
  dir: string,
  fork: string,
  commit: string,
  changed: readonly string[],
  all: boolean,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of changed) {
    if (!f.endsWith(".py") || inTests(f)) continue;
    const before = fileAt(dir, fork, f);
    const was = all ? "" : (before ?? "");
    const had = new Set(pythonNames(was));
    const names = [
      ...new Set(pythonNames(fileAt(dir, commit, f) ?? "")),
    ].filter((n) => !had.has(n));
    if (names.length > 0 || before === undefined)
      out.set(
        f,
        `${was}\ndef __nothing(*args, **kwargs):\n    return None\n${names.map((n) => `${n} = __nothing\n`).join("")}`,
      );
  }
  return out;
}

/** {@link newTestsOnMain} for the branch's Python test files. */
async function newPythonTests(
  task: string,
  dir: string,
  commit: string,
  fork: string,
  files: readonly string[],
  changed: readonly string[],
  gone: readonly string[],
  notRun: (file: string, why: string) => NewTest,
): Promise<NewTest[]> {
  const python = pythonProgram();
  if (python === undefined)
    return files.map((f) => notRun(f, "there is no Python 3 on this machine"));
  const top = join(dir, ".fleet", "proof");
  mkdirSync(top, { recursive: true });
  const reports = mkdtempSync(join(top, "tests-"));
  const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  const runner = join(reports, "runner.py").replaceAll("\\", "/");
  writeFileSync(runner, PY_RUNNER);
  let runs = 0;
  /** Each of `list` run in a fresh copy of `at`; "late" for one ended at its limit, undefined for no report. */
  const run = async (
    list: readonly string[],
    at: Parameters<typeof runCommands>[3],
  ): Promise<Map<string, PyRun | "late" | undefined>> => {
    const json = list.map(() =>
      join(reports, `${runs++}.json`).replaceAll("\\", "/"),
    );
    const done = await runCommands(
      task,
      dir,
      list.map((f, i) => ({
        command: `${python} -B ${quoted(runner)} ${quoted(`./${f}`)} ${quoted(json[i] as string)}`,
      })),
      at,
    );
    return new Map(
      list.map((f, i) => {
        const file = json[i] as string;
        return [
          f,
          done[i]?.exit === TIMED_OUT
            ? "late"
            : existsSync(file)
              ? (JSON.parse(readFileSync(file, "utf8")) as PyRun)
              : undefined,
        ];
      }),
    );
  };
  const report = (r: PyRun | "late" | undefined) =>
    r === "late" ? undefined : r;
  const namesIn = (r: PyRun | "late" | undefined) => [
    ...Object.keys(report(r)?.tests ?? {}),
    ...(report(r)?.loose ?? []),
  ];
  const out: NewTest[] = [];
  try {
    const now = await run(files, { commit });
    const before = files.filter((f) => fileAt(dir, fork, f) !== undefined);
    const old = await run([...before, ...gone], { commit: fork });
    const moved = new Set(gone.flatMap((f) => namesIn(old.get(f))));
    const overlay = { from: commit, files: changed.filter(inTests) };
    const stubs = (all: boolean) =>
      new Map([
        ...emptied(dir, fork, commit, changed, all),
        ...emptiedPython(dir, fork, commit, changed, all),
      ]);
    const onMain = await run(files, {
      commit: fork,
      overlay,
      written: stubs(false),
    });
    for (const file of files) {
      const here = now.get(file);
      const why =
        here === "late"
          ? "its run did not end within the time limit"
          : here === undefined
            ? "Python ended before it could say what ran"
            : here.load !== undefined
              ? `Python cannot load it: ${redactSecrets(here.load)}`
              : here.skip !== undefined
                ? `the whole file skips itself: ${redactSecrets(here.skip)}`
                : Object.keys(here.tests).length === 0
                  ? "unittest finds no test in it, and pytest's plain functions are not run"
                  : undefined;
      if (why !== undefined) {
        out.push(notRun(file, why));
        continue;
      }
      const { tests, loose, trouble } = here as PyRun;
      const had = new Set(namesIn(old.get(file)));
      const isNew = (name: string) => !had.has(name) && !moved.has(name);
      /** One new test that did not run: it holds the work up whether the file is new or old. */
      const unrun = (name: string, why: string): NewTest => ({
        file,
        name,
        main: "not-run",
        why,
        ...(fileAt(dir, fork, file) === undefined
          ? { added: true }
          : { grew: true }),
      });
      const there = onMain.get(file);
      for (const [name, ended] of Object.entries(tests)) {
        if (!isNew(name)) continue;
        if (ended === "skipped") out.push({ file, name, main: "skipped" });
        else if (ended === "unrun")
          out.push(
            unrun(name, redactSecrets(trouble ?? "it did not run at all")),
          );
        else if (there === "late") out.push({ file, name, main: "unknown" });
        else {
          // One that could not be loaded or set up there fails for want of the work.
          const was = there?.tests[name];
          out.push({
            file,
            name,
            main:
              there?.skip !== undefined || was === "passed" || was === "skipped"
                ? "passed"
                : "failed",
          });
        }
      }
      for (const name of loose.filter(isNew))
        out.push(
          unrun(name, "unittest runs only the methods of a unittest.TestCase"),
        );
    }
    const passed = out.filter((t) => t.main === "passed");
    if (passed.length > 0) {
      const hollow = stubs(true);
      const onNothing =
        hollow.size === 0
          ? undefined
          : await run([...new Set(passed.map((t) => t.file))], {
              commit: fork,
              overlay,
              written: hollow,
            });
      for (const t of passed)
        t.nothing =
          report(onNothing?.get(t.file))?.tests[t.name] === "failed"
            ? "failed"
            : "not-failed";
    }
    return out;
  } finally {
    rmSync(reports, { recursive: true, force: true });
  }
}

/**
 * Every test the branch adds, run on the default branch without its work, as {@link prove} runs a command there: the
 * branch's tests beside its new names doing nothing. None for a branch that changes only tests or only documents.
 */
export async function newTestsOnMain(
  task: string,
  dir: string,
  commit: string,
  base: string,
): Promise<NewTest[]> {
  const fork = forkPoint(dir, base, commit);
  if (fork === undefined)
    throw new ProofError(`cannot tell where ${commit} left ${base} in ${dir}`);
  const names = (filter: string) =>
    gitIn(dir, [
      "diff",
      "--name-only",
      "--no-renames",
      filter,
      "-z",
      fork,
      commit,
    ])
      .split("\0")
      .filter(Boolean);
  const every = names("--diff-filter=ACDMT");
  if (!every.some((f) => !inTests(f) && !DOCUMENT.test(f))) return [];
  const changed = names("--diff-filter=d");
  /** A file whose tests cannot be told apart; one the branch adds, or adds a test to, holds the work up. */
  const notRun = (file: string, why?: string): NewTest => {
    const was = fileAt(dir, fork, file);
    return {
      file,
      name: "",
      main: "not-run",
      ...(why === undefined ? {} : { why }),
      ...(was === undefined
        ? { added: true }
        : declared(fileAt(dir, commit, file) ?? "") > declared(was)
          ? { grew: true }
          : {}),
    };
  };
  const out: NewTest[] = changed
    .filter((f) => TEST_FILE.test(f) && !BUN_TEST.test(f) && !PY_TEST.test(f))
    .map((f) => notRun(f));
  const python = changed.filter((f) => PY_TEST.test(f));
  if (python.length > 0)
    out.push(
      ...(await newPythonTests(
        task,
        dir,
        commit,
        fork,
        python,
        changed,
        names("--diff-filter=D").filter((f) => PY_TEST.test(f)),
        notRun,
      )),
    );
  const files = changed.filter((f) => BUN_TEST.test(f));
  if (files.length === 0) return out;

  const top = join(dir, ".fleet", "proof");
  mkdirSync(top, { recursive: true });
  const reports = mkdtempSync(join(top, "tests-"));
  const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  let runs = 0;
  /** The tests of each of `list`, run in a fresh copy of `at`; undefined for a run ended at its limit. */
  const run = async (
    list: readonly string[],
    at: Parameters<typeof runCommands>[3],
  ): Promise<Map<string, Map<string, Ended> | undefined>> => {
    const xml = list.map(() =>
      join(reports, `${runs++}.xml`).replaceAll("\\", "/"),
    );
    const done = await runCommands(
      task,
      dir,
      list.map((f, i) => ({
        command: `bun test ${quoted(`./${f}`)} --reporter=junit --reporter-outfile=${quoted(xml[i] as string)}`,
      })),
      at,
    );
    return new Map(
      list.map((f, i) => {
        const file = xml[i] as string;
        return [
          f,
          done[i]?.exit === TIMED_OUT
            ? undefined
            : testCases(existsSync(file) ? readFileSync(file, "utf8") : ""),
        ];
      }),
    );
  };
  try {
    const now = await run(files, { commit });
    const before = files.filter((f) => fileAt(dir, fork, f) !== undefined);
    const gone = names("--diff-filter=D").filter((f) => BUN_TEST.test(f));
    const old = await run([...before, ...gone], { commit: fork });
    // A test moved out of a file that is gone is not a new one.
    const moved = new Set(gone.flatMap((f) => [...(old.get(f)?.keys() ?? [])]));
    const onMain = await run(files, {
      commit: fork,
      overlay: { from: commit, files: changed.filter(inTests) },
      written: emptied(dir, fork, commit, changed, false),
    });
    for (const file of files) {
      const here = now.get(file);
      if (here === undefined || here.size === 0) {
        out.push(notRun(file));
        continue;
      }
      const there = onMain.get(file);
      for (const [name, ended] of here) {
        if (old.get(file)?.has(name) || moved.has(name)) continue;
        if (ended === "skipped") {
          out.push({ file, name, main: "skipped" });
          continue;
        }
        const was = there?.get(name);
        out.push({
          file,
          name,
          // Not in the report: the file could not be loaded there, which is a failure for want of the work.
          main:
            there === undefined
              ? "unknown"
              : was === undefined || was === "failed"
                ? "failed"
                : "passed",
        });
      }
    }
    // As `prove` does for a refactor: one that passes without the work must fail once the changed code does nothing.
    const passed = out.filter((t) => t.main === "passed");
    if (passed.length > 0) {
      const hollow = emptied(dir, fork, commit, changed, true);
      const onNothing =
        hollow.size === 0
          ? undefined
          : await run([...new Set(passed.map((t) => t.file))], {
              commit: fork,
              overlay: { from: commit, files: changed.filter(inTests) },
              written: hollow,
            });
      // Seen to fail, by name: a file that does not load there says nothing of the test.
      for (const t of passed)
        t.nothing =
          onNothing?.get(t.file)?.get(t.name) === "failed"
            ? "failed"
            : "not-failed";
    }
    return out;
  } finally {
    rmSync(reports, { recursive: true, force: true });
  }
}

/** Why the new tests do not let the work be done, one line for each test that did not fail without it. */
export function newTestFaults(tests: readonly NewTest[]): string[] {
  return tests.flatMap((t) => {
    if (t.main === "not-run") {
      const why = t.why === undefined ? "" : ` (${t.why})`;
      if (t.name !== "")
        return [
          `new test "${t.name}" in ${t.file} was not run${why}, so nothing shows that it can fail`,
        ];
      if (t.added === true)
        return [
          `new test file ${t.file} cannot be run test by test${why}, so nothing shows that its tests can fail`,
        ];
      return t.grew === true
        ? [
            `tests were added to ${t.file}, which cannot be run test by test${why}, so nothing shows that they can fail`,
          ]
        : [];
    }
    if (t.main === "unknown")
      return [
        `new test "${t.name}" in ${t.file} was not seen to fail without the work: its run there ran out of time`,
      ];
    return t.main === "passed" && t.nothing !== "failed"
      ? [
          `new test "${t.name}" in ${t.file} passes on the default branch without the work, and does not fail once the changed code does nothing, so it shows nothing of the work`,
        ]
      : [];
  });
}

/**
 * Why the skipped new tests do not let the work be done. `ran`: for each other machine that passed the branch's test
 * files, the tests that ran and passed there, by file (src/new-tests-everywhere.ts).
 */
export function skippedFaults(
  tests: readonly NewTest[],
  ran: readonly Record<string, string[]>[],
): string[] {
  return tests
    .filter(
      (t) =>
        t.main === "skipped" && !ran.some((r) => r[t.file]?.includes(t.name)),
    )
    .map(
      (t) =>
        `new test "${t.name}" in ${t.file} is skipped here and has no pass from another machine, so nothing shows that it ever runs`,
    );
}

// ---------------------------------------------------------------------------
// The file

const sha256Of = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export function writeProof(
  berth: string,
  task: string,
  commands: ProofCommand[],
  notRun: NotRun[],
  now: Date = new Date(),
  pictures: ProofPicture[] = [],
  newTests?: NewTest[],
): { proof: Proof; sha256: string } {
  const proof: Proof = {
    ...(newTests === undefined ? {} : { rules: 1, new_tests: newTests }),
    schema_version: 1,
    task,
    at: now.toISOString(),
    commit: copyState(berth).head,
    commands,
    not_run: notRun,
    ...(pictures.length === 0 ? {} : { pictures }),
  };
  const file = join(berth, proofFile(task));
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const text = `${JSON.stringify(proof, null, 2)}\n`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
  return { proof, sha256: sha256Of(text) };
}

/** The words every refusal over a proof ends with. */
export function proofHelp(task: string): string {
  return `run fleetctl proof run in the isolated copy, then fleetctl report done "<what you delivered>" --proof ${proofFile(task)}`;
}

/** Read a Task's proof. Throws a {@link ProofError} that says what to run when it is missing or not a proof. */
export function readProof(
  file: string,
  task: string,
): { proof: Proof; sha256: string } {
  let raw: Partial<Proof> | null;
  let text = "";
  try {
    text = readFileSync(file, "utf8");
    raw = JSON.parse(text) as Partial<Proof> | null;
  } catch (e) {
    throw new ProofError(
      (e as NodeJS.ErrnoException).code === "ENOENT"
        ? `${task} has no proof at ${proofFile(task)}: ${proofHelp(task)}`
        : `the proof of ${task} cannot be read (${(e as Error).message}): ${proofHelp(task)}`,
    );
  }
  const commands = raw?.commands;
  if (
    raw?.schema_version !== 1 ||
    typeof raw.task !== "string" ||
    typeof raw.commit !== "string" ||
    !Array.isArray(commands) ||
    commands.length === 0 ||
    !commands.every(
      (c) =>
        typeof c?.command === "string" &&
        Number.isInteger(c.exit) &&
        typeof c.output === "string",
    )
  )
    throw new ProofError(
      `the file at ${proofFile(task)} is not a proof fleetctl proof run wrote: ${proofHelp(task)}`,
    );
  if (raw.task !== task)
    throw new ProofError(
      `that proof is of ${raw.task}, not of ${task}: ${proofHelp(task)}`,
    );
  return {
    proof: { ...(raw as Proof), not_run: raw.not_run ?? [] },
    sha256: sha256Of(text),
  };
}

/**
 * Why this proof proves nothing, or undefined: it is not the file `fleetctl proof run` last wrote, a command of it
 * failed, or it leaves out a command the Task's try-it steps name now. `recorded` is the hash in the ledger.
 */
export function proofFault(
  p: { proof: Proof; sha256: string },
  by: Judged,
  recorded: string | undefined,
): string | undefined {
  const { task, commands, not_run } = p.proof;
  if (recorded !== p.sha256)
    return `the file at ${proofFile(task)} is not the one fleetctl proof run last wrote`;
  const bad = commands.find((c) => c.exit !== 0);
  if (bad !== undefined)
    return `\`${bad.command}\` ended with exit ${bad.exit} in the proof (a step that shows a refusal is written \`! <command>\`)`;
  if (!commands.some((c) => c.counts === true)) return NOTHING_SHOWN;
  const told = new Set([...commands, ...not_run].map((c) => c.command));
  const left = tryItCommands(by, task).commands.find(
    (c) => !told.has(c.command),
  );
  if (left !== undefined)
    return `the proof leaves out step ${left.step} of the try-it steps, \`${left.command}\``;
  return undefined;
}

/** Why a proof is not of the work as it is now, or undefined. */
export function staleProof(
  proof: Proof,
  now: { head: string; dirty: boolean },
): string | undefined {
  if (now.head !== proof.commit)
    return `the proof is of commit ${proof.commit.slice(0, 7)}, and the isolated copy is on ${now.head.slice(0, 7)}`;
  return now.dirty
    ? "the isolated copy has changes that are not committed, which the proof does not cover"
    : undefined;
}

/** The hash of the proof `fleetctl proof run` last wrote for a Task, from the ledger. */
export function recordedProof(
  records: readonly LedgerRecord[],
  task: string,
): string | undefined {
  const last = records
    .filter((r) => r.kind === PROOF_RUN_EVENT && r.data?.task === task)
    .at(-1);
  return typeof last?.data?.sha256 === "string" ? last.data.sha256 : undefined;
}

/** What a done report keeps of its proof in the ledger. */
export function proofSummary(p: { proof: Proof; sha256: string }): {
  file: string;
  commands: number;
  commit: string;
  sha256: string;
  /** Set for a proof that is not of the usual kind. */
  shows?: Shows;
} {
  const shows = proofShows(p.proof.commands);
  return {
    file: proofFile(p.proof.task),
    commands: p.proof.commands.length,
    commit: p.proof.commit,
    sha256: p.sha256,
    ...(shows === "text" || shows === "refactor" ? { shows } : {}),
  };
}
