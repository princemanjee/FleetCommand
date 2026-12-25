// `fleetctl screen snapshot --root <path> [--name <spacedock>] [--events]` (plan tasks 152 and 157):
// everything one FleetView refresh of one spacedock needs, answered by a single fleetctl program
// instead of eight. Each part is exactly what the command named below prints with --json, or null
// when that command failed:
//   plan (plan list, falling back to task list), show (spacedock show <name>), agents (agent list),
//   ships (ship ls), berths (berth ls), holds (hold list), health (plan health),
//   reservations (fighter reservations), and with --events the last ledger records (screen events),
//   with the older mail and a time and kind for the older records of the last 31 days before them.
//   planAt is when the plan file was last written (bug B19).
// The parts are read in this one process; the output is one JSON object.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { ledgerPath, readLedger } from "./ledger.ts";
import { type ProofValue, proofValue } from "./livestore-keys.ts";
import { planGateOf } from "./plan-gate.ts";
import { planPath, readPlan } from "./plan-store.ts";
import { skillSources } from "./skills.ts";

export type Run = (
  args: string[],
  out: (line: string) => void,
  err: (line: string) => void,
) => number | Promise<number>;

/** How many ledger records a snapshot carries with --events. */
export const SNAPSHOT_EVENTS = 300;
/**
 * Before those, cut down (bug B19, `eventsForScreen`): mail records whole, and the other records of
 * this many days as a time and a kind, which is what the Dashboard's 30-day Activity chart counts.
 */
export const SNAPSHOT_OLDER_DAYS = 31;

/** The argument lists of every part, for a spacedock at `root` (a path) named `name`. */
export function snapshotParts(
  root: string,
  name: string | undefined,
  events = false,
): [string, string[]][] {
  const repo = ["--json", "--repo", root];
  const at = ["--json", "--root", root];
  return [
    ["plan", ["plan", "list", ...at]],
    ...(name
      ? [["show", ["spacedock", "show", name, "--json"]] as [string, string[]]]
      : []),
    ["agents", ["agent", "list", "--json"]],
    ["ships", ["ship", "ls", ...repo]],
    ["berths", ["berth", "ls", ...repo]],
    ["holds", ["hold", "list", ...at]],
    ["health", ["plan", "health", ...at]],
    ["reservations", ["fighter", "reservations", ...repo]],
    ...(events
      ? [
          [
            "events",
            [
              "screen",
              "events",
              "--json",
              "--root",
              root,
              "--limit",
              String(SNAPSHOT_EVENTS),
              "--older-days",
              String(SNAPSHOT_OLDER_DAYS),
            ],
          ] as [string, string[]],
        ]
      : []),
  ];
}

/** Reads one part: its JSON output, or null when it failed or printed no JSON. */
export type ReadPart = (args: string[]) => Promise<unknown>;

/** Runs `fn` over `items` with at most `n` running at once, keeping their order. */
export async function inPool<T, R>(
  items: T[],
  n: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker),
  );
  return out;
}

/** Every part of one spacedock's snapshot, read with `read` (at most `concurrency` at once). */
export async function assembleSnapshot(
  read: ReadPart,
  root: string,
  name: string | undefined,
  events = false,
  concurrency = 1,
): Promise<Record<string, unknown>> {
  const parts = snapshotParts(root, name, events);
  const values = await inPool(parts, concurrency, ([, a]) => read(a));
  const out: Record<string, unknown> = {};
  parts.forEach(([key], i) => {
    out[key] = values[i] ?? null;
  });
  if (!Array.isArray(out.plan))
    out.plan = await read(["task", "list", "--json", "--root", root]);
  // Where each skill the plan names comes from on this machine (built-in or the owner's library),
  // so FleetView can say so beside the Task's skills (task P20.SS4.SH1.T2).
  const named = new Set<string>();
  for (const it of Array.isArray(out.plan) ? (out.plan as unknown[]) : []) {
    const skills = (it as { skills?: unknown } | null)?.skills;
    if (Array.isArray(skills))
      for (const s of skills) if (typeof s === "string") named.add(s);
  }
  out.skillSources = named.size > 0 ? skillSources([...named]) : [];
  return out;
}

/** A part read in this process with fleetctl's own command table. */
export function localPart(run: Run): ReadPart {
  return async (args) => {
    const lines: string[] = [];
    try {
      const code = await run(
        args,
        (l) => lines.push(l),
        () => {},
      );
      if (code !== 0) return null;
      return JSON.parse(lines.join("\n"));
    } catch {
      return null;
    }
  };
}

export interface SnapshotArgs {
  root: string;
  name?: string;
  events: boolean;
}

/** The words after `screen snapshot`, or null when one is not understood. */
export function parseSnapshotArgs(args: string[]): SnapshotArgs | null {
  let root = ".";
  let name: string | undefined;
  let events = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const v = args[i + 1];
    if (a === "--json") continue;
    if (a === "--events") events = true;
    else if (a === "--root" && v !== undefined) {
      root = v;
      i++;
    } else if (a === "--name" && v !== undefined) {
      name = v;
      i++;
    } else return null;
  }
  return { root, name, events };
}

/**
 * When the spacedock's plan file was last written (ISO), or null with no plan (bug B19). Two machines
 * that each hold a copy of one project hold two plan files; the screens count the tasks of the copy
 * written last, so both machines count the same copy.
 */
export function planWrittenAt(root: string): string | null {
  try {
    return statSync(planPath(root)).mtime.toISOString();
  } catch {
    return null;
  }
}

/** `planGate` for a snapshot: what the project lacks of an approved spec and a breakdown; `{}` when nothing. */
export function planGateAt(root: string): ReturnType<typeof planGateOf> {
  try {
    return planGateOf(root, readPlan(root));
  } catch {
    return {}; // an unreadable plan is said by the snapshot's own plan part
  }
}

/** `proofs` for a snapshot: how each Task's proof went last, by Task id (task P29.SS2.SH1.T1). */
export function proofsAt(root: string): {
  proofs: Record<string, ProofValue>;
} {
  const proofs: Record<string, ProofValue> = {};
  try {
    for (const r of readLedger(ledgerPath(root)).records) {
      const task = (r.data as { task?: unknown } | undefined)?.task;
      const p = proofValue(r);
      if (p && typeof task === "string") proofs[task] = p;
    }
  } catch {
    // no ledger here: no proof to show
  }
  return { proofs };
}

export const SNAPSHOT_USAGE =
  "Usage: fleetctl screen snapshot --root <path> [--name <spacedock>] [--events]";

export async function runScreenSnapshot(
  args: string[],
  io: {
    run: Run;
    out: (line: string) => void;
    err: (line: string) => void;
    /** This spacedock's live agent terminals (plan task 159), read on one herdr-core connection. */
    terminals?: (root: string, name: string | undefined) => Promise<unknown>;
  },
): Promise<number> {
  const a = parseSnapshotArgs(args);
  if (!a) {
    io.err(SNAPSHOT_USAGE);
    return 1;
  }
  const out = await assembleSnapshot(
    localPart(io.run),
    resolve(a.root),
    a.name,
    a.events,
  );
  out.planAt = planWrittenAt(resolve(a.root));
  Object.assign(out, planGateAt(resolve(a.root)), proofsAt(resolve(a.root)));
  if (io.terminals) {
    try {
      out.terminals = await io.terminals(resolve(a.root), a.name);
    } catch {
      out.terminals = null;
    }
  }
  io.out(JSON.stringify(out));
  return 0;
}
