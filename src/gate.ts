// The optional validation gate (plan task 64): call the no-mistakes tool when it is installed
// and record its result in the ledger. The tool is found through program resolution, its
// version is read from `--version`, and a run is started for a task's branch from the task's
// berth. Standard library only; every path goes through ./paths.ts.
import { spawnSync } from "node:child_process";
import {
  BERTH_BRANCH_PREFIX,
  type Berth,
  BerthError,
  listBerths,
} from "./berth.ts";
import { appendEvent } from "./ledger.ts";
import {
  fsIsFile,
  type Invocation,
  type Platform,
  programInvocation,
  resolveProgram,
} from "./paths.ts";
import {
  findItem,
  findRepoRoot,
  PlanError,
  requirePlan,
} from "./plan-store.ts";

export class GateError extends Error {}

export const GATE_RUN_KIND = "gate.run";
/** Longest output kept in a ledger record. */
const MAX_OUTPUT = 2000;

export interface GateOptions {
  platform?: Platform;
  home?: string;
  /** The program that is no-mistakes; default: `$FLEETCTL_NO_MISTAKES`, else `no-mistakes` on PATH. */
  program?: string;
  pathEnv?: string;
}

export interface GateStatus {
  available: boolean;
  /** The resolved program, when available. */
  path?: string;
  /** The tool's version, when it could be read. */
  version?: string;
  /** Why the tool is not usable, when it is not. */
  reason?: string;
}

function resolveTool(o: GateOptions, platform: Platform): string | undefined {
  const given = o.program ?? process.env.FLEETCTL_NO_MISTAKES;
  const name = given !== undefined && given !== "" ? given : "no-mistakes";
  return resolveProgram(name, {
    platform,
    pathEnv: o.pathEnv ?? process.env.PATH ?? process.env.Path ?? "",
    pathExt: process.env.PATHEXT,
    isFile: fsIsFile(platform),
  });
}

function invocation(
  program: string,
  args: string[],
  platform: Platform,
): Invocation {
  try {
    return programInvocation(program, args, platform);
  } catch (e) {
    throw new GateError(e instanceof Error ? e.message : String(e));
  }
}

/** Find no-mistakes and read its version. Never throws for a missing or broken tool. */
export function gateStatus(o: GateOptions = {}): GateStatus {
  const platform = o.platform ?? (process.platform as Platform);
  const path = resolveTool(o, platform);
  if (path === undefined)
    return {
      available: false,
      reason: "no-mistakes is not installed or not on PATH",
    };
  const inv = invocation(path, ["--version"], platform);
  const r = spawnSync(inv.command, inv.args, {
    encoding: "utf8",
    timeout: 30_000,
    windowsVerbatimArguments: inv.windowsVerbatimArguments,
    windowsHide: true,
  });
  if (r.error || r.status !== 0)
    return {
      available: false,
      path,
      reason: `no-mistakes did not report its version: ${r.error?.message ?? `exit ${r.status}`}`,
    };
  const text = (r.stdout ?? "").trim();
  const m = /v?(\d+\.\d+\.\d+[^\s]*)/.exec(text);
  return {
    available: true,
    path,
    version:
      m !== null ? (m[1] as string) : text.split(/\r?\n/)[0] || "unknown",
  };
}

export interface GateRunResult {
  task: string;
  branch: string;
  version: string;
  status: "passed" | "failed";
  exit: number | null;
  output: string;
}

/** Run no-mistakes for a task's branch from its berth and write the outcome to the ledger. */
export async function runGate(
  task: string,
  o: GateOptions & { root?: string } = {},
): Promise<GateRunResult> {
  const platform = o.platform ?? (process.platform as Platform);
  const opts = { platform, home: o.home };
  const root = findRepoRoot(o.root ?? ".", opts);
  const plan = requirePlan(root, opts);
  const item = findItem(plan, task);
  if (item.level !== "task") throw new GateError(`${task} is not a task`);
  const tool = gateStatus(o);
  if (!tool.available || tool.path === undefined)
    throw new GateError(tool.reason ?? "no-mistakes is not available");
  let berth: Berth | undefined;
  try {
    berth = listBerths(root, opts).find((b) => b.task === task);
  } catch (e) {
    if (e instanceof BerthError) throw new GateError(e.message);
    throw e;
  }
  if (berth === undefined || berth.state === "missing")
    throw new GateError(`task ${task} has no berth to validate`);
  const branch = `${BERTH_BRANCH_PREFIX}${task}`;
  if (berth.branch !== branch)
    throw new GateError(
      `the berth of ${task} is on ${berth.branch ?? "a detached head"}, not ${branch}`,
    );
  const intent = `${item.title}${item.desc !== "" ? `\n\n${item.desc}` : ""}`;
  const inv = invocation(tool.path, ["axi", "run", "--intent", "-"], platform);
  const r = spawnSync(inv.command, inv.args, {
    cwd: berth.path,
    encoding: "utf8",
    input: intent,
    windowsVerbatimArguments: inv.windowsVerbatimArguments,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const text = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  const output =
    r.error !== undefined && text === ""
      ? `no-mistakes failed to start: ${r.error.message}`
      : text.length > MAX_OUTPUT
        ? `${text.slice(0, MAX_OUTPUT)}...`
        : text;
  const result: GateRunResult = {
    task,
    branch,
    version: tool.version ?? "unknown",
    status: r.status === 0 && !r.error ? "passed" : "failed",
    exit: r.status,
    output,
  };
  await appendEvent(
    root,
    { kind: GATE_RUN_KIND, actor: `cmd-${task}`, data: { ...result } },
    opts,
  );
  return result;
}

export const GATE_USAGE =
  "Usage: fleetctl gate status [--json] | gate run <task> [--root <path>] [--json]";

/** Run one `gate` command; returns the exit code. */
export async function runGateCommand(
  args: string[],
  o: {
    out: (line: string) => void;
    err: (line: string) => void;
    home?: string;
    platform?: Platform;
    program?: string;
  },
): Promise<number> {
  const json = args.includes("--json");
  const rest = args.filter((a) => a !== "--json");
  const opts = { platform: o.platform, home: o.home, program: o.program };
  try {
    if (rest[0] === "status" && rest.length === 1) {
      const s = gateStatus(opts);
      if (json) o.out(JSON.stringify(s, null, 2));
      else if (s.available) o.out(`no-mistakes ${s.version} at ${s.path}`);
      else o.out(`no-mistakes unavailable: ${s.reason}`);
      return 0;
    }
    if (rest[0] === "run" && rest[1] !== undefined) {
      let root: string | undefined;
      const extra = rest.slice(2);
      if (extra.length === 2 && extra[0] === "--root") root = extra[1];
      else if (extra.length === 1 && extra[0]?.startsWith("--root="))
        root = extra[0].slice(7);
      else if (extra.length > 0)
        throw new GateError(`unexpected argument ${extra[0]}`);
      const r = await runGate(rest[1], { ...opts, root });
      if (json) o.out(JSON.stringify(r, null, 2));
      else o.out(`gate ${r.status} for ${r.task} (no-mistakes ${r.version})`);
      return r.status === "passed" ? 0 : 1;
    }
    o.err(GATE_USAGE);
    return 1;
  } catch (e) {
    if (e instanceof GateError || e instanceof PlanError) {
      o.err(`fleetctl gate: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
