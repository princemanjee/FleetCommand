// `fleetctl rewind <task> --to <message> [--berth]` (task P21.SS3.SH1.T2) from the command line.
// It reaches the core the way `fleetctl resume` does (directly or through `hc connect`, session
// from HC_SESSION) and never starts one. Standard library only.
import { AdapterError } from "./adapters.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { makeRouting } from "./launch-route.ts";
import { PlanError } from "./plan-store.ts";
import { ResumeError } from "./resume.ts";
import {
  type RewindDeps,
  RewindError,
  type Rewound,
  rewindTask,
} from "./rewind.ts";

export const REWIND_USAGE = `Usage: fleetctl rewind <task> --to <message> [--berth] [--repo DIR] [--json]
  Restarts <task>'s agent on its conversation cut at <message> (a reply's id in Claude Code's
  session, its msg_ id, or a time: the last reply at or before it), so it forgets what came after.
  --berth: also save the Berth on fleet/backup/<task>-<time>, then reset it to its last commit
  before the next message the agent got; only on the Task branch, never main. ACP programs cannot
  be rewound.`;

export interface RewindCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** What the rewind uses in place of the real program and checks; tests pass fakes. */
  rewind?: RewindDeps;
}

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof RewindError) return { kind: e.kind, message: e.message };
  if (e instanceof ResumeError) return { kind: e.kind, message: e.message };
  if (e instanceof PlanError) return { kind: "plan", message: e.message };
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

/** One line saying what the rewind did. */
export function rewoundLine(r: Rewound): string {
  const berth =
    r.berth === null
      ? "; the Berth is unchanged"
      : `; the Berth is reset to ${r.berth.to.slice(0, 12)} and its old commits are on ${r.berth.backup}`;
  return `rewound ${r.task} to message ${r.to}: ${r.resumed.class} as ${r.resumed.address} in session ${r.session} (the whole conversation stays in ${r.source})${berth}`;
}

/** Run `fleetctl rewind ...`; returns the exit code. */
export async function runRewindCommand(
  args: string[],
  o: RewindCommandOptions,
): Promise<number> {
  const positional: string[] = [];
  let to: string | undefined;
  let repo = ".";
  let berth = false;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const [key, inline] = a.startsWith("--")
      ? (a.slice(2).split(/=(.*)/s, 2) as [string, string?])
      : ["", undefined];
    if (key === "") positional.push(a);
    else if (key === "berth" && inline === undefined) berth = true;
    else if (key === "json" && inline === undefined) json = true;
    else if (key === "to" || key === "repo") {
      const v = inline ?? args[++i];
      if (v === undefined || v === "") {
        o.err(`option --${key} needs a value`);
        o.err(REWIND_USAGE);
        return 1;
      }
      if (key === "to") to = v;
      else repo = v;
    } else if (key === "help" || key === "h") {
      o.out(REWIND_USAGE);
      return 0;
    } else {
      o.err(`unknown option ${a}`);
      o.err(REWIND_USAGE);
      return 1;
    }
  }
  if (positional.length !== 1 || to === undefined) {
    o.err(REWIND_USAGE);
    return 1;
  }
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    const r = await rewindTask(
      client,
      { task: positional[0] as string, repo, to, ...(berth ? { berth } : {}) },
      {
        ...(o.home === undefined ? {} : { home: o.home }),
        routing: makeRouting({ client, home: o.home }),
        ...o.rewind,
      },
    );
    for (const w of r.warnings) o.err(`fleetctl rewind: ${w}`);
    if (json) o.out(JSON.stringify(r, null, 2));
    else o.out(rewoundLine(r));
    return 0;
  } catch (e) {
    const f = failure(e);
    if (json) o.out(JSON.stringify({ error: f }, null, 2));
    o.err(`fleetctl rewind: ${f.message}`);
    return 1;
  } finally {
    session?.close();
  }
}
