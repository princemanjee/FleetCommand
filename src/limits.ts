// How much of each Claude Code and Codex usage window is left on this machine (task P30.SS1.SH1.T120).
//
// The programs are asked, never their files, and they use their own sign-in: fleetctl reads, holds and sends no token
// or key. Neither question starts a model request, so a read costs nothing of the limits.
//
//   Claude Code  `claude -p --input-format stream-json`, one `get_usage` control request: what its /usage shows
//                (seen in Claude Code 2.1.358). `--safe-mode` keeps hooks, plugins and MCP servers out. Claude Code
//                keeps its answer for about a minute, and may show a last known one of up to an hour when its own
//                request fails, so the age of the figure is the server's `as_of`, never "now".
//   Codex        `codex app-server`, `account/rateLimits/read` (codex-cli 0.172.0): what its /status shows. An
//                account signed in with an API key has no windows.
//
// One read a minute at most on a machine, however many windows ask: the last one is kept in the fleet home, and a
// lock the system lets go when its holder ends keeps a second read from starting while one runs.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "./args.ts";
import { getFleetHome } from "./fleet-home.ts";
import { type Platform, programInvocation } from "./paths.ts";
import { processTreeEnd } from "./proc.ts";
import { findProgram } from "./program-path.ts";
import { tryLock } from "./publish-lock.ts";
import { writeAtomic } from "./rename-over.ts";

export const LIMITS_USAGE = "Usage: fleetctl limits [--json]";
/** A second read starts no sooner than this after the last one started. */
export const LIMITS_EVERY_MS = 60_000;

export interface LimitWindow {
  /** Percent used and left, as the program shows them. */
  used: number;
  left: number;
  resets_at: string | null;
}
/** What could not be read, and why. */
export interface NotRead {
  ok: false;
  err: string;
  /** No one is signed in: the pages offer to log in. */
  signed_out?: true;
}
export interface ClaudeLimits {
  ok: true;
  five_hour: LimitWindow | null;
  seven_day: LimitWindow | null;
  /** Weekly windows of one model. */
  models: (LimitWindow & { name: string })[];
  /** When the figures were taken; null (and `undated`) when Claude Code did not say. */
  at: string | null;
  undated?: true;
}
export type CodexWindow = LimitWindow & { window_minutes: number | null };
export interface CodexLimits {
  ok: true;
  primary: CodexWindow | null;
  secondary: CodexWindow | null;
  at: string;
}
export interface Limits {
  claude: ClaudeLimits | NotRead;
  codex: CodexLimits | NotRead;
}

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj =>
  x !== null && typeof x === "object" ? (x as Obj) : {};
const notRead = (err: string): NotRead => ({ ok: false, err });
const bothNotRead = (err: string): Limits => ({
  claude: notRead(err),
  codex: notRead(err),
});
const iso = (ms: number): string | null =>
  Number.isFinite(ms) ? new Date(ms).toISOString() : null;

function windowOf(used: unknown, resetMs: number): LimitWindow | null {
  if (typeof used !== "number" || !Number.isFinite(used)) return null;
  const u = Math.max(0, Math.min(100, used));
  return { used: u, left: 100 - u, resets_at: iso(resetMs) };
}
const claudeWindow = (x: unknown): LimitWindow | null =>
  windowOf(obj(x).utilization, Date.parse(String(obj(x).resets_at ?? "")));

/** Claude Code's `control_response.response` to `get_usage`. */
export function claudeLimits(
  answer: unknown,
  env: Record<string, string | undefined> = {},
): ClaudeLimits | NotRead {
  const a = obj(answer);
  if (a.subtype !== "success")
    return notRead(
      `Claude Code did not answer: ${String(a.error ?? "no reason given")}`,
    );
  const r = obj(a.response);
  if (r.rate_limits === null || r.rate_limits === undefined) {
    if (r.subscription_type || r.rate_limits_available === true)
      return notRead("Claude Code could not get the plan's usage just now.");
    if (env.ANTHROPIC_API_KEY)
      return notRead("Claude Code uses an API key, which has no plan limits.");
    return {
      ...notRead("Claude Code is not signed in to a Claude plan."),
      signed_out: true,
    };
  }
  const l = obj(r.rate_limits);
  const five_hour = claudeWindow(l.five_hour);
  const seven_day = claudeWindow(l.seven_day);
  const models = (Array.isArray(l.model_scoped) ? l.model_scoped : []).flatMap(
    (m) => {
      const w = claudeWindow(m);
      const name = obj(m).display_name;
      return w !== null && typeof name === "string" ? [{ name, ...w }] : [];
    },
  );
  if (five_hour === null && seven_day === null && models.length === 0)
    return notRead("Claude Code named no usage window.");
  const at = iso(Date.parse(String(obj(l.seven_day_breakdown).as_of ?? "")));
  return {
    ok: true,
    five_hour,
    seven_day,
    models,
    at,
    ...(at === null ? { undated: true as const } : {}),
  };
}

/** Codex's answers to `account/read` and `account/rateLimits/read`; `at` is when the second came. */
export function codexLimits(
  account: unknown,
  limits: unknown,
  at: Date,
): CodexLimits | NotRead {
  const who = obj(obj(account).result);
  if (obj(who.account).type === "apiKey")
    return notRead(
      "Codex is signed in with an API key, which has no usage windows.",
    );
  if (who.account === null && who.requiresOpenaiAuth === true)
    return { ...notRead("Codex is not signed in."), signed_out: true };
  const error = obj(limits).error;
  if (error !== undefined)
    return notRead(
      `Codex did not give its limits: ${String(obj(error).message ?? "no reason given")}`,
    );
  const l = obj(obj(obj(limits).result).rateLimits);
  const one = (x: unknown): CodexWindow | null => {
    const o = obj(x);
    const w = windowOf(
      o.usedPercent,
      typeof o.resetsAt === "number" ? o.resetsAt * 1000 : Number.NaN,
    );
    const m = o.windowDurationMins;
    return w && { ...w, window_minutes: typeof m === "number" ? m : null };
  };
  const primary = one(l.primary);
  const secondary = one(l.secondary);
  if (primary === null && secondary === null)
    return notRead("Codex named no usage window.");
  return { ok: true, primary, secondary, at: at.toISOString() };
}

interface AskOptions {
  cwd: string;
  timeoutMs: number;
}

/**
 * Start a program, write `lines` to it, and give each JSON line it prints to `take` until that returns a value. The
 * program is ended then. Throws with a plain reason when it cannot start, ends first or stays silent.
 */
function ask<T>(
  argv: readonly string[],
  lines: readonly object[],
  take: (line: Obj) => T | undefined,
  o: AskOptions & { pathEnv?: string },
): Promise<T> {
  return new Promise((done, fail) => {
    const inv = programInvocation(
      argv[0] as string,
      argv.slice(1),
      process.platform as Platform,
    );
    const child = spawn(inv.command, inv.args, {
      cwd: o.cwd,
      env: { ...process.env, ...(o.pathEnv ? { PATH: o.pathEnv } : {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: inv.windowsVerbatimArguments,
    });
    let text = "";
    let errors = "";
    let settled = false;
    const settle = (end: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Its input closed, the program ends by itself; one that does not is ended.
      child.stdin.end();
      if (child.pid !== undefined && child.exitCode === null) {
        const pid = child.pid;
        const kill = setTimeout(() => processTreeEnd(pid), 2000);
        child.once("exit", () => clearTimeout(kill));
      }
      end();
    };
    const timer = setTimeout(
      () =>
        settle(() =>
          fail(new Error(`no answer in ${Math.round(o.timeoutMs / 1000)} s.`)),
        ),
      o.timeoutMs,
    );
    child.on("error", (e) => settle(() => fail(e)));
    child.stdin.on("error", () => {}); // it ended first: "close" says so
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      errors = (errors + d).slice(-2000);
    });
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      text += d;
      const parts = text.split("\n");
      text = parts.pop() ?? "";
      for (const p of parts) {
        let line: unknown;
        try {
          line = JSON.parse(p);
        } catch {
          continue;
        }
        const got = take(obj(line));
        if (got !== undefined) {
          settle(() => done(got));
          return;
        }
      }
    });
    child.on("close", (code) =>
      settle(() =>
        fail(
          new Error(
            errors.trim().split("\n")[0] || `it ended with code ${code}.`,
          ),
        ),
      ),
    );
    for (const l of lines) child.stdin.write(`${JSON.stringify(l)}\n`);
  });
}

/** The start of a program's command line (null: not installed) and the PATH it needs. */
interface Program {
  argv: string[] | null;
  pathEnv?: string;
}

function installed(name: string): Program {
  // The login shell is asked only when the usual folders do not have it: this runs every minute.
  let f = findProgram(name, { loginPath: () => null });
  if (f.path === null) f = findProgram(name);
  return { argv: f.path === null ? null : [f.path], pathEnv: f.pathEnv };
}

async function askClaude(
  p: Program,
  o: AskOptions,
): Promise<ClaudeLimits | NotRead> {
  if (p.argv === null)
    return notRead("Claude Code was not found on this machine.");
  try {
    return await ask(
      [
        ...p.argv,
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--safe-mode",
      ],
      [
        {
          type: "control_request",
          request_id: "limits",
          request: { subtype: "get_usage", skip_behaviors: true },
        },
      ],
      (l) =>
        l.type === "control_response" && obj(l.response).request_id === "limits"
          ? claudeLimits(l.response, process.env)
          : undefined,
      { ...o, pathEnv: p.pathEnv },
    );
  } catch (e) {
    return notRead(`Claude Code: ${(e as Error).message}`);
  }
}

async function askCodex(
  p: Program,
  o: AskOptions,
): Promise<CodexLimits | NotRead> {
  if (p.argv === null) return notRead("Codex was not found on this machine.");
  let account: Obj | undefined;
  let limits: Obj | undefined;
  let at = new Date();
  try {
    return await ask(
      [...p.argv, "app-server"],
      [
        {
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "fleetctl", version: "1" } },
        },
        { method: "initialized" },
        { id: 2, method: "account/read", params: {} },
        { id: 3, method: "account/rateLimits/read" },
      ],
      (l) => {
        if (l.id === 2) account = l;
        if (l.id === 3) {
          limits = l;
          at = new Date();
        }
        return account && limits ? codexLimits(account, limits, at) : undefined;
      },
      { ...o, pathEnv: p.pathEnv },
    );
  } catch (e) {
    return notRead(`Codex: ${(e as Error).message}`);
  }
}

export interface ReadLimitsOptions {
  /** Where the last read is kept. Default: the fleet home. */
  fleetHome?: string;
  /** The start of each program's command line, null for one not installed. Default: found on this machine. */
  programs?: { claude: string[] | null; codex: string[] | null };
  now?: () => number;
  /** How long one program may take to answer. */
  timeoutMs?: number;
  /** How long to wait for a read another process has running. */
  waitMs?: number;
}

/** The last read: when it started, and what it gave (null while it runs, or when it was cut short). */
interface Kept {
  started: number;
  limits: Limits | null;
}
function keptIn(file: string): Kept | null {
  try {
    const k = JSON.parse(readFileSync(file, "utf8")) as Kept;
    return typeof k?.started === "number" ? k : null;
  } catch {
    return null;
  }
}

/** Both programs' limits: read now, or the last read when it started under a minute ago. */
export async function readLimits(o: ReadLimitsOptions = {}): Promise<Limits> {
  const home = o.fleetHome ?? getFleetHome();
  const now = o.now ?? Date.now;
  const file = join(home, "limits.json");
  const lock = join(home, "limits.lock");
  // The test preload sets this, so no test asks the real programs.
  if (o.programs === undefined && process.env.FLEETCTL_NO_LIMITS === "1")
    return bothNotRead(
      "Reading the limits is turned off (FLEETCTL_NO_LIMITS).",
    );
  const end = Date.now() + (o.waitMs ?? 25_000);
  let free = tryLock(lock);
  while (free === undefined && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    free = tryLock(lock);
  }
  if (free === undefined)
    return bothNotRead("Another read of the limits has not ended yet.");
  try {
    const last = keptIn(file);
    const age = last === null ? -1 : now() - last.started;
    if (last !== null && age >= 0 && age < LIMITS_EVERY_MS)
      return (
        last.limits ??
        bothNotRead("The last read, under a minute ago, was cut short.")
      );
    const started = now();
    const keep = (limits: Limits | null) =>
      writeAtomic(file, `${JSON.stringify({ started, limits })}\n`);
    keep(null);
    const how = { cwd: home, timeoutMs: o.timeoutMs ?? 20_000 };
    const p = o.programs;
    const [claude, codex] = await Promise.all([
      askClaude(p ? { argv: p.claude } : installed("claude"), how),
      askCodex(p ? { argv: p.codex } : installed("codex"), how),
    ]);
    keep({ claude, codex });
    return { claude, codex };
  } finally {
    free();
  }
}

const spanOf = (m: number | null): string =>
  m === null
    ? "limit"
    : m === 10080
      ? "week"
      : m >= 40000
        ? "month"
        : `${Math.round(m / 60)} h`;

/** The lines a person reads. */
export function limitsText(l: Limits): string[] {
  const line = (name: string, w: LimitWindow | null, at: string | null) =>
    w === null
      ? []
      : [
          `${name}: ${w.left}% left${w.resets_at ? `, resets ${w.resets_at}` : ""}, ${at ? `read ${at}` : "time of the reading not known"}`,
        ];
  const { claude: c, codex: x } = l;
  return [
    ...(c.ok
      ? [
          ...line("Claude 5 h", c.five_hour, c.at),
          ...line("Claude week", c.seven_day, c.at),
          ...c.models.flatMap((m) => line(`Claude ${m.name} week`, m, c.at)),
        ]
      : [`Claude: not read. ${c.err}`]),
    ...(x.ok
      ? [x.primary, x.secondary].flatMap((w) =>
          line(`Codex ${spanOf(w?.window_minutes ?? null)}`, w, x.at),
        )
      : [`Codex: not read. ${x.err}`]),
  ];
}

export async function runLimitsCommand(
  args: string[],
  o: ReadLimitsOptions & {
    out: (line: string) => void;
    err: (line: string) => void;
  },
): Promise<number> {
  const a = parseArgs(args, [], ["json"]);
  if (a.error !== undefined || a.positional.length > 0) {
    o.err(a.error ?? LIMITS_USAGE);
    return 1;
  }
  const limits = await readLimits(o);
  if (a.flags.has("json")) o.out(JSON.stringify(limits));
  else for (const l of limitsText(limits)) o.out(l);
  return 0;
}
