// The Sector and Space Station charter, `.fleet/ops.toml` (plan task P2.SS2.SH3.T1).
//
// Every key except `schema_version` is optional, so the charter `fleetctl commission`
// writes (only `schema_version`) is valid; a missing key takes the default in
// `CHARTER_DEFAULTS`. Every error names the offending key and what was expected.
// Standard library plus the one TOML module.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import { type DirectorDef, parseDirector } from "./director-charter.ts";
import { topLevelQuick } from "./git-disk.ts";
import { isBranchName } from "./git-refs.ts";
import { parseSchedule, ScheduleError } from "./loop-schedule.ts";
import {
  isAbsolutePath,
  joinPath,
  normalizePath,
  type Platform,
} from "./paths.ts";
import {
  PROVIDER_ROUTE_RULES,
  PROVIDER_ROUTES,
  ROUTED_PROVIDERS,
  type RoutedProvider,
} from "./provider-routes.ts";
import { RUN_PLACES, runsSetting } from "./test-queue.ts";
import { parseToml, TomlSyntaxError, type TomlTable } from "./toml.ts";

export const CHARTER_SCHEMA_VERSION = 1;

/** The harnesses a Ship's agents can run on (Ship Class, plan task 44). */
export const SHIP_CLASSES = [
  "claude-code",
  "codex",
  "antigravity",
  "opencode",
  "gemini",
  "perplexity",
  "pi",
] as const;
export const SHELLS = ["pwsh", "powershell", "bash", "zsh", "sh"] as const;
/** What a rank route does when its local (oMLX) model's server does not answer. */
export const LOCAL_DOWN_POLICIES = ["fallback", "hold"] as const;
export type LocalDownPolicy = (typeof LOCAL_DOWN_POLICIES)[number];
export const MERGE_POLICIES = [
  "fast-forward",
  "squash",
  "merge-commit",
  "pull-request",
] as const;
/** The ranks that have a model route. The Fleet Admiral is the owner and has none. */
export const ROUTE_RANKS = [
  "first_mate",
  "captain",
  "commander",
  "lieutenant",
] as const;

export type ShipClass = (typeof SHIP_CLASSES)[number];
export type Shell = (typeof SHELLS)[number];
export type MergePolicy = (typeof MERGE_POLICIES)[number];
export type RouteRank = (typeof ROUTE_RANKS)[number];

/** One `[[loops]]` entry (task P19.SS1.SH1.T1): a Task the watcher runs on a schedule. */
export interface LoopDef {
  id: string;
  /** `every 5 minutes` or a five-field cron line (src/loop-schedule.ts). */
  schedule: string;
  /** The Task template: what each run is told to check. Empty for a loop that names a workflow. */
  task: string;
  /**
   * A workflow script, relative to the repository (task P21.SS4.SH1.T2): each run of the loop is a run
   * of that workflow instead of one Task. `budget_usd` is then each workflow run's budget too.
   */
  workflow?: string;
  ship_class?: ShipClass;
  model?: string;
  /** What the loop's runs may spend in a day, US dollars; absent means no limit. */
  budget_usd?: number;
}

/** One `[[repo_sync]]` entry (task P22.SS3.SH1.T2): a repo that follows its main through the lander. */
export interface RepoSyncDef {
  /** The repository's folder on this machine. */
  repo: string;
  /** The branch the sync lands on. */
  branch: string;
}

export interface Charter {
  schema_version: 1;
  /** Name of this spacedock; absent until the Fleet Admiral sets it. */
  name?: string;
  /** Name of the Sector (computer) the charter is for; absent until set. */
  sector?: string;
  ship: {
    default_class: ShipClass;
    default_shell?: Shell;
    /** A Ship with at least this many Tasks is big and gets a Captain. */
    big_task_threshold: number;
    /** The default Ship budget in US dollars; absent means no default. */
    default_budget_usd?: number;
  };
  merge: { policy: MergePolicy };
  vice_admiral: {
    /** Setting for any Planet or Space Station not listed below. */
    default: boolean;
    planets: Record<string, boolean>;
    space_stations: Record<string, boolean>;
  };
  berth: { location: string };
  /**
   * `[spacedock] base_branch`: the branch berths start from and Ship merge lands on, instead of
   * the one `origin/HEAD` names (P10.SS1.SH1.T8). Absent means the repository's default branch.
   * A Ship's own Tasks still start from and land on its `fleet/ship/...` branch.
   */
  spacedock: { base_branch?: string };
  /**
   * The repository's check command for pull request verification (absent means none), and
   * `guarded`: extra files, by repository-relative name or glob, that the merge guard refuses
   * a branch to change unless its Task names them. The list adds to the built-in guarded files
   * and never replaces them (D19); absent means none beyond the built-in set.
   * `test_runs`: the most full test runs at once on a machine (task P30.SS1.SH1.T71); the
   * machine's cores, load and free memory may allow fewer, never none.
   */
  verify: { check?: string; guarded?: string[]; test_runs?: number };
  /** Model route for each rank; a rank with no route uses the Ship Class's own. */
  routes: Partial<Record<RouteRank, string>>;
  /** `[routes] local_down`: `fallback` (the default) goes on to the next model in a route, `hold` holds the Ship. */
  local_down?: LocalDownPolicy;
  /**
   * The owner's provider routes (P8.SS1.SH1.T57): oMLX through OpenCode only, Antigravity by its
   * login, Perplexity in Chrome. Always these; `[routes]` may restate them but not change them.
   */
  provider_routes: Readonly<Record<RoutedProvider, string>>;
  /**
   * `[owner_orders] orders`: the Fleet Admiral's standing orders for the First Mate, one line
   * each, in their own words. `fleetctl hq` writes them into the First Mate's AGENTS.md.
   * Absent or empty means none.
   */
  owner_orders: string[];
  /**
   * `[land]` (task P2.SS1.SH1.T57, decision D29): `auto` lands accepted work at once (`fleetctl task
   * accept` runs the landing queue: merge, done, teardown, push, the `after` steps); `push = false`
   * keeps the default branch off origin (a fork whose origin is someone else's); `after` is the list of
   * commands run in the repository after each landing, each one line. An entry starting `sectors:` runs
   * its command here and on every other paired Sector. Absent means `auto = false`, `push = true`, none.
   * `machine` (bug B36, task P2.SS1.SH1.T62) names the one Sector that lands for this spacedock (the
   * one that can push, which `fleetctl land setup` records); any other machine never lands. Absent
   * means whichever machine accepts the work lands it, as before.
   */
  land: { auto: boolean; push: boolean; after: string[]; machine?: string };
  /** `[[loops]]`: scheduled Tasks the watcher dispatches into the standing Loops Ship (task P19.SS1.SH1.T1). */
  loops: LoopDef[];
  /** `[[repo_sync]]`: listed repos committed on a sync branch and landed through the land queue (task P22.SS3.SH1.T2). */
  repo_sync: RepoSyncDef[];
  /**
   * `[commit] trailers` (task P10.SS1.SH1.T146): `false` makes every berth's commit-msg hook refuse
   * all trailer lines (`Claude-Session:`, `Signed-off-by:`, a final `Key: value` block), not only
   * `Co-Authored-By:`, which is always refused. Absent means trailers other than co-authors pass.
   */
  commit?: { trailers: boolean };
  /**
   * `[docs] auto_publish` (task P10.SS1.SH1.T153): `true` publishes the docs update after a merge
   * that changes the manuals, without a decision; `false` (the default) asks
   * ("The manuals changed: publish the docs update?"). Absent means `false`.
   */
  docs?: { auto_publish: boolean };
  /**
   * `[director]` (task P10.SS1.SH1.T165): the caps and spawn order the Director keeps when it starts
   * ready Tasks itself (src/director-charter.ts). Absent means the Director starts nothing.
   */
  director?: DirectorDef;
}

/** Applied to every key the charter leaves out. */
export const CHARTER_DEFAULTS = {
  ship_class: "claude-code" as ShipClass,
  big_task_threshold: 3,
  merge_policy: "fast-forward" as MergePolicy,
  vice_admiral: true,
  berth_location: ".fleet/spacedock",
};

export class CharterError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.problems = problems;
  }
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PLANET_RE = /^P\d+$/;
const STATION_RE = /^P\d+\.SS\d+$/;

function describe(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "an array";
  if (typeof v === "object") return "a table";
  if (typeof v === "string") return JSON.stringify(v);
  return String(v);
}

function oneOf(values: readonly string[]): string {
  return values.map((v) => `"${v}"`).join(", ");
}

function isTable(v: unknown): v is TomlTable {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

class Checker {
  readonly problems: string[] = [];

  bad(key: string, expected: string, got?: unknown): void {
    const tail = got === undefined ? "" : `, got ${describe(got)}`;
    this.problems.push(`${key}: expected ${expected}${tail}`);
  }

  /** The table at `key`, or undefined when absent or wrong (the error is recorded). */
  table(parent: TomlTable, key: string, path: string): TomlTable | undefined {
    const v = parent[key];
    if (v === undefined) return undefined;
    if (!isTable(v)) {
      this.bad(path, "a table", v);
      return undefined;
    }
    return v;
  }

  unknownKeys(t: TomlTable, allowed: readonly string[], prefix: string): void {
    for (const k of Object.keys(t))
      if (!allowed.includes(k))
        this.problems.push(
          `${prefix}${k}: unknown key; expected one of ${allowed.join(", ")}`,
        );
  }

  str(t: TomlTable, key: string, path: string): string | undefined {
    const v = t[key];
    if (v === undefined) return undefined;
    if (typeof v !== "string" || v.trim() === "") {
      this.bad(path, "a non-empty string", v);
      return undefined;
    }
    return v;
  }

  name(t: TomlTable, key: string, path: string): string | undefined {
    const v = this.str(t, key, path);
    if (v !== undefined && !NAME_RE.test(v)) {
      this.bad(
        path,
        "letters, digits, '.', '_' and '-', starting with a letter or digit",
        v,
      );
      return undefined;
    }
    return v;
  }

  choice<T extends string>(
    t: TomlTable,
    key: string,
    path: string,
    values: readonly T[],
  ): T | undefined {
    const v = t[key];
    if (v === undefined) return undefined;
    if (typeof v !== "string" || !(values as readonly string[]).includes(v)) {
      this.bad(path, `one of ${oneOf(values)}`, v);
      return undefined;
    }
    return v as T;
  }

  bool(t: TomlTable, key: string, path: string): boolean | undefined {
    const v = t[key];
    if (v === undefined) return undefined;
    if (typeof v !== "boolean") {
      this.bad(path, "true or false", v);
      return undefined;
    }
    return v;
  }
}

/**
 * A `[verify] guarded` entry, trimmed, with `/` separators and no leading `./` segments (the
 * merge guard matches repository paths, which have none), or undefined when it is not a
 * one-line string naming a path inside the repository: no absolute path, drive or UNC path,
 * and no `..` segment.
 */
function guardedEntry(v: unknown): string | undefined {
  if (typeof v !== "string" || /[\r\n\0]/.test(v)) return undefined;
  let g = v.trim().replaceAll("\\", "/");
  while (g.startsWith("./")) g = g.slice(2);
  if (g === "" || g.startsWith("/") || /^[A-Za-z]:/.test(g)) return undefined;
  if (g.split("/").includes("..")) return undefined;
  return g;
}

/** Check parsed TOML against the schema. Returns the charter with defaults applied. */
export function validateCharter(data: TomlTable): Charter {
  const c = new Checker();
  c.unknownKeys(
    data,
    [
      "schema_version",
      "name",
      "sector",
      "ship",
      "merge",
      "vice_admiral",
      "berth",
      "spacedock",
      "routes",
      "verify",
      "owner_orders",
      "land",
      "loops",
      "repo_sync",
      "commit",
      "director",
      "docs",
    ],
    "",
  );

  if (data.schema_version === undefined)
    c.bad("schema_version", `the integer ${CHARTER_SCHEMA_VERSION}`);
  else if (data.schema_version !== CHARTER_SCHEMA_VERSION)
    c.bad(
      "schema_version",
      `the integer ${CHARTER_SCHEMA_VERSION}`,
      data.schema_version,
    );

  const name = c.name(data, "name", "name");
  const sector = c.name(data, "sector", "sector");

  // [ship]
  let shipClass = CHARTER_DEFAULTS.ship_class;
  let shell: Shell | undefined;
  let threshold = CHARTER_DEFAULTS.big_task_threshold;
  let budget: number | undefined;
  const ship = c.table(data, "ship", "ship");
  if (ship) {
    c.unknownKeys(
      ship,
      [
        "default_class",
        "default_shell",
        "big_task_threshold",
        "default_budget_usd",
      ],
      "ship.",
    );
    shipClass =
      c.choice(ship, "default_class", "ship.default_class", SHIP_CLASSES) ??
      shipClass;
    shell = c.choice(ship, "default_shell", "ship.default_shell", SHELLS);
    const t = ship.big_task_threshold;
    if (t !== undefined) {
      if (typeof t !== "number" || !Number.isInteger(t) || t < 1)
        c.bad("ship.big_task_threshold", "a whole number of at least 1", t);
      else threshold = t;
    }
    const b = ship.default_budget_usd;
    if (b !== undefined) {
      if (typeof b !== "number" || !Number.isFinite(b) || b <= 0)
        c.bad("ship.default_budget_usd", "a number of dollars above 0", b);
      else budget = b;
    }
  }

  // [merge]
  let policy = CHARTER_DEFAULTS.merge_policy;
  const merge = c.table(data, "merge", "merge");
  if (merge) {
    c.unknownKeys(merge, ["policy"], "merge.");
    policy =
      c.choice(merge, "policy", "merge.policy", MERGE_POLICIES) ?? policy;
  }

  // [vice_admiral]: one setting for each Planet and Space Station
  let viceDefault = CHARTER_DEFAULTS.vice_admiral;
  const planets: Record<string, boolean> = {};
  const stations: Record<string, boolean> = {};
  const va = c.table(data, "vice_admiral", "vice_admiral");
  if (va) {
    c.unknownKeys(
      va,
      ["default", "planets", "space_stations"],
      "vice_admiral.",
    );
    viceDefault = c.bool(va, "default", "vice_admiral.default") ?? viceDefault;
    for (const [group, re, shape, out] of [
      ["planets", PLANET_RE, "a Planet id such as P2", planets],
      [
        "space_stations",
        STATION_RE,
        "a Space Station id such as P2.SS2",
        stations,
      ],
    ] as const) {
      const tbl = c.table(va, group, `vice_admiral.${group}`);
      if (!tbl) continue;
      for (const [id, v] of Object.entries(tbl)) {
        const path = `vice_admiral.${group}.${id}`;
        if (!re.test(id)) c.bad(path, `key to be ${shape}`, id);
        else if (typeof v !== "boolean") c.bad(path, "true or false", v);
        else out[id] = v;
      }
    }
  }

  // [berth]
  let location = CHARTER_DEFAULTS.berth_location;
  const berth = c.table(data, "berth", "berth");
  if (berth) {
    c.unknownKeys(berth, ["location"], "berth.");
    const l = c.str(berth, "location", "berth.location");
    if (l !== undefined) {
      if (l.includes("\0")) c.bad("berth.location", "a folder path", l);
      else location = l;
    }
  }

  // [spacedock]
  let baseBranch: string | undefined;
  const sd = c.table(data, "spacedock", "spacedock");
  if (sd) {
    c.unknownKeys(sd, ["base_branch"], "spacedock.");
    const b = c.str(sd, "base_branch", "spacedock.base_branch");
    if (b !== undefined) {
      if (!isBranchName(b.trim()))
        c.bad(
          "spacedock.base_branch",
          'a branch name such as "main" (no spaces, no refs/ prefix)',
          b,
        );
      else baseBranch = b.trim();
    }
  }

  // [verify]
  let check: string | undefined;
  let guarded: string[] | undefined;
  let testRuns: number | undefined;
  const verify = c.table(data, "verify", "verify");
  if (verify) {
    c.unknownKeys(verify, ["check", "guarded", "test_runs"], "verify.");
    // The most full test runs at once on a machine (task P30.SS1.SH1.T71, src/test-queue.ts).
    if (verify.test_runs !== undefined) {
      testRuns =
        typeof verify.test_runs === "number"
          ? runsSetting(verify.test_runs)
          : undefined;
      if (testRuns === undefined)
        c.bad(
          "verify.test_runs",
          `a whole number from 1 to ${RUN_PLACES}`,
          verify.test_runs,
        );
    }
    const v = c.str(verify, "check", "verify.check");
    if (v !== undefined) {
      if (/[\r\n\0]/.test(v) || v.split("&&").some((x) => x.trim() === ""))
        c.bad("verify.check", "one line of commands joined by &&", v);
      else check = v.trim();
    }
    const list = verify.guarded;
    if (list !== undefined) {
      if (!Array.isArray(list))
        c.bad(
          "verify.guarded",
          "an array of repository-relative file names or globs",
          list,
        );
      else {
        const entries: string[] = [];
        list.forEach((e, i) => {
          const g = guardedEntry(e);
          if (g === undefined)
            c.bad(
              `verify.guarded[${i}]`,
              "a repository-relative file name or glob",
              e,
            );
          else entries.push(g);
        });
        guarded = entries;
      }
    }
  }

  // [routes]
  const routes: Partial<Record<RouteRank, string>> = {};
  let localDown: LocalDownPolicy | undefined;
  const rt = c.table(data, "routes", "routes");
  if (rt) {
    c.unknownKeys(
      rt,
      [...ROUTE_RANKS, ...ROUTED_PROVIDERS, "local_down"],
      "routes.",
    );
    // The owner's provider routes are fixed: a charter may restate one, never change it.
    for (const p of ROUTED_PROVIDERS) {
      const v = rt[p];
      if (v !== undefined && v !== PROVIDER_ROUTES[p])
        c.bad(
          `routes.${p}`,
          `"${PROVIDER_ROUTES[p]}" (${PROVIDER_ROUTE_RULES[p]})`,
          v,
        );
    }
    const ld = rt.local_down;
    if (ld !== undefined) {
      if (
        typeof ld === "string" &&
        (LOCAL_DOWN_POLICIES as readonly string[]).includes(ld)
      )
        localDown = ld as LocalDownPolicy;
      else c.bad("routes.local_down", oneOf(LOCAL_DOWN_POLICIES), ld);
    }
    for (const rank of ROUTE_RANKS) {
      const r = c.str(rt, rank, `routes.${rank}`);
      if (r !== undefined) routes[rank] = r.trim();
    }
  }

  // [owner_orders]: one line per standing order, in the Fleet Admiral's own words
  const ownerOrders: string[] = [];
  const oo = c.table(data, "owner_orders", "owner_orders");
  if (oo) {
    c.unknownKeys(oo, ["orders"], "owner_orders.");
    const list = oo.orders;
    if (list !== undefined) {
      if (!Array.isArray(list))
        c.bad("owner_orders.orders", "an array of strings", list);
      else
        list.forEach((v, i) => {
          if (typeof v !== "string" || v.trim() === "" || /[\r\n\0]/.test(v))
            c.bad(`owner_orders.orders[${i}]`, "one non-empty line of text", v);
          else ownerOrders.push(v.trim());
        });
    }
  }

  // [commit]: what a berth's commit-msg hook refuses (task P10.SS1.SH1.T146)
  let commitTrailers: boolean | undefined;
  const cm = c.table(data, "commit", "commit");
  if (cm) {
    c.unknownKeys(cm, ["trailers"], "commit.");
    commitTrailers = c.bool(cm, "trailers", "commit.trailers");
  }

  // [docs]: publish the docs update after a manuals merge without asking (task P10.SS1.SH1.T153)
  let docsAuto: boolean | undefined;
  const dc = c.table(data, "docs", "docs");
  if (dc) {
    c.unknownKeys(dc, ["auto_publish"], "docs.");
    docsAuto = c.bool(dc, "auto_publish", "docs.auto_publish");
  }

  // [director]: caps and spawn order for the Director's starts (task P10.SS1.SH1.T165)
  let director: DirectorDef | undefined;
  const dr = c.table(data, "director", "director");
  if (dr) director = parseDirector(dr, SHIP_CLASSES, c.problems);

  // [land]: landing accepted work automatically (task P2.SS1.SH1.T57)
  let landAuto = false;
  let landPush = true;
  const landAfter: string[] = [];
  let landMachine: string | undefined;
  const ld = c.table(data, "land", "land");
  if (ld) {
    c.unknownKeys(ld, ["auto", "push", "after", "machine"], "land.");
    if (ld.machine !== undefined) {
      if (
        typeof ld.machine !== "string" ||
        !/^[A-Za-z0-9._-]+$/.test(ld.machine) ||
        ld.machine.startsWith("-")
      )
        c.bad(
          "land.machine",
          "a Sector name (letters, digits, . _ -)",
          ld.machine,
        );
      else landMachine = ld.machine;
    }
    landAuto = c.bool(ld, "auto", "land.auto") ?? landAuto;
    landPush = c.bool(ld, "push", "land.push") ?? landPush;
    const list = ld.after;
    if (list !== undefined) {
      if (!Array.isArray(list))
        c.bad("land.after", "an array of commands, one line each", list);
      else
        list.forEach((v, i) => {
          if (typeof v !== "string" || v.trim() === "" || /[\r\n\0]/.test(v))
            c.bad(`land.after[${i}]`, "one non-empty line of command", v);
          else landAfter.push(v.trim());
        });
    }
  }

  // [[loops]]: scheduled Tasks (task P19.SS1.SH1.T1)
  const loops: LoopDef[] = [];
  if (data.loops !== undefined) {
    if (!Array.isArray(data.loops) || !data.loops.every(isTable))
      c.bad("loops", "an array of tables ([[loops]])", data.loops);
    else
      (data.loops as TomlTable[]).forEach((lt, i) => {
        const at = `loops[${i}]`;
        c.unknownKeys(
          lt,
          [
            "id",
            "schedule",
            "task",
            "workflow",
            "ship_class",
            "model",
            "budget_usd",
          ],
          `${at}.`,
        );
        const id = c.name(lt, "id", `${at}.id`);
        if (lt.id === undefined) c.bad(`${at}.id`, "a loop name");
        const schedule = c.str(lt, "schedule", `${at}.schedule`);
        if (lt.schedule === undefined)
          c.bad(`${at}.schedule`, 'a schedule such as "every 5 minutes"');
        if (schedule !== undefined)
          try {
            parseSchedule(schedule);
          } catch (e) {
            if (!(e instanceof ScheduleError)) throw e;
            c.bad(`${at}.schedule`, e.message);
          }
        const workflow = c.str(lt, "workflow", `${at}.workflow`);
        if (workflow !== undefined && workflow.trim() === "")
          c.bad(`${at}.workflow`, "the path of a workflow script", workflow);
        const task =
          c.str(lt, "task", `${at}.task`) ??
          (workflow === undefined ? undefined : "");
        if (lt.task === undefined && workflow === undefined)
          c.bad(`${at}.task`, "the Task template text (or a workflow)");
        const cls = c.choice(
          lt,
          "ship_class",
          `${at}.ship_class`,
          SHIP_CLASSES,
        );
        const model = c.str(lt, "model", `${at}.model`);
        let b: number | undefined;
        if (lt.budget_usd !== undefined) {
          if (
            typeof lt.budget_usd !== "number" ||
            !Number.isFinite(lt.budget_usd) ||
            lt.budget_usd <= 0
          )
            c.bad(
              `${at}.budget_usd`,
              "a positive number of dollars",
              lt.budget_usd,
            );
          else b = lt.budget_usd;
        }
        if (id !== undefined && loops.some((x) => x.id === id))
          c.bad(`${at}.id`, "a name no other loop has", id);
        if (id !== undefined && schedule !== undefined && task !== undefined)
          loops.push({
            id,
            schedule,
            task,
            ...(workflow === undefined ? {} : { workflow }),
            ...(cls === undefined ? {} : { ship_class: cls }),
            ...(model === undefined ? {} : { model }),
            ...(b === undefined ? {} : { budget_usd: b }),
          });
      });
  }

  // [[repo_sync]]: repos that follow main through the lander (task P22.SS3.SH1.T2)
  const repoSync: RepoSyncDef[] = [];
  if (data.repo_sync !== undefined) {
    if (!Array.isArray(data.repo_sync) || !data.repo_sync.every(isTable))
      c.bad("repo_sync", "an array of tables ([[repo_sync]])", data.repo_sync);
    else
      (data.repo_sync as TomlTable[]).forEach((rt, i) => {
        const at = `repo_sync[${i}]`;
        c.unknownKeys(rt, ["repo", "branch"], `${at}.`);
        const repo = c.str(rt, "repo", `${at}.repo`);
        if (rt.repo === undefined || repo?.trim() === "")
          c.bad(`${at}.repo`, "the folder of a repository");
        const branch = c.str(rt, "branch", `${at}.branch`);
        if (rt.branch === undefined || branch?.trim() === "")
          c.bad(`${at}.branch`, "the branch to land on, such as main");
        if (
          repo !== undefined &&
          branch !== undefined &&
          repo.trim() !== "" &&
          branch.trim() !== ""
        ) {
          if (repoSync.some((x) => x.repo === repo))
            c.bad(`${at}.repo`, "a repository listed once", repo);
          else repoSync.push({ repo, branch });
        }
      });
  }

  if (c.problems.length > 0) throw new CharterError(c.problems);

  const out: Charter = {
    schema_version: CHARTER_SCHEMA_VERSION,
    ship: { default_class: shipClass, big_task_threshold: threshold },
    merge: { policy },
    vice_admiral: { default: viceDefault, planets, space_stations: stations },
    berth: { location },
    spacedock: baseBranch === undefined ? {} : { base_branch: baseBranch },
    verify: {
      ...(check === undefined ? {} : { check }),
      ...(guarded === undefined ? {} : { guarded }),
      ...(testRuns === undefined ? {} : { test_runs: testRuns }),
    },
    routes,
    provider_routes: PROVIDER_ROUTES,
    owner_orders: ownerOrders,
    land: {
      auto: landAuto,
      push: landPush,
      after: landAfter,
      ...(landMachine === undefined ? {} : { machine: landMachine }),
    },
    loops,
    repo_sync: repoSync,
  };
  if (localDown !== undefined) out.local_down = localDown;
  if (commitTrailers !== undefined) out.commit = { trailers: commitTrailers };
  if (docsAuto !== undefined) out.docs = { auto_publish: docsAuto };
  if (director !== undefined) out.director = director;
  if (name !== undefined) out.name = name;
  if (sector !== undefined) out.sector = sector;
  if (shell !== undefined) out.ship.default_shell = shell;
  if (budget !== undefined) out.ship.default_budget_usd = budget;
  return out;
}

/** Parse and validate charter text. Throws `CharterError` listing every problem. */
export function parseCharter(text: string): Charter {
  let data: TomlTable;
  try {
    data = parseToml(text);
  } catch (e) {
    if (e instanceof TomlSyntaxError)
      throw new CharterError([`not valid TOML: ${e.message}`]);
    throw e;
  }
  return validateCharter(data);
}

export interface LoadOptions {
  platform?: Platform;
  home?: string;
}

/**
 * Resolve what the user typed to the charter file: a file is used as given; a folder is
 * resolved to its repository root, so its `.fleet/ops.toml` is used. Native path out.
 */
export function charterFile(target: string, opts: LoadOptions = {}): string {
  const p = {
    platform: opts.platform ?? (process.platform as Platform),
    home: opts.home,
  };
  const path = normalizePath(target, p);
  if (!existsSync(path) || !statSync(path).isDirectory()) return path;
  const direct = joinPath(p, path, ".fleet", "ops.toml");
  if (existsSync(direct)) return direct;
  const top =
    topLevelQuick(path) ??
    (() => {
      const r = spawnSync("git", ["rev-parse", "--show-toplevel"], {
        cwd: path,
        encoding: "utf8",
        windowsHide: true,
      });
      return r.status === 0 ? r.stdout.trim() : "";
    })();
  return top !== ""
    ? joinPath(p, normalizePath(top, p), ".fleet", "ops.toml")
    : direct;
}

/** Read, parse and validate a charter file. */
export function loadCharter(
  target: string,
  opts: LoadOptions = {},
): { file: string; charter: Charter } {
  const file = charterFile(target, opts);
  if (!existsSync(file) || !statSync(file).isFile())
    throw new CharterError([`no charter file at ${file}`]);
  return { file, charter: parseCharter(readFileSync(file, "utf8")) };
}

export interface CharterWarningOptions extends LoadOptions {
  /** Probe a path's kind on disk; defaults to `statSync`. */
  probe?: (path: string) => "dir" | "other" | "missing";
}

function fsProbe(path: string): "dir" | "other" | "missing" {
  try {
    return statSync(path).isDirectory() ? "dir" : "other";
  } catch {
    return "missing";
  }
}

/**
 * Non-fatal warnings for a valid charter, such as a `[berth] location` on a drive that
 * does not exist or beneath a file that is not a directory.
 */
export function charterWarnings(
  file: string,
  charter: Charter,
  opts: CharterWarningOptions = {},
): string[] {
  const platform = opts.platform ?? (process.platform as Platform);
  const p = { platform, home: opts.home };
  const f = platform === "win32" ? win32 : posix;
  const probe = opts.probe ?? fsProbe;
  const warnings: string[] = [];

  let loc: string;
  try {
    loc = normalizePath(charter.berth.location, p);
  } catch {
    return warnings;
  }
  const fileNorm = normalizePath(file, p);
  const fileDir = f.dirname(fileNorm);
  const baseDir =
    f.basename(fileNorm).toLowerCase() === "ops.toml" &&
    f.basename(fileDir).toLowerCase() === ".fleet"
      ? f.dirname(fileDir)
      : fileDir;
  const dir = isAbsolutePath(loc, p) ? loc : joinPath(p, baseDir, loc);

  if (platform === "win32") {
    const drive = /^(?:\\\\\?\\)?([A-Za-z]):/.exec(dir);
    if (drive !== null) {
      const letter = (drive[1] as string).toUpperCase();
      if (probe(`${letter}:\\`) !== "dir") {
        warnings.push(
          `berth.location: drive ${letter}: does not exist (${dir})`,
        );
        return warnings;
      }
    }
  }

  let cur = dir;
  for (;;) {
    const kind = probe(cur);
    if (kind === "dir") break;
    if (kind === "other") {
      warnings.push(`berth.location: ${cur} is not a directory (${dir})`);
      break;
    }
    const next = f.dirname(cur);
    if (next === cur) break;
    cur = next;
  }

  return warnings;
}

/**
 * Problems a valid charter has against its repository: a `[spacedock] base_branch` that names no
 * local branch and no `origin/` branch (P10.SS1.SH1.T8). Fatal for `fleetctl charter check`,
 * because dispatch and Ship merge would refuse. A charter file outside a git repository is not
 * checked against one.
 */
export function charterRepoProblems(file: string, charter: Charter): string[] {
  const branch = charter.spacedock.base_branch;
  if (branch === undefined) return [];
  const platform = process.platform as Platform;
  const f = platform === "win32" ? win32 : posix;
  const dir = f.dirname(file);
  const repo =
    f.basename(dir).toLowerCase() === ".fleet" ? f.dirname(dir) : dir;
  const git = (args: string[]) =>
    spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
  const inside = git(["rev-parse", "--is-inside-work-tree"]);
  if (inside.error !== undefined || inside.status !== 0) return [];
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`])
    if (git(["show-ref", "--verify", "--quiet", ref]).status === 0) return [];
  return [
    `spacedock.base_branch: unknown branch ${JSON.stringify(branch)} (no local branch and no origin/${branch} in ${repo})`,
  ];
}
