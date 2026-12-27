// The one services list of the whole fleet (task P27.SS1.SH2.T1): every machine keeps a whole copy, so it can be read
// and changed on any of them, also while another is away.
//
//   <fleet home>/services.json          the list
//   <fleet home>/services/checks/*.json each machine's last check, which travels with the list
//
// Each service has a number that goes up with each change (`changed.rev`). When two copies meet, each service is taken
// from the copy with the higher number, so two machines that changed two services while apart keep both changes. Clocks
// differ between machines, so the time only breaks a tie.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import example from "../examples/services.json" with { type: "json" };
import {
  type Changed,
  EVERY,
  hasServicesFile,
  LIVE_STORE_ROW,
  MAC_SECTOR,
  type MachineNames,
  parseServices,
  RULE_LOCAL_MODELS,
  readRow,
  readServices,
  type ServiceDef,
  type ServicesFile,
  servicesPath,
} from "./mac-services.ts";
import { canon, checkPath, type LastCheck, readCheck } from "./services.ts";
import { mergeActive } from "./services-backup.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** The container definitions this release ships, for the services of an older list that has none. */
const SHIPPED = new Map(
  (example.services as unknown as ServiceDef[]).map((s) => [s.name, s]),
);

/** What a release before P27.SS1.SH2.T3 gave as the reason why a group of containers could not be moved. */
const OLD_REASONS =
  /^(the container that serves it serves other sites too|several containers that share one database|one of Guacamole's three containers|a Linux machine of the fleet, made on the Mac)/;

/** What the release knows of a service and an older list may lack. */
const KNOWN: string[] = [
  "read_from",
  "with",
  "uses",
  "fleet_user",
  "after_move",
  "agent",
  "requires",
  "start",
  "needs",
  "fixed",
];

/** One service of an older list, with what this release knows of how it is made. What the list itself says stays. */
function upgradeRow(raw: ServiceDef): ServiceDef {
  const known = SHIPPED.get(raw.name);
  if (known === undefined) return raw;
  const s = { ...raw };
  if (s.fixed && OLD_REASONS.test(s.fixed)) delete s.fixed;
  // It is read from what runs now: the one written by hand left out the settings it was started with.
  if (
    s.container &&
    known.read_from?.containers?.includes(s.container.name) === true
  )
    delete s.container;
  // Someone gave it another definition: this release's is not for that one.
  if (
    s.container ||
    s.fixed ||
    (s.start && JSON.stringify(s.start) !== JSON.stringify(known.start))
  )
    return s;
  return {
    ...s,
    ...Object.fromEntries(
      Object.entries(known).filter(([k]) => KNOWN.includes(k) && !(k in s)),
    ),
  };
}

/** An older list as this release has it: what is known of how each service is made, and the live store when asked. */
function upgradeList(f: ServicesFile, liveStore: boolean): ServicesFile {
  const services = f.services.map(upgradeRow);
  if (liveStore && !services.some((s) => s.name === LIVE_STORE_ROW.name))
    services.push(readRow(LIVE_STORE_ROW));
  return { ...f, services };
}

/** What the Mac's old list becomes: every row on the Mac, the watcher on every machine, and the fleet-wide rows. */
export function fromMacList(legacy: ServicesFile): ServicesFile {
  const services = legacy.services.map((s): ServiceDef => {
    if (s.name === "fleet-watcher")
      return { ...s, host: EVERY, may_run_on: [EVERY] };
    return {
      ...s,
      host: MAC_SECTOR,
      ...(s.name === "omlx"
        ? { may_run_on: [MAC_SECTOR], locked: RULE_LOCAL_MODELS }
        : {}),
    };
  });
  if (!services.some((s) => s.name === "plan-home"))
    services.push({
      name: "plan-home",
      what: "the plan home: the machine that holds the one plan (fleetctl plan home <sector>)",
      probe: { planHome: true },
      keeper: "the fleet setting plan_home_sector",
      host_setting: "plan_home_sector",
    });
  return { ...legacy, services };
}

/**
 * The fleet's list on this machine, an old mac-services.json too; undefined when it has none. The live store is added to
 * a list that lacks it where the store was ever used, so a fleet without one is never told that it is down.
 */
export function readList(
  fleetHome: string,
  liveStore: boolean = existsSync(join(fleetHome, "live-store")),
): ServicesFile | undefined {
  const f = readServices(fleetHome);
  if (f === undefined) return undefined;
  return upgradeList(
    hasServicesFile(fleetHome) ? f : fromMacList(f),
    liveStore,
  );
}

/** The list as its file holds it: the machine that runs a service is its `primary`. */
export function listText(f: ServicesFile): string {
  const services = f.services.map((s) => {
    const { host, primary, host_setting, name, what, ...rest } = s;
    return {
      name,
      what,
      ...(host_setting !== undefined
        ? { host_setting }
        : {
            primary: primary === null ? null : (host ?? null),
            backup: s.backup ?? null,
          }),
      ...Object.fromEntries(
        Object.entries(rest).filter(([k]) => k !== "backup"),
      ),
    };
  });
  return `${JSON.stringify({ ...(f.chat ? { chat: f.chat } : {}), ...(f.machines ? { machines: f.machines } : {}), services }, null, 2)}\n`;
}

function writeWhole(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export function writeList(fleetHome: string, f: ServicesFile): void {
  const text = listText(f);
  parseServices(text, servicesPath(fleetHome), fleetHome); // never a list that cannot be read back
  writeWhole(servicesPath(fleetHome), text);
}

// ------------------------------------------------------------ two copies

const NEVER: Changed = { rev: 0, at_ms: 0, by: "" };

/** Whether `a` is the newer of two versions of one service. */
function newer(a: ServiceDef, b: ServiceDef): boolean {
  const x = a.changed ?? NEVER;
  const y = b.changed ?? NEVER;
  if (x.rev !== y.rev) return x.rev > y.rev;
  if (x.at_ms !== y.at_ms) return x.at_ms > y.at_ms;
  if (x.by !== y.by) return x.by > y.by;
  // Two copies nobody numbered (edited by hand): every machine settles on the same one.
  return JSON.stringify(a) > JSON.stringify(b);
}

/** Two copies as one. The order is `mine`, then what only the other has. */
export function mergeLists(
  mine: ServicesFile,
  theirs: ServicesFile,
): ServicesFile {
  const other = new Map(theirs.services.map((s) => [s.name, s]));
  const services = mine.services.map((s) => {
    const t = other.get(s.name);
    other.delete(s.name);
    if (t === undefined) return s;
    const base = newer(t, s) ? t : s;
    const active = mergeActive(s.active, t.active);
    return active ? { ...base, active } : base;
  });
  const chat = mine.chat ?? theirs.chat;
  const machines = { ...theirs.machines, ...mine.machines };
  return {
    ...(chat ? { chat } : {}),
    ...(Object.keys(machines).length ? { machines } : {}),
    services: [...services, ...other.values()],
  };
}

/** `def` as changed here now: its number is one higher than the one it replaces. */
export function stamped(
  def: ServiceDef,
  by: string,
  was: Changed | undefined = def.changed,
  now: number = Date.now(),
): ServiceDef {
  return { ...def, changed: { rev: (was?.rev ?? 0) + 1, at_ms: now, by } };
}

// ------------------------------------------------------------ names

/**
 * The fleet's name of the machine an old list calls by its Sector (`macos`), when exactly one machine calls itself
 * that: two Windows machines are both `windows`, so that one stays as it is.
 */
export function fleetNameOf(
  name: string,
  machines: Record<string, MachineNames> = {},
): string {
  const all = Object.entries(machines);
  if (name === EVERY || all.some(([n]) => canon(n) === canon(name)))
    return name;
  const byHost = all.filter(([, m]) => canon(m.host) === canon(name));
  if (byHost.length === 1) return (byHost[0] as [string, MachineNames])[0];
  const bySector = all.filter(([, m]) => canon(m.sector) === canon(name));
  return bySector.length === 1
    ? (bySector[0] as [string, MachineNames])[0]
    : name;
}

/** The list with every machine under the fleet's name for it. */
export function withFleetNames(f: ServicesFile): ServicesFile {
  const n = (x: string) => fleetNameOf(x, f.machines);
  return {
    ...f,
    services: f.services.map((s) => ({
      ...s,
      ...(s.host ? { host: n(s.host) } : {}),
      ...(s.backup ? { backup: n(s.backup) } : {}),
      ...(s.active
        ? { active: { ...s.active, holder: n(s.active.holder) } }
        : {}),
      ...(s.may_run_on ? { may_run_on: s.may_run_on.map(n) } : {}),
    })),
  };
}

// ------------------------------------------------------------ what travels between two machines

export interface ListPacket {
  list: unknown;
  checks: LastCheck[];
}

function allChecks(fleetHome: string): LastCheck[] {
  let files: string[] = [];
  try {
    files = readdirSync(join(fleetHome, "services", "checks"));
  } catch {
    return [];
  }
  return files
    .filter((f) => f.endsWith(".json"))
    .map((f) => readCheck(fleetHome, f.slice(0, -5)))
    .filter((c) => c !== undefined);
}

/** This machine's copy and the checks it knows, to give to another machine; undefined when it has no list. */
export function packet(fleetHome: string): ListPacket | undefined {
  const f = readList(fleetHome);
  return f === undefined
    ? undefined
    : { list: JSON.parse(listText(f)), checks: allChecks(fleetHome) };
}

/** Take in another machine's copy. Returns whether this machine's list changed. */
export function takePacket(fleetHome: string, raw: unknown): boolean {
  const p = raw as Partial<ListPacket> | null;
  let changed = false;
  if (p?.list) {
    const theirs = parseServices(
      JSON.stringify(p.list),
      "the other machine's list",
      fleetHome,
    );
    const mine = readList(fleetHome);
    const next =
      mine === undefined ? theirs : withFleetNames(mergeLists(mine, theirs));
    if (
      mine === undefined ||
      !hasServicesFile(fleetHome) ||
      listText(next) !== listText(mine)
    ) {
      writeList(fleetHome, next);
      changed = true;
    }
  }
  for (const c of Array.isArray(p?.checks) ? p.checks : []) {
    if (typeof c?.host !== "string" || !/^[\w.-]+$/.test(c.host)) continue;
    if (!Array.isArray(c.answers) || !(Date.parse(c.at) > 0)) continue;
    const was = readCheck(fleetHome, c.host);
    if (was && Date.parse(was.at) >= Date.parse(c.at)) continue;
    writeWhole(checkPath(fleetHome, c.host), JSON.stringify(c));
  }
  return changed;
}
