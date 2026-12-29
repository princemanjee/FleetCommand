// `fleetctl agent ls | launch | close` (plan task 44): the Ship Class adapters
// (src/adapters.ts) from the command line. It reaches the core the way
// `fleetctl hc status` does (directly or through `hc connect`, session from
// HC_SESSION) and never starts one. Standard library only.

import { existsSync } from "node:fs";
import {
  AdapterError,
  type AgentRow,
  closeAgent,
  findShipClass,
  launchAgent,
  listAgents,
  SHIP_CLASSES,
  stopAgent,
} from "./adapters.ts";
import { stopRefusal } from "./agent-guard.ts";
import { stopLine, stoppedClean } from "./agent-tree.ts";
import { showAgent } from "./agent-window.ts";
import { AGENT_WORDS, agentWord } from "./agent-words.ts";
import { loadCharter } from "./charter.ts";
import { spacedockNameOf } from "./dispatch.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { asleepTasks } from "./idle-sleep.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { launchLocalAgent, routeFromFlags } from "./local-route.ts";
import type { Platform } from "./paths.ts";
import { type Plan, readPlan, type Status } from "./plan-store.ts";
import {
  LOCAL_ROUTE_HARNESS,
  providerRouteProblem,
} from "./provider-routes.ts";
import { resolveSpacedock } from "./report.ts";
import { ago, taskOfActor } from "./status.ts";

export const AGENT_USAGE = `Usage: fleetctl agent ls [--all] [--json]
       fleetctl agent asleep [--json]
       fleetctl agent launch <class> [--name N] [--cwd DIR] [--model M] [--message TEXT] [--json]
       fleetctl agent launch opencode --local [--local-server URL] [--local-model M] [--local-key SECRET (none when the server needs no key)] [--local-on SECTOR] [--local-program PATH]
       fleetctl agent close <terminal>           (end its program and all it started, remove the terminal)
       fleetctl agent stop <terminal> [--json]   (the same, but the finished terminal stays)
       fleetctl agent show <terminal> [--json]   (give a headless agent its tab in the Herdr window)
       fleetctl agent template list|show|check [slug] [--root <repo>]
       fleetctl agent template route <slug> <class:model> | --mode step-down|fixed [--root <repo>]
       fleetctl agent template from-stories <file> [--root <repo>] [--slug S] [--title T] [--save] [--force] [--json]
       fleetctl agent template new <slug> [--from <slug>] [--kit <kit> ...] [field flags of template set] [--trial <task>] [--scope project|fleet] [--dry-run] [--json]
       fleetctl agent template draft "<the job in words>" [--from <slug>] [--root <repo>] [--json]
       fleetctl agent template draft ["<the job in words>"] --from <task>,<task>,<task> [--json]
       fleetctl agent kit list|show|check [slug] [--root <repo>]
classes: ${SHIP_CLASSES.map((c) => c.name).join(", ")}`;

export interface AgentCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** The asleep Commanders `ls` adds; default read from every registered spacedock's ledger. */
  asleep?: () => ListedAgent[];
  /** The clock the REPORT column's age is read at; default now. */
  now?: () => Date;
  /** The caller's environment (`stop` reads which terminal runs it); default the process's own. */
  env?: Record<string, string | undefined>;
}

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof AdapterError) return { kind: e.kind, message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

const VALUE_FLAGS = new Set([
  "name",
  "cwd",
  "model",
  "message",
  "local-server",
  "local-model",
  "local-key",
  "local-on",
  "local-program",
]);
const SWITCHES = new Set(["json", "all", "local"]);

function parse(args: string[]): Parsed | string {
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

/** The Task's latest `ship.report` record (from a berth named `cmd-<task>`), if any. */
function latestReport(
  records: readonly LedgerRecord[],
  task: string,
): LedgerRecord | undefined {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind !== "ship.report") continue;
    if (taskOfActor(r.actor, [task]) === undefined) continue;
    return r;
  }
  return undefined;
}

/** An agent row with its task's plan status and latest report, when it has them (P20.SS3.SH1.T1). */
type ListedAgent = AgentRow & {
  task_status?: Status;
  asleep_since?: string;
  report?: { state: string; line: string; at: string; age: string };
};

/**
 * The Commanders asleep in every registered spacedock (task P16.SS2.SH1.T1): no terminal, so the core does not
 * list them; each is read from its spacedock's ledger. A spacedock that cannot be read is skipped.
 */
export function asleepRows(fleetHome?: string): ListedAgent[] {
  const rows: ListedAgent[] = [];
  for (const s of listSpacedocks(fleetHome === undefined ? {} : { fleetHome }))
    try {
      const file = ledgerPath(s.path);
      if (!existsSync(file)) continue;
      let name = s.name;
      try {
        name = spacedockNameOf(
          loadCharter(s.path).charter,
          s.path,
          process.platform as Platform,
        );
      } catch {
        // the registered name stands
      }
      for (const a of asleepTasks(readLedger(file).records))
        rows.push({
          address: "-",
          name: a.name,
          class: a.class ?? "claude-code",
          state: "asleep",
          status: null,
          turn: 0,
          cwd: a.berth ?? s.path,
          ...(a.model === null ? {} : { model: a.model }),
          task: a.task,
          spacedock: name,
          asleep_since: a.since,
        });
    } catch {
      // an unreadable ledger lists nothing
    }
  return rows;
}

/**
 * The plan status and latest reported state of each agent's task, read from the plan and
 * ledger of the repository its folder (its berth) belongs to. An agent whose folder, plan or
 * ledger cannot be read keeps its row as it is.
 */
function withTaskStatus(
  rows: AgentRow[],
  now: Date = new Date(),
): ListedAgent[] {
  const plans = new Map<string, Plan | undefined>();
  const ledgers = new Map<string, readonly LedgerRecord[]>();
  return rows.map((r) => {
    if (r.task === undefined) return r;
    try {
      const { root } = resolveSpacedock(r.cwd);
      if (!plans.has(root)) plans.set(root, readPlan(root));
      let records = ledgers.get(root);
      if (records === undefined) {
        const file = ledgerPath(root);
        records = existsSync(file) ? readLedger(file).records : [];
        ledgers.set(root, records);
      }
      const out: ListedAgent = { ...r };
      const item = plans.get(root)?.items.find((i) => i.id === r.task);
      if (item !== undefined) out.task_status = item.status;
      const report = latestReport(records, r.task);
      if (report !== undefined)
        out.report = {
          state:
            typeof report.data?.state === "string" ? report.data.state : "",
          line: typeof report.data?.line === "string" ? report.data.line : "",
          at: report.ts,
          age: ago(report.ts, now),
        };
      return out;
    } catch {
      return r;
    }
  });
}

function table(rows: ListedAgent[]): string[] {
  const head = [
    "ADDRESS",
    "NAME",
    "CLASS",
    "STATE",
    "REPORT",
    "MODEL",
    "TURN",
    "CWD",
  ];
  const body = rows.map((r) => [
    r.address,
    r.name ?? "-",
    r.class,
    // What its terminal does now, in the words every page of the window uses; the last report stands beside it
    // (task P30.SS1.SH1.T63).
    AGENT_WORDS[agentWord(r.agent_missing ? "lost" : r.state, r.task_status)],
    r.report === undefined ? "-" : `${r.report.state} ${r.report.age}`,
    r.model ?? "-",
    // The turn it is on. The core counts a turn when it ends, so an agent read 0 for the whole of its first one (ticket D2).
    String(r.turn + (r.state === "working" && !r.agent_missing ? 1 : 0)),
    r.cwd,
  ]);
  const widths = head.map((h, i) =>
    Math.max(h.length, ...body.map((b) => (b[i] as string).length)),
  );
  return [head, ...body].map((cols) =>
    cols
      .map((c, i) =>
        i === cols.length - 1 ? c : c.padEnd(widths[i] as number),
      )
      .join("  "),
  );
}

/** Run one `agent` command; returns the exit code. */
export async function runAgentCommand(
  args: string[],
  o: AgentCommandOptions,
): Promise<number> {
  const verb = args[0];
  const parsed = parse(args.slice(1));
  if (typeof parsed === "string") {
    o.err(parsed);
    o.err(AGENT_USAGE);
    return 1;
  }
  const { positional, flags } = parsed;
  const json = flags.has("json");
  // `agent asleep`: the asleep Commanders, from the ledgers only (no core needed; FleetView reads it).
  if (verb === "asleep" && positional.length === 0) {
    const rows = (o.asleep ?? asleepRows)();
    if (json) o.out(JSON.stringify(rows, null, 2));
    else if (rows.length === 0) o.out("no agents asleep");
    else
      for (const r of rows)
        o.out(
          `${r.spacedock ?? "-"}  ${r.task ?? "-"}  ${r.name ?? "-"}  asleep since ${r.asleep_since ?? "-"}`,
        );
    return 0;
  }
  const arity =
    verb === "ls"
      ? 0
      : verb === "launch" ||
          verb === "close" ||
          verb === "stop" ||
          verb === "show"
        ? 1
        : -1;
  if (arity < 0 || positional.length !== arity) {
    o.err(AGENT_USAGE);
    return 1;
  }
  let session: HcSession | undefined;
  try {
    // The owner's provider routes (P8.SS1.SH1.T57): a local (oMLX) route runs only through
    // OpenCode, so any other class with a local flag is refused before anything is read or made.
    if (verb === "launch") {
      const name = positional[0] as string;
      const broken = providerRouteProblem(
        name,
        [...flags.keys()].some((k) => k === "local" || k.startsWith("local-")),
        {
          named: `fleetctl agent launch ${name}`,
          fix: `fleetctl agent launch ${LOCAL_ROUTE_HARNESS}`,
        },
      );
      if (broken !== null) throw new AdapterError("provider_route", broken);
    }
    const cls =
      verb === "launch" ? findShipClass(positional[0] as string) : null;
    const route = verb === "launch" ? routeFromFlags(flags) : null;
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    if (verb === "ls") {
      const live = await listAgents(client, { all: flags.has("all") });
      // An asleep Commander has no terminal: it is listed from its ledger, unless a terminal for it is up again.
      const asleep = (o.asleep ?? asleepRows)().filter(
        (a) =>
          !live.some(
            (l) =>
              l.state !== "exited" &&
              l.task === a.task &&
              (l.spacedock === undefined || l.spacedock === a.spacedock),
          ),
      );
      const now = (o.now ?? (() => new Date()))();
      const rows = [
        ...withTaskStatus(live, now),
        ...withTaskStatus(asleep, now),
      ];
      if (json) o.out(JSON.stringify(rows, null, 2));
      else if (rows.length === 0) o.out("no agents");
      else for (const line of table(rows)) o.out(line);
    } else if (verb === "close") {
      // The same refusals as `stop`: never the supervisor's, the watcher's or the Orchestrator's
      // terminal, never the caller's own, and from an agent only a helper it started itself.
      // A terminal the core no longer knows is refused nothing: closing it ends nothing.
      const target = await client
        .call("terminal.get", { terminal: positional[0] as string })
        .catch(() => undefined);
      const refused =
        target === undefined
          ? null
          : await stopRefusal(
              target,
              o.env ?? process.env,
              (id) => client.call("terminal.get", { terminal: id }),
              "close",
            );
      if (refused !== null)
        throw new AdapterError("blocked", `refused: ${refused}`);
      const s = await closeAgent(client, positional[0] as string);
      // "closed" only when the look after the ending found nothing of it running.
      o.out(stopLine("closed", positional[0] as string, s));
      if (!stoppedClean(s)) return 1;
    } else if (verb === "stop") {
      // The Stop button (ticket W5): the program and all it started end; the terminal stays, finished.
      const address = positional[0] as string;
      const target = await client.call("terminal.get", { terminal: address });
      const refused = await stopRefusal(target, o.env ?? process.env, (id) =>
        client.call("terminal.get", { terminal: id }),
      );
      if (refused !== null)
        throw new AdapterError("blocked", `refused: ${refused}`);
      const s = await stopAgent(client, address, { before: target });
      const line = stopLine("stopped", address, s);
      if (json)
        o.out(
          JSON.stringify({
            address: s.terminal.address,
            state: s.terminal.state,
            checked: s.checked,
            left: s.left,
            line,
          }),
        );
      else o.out(line);
      if (!stoppedClean(s)) return 1;
    } else if (verb === "show") {
      // Task P10.SS1.SH1.T171: a headless agent gets its tab in the Herdr window only on request.
      const r = await showAgent(client, positional[0] as string);
      if (json) o.out(JSON.stringify(r, null, 2));
      else
        o.out(
          r.outcome === "already"
            ? `${r.address} is already in the Herdr window (space ${r.space})`
            : `${r.address} now shows in the Herdr window (space ${r.space}, tab ${r.tab})`,
        );
    } else if (cls) {
      const str = (k: string) =>
        typeof flags.get(k) === "string" ? (flags.get(k) as string) : undefined;
      const launchOpts = {
        cwd: str("cwd"),
        name: str("name"),
        model: str("model"),
        message: str("message"),
      };
      if (route !== null) {
        const r = await launchLocalAgent(client, cls, route, launchOpts);
        if (json)
          o.out(
            JSON.stringify(
              {
                address: r.address,
                class: r.class,
                answered: r.answered,
                route: r.route,
                tunnel: r.tunnel,
                ledger_id: r.ledgerId,
              },
              null,
              2,
            ),
          );
        else
          o.out(
            `launched ${r.class} as ${r.address} on the local model ${r.route.model}`,
          );
        return 0;
      }
      const r = await launchAgent(client, cls, launchOpts);
      if (json)
        o.out(
          JSON.stringify(
            { address: r.address, class: r.class, answered: r.answered },
            null,
            2,
          ),
        );
      else o.out(`launched ${r.class} as ${r.address}`);
    }
    return 0;
  } catch (e) {
    const body = failure(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`${body.kind}: ${body.message}`);
    return 1;
  } finally {
    session?.close();
  }
}
