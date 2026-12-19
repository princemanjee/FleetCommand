// `fleetctl events` (plan task 31): watch the core's events from the command
// line. It prints the snapshot and then each change as it happens, and
// reconnects by itself when the connection drops (src/herdr/events.ts). It only
// reads: subscribing changes nothing in the core. The core is reached the way
// `fleetctl hc status` reaches it (HC_SESSION picks the session) and is never
// started. Standard library only.
import { HcError, HcRpcError } from "./herdr/client.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import { findRepoRoot } from "./plan-store.ts";
import { type HcEventItem, subscribeEvents } from "./herdr/events.ts";
import {
  type ConnectOptions,
  connectHc,
  HcCoreNotRunningError,
  type HcStreamSession,
} from "./herdr/transport.ts";
import type { EventsSubscribeRequest } from "./herdr/types.ts";

export const EVENTS_USAGE = `Usage: fleetctl events [--terminal T] [--children-of T] [--label k=v]... [--json] [--count N] [--timeout SECONDS]
  Prints the snapshot, then each change as it happens; reconnects by itself.
  --count N     stop with exit code 0 after N changes (the snapshot is not one)
  --timeout S   stop after S seconds: exit code 0 when no --count was given,
                1 when fewer than N changes arrived
  fleetctl events --kind <kind> [--task <id>] [--repo <path>] [--json]
                prints the spacedock ledger's records of that kind (or Task) instead, then ends
  exit codes: 0 stopped as asked, 1 failed or timed out short of --count, 2 bad usage`;

export interface EventsCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** How to reach the core; tests pass a fake. Default: connectHc. */
  connect?: (opts?: ConnectOptions) => Promise<HcStreamSession>;
  connectOptions?: ConnectOptions;
  /** Aborting stops the command as `--timeout` does; the real command wires SIGINT to it. */
  signal?: AbortSignal;
  /** Heartbeat window and retry pause, for tests. */
  staleMs?: number;
  retryMs?: number;
}

interface Parsed {
  filter: EventsSubscribeRequest;
  json: boolean;
  count: number | null;
  timeout: number | null;
}

function parse(args: string[]): Parsed | string {
  const filter: EventsSubscribeRequest = {};
  let json = false;
  let count: number | null = null;
  let timeout: number | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") {
      json = true;
      continue;
    }
    if (
      ![
        "--terminal",
        "--children-of",
        "--label",
        "--count",
        "--timeout",
      ].includes(a)
    )
      return `unknown option ${a}`;
    const v = args[++i];
    if (v === undefined) return `option ${a} needs a value`;
    if (a === "--terminal") filter.terminal = v;
    else if (a === "--children-of") filter.children_of = v;
    else if (a === "--label") {
      const at = v.indexOf("=");
      if (at <= 0) return `a label is k=v, got ${v}`;
      filter.labels = { ...filter.labels, [v.slice(0, at)]: v.slice(at + 1) };
    } else {
      const n = Number(v);
      if (
        !Number.isFinite(n) ||
        n <= 0 ||
        (a === "--count" && !Number.isInteger(n))
      )
        return `${a} needs a positive ${a === "--count" ? "whole " : ""}number, got ${v}`;
      if (a === "--count") count = n;
      else timeout = n;
    }
  }
  return { filter, json, count, timeout };
}

function line(item: HcEventItem): string {
  if (item.type === "snapshot")
    return `snapshot seq=${item.seq} terminals=${item.terminals.length}${item.terminals.map((t) => ` ${t.address}`).join("")}`;
  if (item.type === "diff")
    return `diff seq=${item.seq} added=${item.added.map((t) => t.address).join(",") || "-"} changed=${item.changed.map((t) => t.address).join(",") || "-"} removed=${item.removed.join(",") || "-"}`;
  return `change seq=${item.seq} ${item.terminal} ${item.event} ${JSON.stringify(item.data)}`;
}

function failure(e: unknown): { kind: string; message: string } {
  if (e instanceof HcCoreNotRunningError)
    return { kind: "core_not_running", message: e.message };
  if (e instanceof HcRpcError)
    return { kind: e.kind ?? "rpc_error", message: e.message };
  if (e instanceof HcError) return { kind: "hc_error", message: e.message };
  return { kind: "error", message: e instanceof Error ? e.message : String(e) };
}

interface LedgerArgs {
  kind?: string;
  task?: string;
  repo?: string;
  json: boolean;
}

/** The ledger form of the command, or null when no `--kind` or `--task` is given. */
function takeLedgerArgs(args: string[]): LedgerArgs | null {
  if (!args.includes("--kind") && !args.includes("--task")) return null;
  const out: LedgerArgs = { json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") out.json = true;
    else if (a === "--kind" || a === "--task" || a === "--repo") {
      const v = args[++i];
      if (v === undefined) return { ...out, kind: "\u0000needs-value" };
      out[a.slice(2) as "kind" | "task" | "repo"] = v;
    } else return { ...out, kind: `\u0000unknown:${a}` };
  }
  return out;
}

function runLedgerEvents(a: LedgerArgs, o: EventsCommandOptions): number {
  if (a.kind?.startsWith("\u0000") === true) {
    o.err(
      a.kind === "\u0000needs-value"
        ? "an option needs a value"
        : `unknown option ${a.kind.slice(9)}`,
    );
    o.err(EVENTS_USAGE);
    return 2;
  }
  let root: string;
  try {
    root = findRepoRoot(a.repo ?? process.cwd());
  } catch (e) {
    o.err(`fleetctl events: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  for (const r of readLedger(ledgerPath(root)).records) {
    if (a.kind !== undefined && r.kind !== a.kind) continue;
    if (a.task !== undefined && r.data?.task !== a.task) continue;
    o.out(
      a.json
        ? JSON.stringify(r)
        : `${r.ts} ${r.kind} ${JSON.stringify(r.data ?? {})}`,
    );
  }
  return 0;
}

/** Run `fleetctl events`; returns the exit code. */
export async function runEventsCommand(
  args: string[],
  o: EventsCommandOptions,
): Promise<number> {
  // `--kind` and `--task` read the spacedock's ledger instead of the core's events (P20.SS2.SH1.T1):
  // `fleetctl events --kind usage.tokens --task <id>` lists that Task's per-turn token records.
  const ledgerArgs = takeLedgerArgs(args);
  if (ledgerArgs !== null) return runLedgerEvents(ledgerArgs, o);
  const parsed = parse(args);
  if (typeof parsed === "string") {
    o.err(parsed);
    o.err(EVENTS_USAGE);
    return 2;
  }
  const controller = new AbortController();
  o.signal?.addEventListener("abort", () => controller.abort(), { once: true });
  let timedOut = false;
  const timer =
    parsed.timeout === null
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, parsed.timeout * 1000);
  let changes = 0;
  const gen = subscribeEvents({
    connect: () => (o.connect ?? connectHc)(o.connectOptions),
    filter: parsed.filter,
    signal: controller.signal,
    staleMs: o.staleMs,
    retryMs: o.retryMs,
  });
  try {
    for await (const item of gen) {
      o.out(parsed.json ? JSON.stringify(item) : line(item));
      if (item.type === "change") changes += 1;
      if (parsed.count !== null && changes >= parsed.count) return 0;
    }
    // Ended by --timeout or the caller aborting.
    if (parsed.count !== null && changes < parsed.count) {
      o.err(
        `${timedOut ? "timed out" : "stopped"} after ${changes} of ${parsed.count} changes`,
      );
      return 1;
    }
    return 0;
  } catch (e) {
    const body = failure(e);
    if (parsed.json) o.err(JSON.stringify({ error: body }));
    else o.err(`${body.kind}: ${body.message}`);
    return 1;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    await gen.return(undefined);
  }
}
