// The Ship's bridge log (plan task 104): one TOML file per launched Ship at
// `.fleet/ships/sprint-<id>.toml`, mirrored into the spacedock's folder in the fleet home
// (decision D14). It records the sprint id, the integration branch, the Ship Class, the
// commanding officer (a Captain for a big Ship, a Commander for a small one), the active
// Commanders and the budget shield. This module reads, checks and writes the file and
// knows nothing of git or the plan, so the berth code can keep the active list current.
// Standard library only; every path goes through ./paths.ts.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { SHIP_CLASSES } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import { spacedockMirrorDir } from "./fleet-home.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { parseToml, stringifyToml, type TomlTable } from "./toml.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const BRIDGE_LOG_SCHEMA_VERSION = 1;
export const SHIP_BRANCH_PREFIX = "fleet/ship/sprint-";
export const SHIP_LOG_PREFIX = "sprint-";
export const OFFICER_RANKS = ["captain", "commander"] as const;
export type OfficerRank = (typeof OFFICER_RANKS)[number];
export const BUDGET_WINDOWS = ["daily", "weekly", "monthly"] as const;
export type BudgetWindow = (typeof BUDGET_WINDOWS)[number];

export interface BudgetHold {
  /** Why the Ship is held: `"budget"` for an exhausted budget shield. */
  reason: "budget";
  /** Which limit window was reached (`daily`, `weekly` or `monthly`). */
  limit: BudgetWindow;
  /** The dollar limit that was reached, when the Ship had one set. */
  limit_usd?: number;
  /** The rank whose key hit the limit, when known. */
  rank?: string;
  /** The StarFleet Command key name that hit the limit, when known. */
  key?: string;
  /** UTC time the Ship was placed on hold, ISO 8601. */
  held_at: string;
  /** UTC time the reached limit's window resets, ISO 8601. */
  resets_at: string;
  /** Terminal addresses of the Ship's agents held when the shield ran out. */
  held_agents: string[];
}

export class BridgeLogError extends Error {
  readonly problems: string[];
  constructor(message: string, problems: string[] = []) {
    super(message);
    this.problems = problems;
  }
}

export interface BridgeLog {
  schema_version: 1;
  /** The Ship's id in the plan. */
  sprint: string;
  /** The integration branch, `fleet/ship/sprint-<sprint>`. */
  branch: string;
  /** The commit the branch was made at. */
  base: string;
  ship_class: (typeof SHIP_CLASSES)[number];
  /** UTC time of the launch, ISO 8601. */
  launched_at: string;
  commanding_officer: {
    rank: OfficerRank;
    /** For a Commander in command: the Task it holds; absent when the Ship has no Task yet. */
    task?: string;
  };
  /** Tasks whose Commanders hold a berth now. */
  active_commanders: string[];
  /**
   * The budget shield in US dollars; absent means none. `daily_usd`, `weekly_usd` and
   * `monthly_usd` are the per-period limits (each defaults to `shield_usd`); `shielded_at` is when
   * they were last set on the Ship's keys in StarFleet Command (src/shield.ts).
   */
  budget?: {
    shield_usd: number;
    daily_usd?: number;
    weekly_usd?: number;
    monthly_usd?: number;
    shielded_at?: string;
  };
  /** Tasks whose branches were merged into the integration branch, in order. */
  merged_tasks?: string[];
  /** The Captain's terminal while one runs (src/captain.ts); absent when none does. */
  captain?: CaptainRecord;
  /** Present while the Ship is held for an exhausted budget shield (src/shield.ts). */
  hold?: BudgetHold;
}

export interface CaptainRecord {
  /** The Captain's terminal address. */
  terminal: string;
  /** UTC time the Captain started, ISO 8601. */
  started_at: string;
  /** The most Commanders the Captain may have active at once. */
  dispatch_limit: number;
}

export interface LogOptions {
  platform?: Platform;
  home?: string;
}

export function shipBranchOf(sprint: string): string {
  return `${SHIP_BRANCH_PREFIX}${sprint}`;
}

function p(o: LogOptions) {
  return {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };
}

/** `<repo>/.fleet/ships`. */
export function shipsDir(root: string, o: LogOptions = {}): string {
  return joinPath(p(o), normalizePath(root, p(o)), SILO_DIR, "ships");
}

/** `<repo>/.fleet/ships/sprint-<id>.toml`. */
export function bridgeLogPath(
  root: string,
  sprint: string,
  o: LogOptions = {},
): string {
  return joinPath(p(o), shipsDir(root, o), `${SHIP_LOG_PREFIX}${sprint}.toml`);
}

/** The mirror of a bridge log in the fleet home. */
export function bridgeLogMirrorPath(
  root: string,
  sprint: string,
  o: LogOptions = {},
): string {
  return joinPath(
    { platform: process.platform as Platform, home: o.home },
    spacedockMirrorDir(root, o),
    "ships",
    `${SHIP_LOG_PREFIX}${sprint}.toml`,
  );
}

// ---------------------------------------------------------------------------
// Schema check

const TOP_KEYS = [
  "schema_version",
  "sprint",
  "branch",
  "base",
  "ship_class",
  "launched_at",
  "commanding_officer",
  "active_commanders",
  "budget",
  "merged_tasks",
  "captain",
  "hold",
];

const HOLD_KEYS = [
  "reason",
  "limit",
  "limit_usd",
  "rank",
  "key",
  "held_at",
  "resets_at",
  "held_agents",
];

const BUDGET_KEYS = [
  "shield_usd",
  "daily_usd",
  "weekly_usd",
  "monthly_usd",
  "shielded_at",
];

function isTable(v: unknown): v is TomlTable {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function stringKey(t: TomlTable, k: string, at: string, out: string[]): void {
  if (typeof t[k] !== "string" || t[k] === "")
    out.push(`${at}${k}: expected a non-empty string`);
}

/** Check a parsed bridge log; one line per problem (empty when valid). */
export function validateBridgeLog(data: TomlTable): string[] {
  const out: string[] = [];
  for (const k of Object.keys(data))
    if (!TOP_KEYS.includes(k)) out.push(`${k}: unknown key`);
  if (data.schema_version !== BRIDGE_LOG_SCHEMA_VERSION)
    out.push(`schema_version: expected ${BRIDGE_LOG_SCHEMA_VERSION}`);
  for (const k of ["sprint", "branch", "base", "launched_at"])
    stringKey(data, k, "", out);
  if (
    typeof data.sprint === "string" &&
    typeof data.branch === "string" &&
    data.branch !== shipBranchOf(data.sprint)
  )
    out.push(`branch: expected ${shipBranchOf(data.sprint)}`);
  if (
    typeof data.ship_class !== "string" ||
    !(SHIP_CLASSES as readonly string[]).includes(data.ship_class)
  )
    out.push(
      `ship_class: expected one of ${SHIP_CLASSES.map((c) => `"${c}"`).join(", ")}`,
    );
  const co = data.commanding_officer;
  if (!isTable(co)) out.push("commanding_officer: expected a table");
  else {
    for (const k of Object.keys(co))
      if (k !== "rank" && k !== "task")
        out.push(`commanding_officer.${k}: unknown key`);
    if (!(OFFICER_RANKS as readonly string[]).includes(co.rank as string))
      out.push('commanding_officer.rank: expected "captain" or "commander"');
    if (
      co.task !== undefined &&
      (typeof co.task !== "string" || co.task === "")
    )
      out.push("commanding_officer.task: expected a non-empty string");
    if (co.rank === "captain" && co.task !== undefined)
      out.push("commanding_officer.task: a Captain holds no Task");
  }
  const ac = data.active_commanders;
  if (!Array.isArray(ac)) out.push("active_commanders: expected an array");
  else {
    const seen = new Set<string>();
    for (const t of ac) {
      if (typeof t !== "string" || t === "")
        out.push("active_commanders: expected task ids (strings)");
      else if (seen.has(t)) out.push(`active_commanders: duplicate ${t}`);
      else seen.add(t);
    }
  }
  if (data.merged_tasks !== undefined) {
    const m = data.merged_tasks;
    if (!Array.isArray(m) || m.some((t) => typeof t !== "string" || t === ""))
      out.push("merged_tasks: expected task ids (strings)");
  }
  if (data.budget !== undefined) {
    const b = data.budget;
    if (!isTable(b)) out.push("budget: expected a table");
    else {
      for (const k of Object.keys(b))
        if (!BUDGET_KEYS.includes(k)) out.push(`budget.${k}: unknown key`);
      for (const k of ["daily_usd", "weekly_usd", "monthly_usd"])
        if (
          b[k] !== undefined &&
          (typeof b[k] !== "number" ||
            !Number.isFinite(b[k]) ||
            (b[k] as number) <= 0)
        )
          out.push(`budget.${k}: a number of dollars above 0`);
      if (b.shielded_at !== undefined && typeof b.shielded_at !== "string")
        out.push("budget.shielded_at: expected a time string");
      if (
        typeof b.shield_usd !== "number" ||
        !Number.isFinite(b.shield_usd) ||
        b.shield_usd <= 0
      )
        out.push("budget.shield_usd: a number of dollars above 0");
    }
  }
  if (data.captain !== undefined) {
    const c = data.captain;
    if (!isTable(c)) out.push("captain: expected a table");
    else {
      for (const k of Object.keys(c))
        if (k !== "terminal" && k !== "started_at" && k !== "dispatch_limit")
          out.push(`captain.${k}: unknown key`);
      stringKey(c, "terminal", "captain.", out);
      stringKey(c, "started_at", "captain.", out);
      if (
        !Number.isInteger(c.dispatch_limit) ||
        (c.dispatch_limit as number) < 1
      )
        out.push("captain.dispatch_limit: a whole number of at least 1");
    }
  }
  if (data.hold !== undefined) {
    const h = data.hold;
    if (!isTable(h)) out.push("hold: expected a table");
    else {
      for (const k of Object.keys(h))
        if (!HOLD_KEYS.includes(k)) out.push(`hold.${k}: unknown key`);
      if (h.reason !== "budget") out.push('hold.reason: expected "budget"');
      if (
        typeof h.limit !== "string" ||
        !(BUDGET_WINDOWS as readonly string[]).includes(h.limit)
      )
        out.push(
          `hold.limit: expected one of ${BUDGET_WINDOWS.map((w) => `"${w}"`).join(", ")}`,
        );
      if (
        h.limit_usd !== undefined &&
        (typeof h.limit_usd !== "number" ||
          !Number.isFinite(h.limit_usd) ||
          h.limit_usd <= 0)
      )
        out.push("hold.limit_usd: a number of dollars above 0");
      if (h.rank !== undefined && (typeof h.rank !== "string" || h.rank === ""))
        out.push("hold.rank: expected a non-empty string");
      if (h.key !== undefined && (typeof h.key !== "string" || h.key === ""))
        out.push("hold.key: expected a non-empty string");
      stringKey(h, "held_at", "hold.", out);
      stringKey(h, "resets_at", "hold.", out);
      if (!Array.isArray(h.held_agents))
        out.push("hold.held_agents: expected an array");
      else {
        const seen = new Set<string>();
        for (const a of h.held_agents) {
          if (typeof a !== "string" || a === "")
            out.push("hold.held_agents: expected terminal addresses (strings)");
          else if (seen.has(a)) out.push(`hold.held_agents: duplicate ${a}`);
          else seen.add(a);
        }
      }
    }
  }
  return out;
}

/** Parse and check the text of a bridge log. */
export function parseBridgeLog(text: string, file = "bridge log"): BridgeLog {
  let data: TomlTable;
  try {
    data = parseToml(text);
  } catch (e) {
    throw new BridgeLogError(
      `${file} is not valid TOML: ${(e as Error).message}`,
    );
  }
  const problems = validateBridgeLog(data);
  if (problems.length > 0)
    throw new BridgeLogError(`${file} is not a valid bridge log`, problems);
  return data as unknown as BridgeLog;
}

/** The text of a bridge log, in a fixed key order. */
export function serializeBridgeLog(log: BridgeLog): string {
  const t: TomlTable = {
    schema_version: log.schema_version,
    sprint: log.sprint,
    branch: log.branch,
    base: log.base,
    ship_class: log.ship_class,
    launched_at: log.launched_at,
    active_commanders: log.active_commanders,
    commanding_officer: log.commanding_officer,
  };
  if (log.budget !== undefined) t.budget = log.budget;
  if (log.merged_tasks !== undefined) t.merged_tasks = log.merged_tasks;
  if (log.captain !== undefined) t.captain = log.captain;
  if (log.hold !== undefined) t.hold = log.hold;
  const problems = validateBridgeLog(t);
  if (problems.length > 0)
    throw new BridgeLogError(
      "refusing to write an invalid bridge log",
      problems,
    );
  return stringifyToml(t);
}

// ---------------------------------------------------------------------------
// Files

function writeAtomic(file: string, text: string): void {
  mkdirSync(joinPath({ platform: process.platform as Platform }, file, ".."), {
    recursive: true,
  });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

/** Read one Ship's log; undefined when the Ship has none. */
export function readBridgeLog(
  root: string,
  sprint: string,
  o: LogOptions = {},
): BridgeLog | undefined {
  const file = bridgeLogPath(root, sprint, o);
  return existsSync(file)
    ? parseBridgeLog(readFileSync(file, "utf8"), file)
    : undefined;
}

/** Write the log and its mirror; returns why the mirror was not written, if so. */
export function writeBridgeLog(
  root: string,
  log: BridgeLog,
  o: LogOptions = {},
): { mirrorError?: string } {
  const text = serializeBridgeLog(log);
  writeAtomic(bridgeLogPath(root, log.sprint, o), text);
  try {
    writeAtomic(bridgeLogMirrorPath(root, log.sprint, o), text);
    return {};
  } catch (e) {
    return { mirrorError: (e as Error).message };
  }
}

/** Remove the log and its mirror (used to undo a launch). */
export function removeBridgeLog(
  root: string,
  sprint: string,
  o: LogOptions = {},
): void {
  rmSync(bridgeLogPath(root, sprint, o), { force: true });
  rmSync(bridgeLogMirrorPath(root, sprint, o), { force: true });
}

/** Ids of the Ships that have a log, in order. */
export function listLoggedShips(root: string, o: LogOptions = {}): string[] {
  const dir = shipsDir(root, o);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.startsWith(SHIP_LOG_PREFIX) && f.endsWith(".toml"))
    .map((f) => f.slice(SHIP_LOG_PREFIX.length, -".toml".length))
    .sort();
}

// ---------------------------------------------------------------------------
// Updates under a small lock (berths of one Ship can be taken at the same moment)

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withShipLock<T>(
  root: string,
  sprint: string,
  o: LogOptions,
  fn: () => T,
): T {
  const lock = `${bridgeLogPath(root, sprint, o)}.lock`;
  mkdirSync(shipsDir(root, o), { recursive: true });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      refuseRealWrite(lock, "the real fleet home");
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 15_000)
          rmSync(lock, { force: true });
      } catch {
        // the holder just released it
      }
      if (Date.now() > deadline)
        throw new BridgeLogError(`timed out waiting for ${lock}`);
      sleepSync(10);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

function change(
  root: string,
  sprint: string,
  o: LogOptions,
  edit: (log: BridgeLog) => boolean,
): { found: boolean; changed: boolean; mirrorError?: string } {
  return withShipLock(root, sprint, o, () => {
    const log = readBridgeLog(root, sprint, o);
    if (log === undefined) return { found: false, changed: false };
    if (!edit(log)) return { found: true, changed: false };
    return { found: true, changed: true, ...writeBridgeLog(root, log, o) };
  });
}

/** List `task` as an active Commander of the Ship; false when the Ship has no log. */
export function addActiveCommander(
  root: string,
  sprint: string,
  task: string,
  o: LogOptions = {},
): { found: boolean; changed: boolean; mirrorError?: string } {
  return change(root, sprint, o, (log) => {
    let changed = false;
    // A small Ship launched with no Task is commanded by its first Commander.
    const co = log.commanding_officer;
    if (co.rank === "commander" && co.task === undefined) {
      co.task = task;
      changed = true;
    }
    if (!log.active_commanders.includes(task)) {
      log.active_commanders = [...log.active_commanders, task];
      changed = true;
    }
    return changed;
  });
}

/** Take `task` off every Ship's active list (its berth was returned or removed). */
export function removeActiveCommander(
  root: string,
  task: string,
  o: LogOptions = {},
): void {
  for (const sprint of listLoggedShips(root, o)) {
    try {
      change(root, sprint, o, (log) => {
        if (!log.active_commanders.includes(task)) return false;
        log.active_commanders = log.active_commanders.filter((t) => t !== task);
        return true;
      });
    } catch {
      // a log that cannot be read is reported by `ship ls`; a berth return goes on
    }
  }
}

/** List `task` among the Tasks merged into the Ship's branch; false when the Ship has no log. */
export function addMergedTask(
  root: string,
  sprint: string,
  task: string,
  o: LogOptions = {},
): { found: boolean; changed: boolean; mirrorError?: string } {
  return change(root, sprint, o, (log) => {
    const have = log.merged_tasks ?? [];
    if (have.includes(task)) return false;
    log.merged_tasks = [...have, task];
    return true;
  });
}

/** Record the running Captain in the Ship's log, or clear it; `found` is false when the Ship has no log. */
export function setCaptain(
  root: string,
  sprint: string,
  captain: CaptainRecord | undefined,
  o: LogOptions = {},
): { found: boolean; changed: boolean; mirrorError?: string } {
  return change(root, sprint, o, (log) => {
    if (captain === undefined && log.captain === undefined) return false;
    if (captain === undefined) delete log.captain;
    else log.captain = captain;
    return true;
  });
}

/**
 * Give a Ship launched small (a Commander in command) its Captain: the commanding officer becomes
 * the Captain (decision D18). `changed` is false when a Captain already commands it.
 */
export function promoteToCaptain(
  root: string,
  sprint: string,
  o: LogOptions = {},
): { found: boolean; changed: boolean; mirrorError?: string } {
  return change(root, sprint, o, (log) => {
    if (log.commanding_officer.rank === "captain") return false;
    log.commanding_officer = { rank: "captain" };
    return true;
  });
}

/**
 * Atomically read and update a Ship's bridge log under its lock. Returns `undefined` when the
 * Ship has no bridge log.
 */
export function updateBridgeLog<T>(
  root: string,
  sprint: string,
  o: LogOptions,
  fn: (log: BridgeLog) => { write: boolean; result: T },
): { found: false } | { found: true; result: T; mirrorError?: string } {
  return withShipLock(root, sprint, o, () => {
    const log = readBridgeLog(root, sprint, o);
    if (log === undefined) return { found: false };
    const { write, result } = fn(log);
    if (!write) return { found: true, result };
    return { found: true, result, ...writeBridgeLog(root, log, o) };
  });
}

/** Set or clear the Ship's budget hold in its bridge log. */
export function setBudgetHold(
  root: string,
  sprint: string,
  hold: BudgetHold | undefined,
  o: LogOptions = {},
): { found: boolean; changed: boolean; mirrorError?: string } {
  return change(root, sprint, o, (log) => {
    if (hold === undefined && log.hold === undefined) return false;
    if (hold === undefined) delete log.hold;
    else log.hold = hold;
    return true;
  });
}
