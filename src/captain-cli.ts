// `fleetctl captain start|stop|send|ack|brief` (plan task 59) from the command line. `start` and
// `stop` reach the core the way `fleetctl fighter` does (directly or through `hc connect`, session
// from HC_SESSION) and never start one; `send` and `ack` only touch the inbox and the ledger;
// `brief` prints the brief a Captain is given. A start loads the `captain` agent template (task
// P28.SS2.SH1.T1): its class, model, effort, skills and tools, unless `--class` or `--model` says
// otherwise for this run.
// Standard library only.

import {
  AdapterError,
  findShipClass,
  SHIP_CLASSES,
  type ShipClass,
} from "./adapters.ts";
import { agentsInWindow } from "./agent-window.ts";
import { readBridgeLog } from "./bridge-log.ts";
import {
  ackCaptainMessage,
  CAPTAIN_TO_COMMODORE,
  CAPTAIN_TO_FIRST_MATE,
  CaptainError,
  captainBrief,
  FIRST_MATE_TO_CAPTAIN,
  type Party,
  sendCaptainMessage,
  startCaptain,
  stopCaptain,
} from "./captain.ts";
import { CharterError } from "./charter.ts";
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
  type LevelBuild,
  LevelTemplateError,
  levelReportLines,
  loadLevelTemplate,
} from "./level-template.ts";
import { findRepoRoot } from "./plan-store.ts";
import type { PluginInstaller } from "./template-skills.ts";

export const CAPTAIN_USAGE = `Usage: fleetctl captain start <sprint-id> [--class C] [--model M] [--limit N] [--repo DIR] [--ready-timeout SECONDS] [--show | --headless] [--json]
       fleetctl captain stop <sprint-id> [--repo DIR] [--json]
       fleetctl captain send <sprint-id> <line> [--to captain|commodore|first-mate] [--repo DIR]
       fleetctl captain ack <sprint-id> <number> [--as captain|commodore|first-mate] [--repo DIR]
       fleetctl captain brief <sprint-id> [--class C] [--model M] [--repo DIR]
  start: the Captain is built from the captain agent template (fleetctl agent template show captain;
  the project's copy wins). --class and --model change this run only.
  brief: the brief a Captain of the Ship is given, with its "How you are built" block.`;

export interface CaptainCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** Ship Classes to choose from; default SHIP_CLASSES. */
  classes?: readonly ShipClass[];
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /**
   * Names the Captain's tab in the Herdr window. Undefined means the `herdr-app` command
   * line, when there is one; null leaves the window's own names.
   */
  window?: WindowNamer | null;
  /** Installs a template's missing plugin; false never installs. Default: `claude plugin install`. */
  install?: PluginInstaller | false;
}

const VALUE_FLAGS = new Set([
  "class",
  "model",
  "limit",
  "repo",
  "ready-timeout",
  "to",
  "as",
]);
const SWITCHES = new Set(["json", "show", "headless"]);

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof CaptainError) return { kind: e.kind, message: e.message };
  if (e instanceof LevelTemplateError)
    return { kind: e.kind, message: e.message };
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  if (e instanceof CharterError)
    return { kind: "plan", message: e.problems.join("; ") };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

function parse(
  args: string[],
): { positional: string[]; flags: Map<string, string | true> } | string {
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
      if (value === undefined) return `option --${key} needs a value`;
      flags.set(key, value);
    } else return `unknown option ${a}`;
  }
  return { positional, flags };
}

function party(v: string | undefined, flag: string, dflt: Party): Party {
  if (v === undefined) return dflt;
  if (
    v === FIRST_MATE_TO_CAPTAIN ||
    v === CAPTAIN_TO_FIRST_MATE ||
    v === CAPTAIN_TO_COMMODORE
  )
    return v;
  // A Captain started before the Commodore was in the chain may still name its Admiral.
  if (v === "admiral")
    throw new CaptainError(
      "usage",
      `--${flag} admiral: a Captain reports to its Commodore now; use --${flag} commodore`,
    );
  throw new CaptainError(
    "usage",
    `--${flag}: expected captain, commodore or first-mate, got "${v}"`,
  );
}

/**
 * The class a Captain's start asks for before its template is read: `--class`, else the Ship's
 * own class from its bridge log. Undefined leaves it to the template (review 0010, finding 6).
 */
export function captainClassName(
  flag: string | undefined,
  shipClass: string | undefined,
): string | undefined {
  return (
    flag ??
    (shipClass === undefined || shipClass === "" ? undefined : shipClass)
  );
}

/** Run `fleetctl captain ...`; returns the exit code. */
export async function runCaptainCommand(
  args: string[],
  o: CaptainCommandOptions,
): Promise<number> {
  const verb = args[0];
  const parsed = parse(args.slice(1));
  if (
    typeof parsed === "string" ||
    !["start", "stop", "send", "ack", "brief"].includes(verb ?? "")
  ) {
    if (typeof parsed === "string") o.err(parsed);
    o.err(CAPTAIN_USAGE);
    return 1;
  }
  const { positional, flags } = parsed;
  const str = (k: string): string | undefined => {
    const v = flags.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const json = flags.has("json");
  const repo = str("repo") ?? ".";
  const want = verb === "send" || verb === "ack" ? 2 : 1;
  const allowed: Record<string, string[]> = {
    start: [
      "class",
      "model",
      "limit",
      "repo",
      "ready-timeout",
      "json",
      "show",
      "headless",
    ],
    brief: ["class", "model", "repo"],
    stop: ["repo", "json"],
    send: ["to", "repo"],
    ack: ["as", "repo"],
  };
  if (
    positional.length !== want ||
    [...flags.keys()].some(
      (k) => !(allowed[verb as string] as string[]).includes(k),
    )
  ) {
    o.err(CAPTAIN_USAGE);
    return 1;
  }
  const sprint = positional[0] as string;
  const fail = (e: unknown): number => {
    const body = failure(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`fleetctl captain ${verb}: ${body.kind}: ${body.message}`);
    return 1;
  };

  try {
    if (verb === "send") {
      const to = party(str("to"), "to", FIRST_MATE_TO_CAPTAIN);
      const r = await sendCaptainMessage(
        { sprint, repo, to, line: positional[1] as string },
        { home: o.home },
      );
      o.out(`sent ${String(r.num).padStart(4, "0")} to the ${to}`);
      return 0;
    }
    if (verb === "ack") {
      const n = positional[1] as string;
      if (!/^\d+$/.test(n) || Number(n) < 1)
        throw new CaptainError("usage", `invalid message number "${n}"`);
      const reader = party(str("as"), "as", FIRST_MATE_TO_CAPTAIN);
      const r = await ackCaptainMessage(
        { sprint, repo, reader, num: Number(n) },
        { home: o.home },
      );
      o.out(
        r.moved
          ? `acknowledged ${n.padStart(4, "0")}`
          : `already acknowledged ${n.padStart(4, "0")}`,
      );
      return 0;
    }
    const limit = str("limit");
    if (limit !== undefined && !/^[1-9]\d*$/.test(limit))
      throw new CaptainError(
        "usage",
        `--limit: expected a whole number of at least 1, got "${limit}"`,
      );
    const ready = str("ready-timeout");
    if (ready !== undefined && !/^[1-9]\d*$/.test(ready))
      throw new CaptainError(
        "usage",
        `--ready-timeout: expected whole seconds, got "${ready}"`,
      );
    // The Captain's agent template (the project's copy wins): its class and model unless named
    // here for this run, and its effort, skills and tools on the launch.
    // The class, in order: --class, the Ship's own (its bridge log, which a launch fills from
    // the charter's default), then the template's.
    let build: LevelBuild | undefined;
    if (verb === "start" || verb === "brief") {
      const root = findRepoRoot(repo, { home: o.home });
      const className = captainClassName(
        str("class"),
        readBridgeLog(root, sprint, { home: o.home })?.ship_class,
      );
      build = loadLevelTemplate("captain", {
        repoRoot: root,
        ...(className === undefined ? {} : { class: className }),
        ...(str("model") === undefined ? {} : { model: str("model") }),
        classes: o.classes ?? SHIP_CLASSES,
        ...(o.home === undefined ? {} : { home: o.home }),
        // Reading the brief installs nothing.
        install: verb === "brief" ? false : o.install,
      });
    }
    if (verb === "brief") {
      o.out(captainBrief({ sprint, repo, build }, { home: o.home }).trimEnd());
      return 0;
    }
    const shipClass =
      build === undefined
        ? undefined
        : findShipClass(build.className, o.classes ?? SHIP_CLASSES);
    let session: HcSession | undefined;
    try {
      session = await (o.connect ?? connectHc)(o.connectOptions);
      const client = createHcClient(session);
      await client.hello();
      if (verb === "stop") {
        const r = await stopCaptain(client, { sprint, repo }, { home: o.home });
        for (const w of r.warnings) o.err(`fleetctl captain: ${w}`);
        o.out(
          json
            ? JSON.stringify(r, null, 2)
            : r.stopped
              ? `stopped the Captain of ${sprint}; closed ${r.closed.length === 0 ? "no terminal" : r.closed.join(", ")}`
              : `Ship ${sprint} has no Captain running; nothing changed`,
        );
        return 0;
      }
      const r = await startCaptain(
        client,
        {
          sprint,
          repo,
          shipClass: shipClass as ShipClass,
          model: build?.model,
          ...(build === undefined ? {} : { build }),
          ...(limit === undefined ? {} : { limit: Number(limit) }),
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
      for (const w of r.warnings) o.err(`fleetctl captain: ${w}`);
      o.out(
        json
          ? JSON.stringify(r, null, 2)
          : `started the Captain of ${r.ship} as ${r.address} (${r.class}); it may have ${r.dispatchLimit} Commanders active at once`,
      );
      if (!json) for (const line of levelReportLines(r.template)) o.out(line);
      return 0;
    } finally {
      session?.close();
    }
  } catch (e) {
    return fail(e);
  }
}
