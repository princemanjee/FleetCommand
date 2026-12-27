// The charter's `[director]` table (task P10.SS1.SH1.T165): the caps and the spawn order the
// Director (the supervisor pass in the watcher) keeps when it starts ready Tasks itself. The
// numbers live in the charter, never in code: without a `[director]` table nothing is started.
//
//   [director]
//   start = true                              # this spacedock's ready Tasks are started
//   classes = ["claude-code", "antigravity"]  # cloud routes, in order, for a Task naming none
//   fallback = "opencode"                     # the next route: a class run on a local model
//   fallback_model = "omniroute/qwen3-coder"  # its model
//   login_check_minutes = 15                  # how often each machine's logins are checked
//   director_wait_minutes = 30                # a Task no machine can take this long is asked about
//   prepare_wait_minutes = 10                 # a ready Task nobody prepared this long wakes its Captain
//
//   [director.caps]                           # agents at once, all machines together
//   claude-code = 15
//   antigravity = 5
//
//   [director.model_caps]                     # agents at once per model, all machines together
//   "claude-code.opus" = 5                    # "<class>.<model>"; never above that class's cap
//   "antigravity.carbon" = 1
//
//   [[director.machines]]                     # the spawn order: first listed, first filled
//   name = "mac"
//   min_cloud = 5                             # filled to these before later machines get work
//   min_local = 3
//   min_free_gb = 16                          # no max: more only while this much memory is free
//
//   [[director.machines]]
//   name = "rog"
//   core = "rog"                              # its name in herdr-core (`rog/t7`); default: name
//   max_cloud = 3
//   max_local = 1
//   local_allowed = false                     # no local agent here (default true)
//   degraded = "fan fault"                    # marked by hand: it gets nothing new
//
//   [[director.overrides]]                    # a limit changed until a time; then removed by the Director
//   target = "claude-code"                    # a class, "<class>.<model>" or "<machine>.<limit>"
//   value = "none"                            # a number, or "none" (no limit)
//   until = "2026-12-24T09:00:00Z"            # required, and still to come
//   why = "release week"                      # required
//
//   primary = "pc"                          # a [director] key: the owner's main computer; its
//                                             # agents go to the ROG (to the PC when the ROG is primary)
//
// Standard library only.
import { parseOverrideTarget } from "./director-overrides.ts";
import type { TomlTable } from "./toml.ts";

/** One machine of the spawn order. */
export interface DirectorMachineDef {
  name: string;
  /** Its name in herdr-core's machine list; default `name`. This machine matches its own Sector name too. */
  core?: string;
  /** Agents it is filled to before later machines get any (the Mac's 5 cloud and 3 local). */
  min_cloud: number;
  min_local: number;
  /** Its ceiling; absent means no max, so its free memory decides. */
  max_cloud?: number;
  max_local?: number;
  /** With no max: start more only while at least this much memory is free there. */
  min_free_gb?: number;
  /** Marked degraded by hand, with why: it gets nothing new. */
  degraded?: string;
  /** False: no local agent runs here (the ROG's local agent only if authorized). Default true. */
  local_allowed: boolean;
}

export interface DirectorOverrideDef {
  /** The target to override: a class, a "class.model", or a machine limit key. */
  target: string;
  /** The value to set it to: a number or "none" (unlimited). */
  value: number | "none";
  /** When this override expires (ISO 8601 date-time string). */
  until: string;
  /** Why this override was created. */
  why: string;
}

export interface DirectorDef {
  /** Whether this spacedock's ready Tasks are started by the Director. */
  start: boolean;
  /** Cloud routes, in order, for a Task that names no class. */
  classes: string[];
  /** Agents at once per class, all machines together. A class with no cap is never started. */
  caps: Record<string, number>;
  /** Agents at once per model, all machines together, keyed "<class>.<model>"; never above the class cap. */
  model_caps: Record<string, number>;
  /** The owner's main computer: it gets nothing new; its agents go to the ROG (to the PC when it is the ROG). */
  primary?: string;
  /** The route used when every cloud route is signed out or full: a class run on a local model. */
  fallback?: { class: string; model: string };
  /** Minutes between real login checks of each machine; default 15. */
  login_check_minutes: number;
  /**
   * Minutes a ready Task may wait for a machine before the Director asks the Orchestrator about it
   * (task P28.SS1.SH1.T2); default 30. 0 asks on the first pass that cannot place it.
   */
  director_wait_minutes: number;
  /**
   * Minutes a ready Task may stand unprepared before its Captain is woken, once (task P28.SS4.SH1.T1); default 10.
   */
  prepare_wait_minutes: number;
  /** Timed overrides for caps or limits. */
  overrides?: DirectorOverrideDef[];
  machines: DirectorMachineDef[];
}

/** `director_wait_minutes` when the charter names none. */
export const DEFAULT_DIRECTOR_WAIT_MINUTES = 30;
/** `prepare_wait_minutes` when the charter names none. */
export const DEFAULT_PREPARE_WAIT_MINUTES = 10;

export const DIRECTOR_KEYS = [
  "start",
  "classes",
  "caps",
  "model_caps",
  "primary",
  "fallback",
  "fallback_model",
  "login_check_minutes",
  "director_wait_minutes",
  "prepare_wait_minutes",
  "overrides",
  "machines",
] as const;
const MACHINE_KEYS = [
  "name",
  "core",
  "min_cloud",
  "min_local",
  "max_cloud",
  "max_local",
  "min_free_gb",
  "degraded",
  "local_allowed",
];
const OVERRIDE_KEYS = ["target", "value", "until", "why"];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const isTable = (v: unknown): v is TomlTable =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0;

/**
 * Check a `[director]` table. Problems are pushed onto `problems` (charter style, `director.<key>: ...`);
 * returns the definition when there were none.
 */
export function parseDirector(
  t: TomlTable,
  classNames: readonly string[],
  problems: string[],
  /** The time an override's `until` must be after; default now. */
  now: number = Date.now(),
): DirectorDef | undefined {
  const before = problems.length;
  const bad = (key: string, expected: string, got?: unknown) =>
    problems.push(
      `director.${key}: expected ${expected}${got === undefined ? "" : `, got ${JSON.stringify(got)}`}`,
    );
  for (const k of Object.keys(t))
    if (!(DIRECTOR_KEYS as readonly string[]).includes(k))
      problems.push(
        `director.${k}: unknown key; expected one of ${DIRECTOR_KEYS.join(", ")}`,
      );
  const isClass = (v: unknown): v is string =>
    typeof v === "string" && classNames.includes(v);

  let start = false;
  if (t.start !== undefined) {
    if (typeof t.start !== "boolean") bad("start", "true or false", t.start);
    else start = t.start;
  }

  const classes: string[] = [];
  if (t.classes !== undefined) {
    if (!Array.isArray(t.classes) || !t.classes.every(isClass))
      bad(
        "classes",
        `a list of Ship Classes (${classNames.join(", ")})`,
        t.classes,
      );
    else classes.push(...(t.classes as string[]));
  }

  const caps: Record<string, number> = {};
  if (t.caps === undefined) bad("caps", "a table of agents at once per class");
  else if (!isTable(t.caps)) bad("caps", "a table", t.caps);
  else
    for (const [k, v] of Object.entries(t.caps)) {
      if (!classNames.includes(k))
        bad(`caps.${k}`, `a Ship Class (${classNames.join(", ")})`);
      else if (!count(v)) bad(`caps.${k}`, "a whole number, 0 or more", v);
      else caps[k] = v;
    }
  for (const c of classes)
    if (isTable(t.caps) && caps[c] === undefined && !(c in t.caps))
      bad(`caps.${c}`, `a cap for ${c}, which classes lists`);

  const modelCaps: Record<string, number> = {};
  if (t.model_caps !== undefined) {
    if (!isTable(t.model_caps)) bad("model_caps", "a table", t.model_caps);
    else
      for (const [k, v] of Object.entries(t.model_caps)) {
        const dot = k.indexOf(".");
        const cls = dot > 0 ? k.slice(0, dot) : "";
        const model = dot > 0 ? k.slice(dot + 1) : "";
        if (!classNames.includes(cls) || model === "") {
          bad(
            `model_caps."${k}"`,
            `a key "<class>.<model>" with a Ship Class (${classNames.join(", ")})`,
          );
          continue;
        }
        if (!count(v)) {
          bad(`model_caps."${k}"`, "a whole number, 0 or more", v);
          continue;
        }
        const classCap = caps[cls];
        if (classCap !== undefined && v > classCap) {
          bad(
            `model_caps."${k}"`,
            `at most the ${cls} cap in director.caps (${classCap})`,
            v,
          );
          continue;
        }
        modelCaps[k] = v;
      }
  }

  let primary: string | undefined;
  if (t.primary !== undefined) {
    if (typeof t.primary !== "string" || !NAME_RE.test(t.primary))
      bad("primary", "the name of a machine in director.machines", t.primary);
    else primary = t.primary;
  }

  let fallback: DirectorDef["fallback"];
  if (t.fallback !== undefined || t.fallback_model !== undefined) {
    if (!isClass(t.fallback))
      bad("fallback", `a Ship Class (${classNames.join(", ")})`, t.fallback);
    else if (
      typeof t.fallback_model !== "string" ||
      t.fallback_model.trim() === ""
    )
      bad(
        "fallback_model",
        "the local model the fallback class runs",
        t.fallback_model,
      );
    else fallback = { class: t.fallback, model: t.fallback_model };
  }

  let loginMinutes = 15;
  if (t.login_check_minutes !== undefined) {
    if (!count(t.login_check_minutes) || t.login_check_minutes === 0)
      bad(
        "login_check_minutes",
        "a whole number of minutes, 1 or more",
        t.login_check_minutes,
      );
    else loginMinutes = t.login_check_minutes;
  }

  const minutes = (
    key: "director_wait_minutes" | "prepare_wait_minutes",
    unset: number,
  ): number => {
    const v = t[key];
    if (v === undefined) return unset;
    if (count(v)) return v;
    bad(key, "a whole number of minutes, 0 or more", v);
    return unset;
  };
  const waitMinutes = minutes(
    "director_wait_minutes",
    DEFAULT_DIRECTOR_WAIT_MINUTES,
  );
  const prepareMinutes = minutes(
    "prepare_wait_minutes",
    DEFAULT_PREPARE_WAIT_MINUTES,
  );

  const machines: DirectorMachineDef[] = [];
  if (t.machines === undefined)
    bad(
      "machines",
      "the spawn order ([[director.machines]], first filled first)",
    );
  else if (!Array.isArray(t.machines) || !t.machines.every(isTable))
    bad("machines", "an array of tables ([[director.machines]])", t.machines);
  else
    (t.machines as TomlTable[]).forEach((m, i) => {
      const at = `machines[${i}]`;
      for (const k of Object.keys(m))
        if (!MACHINE_KEYS.includes(k))
          problems.push(
            `director.${at}.${k}: unknown key; expected one of ${MACHINE_KEYS.join(", ")}`,
          );
      const name = m.name;
      if (typeof name !== "string" || !NAME_RE.test(name)) {
        bad(`${at}.name`, "the machine's name", name);
        return;
      }
      if (machines.some((x) => x.name === name)) {
        bad(`${at}.name`, "a machine listed once", name);
        return;
      }
      const def: DirectorMachineDef = {
        name,
        min_cloud: 0,
        min_local: 0,
        local_allowed: true,
      };
      if (m.local_allowed !== undefined) {
        if (typeof m.local_allowed !== "boolean")
          bad(`${at}.local_allowed`, "true or false", m.local_allowed);
        else def.local_allowed = m.local_allowed;
      }
      if (m.core !== undefined) {
        if (typeof m.core !== "string" || !NAME_RE.test(m.core))
          bad(`${at}.core`, "the machine's name in herdr-core", m.core);
        else def.core = m.core;
      }
      for (const k of [
        "min_cloud",
        "min_local",
        "max_cloud",
        "max_local",
      ] as const) {
        const v = m[k];
        if (v === undefined) continue;
        if (!count(v)) bad(`${at}.${k}`, "a whole number, 0 or more", v);
        else def[k] = v;
      }
      if (def.max_cloud !== undefined && def.max_cloud < def.min_cloud)
        bad(
          `${at}.max_cloud`,
          `at least min_cloud (${def.min_cloud})`,
          def.max_cloud,
        );
      if (def.max_local !== undefined && def.max_local < def.min_local)
        bad(
          `${at}.max_local`,
          `at least min_local (${def.min_local})`,
          def.max_local,
        );
      if (m.min_free_gb !== undefined) {
        if (typeof m.min_free_gb !== "number" || !(m.min_free_gb >= 0))
          bad(`${at}.min_free_gb`, "gigabytes, 0 or more", m.min_free_gb);
        else def.min_free_gb = m.min_free_gb;
      }
      if (m.degraded !== undefined) {
        if (typeof m.degraded !== "string" || m.degraded.trim() === "")
          bad(`${at}.degraded`, "why the machine is degraded", m.degraded);
        else def.degraded = m.degraded.trim();
      }
      machines.push(def);
    });

  if (
    primary !== undefined &&
    t.machines !== undefined &&
    !machines.some((x) => x.name.toLowerCase() === primary?.toLowerCase())
  )
    bad("primary", "the name of a machine in director.machines", primary);

  // [[director.overrides]] (task P27.SS2.SH1.T2): each needs a target, a value, a time still to come and a why.
  const overrides: DirectorOverrideDef[] = [];
  if (t.overrides !== undefined) {
    if (!Array.isArray(t.overrides) || !t.overrides.every(isTable))
      bad(
        "overrides",
        "an array of tables ([[director.overrides]])",
        t.overrides,
      );
    else
      (t.overrides as TomlTable[]).forEach((o, i) => {
        const at = `overrides[${i}]`;
        for (const k of Object.keys(o))
          if (!OVERRIDE_KEYS.includes(k))
            problems.push(
              `director.${at}.${k}: unknown key; expected one of ${OVERRIDE_KEYS.join(", ")}`,
            );
        const mark = problems.length;
        const target = typeof o.target === "string" ? o.target.trim() : "";
        const named = parseOverrideTarget(
          target,
          classNames,
          t.machines === undefined ? undefined : machines.map((m) => m.name),
        );
        if (typeof named === "string") bad(`${at}.target`, named, o.target);
        const value = o.value;
        if (value !== "none" && !count(value))
          bad(`${at}.value`, 'a whole number, 0 or more, or "none"', value);
        let until = "";
        if (o.until === undefined)
          bad(
            `${at}.until`,
            "a time the override ends (an override with no until is refused)",
          );
        else {
          const when =
            o.until instanceof Date ? o.until.toISOString() : o.until;
          if (typeof when !== "string" || Number.isNaN(Date.parse(when)))
            bad(
              `${at}.until`,
              "a date and time, like 2026-12-24T09:00:00Z",
              o.until,
            );
          else if (Date.parse(when) <= now)
            bad(
              `${at}.until`,
              "a time still to come (this one is past)",
              o.until,
            );
          else until = when;
        }
        const why = typeof o.why === "string" ? o.why.trim() : "";
        if (why === "")
          bad(
            `${at}.why`,
            "why the limit is overridden (an override with no why is refused)",
            o.why,
          );
        if (problems.length === mark)
          overrides.push({
            target,
            value: value as number | "none",
            until,
            why,
          });
      });
  }

  if (problems.length > before) return undefined;
  return {
    start,
    classes,
    caps,
    model_caps: modelCaps,
    ...(primary === undefined ? {} : { primary }),
    ...(fallback === undefined ? {} : { fallback }),
    login_check_minutes: loginMinutes,
    director_wait_minutes: waitMinutes,
    prepare_wait_minutes: prepareMinutes,
    overrides,
    machines,
  };
}
