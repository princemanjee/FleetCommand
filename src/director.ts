// The Director (task P10.SS1.SH1.T165): the supervisor pass that keeps every machine busy. It
// starts ready, unblocked, unassigned Tasks itself, highest priority first, within the caps and
// spawn order of the charter's `[director]` table (src/director-charter.ts), and records each start
// as a `supervisor.started` note with its reason, so it shows in the Ship's Log beside the
// supervisor's other notes.
//
// How a Task is placed:
//   - Machines are filled in the charter's order, in two rounds. Round one fills each machine to
//     its `max_*` or, when it has none, to its `min_*` (the Mac's 5 cloud and 3 local before any
//     work is deferred). Round two gives a machine with no max one more Task while it has at least
//     `min_free_gb` free (its ceiling is what its resources allow), one per pass.
//   - A machine marked degraded (charter `degraded`), or that herdr-core does not list as
//     connected, gets nothing new.
//   - Routes are tried in order: the charter's `classes` (cloud), then its `fallback` class on its
//     local model. A class whose login failed a real check on a machine is skipped there and the
//     next route is used. A Task that names its class gets that class only, on whichever machine
//     has it signed in: it is never routed round a refusal.
//   - A class's cap counts its agents on every machine together; a cloud class with no cap is
//     never started. The fallback route is bounded by each machine's local slots.
// Standard library only.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { freemem } from "node:os";
import { CLASS_LABEL } from "./adapters.ts";
import { type Charter, loadCharter, SHIP_CLASSES } from "./charter.ts";
import type { DirectorDef, DirectorMachineDef } from "./director-charter.ts";
import {
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  spacedockNameOf,
} from "./dispatch.ts";
import {
  getFleetHome,
  listSpacedocks,
  spacedockMirrorDir,
  thisSector,
} from "./fleet-home.ts";
import type { MachineView, Terminal } from "./herdr/types.ts";
import { normalizeRemote, remoteOf } from "./clones.ts";
import { appendEvent } from "./ledger.ts";
import { ROUTE_LABEL } from "./local-route.ts";
import { joinPath, type Platform } from "./paths.ts";
import { type PlanItem, readPlan } from "./plan-store.ts";
import { selfCommand } from "./self-command.ts";
import {
  SUPERVISOR_SKIPPED_KIND,
  SUPERVISOR_STARTED_KIND,
} from "./supervisor-log.ts";
import { readyTasksFor } from "./supervisor.ts";

const PLAT = { platform: process.platform as Platform };

/** How often the watcher runs a Director pass. */
export const DIRECTOR_EVERY_MS = 60_000;
/** A Task whose start failed is left alone this long before it is tried again. */
export const START_RETRY_MS = 10 * 60_000;
export const DIRECTOR_ACTOR = "director";

export type SlotKind = "cloud" | "local";

// ---------------------------------------------------------------------------
// The planner: pure, every input given

/** One machine as the Director sees it now. */
export interface MachineState {
  def: DirectorMachineDef;
  /** Why it gets nothing new (degraded or not connected); absent when it can take work. */
  unavailable?: string;
  /** Agents running there now, by slot. */
  running: Record<SlotKind, number>;
  /** Free memory there in GB, when known. */
  freeGb?: number;
}

/** A ready Task. */
export interface ReadyTask {
  spacedock: string;
  /** The spacedock's folder on this machine. */
  root: string;
  id: string;
  title: string;
  priority: string;
  /** The class the Task names, when it names one: it gets that class only. */
  namesClass?: string;
  /** The machine the Task names, when it names one: it runs there only. */
  machine?: string;
}

/** What a real login check found for a class on a machine. Absent: not checked (no check exists). */
export interface LoginResult {
  signedIn: boolean;
  detail: string;
  at: string;
  /** The class has a real check that has not run on this machine yet: it waits, it is not signed out. */
  unchecked?: true;
}

export interface PlanInput {
  def: DirectorDef;
  /** In the charter's order. */
  machines: MachineState[];
  /** Agents running now per class, all machines together. */
  classTotals: Record<string, number>;
  /** Highest priority first. */
  tasks: ReadyTask[];
  login: (machine: string, cls: string) => LoginResult | undefined;
}

export interface Start {
  task: ReadyTask;
  machine: string;
  class: string;
  /** The model, for the fallback route. */
  model?: string;
  slot: SlotKind;
  /** One line: why this machine and this route. */
  why: string;
}

export interface Skip {
  task: ReadyTask;
  why: string;
}

interface Route {
  class: string;
  slot: SlotKind;
  model?: string;
}

const PRIORITY_RANK: Record<string, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

/** Sort ready Tasks of every spacedock together: priority first, then the order each plan gave. */
export function byPriority(tasks: readonly ReadyTask[]): ReadyTask[] {
  return tasks
    .map((t, i) => ({ t, i }))
    .sort(
      (a, b) =>
        (PRIORITY_RANK[a.t.priority] ?? 2) -
          (PRIORITY_RANK[b.t.priority] ?? 2) || a.i - b.i,
    )
    .map((x) => x.t);
}

function routesFor(def: DirectorDef, task: ReadyTask): Route[] {
  if (task.namesClass !== undefined) {
    if (def.fallback !== undefined && task.namesClass === def.fallback.class)
      return [
        { class: def.fallback.class, slot: "local", model: def.fallback.model },
      ];
    return [{ class: task.namesClass, slot: "cloud" }];
  }
  const out: Route[] = def.classes.map((c) => ({ class: c, slot: "cloud" }));
  if (def.fallback !== undefined)
    out.push({
      class: def.fallback.class,
      slot: "local",
      model: def.fallback.model,
    });
  return out;
}

/** Room for one more agent of a slot on a machine in a round, or why not. */
function room(
  m: MachineState,
  slot: SlotKind,
  round: 1 | 2,
): { ok: true; why: string } | { ok: false; why: string } {
  const d = m.def;
  const max = slot === "cloud" ? d.max_cloud : d.max_local;
  const min = slot === "cloud" ? d.min_cloud : d.min_local;
  const n = m.running[slot];
  if (round === 1) {
    const limit = max ?? min;
    if (n < limit)
      return {
        ok: true,
        why:
          max === undefined
            ? `${d.name} has ${n} of its first ${limit} ${slot}`
            : `${d.name} has ${n} of its ${limit} ${slot}`,
      };
    return { ok: false, why: `${d.name} ${slot} full (${n} of ${limit})` };
  }
  if (max !== undefined)
    return { ok: false, why: `${d.name} ${slot} full (${n} of ${max})` };
  if (d.min_free_gb === undefined)
    return {
      ok: false,
      why: `${d.name} is at its ${slot} minimum and the charter sets no min_free_gb`,
    };
  if (m.freeGb === undefined)
    return { ok: false, why: `${d.name} free memory is not known` };
  if (m.freeGb < d.min_free_gb)
    return {
      ok: false,
      why: `${d.name} has ${m.freeGb.toFixed(1)} GB free, under ${d.min_free_gb}`,
    };
  return {
    ok: true,
    why: `${d.name} is past its minimum with ${m.freeGb.toFixed(1)} GB free`,
  };
}

/**
 * Decide which ready Tasks start where, now. Nothing is changed: the counts given are copied and
 * each start is counted before the next Task is placed.
 */
export function planStarts(input: PlanInput): {
  starts: Start[];
  skips: Skip[];
} {
  const { def } = input;
  const machines = input.machines.map((m) => ({
    ...m,
    running: { ...m.running },
  }));
  const totals: Record<string, number> = { ...input.classTotals };
  const extraGiven = new Set<string>();
  const starts: Start[] = [];
  const skips: Skip[] = [];

  for (const task of input.tasks) {
    const routes = routesFor(def, task);
    const notes: string[] = [];
    const note = (s: string) => {
      if (!notes.includes(s)) notes.push(s);
    };
    if (
      task.namesClass !== undefined &&
      routes[0]?.slot === "cloud" &&
      def.caps[task.namesClass] === undefined
    ) {
      skips.push({
        task,
        why: `names ${task.namesClass}, which has no cap in the charter's [director.caps]`,
      });
      continue;
    }
    let placed: Start | undefined;
    for (const round of [1, 2] as const) {
      for (const m of machines) {
        if (placed !== undefined) break;
        if (task.machine !== undefined && !namesMachine(m.def, task.machine))
          continue;
        if (m.unavailable !== undefined) {
          note(`${m.def.name} ${m.unavailable}`);
          continue;
        }
        if (round === 2 && extraGiven.has(m.def.name)) continue;
        for (const r of routes) {
          const login = input.login(m.def.name, r.class);
          if (login !== undefined && !login.signedIn) {
            note(
              login.unchecked === true
                ? `${r.class} on ${m.def.name} waits for its first login check`
                : `${r.class} signed out on ${m.def.name} (${login.detail})`,
            );
            continue;
          }
          if (r.slot === "cloud") {
            const cap = def.caps[r.class];
            if (cap === undefined) {
              note(`${r.class} has no cap`);
              continue;
            }
            const have = totals[r.class] ?? 0;
            if (have >= cap) {
              note(`${r.class} at its cap (${have} of ${cap})`);
              continue;
            }
          }
          const space = room(m, r.slot, round);
          if (!space.ok) {
            note(space.why);
            continue;
          }
          const passed =
            notes.length === 0 ? "" : `; passed over: ${notes.join("; ")}`;
          const capText =
            r.slot === "cloud"
              ? `, ${r.class} ${(totals[r.class] ?? 0) + 1} of ${def.caps[r.class]}`
              : "";
          placed = {
            task,
            machine: m.def.name,
            class: r.class,
            ...(r.model === undefined ? {} : { model: r.model }),
            slot: r.slot,
            why: `${task.priority} and ready; ${space.why}${capText}; ${r.slot === "local" ? `local route ${r.class} on ${r.model}` : `cloud route ${r.class}`}${passed}`,
          };
          m.running[r.slot] += 1;
          if (r.slot === "cloud") totals[r.class] = (totals[r.class] ?? 0) + 1;
          if (round === 2) extraGiven.add(m.def.name);
          break;
        }
      }
      if (placed !== undefined) break;
    }
    if (placed !== undefined) starts.push(placed);
    else
      skips.push({
        task,
        why:
          notes.length === 0
            ? "no machine has room"
            : `no room: ${notes.join("; ")}`,
      });
  }
  return { starts, skips };
}

// ---------------------------------------------------------------------------
// What runs now, read from herdr-core's terminal list

/** This core's own machine name for a terminal address: `rog/t7` is on `rog`, `t7` is here. */
export function machineOfAddress(address: string, self: string): string {
  const slash = address.indexOf("/");
  return slash === -1 ? self : address.slice(0, slash);
}

/** The core name a charter machine is known by. */
const coreName = (d: DirectorMachineDef): string => d.core ?? d.name;

/** The charter machine a core machine name belongs to (case does not matter). */
export function charterMachineOf(
  def: DirectorDef,
  core: string,
): DirectorMachineDef | undefined {
  const low = core.toLowerCase();
  return def.machines.find(
    (m) => coreName(m).toLowerCase() === low || m.name.toLowerCase() === low,
  );
}

/** An agent's slot: local when it runs on a local route or as the fallback class, else cloud. */
export function slotOf(t: Terminal, def: DirectorDef): SlotKind {
  const route = t.labels?.[ROUTE_LABEL];
  const cls = t.labels?.[CLASS_LABEL];
  if (route === "local") return "local";
  if (def.fallback !== undefined && cls === def.fallback.class) return "local";
  return "cloud";
}

/** Agents running now: per charter machine and slot, and per class across every machine. */
export function countRunning(
  terminals: readonly Terminal[],
  def: DirectorDef,
  self: string,
): {
  perMachine: Map<string, Record<SlotKind, number>>;
  classTotals: Record<string, number>;
} {
  const perMachine = new Map<string, Record<SlotKind, number>>();
  for (const m of def.machines) perMachine.set(m.name, { cloud: 0, local: 0 });
  const classTotals: Record<string, number> = {};
  for (const t of terminals) {
    if (t.state === "finished") continue;
    const cls = t.labels?.[CLASS_LABEL];
    if (cls === undefined || cls === "") continue;
    classTotals[cls] = (classTotals[cls] ?? 0) + 1;
    // Machine slots hold the agents that do Tasks; the First Mate and sign-in terminals do not.
    const role = t.labels?.[LABEL_ROLE];
    if (role !== "commander" && role !== "fighter" && role !== "captain")
      continue;
    const m = charterMachineOf(def, machineOfAddress(t.address, self));
    if (m === undefined) continue;
    const slot = slotOf(t, def);
    const row = perMachine.get(m.name) as Record<SlotKind, number>;
    row[slot] += 1;
  }
  return { perMachine, classTotals };
}

/** Whether a name (a Sector or core name, any case) is this charter machine's. */
export function namesMachine(d: DirectorMachineDef, name: string): boolean {
  const low = name.toLowerCase();
  return coreName(d).toLowerCase() === low || d.name.toLowerCase() === low;
}

/** Whether a charter machine is the one this code runs on (its Sector name). */
export function isSelfMachine(d: DirectorMachineDef, self: string): boolean {
  return namesMachine(d, self);
}

/** Each charter machine's state: degraded by hand, not connected, or free to take work. */
export function machineStates(
  def: DirectorDef,
  coreMachines: readonly MachineView[],
  perMachine: Map<string, Record<SlotKind, number>>,
  self: string,
  /** Free memory in GB by charter machine name, where it was read. */
  freeGb: ReadonlyMap<string, number>,
): MachineState[] {
  return def.machines.map((d) => {
    const running = perMachine.get(d.name) ?? { cloud: 0, local: 0 };
    const isSelf = isSelfMachine(d, self);
    const free = freeGb.get(d.name);
    const base: MachineState = {
      def: d,
      running,
      ...(free === undefined ? {} : { freeGb: free }),
    };
    if (d.degraded !== undefined)
      return { ...base, unavailable: `is marked degraded: ${d.degraded}` };
    if (isSelf) return base;
    const core = coreMachines.find(
      (c) => c.name.toLowerCase() === coreName(d).toLowerCase(),
    );
    if (core === undefined)
      return { ...base, unavailable: "is not in herdr-core's machine list" };
    if (core.state !== "connected")
      return {
        ...base,
        unavailable: `is ${core.state}${core.why ? ` (${core.why})` : ""}`,
      };
    return base;
  });
}

// ---------------------------------------------------------------------------
// Ready Tasks

/** The class a Task names: `detail.class` or `detail.harness`, when it is a Ship Class. */
export function namedClassOf(item: PlanItem): string | undefined {
  for (const k of ["class", "harness"]) {
    const v = item.detail?.[k];
    if (
      typeof v === "string" &&
      (SHIP_CLASSES as readonly string[]).includes(v)
    )
      return v;
  }
  return undefined;
}

/**
 * The Director's ready Tasks of one plan: `todo`, dependencies done, nobody assigned, not held, not
 * a REA task, and no live agent on it already.
 */
export function readyForDirector(
  plan: Parameters<typeof readyTasksFor>[0],
  spacedock: string,
  root: string,
  live: (task: string) => boolean,
): ReadyTask[] {
  return readyTasksFor(plan)
    .filter(
      (i) =>
        (i.assignee === undefined || i.assignee === "") &&
        i.hold === undefined &&
        i.kind !== "rea" &&
        !live(i.id),
    )
    .map((i) => {
      const cls = namedClassOf(i);
      return {
        spacedock,
        root,
        id: i.id,
        title: i.title,
        priority: i.priority ?? "normal",
        ...(cls === undefined ? {} : { namesClass: cls }),
        ...(i.machine === undefined ? {} : { machine: i.machine }),
      };
    });
}

// ---------------------------------------------------------------------------
// Logins: real checks, kept in the fleet home

export interface LoginBook {
  /** machine -> class -> the last real check. */
  machines: Record<string, Record<string, LoginResult>>;
}

export function loginBookPath(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, "director", "logins.json");
}

export function readLoginBook(fleetHome: string): LoginBook {
  try {
    const raw = JSON.parse(readFileSync(loginBookPath(fleetHome), "utf8"));
    if (
      raw &&
      typeof raw === "object" &&
      raw.machines &&
      typeof raw.machines === "object"
    )
      return { machines: raw.machines };
  } catch {
    // none yet
  }
  return { machines: {} };
}

export function writeLoginBook(fleetHome: string, book: LoginBook): void {
  const file = loginBookPath(fleetHome);
  mkdirSync(joinPath(PLAT, fleetHome, "director"), { recursive: true });
  writeFileSync(file, `${JSON.stringify(book, null, 2)}\n`);
}

/** The classes whose login has a real check here. */
export const CHECKED_CLASSES = ["claude-code", "antigravity"] as const;

/** Runs a program; resolves with its exit code and output (null code when it timed out). */
export type RunProgram = (
  argv: string[],
  timeoutMs: number,
) => Promise<{ code: number | null; out: string }>;

export const runProgram: RunProgram = (argv, timeoutMs) =>
  new Promise((resolve) => {
    let out = "";
    let done = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(argv[0] as string, argv.slice(1), {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (e) {
      resolve({ code: 127, out: e instanceof Error ? e.message : String(e) });
      return;
    }
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill();
      resolve({ code: null, out });
    }, timeoutMs);
    child.stdout?.on("data", (b) => {
      out += String(b);
    });
    child.stderr?.on("data", (b) => {
      out += String(b);
    });
    child.on("error", (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: 127, out: `${out}${e.message}` });
    });
    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, out });
    });
  });

const lastLine = (s: string): string =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .at(-1) ?? "";

/**
 * The real login checks on this machine: `claude auth status --json` must say `loggedIn: true`;
 * `fleetctl signin antigravity --check --json` must say `signedIn: true` (agy answers a prompt).
 */
export async function checkLoginsHere(
  run: RunProgram = runProgram,
  now: () => Date = () => new Date(),
): Promise<Record<string, LoginResult>> {
  const out: Record<string, LoginResult> = {};
  const claude = await run(["claude", "auth", "status", "--json"], 30_000);
  let claudeIn = false;
  let claudeWhy = "";
  try {
    const j = JSON.parse(claude.out);
    claudeIn = j?.loggedIn === true;
    claudeWhy = claudeIn
      ? `claude auth status: loggedIn (${j.authMethod ?? "?"})`
      : "claude auth status: loggedIn false";
  } catch {
    claudeWhy =
      claude.code === 127
        ? "the claude program was not found"
        : `claude auth status ended with ${claude.code ?? "a time-out"}: ${lastLine(claude.out)}`;
  }
  out["claude-code"] = {
    signedIn: claudeIn,
    detail: claudeWhy,
    at: now().toISOString(),
  };

  const agy = await run(
    [...selfCommand(), "signin", "antigravity", "--check", "--json"],
    150_000,
  );
  let agyIn = false;
  let agyWhy = "";
  try {
    const j = JSON.parse(lastLine(agy.out));
    agyIn = j?.signedIn === true;
    agyWhy = String(j?.detail ?? (agyIn ? "signed in" : "not signed in"));
  } catch {
    agyWhy = `fleetctl signin antigravity --check ended with ${agy.code ?? "a time-out"}: ${lastLine(agy.out)}`;
  }
  out.antigravity = {
    signedIn: agyIn,
    detail: agyWhy,
    at: now().toISOString(),
  };
  return out;
}

/** The real checks of another machine, run there by its own fleetctl. */
export async function checkLoginsOn(
  core: string,
  run: RunProgram = runProgram,
): Promise<Record<string, LoginResult> | { error: string }> {
  const r = await run(
    [...selfCommand(), "--fleet", core, "director", "login-check", "--json"],
    240_000,
  );
  try {
    const j = JSON.parse(lastLine(r.out));
    if (j && typeof j === "object" && j.logins && typeof j.logins === "object")
      return j.logins as Record<string, LoginResult>;
  } catch {
    // fall through
  }
  return { error: remoteAnswerProblem("director login-check", r) };
}

/**
 * Why another machine's fleetctl gave no answer, in plain words. A fleetctl from before this command
 * existed prints its usage list for an unknown command: that machine is on an older build.
 */
export function remoteAnswerProblem(
  command: string,
  r: { code: number | null; out: string },
): string {
  if (/Usage: fleetctl <command>|unknown command/i.test(r.out))
    return `runs an older fleetctl without \`${command}\`; upgrade it there to give it work`;
  if (r.code === null) return `did not answer \`fleetctl ${command}\` in time`;
  return `did not answer \`fleetctl ${command}\` (exit ${r.code}: ${lastLine(r.out) || "no output"})`;
}

/** A project as another machine registered it (`fleetctl --fleet <machine> spacedock ls --json`). */
export interface RemoteDock {
  name: string;
  path: string;
  remote?: string;
  exists?: boolean;
}

/** The projects another machine registered, with the folders it registered them at. */
export async function docksOn(
  core: string,
  run: RunProgram = runProgram,
): Promise<RemoteDock[] | { error: string }> {
  const r = await run(
    [...selfCommand(), "--fleet", core, "spacedock", "ls", "--json"],
    60_000,
  );
  try {
    const j = JSON.parse(r.out.slice(r.out.indexOf("[")));
    if (Array.isArray(j))
      return j.filter(
        (d): d is RemoteDock =>
          d !== null &&
          typeof d === "object" &&
          typeof d.name === "string" &&
          typeof d.path === "string",
      );
  } catch {
    // fall through
  }
  return { error: remoteAnswerProblem("spacedock ls", r) };
}

/**
 * The folder a project has on another machine: the registered copy with the same git remote, else
 * the one of the same name. Never a guessed path: undefined when that machine has no such project.
 */
export function folderOn(
  task: Pick<ReadyTask, "spacedock" | "root">,
  docks: readonly RemoteDock[],
  localRemote: string,
): string | undefined {
  const live = docks.filter((d) => d.exists !== false);
  if (localRemote !== "") {
    const same = live.find(
      (d) =>
        d.remote !== undefined && normalizeRemote(d.remote) === localRemote,
    );
    if (same !== undefined) return same.path;
  }
  const base =
    task.root
      .split(/[\\/]/)
      .filter((s) => s !== "")
      .at(-1) ?? "";
  const names = [task.spacedock, base].map((n) => n.toLowerCase());
  return live.find((d) => names.includes(d.name.toLowerCase()))?.path;
}

/** Free memory on this machine in GB. On macOS free + inactive + speculative pages (vm_stat). */
export async function freeGbHere(
  run: RunProgram = runProgram,
): Promise<number> {
  if (process.platform === "darwin") {
    const r = await run(["vm_stat"], 10_000);
    const size = Number(/page size of (\d+) bytes/.exec(r.out)?.[1] ?? 16384);
    const pages = (name: string) =>
      Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(r.out)?.[1] ?? 0);
    const free = pages("free") + pages("inactive") + pages("speculative");
    if (free > 0) return (free * size) / 1024 ** 3;
  }
  return freemem() / 1024 ** 3;
}

/** Free memory on another machine, read there: `fleetctl --fleet <core> director memory --json`. */
export async function freeGbOn(
  core: string,
  run: RunProgram = runProgram,
): Promise<number | undefined> {
  const r = await run(
    [...selfCommand(), "--fleet", core, "director", "memory", "--json"],
    60_000,
  );
  try {
    const gb = JSON.parse(lastLine(r.out))?.freeGb;
    return typeof gb === "number" && Number.isFinite(gb) ? gb : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// One pass

export interface DirectorRuntime {
  /** Task key -> when its start last failed. */
  failedAt: Map<string, number>;
  /** Task key -> the last skip reason noted, so a skip is noted once until it changes. */
  skipNoted: Map<string, string>;
  /** Machine -> when its logins were last checked (ms). */
  loginCheckedAt: Map<string, number>;
  /** Login checks under way, by machine. */
  loginRunning: Set<string>;
  /** Machine -> why its last login check got no answer (an older build, no answer): shown as its skip reason. */
  loginProblem: Map<string, string>;
}

export function createDirectorRuntime(): DirectorRuntime {
  return {
    failedAt: new Map(),
    skipNoted: new Map(),
    loginCheckedAt: new Map(),
    loginRunning: new Set(),
    loginProblem: new Map(),
  };
}

export interface StartRequest {
  start: Start;
  /** herdr-core's name for the machine; undefined when it is this one. */
  core?: string;
  /** The project's folder as that machine registered it; set for every start on another machine. */
  root?: string;
}

export interface DirectorDeps {
  fleetHome?: string;
  now?: number;
  /** This machine's Sector name; default `thisSector()`. */
  self?: string;
  /** herdr-core's terminals and machines. */
  list: () => Promise<{ terminals: Terminal[]; machines: MachineView[] }>;
  /** Starts one Task; resolves with an error line when it failed. */
  startTask?: (
    req: StartRequest,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Real login checks: this machine's, another machine's. */
  checkHere?: () => Promise<Record<string, LoginResult>>;
  checkOn?: (
    core: string,
  ) => Promise<Record<string, LoginResult> | { error: string }>;
  /** Free memory here, GB. */
  freeGb?: () => Promise<number | undefined>;
  /** Free memory on another machine, GB, read there by its own fleetctl; undefined when it did not answer. */
  freeGbOn?: (core: string) => Promise<number | undefined>;
  /** The projects another machine registered (`spacedock ls` there); default `docksOn`. */
  docksOn?: (core: string) => Promise<RemoteDock[] | { error: string }>;
  /** Wait for login checks before planning (tests and `fleetctl director pass`); the watcher does not. */
  awaitLogins?: boolean;
  log?: (line: string) => void;
}

export interface PassResult {
  /** The charter `[director]` used, and which spacedock it came from. */
  from?: string;
  started: Start[];
  failed: { start: Start; error: string }[];
  skips: Skip[];
  machines: MachineState[];
  /** Why nothing was planned at all. */
  idle?: string;
}

/** The `[director]` of the first registered spacedock whose charter has one, with the spacedocks that opt in. */
export function directorSettings(fleetHome: string): {
  def?: DirectorDef;
  from?: string;
  docks: { name: string; root: string; charter: Charter }[];
} {
  let def: DirectorDef | undefined;
  let from: string | undefined;
  const docks: { name: string; root: string; charter: Charter }[] = [];
  for (const s of listSpacedocks({ fleetHome })) {
    if (!s.exists || s.status === "paused") continue;
    let charter: Charter;
    try {
      charter = loadCharter(s.path).charter;
    } catch {
      continue;
    }
    if (charter.director === undefined) continue;
    const name = spacedockNameOf(charter, s.path, PLAT.platform);
    if (def === undefined) {
      def = charter.director;
      from = name;
    }
    if (charter.director.start) docks.push({ name, root: s.path, charter });
  }
  return {
    ...(def === undefined ? {} : { def }),
    ...(from === undefined ? {} : { from }),
    docks,
  };
}

const taskKey = (t: ReadyTask) => `${t.spacedock}#${t.id}`;

async function note(
  root: string,
  kind: string,
  data: Record<string, unknown>,
  fleetHome: string,
): Promise<void> {
  try {
    await appendEvent(
      root,
      { kind, actor: DIRECTOR_ACTOR, data },
      { mirrorDir: spacedockMirrorDir(root, { fleetHome }) },
    );
  } catch {
    // a spacedock whose silo disappeared is skipped
  }
}

/** Default start: `fleetctl [--fleet <machine>] dispatch <task> --root <dir> --class <c> [--model <m>]`. */
export function dispatchArgv(req: StartRequest): string[] {
  const { start } = req;
  // On another machine, the folder that machine registered; never this machine's path or a guess.
  const root = req.core === undefined ? start.task.root : req.root;
  if (root === undefined)
    throw new Error(
      `no folder for ${start.task.spacedock} on ${req.core}: ask its spacedock ls first`,
    );
  return [
    ...selfCommand(),
    ...(req.core === undefined ? [] : ["--fleet", req.core]),
    "dispatch",
    start.task.id,
    "--root",
    root,
    "--class",
    start.class,
    ...(start.model === undefined ? [] : ["--model", start.model]),
    "--no-window",
    "--json",
  ];
}

async function refreshLogins(
  def: DirectorDef,
  rt: DirectorRuntime,
  fleetHome: string,
  self: string,
  now: number,
  machines: readonly MachineState[],
  deps: DirectorDeps,
): Promise<void> {
  const every = def.login_check_minutes * 60_000;
  const jobs: Promise<void>[] = [];
  for (const m of machines) {
    if (m.unavailable !== undefined) continue;
    const name = m.def.name;
    if (rt.loginRunning.has(name)) continue;
    const last = rt.loginCheckedAt.get(name);
    if (last !== undefined && now - last < every) continue;
    const isSelf = isSelfMachine(m.def, self);
    rt.loginRunning.add(name);
    rt.loginCheckedAt.set(name, now);
    const job = (async () => {
      try {
        const r = isSelf
          ? await (deps.checkHere ?? (() => checkLoginsHere()))()
          : await (deps.checkOn ?? ((c: string) => checkLoginsOn(c)))(
              coreName(m.def),
            );
        if ("error" in r) {
          rt.loginProblem.set(name, String(r.error));
          deps.log?.(`director: login check of ${name} failed: ${r.error}`);
          return;
        }
        rt.loginProblem.delete(name);
        const book = readLoginBook(fleetHome);
        book.machines[name] = { ...book.machines[name], ...r };
        writeLoginBook(fleetHome, book);
      } finally {
        rt.loginRunning.delete(name);
      }
    })();
    jobs.push(job);
  }
  if (deps.awaitLogins === true) await Promise.all(jobs);
  else for (const j of jobs) j.catch(() => {});
}

/**
 * One Director pass: read what runs, refresh logins when due, plan, start and note each start.
 * A Task whose start failed is noted skipped and left alone for START_RETRY_MS.
 */
export async function runDirectorPass(
  rt: DirectorRuntime,
  deps: DirectorDeps,
  o: { dryRun?: boolean } = {},
): Promise<PassResult> {
  const fleetHome = deps.fleetHome ?? getFleetHome();
  const now = deps.now ?? Date.now();
  const self = deps.self ?? thisSector({ fleetHome });
  const { def, from, docks } = directorSettings(fleetHome);
  if (def === undefined)
    return {
      started: [],
      failed: [],
      skips: [],
      machines: [],
      idle: "no charter has a [director] table",
    };

  const listed = await deps.list();
  const { perMachine, classTotals } = countRunning(listed.terminals, def, self);
  // Free memory matters only on a machine with no max that says how much must stay free.
  const free = new Map<string, number>();
  for (const d of def.machines) {
    if (d.min_free_gb === undefined || d.degraded !== undefined) continue;
    if (d.max_cloud !== undefined && d.max_local !== undefined) continue;
    const gb = isSelfMachine(d, self)
      ? await (deps.freeGb ?? (() => freeGbHere()))()
      : await (deps.freeGbOn ?? ((c: string) => freeGbOn(c)))(coreName(d));
    if (gb !== undefined) free.set(d.name, gb);
  }
  const machines = machineStates(def, listed.machines, perMachine, self, free);

  if (!o.dryRun)
    await refreshLogins(def, rt, fleetHome, self, now, machines, deps);
  const book = readLoginBook(fleetHome);
  // A machine whose logins have never been checked gets nothing yet: otherwise the local route,
  // which has no login check, would jump ahead of the cloud routes in the watcher's first minute.
  // A machine whose last check got no answer (an older build, say) gets nothing, with that plain reason.
  for (const m of machines) {
    if (m.unavailable !== undefined) continue;
    const problem = rt.loginProblem.get(m.def.name);
    if (problem !== undefined) m.unavailable = problem;
    else if (book.machines[m.def.name] === undefined)
      m.unavailable = "waits for its first login check";
  }
  const login = (machine: string, cls: string): LoginResult | undefined => {
    const r = book.machines[machine]?.[cls];
    if (r !== undefined) return r;
    // A class with a real check that has not run yet waits for it: nothing starts unchecked.
    if ((CHECKED_CLASSES as readonly string[]).includes(cls))
      return {
        signedIn: false,
        detail: "its login has not been checked yet",
        at: "",
        unchecked: true,
      };
    return undefined;
  };

  if (docks.length === 0)
    return {
      ...(from === undefined ? {} : { from }),
      started: [],
      failed: [],
      skips: [],
      machines,
      idle: "no spacedock's [director] has start = true",
    };

  const liveTasks = new Set(
    listed.terminals
      .filter(
        (t) => t.state !== "finished" && t.labels?.[LABEL_TASK] !== undefined,
      )
      .map(
        (t) => `${t.labels?.[LABEL_SPACEDOCK] ?? ""}#${t.labels?.[LABEL_TASK]}`,
      ),
  );
  const ready: ReadyTask[] = [];
  for (const d of docks) {
    let plan: ReturnType<typeof readPlan>;
    try {
      plan = readPlan(d.root);
    } catch {
      continue;
    }
    if (plan === undefined) continue;
    for (const t of readyForDirector(plan, d.name, d.root, (id) =>
      liveTasks.has(`${d.name}#${id}`),
    )) {
      const failed = rt.failedAt.get(taskKey(t));
      if (failed !== undefined && now - failed < START_RETRY_MS) continue;
      ready.push(t);
    }
  }

  const { starts, skips } = planStarts({
    def,
    machines,
    classTotals,
    tasks: byPriority(ready),
    login,
  });
  const result: PassResult = {
    ...(from === undefined ? {} : { from }),
    started: [],
    failed: [],
    skips,
    machines,
  };
  if (o.dryRun) {
    result.started = starts;
    return result;
  }

  const startTask =
    deps.startTask ??
    (async (req: StartRequest) => {
      const r = await runProgram(dispatchArgv(req), 300_000);
      return r.code === 0
        ? ({ ok: true } as const)
        : ({
            ok: false,
            error:
              lastLine(r.out) ||
              `dispatch ended with ${r.code ?? "a time-out"}`,
          } as const);
    });
  const docksByCore = new Map<string, RemoteDock[] | { error: string }>();
  for (const s of starts) {
    const m = def.machines.find(
      (x) => x.name === s.machine,
    ) as DirectorMachineDef;
    const isSelf = isSelfMachine(m, self);
    // On another machine the project's folder is the one that machine registered, asked once a pass.
    let root: string | undefined;
    let r: { ok: true } | { ok: false; error: string };
    if (!isSelf) {
      const core = coreName(m);
      let docks = docksByCore.get(core);
      if (docks === undefined) {
        docks = await (deps.docksOn ?? ((c: string) => docksOn(c)))(core);
        docksByCore.set(core, docks);
      }
      if ("error" in docks)
        r = { ok: false, error: `${s.machine} ${docks.error}` };
      else {
        root = folderOn(s.task, docks, remoteOf(s.task.root));
        r =
          root === undefined
            ? {
                ok: false,
                error: `${s.task.spacedock} is not a registered project on ${s.machine} (fleetctl --fleet ${core} spacedock ls); register it there to give it work`,
              }
            : { ok: true };
      }
    } else r = { ok: true };
    if (r.ok)
      r = await startTask({
        start: s,
        ...(isSelf
          ? {}
          : { core: coreName(m), ...(root === undefined ? {} : { root }) }),
      });
    if (r.ok) {
      result.started.push(s);
      rt.skipNoted.delete(taskKey(s.task));
      await note(
        s.task.root,
        SUPERVISOR_STARTED_KIND,
        {
          task: s.task.id,
          why: `started on ${s.machine} as ${s.class}${s.model === undefined ? "" : ` (${s.model})`}: ${s.why}`.slice(
            0,
            1000,
          ),
          machine: s.machine,
          class: s.class,
          slot: s.slot,
          ...(s.model === undefined ? {} : { model: s.model }),
        },
        fleetHome,
      );
      deps.log?.(
        `director: started ${s.task.id} on ${s.machine} as ${s.class}`,
      );
    } else {
      result.failed.push({ start: s, error: r.error });
      rt.failedAt.set(taskKey(s.task), now);
      await note(
        s.task.root,
        SUPERVISOR_SKIPPED_KIND,
        {
          task: s.task.id,
          why: `the Director's start on ${s.machine} as ${s.class} failed: ${r.error}`.slice(
            0,
            1000,
          ),
        },
        fleetHome,
      );
      deps.log?.(
        `director: start of ${s.task.id} on ${s.machine} failed: ${r.error}`,
      );
    }
  }
  for (const k of skips) {
    const key = taskKey(k.task);
    if (rt.skipNoted.get(key) === k.why) continue;
    rt.skipNoted.set(key, k.why);
    await note(
      k.task.root,
      SUPERVISOR_SKIPPED_KIND,
      {
        task: k.task.id,
        why: `the Director did not start it: ${k.why}`.slice(0, 1000),
      },
      fleetHome,
    );
  }
  return result;
}

/** Lines that say what a pass did or would do. */
export function passLines(r: PassResult, dryRun: boolean): string[] {
  if (r.idle !== undefined) return [`director: ${r.idle}`];
  const out: string[] = [];
  if (r.from !== undefined) out.push(`caps and order from ${r.from}'s charter`);
  for (const m of r.machines)
    out.push(
      `  ${m.def.name}: ${m.running.cloud} cloud, ${m.running.local} local${m.freeGb === undefined ? "" : `, ${m.freeGb.toFixed(1)} GB free`}${m.unavailable === undefined ? "" : ` — gets nothing new: ${m.unavailable}`}`,
    );
  for (const s of r.started)
    out.push(
      `${dryRun ? "would start" : "started"} ${s.task.id} on ${s.machine} as ${s.class}: ${s.why}`,
    );
  for (const f of r.failed)
    out.push(
      `start failed ${f.start.task.id} on ${f.start.machine}: ${f.error}`,
    );
  for (const k of r.skips) out.push(`waits ${k.task.id}: ${k.why}`);
  if (r.started.length === 0 && r.failed.length === 0 && r.skips.length === 0)
    out.push("no ready Task to start");
  return out;
}
