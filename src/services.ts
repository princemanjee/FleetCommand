// The fleet-wide services list (task P27.SS1.SH1.T1): which machine hosts which service, each host's last
// check, and the one-shot move from the Mac-only mac-services.json (ADR 0010).
//
// `<fleet home>/services.json` has the shape of the old mac-services.json plus, per service, `host` (a Sector, or
// `every` for a per-machine service such as the watcher), `may_run_on` and `locked` (the rule that ties it). The
// plan home's host is not stored: the row names the setting (`host_setting`) and the host is whatever
// `fleetctl plan home` set, so there is no second copy. Each machine checks only the services it hosts; what
// another host answered is read from that host's last check, never probed from here.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { type FleetHomeOptions, thisSector } from "./fleet-home.ts";
import { readCharge } from "./livestore-health.ts";
import {
  type Answer,
  EVERY,
  MAC_SECTOR,
  type MachineNames,
  planHomeOf,
  type ServiceDef,
  type ServicesFile,
} from "./mac-services.ts";
import { isPlanHome } from "./plan-home.ts";
import { type ActiveSummary, activeSummary } from "./services-backup.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const canon = (s: string | undefined) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");

/** What the fleet calls a machine named by its Sector (`macos`) or host, when one machine matches it. */
function fleetLabelOf(
  name: string,
  machines: Record<string, MachineNames> | undefined,
): string {
  const all = Object.entries(machines ?? {});
  if (name === EVERY || all.some(([n]) => canon(n) === canon(name)))
    return name;
  const byHost = all.filter(([, m]) => canon(m.host) === canon(name));
  if (byHost.length === 1) return (byHost[0] as [string, MachineNames])[0];
  const bySector = all.filter(([, m]) => canon(m.sector) === canon(name));
  return bySector.length === 1
    ? (bySector[0] as [string, MachineNames])[0]
    : name;
}

/** What the fleet calls this machine, from the list's own machines; else its Sector name. */
export function hereIn(
  machines: Record<string, MachineNames> | undefined,
  o: FleetHomeOptions = {},
  host: string = hostname(),
): string {
  const hit = Object.entries(machines ?? {}).find(
    ([, m]) => canon(m.host) === canon(host),
  );
  return hit?.[0] ?? thisSector(o);
}

/** The Sector that hosts `def`, `every`, or undefined when its host setting is not set. */
export function hostOf(def: ServiceDef, fleetHome: string): string | undefined {
  if (def.host_setting === "plan_home_sector") return planHomeOf(fleetHome);
  if (def.host_setting !== undefined || def.primary === null) return undefined;
  return def.host ?? MAC_SECTOR;
}

/** Whether this machine hosts `def`: a per-machine service everywhere, any other one only on its host. */
export function hostedHere(
  def: ServiceDef,
  fleetHome: string,
  o: FleetHomeOptions = {},
  machines?: Record<string, MachineNames>,
): boolean {
  const host = hostOf(def, fleetHome);
  if (host === undefined) return false;
  if (host === EVERY) return true;
  if (def.host_setting === "plan_home_sector")
    return isPlanHome(host, {}, { ...o, fleetHome });
  const here = { ...o, fleetHome };
  return [thisSector(here), hereIn(machines, here)].some(
    (n) => canon(n) === canon(host),
  );
}

/** The services this machine hosts: the only ones its check, ensure, install and watcher touch. */
export function localServices(
  file: ServicesFile,
  fleetHome: string,
  o: FleetHomeOptions = {},
): ServicesFile {
  return {
    ...file,
    services: file.services.filter((s) =>
      hostedHere(s, fleetHome, o, file.machines),
    ),
  };
}

// ------------------------------------------------------------ each host's last check

export interface LastCheck {
  /** The Sector that ran the check. */
  host: string;
  /** ISO time of the check. */
  at: string;
  /** An answer with its own `at` was seen at that time, not at the check's. */
  answers: (Answer & { at?: string })[];
}

export function checkPath(fleetHome: string, host: string): string {
  return join(fleetHome, "services", "checks", `${canon(host)}.json`);
}

/** Record this machine's check, for `fleetctl services list` here and wherever this file is copied to. */
export function recordCheck(
  fleetHome: string,
  answers: Answer[],
  o: FleetHomeOptions = {},
  now: () => Date = () => new Date(),
  machines?: Record<string, MachineNames>,
): void {
  const host = hereIn(machines, { ...o, fleetHome });
  const f = checkPath(fleetHome, host);
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  const v: LastCheck = { host, at: now().toISOString(), answers };
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, JSON.stringify(v));
  renameSync(tmp, f);
}

/** Put one service's answer into a machine's last check; its other answers keep the time they were seen. */
export function noteAnswer(
  fleetHome: string,
  host: string,
  answer: Answer,
  now: () => Date = () => new Date(),
): void {
  const f = checkPath(fleetHome, host);
  const was = readCheck(fleetHome, host);
  const v: LastCheck = {
    host,
    at: now().toISOString(),
    answers: [
      ...(was?.answers ?? [])
        .filter((a) => a.name !== answer.name)
        .map((a) => ({ ...a, at: a.at ?? was?.at })),
      answer,
    ],
  };
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, JSON.stringify(v));
  renameSync(tmp, f);
}

export function readCheck(
  fleetHome: string,
  host: string,
): LastCheck | undefined {
  try {
    const v = JSON.parse(
      readFileSync(checkPath(fleetHome, host), "utf8"),
    ) as LastCheck;
    return Array.isArray(v.answers) ? v : undefined;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------ list

export type ServiceState = "up" | "down" | "planned" | "unknown";

export interface ServiceRow {
  name: string;
  what: string;
  /** The host Sector, `every`, or null when the host setting is not set. */
  host: string | null;
  /** The machine that stands ready to take over, or null. */
  backup: string | null;
  /** Who is in charge and why (only when a backup is configured; null otherwise). */
  active?: ActiveSummary | null;
  /** The machines it may run on; empty: any. */
  may_run_on: string[];
  /** The rule that locks it to its Sectors (a locked service is not movable). */
  locked: string | null;
  movable: boolean;
  state: ServiceState;
  /** What the host's last check saw, or why there is no state. */
  saw: string;
  /** When that check ran (ISO), or null. */
  checked_at: string | null;
  keeper: string | null;
}

/** Every service with its host, its host's last check and its keeper. Probes nothing. */
export function listRows(
  file: ServicesFile,
  fleetHome: string,
  o: FleetHomeOptions = {},
): ServiceRow[] {
  const me = hereIn(file.machines, { ...o, fleetHome });
  const cache = new Map<string, LastCheck | undefined>();
  const checkOf = (host: string) => {
    if (!cache.has(host)) cache.set(host, readCheck(fleetHome, host));
    return cache.get(host);
  };
  // What this machine's loop last saw of the live store's two machines (src/livestore-keeper.ts).
  const charge = readCharge(fleetHome);
  return file.services.map((s): ServiceRow => {
    const rawHost = hostOf(s, fleetHome) ?? null;
    const host = rawHost ? fleetLabelOf(rawHost, file.machines) : null;
    const backup = s.backup ? fleetLabelOf(s.backup, file.machines) : null;
    const nobody = s.name === "live-store" && charge?.holder === null;
    const said = backup
      ? activeSummary(
          {
            ...s,
            primary: host,
            backup,
            ...(s.active
              ? {
                  active: {
                    ...s.active,
                    holder: fleetLabelOf(s.active.holder, file.machines),
                  },
                }
              : {}),
          },
          s.name === "live-store"
            ? (charge?.notice ??
                (nobody
                  ? "this machine reaches no live store in charge"
                  : null))
            : null,
        )
      : null;
    // The list still names the last one.
    const active =
      said && nobody ? { ...said, holder: null, role: null } : said;
    const may = s.may_run_on ?? (host === EVERY ? [EVERY] : []);
    const base = {
      name: s.name,
      what: s.what,
      host,
      backup,
      ...(active ? { active } : {}),
      may_run_on: may,
      locked: s.locked ?? null,
      movable:
        s.locked === undefined &&
        s.fixed === undefined &&
        s.host_setting === undefined &&
        may.length !== 1,
      keeper: s.keeper ?? null,
    };
    if (s.planned !== undefined)
      return {
        ...base,
        state: "planned",
        saw: `planned: ${s.planned}`,
        checked_at: null,
      };
    if (host === null)
      return {
        ...base,
        state: "unknown",
        saw:
          s.host_setting === undefined
            ? "not set up on any machine yet"
            : "no host set (fleetctl plan home <sector>)",
        checked_at: null,
      };
    // A per-machine service is shown with this machine's own check.
    const from = fleetLabelOf(host === EVERY ? me : host, file.machines);
    const last =
      checkOf(from) ??
      (host === EVERY && from !== me ? checkOf(me) : undefined);
    const a = last?.answers.find((x) => x.name === s.name);
    if (!last || !a)
      return {
        ...base,
        state: "unknown",
        saw: `no check from ${from} yet`,
        checked_at: null,
      };
    return {
      ...base,
      state: a.ok ? "up" : "down",
      saw: a.saw,
      checked_at: a.at ?? last.at,
    };
  });
}

export function formatList(rows: ServiceRow[]): string[] {
  const w = (k: (r: ServiceRow) => string, min: number) =>
    Math.max(min, ...rows.map((r) => k(r).length));
  const wn = w((r) => r.name, 7);
  const wh = w((r) => r.host ?? "(unset)", 7);
  const wb = w((r) => r.backup ?? "-", 6);
  const lines = [
    `${"STATE".padEnd(9)}${"SERVICE".padEnd(wn + 2)}${"PRIMARY".padEnd(wh + 2)}${"BACKUP".padEnd(wb + 2)}KEEPER`,
  ];
  for (const r of rows) {
    const mark = r.locked !== null ? " [locked]" : "";
    const state =
      r.state === "up"
        ? "up"
        : r.state === "down"
          ? "DOWN"
          : r.state === "planned"
            ? "planned"
            : "?";
    lines.push(
      `${state.padEnd(9)}${r.name.padEnd(wn + 2)}${(r.host ?? "(unset)").padEnd(wh + 2)}${(r.backup ?? "-").padEnd(wb + 2)}${r.keeper ?? "-"}${mark}${r.state === "down" || r.state === "unknown" ? `  (${r.saw})` : ""}`,
    );
  }
  const n = (s: ServiceState) => rows.filter((r) => r.state === s).length;
  lines.push(
    `${rows.length} services: ${n("up")} up, ${n("down")} down, ${n("planned")} planned, ${n("unknown")} not checked yet`,
  );
  return lines;
}
