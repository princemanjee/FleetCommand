// The tactical board (plan task 109): every Planet with its Space Stations and Ships, drawn from
// three sources that this module only reads. Readiness, gate state and drift come from the Vice
// Admiral monitors (`computeHealth`); each Ship's velocity (Tasks done per day) comes from the plan
// store and the done reports in the ledger; and a Target is shown as locked while a Fighter whose
// terminal carries its `fleet.target` label reports working, and as done when the plan store says so.
// The counts the board prints are the ones `fleetctl plan health --json` carries. `fleetctl board`
// prints the board and the FleetView `Board` tab draws it from `fleetctl board --json`.
// Standard library only.
import { type AgentState, agentState } from "./adapters.ts";
import { LABEL_TARGET } from "./fighter.ts";
import type { HcClient } from "./herdr/client.ts";
import { type LedgerOptions, ledgerPath, readLedger } from "./ledger.ts";
import { type PlanItem, readPlan } from "./plan-store.ts";
import { REPORT_KIND } from "./report.ts";
import {
  computeHealth,
  type GateResult,
  type ShipDrift,
} from "./vice-admiral.ts";

export type TargetState = "done" | "locked" | "open";

export interface BoardTarget {
  id: string;
  title: string;
  /** The Task the Target belongs to. */
  task: string;
  state: TargetState;
  /** Locked Targets: the terminals of the Fighters that hold it. */
  holders: string[];
}

export interface BoardVelocity {
  /** Tasks of the Ship the plan store says are done. */
  done: number;
  total: number;
  /** Tasks of the Ship with a done report in the last `windowDays` days. */
  recent: number;
  windowDays: number;
  /** `recent` per day over the window, to two decimals. */
  perDay: number;
}

export interface BoardShip {
  id: string;
  title: string;
  status: string;
  ready: boolean;
  gate: Record<string, GateResult>;
  drift?: ShipDrift;
  velocity: BoardVelocity;
  targets: BoardTarget[];
}

export interface BoardStation {
  id: string;
  title: string;
  ready: boolean;
  ships: BoardShip[];
}

export interface BoardPlanet {
  id: string;
  title: string;
  ready: boolean;
  stations: BoardStation[];
}

export interface BoardCounts {
  planets: number;
  readyPlanets: number;
  stations: number;
  readyStations: number;
  ships: number;
  readyShips: number;
  targets: number;
  doneTargets: number;
  lockedTargets: number;
}

export interface Board {
  /** The plan's own names for the five levels, keyed by level (`epic` ... `item`). */
  labels: Record<string, string>;
  planets: BoardPlanet[];
  counts: BoardCounts;
  findings: number;
}

/** What the board needs to know of a terminal. */
export interface BoardTerminal {
  address: string;
  labels: Record<string, string>;
  state: AgentState;
}

export const VELOCITY_WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;

export interface BoardOptions extends LedgerOptions {
  /** The Herdr terminals (see {@link listBoardTerminals}); none when there is no core. */
  terminals?: readonly BoardTerminal[];
  /** The time the velocity window ends at. Default: now. */
  now?: Date;
}

/** The terminals of the core with their labels and agent state. */
export async function listBoardTerminals(
  client: Pick<HcClient, "call">,
): Promise<BoardTerminal[]> {
  const { terminals } = await client.call("terminal.list", {});
  return terminals.map((t) => ({
    address: t.address,
    labels: t.labels ?? {},
    state: agentState(t),
  }));
}

/** Done reports of Commanders (`cmd-<task>` berths) with the time they were made. */
function doneReportTimes(root: string, o: LedgerOptions): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of readLedger(ledgerPath(root, o)).records) {
    if (r.kind !== REPORT_KIND || r.data?.state !== "done") continue;
    const m = /^cmd-(.+)$/.exec(r.actor ?? "");
    const at = Date.parse(r.ts);
    if (m === null || Number.isNaN(at)) continue;
    const task = (m[1] as string).toLowerCase();
    out.set(task, Math.max(out.get(task) ?? 0, at));
  }
  return out;
}

/**
 * A decision is kept in the plan at the level of a Task, and is none. The plan pages' rule (mods/fleet-view/counts.js
 * isDecision; a test holds the two together): a Task (id ending .T7) whose question was answered is still a Task.
 */
const isDecision = (i: PlanItem) =>
  i.hold !== undefined && !(i.hold.state !== "open" && /\.T\d+$/.test(i.id));

/** Build the board for one spacedock. Reads only. */
export function buildBoard(root: string, o: BoardOptions = {}): Board {
  const plan = readPlan(root, o);
  const health = computeHealth(root, o);
  const labels: Record<string, string> = { ...(plan?.labels ?? {}) };
  const items: PlanItem[] = plan?.items ?? [];
  const now = (o.now ?? new Date()).getTime();
  const doneAt = doneReportTimes(root, o);

  // Fighters that report working, by the Target their label names.
  const holders = new Map<string, string[]>();
  for (const t of o.terminals ?? []) {
    const target = t.labels[LABEL_TARGET];
    if (target === undefined || t.state !== "working") continue;
    holders.set(target, [...(holders.get(target) ?? []), t.address]);
  }

  const healthOf = new Map(health.items.map((h) => [h.id, h]));
  const kids = (id: string, level: string) =>
    items.filter((i) => i.parent === id && i.level === level);

  const shipOf = (s: PlanItem): BoardShip => {
    const h = healthOf.get(s.id);
    const under = kids(s.id, "task");
    const tasks = under.filter((t) => !isDecision(t));
    const done = tasks.filter((t) => t.status === "done");
    const since = now - VELOCITY_WINDOW_DAYS * DAY_MS;
    const recent = done.filter((t) => {
      const at = doneAt.get(t.id.toLowerCase());
      return at !== undefined && at >= since && at <= now;
    }).length;
    // Every Target is drawn, whatever it hangs under: the plan's own count of them is the total.
    const targets: BoardTarget[] = under.flatMap((t) =>
      kids(t.id, "item").map((g) => {
        const held = holders.get(g.id) ?? [];
        const state: TargetState =
          g.status === "done" ? "done" : held.length > 0 ? "locked" : "open";
        return {
          id: g.id,
          title: g.title,
          task: t.id,
          state,
          holders: state === "locked" ? held : [],
        };
      }),
    );
    return {
      id: s.id,
      title: s.title,
      status: s.status,
      ready: h?.ready ?? false,
      gate: h?.gate ?? {},
      ...(h?.drift === undefined ? {} : { drift: h.drift }),
      velocity: {
        done: done.length,
        total: tasks.length,
        recent,
        windowDays: VELOCITY_WINDOW_DAYS,
        perDay: Math.round((recent / VELOCITY_WINDOW_DAYS) * 100) / 100,
      },
      targets,
    };
  };

  const planets: BoardPlanet[] = items
    .filter((i) => i.level === "epic")
    .map((p) => ({
      id: p.id,
      title: p.title,
      ready: healthOf.get(p.id)?.ready ?? false,
      stations: kids(p.id, "feature").map((f) => ({
        id: f.id,
        title: f.title,
        ready: healthOf.get(f.id)?.ready ?? false,
        ships: kids(f.id, "sprint").map(shipOf),
      })),
    }));

  const stations = planets.flatMap((p) => p.stations);
  const ships = stations.flatMap((s) => s.ships);
  const targets = ships.flatMap((s) => s.targets);
  const counts: BoardCounts = {
    planets: planets.length,
    readyPlanets: planets.filter((p) => p.ready).length,
    stations: stations.length,
    readyStations: stations.filter((s) => s.ready).length,
    ships: ships.length,
    readyShips: ships.filter((s) => s.ready).length,
    // Targets under a Task that hangs under a Ship are drawn; the plan's own count is the total.
    targets: health.targets.total,
    doneTargets: health.targets.done,
    lockedTargets: targets.filter((t) => t.state === "locked").length,
  };
  return { labels, planets, counts, findings: health.findings.length };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The board as plain text lines, with the plan's own level names. */
export function renderBoard(b: Board): string[] {
  const name = (k: string, fallback: string) => b.labels[k] ?? fallback;
  const planet = name("epic", "Planet");
  const station = name("feature", "Space Station");
  const ship = name("sprint", "Ship");
  const target = name("item", "Target");
  const c = b.counts;
  const out = [
    `${plural(c.readyPlanets, planet)} ready of ${c.planets} · ${plural(c.readyStations, station)} ready of ${c.stations} · ${plural(c.readyShips, ship)} ready of ${c.ships} · ${plural(c.doneTargets, target)} done of ${c.targets}, ${c.lockedTargets} locked`,
  ];
  for (const p of b.planets) {
    out.push(
      "",
      `${planet} ${p.id} ${p.title}: ${p.ready ? "ready" : "not ready"}`,
    );
    for (const s of p.stations) {
      out.push(
        `  ${station} ${s.id} ${s.title}: ${s.ready ? "ready" : "not ready"}`,
      );
      for (const sh of s.ships) {
        const gate = Object.entries(sh.gate)
          .map(([k, v]) => `${k} ${v}`)
          .join(", ");
        const v = sh.velocity;
        out.push(
          `    ${ship} ${sh.id} ${sh.title}: ${sh.ready ? "ready" : "not ready"}; gate ${gate === "" ? "no branch" : gate}; velocity ${v.perDay}/day (${v.done}/${v.total} Tasks done)`,
        );
        for (const t of sh.targets)
          out.push(
            `      ${target} ${t.id} ${t.title}: ${t.state}${t.state === "locked" ? ` (held by ${t.holders.join(", ")})` : ""}`,
          );
      }
    }
  }
  return out;
}
