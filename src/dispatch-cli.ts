// `fleetctl dispatch <task>` (plan task 45) from the command line. It reaches the core the
// way `fleetctl agent` does (directly or through `hc connect`, session from HC_SESSION)
// and never starts one. Standard library only.

import { AdapterError, findShipClass } from "./adapters.ts";
import { BRIEF_KINDS, type BriefKind } from "./brief.ts";
import { CharterError, loadCharter } from "./charter.ts";
import type { DispatchDeps } from "./dispatch.ts";
import {
  DispatchError,
  dispatchTask,
  herdrAppWindow,
  type WindowNamer,
} from "./dispatch.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { makeRouting } from "./launch-route.ts";
import { commanderGate } from "./local-models.ts";
import { routeFromFlags } from "./local-route.ts";
import { type HomePullResult, pullFromHome } from "./plan-home.ts";
import { findRepoRoot, PlanError } from "./plan-store.ts";
import {
  LOCAL_ROUTE_HARNESS,
  providerRouteProblem,
} from "./provider-routes.ts";

export const DISPATCH_USAGE = `Usage: fleetctl dispatch <task> [--kind build|scout] [--class C] [--model M] [--repo DIR | --root DIR] [--ready-timeout SECONDS] [--no-window] [--json]
       fleetctl dispatch <task> --local [--local-model M] [--local-server URL] [--local-key SECRET] [--local-on SECTOR] [--local-program PATH]`;

export interface DispatchCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** The window namer; undefined means the `herdr-app` command line, when there is one. */
  window?: WindowNamer | null;
  /** Test hooks for reaching the local model server a route may name. */
  probe?: import("./providers.ts").ProbeDeps;
  /** Test hooks for a local route (secret store, finding Codex, the tunnel). */
  local?: DispatchDeps["local"];
  /** Test hooks for the Berth sandbox: the fleet home read and the boundary. */
  sandbox?: DispatchDeps["sandbox"];
  /** Test hooks for the disk guard preflight: fleet home, floor or free-space reader. */
  disk?: DispatchDeps["disk"];
  /** Merges the project's plan with the plan home's first (task P10.SS1.SH1.T97); tests pass a stand-in. */
  homePull?: (root: string) => Promise<HomePullResult>;
  /** Test hook: override the owner's skills library folder(s). */
  skillsDir?: string | string[];
}

/** The plan home's plan into this machine's copy before dispatch reads the Task; a timeout or failure is said. */
async function pullHome(
  repoArg: string,
  o: DispatchCommandOptions,
): Promise<void> {
  let root: string;
  try {
    root = findRepoRoot(repoArg, { home: o.home });
  } catch {
    return; // dispatch itself says what is wrong with the folder
  }
  const r = await (o.homePull ?? ((x) => pullFromHome(x)))(root);
  if (r.state === "timed-out" || r.state === "failed")
    o.err(`fleetctl dispatch: ${r.line}`);
}

const VALUE_FLAGS = new Set([
  "kind",
  "class",
  "model",
  "repo",
  "root",
  "ready-timeout",
  "local-server",
  "local-model",
  "local-key",
  "local-on",
  "local-program",
]);
const SWITCHES = new Set(["json", "no-window", "local"]);

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof DispatchError) return { kind: e.kind, message: e.message };
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  if (e instanceof PlanError) return { kind: "plan", message: e.message };
  if (e instanceof CharterError)
    return { kind: "charter", message: e.problems.join("; ") };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

/** Run `fleetctl dispatch ...`; returns the exit code. */
export async function runDispatchCommand(
  args: string[],
  o: DispatchCommandOptions,
): Promise<number> {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const [key, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string?];
    if (SWITCHES.has(key) && inline === undefined) flags.set(key, true);
    else if (VALUE_FLAGS.has(key)) {
      const value = inline ?? args[++i];
      if (value === undefined) {
        o.err(`option --${key} needs a value`);
        o.err(DISPATCH_USAGE);
        return 1;
      }
      flags.set(key, value);
    } else {
      o.err(`unknown option ${a}`);
      o.err(DISPATCH_USAGE);
      return 1;
    }
  }
  if (positional.length !== 1) {
    o.err(DISPATCH_USAGE);
    return 1;
  }
  const json = flags.has("json");
  const str = (k: string) =>
    typeof flags.get(k) === "string" ? (flags.get(k) as string) : undefined;
  // --root is the name every other fleetctl command uses for the project; --repo is the same.
  const repoArg = str("root") ?? str("repo") ?? ".";
  const report = (e: unknown): number => {
    const body = failure(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`fleetctl dispatch: ${body.kind}: ${body.message}`);
    return 1;
  };

  let session: HcSession | undefined;
  try {
    const kind = (str("kind") ?? "build") as BriefKind;
    if (!(BRIEF_KINDS as readonly string[]).includes(kind))
      throw new DispatchError(
        "usage",
        `--kind: expected one of ${BRIEF_KINDS.join(", ")}, got "${kind}"`,
      );
    const readySeconds = str("ready-timeout");
    if (readySeconds !== undefined && !/^[1-9]\d*$/.test(readySeconds))
      throw new DispatchError(
        "usage",
        `--ready-timeout: expected whole seconds, got "${readySeconds}"`,
      );
    // The owner's provider routes (P8.SS1.SH1.T57): a local (oMLX) route runs only through
    // OpenCode, so a class that breaks that is refused before anything else is read or made.
    const named = str("class");
    const wantsLocal = [...flags.keys()].some(
      (k) => k === "local" || k.startsWith("local-"),
    );
    if (named !== undefined) {
      const broken = providerRouteProblem(named, wantsLocal);
      if (broken !== null) throw new DispatchError("provider_route", broken);
    }
    // A local route: the flags over the fleet home's local-route.json.
    const localRoute = routeFromFlags(flags, { home: o.home });
    // The harness: the one named, else OpenCode for a local route, else the charter's default.
    let className =
      named ?? (localRoute === null ? undefined : LOCAL_ROUTE_HARNESS);
    if (className === undefined) {
      const repo = findRepoRoot(repoArg, { home: o.home });
      className = loadCharter(repo, { home: o.home }).charter.ship
        .default_class;
    }
    const shipClass = findShipClass(className);
    // Not the plan home: the Task may have been made there a moment ago (task P10.SS1.SH1.T97).
    await pullHome(repoArg, o);
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    const window = flags.has("no-window")
      ? undefined
      : o.window === null
        ? undefined
        : (o.window ?? herdrAppWindow());
    const r = await dispatchTask(
      client,
      {
        task: positional[0] as string,
        repo: repoArg,
        kind,
        shipClass,
        // On a local route the model is the route's, picked by --local-model.
        model: localRoute === null ? str("model") : undefined,
        ...(localRoute === null ? {} : { localRoute }),
        ...(readySeconds === undefined
          ? {}
          : { readyTimeoutMs: Number(readySeconds) * 1000 }),
      },
      {
        home: o.home,
        window,
        // A Commander route that names a local model is checked first: when its server is
        // away the charter says whether the next model is used or the Ship is held.
        routeGate: commanderGate({ home: o.home, probe: o.probe }),
        routing: makeRouting({ client, home: o.home }),
        ...(o.local === undefined ? {} : { local: o.local }),
        ...(o.sandbox === undefined ? {} : { sandbox: o.sandbox }),
        ...(o.skillsDir === undefined ? {} : { skillsDir: o.skillsDir }),
        ...(o.disk === undefined ? {} : { disk: o.disk }),
      },
    );
    for (const w of r.warnings) o.err(`fleetctl dispatch: ${w}`);
    if (json) o.out(JSON.stringify(r, null, 2));
    else
      o.out(
        `dispatched ${r.task} as ${r.address} (${r.class}${localRoute === null ? "" : ` on the local model ${localRoute.model}`}) in ${r.berth.path}; space ${r.space}, tab ${r.tab}`,
      );
    return 0;
  } catch (e) {
    return report(e);
  } finally {
    session?.close();
  }
}
