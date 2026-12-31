// `fleetctl orchestrator start|stop|status|order|report|deliver` (plan task P1.SS2.SH1.T7). `start`,
// `stop` and `status` reach the core and never start one; `order` and `report` carry one line down
// or up the chain through the team chat of the fleet it is for, running that fleet's own fleetctl
// (`deliver`) when it is another machine.
import { AdapterError, findShipClass } from "./adapters.ts";
import { runAgentHook } from "./agent-hook.ts";
import { readHookInput } from "./chat-answer.ts";
import { herdrAppWindow, type WindowNamer } from "./dispatch.ts";
import { fleetCommandRepo, getFleetHome } from "./fleet-home.ts";
import { runInFleet } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
import { HcError, HcRpcError } from "./herdr/client.ts";
import { HcCoreNotRunningError } from "./herdr/transport.ts";
import {
  LevelTemplateError,
  levelReportLines,
  loadLevelTemplate,
} from "./level-template.ts";
import { MailboxError } from "./mailbox.ts";
import {
  deliverLocal,
  ensureOrchestratorHooks,
  forgetOrchestratorLoss,
  ORCHESTRATOR_NAME,
  OrchestratorError,
  startOrchestrator,
  stopOrchestrator,
} from "./orchestrator.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  hereMachine,
  type SectorCommandOptions,
  withClient,
} from "./sector.ts";
import type { PluginInstaller } from "./template-skills.ts";
import { gatherTopology, type Topology } from "./topology.ts";

export const ORCHESTRATOR_USAGE = `Usage: fleetctl orchestrator start [--class C] [--model M] [--json]
       fleetctl orchestrator stop [--json]
       fleetctl orchestrator status [--json]
       fleetctl orchestrator order <fleet|local> <line> [--root SPACEDOCK]
       fleetctl orchestrator report <line> [--root SPACEDOCK]
       fleetctl orchestrator deliver <to> <line> --from NAME [--root SPACEDOCK]
       fleetctl orchestrator hook
  start: the Orchestrator is built from the orchestrator agent template (fleetctl agent template
  show orchestrator; FleetCommand's own copy wins). --class and --model change this run only.
  status: where the Orchestrator runs and every fleet's First Mate.
  order: the Orchestrator's order to a fleet's First Mate. report: a First Mate's line up to the Orchestrator.
  hook: the Orchestrator's own Claude Code hook (a prompt, a stop): what the Fleet Admiral types in its
  terminal is kept, and its answer is written to the chat.`;

export interface OrchestratorCommandOptions extends SectorCommandOptions {
  home?: string;
  env?: Record<string, string | undefined>;
  /** A program to run in place of the Ship Class's own (tests). */
  harness?: { program: string; args: string[] };
  /** Runs a fleetctl command in another fleet (tests pass a fake). Default: runInFleet. */
  inFleet?: (fleet: string, args: string[]) => Promise<number>;
  /** The topology (tests pass a fake). Default: gatherTopology. */
  topology?: (client: HcClient) => Promise<Topology>;
  /** Installs a template's missing plugin; false never installs. Default: `claude plugin install`. */
  install?: PluginInstaller | false;
  /**
   * Names the Orchestrator's tab. Undefined means the `herdr-app` command line, when there is
   * one; null leaves the window's own name.
   */
  window?: WindowNamer | null;
  /** The hook input (tests); by default Claude Code's, read from stdin. */
  stdin?: () => Promise<string>;
}

const VALUE = new Set(["class", "model", "root", "from"]);

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof OrchestratorError)
    return { kind: e.kind, message: e.message };
  if (e instanceof LevelTemplateError)
    return { kind: e.kind, message: e.message };
  if (e instanceof MailboxError) return { kind: "chat", message: e.message };
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

/** Where the Orchestrator runs: `local`, another fleet's name, or null. */
export function orchestratorFleet(t: Topology): string | null {
  return t.fleets.find((f) => f.reachable && f.orchestrator)?.name ?? null;
}

export function describeStatus(t: Topology): string[] {
  const at = orchestratorFleet(t);
  const lines = [
    at === null
      ? "Orchestrator: not running (start it with fleetctl orchestrator start)"
      : `Orchestrator: runs in fleet ${at}`,
  ];
  for (const f of t.fleets) {
    const mate = !f.reachable
      ? `not reachable (${f.reason ?? "no answer"})`
      : f.first_mate
        ? `First Mate ${f.first_mate.name ?? f.first_mate.address}, ${f.first_mate.state}`
        : f.first_mate === null
          ? "no First Mate running"
          : "First Mate not reported (that fleet's fleetctl is older)";
    lines.push(`  fleet ${f.name}: ${mate}`);
  }
  return lines;
}

export async function runOrchestratorCommand(
  args: string[],
  o: OrchestratorCommandOptions,
): Promise<number> {
  const verb = args[0] ?? "";
  const pos: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const [key, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string?];
    if (key === "json" && inline === undefined) flags.set(key, true);
    else if (VALUE.has(key)) {
      const v = inline ?? args[++i];
      if (v === undefined) {
        o.err(`option --${key} needs a value`);
        o.err(ORCHESTRATOR_USAGE);
        return 1;
      }
      flags.set(key, v);
    } else {
      o.err(`unknown option ${a}`);
      o.err(ORCHESTRATOR_USAGE);
      return 1;
    }
  }
  const shape: Record<string, [number, string[]]> = {
    start: [0, ["class", "model", "json"]],
    stop: [0, ["json"]],
    status: [0, ["json"]],
    order: [2, ["root"]],
    report: [1, ["root"]],
    deliver: [2, ["from", "root"]],
    hook: [0, []],
  };
  const want = shape[verb];
  if (
    want === undefined ||
    pos.length !== want[0] ||
    [...flags.keys()].some((k) => !want[1].includes(k)) ||
    (verb === "deliver" && !flags.has("from"))
  ) {
    o.err(ORCHESTRATOR_USAGE);
    return 1;
  }
  const str = (k: string) => {
    const v = flags.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const json = flags.has("json");
  const fleetHome = o.fleetHome ?? getFleetHome();
  const root = str("root");
  const inFleet =
    o.inFleet ??
    ((fleet: string, a: string[]) =>
      runInFleet(fleet, a, { ...o, env: o.env ?? process.env }));
  const topo = (client: HcClient) =>
    (o.topology ?? ((c) => gatherTopology(c, { home: o.home, fleetHome })))(
      client,
    );
  const fail = (e: unknown): number => {
    const b = failure(e);
    if (json) o.err(JSON.stringify({ error: b }));
    else o.err(`fleetctl orchestrator ${verb}: ${b.kind}: ${b.message}`);
    return 1;
  };

  if (verb === "hook") {
    // Nothing on standard output: Claude Code would give it to the Orchestrator. A problem never stops its turn.
    try {
      await runAgentHook(await (o.stdin ?? readHookInput)(), {
        home: fleetHome,
        who: ORCHESTRATOR_NAME,
        err: o.err,
      });
    } catch (e) {
      o.err(`fleetctl orchestrator hook: ${failure(e).message}`);
    }
    return 0;
  }

  try {
    if (verb === "deliver") {
      const r = await deliverLocal(
        {
          to: pos[0] as string,
          from: str("from") as string,
          line: pos[1] as string,
          ...(root === undefined ? {} : { root }),
        },
        { fleetHome, home: o.home },
      );
      o.out(
        `delivered to ${r.message.to} through the ${r.spacedock} team chat (${r.message.id.slice(0, 8)})`,
      );
      return 0;
    }
    if (verb === "order") {
      const fleet = pos[0] as string;
      const line = pos[1] as string;
      if (fleet === "local") {
        const r = await deliverLocal(
          {
            to: "first-mate",
            from: ORCHESTRATOR_NAME,
            line,
            ...(root === undefined ? {} : { root }),
          },
          { fleetHome, home: o.home },
        );
        o.out(
          `ordered this fleet's First Mate through the ${r.spacedock} team chat`,
        );
        return 0;
      }
      return await inFleet(fleet, [
        "orchestrator",
        "deliver",
        "first-mate",
        line,
        "--from",
        ORCHESTRATOR_NAME,
        ...(root === undefined ? [] : ["--root", root]),
      ]);
    }
  } catch (e) {
    return fail(e);
  }

  return withClient(
    o,
    json,
    async (client) => {
      try {
        if (verb === "status") {
          const t = await topo(client);
          if (json)
            o.out(
              JSON.stringify({
                orchestrator: orchestratorFleet(t),
                fleets: t.fleets.map((f) => ({
                  name: f.name,
                  local: f.local,
                  reachable: f.reachable,
                  first_mate: f.first_mate,
                  orchestrator: f.orchestrator ?? null,
                })),
              }),
            );
          else o.out(describeStatus(t).join("\n"));
          return 0;
        }
        if (verb === "stop") {
          const r = await stopOrchestrator(client);
          forgetOrchestratorLoss(fleetHome);
          o.out(
            json
              ? JSON.stringify(r)
              : r.stopped
                ? `stopped the Orchestrator; closed ${r.closed.join(", ")}`
                : "no Orchestrator runs on this machine; nothing changed",
          );
          return 0;
        }
        if (verb === "report") {
          const t = await topo(client);
          const at = orchestratorFleet(t);
          if (at === null)
            throw new OrchestratorError(
              "not_running",
              "no reachable fleet runs the Orchestrator; nothing was sent",
            );
          // The Orchestrator hears from every First Mate, so the line names this fleet.
          const line = `First Mate of ${hereMachine({ fleetHome }).name}: ${pos[0] as string}`;
          if (at === "local") {
            const r = await deliverLocal(
              {
                to: ORCHESTRATOR_NAME,
                from: "first-mate",
                line,
                ...(root === undefined ? {} : { root }),
              },
              { fleetHome, home: o.home },
            );
            o.out(
              `reported to the Orchestrator through the ${r.spacedock} team chat`,
            );
            return 0;
          }
          return await inFleet(at, [
            "orchestrator",
            "deliver",
            ORCHESTRATOR_NAME,
            line,
            "--from",
            "first-mate",
          ]);
        }
        // start
        const t = await topo(client);
        const elsewhere = t.fleets
          .filter((f) => !f.local && f.reachable && f.orchestrator)
          .map((f) => f.name);
        // The Orchestrator's agent template (FleetCommand's own copy wins): its class and
        // model unless named here for this run, and its effort, skills and tools on the launch.
        const build = loadLevelTemplate("orchestrator", {
          repoRoot: fleetCommandRepo(fleetHome, { fleetHome }) ?? undefined,
          ...(str("class") === undefined ? {} : { class: str("class") }),
          ...(str("model") === undefined ? {} : { model: str("model") }),
          ...(o.home === undefined ? {} : { home: o.home }),
          install: o.install,
        });
        ensureOrchestratorHooks(fleetHome); // also for one that runs already
        const r = await startOrchestrator(client, {
          shipClass: findShipClass(build.className),
          model: build.model,
          build,
          folder: joinPath(
            { platform: process.platform as Platform },
            fleetHome,
            ORCHESTRATOR_NAME,
          ),
          elsewhere,
          window:
            o.window === null
              ? undefined
              : (o.window ?? herdrAppWindow({ keepGivenTabNames: true })),
          ...(o.harness === undefined ? {} : { harness: o.harness }),
        });
        o.out(
          json
            ? JSON.stringify(r)
            : r.action === "started"
              ? `started the Orchestrator as ${r.address}, with its contract loaded`
              : `the Orchestrator already runs here, at ${r.address}`,
        );
        if (!json) for (const line of levelReportLines(r.template)) o.out(line);
        for (const w of r.warnings ?? []) o.err(`fleetctl orchestrator: ${w}`);
        return 0;
      } catch (e) {
        return fail(e);
      }
    },
    `orchestrator ${verb}`,
  );
}
