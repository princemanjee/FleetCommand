// `fleetctl agent ls | launch | close` (plan task 44): the Ship Class adapters
// (src/adapters.ts) from the command line. It reaches the core the way
// `fleetctl hc status` does (directly or through `hc connect`, session from
// HC_SESSION) and never starts one. Standard library only.
import {
  AdapterError,
  type AgentRow,
  closeAgent,
  findShipClass,
  launchAgent,
  listAgents,
  SHIP_CLASSES,
} from "./adapters.ts";
import {
  type LocalRoute,
  LocalRouteError,
  launchLocalAgent,
  readRouteSettings,
} from "./local-route.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import { type Plan, readPlan, type Status, statusWords } from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";

export const AGENT_USAGE = `Usage: fleetctl agent ls [--all] [--json]
       fleetctl agent launch <class> [--name N] [--cwd DIR] [--model M] [--message TEXT] [--json]
       fleetctl agent launch codex --local [--local-server URL] [--local-model M] [--local-key SECRET] [--local-on SECTOR] [--local-program PATH]
       fleetctl agent close <terminal>
classes: ${SHIP_CLASSES.map((c) => c.name).join(", ")}`;

export interface AgentCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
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

/** A local route from the flags over the fleet home settings; null when --local is not asked for. */
function routeFromFlags(flags: Map<string, string | true>): LocalRoute | null {
  const str = (k: string) =>
    typeof flags.get(k) === "string" ? (flags.get(k) as string) : undefined;
  const given = [...flags.keys()].some((k) => k.startsWith("local-"));
  if (!flags.has("local") && !given) return null;
  const saved = readRouteSettings() ?? {};
  const server = str("local-server") ?? saved.server;
  const keyName = str("local-key") ?? saved.keyName;
  const model = str("local-model") ?? str("model") ?? saved.model;
  if (server === undefined || model === undefined || keyName === undefined)
    throw new LocalRouteError(
      "a local route needs a server, a model and a key name: pass --local-server, --local-model and --local-key, or put server, model and key in local-route.json in the fleet home",
    );
  const on = str("local-on") ?? saved.on;
  const program = str("local-program") ?? saved.program;
  return {
    server,
    model,
    keyName,
    ...(on === undefined ? {} : { on }),
    ...(program === undefined ? {} : { program }),
  };
}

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

/** An agent row with its task's status in the plan, when the plan has the task. */
type ListedAgent = AgentRow & { task_status?: Status };

/**
 * The plan status of each agent's task, read from the plan of the repository its folder (its
 * berth) belongs to. An agent whose folder or plan cannot be read keeps its row as it is.
 */
function withTaskStatus(rows: AgentRow[]): ListedAgent[] {
  const plans = new Map<string, Plan | undefined>();
  return rows.map((r) => {
    if (r.task === undefined) return r;
    try {
      const { root } = resolveSpacedock(r.cwd);
      if (!plans.has(root)) plans.set(root, readPlan(root));
      const item = plans.get(root)?.items.find((i) => i.id === r.task);
      return item === undefined ? r : { ...r, task_status: item.status };
    } catch {
      return r;
    }
  });
}

function table(rows: ListedAgent[]): string[] {
  const head = ["ADDRESS", "NAME", "CLASS", "STATE", "TURN", "CWD"];
  const body = rows.map((r) => [
    r.address,
    r.name ?? "-",
    r.class,
    // A task the agent reported finished waits for the owner, whatever the program is doing.
    r.task_status === "review" ? statusWords(r.task_status) : r.state,
    String(r.turn),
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
  const arity =
    verb === "ls" ? 0 : verb === "launch" || verb === "close" ? 1 : -1;
  if (arity < 0 || positional.length !== arity) {
    o.err(AGENT_USAGE);
    return 1;
  }
  let session: HcSession | undefined;
  try {
    const cls =
      verb === "launch" ? findShipClass(positional[0] as string) : null;
    const route = verb === "launch" ? routeFromFlags(flags) : null;
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    if (verb === "ls") {
      const rows = withTaskStatus(
        await listAgents(client, { all: flags.has("all") }),
      );
      if (json) o.out(JSON.stringify(rows, null, 2));
      else if (rows.length === 0) o.out("no agents");
      else for (const line of table(rows)) o.out(line);
    } else if (verb === "close") {
      await closeAgent(client, positional[0] as string);
      o.out(`closed ${positional[0]}`);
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
