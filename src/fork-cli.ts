// `fleetctl fork <task> [--at <message>] [--fresh]` (task P21.SS3.SH1.T1) from the command line.
// It reaches the core the way `fleetctl dispatch` does (directly or through `hc connect`, session
// from HC_SESSION) and never starts one. Standard library only.
import { AdapterError } from "./adapters.ts";
import { DispatchError, herdrAppWindow } from "./dispatch.ts";
import { type ForkDeps, ForkError, type Forked, forkTask } from "./fork.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { makeRouting } from "./launch-route.ts";
import { PlanError } from "./plan-store.ts";

export const FORK_USAGE = `Usage: fleetctl fork <task> [--at <message>] [--fresh] [--repo DIR] [--json]
  Starts a new Ad hoc Task, in its own Berth from <task>'s last pushed commit, on a copy of
  <task>'s conversation up to <message> (a reply's id in Claude Code's session; default: all of it).
  --fresh: a new conversation with the brief instead of the copy. ACP programs cannot be forked.`;

export interface ForkCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** What the fork uses in place of the real program, dispatch and checks; tests pass fakes. */
  fork?: ForkDeps;
}

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof ForkError) return { kind: e.kind, message: e.message };
  if (e instanceof DispatchError) return { kind: e.kind, message: e.message };
  if (e instanceof PlanError) return { kind: "plan", message: e.message };
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

/** One line saying what the fork made. */
export function forkedLine(r: Forked): string {
  const what =
    r.source === null
      ? "with a new conversation (--fresh)"
      : `on ${r.from}'s conversation ${r.at === null ? "(all of it)" : `up to message ${r.at}`}`;
  return `forked ${r.from} into ${r.to} ${what}: ${r.class} as ${r.dispatched.address} in ${r.dispatched.berth.path}, from commit ${r.commit.slice(0, 12)}`;
}

/** Run `fleetctl fork ...`; returns the exit code. */
export async function runForkCommand(
  args: string[],
  o: ForkCommandOptions,
): Promise<number> {
  const positional: string[] = [];
  let at: string | undefined;
  let repo = ".";
  let fresh = false;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const [key, inline] = a.startsWith("--")
      ? (a.slice(2).split(/=(.*)/s, 2) as [string, string?])
      : ["", undefined];
    if (key === "") positional.push(a);
    else if (key === "fresh" && inline === undefined) fresh = true;
    else if (key === "json" && inline === undefined) json = true;
    else if (key === "at" || key === "repo") {
      const v = inline ?? args[++i];
      if (v === undefined || v === "") {
        o.err(`option --${key} needs a value`);
        o.err(FORK_USAGE);
        return 1;
      }
      if (key === "at") at = v;
      else repo = v;
    } else if (key === "help" || key === "h") {
      o.out(FORK_USAGE);
      return 0;
    } else {
      o.err(`unknown option ${a}`);
      o.err(FORK_USAGE);
      return 1;
    }
  }
  if (positional.length !== 1) {
    o.err(FORK_USAGE);
    return 1;
  }
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    const r = await forkTask(
      client,
      {
        task: positional[0] as string,
        repo,
        ...(at === undefined ? {} : { at }),
        ...(fresh ? { fresh } : {}),
      },
      {
        ...(o.home === undefined ? {} : { home: o.home }),
        ...o.fork,
        dispatchDeps: {
          routing: makeRouting({ client, home: o.home }),
          window: herdrAppWindow(),
          ...o.fork?.dispatchDeps,
        },
      },
    );
    for (const w of r.warnings) o.err(`fleetctl fork: ${w}`);
    if (json) o.out(JSON.stringify(r, null, 2));
    else o.out(forkedLine(r));
    return 0;
  } catch (e) {
    const f = failure(e);
    if (json) o.out(JSON.stringify({ error: f }, null, 2));
    o.err(`fleetctl fork: ${f.message}`);
    return 1;
  } finally {
    session?.close();
  }
}
