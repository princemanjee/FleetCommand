// `fleetctl admiral start|stop|send|ack|brief` (plan task P1.SS2.SH1.T7) from the command line.
// `start` and `stop` reach the core the way `fleetctl captain` does and never start one; `send`
// and `ack` only touch the inbox and the ledger; `brief` prints the brief an Admiral is given.
import {
  AdapterError,
  findShipClass,
  SHIP_CLASSES,
  type ShipClass,
} from "./adapters.ts";
import {
  ADMIRAL_TO_FIRST_MATE,
  AdmiralError,
  type AdmiralParty,
  ackAdmiralMessage,
  FIRST_MATE_TO_ADMIRAL,
  renderAdmiralBrief,
  sendAdmiralMessage,
  startAdmiral,
  stopAdmiral,
} from "./admiral.ts";
import { CharterError, loadCharter } from "./charter.ts";
import { agentsInWindow } from "./agent-window.ts";
import { herdrAppWindow, type WindowNamer } from "./dispatch.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { makeRouting } from "./launch-route.ts";
import {
  findItem,
  findRepoRoot,
  PlanError,
  requirePlan,
} from "./plan-store.ts";

export const ADMIRAL_USAGE = `Usage: fleetctl admiral start <planet-id> [--class C] [--model M] [--repo DIR] [--ready-timeout SECONDS] [--show | --headless] [--json]
       fleetctl admiral stop <planet-id> [--repo DIR] [--json]
       fleetctl admiral send <planet-id> <line> [--to admiral|first-mate] [--repo DIR]
       fleetctl admiral ack <planet-id> <number> [--as admiral|first-mate] [--repo DIR]
       fleetctl admiral brief <planet-id> [--repo DIR]`;

export interface AdmiralCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  classes?: readonly ShipClass[];
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** Names the Admiral's tab in the Herdr window; null leaves the window's own names. */
  window?: WindowNamer | null;
}

const VALUE_FLAGS = new Set([
  "class",
  "model",
  "repo",
  "ready-timeout",
  "to",
  "as",
]);

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof AdmiralError) return { kind: e.kind, message: e.message };
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  if (e instanceof CharterError)
    return { kind: "plan", message: e.problems.join("; ") };
  if (e instanceof PlanError) return { kind: "plan", message: e.message };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

function party(
  v: string | undefined,
  flag: string,
  dflt: AdmiralParty,
): AdmiralParty {
  if (v === undefined) return dflt;
  if (v === FIRST_MATE_TO_ADMIRAL || v === ADMIRAL_TO_FIRST_MATE) return v;
  throw new AdmiralError(
    "usage",
    `--${flag}: expected admiral or first-mate, got "${v}"`,
  );
}

/** Run `fleetctl admiral ...`; returns the exit code. */
export async function runAdmiralCommand(
  args: string[],
  o: AdmiralCommandOptions,
): Promise<number> {
  const verb = args[0] ?? "";
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const [key, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string?];
    if (
      (key === "json" || key === "show" || key === "headless") &&
      inline === undefined
    )
      flags.set(key, true);
    else if (VALUE_FLAGS.has(key)) {
      const value = inline ?? args[++i];
      if (value === undefined) {
        o.err(`option --${key} needs a value`);
        o.err(ADMIRAL_USAGE);
        return 1;
      }
      flags.set(key, value);
    } else {
      o.err(`unknown option ${a}`);
      o.err(ADMIRAL_USAGE);
      return 1;
    }
  }
  const allowed: Record<string, string[]> = {
    start: ["class", "model", "repo", "ready-timeout", "json"],
    stop: ["repo", "json"],
    send: ["to", "repo"],
    ack: ["as", "repo"],
    brief: ["repo"],
  };
  const want = verb === "send" || verb === "ack" ? 2 : 1;
  if (
    allowed[verb] === undefined ||
    positional.length !== want ||
    [...flags.keys()].some((k) => !(allowed[verb] as string[]).includes(k))
  ) {
    o.err(ADMIRAL_USAGE);
    return 1;
  }
  const str = (k: string): string | undefined => {
    const v = flags.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const json = flags.has("json");
  const repo = str("repo") ?? ".";
  const planet = positional[0] as string;

  try {
    if (verb === "brief") {
      const root = findRepoRoot(repo, { home: o.home });
      const plan = requirePlan(root, { home: o.home });
      const item = findItem(plan, planet);
      if (item.level !== "epic")
        throw new AdmiralError(
          "usage",
          `${planet} is a ${item.level}, not a Planet (epic)`,
        );
      o.out(renderAdmiralBrief({ plan, planet: item }).trimEnd());
      return 0;
    }
    if (verb === "send") {
      const to = party(str("to"), "to", FIRST_MATE_TO_ADMIRAL);
      const r = await sendAdmiralMessage(
        { planet, repo, to, line: positional[1] as string },
        { home: o.home },
      );
      o.out(`sent ${String(r.num).padStart(4, "0")} to the ${to}`);
      return 0;
    }
    if (verb === "ack") {
      const n = positional[1] as string;
      if (!/^\d+$/.test(n) || Number(n) < 1)
        throw new AdmiralError("usage", `invalid message number "${n}"`);
      const reader = party(str("as"), "as", FIRST_MATE_TO_ADMIRAL);
      const r = await ackAdmiralMessage(
        { planet, repo, reader, num: Number(n) },
        { home: o.home },
      );
      o.out(
        r.moved
          ? `acknowledged ${n.padStart(4, "0")}`
          : `already acknowledged ${n.padStart(4, "0")}`,
      );
      return 0;
    }
    const ready = str("ready-timeout");
    if (ready !== undefined && !/^[1-9]\d*$/.test(ready))
      throw new AdmiralError(
        "usage",
        `--ready-timeout: expected whole seconds, got "${ready}"`,
      );
    let className = str("class");
    if (verb === "start" && className === undefined) {
      const root = findRepoRoot(repo, { home: o.home });
      className = loadCharter(root, { home: o.home }).charter.ship
        .default_class;
    }
    const shipClass =
      className === undefined
        ? undefined
        : findShipClass(className, o.classes ?? SHIP_CLASSES);
    let session: HcSession | undefined;
    try {
      session = await (o.connect ?? connectHc)(o.connectOptions);
      const client = createHcClient(session);
      await client.hello();
      if (verb === "stop") {
        const r = await stopAdmiral(client, { planet, repo }, { home: o.home });
        for (const w of r.warnings) o.err(`fleetctl admiral: ${w}`);
        o.out(
          json
            ? JSON.stringify(r, null, 2)
            : r.stopped
              ? `stopped the Admiral of ${planet}; closed ${r.closed.join(", ")}`
              : `Planet ${planet} has no Admiral running; nothing changed`,
        );
        return 0;
      }
      const r = await startAdmiral(
        client,
        {
          planet,
          repo,
          shipClass: shipClass as ShipClass,
          model: str("model"),
          ...(ready === undefined
            ? {}
            : { readyTimeoutMs: Number(ready) * 1000 }),
          show: agentsInWindow(
            flags.has("show")
              ? { show: true }
              : flags.has("headless")
                ? { show: false }
                : {},
          ),
        },
        {
          home: o.home,
          routing: makeRouting({ client, home: o.home }),
          window:
            o.window === null ? undefined : (o.window ?? herdrAppWindow()),
        },
      );
      for (const w of r.warnings) o.err(`fleetctl admiral: ${w}`);
      o.out(
        json
          ? JSON.stringify(r, null, 2)
          : `started the Admiral of ${r.planet} as ${r.address} (${r.class})`,
      );
      return 0;
    } finally {
      session?.close();
    }
  } catch (e) {
    const body = failure(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`fleetctl admiral ${verb}: ${body.kind}: ${body.message}`);
    return 1;
  }
}
