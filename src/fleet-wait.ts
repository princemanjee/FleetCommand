// `fleetctl wait` (task P8.SS1.SH1.T59): block until something a supervisor acts on changes,
// on this machine or another Sector, then print what changed and exit. Supervising two machines
// took hand-made ssh loops that missed reports; this replaces them with one command.
//
// What is watched, for every spacedock registered in a fleet home:
//   - each Commander's newest report (a `ship.report` from a `cmd-<task>` actor),
//   - each Task's state in the plan,
//   - how many berth branches (`fleet/cmd/*`) hold commits the default branch does not.
// Another Sector's snapshot is read by its own fleetctl through herdr-core's exec
// (`fleetctl wait --snapshot`), the same route `fleetctl --fleet` uses (src/fleets.ts), so the
// other fleet's files are read where they live. It reads files and runs `git branch` only; it
// changes nothing. Standard library only.

import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { defaultBase } from "./berth.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import { runGitHidden } from "./git-run.ts";
import type { HcClient } from "./herdr/client.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import { readPlan } from "./plan-store.ts";
import {
  execOnSector,
  hereMachine,
  listSectors,
  type SectorCommandOptions,
  withClient,
} from "./sector.ts";

export const WAIT_USAGE =
  "Usage: fleetctl wait [--sector all|<name>] [--timeout <seconds>] [--interval <seconds>] [--json]";

/** Seconds between looks when no --interval is given. */
export const DEFAULT_INTERVAL = 10;
/** Exit code when --timeout passes with nothing changed (the same as `fleetctl exec`'s time-out). */
export const TIMEOUT_EXIT = 124;
const BRANCH_GLOB = "fleet/cmd/*";

export interface ReportSeen {
  state: string;
  line: string;
  at: string;
}

export interface DockSnapshot {
  name: string;
  /** Each Commander's newest report, by task (the actor without `cmd-`). */
  reports: Record<string, ReportSeen>;
  /** Each Task's plan status, by id. */
  states: Record<string, string>;
  /** Berth branches holding commits the default branch lacks; null when git could not tell. */
  unmerged: number | null;
}

export interface SectorSnapshot {
  sector: string;
  docks: DockSnapshot[];
}

export interface Change {
  sector: string;
  dock: string;
  kind: "report" | "state" | "unmerged" | "dock";
  task?: string;
  from?: string | number | null;
  to?: string | number | null;
  line?: string;
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** How many `fleet/cmd/*` branches in `root` are not merged into its default branch. */
export function unmergedBranches(root: string): number | null {
  let base: string;
  try {
    base = defaultBase(root);
  } catch {
    return null;
  }
  const r = runGitHidden(root, [
    "branch",
    "--list",
    BRANCH_GLOB,
    "--no-merged",
    base,
    "--format=%(refname:short)",
  ]);
  if (r.code !== 0) return null;
  return r.out.split(/\r?\n/).filter((l) => l.trim() !== "").length;
}

/** What one spacedock shows now. */
export function snapshotDock(name: string, root: string): DockSnapshot {
  const reports: Record<string, ReportSeen> = {};
  const states: Record<string, string> = {};
  try {
    const file = ledgerPath(root);
    if (existsSync(file))
      for (const r of readLedger(file).records) {
        if (r.kind !== "ship.report") continue;
        const actor = text(r.actor);
        if (!/^cmd-/i.test(actor)) continue;
        reports[actor.slice(4)] = {
          state: text(r.data?.state),
          line: text(r.data?.line),
          at: r.ts,
        };
      }
  } catch {
    // An unreadable ledger shows no reports this round.
  }
  try {
    for (const i of readPlan(root)?.items ?? [])
      if (i.level === "task") states[i.id] = i.status;
  } catch {
    // An unreadable plan shows no states this round.
  }
  return { name, reports, states, unmerged: unmergedBranches(root) };
}

/** This machine's snapshot: every registered spacedock whose folder exists. */
export function snapshotHere(
  o: { fleetHome?: string; docks?: { name: string; path: string }[] } = {},
): SectorSnapshot {
  const docks =
    o.docks ??
    listSpacedocks(o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome })
      .filter((s) => s.exists)
      .map((s) => ({ name: s.name, path: s.path }));
  return {
    sector: hereMachine({ fleetHome: o.fleetHome }).name,
    docks: docks.map((d) => snapshotDock(d.name, d.path)),
  };
}

/** Everything that differs between two snapshots of one Sector. */
export function diffSnapshots(
  before: SectorSnapshot,
  after: SectorSnapshot,
): Change[] {
  const out: Change[] = [];
  const sector = after.sector;
  const old = new Map(before.docks.map((d) => [d.name, d]));
  for (const d of after.docks) {
    const b = old.get(d.name);
    if (b === undefined) {
      out.push({ sector, dock: d.name, kind: "dock", from: null, to: "added" });
      continue;
    }
    for (const [task, r] of Object.entries(d.reports)) {
      const was = b.reports[task];
      if (was !== undefined && was.at === r.at && was.line === r.line) continue;
      out.push({
        sector,
        dock: d.name,
        kind: "report",
        task,
        from: was?.state ?? null,
        to: r.state,
        line: r.line,
      });
    }
    for (const [task, s] of Object.entries(d.states)) {
      const was = b.states[task];
      if (was === s) continue;
      out.push({
        sector,
        dock: d.name,
        kind: "state",
        task,
        from: was ?? null,
        to: s,
      });
    }
    for (const task of Object.keys(b.states))
      if (!(task in d.states))
        out.push({
          sector,
          dock: d.name,
          kind: "state",
          task,
          from: b.states[task] ?? null,
          to: null,
        });
    if (b.unmerged !== d.unmerged && d.unmerged !== null && b.unmerged !== null)
      out.push({
        sector,
        dock: d.name,
        kind: "unmerged",
        from: b.unmerged,
        to: d.unmerged,
      });
  }
  for (const b of before.docks)
    if (!after.docks.some((d) => d.name === b.name))
      out.push({
        sector,
        dock: b.name,
        kind: "dock",
        from: "present",
        to: "gone",
      });
  return out;
}

/** One change as a line a person reads. */
export function changeLine(c: Change): string {
  const where = `${c.sector}/${c.dock}`;
  if (c.kind === "report")
    return `${where} ${c.task}: reported ${c.to}: ${c.line ?? ""}`.trimEnd();
  if (c.kind === "state")
    return c.to === null
      ? `${where} ${c.task}: removed from the plan (was ${c.from})`
      : `${where} ${c.task}: state ${c.from ?? "(new)"} -> ${c.to}`;
  if (c.kind === "unmerged")
    return `${where}: unmerged branches ${c.from} -> ${c.to}`;
  return c.to === "added"
    ? `${where}: spacedock added`
    : `${where}: spacedock gone`;
}

export interface WaitOptions extends SectorCommandOptions {
  env?: Record<string, string | undefined>;
  /** Ends the wait early (Ctrl-C); the command then exits 130. */
  signal?: AbortSignal;
  /** This machine's snapshot; tests pass their own. Default: {@link snapshotHere}. */
  here?: () => SectorSnapshot;
  /** Milliseconds between looks; tests shorten it. Overrides --interval. */
  intervalMs?: number;
}

interface WaitArgs {
  sector?: string;
  timeout?: number;
  interval: number;
  json: boolean;
  snapshot: boolean;
}

function parseWait(args: string[]): WaitArgs | string {
  const w: WaitArgs = {
    interval: DEFAULT_INTERVAL,
    json: false,
    snapshot: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const value = (name: string): string | undefined =>
      a === name ? args[++i] : a.slice(name.length + 1);
    const seconds = (name: string): number | string => {
      const n = Number(value(name));
      return Number.isFinite(n) && n > 0
        ? n
        : `${name} needs a positive number of seconds`;
    };
    if (a === "--json") w.json = true;
    else if (a === "--snapshot") w.snapshot = true;
    else if (a === "--sector" || a.startsWith("--sector=")) {
      w.sector = value("--sector");
      if (w.sector === undefined || w.sector === "")
        return "--sector needs all or a sector name";
    } else if (a === "--timeout" || a.startsWith("--timeout=")) {
      const n = seconds("--timeout");
      if (typeof n === "string") return n;
      w.timeout = n;
    } else if (a === "--interval" || a.startsWith("--interval=")) {
      const n = seconds("--interval");
      if (typeof n === "string") return n;
      w.interval = n;
    } else return `unknown option ${a}`;
  }
  return w;
}

/** Another Sector's snapshot from its own fleetctl, or why it gave none. */
export async function remoteSnapshot(
  client: HcClient,
  sector: string,
  program: string,
): Promise<SectorSnapshot | { reason: string }> {
  try {
    const r = await execOnSector(
      client,
      [await fleetctlOn(client, sector, program), "wait", "--snapshot"],
      {
        on: sector,
        timeout: 60,
        idempotent: true,
      },
    );
    if (r.timedOut) return { reason: "timed out" };
    if (r.truncated) return { reason: "its snapshot was cut short" };
    const body = Buffer.from(r.stdout).toString("utf8").trim();
    if (r.code !== 0)
      return {
        reason: `fleetctl wait --snapshot exited ${r.code ?? "abnormally"}${
          r.stderr.length > 0
            ? `: ${Buffer.from(r.stderr).toString("utf8").trim().split(/\r?\n/)[0]}`
            : ""
        }`,
      };
    const snap = JSON.parse(body) as SectorSnapshot;
    if (!Array.isArray(snap?.docks)) return { reason: "no snapshot came back" };
    // Keyed by the name this core gives the Sector, so its changes read the same here.
    return { ...snap, sector };
  } catch (e) {
    return { reason: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * `fleetctl wait [--sector all|<name>] [--timeout <s>] [--interval <s>] [--json]`. Takes a first
 * look, then looks again every interval until anything differs from the first look, prints each
 * change (one line each, or one JSON object with --json) and exits 0. With --timeout and nothing
 * changed it prints that and exits 124. `--snapshot` prints this machine's look as JSON and
 * exits: that is what another Sector's `wait` reads.
 */
export async function runWaitCommand(
  args: string[],
  o: WaitOptions,
): Promise<number> {
  const w = parseWait(args);
  if (typeof w === "string") {
    o.err(w);
    o.err(WAIT_USAGE);
    return 1;
  }
  const here = o.here ?? (() => snapshotHere({ fleetHome: o.fleetHome }));
  if (w.snapshot) {
    o.out(JSON.stringify(here()));
    return 0;
  }
  if (w.sector === undefined) return loop(w, o, here, async () => []);
  return withClient(
    o,
    w.json,
    async (client) => {
      const program = remoteProgram(o.env ?? process.env);
      const { machines } = await listSectors(client);
      let names = machines.map((m) => m.name);
      if (w.sector !== "all") {
        if (!names.includes(w.sector as string)) {
          o.err(
            `fleetctl wait: no sector named ${w.sector} (fleetctl sector ls lists them)`,
          );
          return 1;
        }
        names = [w.sector as string];
      }
      const said = new Set<string>();
      const others = async (): Promise<SectorSnapshot[]> => {
        const got = await Promise.all(
          names.map((n) => remoteSnapshot(client, n, program)),
        );
        const snaps: SectorSnapshot[] = [];
        got.forEach((g, i) => {
          const n = names[i] as string;
          if ("reason" in g) {
            if (!said.has(n))
              o.err(
                `fleetctl wait: ${n} not read (will keep trying): ${g.reason}`,
              );
            said.add(n);
          } else {
            said.delete(n);
            snaps.push(g);
          }
        });
        return snaps;
      };
      return loop(w, o, here, others);
    },
    "wait",
  );
}

async function loop(
  w: WaitArgs,
  o: WaitOptions,
  here: () => SectorSnapshot,
  others: () => Promise<SectorSnapshot[]>,
): Promise<number> {
  const look = async (): Promise<SectorSnapshot[]> => [
    here(),
    ...(await others()),
  ];
  const first = new Map<string, SectorSnapshot>();
  for (const s of await look()) first.set(s.sector, s);
  const started = Date.now();
  const step = o.intervalMs ?? w.interval * 1000;
  for (;;) {
    const left =
      w.timeout === undefined
        ? step
        : Math.min(step, w.timeout * 1000 - (Date.now() - started));
    if (left <= 0) {
      if (w.json)
        o.out(
          JSON.stringify({ changes: [], timed_out: true, seconds: w.timeout }),
        );
      else o.out(`no change in ${w.timeout} s`);
      return TIMEOUT_EXIT;
    }
    try {
      await sleep(left, undefined, { signal: o.signal });
    } catch {
      return 130;
    }
    const changes: Change[] = [];
    for (const s of await look()) {
      const before = first.get(s.sector);
      // A Sector read for the first time now (it did not answer before) starts its own baseline.
      if (before === undefined) first.set(s.sector, s);
      else changes.push(...diffSnapshots(before, s));
    }
    if (changes.length > 0) {
      if (w.json) o.out(JSON.stringify({ changes, timed_out: false }));
      else for (const c of changes) o.out(changeLine(c));
      return 0;
    }
  }
}
