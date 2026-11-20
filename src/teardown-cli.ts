// `fleetctl teardown <task>` and `fleetctl recover` (plan task 46) from the command line. They
// reach the core the way `fleetctl dispatch` does (directly or through `hc connect`, session
// from HC_SESSION) and never start one. Standard library only.
import { AdapterError } from "./adapters.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { reportFiler } from "./memory-filing.ts";
import {
  rebuildTaskMap,
  TeardownError,
  type TaskRow,
  teardownTask,
} from "./teardown.ts";

export const TEARDOWN_USAGE = `Usage: fleetctl teardown <task> [--force] [--repo DIR] [--json]
       fleetctl recover [--repo DIR] [--json]`;

export interface TeardownCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
}

const VALUE_FLAGS = new Set(["repo"]);
const SWITCHES = new Set(["json", "force"]);

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof TeardownError) return { kind: e.kind, message: e.message };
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

function mapLines(rows: TaskRow[]): string[] {
  if (rows.length === 0)
    return ["no tasks with a terminal, a berth or an open dispatch"];
  const head = ["TASK", "STATE", "TERMINAL", "BERTH", "LAST REPORT"];
  const body = rows.map((r) => [
    r.task,
    r.state,
    r.terminals.length === 0
      ? "-"
      : r.terminals
          .map(
            (t) =>
              `${t.address} ${t.state}${t.reason === null ? "" : ` (${t.reason})`}`,
          )
          .join(", "),
    r.berth === null ? "-" : `${r.berth.state} ${r.berth.path}`,
    r.report === null ? "-" : `${r.report.state}: ${r.report.line}`,
  ]);
  const widths = head.map((h, i) =>
    Math.max(h.length, ...body.map((b) => (b[i] as string).length)),
  );
  const lines = [head, ...body].map((cols) =>
    cols
      .map((c, i) =>
        i === cols.length - 1 ? c : c.padEnd(widths[i] as number),
      )
      .join("  "),
  );
  for (const r of rows) lines.push(`${r.task}: ${r.next}`);
  return lines;
}

/** Run `fleetctl teardown ...` or `fleetctl recover`; returns the exit code. */
export async function runTeardownCommand(
  verb: "teardown" | "recover",
  args: string[],
  o: TeardownCommandOptions,
): Promise<number> {
  const parsed = parse(args);
  if (typeof parsed === "string") {
    o.err(parsed);
    o.err(TEARDOWN_USAGE);
    return 1;
  }
  const { positional, flags } = parsed;
  if (
    positional.length !== (verb === "teardown" ? 1 : 0) ||
    (verb === "recover" && flags.has("force"))
  ) {
    o.err(TEARDOWN_USAGE);
    return 1;
  }
  const json = flags.has("json");
  const repo =
    typeof flags.get("repo") === "string" ? (flags.get("repo") as string) : ".";
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)(o.connectOptions);
    const client = createHcClient(session);
    await client.hello();
    if (verb === "recover") {
      const rows = await rebuildTaskMap(client, repo, { home: o.home });
      if (json) o.out(JSON.stringify(rows, null, 2));
      else for (const line of mapLines(rows)) o.out(line);
      return 0;
    }
    const r = await teardownTask(
      client,
      { task: positional[0] as string, repo, force: flags.has("force") },
      {
        home: o.home,
        fileReport: reportFiler({ home: o.home }),
      },
    );
    for (const w of r.warnings) o.err(`fleetctl teardown: ${w}`);
    if (json) o.out(JSON.stringify(r, null, 2));
    else if (r.action === "nothing")
      o.out(`nothing to tear down for ${r.task}: no terminal and no berth`);
    else {
      o.out(
        `tore down ${r.task}: closed ${r.closed.length === 0 ? "no terminal" : r.closed.join(", ")}; ${r.berth === null ? "no berth" : `removed berth ${r.berth.path}`}${r.branch === null ? "" : ` (branch ${r.branch} stays)`}; report kept in ${r.reportFile}`,
      );
      for (const line of r.overridden) o.out(`forced past: ${line}`);
    }
    return 0;
  } catch (e) {
    const body = failure(e);
    if (json) o.err(JSON.stringify({ error: body }));
    else o.err(`fleetctl ${verb}: ${body.kind}: ${body.message}`);
    return 1;
  } finally {
    session?.close();
  }
}
