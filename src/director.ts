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
//   - A Task the owner authorized (`fleetctl task authorize`, task P30.SS1.SH1.T109) goes before every other, starts from
//     backlog too, and starts in a project whose charter has start = false, where nothing else does. Every rule above
//     holds for it. While it waits, its mark in the plan says for what.
//   - One pressed Start work NOW (`task authorize --now`, task P33.SS1.SH2.T2) goes before the other authorized ones, the
//     latest press first and the Tasks of one press in the plan's order. That is all it changes: every rule holds for it
//     too. The press also asks for a pass at once (src/director-now.ts).
//   - Of the others only one its Captain prepared (`fleetctl task prepare`, task P28.SS4.SH1.T1) starts. One left
//     unprepared too long wakes its Captain once (src/director-prepare.ts). The owner's word needs no preparing.
// Standard library only.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { freemem } from "node:os";
import { agentMissing, CLASS_LABEL } from "./adapters.ts";
import { modelOf } from "./agent-model.ts";
import { loadTemplates, toAgentTemplate } from "./agent-templates.ts";
import {
  noticeAgySignedOut,
  postOwnerLine,
  warrantsNotice,
} from "./agy-notice.ts";
import { machineInbox } from "./chain.ts";
import {
  type Charter,
  charterFile,
  loadCharter,
  SHIP_CLASSES,
} from "./charter.ts";
import {
  type ActiveTask,
  activeTasks,
  clashWith,
  comparableFiles,
  fewFiles,
  noFilesLine,
  sameFiles,
  taskFiles,
} from "./clashes.ts";
import type { DirectorDef, DirectorMachineDef } from "./director-charter.ts";
import {
  type Asked,
  askAboutWaiting,
  DIRECTOR_SENDER,
  type DirectorQuestion,
  type FirstMateTarget,
  machineOfQuestion,
  NotSentError,
  questionLine,
  questionMachine,
  questionRequest,
  readQuestions,
  recordHandOff,
  type Told,
  type Tried,
  type WaitingFor,
} from "./director-handoff.ts";
import {
  applyOverrides,
  type ExpiredOverride,
  removeExpiredOverrides,
  valueWords,
} from "./director-overrides.ts";
import {
  type PrepareWake,
  unpreparedLine,
  wakeForUnprepared,
} from "./director-prepare.ts";
import {
  type Raised,
  reviewBlockedTasks,
  type Unblocked,
} from "./director-unblock.ts";
import {
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  spacedockNameOf,
} from "./dispatch.ts";
import {
  hasTrySteps,
  onItsRoute,
  sameMachine,
  startsAsScout,
} from "./dispatch-template.ts";
import { DOCS_TASK_TITLE } from "./docs-publish.ts";
import {
  type RefusedRoute,
  readRefusedRoutes,
  refusedFor,
} from "./empty-done.ts";
import {
  getFleetHome,
  listSpacedocks,
  spacedockMirrorDir,
  thisSector,
} from "./fleet-home.ts";
import { copyOrder } from "./fork.ts";
import type { MachineView, Terminal } from "./herdr/types.ts";
import { ackInbox, listInbox, sendInbox } from "./inbox.ts";
import { appendEvent } from "./ledger.ts";
import { SCAN_TASK_TITLE } from "./lesson-scan.ts";
import {
  countFetchTimeouts,
  measuredSlots,
  readCapacity,
  readCloudOnly,
  shouldMoveToCloud,
  writeCloudOnly,
} from "./local-capacity.ts";
import { ROUTE_LABEL } from "./local-route.ts";
import {
  heldForOwner,
  idleCommanders,
  type Standing,
  tellOfStanding,
} from "./orchestrator-tell.ts";
import { joinPath, type Platform } from "./paths.ts";
import { startRefusal } from "./plan-gate.ts";
import { countedPriority, planOrder, priorityRank } from "./plan-order.ts";
import {
  findItem,
  giveGo,
  goFromMarks,
  isAuthorized,
  isPrepared,
  type Plan,
  type PlanItem,
  readPlan,
  sayWaits,
  setItem,
  spreadGo,
  type Waits,
  waitsText,
} from "./plan-store.ts";
import { findProgram } from "./program-path.ts";
import { OWNER_DECISIONS_TITLE } from "./recorded-decisions.ts";
import { askFleetctl, osOfHere } from "./sector-checkout.ts";
import type { SectorOs } from "./sector-names.ts";
import { selfCommand } from "./self-command.ts";
import { waitSpan } from "./stuck.ts";
import { readyTasksFor } from "./supervisor.ts";
import {
  SUPERVISOR_OVERRIDE_ENDED_KIND,
  SUPERVISOR_SKIPPED_KIND,
  SUPERVISOR_STARTED_KIND,
} from "./supervisor-log.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { enqueueWake, FIRST_MATE_ROLE, wakeQueuePaths } from "./wake-queue.ts";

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
  /** Local workers its servers were measured able to answer in time (task P10.SS1.SH1.T178); absent: not measured. */
  localCap?: number;
  /** Its operating system, asked only while a ready Task names one; absent: not known. */
  system?: SectorOs;
}

/** The operating system a Task's machine names, or undefined when it names a machine. */
function systemWord(name: string): SectorOs | undefined {
  const low = name.toLowerCase();
  return low === "macos" || low === "windows" || low === "linux"
    ? low
    : undefined;
}

/** Whether a charter machine is one a Task's `machine` means: its name, or its operating system. */
const meansMachine = (m: MachineState, name: string): boolean =>
  namesMachine(m.def, name) ||
  (m.system !== undefined && m.system === systemWord(name));

/** A ready Task. */
export interface ReadyTask {
  spacedock: string;
  /** The spacedock's folder on this machine. */
  root: string;
  id: string;
  title: string;
  /** The most urgent of its own and those of its Ship, Space Station and Planet (src/plan-order.ts). */
  priority: string;
  /** The class the Task names, when it names one: it gets that class only. */
  namesClass?: string;
  /** The machine the Task names, when it names one: it runs there only. */
  machine?: string;
  /** The model its agent template runs, and that template's class: the model caps count it. */
  model?: string;
  modelClass?: string;
  /** The model it was prepared with (`task prepare --model`): it runs on that and on no other. */
  askedModel?: string;
  /** The owner's word starts it though nobody prepared it (task P28.SS4.SH1.T1): the log says so. */
  unprepared?: true;
  /** A worker's model timed out twice: the Task runs on a cloud route only (task P10.SS1.SH1.T178). */
  avoidLocal?: boolean;
  /** A build or a review: it never takes the fallback route, though it may name the local class (T44). */
  noFallback?: true;
  /** The files it says it will change (task P30.SS1.SH1.T92); absent for one that changes none. */
  files?: string[];
  /** The owner authorized its start (task P30.SS1.SH1.T109). */
  authorized?: true;
  /** The owner pressed Start work NOW on it (task P33.SS1.SH2.T2): when, and its place in the plan's order. */
  first?: { at: string; place: number };
}

/**
 * The charter's model-cap key (`<class>.<model>`) a model name falls under, or undefined when the
 * class has no cap for it. A name matches when it is the cap's model or holds it as a word:
 * `opus`, `claude-opus-4-1` and `Gemini Carbon` fall under `claude-code.opus` and `antigravity.carbon`.
 */
export function modelCapKey(
  def: Pick<DirectorDef, "model_caps">,
  cls: string,
  model: string | null | undefined,
): string | undefined {
  if (model === null || model === undefined || model === "") return undefined;
  const low = model.toLowerCase();
  const words = low.split(/[^a-z0-9]+/);
  for (const key of Object.keys(def.model_caps)) {
    if (!key.startsWith(`${cls}.`)) continue;
    const name = key.slice(cls.length + 1).toLowerCase();
    if (low === name || words.includes(name)) return key;
  }
  return undefined;
}

/** What a real login check found for a class on a machine. Absent: not checked (no check exists). */
export interface LoginResult {
  signedIn: boolean;
  detail: string;
  at: string;
  /** Antigravity: what the owner's store answered (src/agy-store.ts); absent for other classes. */
  state?: string;
  /** The class has a real check that has not run on this machine yet: it waits, it is not signed out. */
  unchecked?: true;
}

export interface PlanInput {
  def: DirectorDef;
  /** In the charter's order. */
  machines: MachineState[];
  /** Agents running now per class, all machines together. */
  classTotals: Record<string, number>;
  /** Agents running now per model-cap key (`claude-code.opus`), all machines together. */
  modelTotals?: Record<string, number>;
  /** Highest priority first. */
  tasks: ReadyTask[];
  login: (machine: string, cls: string) => LoginResult | undefined;
  /**
   * Routes turned off for build work after an empty done report (task P10.SS1.SH1.T189). Every Task the Director
   * starts is build work, so an off route gets none of them until the owner turns it back on.
   */
  refusedRoutes?: readonly RefusedRoute[];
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
  /**
   * Set only when NO machine can take the Task as things are (task P28.SS1.SH1.T2): what stands in
   * the way, as sorted keys joined by `+` (`login:claude-code`, `machine:rog`, `route-off:<key>`,
   * `no-cap:<class>`, `no-machine:<name>`, `no-slot`). A Task that only waits for a cap, a slot,
   * free memory or a first login check has none: a full queue is no question.
   */
  cause?: string;
}

/** Whether a machine could ever hold an agent of a slot, whatever runs there now. */
function slotPossible(m: MachineState, slot: SlotKind): boolean {
  const d = m.def;
  if (slot === "local" && d.local_allowed === false) return false;
  const max = slot === "cloud" ? d.max_cloud : d.max_local;
  const min = slot === "cloud" ? d.min_cloud : d.min_local;
  if (max !== undefined) return max > 0;
  return min > 0 || d.min_free_gb !== undefined;
}

/** A machine that only waits for its first login check is not down: the check is on its way. */
const FIRST_CHECK = "waits for its first login check";

interface Route {
  class: string;
  slot: SlotKind;
  model?: string;
}

/** The Tasks of Start work NOW before all others: the latest press first, those of one press in the plan's order. */
function byPress(a: ReadyTask, b: ReadyTask): number {
  if (a.first === undefined || b.first === undefined)
    return Number(b.first !== undefined) - Number(a.first !== undefined);
  if (a.first.at !== b.first.at) return a.first.at > b.first.at ? -1 : 1;
  return a.first.place - b.first.place;
}

/**
 * Sort ready Tasks of every spacedock together: what the owner wants started NOW, what the owner authorized, then
 * priority, then the order each plan gave.
 */
export function byPriority(tasks: readonly ReadyTask[]): ReadyTask[] {
  return tasks
    .map((t, i) => ({ t, i }))
    .sort(
      (a, b) =>
        byPress(a.t, b.t) ||
        Number(b.t.authorized === true) - Number(a.t.authorized === true) ||
        priorityRank(a.t.priority) - priorityRank(b.t.priority) ||
        a.i - b.i,
    )
    .map((x) => x.t);
}

function routesFor(def: DirectorDef, task: ReadyTask): Route[] {
  if (task.namesClass !== undefined) {
    if (
      def.fallback !== undefined &&
      task.namesClass === def.fallback.class &&
      task.avoidLocal !== true
    )
      return [
        {
          class: def.fallback.class,
          slot: "local",
          model: task.askedModel ?? def.fallback.model,
        },
      ];
    return [{ class: task.namesClass, slot: "cloud" }];
  }
  const out: Route[] = def.classes.map((c) => ({ class: c, slot: "cloud" }));
  if (
    def.fallback !== undefined &&
    task.avoidLocal !== true &&
    task.noFallback !== true
  )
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
  if (slot === "local" && d.local_allowed === false)
    return {
      ok: false,
      why: `${d.name} has local_allowed = false, so it gets no local agent`,
    };
  const max = slot === "cloud" ? d.max_cloud : d.max_local;
  const min = slot === "cloud" ? d.min_cloud : d.min_local;
  const n = m.running[slot];
  // Measured: no more local workers than the servers can answer inside the request timeout.
  if (slot === "local" && m.localCap !== undefined && n >= m.localCap)
    return {
      ok: false,
      why: `${d.name} local full (${n} of ${m.localCap} its servers were measured able to answer in time)`,
    };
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
 * The machines in the order one Task is tried. The owner's main computer (charter `primary`) gets
 * nothing new: in its place come the ROG, or the PC when the ROG is the main computer (rule pack
 * section 7). A Task that names the primary machine itself still runs there.
 */
function deferPrimary(
  def: DirectorDef,
  machines: MachineState[],
  task: ReadyTask,
  note: (s: string) => void,
): MachineState[] {
  const primary = def.primary;
  if (primary === undefined) return machines;
  if (task.machine?.toLowerCase() === primary.toLowerCase()) return machines;
  const deferTo = primary.toLowerCase() === "rog" ? "pc" : "rog";
  const target = machines.find((m) => namesMachine(m.def, deferTo));
  const out: MachineState[] = [];
  for (const m of machines) {
    if (m.def.name.toLowerCase() === primary.toLowerCase()) {
      note(
        `${m.def.name} is the owner's main computer; its share goes to ${deferTo}`,
      );
      if (target !== undefined && !out.includes(target)) out.push(target);
      continue;
    }
    if (!out.includes(m)) out.push(m);
  }
  return out;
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
  const modelTotals: Record<string, number> = { ...input.modelTotals };
  const extraGiven = new Set<string>();
  const starts: Start[] = [];
  const skips: Skip[] = [];

  for (const task of input.tasks) {
    // Two ready Tasks that change the same files do not start in one pass (task P30.SS1.SH1.T92).
    const beside = clashWith(
      task.id,
      task.files ?? [],
      starts
        .filter((s) => s.task.root === task.root)
        .map((s) => ({
          task: s.task.id,
          status: "starts now",
          files: s.task.files ?? [],
        })),
    );
    if (beside !== undefined) {
      skips.push({ task, why: beside });
      continue;
    }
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
        cause: `no-cap:${task.namesClass}`,
      });
      continue;
    }
    // What a question needs: whether some machine and route would take it but for a cap or a slot
    // (`open`), whether a first login check is still on its way (`pending`), and what stands in the
    // way otherwise.
    let open = false;
    let pending = false;
    let matched = false;
    const causes = new Set<string>();
    // A Task whose agent template runs a capped model waits for that model: it is never moved to
    // another class, which would change the agent the Task was given.
    if (
      task.modelClass !== undefined &&
      (task.namesClass === undefined || task.namesClass === task.modelClass)
    ) {
      const mk = modelCapKey(def, task.modelClass, task.model);
      const mcap = mk === undefined ? undefined : def.model_caps[mk];
      const running = mk === undefined ? 0 : (modelTotals[mk] ?? 0);
      if (mk !== undefined && mcap !== undefined && running >= mcap) {
        skips.push({
          task,
          why: `${mk} is at its model cap (${running} of ${mcap}), so its ${task.model} agent waits`,
        });
        continue;
      }
    }
    let placed: Start | undefined;
    const order = deferPrimary(def, machines, task, note);
    for (const round of [1, 2] as const) {
      for (const m of order) {
        if (placed !== undefined) break;
        if (task.machine !== undefined && !meansMachine(m, task.machine))
          continue;
        matched = true;
        if (m.unavailable !== undefined) {
          note(`${m.def.name} ${m.unavailable}`);
          if (m.unavailable === FIRST_CHECK) pending = true;
          else causes.add(`machine:${m.def.name}`);
          continue;
        }
        if (round === 2 && extraGiven.has(m.def.name)) continue;
        for (const r of routes) {
          const refused = refusedFor(
            input.refusedRoutes ?? [],
            r.class,
            r.model ?? (task.modelClass === r.class ? task.model : undefined),
          );
          if (refused !== undefined) {
            note(
              `route ${refused.key} is off for build work after ${refused.refusals} empty done report${refused.refusals === 1 ? "" : "s"} (fleetctl director route on ${refused.key})`,
            );
            causes.add(`route-off:${refused.key}`);
            continue;
          }
          const login = input.login(m.def.name, r.class);
          if (login !== undefined && !login.signedIn) {
            note(
              login.unchecked === true
                ? `${r.class} on ${m.def.name} waits for its first login check`
                : `${r.class} signed out on ${m.def.name} (${login.detail})`,
            );
            if (login.unchecked === true) pending = true;
            else causes.add(`login:${r.class}`);
            continue;
          }
          if (r.slot === "cloud") {
            const cap = def.caps[r.class];
            if (cap === undefined || cap === 0) {
              causes.add(`no-cap:${r.class}`);
            } else if (slotPossible(m, r.slot)) open = true;
            if (cap === undefined) {
              note(`${r.class} has no cap`);
              continue;
            }
            const have = totals[r.class] ?? 0;
            if (have >= cap) {
              note(`${r.class} at its cap (${have} of ${cap})`);
              continue;
            }
          } else if (slotPossible(m, r.slot)) open = true;
          const space = room(m, r.slot, round);
          if (!space.ok) {
            note(space.why);
            continue;
          }
          const passed =
            notes.length === 0 ? "" : `; passed over: ${notes.join("; ")}`;
          const capText =
            r.slot === "cloud"
              ? `, ${r.class} ${(totals[r.class] ?? 0) + 1} of ${def.caps[r.class] === Number.POSITIVE_INFINITY ? "no limit" : def.caps[r.class]}`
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
          if (r.slot === "cloud") {
            totals[r.class] = (totals[r.class] ?? 0) + 1;
            const mk =
              task.modelClass === r.class
                ? modelCapKey(def, r.class, task.model)
                : undefined;
            if (mk !== undefined) modelTotals[mk] = (modelTotals[mk] ?? 0) + 1;
          }
          if (round === 2) extraGiven.add(m.def.name);
          break;
        }
      }
      if (placed !== undefined) break;
    }
    if (placed !== undefined) starts.push(placed);
    else {
      if (!matched && task.machine !== undefined)
        causes.add(
          systemWord(task.machine) !== undefined &&
            machines.some((m) => m.system === undefined)
            ? `system:${task.machine}`
            : `no-machine:${task.machine}`,
        );
      // No machine can take it as things are: nothing is open but for a cap or a slot, and no first
      // login check is still to come.
      const stuck = !open && !pending;
      if (
        task.noFallback === true &&
        task.namesClass === undefined &&
        def.fallback !== undefined
      )
        note(
          `a build or review Task never takes the local fallback route (${def.fallback.class}), so it waits for a cloud place`,
        );
      skips.push({
        task,
        why:
          notes.length === 0
            ? "no machine has room"
            : `no room: ${notes.join("; ")}`,
        ...(stuck ? { cause: [...causes].sort().join("+") || "no-slot" } : {}),
      });
    }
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
  /** Per model-cap key of the charter (`claude-code.opus`), all machines together. */
  modelTotals: Record<string, number>;
} {
  const perMachine = new Map<string, Record<SlotKind, number>>();
  for (const m of def.machines) perMachine.set(m.name, { cloud: 0, local: 0 });
  const classTotals: Record<string, number> = {};
  const modelTotals: Record<string, number> = {};
  for (const t of terminals) {
    if (t.state === "finished" || agentMissing(t)) continue;
    const cls = t.labels?.[CLASS_LABEL];
    if (cls === undefined || cls === "") continue;
    classTotals[cls] = (classTotals[cls] ?? 0) + 1;
    const mk = modelCapKey(def, cls, modelOf(t));
    if (mk !== undefined) modelTotals[mk] = (modelTotals[mk] ?? 0) + 1;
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
  return { perMachine, classTotals, modelTotals };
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
    // This machine under another of the fleet's names for it (task P30.SS2.SH4.T18): only the words say so. It is
    // still unavailable, so what starts where stays as it was.
    if (core === undefined)
      return {
        ...base,
        unavailable:
          sameMachine(d.name, self) || sameMachine(coreName(d), self)
            ? `is named "${d.name}" in the charter and "${self}" to the Director, so it gets nothing new`
            : "is not in herdr-core's machine list",
      };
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

/** What a template runs on: its own class and model, or the step of its route record (`onRoute`). */
export interface TemplateModel {
  class: string;
  model: string;
  onRoute?: true;
}

/** The class and model of an agent template of a project (its own, else the built-in ones). */
function templateModelOf(
  root: string,
  slug: string,
  /** The Task was prepared with a model, so the template's own class and model stand, not its route record's. */
  prepared = false,
): TemplateModel | undefined {
  try {
    const t = loadTemplates({ repoRoot: root }).find((x) => x.slug === slug);
    if (t === undefined) return undefined;
    const own = toAgentTemplate(t);
    const a = prepared ? own : onItsRoute(own, root);
    return {
      class: a.class,
      model: a.model,
      ...(a.route === undefined ? {} : { onRoute: true as const }),
    };
  } catch {
    return undefined;
  }
}

/** Whether an agent template is a reviewer's: dispatch knows one by the same word (src/dispatch-template.ts). */
function isReview(root: string, slug: string | undefined): boolean {
  if (slug === undefined) return false;
  try {
    const t = loadTemplates({ repoRoot: root }).find((x) => x.slug === slug);
    const title = t === undefined ? "" : toAgentTemplate(t).title;
    return /review/i.test(`${slug} ${title}`);
  } catch {
    return /review/i.test(slug);
  }
}

/**
 * The Director's ready Tasks of one plan: `todo` (or in backlog and authorized by the owner), dependencies
 * done, nobody assigned, not held, not a REA task, and no live agent on it already.
 */
export function readyForDirector(
  plan: Parameters<typeof readyTasksFor>[0],
  spacedock: string,
  root: string,
  live: (task: string) => boolean,
  /** The model of an agent template by slug, and its class; default: read from the project's templates. */
  templateOf: (slug: string, prepared: boolean) => TemplateModel | undefined = (
    slug,
    prepared,
  ) => templateModelOf(root, slug, prepared),
): ReadyTask[] {
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const now = (i: PlanItem) => isAuthorized(i) && i.authorized?.first === true;
  const place = new Map(
    plan.items.some(now) ? planOrder(plan.items).map((i, n) => [i.id, n]) : [],
  );
  const asked: Plan = {
    ...plan,
    items: plan.items.map((i) =>
      i.status === "backlog" && isAuthorized(i) ? { ...i, status: "todo" } : i,
    ),
  };
  return readyTasksFor(asked)
    .filter(
      (i) =>
        (i.assignee === undefined || i.assignee === "") &&
        i.hold === undefined &&
        i.kind !== "rea" &&
        !live(i.id),
    )
    .map((i) => {
      const tpl =
        i.agent === undefined
          ? undefined
          : templateOf(i.agent, i.prepared?.model !== undefined);
      // A step of a route record is the model asked for: the Task waits for it, at its cap too (task P29.SS4.SH1.T1).
      const asked =
        tpl === undefined
          ? undefined
          : tpl.onRoute === true
            ? tpl.model
            : i.prepared?.model;
      // A model belongs to its template's class, so a Task prepared with one goes to no other.
      const cls =
        namedClassOf(i) ?? (asked === undefined ? undefined : tpl?.class);
      const its = asked !== undefined && cls === tpl?.class ? asked : undefined;
      // One that starts on a copy of an agent's conversation runs on that agent's program and model (P33.SS1.SH2.T3).
      const copy = copyOrder(i);
      const same = copy?.fresh === undefined ? copy : undefined;
      // Only a scout that reviews nothing may run on the fallback's local model unasked (T44).
      const noFallback = !startsAsScout(root, i) || isReview(root, i.agent);
      return {
        ...(noFallback ? { noFallback: true as const } : {}),
        ...(tpl === undefined
          ? {}
          : { model: its ?? tpl.model, modelClass: tpl.class }),
        ...(its === undefined ? {} : { askedModel: its }),
        spacedock,
        root,
        id: i.id,
        title: i.title,
        priority: countedPriority(plan, i, byId).priority,
        ...(cls === undefined ? {} : { namesClass: cls }),
        ...(same?.class === undefined
          ? {}
          : {
              namesClass: same.class,
              model: same.model,
              modelClass: same.class,
              askedModel: same.model,
            }),
        ...(i.machine === undefined ? {} : { machine: i.machine }),
        ...(isAuthorized(i) ? { authorized: true as const } : {}),
        ...(now(i)
          ? {
              first: {
                at: i.authorized?.at as string,
                place: place.get(i.id) ?? 0,
              },
            }
          : {}),
      };
    });
}

// ---------------------------------------------------------------------------
// What an authorized Task waits for (task P30.SS1.SH1.T109), in words that follow "Waits for". They change only when the
// reason does, so no count or amount of memory is in them: each change is a write of the plan.

const named = (plan: Plan, id: string): string => {
  const title = plan.items.find((i) => i.id === id)?.title;
  return title === undefined ? id : `${id} "${title}"`;
};
const several = (words: string[], last = "and"): string =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;

/** The Tasks among `others` that change a file of `files`, or undefined when none does. */
function sharesWith(
  plan: Plan,
  task: string,
  files: readonly string[],
  others: readonly ActiveTask[],
): string | undefined {
  const parts = others.flatMap((a) => {
    const same = a.files.filter((f) => files.some((m) => sameFiles(m, f)));
    return a.task === task || same.length === 0
      ? []
      : [`${named(plan, a.task)}, which changes ${fewFiles(same, 3)} too`];
  });
  return parts.length === 0 ? undefined : several(parts);
}

/** Why a Task that could be started otherwise is not ready: it is blocked, comes after another, or somebody has it. */
function notReady(plan: Plan, i: PlanItem): string | undefined {
  if (i.status === "blocked")
    return `unblocking: it is blocked${i.blocked_reason === undefined ? "" : ` (${i.blocked_reason})`}`;
  const after = (i.after ?? []).filter((id) => {
    const t = plan.items.find((x) => x.id === id);
    return t !== undefined && t.status !== "done";
  });
  if (after.length > 0) return several(after.map((id) => named(plan, id)));
  if (i.assignee !== undefined && i.assignee !== "")
    return `${i.assignee}, who has it`;
  return undefined;
}

const STANDING_TASK_DESC = /^The standing Task\b/;

/** Whether a Task is a standing Task that never gets an agent (docs publish, lesson scan). */
export function isStandingTask(item: PlanItem, plan?: Plan): boolean {
  if (STANDING_TASK_DESC.test(item.desc.trim())) return true;
  if (item.title !== DOCS_TASK_TITLE && item.title !== SCAN_TASK_TITLE)
    return false;
  const parent = plan?.items.find((i) => i.id === item.parent);
  return parent?.title === OWNER_DECISIONS_TITLE;
}

/** Whether a Task is already at work: doing, review, done, or with a live terminal. */
function isAtWork(item: PlanItem, isLive = false): boolean {
  return (
    isLive ||
    item.status === "doing" ||
    item.status === "review" ||
    item.status === "done"
  );
}

/** What the First Mate has to add before a Task can start, or undefined when nothing is missing. */
function missingWords(
  item: PlanItem,
  plan?: Plan,
  isLive = false,
): string | undefined {
  if (isStandingTask(item, plan) || isAtWork(item, isLive)) return undefined;
  const lacks = [
    ...(taskFiles(item.desc) === undefined ? ["file list"] : []),
    ...(hasTrySteps(item) ? [] : ["try-it steps"]),
  ];
  return lacks.length === 0 ? undefined : several(lacks);
}

/** How to add only what is missing from a Task. */
function missingFix(id: string, missing: string): string {
  return [
    ...(missing.includes("file list")
      ? [`with fleetctl plan set ${id} --files "<file or folder>, ..."`]
      : []),
    ...(missing.includes("try-it steps")
      ? ["in its description, Try it: 1. <step>"]
      : []),
  ].join(" and, ");
}

/** A skip of the planner in plain words. */
function placeWords(k: Skip): string {
  if (k.cause === undefined) {
    if (k.why.includes("is at its model cap"))
      return `room for another ${k.task.model} agent`;
    return k.why.includes("first login check")
      ? "the first sign-in check of a machine"
      : "room for an agent";
  }
  return several(
    k.cause.split("+").map((c) => {
      const at = c.indexOf(":");
      const what = c.slice(at + 1);
      switch (at < 0 ? c : c.slice(0, at)) {
        case "login":
          return `${what} to be signed in`;
        case "machine":
          return `${what} to take work again`;
        case "route-off":
          return `the route ${what} to be turned on`;
        case "no-cap":
          return `a limit for ${what} in the charter`;
        case "no-machine":
          return `the machine ${what}, which the charter does not name`;
        case "system":
          return `a machine that says it runs ${what}`;
        default:
          return "a machine that may run it";
      }
    }),
    "or",
  );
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
  refuseRealWrite(file, "the real fleet home");
  writeFileSync(file, `${JSON.stringify(book, null, 2)}\n`);
}

/** The classes whose login has a real check here. */
export const CHECKED_CLASSES = ["claude-code", "antigravity"] as const;

/** Runs a program; resolves with its exit code and output (null code when it timed out). */
export type RunProgram = (
  argv: string[],
  timeoutMs: number,
  opts?: { env?: Record<string, string> },
) => Promise<{ code: number | null; out: string }>;

export const runProgram: RunProgram = (argv, timeoutMs, opts) =>
  new Promise((resolve) => {
    let out = "";
    let done = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(argv[0] as string, argv.slice(1), {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        ...(opts?.env === undefined
          ? {}
          : { env: { ...process.env, ...opts.env } }),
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

/** Runs a fleetctl command on another machine, by that machine's own fleetctl. */
export const fleetctlOnMachine = (
  core: string,
  args: string[],
): Promise<{ code: number | null; out: string }> =>
  runProgram([...selfCommand(), "--fleet", core, ...args], 120_000);

/** The number of the message that carries a request id, when it is still to be handled. */
const lineOf = (
  messages: readonly { num: number; request: string; handled?: boolean }[],
  request: string,
): number | undefined =>
  messages.find((m) => m.request === request && m.handled !== true)?.num;

/**
 * The core name of the other machine whose Director holds a question, from its id; undefined when it is this
 * machine's own, or an id from before ids named a machine.
 */
export function questionHolder(
  id: string,
  fleetHome: string,
  self: string = thisSector({ fleetHome }),
): string | undefined {
  const named = machineOfQuestion(id);
  if (named === undefined || named === questionMachine(self)) return undefined;
  const low = id.toLowerCase();
  if (readQuestions(fleetHome).some((q) => q.id.toLowerCase() === low))
    return undefined;
  for (const s of listSpacedocks({ fleetHome })) {
    if (!s.exists || s.status === "paused") continue;
    let def: DirectorDef | undefined;
    try {
      def = loadCharter(s.path).charter.director;
    } catch {
      continue; // not a readable charter: the next spacedock
    }
    if (def === undefined) continue;
    const m = def.machines.find((x) => questionMachine(x.name) === named);
    if (m === undefined) break;
    return isSelfMachine(m, self) ? undefined : coreName(m);
  }
  return named;
}

/** Finds a program: its full path (null when nowhere) and the PATH to run it with. */
export type FindLoginProgram = (program: string) => {
  path: string | null;
  pathEnv: string;
};

/**
 * Finds a program as dispatch does (src/adapters.ts): this PATH first, then the login shell's
 * PATH and the install folders (bug B21: a Mac core started by launchd has only the system PATH).
 */
export const findLoginProgram: FindLoginProgram = (program) => {
  const found = findProgram(program);
  return { path: Bun.which(program) ?? found.path, pathEnv: found.pathEnv };
};

/**
 * The real login checks on this machine: `claude auth status --json` must say `loggedIn: true`;
 * `fleetctl signin antigravity --check --json` must say `signedIn: true` (agy answers a prompt).
 * claude is found the way dispatch finds it, so the check fails only when a real start would
 * (task P10.SS1.SH1.T173).
 */
export async function checkLoginsHere(
  run: RunProgram = runProgram,
  now: () => Date = () => new Date(),
  find: FindLoginProgram = findLoginProgram,
): Promise<Record<string, LoginResult>> {
  const out: Record<string, LoginResult> = {};
  const where = find("claude");
  let claudeIn = false;
  let claudeWhy = "";
  if (where.path === null) {
    claudeWhy = `the claude program was not found (searched ${where.pathEnv})`;
  } else {
    const claude = await run([where.path, "auth", "status", "--json"], 30_000, {
      env: { PATH: where.pathEnv },
    });
    try {
      const j = JSON.parse(claude.out);
      claudeIn = j?.loggedIn === true;
      claudeWhy = claudeIn
        ? `claude auth status: loggedIn (${j.authMethod ?? "?"})`
        : "claude auth status: loggedIn false";
    } catch {
      claudeWhy =
        claude.code === 127
          ? `the claude program at ${where.path} could not start`
          : `claude auth status ended with ${claude.code ?? "a time-out"}: ${lastLine(claude.out)}`;
    }
  }
  out["claude-code"] = {
    signedIn: claudeIn,
    detail: claudeWhy,
    at: now().toISOString(),
  };

  const agy = await run(
    [...selfCommand(), "signin", "antigravity", "--check", "--json"],
    60_000,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(lastLine(agy.out));
  } catch {
    parsed = undefined;
  }
  out.antigravity = agyLoginResult(
    parsed,
    `fleetctl signin antigravity --check ended with ${agy.code ?? "a time-out"}: ${lastLine(agy.out)}`,
    now().toISOString(),
  );
  return out;
}

/**
 * The Antigravity login result from `fleetctl signin antigravity --check --json` (task P10.SS1.SH1.T229). Only the
 * owner's store decides: `signed-out` and `unreachable` hold AGY work back; `unknown` (a store not readable from
 * where the check ran) does not, since a worker that truly cannot sign in fails fast with no browser. An answer
 * with no `state` came from an older fleetctl that judged by the worker file alone, which is no evidence: it is
 * recorded as unknown, never as signed out.
 */
export function agyLoginResult(
  j: unknown,
  failed: string,
  at: string,
): LoginResult {
  const o = (j ?? {}) as Record<string, unknown>;
  const state = typeof o.state === "string" ? o.state : undefined;
  const detail = typeof o.detail === "string" ? o.detail : undefined;
  if (j === undefined || typeof j !== "object" || j === null)
    return { signedIn: true, state: "unknown", detail: failed, at };
  if (state === undefined)
    return {
      signedIn: true,
      state: "unknown",
      detail: `an older fleetctl judged by the worker file alone (${detail ?? "no detail"}); not used`,
      at,
    };
  return {
    signedIn: state !== "signed-out" && state !== "unreachable",
    state,
    detail: detail ?? state,
    at,
  };
}

/** Why a machine's login check gave no result; `olderBuild` when its fleetctl lacks the command. */
export interface LoginCheckError {
  error: string;
  olderBuild?: true;
}

export const OLDER_BUILD_REASON =
  "runs an older fleetctl without 'director login-check'; update fleetctl there";

/** The real checks of another machine, run there by its own fleetctl. */
export async function checkLoginsOn(
  core: string,
  run: RunProgram = runProgram,
): Promise<Record<string, LoginResult> | LoginCheckError> {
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
  // A fleetctl that does not know the command answers with its usage and exit code 1
  // (one without `director` at all, or one whose `director` has no `login-check`).
  if (r.code === 1 && /usage:|unknown command/i.test(r.out))
    return { error: OLDER_BUILD_REASON, olderBuild: true };
  return {
    error: `fleetctl --fleet ${core} director login-check ended with ${r.code ?? "a time-out"}: ${lastLine(r.out)}`,
  };
}

/**
 * The folder another machine registered for a project, read there: `fleetctl --fleet <core>
 * spacedock ls --json`. Never guessed from this machine's path: the ROG keeps FleetCommand at
 * C:\Code\GitHub\FleetCommand, not ~/FleetCommand (task P10.SS1.SH1.T169).
 */
export async function spacedockRootOn(
  core: string,
  spacedock: string,
  run: RunProgram = runProgram,
): Promise<{ root: string } | { error: string }> {
  const r = await run(
    [...selfCommand(), "--fleet", core, "spacedock", "ls", "--json"],
    60_000,
  );
  let list: unknown;
  const from = r.out.indexOf("[");
  const to = r.out.lastIndexOf("]");
  try {
    list = from >= 0 && to > from ? JSON.parse(r.out.slice(from, to + 1)) : [];
  } catch {
    list = undefined;
  }
  if (r.code !== 0 || !Array.isArray(list))
    return {
      error: `could not read ${core}'s projects: fleetctl --fleet ${core} spacedock ls ended with ${r.code ?? "a time-out"}${lastLine(r.out) === "" ? "" : `: ${lastLine(r.out)}`}`,
    };
  const want = spacedock.toLowerCase();
  const hit = (list as { name?: unknown; path?: unknown; exists?: unknown }[])
    .filter((e) => e && typeof e === "object")
    .find((e) => String(e.name ?? "").toLowerCase() === want);
  if (hit === undefined || typeof hit.path !== "string" || hit.path === "")
    return {
      error: `${core} has no project named ${spacedock} registered (fleetctl --fleet ${core} spacedock ls)`,
    };
  if (hit.exists === false)
    return {
      error: `${core} has ${spacedock} registered at ${hit.path}, but that folder is missing there`,
    };
  return { root: hit.path };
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
  /** Machine -> a plain reason its login check cannot run there (an older fleetctl). */
  loginTrouble: Map<string, string>;
  /** Core name -> its operating system, once it answered. */
  systems?: Map<string, SectorOs>;
}

/** Fill in each charter machine's operating system; one that does not answer is asked again on a later pass. */
async function learnSystems(
  rt: DirectorRuntime,
  machines: MachineState[],
  self: string,
  deps: DirectorDeps,
): Promise<void> {
  rt.systems ??= new Map();
  const systems = rt.systems;
  const ask = async (core: string, here: boolean) => {
    if (deps.systemOf !== undefined) return deps.systemOf(core);
    if (here) return sectorSystem(process.platform);
    const answer = (await askFleetctl(
      async (cmd, args) => {
        const r = await runProgram([cmd, ...args], 60_000);
        return { code: r.code ?? 1, output: r.out };
      },
      core,
      ["sector", "here", "--json"],
    )) as { os?: unknown } | undefined;
    return answer?.os === undefined ? undefined : osOfHere(answer.os);
  };
  for (const m of machines) {
    const core = coreName(m.def);
    let system = systems.get(core);
    if (system === undefined) {
      const here = isSelfMachine(m.def, self);
      // Asking a machine that is away only waits for the time limit.
      if (!here && m.unavailable !== undefined && deps.systemOf === undefined)
        continue;
      system = await ask(core, here).catch(() => undefined);
      if (system !== undefined) systems.set(core, system);
    }
    if (system !== undefined) m.system = system;
  }
}

const sectorSystem = (platform: string): SectorOs =>
  platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";

export function createDirectorRuntime(): DirectorRuntime {
  return {
    failedAt: new Map(),
    skipNoted: new Map(),
    loginCheckedAt: new Map(),
    loginRunning: new Set(),
    loginTrouble: new Map(),
  };
}

export interface StartRequest {
  start: Start;
  /** herdr-core's name for the machine; undefined when it is this one. */
  core?: string;
  /** The project's folder on that machine, as it registered it; set for a start on another machine. */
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
  ) => Promise<Record<string, LoginResult> | LoginCheckError>;
  /** The folder another machine registered for a project; default `spacedockRootOn`. */
  rootOn?: (
    core: string,
    spacedock: string,
  ) => Promise<{ root: string } | { error: string }>;
  /** A charter machine's operating system, by its core name; default: this one's own, or `sector here` there. */
  systemOf?: (core: string) => Promise<SectorOs | undefined>;
  /** Delivers a line to the Orchestrator and rejects when it could not; default: its team chat, here or on its machine. */
  tellOrchestrator?: (line: string) => Promise<void>;
  /** Free memory here, GB. */
  freeGb?: () => Promise<number | undefined>;
  /** Free memory on another machine, GB, read there by its own fleetctl; undefined when it did not answer. */
  freeGbOn?: (core: string) => Promise<number | undefined>;
  /** Wait for login checks before planning (tests and `fleetctl director pass`); the watcher does not. */
  awaitLogins?: boolean;
  /** A worker's screen text (task P10.SS1.SH1.T178); unset, no worker is checked for time-outs. */
  readScreen?: (address: string) => Promise<string>;
  /** Close a worker and its terminal; unset, a timed-out worker is only noted, not moved. */
  closeWorker?: (address: string) => Promise<void>;
  /** Put a Task back to `todo` with nobody on it, so it can start again on a cloud route. */
  releaseTask?: (root: string, id: string) => Promise<void>;
  /** Runs a fleetctl command on another machine; default `fleetctlOnMachine`. */
  fleetctlOn?: (
    core: string,
    args: string[],
  ) => Promise<{ code: number | null; out: string }>;
  /**
   * Puts a question's line in the inbox of the First Mate on a machine (task P28.SS1.SH1.T2) and rejects when it
   * could not; default: this machine's inbox, or another machine's through its own fleetctl.
   */
  tellFirstMate?: (
    target: Tried,
    q: DirectorQuestion,
  ) => Promise<{ root: string; inbox: string; num: number }>;
  /** Clears a question's line, once it is answered or closed; default: an inbox acknowledge there. */
  clearTold?: (line: Told | Tried, q: DirectorQuestion) => Promise<void>;
  /** Tells the First Mate about a Task blocked with no recorded reason; default: a wake in the fleet home's queue. */
  raise?: (spacedock: string, task: string, line: string) => void;
  /** Types a line into an orchestrator's terminal while it is idle, and says whether it did (task P28.SS4.SH1.T1). */
  wakeAgent?: (terminal: Terminal, line: string) => Promise<boolean>;
  log?: (line: string) => void;
  /** Told what becomes of each authorized Task, once it is decided and before the first start, which takes a minute. */
  planned?: (words: readonly AuthorizedWord[]) => void;
  /** Puts one line in the owner's chat (task P10.SS1.SH1.T185); default: the FleetCommand spacedock's chat. */
  postOwner?: (line: string) => Promise<void>;
}

/** What a pass did with one authorized Task: `words` say where it starts, or follow "waits for". */
export interface AuthorizedWord {
  spacedock: string;
  id: string;
  state: "started" | "starting" | "waits";
  words: string;
}

export interface PassResult {
  /** What was done with each authorized Task that was looked at (task P33.SS1.SH2.T2). */
  authorized?: AuthorizedWord[];
  /** The charter `[director]` used, and which spacedock it came from. */
  from?: string;
  started: Start[];
  failed: { start: Start; error: string }[];
  skips: Skip[];
  machines: MachineState[];
  /** Each model cap of the charter and how many agents of that model run now. */
  modelCaps?: { key: string; cap: number; running: number }[];
  /** Each class cap of the charter and how many agents of that class run now, all machines together (task P27.SS2.SH1.T4). */
  classCaps?: { class: string; cap: number; running: number }[];
  /** The owner's main computer, when the charter names one. */
  primary?: string;
  /** Why nothing was planned at all. */
  idle?: string;
  /** Blocked Tasks set to todo because what they waited on is gone (task P10.SS1.SH1.T172). */
  unblocked: Unblocked[];
  /** Tasks blocked with no recorded reason, raised to the First Mate this pass. */
  raised: Raised[];
  /**
   * The questions held for the Orchestrator this pass (task P28.SS1.SH1.T2): one for each cause that kept a Task
   * from every machine for longer than `director_wait_minutes`. In a dry run, the ones that would be asked.
   */
  asked: Asked[];
  /** Tasks no machine can take as things are: how long so far, and the question that covers each. */
  waiting?: WaitingFor[];
  /** Questions closed this pass because no Task waits on their cause any more. */
  closedQuestions?: string[];
  /** The charter's `director_wait_minutes`. */
  waitMinutes?: number;
  /** Who was woken this pass to prepare Tasks that stood ready too long (task P28.SS4.SH1.T1). */
  prepareWakes?: PrepareWake[];
}

/** The `[director]` of the first registered spacedock whose charter has one, with the spacedocks that opt in. */
export function directorSettings(
  fleetHome: string,
  now: number = Date.now(),
): {
  def?: DirectorDef;
  from?: string;
  docks: { name: string; root: string; charter: Charter }[];
  /** Every active project, whose blocked Tasks each pass reviews (task P10.SS1.SH1.T172). */
  review: { name: string; root: string }[];
  /** Timed overrides whose time passed: already removed from their charter, still to be logged. */
  ended: { root: string; override: ExpiredOverride }[];
} {
  let def: DirectorDef | undefined;
  let from: string | undefined;
  const docks: { name: string; root: string; charter: Charter }[] = [];
  const review: { name: string; root: string }[] = [];
  const ended: { root: string; override: ExpiredOverride }[] = [];
  for (const s of listSpacedocks({ fleetHome })) {
    // Nothing is started or reviewed in a paused project, nor in one still being made, registered or removed.
    if (!s.exists || (s.status !== undefined && s.status !== "active"))
      continue;
    let charter: Charter;
    try {
      // An override past its time goes out of the charter file before the charter is read (T2).
      for (const override of removeExpiredOverrides(charterFile(s.path), now))
        ended.push({ root: s.path, override });
    } catch {
      // an unreadable charter is reported by the load below
    }
    try {
      charter = loadCharter(s.path).charter;
    } catch {
      continue;
    }
    const name = spacedockNameOf(charter, s.path, PLAT.platform);
    review.push({ name, root: s.path });
    if (charter.director === undefined) continue;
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
    review,
    ended,
  };
}

/** Whether a project has a Task the owner authorized that is not done. */
function hasAuthorized(root: string): boolean {
  try {
    const plan = readPlan(root);
    return (plan?.items ?? []).some(
      (i) => i.status !== "done" && isAuthorized(i) && !isStandingTask(i, plan),
    );
  } catch {
    return false; // unreadable now: the next pass asks again
  }
}

/** How often the First Mate is told again of an authorized Task that lacks its file list or try-it steps. */
const RETELL_MS = 30 * 60_000;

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

/**
 * Default start: `fleetctl [--fleet <machine>] dispatch <task> --root <dir> --class <c> [--model <m>]`.
 * On another machine `<dir>` is the folder that machine registered (`req.root`), never one guessed here.
 */
export function dispatchArgv(req: StartRequest, _fleetHome: string): string[] {
  const { start } = req;
  if (req.core !== undefined && (req.root === undefined || req.root === ""))
    throw new Error(
      `a start on ${req.core} needs the folder ${req.core} registered for ${start.task.spacedock}`,
    );
  const root = req.core === undefined ? start.task.root : (req.root as string);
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
          if ((r as LoginCheckError).olderBuild === true)
            rt.loginTrouble.set(name, r.error as string);
          else rt.loginTrouble.delete(name);
          deps.log?.(`director: login check of ${name} failed: ${r.error}`);
          return;
        }
        rt.loginTrouble.delete(name);
        // A machine on an older fleetctl answers from the worker file alone: no evidence either way.
        if (r.antigravity !== undefined && r.antigravity.state === undefined)
          r.antigravity = agyLoginResult(r.antigravity, "", r.antigravity.at);
        const book = readLoginBook(fleetHome);
        book.machines[name] = { ...book.machines[name], ...r };
        writeLoginBook(fleetHome, book);
        const agy = r.antigravity;
        if (agy !== undefined && warrantsNotice(agy.state)) {
          try {
            await noticeAgySignedOut(
              fleetHome,
              name,
              { state: agy.state, detail: agy.detail },
              new Date(now),
              deps.postOwner ?? ((line) => postOwnerLine(fleetHome, line)),
            );
          } catch (e) {
            deps.log?.(
              `director: could not tell the owner ${name} is signed out of antigravity: ${e instanceof Error ? e.message : e}`,
            );
          }
        }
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
 * A local worker whose model timed out twice is moved to a cloud route (task P10.SS1.SH1.T178):
 * its terminal is closed, its Task goes back to `todo`, the Task is remembered as cloud-only and a
 * note says why. Needs `readScreen` and `closeWorker`; without them nothing is checked.
 */
async function moveTimedOutWorkers(
  terminals: readonly Terminal[],
  docks: readonly { name: string; root: string }[],
  cloudOnly: Set<string>,
  fleetHome: string,
  deps: DirectorDeps,
): Promise<void> {
  if (deps.readScreen === undefined || deps.closeWorker === undefined) return;
  let changed = false;
  for (const t of terminals) {
    if (t.state === "finished" || t.labels?.[ROUTE_LABEL] !== "local") continue;
    const id = t.labels?.[LABEL_TASK];
    const dock = docks.find((d) => d.name === t.labels?.[LABEL_SPACEDOCK]);
    if (id === undefined || dock === undefined) continue;
    let count = 0;
    try {
      count = countFetchTimeouts(await deps.readScreen(t.address));
    } catch {
      continue;
    }
    if (!shouldMoveToCloud(count)) continue;
    const key = `${dock.name}#${id}`;
    try {
      await deps.closeWorker(t.address);
      await (deps.releaseTask ?? releaseTaskDefault)(dock.root, id);
    } catch (e) {
      deps.log?.(
        `director: moving ${id} off the local route failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      continue;
    }
    cloudOnly.add(key);
    changed = true;
    await note(
      dock.root,
      SUPERVISOR_SKIPPED_KIND,
      {
        task: id,
        why: `its local model timed out ${count} times (fetch time-out), so it was moved to a cloud route`,
      },
      fleetHome,
    );
    deps.log?.(
      `director: ${id} moved to a cloud route after ${count} local time-outs`,
    );
  }
  if (changed) writeCloudOnly(fleetHome, cloudOnly);
}

async function releaseTaskDefault(root: string, id: string): Promise<void> {
  await setItem(root, id, { status: "todo", assignee: "" });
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
  const settings = directorSettings(fleetHome, now);
  const { from, review } = settings;
  // An override that ended is already out of the charter; the log says the normal value applies again.
  for (const { root, override: e } of settings.ended)
    await note(
      root,
      SUPERVISOR_OVERRIDE_ENDED_KIND,
      {
        target: e.target,
        value: valueWords(e.value),
        until: e.until,
        why: `override of ${e.target} to ${valueWords(e.value)} (${e.why}) ended at ${e.until}; removed from the charter, the normal value applies again`,
      },
      fleetHome,
    );
  if (settings.def === undefined)
    return {
      started: [],
      failed: [],
      skips: [],
      machines: [],
      idle: "no charter has a [director] table",
      unblocked: [],
      raised: [],
      asked: [],
    };

  // A Task that came from another machine under a press of Start work takes it here (task P30.SS2.SH1.T18).
  if (o.dryRun !== true)
    for (const root of new Set(
      [...settings.docks, ...review].map((d) => d.root),
    )) {
      try {
        const plan = readPlan(root);
        const at = new Date(now).toISOString();
        if (
          plan !== undefined &&
          spreadGo(plan, goFromMarks(plan), at) !== plan
        )
          await giveGo(root, { planNow: () => new Date(now) });
      } catch (e) {
        deps.log?.(
          `director: could not give the Tasks of ${root} their go: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }

  // Where automatic starts are off, only what the owner authorized starts (task P30.SS1.SH1.T109).
  const docks: { name: string; root: string; byWord?: true }[] = [
    ...settings.docks,
    ...review
      .filter(
        (r) =>
          !settings.docks.some((d) => d.root === r.root) &&
          hasAuthorized(r.root),
      )
      .map((r) => ({ ...r, byWord: true as const })),
  ];

  // The timed overrides still in force change the numbers used below, never the charter's own values.
  const def = applyOverrides(settings.def, now, SHIP_CLASSES);

  const listed = await deps.list();
  const { perMachine, classTotals, modelTotals } = countRunning(
    listed.terminals,
    def,
    self,
  );
  const modelCaps = Object.entries(def.model_caps).map(([key, cap]) => ({
    key,
    cap,
    running: modelTotals[key] ?? 0,
  }));
  const classCaps = Object.entries(def.caps).map(([cls, cap]) => ({
    class: cls,
    cap,
    running: classTotals[cls] ?? 0,
  }));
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
  // No more local workers than the servers were measured able to answer in time.
  const capacity = readCapacity(fleetHome);
  for (const m of machines) {
    const c = measuredSlots(capacity, m.def.name);
    if (c !== undefined) m.localCap = c;
  }
  const cloudOnly = readCloudOnly(fleetHome);
  if (!o.dryRun)
    await moveTimedOutWorkers(
      listed.terminals,
      docks,
      cloudOnly,
      fleetHome,
      deps,
    );

  if (!o.dryRun)
    await refreshLogins(def, rt, fleetHome, self, now, machines, deps);
  const book = readLoginBook(fleetHome);

  // Blocked Tasks first (task P10.SS1.SH1.T172), so one whose reason is gone can start in this same pass.
  const charterOf = (name: string) =>
    def.machines.find((m) => namesMachine(m, name));
  const { unblocked, raised } = await reviewBlockedTasks(
    review,
    fleetHome,
    {
      signedIn: (machine, cls) => {
        const r = book.machines[charterOf(machine)?.name ?? machine]?.[cls];
        return r === undefined || r.unchecked === true ? undefined : r.signedIn;
      },
      machineUp: (machine) => {
        const m = charterOf(machine);
        if (m !== undefined)
          return (
            machines.find((s) => s.def.name === m.name)?.unavailable ===
            undefined
          );
        const core = listed.machines.find(
          (c) => c.name.toLowerCase() === machine.toLowerCase(),
        );
        return core === undefined ? undefined : core.state === "connected";
      },
      note: (root, kind, data) => note(root, kind, data, fleetHome),
      raise:
        deps.raise ??
        ((spacedock, task, line) => {
          enqueueWake(wakeQueuePaths(fleetHome), {
            id: `blocked-unrecorded-${spacedock}-${task}`,
            ts: new Date(now).toISOString(),
            spacedock,
            state: "blocked",
            line,
            reason: "terminal-verb",
          });
        }),
      ...(deps.log === undefined ? {} : { log: deps.log }),
    },
    { dryRun: o.dryRun === true },
  );
  // A machine whose logins have never been checked gets nothing yet: otherwise the local route,
  // which has no login check, would jump ahead of the cloud routes in the watcher's first minute.
  for (const m of machines)
    if (m.unavailable === undefined && book.machines[m.def.name] === undefined)
      m.unavailable =
        rt.loginTrouble.get(m.def.name) ?? "waits for its first login check";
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
      unblocked,
      raised,
      asked: [],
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
  const unprepared: ReadyTask[] = [];
  const unplanned: Skip[] = [];
  const unread: { name: string; root: string }[] = [];
  const plans = new Map<string, Plan>();
  // What each authorized Task waits for, by project folder; undefined: nothing, it starts.
  const said = new Map<string, Map<string, Waits | undefined>>();
  const say = (root: string, id: string, waits: Waits | undefined) => {
    const of = said.get(root) ?? new Map<string, Waits | undefined>();
    said.set(root, of.set(id, waits));
  };
  /** Writes what changed; a plan that cannot be written now is written on a later pass. */
  const writeSaid = async () => {
    for (const [root, of] of said) {
      const items = plans.get(root)?.items ?? [];
      const news = new Map(
        [...of].filter(
          ([id, w]) =>
            items.find((i) => i.id === id)?.authorized?.waits !== waitsText(w),
        ),
      );
      if (o.dryRun === true || news.size === 0) continue;
      try {
        await sayWaits(root, news, { planNow: () => new Date(now) });
      } catch (e) {
        deps.log?.(
          `director: could not write what ${[...news.keys()].join(", ")} wait for: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  };
  for (const d of docks) {
    let plan: ReturnType<typeof readPlan>;
    try {
      plan = readPlan(d.root);
    } catch {
      // Nothing is known of its Tasks this pass: what is held about them is left as it is.
      unread.push({ name: d.name, root: d.root });
      continue;
    }
    if (plan === undefined) continue;
    plans.set(d.root, plan);
    for (const i of plan.items) {
      if (
        !isAuthorized(i) ||
        isStandingTask(i, plan) ||
        liveTasks.has(`${d.name}#${i.id}`)
      )
        continue;
      if (!["backlog", "todo", "blocked"].includes(i.status)) continue;
      const why = notReady(plan, i);
      if (why !== undefined) say(d.root, i.id, why);
    }
    let active: ActiveTask[] | undefined;
    for (const t of readyForDirector(plan, d.name, d.root, (id) =>
      liveTasks.has(`${d.name}#${id}`),
    )) {
      if (d.byWord === true && t.authorized !== true) continue;
      const item = findItem(plan, t.id);
      if (isStandingTask(item, plan)) continue;
      const failed = rt.failedAt.get(taskKey(t));
      // Start work NOW pressed since the failure tries again at once.
      if (
        failed !== undefined &&
        now - failed < START_RETRY_MS &&
        !(t.first !== undefined && Date.parse(t.first.at) > failed)
      )
        continue;
      // Dispatch would refuse it (task P30.SS1.SH1.T40): said once as a skip, never tried pass after pass.
      const refusal = startRefusal(d.root, plan, item, {
        kind: "build",
      });
      if (refusal !== undefined) {
        unplanned.push({ task: t, why: refusal });
        if (t.authorized === true)
          say(
            d.root,
            t.id,
            "the project's plan: a spec the owner approved, and a named epic, feature and sprint with work items",
          );
        continue;
      }
      const local = cloudOnly.has(taskKey(t)) ? { avoidLocal: true } : {};
      if (!isPrepared(item)) {
        // The owner's word starts it all the same: nothing stands still after that press.
        if (t.authorized !== true) {
          unprepared.push(t);
          unplanned.push({ task: t, why: unpreparedLine(t.id) });
          continue;
        }
        t.unprepared = true;
      }
      if (startsAsScout(d.root, item)) {
        ready.push({ ...t, ...local });
        continue;
      }
      // One the owner authorized needs both lists dispatch and a reviewer need: the First Mate is asked for them, and
      // again every 30 minutes (task P30.SS2.SH1.T18).
      const missing =
        t.authorized === true
          ? missingWords(item, plan, liveTasks.has(`${d.name}#${t.id}`))
          : undefined;
      if (missing !== undefined) {
        const since = item.authorized?.since ?? new Date(now).toISOString();
        const told = Math.max(
          0,
          Math.floor((now - Date.parse(since)) / RETELL_MS),
        );
        const waits = `its ${missing}; the First Mate was asked to add ${missing === "file list" ? "it" : "them"} (waiting ${told === 0 ? "under 30 min" : waitSpan(told * RETELL_MS)})`;
        const why = `${t.id} "${t.title}" is authorized by the owner and cannot start: it has no ${missing}. Add what is missing ${missingFix(t.id, missing)}`;
        unplanned.push({ task: t, why });
        say(d.root, t.id, { waits, since });
        if (o.dryRun !== true && item.authorized?.waits !== waits)
          enqueueWake(wakeQueuePaths(fleetHome), {
            id: `authorized-${d.name}-${t.id}-${item.authorized?.at}${told === 0 ? "" : `-${told}`}`,
            ts: new Date(now).toISOString(),
            spacedock: d.name,
            state: "blocked",
            line: why,
            reason: "terminal-verb",
          });
        continue;
      }
      // Nor one that changes the files of an unmerged Task, or does not say what it changes (task P30.SS1.SH1.T92).
      const listed = taskFiles(item.desc);
      let files: string[] = [];
      let clash: string | undefined;
      if (listed === undefined) clash = noFilesLine(t.id);
      else
        try {
          files = await comparableFiles(d.root, listed);
          if (files.length > 0) {
            active ??= await activeTasks(d.root, plan);
            clash = clashWith(t.id, files, active);
            if (t.authorized === true && clash !== undefined)
              say(d.root, t.id, sharesWith(plan, t.id, files, active));
          }
        } catch (e) {
          clash = `its clashes could not be checked: ${(e as Error).message}`;
          if (t.authorized === true)
            say(
              d.root,
              t.id,
              `a file list that can be compared (${(e as Error).message})`,
            );
        }
      if (clash === undefined) ready.push({ ...t, ...local, files });
      else unplanned.push({ task: t, why: clash });
    }
  }

  if (
    ready.some(
      (t) => t.machine !== undefined && systemWord(t.machine) !== undefined,
    )
  )
    await learnSystems(rt, machines, self, deps);
  const { starts, skips: waiting } = planStarts({
    def: def,
    machines,
    classTotals,
    modelTotals,
    tasks: byPriority(ready),
    login,
    refusedRoutes: readRefusedRoutes(fleetHome),
  });
  const skips = [...unplanned, ...waiting];
  for (const { task: t } of starts)
    if (t.authorized === true) say(t.root, t.id, undefined);
  for (const k of waiting) {
    const { root, id, files, authorized } = k.task;
    if (authorized !== true) continue;
    const beside = starts
      .filter((s) => s.task.root === root)
      .map((s) => ({
        task: s.task.id,
        status: "starts now",
        files: s.task.files ?? [],
      }));
    const shared = sharesWith(plans.get(root) as Plan, id, files ?? [], beside);
    say(root, id, shared ?? placeWords(k));
  }
  // What the pass says of each authorized Task, for whoever asked for it (src/director-now.ts). Room comes with its limit.
  const words = new Map<string, AuthorizedWord>();
  for (const [root, of] of said) {
    const spacedock = docks.find((d) => d.root === root)?.name ?? "";
    for (const [id, w] of of) {
      const s = starts.find((x) => x.task.root === root && x.task.id === id);
      const full = waiting.find(
        (k) => k.task.root === root && k.task.id === id,
      );
      const waits = waitsText(w);
      words.set(`${spacedock}#${id}`, {
        spacedock,
        id,
        ...(s === undefined
          ? {
              state: "waits" as const,
              words:
                full !== undefined && waits?.startsWith("room for ")
                  ? `${waits}: ${full.why.replace(/, so its .* agent waits$/, "")}`
                  : (waits ?? "the Director, which has not started it yet"),
            }
          : {
              state: "starting" as const,
              words: `on ${s.machine} as ${s.class}`,
            }),
      });
    }
  }
  const result: PassResult = {
    authorized: [...words.values()],
    ...(from === undefined ? {} : { from }),
    started: [],
    failed: [],
    skips,
    machines,
    modelCaps,
    classCaps,
    ...(def.primary === undefined ? {} : { primary: def.primary }),
    unblocked,
    raised,
    asked: [],
    waitMinutes: def.director_wait_minutes,
  };
  // A Task no machine can take as things are (a skip with a cause) waits; past the charter's limit
  // the Orchestrator is asked, once per cause. A full queue is no question, and a Task dispatch
  // itself refuses (the plan gate) is not a placement.
  const askWaiting = async (dryRun: boolean) => {
    const fleetctlOn = deps.fleetctlOn ?? fleetctlOnMachine;
    const w = await askAboutWaiting({
      fleetHome,
      machine: def.machines.find((m) => isSelfMachine(m, self))?.name ?? self,
      now,
      waitMinutes: def.director_wait_minutes,
      skips: waiting,
      dryRun,
      roots: docks.map((d) => d.root),
      unread,
      note: (root, kind, data) => note(root, kind, data, fleetHome),
      ...(firstMate === undefined ? {} : { firstMate }),
      tell:
        deps.tellFirstMate ??
        (async (target, q) => {
          const inbox = machineInbox(target.machine);
          const line = questionLine(q);
          const request = questionRequest(q);
          if (target.core === undefined) {
            const sent = await sendInbox(target.root, inbox, line, {
              from: DIRECTOR_SENDER,
              request,
            });
            return { root: target.root, inbox, num: sent.num };
          }
          // Another machine's inbox is written there, by its own fleetctl, in the folder it registered.
          const where = await rootOn(target.core, target.spacedock);
          if ("error" in where) throw new NotSentError(where.error);
          const r = await fleetctlOn(target.core, [
            "inbox",
            "send",
            inbox,
            line,
            "--from",
            DIRECTOR_SENDER,
            "--request",
            request,
            "--root",
            where.root,
          ]);
          const sent = /sent (\d+)/.exec(r.out);
          if (r.code !== 0 || sent === null)
            throw new Error(
              lastLine(r.out) ||
                `inbox send on ${target.core} ended with ${r.code ?? "a time-out"}`,
            );
          return { root: where.root, inbox, num: Number(sent[1]) };
        }),
      clear:
        deps.clearTold ??
        (async (line, q) => {
          const there = line.core;
          if (there === undefined) {
            const inbox =
              "num" in line ? line.inbox : machineInbox(line.machine);
            const num =
              "num" in line
                ? line.num
                : lineOf(listInbox(line.root, inbox), questionRequest(q));
            if (num !== undefined) await ackInbox(line.root, inbox, num);
            return;
          }
          const inboxThere = async (verb: string, ...args: string[]) => {
            const r = await fleetctlOn(there, ["inbox", verb, ...args]);
            if (r.code !== 0)
              throw new Error(
                lastLine(r.out) ||
                  `inbox ${verb} on ${there} ended with ${r.code ?? "a time-out"}`,
              );
            return r.out;
          };
          if ("num" in line) {
            const { inbox, num, root } = line;
            await inboxThere("ack", inbox, String(num), "--root", root);
            return;
          }
          // Sent there without a reply: its number is found by the request id, if it arrived at all.
          const where = await rootOn(there, line.spacedock);
          if ("error" in where) throw new Error(where.error);
          const inbox = machineInbox(line.machine);
          const at = ["--root", where.root];
          const text = await inboxThere("list", inbox, "--json", ...at);
          const listed = JSON.parse(text.slice(Math.max(0, text.indexOf("["))));
          const num = lineOf(listed, questionRequest(q));
          if (num !== undefined)
            await inboxThere("ack", inbox, String(num), ...at);
        }),
      ...(deps.log === undefined ? {} : { log: deps.log }),
    });
    result.asked = w.asked;
    result.waiting = w.waiting;
    result.closedQuestions = w.closed;
  };
  // Where a First Mate runs: this machine's first, else another machine's that takes work now. A
  // question is told there; with none in reach it is kept and told on a later pass.
  let firstMate: FirstMateTarget | undefined;
  for (const t of listed.terminals) {
    if (t.state === "finished" || t.labels?.[LABEL_ROLE] !== FIRST_MATE_ROLE)
      continue;
    const m = charterMachineOf(def, machineOfAddress(t.address, self));
    if (m === undefined) continue;
    if (isSelfMachine(m, self)) {
      firstMate = { machine: m.name };
      break;
    }
    const up =
      machines.find((s) => s.def.name === m.name)?.unavailable === undefined;
    if (up && firstMate === undefined)
      firstMate = { machine: m.name, core: coreName(m) };
  }
  if (o.dryRun) {
    result.started = starts;
    await askWaiting(true);
    return result;
  }

  // Before the starts, which take a minute each: the owner reads it now.
  deps.planned?.(result.authorized ?? []);
  await writeSaid();
  said.clear();
  result.prepareWakes = await wakeForUnprepared({
    fleetHome,
    now,
    waitMinutes: def.prepare_wait_minutes,
    docks: settings.docks.map((d) => ({ ...d, plan: plans.get(d.root) })),
    unprepared: unprepared.map((t) => ({ spacedock: t.spacedock, id: t.id })),
    terminals: listed.terminals,
    ...(deps.wakeAgent === undefined ? {} : { wakeAgent: deps.wakeAgent }),
    note: (root, kind, data) => note(root, kind, data, fleetHome),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  const startTask =
    deps.startTask ??
    (async (req: StartRequest) => {
      const r = await runProgram(dispatchArgv(req, fleetHome), 300_000);
      return r.code === 0
        ? ({ ok: true } as const)
        : ({
            ok: false,
            error:
              lastLine(r.out) ||
              `dispatch ended with ${r.code ?? "a time-out"}`,
          } as const);
    });
  // Each machine's own folder for each project, asked once per pass.
  const roots = new Map<
    string,
    Promise<{ root: string } | { error: string }>
  >();
  const rootOn = (core: string, spacedock: string) => {
    const key = `${core.toLowerCase()}#${spacedock}`;
    let p = roots.get(key);
    if (p === undefined) {
      p = (deps.rootOn ?? ((c: string, d: string) => spacedockRootOn(c, d)))(
        core,
        spacedock,
      );
      roots.set(key, p);
    }
    return p;
  };
  for (const s of starts) {
    // Taken back while the ones before it started.
    const word = words.get(taskKey(s.task));
    if (s.task.authorized === true && !stillAuthorized(s.task)) {
      if (word !== undefined)
        Object.assign(word, {
          state: "waits",
          words: "a new press: it was taken back",
        });
      deps.log?.(`director: ${s.task.id} was taken back; not started`);
      continue;
    }
    const m = def.machines.find(
      (x) => x.name === s.machine,
    ) as DirectorMachineDef;
    const isSelf = isSelfMachine(m, self);
    let r: { ok: true } | { ok: false; error: string };
    if (isSelf) r = await startTask({ start: s });
    else {
      const core = coreName(m);
      const where = await rootOn(core, s.task.spacedock);
      r =
        "error" in where
          ? { ok: false, error: where.error }
          : await startTask({ start: s, core, root: where.root });
    }
    if (r.ok) {
      result.started.push(s);
      if (word !== undefined) word.state = "started";
      rt.skipNoted.delete(taskKey(s.task));
      await note(
        s.task.root,
        SUPERVISOR_STARTED_KIND,
        {
          task: s.task.id,
          why: `started ${s.task.unprepared === true ? "unprepared, on the owner's word, " : ""}on ${s.machine} as ${s.class}${s.model === undefined ? "" : ` (${s.model})`}: ${s.why}`.slice(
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
      // The start is that machine's work now, on record. No inbox line: nobody has to act on it.
      await recordHandOff(s, (root, kind, data) =>
        note(root, kind, data, fleetHome),
      );
      deps.log?.(
        `director: started ${s.task.id} on ${s.machine} as ${s.class}`,
      );
    } else {
      result.failed.push({ start: s, error: r.error });
      rt.failedAt.set(taskKey(s.task), now);
      if (s.task.authorized === true) {
        const why = r.error.replace(/\s+/g, " ").trim().slice(0, 200);
        const waits = `another try: its start failed (${why})`;
        if (word !== undefined)
          Object.assign(word, { state: "waits", words: waits });
        await sayWaits(s.task.root, new Map([[s.task.id, waits]]), {
          planNow: () => new Date(now),
        }).catch(() => {}); // the ledger has it below
      }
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
  await askWaiting(false);
  await tellOrchestratorOfStanding({
    docks,
    liveTasks,
    started: result.started,
    unread: unread.map((u) => u.name),
    running:
      Object.values(classTotals).reduce((a, b) => a + b, 0) -
      idleCommanders(listed.terminals) +
      result.started.length,
    could: couldRun(def, machines),
    listed: listed.terminals,
    fleetHome,
    now,
    deps,
  }).catch((e) =>
    deps.log?.(
      `director: could not tell the Orchestrator: ${e instanceof Error ? e.message : String(e)}`,
    ),
  );
  return result;
}

/** The most agents the charter lets run at once on the machines that take work now; infinite where it sets no limit. */
function couldRun(def: DirectorDef, machines: MachineState[]): number {
  const classes = Object.values(def.caps).reduce((a, b) => a + b, 0);
  const places = machines
    .filter((m) => m.unavailable === undefined)
    .reduce(
      (n, m) =>
        n +
        (m.def.max_cloud ?? Number.POSITIVE_INFINITY) +
        (m.def.local_allowed
          ? (m.def.max_local ?? Number.POSITIVE_INFINITY)
          : 0),
      0,
    );
  return Math.min(classes, places);
}

/** The Orchestrator is told, by the program, of authorized work that stands still (task P30.SS2.SH1.T18). */
async function tellOrchestratorOfStanding(i: {
  docks: { name: string; root: string }[];
  liveTasks: ReadonlySet<string>;
  started: readonly Start[];
  unread: string[];
  running: number;
  could: number;
  listed: Terminal[];
  fleetHome: string;
  now: number;
  deps: DirectorDeps;
}): Promise<void> {
  const waiting: Standing[] = [];
  const unread = [...i.unread];
  const startedKeys = new Set(i.started.map((s) => taskKey(s.task)));
  for (const d of i.docks) {
    let plan: Plan | undefined;
    try {
      plan = readPlan(d.root);
    } catch {
      unread.push(d.name);
      continue;
    }
    for (const t of plan?.items ?? []) {
      const key = `${d.name}#${t.id}`;
      if (
        !isAuthorized(t) ||
        isStandingTask(t, plan) ||
        !["backlog", "todo", "blocked"].includes(t.status) ||
        i.liveTasks.has(key) ||
        startedKeys.has(key) ||
        (plan !== undefined && heldForOwner(plan, t))
      )
        continue;
      waiting.push({
        spacedock: d.name,
        id: t.id,
        title: t.title,
        why:
          t.authorized?.waits?.replace(/\s*\(waiting [^)]*\)$/, "") ??
          "the Director, which has not started it yet",
      });
    }
  }
  await tellOfStanding({
    fleetHome: i.fleetHome,
    now: i.now,
    waiting,
    unread,
    ...(i.running < i.could
      ? {
          free: `${i.running} run${Number.isFinite(i.could) ? ` of ${i.could}` : ", and the charter sets no limit"}`,
        }
      : {}),
    tell:
      i.deps.tellOrchestrator ??
      (async (line) => {
        // Loaded here: the Orchestrator's module reads the agent templates, which load this one.
        const { deliverLocal, ORCHESTRATOR_NAME, ORCHESTRATOR_ROLE } =
          await import("./orchestrator.ts");
        const there = i.listed.find(
          (t) =>
            t.labels?.[LABEL_ROLE] === ORCHESTRATOR_ROLE &&
            t.state !== "finished",
        );
        const words = { to: ORCHESTRATOR_NAME, from: DIRECTOR_SENDER, line };
        if (there === undefined || !there.address.includes("/")) {
          await deliverLocal(words, { fleetHome: i.fleetHome });
          return;
        }
        const r = await (i.deps.fleetctlOn ?? fleetctlOnMachine)(
          there.address.slice(0, there.address.indexOf("/")),
          [
            "orchestrator",
            "deliver",
            words.to,
            line,
            "--from",
            DIRECTOR_SENDER,
          ],
        );
        if (r.code !== 0) throw new Error(r.out);
      }),
  });
}

/** Whether the owner's word on a Task still stands in the plan as it is now. */
function stillAuthorized(t: ReadyTask): boolean {
  try {
    const plan = readPlan(t.root);
    return plan !== undefined && isAuthorized(findItem(plan, t.id));
  } catch {
    return false;
  }
}

/** Lines that say what a pass did or would do. */
export function passLines(r: PassResult, dryRun: boolean): string[] {
  const reviewed = [
    ...r.unblocked.map(
      (u) =>
        `${dryRun ? "would unblock" : "unblocked"} ${u.task} (${u.spacedock}): ${u.why}`,
    ),
    ...r.raised.map(
      (x) =>
        `${dryRun ? "would raise" : "raised"} ${x.task} (${x.spacedock}) to the First Mate: blocked with no recorded reason`,
    ),
  ];
  if (r.idle !== undefined) return [`director: ${r.idle}`, ...reviewed];
  const out: string[] = [...reviewed];
  if (r.from !== undefined) out.push(`caps and order from ${r.from}'s charter`);
  for (const c of r.modelCaps ?? [])
    out.push(
      `  model cap ${c.key}: ${c.running} of ${c.cap} running${c.running >= c.cap ? " (full)" : ""}`,
    );
  for (const m of r.machines)
    out.push(
      `  ${m.def.name}: ${m.running.cloud} cloud, ${m.running.local} local${m.def.local_allowed ? "" : " (local not allowed)"}${m.def.name.toLowerCase() === r.primary?.toLowerCase() ? " (owner's main computer: its share is deferred)" : ""}${m.freeGb === undefined ? "" : `, ${m.freeGb.toFixed(1)} GB free`}${m.unavailable === undefined ? "" : ` — gets nothing new: ${m.unavailable}`}`,
    );
  for (const s of r.started)
    out.push(
      `${dryRun ? "would start" : "started"} ${s.task.id}${s.task.unprepared === true ? " (not prepared; the owner's word starts it)" : ""} on ${s.machine} as ${s.class}: ${s.why}`,
    );
  for (const f of r.failed)
    out.push(
      `start failed ${f.start.task.id} on ${f.start.machine}: ${f.error}`,
    );
  for (const k of r.skips) {
    const w = r.waiting?.find(
      (x) => x.task === k.task.id && x.spacedock === k.task.spacedock,
    );
    const how =
      w === undefined
        ? ""
        : w.question !== undefined
          ? ` (no machine can take it as things are; held for the Orchestrator as ${w.question})`
          : w.minutes >= (r.waitMinutes ?? Number.POSITIVE_INFINITY)
            ? ` (no machine can take it as things are, for ${w.minutes} minutes: past the wait of ${r.waitMinutes})`
            : ` (no machine can take it as things are; ${w.minutes} of ${r.waitMinutes ?? "?"} minutes before the Orchestrator is asked)`;
    out.push(`waits ${k.task.id}${how}: ${k.why}`);
  }
  for (const a of r.asked) {
    const what =
      a.tasks.length === 1
        ? `${a.tasks[0]?.task} (${a.tasks[0]?.spacedock})`
        : `${a.tasks.length} Tasks (${a.tasks
            .slice(0, 5)
            .map((t) => t.task)
            .join(", ")}${a.tasks.length > 5 ? ", ..." : ""})`;
    out.push(
      `${dryRun ? "would ask" : "asked"} the Orchestrator about ${what}${a.id === undefined ? "" : ` as ${a.id}`}: no machine could take ${a.tasks.length === 1 ? "it" : "them"} for ${a.minutes} minutes: ${a.why}`,
    );
  }
  for (const id of r.closedQuestions ?? [])
    out.push(`closed ${id}: no Task waits on it any more`);
  if (r.started.length === 0 && r.failed.length === 0 && r.skips.length === 0)
    out.push("no ready Task to start");
  return out;
}
