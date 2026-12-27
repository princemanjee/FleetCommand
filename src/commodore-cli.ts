// `fleetctl commodore start|stop|send|ack|brief` (plan task P28.SS3.SH1.T1) from the command
// line, as `fleetctl admiral` works: `start` and `stop` reach the core and never start one; `send`
// and `ack` only touch the inbox and the ledger; `brief` prints the brief a Commodore is given.
import {
  AdapterError,
  findShipClass,
  SHIP_CLASSES,
  type ShipClass,
} from "./adapters.ts";
import { agentsInWindow } from "./agent-window.ts";
import { CharterError } from "./charter.ts";
import {
  ackCommodoreMessage,
  COMMODORE_PARTIES,
  CommodoreError,
  type CommodoreParty,
  renderCommodoreBrief,
  sendCommodoreMessage,
  startCommodore,
  stationItem,
  stopCommodore,
} from "./commodore.ts";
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
  levelBuiltLines,
  levelReportLines,
  loadLevelTemplate,
} from "./level-template.ts";
import { findRepoRoot, PlanError, requirePlan } from "./plan-store.ts";
import type { PluginInstaller } from "./template-skills.ts";

export const COMMODORE_USAGE = `Usage: fleetctl commodore start <station-id> [--class C] [--model M] [--repo DIR] [--ready-timeout SECONDS] [--show | --headless] [--json]
       fleetctl commodore stop <station-id> [--repo DIR] [--json]
       fleetctl commodore send <station-id> <line> [--to commodore|admiral|first-mate] [--repo DIR]
       fleetctl commodore ack <station-id> <number> [--as commodore|admiral|first-mate] [--repo DIR]
       fleetctl commodore brief <station-id> [--class C] [--model M] [--repo DIR]
  start: the Commodore is built from the commodore agent template (fleetctl agent template show
  commodore; the project's copy wins). --class and --model change this run only.`;

export interface CommodoreCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  classes?: readonly ShipClass[];
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** Names the Commodore's tab in the Herdr window; null leaves the window's own names. */
  window?: WindowNamer | null;
  /** Installs a template's missing plugin; false never installs. Default: `claude plugin install`. */
  install?: PluginInstaller | false;
}

const VALUE_FLAGS = new Set([
  "class",
  "model",
  "repo",
  "ready-timeout",
  "to",
  "as",
]);
const SWITCHES = new Set(["json", "show", "headless"]);
const ALLOWED: Record<string, string[]> = {
  start: [
    "class",
    "model",
    "repo",
    "ready-timeout",
    "json",
    "show",
    "headless",
  ],
  stop: ["repo", "json"],
  send: ["to", "repo"],
  ack: ["as", "repo"],
  brief: ["class", "model", "repo"],
};

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof CommodoreError) return { kind: e.kind, message: e.message };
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
  if (e instanceof PlanError) return { kind: "plan", message: e.message };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

function party(v: string | undefined, flag: string): CommodoreParty {
  if (v === undefined) return "commodore";
  if ((COMMODORE_PARTIES as readonly string[]).includes(v))
    return v as CommodoreParty;
  throw new CommodoreError(
    "usage",
    `--${flag}: expected commodore, admiral or first-mate, got "${v}"`,
  );
}

/** Run `fleetctl commodore ...`; returns the exit code. */
export async function runCommodoreCommand(
  args: string[],
  o: CommodoreCommandOptions,
): Promise<number> {
  const verb = args[0] ?? "";
  const usage = (why?: string): number => {
    if (why !== undefined) o.err(why);
    o.err(COMMODORE_USAGE);
    return 1;
  };
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const [key, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string?];
    if (SWITCHES.has(key) && inline === undefined) flags.set(key, true);
    else if (VALUE_FLAGS.has(key)) {
      const value = inline ?? args[++i];
      if (value === undefined) return usage(`option --${key} needs a value`);
      flags.set(key, value);
    } else return usage(`unknown option ${a}`);
  }
  const allowed = ALLOWED[verb];
  if (
    allowed === undefined ||
    positional.length !== (verb === "send" || verb === "ack" ? 2 : 1) ||
    [...flags.keys()].some((k) => !allowed.includes(k))
  )
    return usage();
  const str = (k: string): string | undefined => {
    const v = flags.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const json = flags.has("json");
  const repo = str("repo") ?? ".";
  const station = positional[0] as string;

  try {
    if (verb === "send") {
      const to = party(str("to"), "to");
      const r = await sendCommodoreMessage(
        { station, repo, to, line: positional[1] as string },
        { home: o.home },
      );
      o.out(`sent ${String(r.num).padStart(4, "0")} to the ${to}`);
      return 0;
    }
    if (verb === "ack") {
      const n = positional[1] as string;
      if (!/^\d+$/.test(n) || Number(n) < 1)
        throw new CommodoreError("usage", `invalid message number "${n}"`);
      const reader = party(str("as"), "as");
      const r = await ackCommodoreMessage(
        { station, repo, reader, num: Number(n) },
        { home: o.home },
      );
      o.out(
        r.moved
          ? `acknowledged ${n.padStart(4, "0")}`
          : `already acknowledged ${n.padStart(4, "0")}`,
      );
      return 0;
    }
    // The Commodore's agent template (the project's copy wins): its class and model unless named
    // here for this run, and its effort, skills and tools on the launch.
    let build: LevelBuild | undefined;
    if (verb === "start" || verb === "brief")
      build = loadLevelTemplate("commodore", {
        repoRoot: findRepoRoot(repo, { home: o.home }),
        ...(str("class") === undefined ? {} : { class: str("class") }),
        ...(str("model") === undefined ? {} : { model: str("model") }),
        classes: o.classes ?? SHIP_CLASSES,
        ...(o.home === undefined ? {} : { home: o.home }),
        // Reading the brief installs nothing.
        install: verb === "brief" ? false : o.install,
      });
    if (verb === "brief") {
      const root = findRepoRoot(repo, { home: o.home });
      const plan = requirePlan(root, { home: o.home });
      const item = stationItem(plan, station);
      o.out(
        renderCommodoreBrief({
          plan,
          station: item,
          ...(build === undefined
            ? {}
            : { built: levelBuiltLines(build, `${item.id} ${item.title}`) }),
        }).trimEnd(),
      );
      return 0;
    }
    const ready = str("ready-timeout");
    if (ready !== undefined && !/^[1-9]\d*$/.test(ready))
      throw new CommodoreError(
        "usage",
        `--ready-timeout: expected whole seconds, got "${ready}"`,
      );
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
        const r = await stopCommodore(
          client,
          { station, repo },
          { home: o.home },
        );
        for (const w of r.warnings) o.err(`fleetctl commodore: ${w}`);
        // "stopped" only when the look after the ending found nothing of it running.
        o.out(
          json
            ? JSON.stringify(r, null, 2)
            : r.unclean.length > 0
              ? r.unclean.join("\n")
              : r.stopped
                ? `stopped the Commodore of ${station}; closed ${r.closed.join(", ")}`
                : `Space Station ${station} has no Commodore running; nothing changed`,
        );
        return r.unclean.length > 0 ? 1 : 0;
      }
      const r = await startCommodore(
        client,
        {
          station,
          repo,
          shipClass: shipClass as ShipClass,
          model: build?.model,
          ...(build === undefined ? {} : { build }),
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
      for (const w of r.warnings) o.err(`fleetctl commodore: ${w}`);
      o.out(
        json
          ? JSON.stringify(r, null, 2)
          : `started the Commodore of ${r.station} as ${r.address} (${r.class})`,
      );
      if (!json) for (const line of levelReportLines(r.template)) o.out(line);
      return 0;
    } finally {
      session?.close();
    }
  } catch (e) {
    const body = failure(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`fleetctl commodore ${verb}: ${body.kind}: ${body.message}`);
    return 1;
  }
}
