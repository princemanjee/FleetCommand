// `fleetctl teardown <task>`, `fleetctl recover` (plan task 46) and `fleetctl resume <task>` /
// `fleetctl recover --resume` (task P16.SS1.SH1.T3) from the command line. They reach the core
// the way `fleetctl dispatch` does (directly or through `hc connect`, session from HC_SESSION)
// and never start one. Standard library only.
import { AdapterError } from "./adapters.ts";
import { getFleetHome } from "./fleet-home.ts";
import { createHcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcSession,
} from "./herdr/transport.ts";
import { makeRouting } from "./launch-route.ts";
import { reportFiler } from "./memory-filing.ts";
import { readPlan } from "./plan-store.ts";
import {
  type ResumeDeps,
  type Resumed,
  ResumeError,
  resumeTask,
} from "./resume.ts";
import { waitingLines } from "./stuck.ts";
import { readHandoffText } from "./supervisor.ts";
import {
  rebuildTaskMap,
  type TaskRow,
  TeardownError,
  teardownTask,
} from "./teardown.ts";

export const TEARDOWN_USAGE = `Usage: fleetctl teardown <task> [--force] [--repo DIR] [--json]
       fleetctl recover [--resume] [--repo DIR] [--json]
       fleetctl resume <task> [--repo DIR] [--json]`;

export interface TeardownCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** What `resume` uses in place of the real launch, route and checks; tests pass fakes. */
  resume?: ResumeDeps;
}

const VALUE_FLAGS = new Set(["repo"]);
const SWITCHES = new Set(["json", "force", "resume"]);

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof TeardownError) return { kind: e.kind, message: e.message };
  if (e instanceof ResumeError) return { kind: e.kind, message: e.message };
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
  if (rows.length === 0) return ["nothing to recover"];
  const head = ["TASK", "STATE", "SESSION", "TERMINAL", "BERTH", "LAST REPORT"];
  const body = rows.map((r) => [
    r.task,
    r.state,
    r.session.status,
    r.terminals.length === 0
      ? "-"
      : r.terminals
          .map(
            (t) =>
              `${t.address} ${t.state}${t.agent_missing ? " (no agent, only a shell)" : t.reason === null ? "" : ` (${t.reason})`}`,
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

/** One line saying how a Task came back. */
export function resumedLine(r: Resumed): string {
  return r.how === "resume"
    ? `resumed ${r.task} into its own conversation (${r.class} session ${r.session}) as ${r.address} in ${r.berth}`
    : `started ${r.task} again as ${r.address} in ${r.berth} with a fresh conversation and handoff text; not resumed because ${r.reason}`;
}

/** Run `fleetctl teardown ...`, `fleetctl recover` or `fleetctl resume`; returns the exit code. */
export async function runTeardownCommand(
  verb: "teardown" | "recover" | "resume",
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
    positional.length !== (verb === "recover" ? 0 : 1) ||
    (verb !== "teardown" && flags.has("force")) ||
    (verb !== "recover" && flags.has("resume"))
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
    const resumeDeps: ResumeDeps = {
      home: o.home,
      routing: makeRouting({ client, home: o.home }),
      ...o.resume,
    };
    const handoff = (spacedock: string, task: string): string =>
      readHandoffText(getFleetHome({ home: o.home }), spacedock, task);
    if (verb === "resume") {
      const r = await resumeTask(
        client,
        { task: positional[0] as string, repo, handoff, by: "owner" },
        resumeDeps,
      );
      for (const w of r.warnings) o.err(`fleetctl resume: ${w}`);
      if (json) o.out(JSON.stringify(r, null, 2));
      else o.out(resumedLine(r));
      return 0;
    }
    if (verb === "recover") {
      const rows = await rebuildTaskMap(client, repo, {
        home: o.home,
        ...(o.resume?.preflight === undefined
          ? {}
          : { preflight: o.resume.preflight }),
      });
      if (!flags.has("resume")) {
        if (json) o.out(JSON.stringify(rows, null, 2));
        else {
          for (const line of mapLines(rows)) o.out(line);
          // Authorized Tasks that have not started (task P30.SS2.SH1.T18).
          for (const line of waitingLines(
            readPlan(repo, { home: o.home }),
            Date.now(),
          ))
            o.out(line);
        }
        return 0;
      }
      // `recover --resume`: every Task that stopped responding and whose session is ready comes
      // back into its own conversation; the others keep their advice and are said, not started.
      const resumed: Resumed[] = [];
      const skipped: { task: string; why: string }[] = [];
      const failed: {
        task: string;
        error: { kind: string; message: string };
      }[] = [];
      for (const row of rows) {
        if (row.state !== "stopped responding") continue;
        if (row.session.status !== "ready") {
          skipped.push({
            task: row.task,
            why: `its native session is ${row.session.status} (${row.session.detail}): ${row.next}`,
          });
          continue;
        }
        try {
          resumed.push(
            await resumeTask(
              client,
              { task: row.task, repo, handoff, resumeOnly: true, by: "owner" },
              resumeDeps,
            ),
          );
        } catch (e) {
          failed.push({ task: row.task, error: failure(e) });
        }
      }
      if (json) o.out(JSON.stringify({ resumed, skipped, failed }, null, 2));
      else {
        for (const r of resumed) {
          for (const w of r.warnings) o.err(`fleetctl recover: ${w}`);
          o.out(resumedLine(r));
        }
        for (const s of skipped) o.out(`${s.task}: not resumed: ${s.why}`);
        for (const f of failed)
          o.err(
            `fleetctl recover: ${f.task}: ${f.error.kind}: ${f.error.message}`,
          );
        if (resumed.length + skipped.length + failed.length === 0)
          o.out("nothing to resume: no Task has stopped responding");
      }
      return failed.length === 0 ? 0 : 1;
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
