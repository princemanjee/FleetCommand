// Proof on done (task P29.SS2.SH1.T1; the owner's D8: a truthful "I don't know" over a guess). `fleetctl proof run`
// runs the Task's try-it commands in its isolated copy and writes `.fleet/proof/<task>.json` there: each command, its
// exit code and the end of its output. `fleetctl report done` on a build Task needs that file (src/report.ts), and
// `fleetctl proof check` and `fleetctl task accept` run the same commands again and compare exit codes
// (src/proof-cli.ts). An exit code other than 0 is no failure by itself: a try-it step may show a refusal.
//
// The commands are the backticked ones in the description's "Try it" steps. `<task>` and `<id>` become the Task's id.
// What is not run (a step in prose, a file name, an unknown placeholder, a command that reports, proves or accepts
// the Task itself) is kept in the proof with the reason, so nothing is left out unsaid.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { COMMANDER_ENV } from "./command-guard-hook.ts";
import { runGitHidden } from "./git-run.ts";
import { type Platform, resolveProgram } from "./paths.ts";
import { processTreeEnd } from "./proc.ts";
import { redactSecrets } from "./secrets-check.ts";

export class ProofError extends Error {}

/** How much of the end of a command's output a proof keeps. */
export const OUTPUT_TAIL = 4000;
/** A command still running after this is ended and counts as exit 124. A whole `bun run check` fits in it. */
export const COMMAND_TIMEOUT_MS = 30 * 60_000;
/** Set to the isolated copy whose proof is being run, so a proof's command cannot report or prove that same Task. */
export const PROOF_ENV = "FLEETCTL_PROOF_RUN";

export interface ProofCommand {
  /** The try-it step it is from; none when it was named with `--command`. */
  step?: number;
  command: string;
  exit: number;
  /** The end of its output, standard output and error together. */
  output: string;
}

export interface NotRun {
  step?: number;
  command?: string;
  why: string;
}

export interface Proof {
  schema_version: 1;
  task: string;
  at: string;
  /** The commit the isolated copy was on. */
  commit: string;
  /** True when it also had uncommitted changes. */
  uncommitted: boolean;
  commands: ProofCommand[];
  not_run: NotRun[];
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

const BUILTINS = new Set(["cd", "test", "echo", "export", "[", "[[", "!"]);

/** The word a command line starts, past any `NAME=value` before it. */
function programOf(command: string): string {
  return (
    command
      .trim()
      .split(/\s+/)
      .find((w) => !/^[A-Za-z_]\w*=/.test(w)) ?? ""
  );
}

/** Whether the text can be started here: a shell builtin, a path, or a program on PATH. */
function startsProgram(command: string): boolean {
  const word = programOf(command);
  if (BUILTINS.has(word) || /^\.{1,2}\/./.test(word)) return true;
  if (!/^[a-z0-9_][\w.+-]*$/.test(word)) return false; // a label, a key or a path in the prose
  return (
    resolveProgram(word, {
      platform: process.platform as Platform,
      pathEnv: process.env.PATH ?? "",
      ...(process.env.PATHEXT === undefined
        ? {}
        : { pathExt: process.env.PATHEXT }),
    }) !== undefined
  );
}

/** Why a command may not be part of a proof, or undefined: it would report, prove, accept or land the Task itself. */
export function ownTaskCommand(command: string): string | undefined {
  return /(?:\bfleetctl|\bsrc\/cli\.ts)\s+(?:report|proof|land|teardown|task\s+(?:accept|reject|done)|ship\s+(?:merge|land)|berth\s+merge)\b/.test(
    command,
  )
    ? "it reports, proves, accepts or lands the Task itself"
    : undefined;
}

/** The commands in a description's try-it steps, and what of them is not run and why. */
export function tryItCommands(
  desc: string,
  task: string,
): { commands: { step: number; command: string }[]; notRun: NotRun[] } {
  const commands: { step: number; command: string }[] = [];
  const notRun: NotRun[] = [];
  const section = tryItSection(desc);
  if (section === undefined || section.trim() === "")
    return { commands, notRun };
  for (const { step, text } of stepsOf(section)) {
    const spans = [
      ...text.matchAll(/```[^\n]*\n([\s\S]*?)```|`([^`\n]+)`/g),
    ].flatMap((m) =>
      m[1] === undefined
        ? [m[2] as string]
        : m[1].split("\n").filter((l) => l.trim() !== ""),
    );
    if (spans.length === 0) notRun.push({ step, why: "it names no command" });
    for (const span of spans) {
      const command = span.trim().replace(/<(?:task|id)>/gi, task);
      const own = ownTaskCommand(command);
      const hole = /<[a-z][^<>|&;]*>/i.exec(command)?.[0];
      if (own !== undefined) notRun.push({ step, command, why: own });
      else if (hole !== undefined)
        notRun.push({ step, command, why: `nothing says what ${hole} is` });
      else if (!startsProgram(command))
        notRun.push({
          step,
          command,
          why: "it does not start a program on this machine",
        });
      else commands.push({ step, command });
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

let shell: string | undefined | null = null;
function commandShell(): string | undefined {
  if (shell === null)
    shell = process.platform === "win32" ? gitBash() : "/bin/sh";
  return shell;
}

/** The environment of a proof's commands: an agent's, whoever runs them, so a proof can do no more than the agent could. */
function proofEnv(task: string, berth: string): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;
  delete env.HC_TERMINAL_ID;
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
    const program = commandShell();
    const common = {
      cwd: o.cwd,
      env: o.env ?? process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
    };
    const p =
      program === undefined
        ? spawn(command, { ...common, shell: true })
        : spawn(program, ["-c", command], common);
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
        exit: timedOut ? 124 : code,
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

/** Run `list` in the isolated copy, one after another. */
export async function runCommands(
  task: string,
  berth: string,
  list: readonly { step?: number; command: string }[],
  each?: (c: ProofCommand) => void,
): Promise<ProofCommand[]> {
  const env = proofEnv(task, berth);
  const out: ProofCommand[] = [];
  for (const c of list) {
    const r = await runShellCommand(c.command, { cwd: berth, env });
    const done: ProofCommand = {
      ...(c.step === undefined ? {} : { step: c.step }),
      command: c.command,
      ...r,
    };
    out.push(done);
    each?.(done);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The file

export function writeProof(
  berth: string,
  task: string,
  commands: ProofCommand[],
  notRun: NotRun[],
  now: Date = new Date(),
): Proof {
  const proof: Proof = {
    schema_version: 1,
    task,
    at: now.toISOString(),
    commit: runGitHidden(berth, ["rev-parse", "HEAD"]).out,
    uncommitted: runGitHidden(berth, ["status", "--porcelain"]).out !== "",
    commands,
    not_run: notRun,
  };
  const file = join(berth, proofFile(task));
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(proof, null, 2)}\n`);
  renameSync(tmp, file);
  return proof;
}

/** The words every refusal over a proof ends with. */
export function proofHelp(task: string): string {
  return `run fleetctl proof run in the isolated copy, then fleetctl report done "<what you delivered>" --proof ${proofFile(task)}`;
}

/** Read a Task's proof. Throws a {@link ProofError} that says what to run when it is missing or not a proof. */
export function readProof(file: string, task: string): Proof {
  let raw: Partial<Proof> | null;
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Proof> | null;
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
  return { ...(raw as Proof), not_run: raw.not_run ?? [] };
}

/** What a done report keeps of its proof in the ledger. */
export function proofSummary(p: Proof): {
  file: string;
  commands: number;
  nonzero: number;
} {
  return {
    file: proofFile(p.task),
    commands: p.commands.length,
    nonzero: p.commands.filter((c) => c.exit !== 0).length,
  };
}
