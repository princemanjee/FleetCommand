// An orchestrator at every active level (task P28.SS3.SH1.T2, decision D31; spec .scratch/orchestration-layers/spec.md,
// section 2). Every Planet, Space Station and Ship that is not done and has a Task in flight needs its Admiral,
// Commodore or Captain. The watcher compares that with the orchestrators that run and, where the two differ, queues a
// wake for the level above: it asks, and never starts or stops an agent itself. No model is used.
//
// A wake costs the woken agent a turn, so:
//   - each change is told once. `<fleet home>/watcher/standing.json` keeps what was asked for each item; it is
//     forgotten when the two agree again, so a later change of the same item is a new one;
//   - a wake nobody read yet leaves the queue when it no longer holds;
//   - where the level above does not run, the next one up that does is woken, at the end the First Mate;
//   - all that waits for one agent goes to it in one line.
//
// Agents start by themselves only where the charter says `[director] start = true`. Elsewhere no wake asks for a start;
// the pass says so. A wake to stop one is still queued.
//
// Only the plan home asks (as in src/answer-wakes.ts): every machine sees the same plan and, through its core, the same
// agents. One seen on a machine whose link is down counts as running until the link is back.
//
// The First Mate's wakes go in its own queue (src/wake-queue.ts). Those for an Admiral or a Commodore wait in a second
// queue of the same kind, `<fleet home>/watcher/wake-orchestrators/`, and are typed into its terminal when it is idle.
import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { agentState } from "./adapters.ts";
import { onlyShellIn } from "./agent-here.ts";
import { type ChainRank, RANKS, rankForLevel, superiorOf } from "./chain.ts";
import { loadCharter } from "./charter.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, spacedockNameOf } from "./dispatch.ts";
import { isHeld, listSpacedocks } from "./fleet-home.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { HeldError } from "./herdr/held.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { type ConnectOptions, connectHc } from "./herdr/transport.ts";
import type { MachineView, Terminal } from "./herdr/types.ts";
import type { Holder } from "./hold-levels.ts";
import { withLedgerLock } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { isPlanHome, planHome } from "./plan-home.ts";
import { heldBy } from "./plan-rights.ts";
import { sharedPlanPath } from "./plan-share.ts";
import {
  type Plan,
  type PlanItem,
  planPath,
  readPlan,
  rolledItems,
} from "./plan-store.ts";
import { refuseRealWrite } from "./test-guard.ts";
import {
  claimPending,
  enqueueWake,
  finishClaimed,
  giveBackClaims,
  listPending,
  pendingCount,
  releaseClaimed,
  turnEnded,
  type WakeEntry,
  type WakeQueuePaths,
  wakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";

const PLATFORM = process.platform as Platform;
const PLAT = { platform: PLATFORM };

/** How often the watcher runs the pass. */
export const STANDING_EVERY_MS = 30_000;
/** How often it looks whether an orchestrator with a wake waiting is idle. */
export const STANDING_DELIVER_MS = 5_000;
export const STANDING_REASON = "standing-orchestrator";

const LEVELS = ["admiral", "commodore", "captain"] as const;
export type StandingLevel = (typeof LEVELS)[number];
const isLevel = (v: unknown): v is StandingLevel =>
  LEVELS.includes(v as StandingLevel);

export interface Standing {
  /** The Planet, Space Station or Ship. */
  item: string;
  level: StandingLevel;
  /** The Tasks in flight under it. */
  tasks: string[];
}

const IN_FLIGHT = new Set(["doing", "review", "blocked"]);

/** The item and those above it, nearest first. */
function upFrom(byId: Map<string, PlanItem>, id: string): PlanItem[] {
  const out: PlanItem[] = [];
  let at = byId.get(id);
  while (at !== undefined && !out.includes(at)) {
    out.push(at);
    at = at.parent === null ? undefined : byId.get(at.parent);
  }
  return out;
}

const indexOf = (items: readonly PlanItem[]): Map<string, PlanItem> =>
  new Map(items.map((i) => [i.id, i]));

/** The Planets, Space Stations and Ships that need their orchestrator now, in the plan's order. Pure. */
export function standingOrchestrators(plan: Plan): Standing[] {
  const items = rolledItems(plan);
  const byId = indexOf(items);
  const tasks = new Map<string, string[]>();
  for (const t of items) {
    if (t.level !== "task" || !IN_FLIGHT.has(t.status)) continue;
    for (const up of upFrom(byId, t.id).slice(1))
      tasks.set(up.id, [...(tasks.get(up.id) ?? []), t.id]);
  }
  return items.flatMap((i) => {
    const level = rankForLevel(i.level);
    const under = tasks.get(i.id);
    return under === undefined || i.status === "done" || !isLevel(level)
      ? []
      : [{ item: i.id, level, tasks: under }];
  });
}

/** Who holds what above an item; the First Mate ("machine") holds none. */
export interface Party {
  rank: ChainRank;
  item?: string;
}
const FIRST_MATE: Party = { rank: "machine" };
const partyName = (p: Party): string =>
  p.item === undefined
    ? `the ${RANKS[p.rank].title}`
    : `the ${RANKS[p.rank].title} of ${p.item}`;

/** One change: an orchestrator to start or stop. */
export interface StandingChange {
  action: "start" | "stop";
  level: StandingLevel;
  item: string;
  why: string;
  /** The levels above it, nearest first; the First Mate is the last. */
  ups: Party[];
}

export interface StandingWake extends StandingChange {
  id: string;
  spacedock: string;
  /** The level above, whose it is. */
  above: Party;
  /** Who is woken: `above`, or the next one up that runs. */
  to: Party;
  line: string;
}

interface QueuedChange extends WakeEntry {
  change: StandingChange;
}

/** A question's wake for the level that holds it (task P28.SS5.SH1.T1, src/question-wakes.ts). */
export interface QueuedQuestion extends WakeEntry {
  question: {
    /** The decision, and the place on its path the wake is for. */
    id: string;
    step: number;
    holder: Holder;
    /** The project as terminals name it. */
    dock: string;
  };
}

/** The orchestrators' own queue. */
export function standingQueuePaths(fleetHome: string): WakeQueuePaths {
  const dir = joinPath(PLAT, fleetHome, "watcher", "wake-orchestrators");
  const at = (name: string) => joinPath(PLAT, dir, name);
  return {
    dir,
    pending: at("pending"),
    sending: at("sending"),
    handed: at("handed"),
    sent: at("sent"),
  };
}

/** What a wake says to `to`. */
function changeLine(c: StandingChange, to: Party): string {
  const who = `${RANKS[c.level].title} of ${c.item}`;
  const above = c.ups[0] ?? FIRST_MATE;
  const instead = samePartyAs(to, above)
    ? ""
    : ` (${partyName(above)} does not run, so this comes to you)`;
  const what =
    c.action === "start"
      ? `start the ${who}: ${c.why} and it does not run`
      : `the ${who} may stop: ${c.why}`;
  const command = `fleetctl ${c.level} ${c.action} ${c.item}`;
  // An Admiral's and a Commodore's shell starts and stops no agent: their brief has them ask the level above.
  const how =
    to.item === undefined
      ? command
      : `ask for it: fleetctl ${to.rank} send ${to.item} '${c.action} the ${who}' --to ${superiorOf(to.rank) === "admiral" ? "admiral" : "first-mate"}`;
  return `${what}${instead}; ${how}.`;
}

const samePartyAs = (a: Party, b: Party): boolean =>
  a.rank === b.rank && a.item === b.item;

const keyOf = (level: string, item: string): string =>
  `${level} ${item.toLowerCase()}`;

/** The live orchestrators of a project, by level and item. One that left only a shell does not run. */
function runningIn(
  terminals: readonly Terminal[],
  spacedock: string,
): Map<string, { level: StandingLevel; item: string; terminal: Terminal }> {
  const out = new Map<
    string,
    { level: StandingLevel; item: string; terminal: Terminal }
  >();
  for (const t of terminals) {
    const level = t.labels?.[LABEL_ROLE];
    if (!isLevel(level) || t.labels?.[LABEL_SPACEDOCK] !== spacedock) continue;
    const item = t.labels[heldBy(level) ?? ""];
    if (item === undefined || t.state === "finished" || onlyShellIn(t))
      continue;
    out.set(keyOf(level, item), { level, item, terminal: t });
  }
  return out;
}

/** The live terminal of the agent that holds an item: a Task's Commander, a Ship's Captain. */
export function holderTerminal(
  terminals: readonly Terminal[],
  dock: string,
  h: Holder,
): Terminal | undefined {
  const label = heldBy(h.level);
  if (label === undefined || h.item === undefined) return undefined;
  const item = h.item.toLowerCase();
  return terminals.find(
    (t) =>
      t.labels?.[LABEL_ROLE] === h.level &&
      t.labels[LABEL_SPACEDOCK] === dock &&
      t.labels[label]?.toLowerCase() === item &&
      t.state !== "finished" &&
      !onlyShellIn(t),
  );
}

const machineOf = (address: string): string | undefined =>
  address.includes("/") ? address.slice(0, address.indexOf("/")) : undefined;

// ---------------------------------------------------------------------------
// What was asked

interface Asked {
  item: string;
  level: StandingLevel;
  /** The change last asked for, while the plan and what runs still differ, and its wake. */
  action?: "start" | "stop";
  wake?: string;
  /** The other machine it was last seen running on. */
  on?: string;
}
/** By project folder, then by level and item. */
type Book = Record<string, Record<string, Asked>>;

export function standingFile(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, "watcher", "standing.json");
}

function readBook(file: string): Book {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { asked?: unknown };
    return typeof v.asked === "object" && v.asked !== null
      ? (v.asked as Book)
      : {};
  } catch {
    return {}; // none yet, or a broken one: at worst each open change is asked once more
  }
}

function writeBook(file: string, book: Book): void {
  mkdirSync(joinPath(PLAT, file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify({ v: 1, asked: book })}\n`);
  renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// The pass

export interface Withheld {
  spacedock: string;
  level: StandingLevel;
  item: string;
}

export interface StandingPass {
  wakes: StandingWake[];
  /** Orchestrators that are missing and not asked for: agents do not start by themselves in that project. */
  withheld: Withheld[];
  /** Projects that could not be read, and why. */
  problems: string[];
  /** The plan home, when that is another machine: this one asks nothing. */
  elsewhere?: string;
}

/** The plans as last read, so an unchanged one is not read again. */
export type StandingSeen = Map<
  string,
  { mark: string; plan: Plan; need: Standing[] }
>;

export interface StandingOptions {
  fleetHome: string;
  spacedocks: readonly {
    name: string;
    path: string;
    exists?: boolean;
    status?: string;
  }[];
  /** Every live terminal, and the machines the core knows. */
  terminals: readonly Terminal[];
  machines: readonly MachineView[];
  now?: () => number;
  seen?: StandingSeen;
}

function markOf(root: string): string {
  return [planPath(root), sharedPlanPath(root)]
    .map((f) => {
      try {
        const s = statSync(f);
        return `${s.mtimeMs}:${s.size}`;
      } catch {
        return "-";
      }
    })
    .join("|");
}

function needsOf(
  root: string,
  seen: StandingSeen | undefined,
): { plan: Plan; need: Standing[] } | undefined {
  const mark = markOf(root);
  const was = seen?.get(root);
  if (was?.mark === mark) return was;
  const plan = readPlan(root);
  if (plan === undefined) return undefined;
  const now = { mark, plan, need: standingOrchestrators(plan) };
  seen?.set(root, now);
  return now;
}

/**
 * One pass over the projects: queues a wake for each orchestrator that is missing or no longer needed and was not
 * asked about yet. `terminals` must be what the core really shows: with a core that did not answer there is no pass.
 */
export async function standingPass(o: StandingOptions): Promise<StandingPass> {
  const out: StandingPass = { wakes: [], withheld: [], problems: [] };
  const home = planHome({ fleetHome: o.fleetHome });
  if (!isPlanHome(home, {}, { fleetHome: o.fleetHome }))
    return { ...out, elsewhere: home };
  const file = standingFile(o.fleetHome);
  await withLedgerLock(file, {}, () => {
    const before = readBook(file);
    const book: Book = { ...before };
    for (const s of o.spacedocks) {
      if (s.exists === false || isHeld(s.status)) continue;
      try {
        book[s.path] = passOver(s, before[s.path] ?? {}, o, out);
      } catch (e) {
        out.problems.push(
          `${s.name}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    if (JSON.stringify(book) !== JSON.stringify(before)) writeBook(file, book);
  });
  return out;
}

function passOver(
  s: { name: string; path: string },
  before: Record<string, Asked>,
  o: StandingOptions,
  out: StandingPass,
): Record<string, Asked> {
  const got = needsOf(s.path, o.seen);
  if (got === undefined) return before;
  const { charter } = loadCharter(s.path);
  const starts = charter.director?.start === true;
  const running = runningIn(
    o.terminals,
    spacedockNameOf(charter, s.path, PLATFORM),
  );
  const need = new Map(got.need.map((x) => [keyOf(x.level, x.item), x]));
  const byId = indexOf(got.plan.items);
  const order = new Map(got.plan.items.map((i, at) => [i.id, at]));
  const linked = new Set(
    o.machines.filter((m) => m.state === "connected").map((m) => m.name),
  );
  const runs = (key: string): boolean => {
    if (running.has(key)) return true;
    const on = before[key]?.on;
    return on !== undefined && !linked.has(on);
  };

  const all = new Map<string, { level: StandingLevel; item: string }>([
    ...Object.entries(before),
    ...running,
    ...need,
  ]);
  const after: Record<string, Asked> = {};
  const gone = new Set<string>();
  const fresh: StandingWake[] = [];
  const at = (o.now ?? Date.now)();
  const sorted = [...all].sort(
    ([, a], [, b]) => (order.get(a.item) ?? -1) - (order.get(b.item) ?? -1),
  );
  for (const [key, { level, item }] of sorted) {
    const was = before[key];
    const wanted = need.get(key);
    const isRunning = runs(key);
    const terminal = running.get(key)?.terminal;
    const on = terminal === undefined ? was?.on : machineOf(terminal.address);
    const next: Asked = {
      item,
      level,
      ...(isRunning && on !== undefined ? { on } : {}),
    };

    let action: "start" | "stop" | undefined;
    if (wanted !== undefined && !isRunning) {
      if (starts) action = "start";
      else out.withheld.push({ spacedock: s.name, level, item });
    } else if (wanted === undefined && (isRunning || was?.action === "start"))
      // One that was asked for and is not needed any more may be starting this moment.
      action = "stop";

    if (action !== undefined && action === was?.action) {
      next.action = action;
      next.wake = was.wake;
    } else {
      if (was?.wake !== undefined) gone.add(was.wake);
      if (action !== undefined) {
        const w = wakeFor(s.name, { action, level, item }, wanted, byId, at);
        w.to = w.ups.find((p) => isUp(p, runs)) ?? FIRST_MATE;
        w.line = changeLine(w, w.to);
        fresh.push(w);
        next.action = action;
        next.wake = w.id;
      }
    }
    if (next.action !== undefined || next.on !== undefined) after[key] = next;
  }

  const mate = wakeQueuePaths(o.fleetHome);
  const orchestrators = standingQueuePaths(o.fleetHome);
  if (gone.size > 0)
    for (const q of [mate, orchestrators])
      withdrawWakes(q, (e) => gone.has(e.id));
  for (const [i, w] of fresh.entries()) {
    // The queue tells the oldest first: starts from the top level down, stops from the bottom up.
    const nth = w.action === "start" ? i : fresh.length - i;
    const entry = entryOf(w, new Date(at + nth).toISOString());
    const toMate = w.to.item === undefined;
    if (enqueueWake(toMate ? mate : orchestrators, entry)) out.wakes.push(w);
  }
  return after;
}

/** Whether a level above runs, by `runs`; the First Mate is always the last to turn to. */
const isUp = (p: Party, runs: (key: string) => boolean): boolean =>
  p.item === undefined || runs(keyOf(p.rank, p.item));

function wakeFor(
  spacedock: string,
  c: Pick<StandingChange, "action" | "level" | "item">,
  wanted: Standing | undefined,
  byId: Map<string, PlanItem>,
  at: number,
): StandingWake {
  const ups: Party[] = [
    ...upFrom(byId, c.item)
      .slice(1)
      .map((i) => ({ rank: rankForLevel(i.level), item: i.id })),
    FIRST_MATE,
  ];
  const n = wanted?.tasks.length ?? 0;
  const why =
    wanted !== undefined
      ? `${n === 1 ? `Task ${wanted.tasks[0]} is` : `${n} Tasks are`} in flight`
      : byId.has(c.item)
        ? "no Task under it is in flight"
        : "it is no longer in the plan";
  return {
    ...c,
    why,
    ups,
    id: `standing-${spacedock}-${c.level}-${c.item}-${c.action}-${at}`,
    spacedock,
    above: ups[0] ?? FIRST_MATE,
    to: FIRST_MATE,
    line: "",
  };
}

function entryOf(w: StandingWake, ts: string): QueuedChange {
  const { action, level, item, why, ups } = w;
  return {
    id: w.id,
    ts,
    spacedock: w.spacedock,
    actor: item,
    state: `${action} ${RANKS[level].title}`,
    line: w.line,
    reason: STANDING_REASON,
    change: { action, level, item, why, ups },
  };
}

/** What a pass did, in lines: `fleetctl watch pass --once` and the watcher's log. */
export function passText(r: StandingPass): string[] {
  if (r.elsewhere !== undefined)
    return [
      `no wake queued: the plan home ${r.elsewhere} asks for orchestrators, not this machine`,
    ];
  const lines = r.wakes.map((w) => {
    const what =
      w.action === "start"
        ? `start the ${RANKS[w.level].title} of ${w.item}`
        : `the ${RANKS[w.level].title} of ${w.item} may stop`;
    const instead = samePartyAs(w.to, w.above)
      ? ""
      : `, in place of ${partyName(w.above)}, which does not run`;
    return `${w.spacedock}: ${what}: wakes ${partyName(w.to)}${instead} (${w.why})`;
  });
  if (lines.length === 0) lines.push("no wake queued");
  for (const name of new Set(r.withheld.map((w) => w.spacedock))) {
    const who = r.withheld
      .filter((w) => w.spacedock === name)
      .map((w) => `the ${RANKS[w.level].title} of ${w.item}`);
    lines.push(
      `${name}: no wake to start ${who.join(", ")}: agents do not start by themselves here (its charter does not say [director] start = true)`,
    );
  }
  return [...lines, ...r.problems.map((p) => `not read: ${p}`)];
}

// ---------------------------------------------------------------------------
// Delivery to the orchestrators

/**
 * Types what waits for each orchestrator into its terminal, in one line, when it is idle. What waits for one that ended
 * meanwhile goes to the next one up that runs, at the end into the First Mate's queue. Returns whom it told.
 */
export async function deliverStanding(
  client: Pick<HcClient, "call">,
  fleetHome: string,
): Promise<string[]> {
  const paths = standingQueuePaths(fleetHome);
  giveBackClaims(paths);
  const waiting = listPending(paths) as (QueuedChange | QueuedQuestion)[];
  if (waiting.length === 0) return [];
  const { terminals } = await client.call("terminal.list", {});
  const told: string[] = [];
  const groups = new Map<
    string,
    { to: Party; terminal: Terminal; ids: Set<string> }
  >();
  const add = (to: Party, terminal: Terminal, id: string) => {
    const g = groups.get(terminal.address) ?? {
      to,
      terminal,
      ids: new Set<string>(),
    };
    g.ids.add(id);
    groups.set(terminal.address, g);
  };
  for (const e of waiting) {
    if ("question" in e) {
      // One whose holder ended meanwhile stays until the question moves up, which withdraws it.
      const { holder, dock } = e.question;
      const terminal = holderTerminal(terminals, dock, holder);
      if (terminal !== undefined)
        add(
          { rank: holder.level as ChainRank, item: holder.item },
          terminal,
          e.id,
        );
      continue;
    }
    const running = runningIn(terminals, e.spacedock);
    const to = e.change.ups.find((p) => isUp(p, (k) => running.has(k)));
    const terminal =
      to?.item === undefined
        ? undefined
        : running.get(keyOf(to.rank, to.item))?.terminal;
    if (to === undefined || terminal === undefined) {
      const { change, ...entry } = e;
      enqueueWake(wakeQueuePaths(fleetHome), {
        ...entry,
        line: changeLine(change, FIRST_MATE),
      });
      withdrawWakes(paths, (x) => x.id === e.id);
      continue;
    }
    add(to, terminal, e.id);
  }
  for (const { to, terminal, ids } of groups.values()) {
    const state = agentState(terminal);
    if (
      state !== "idle" &&
      !(state === "working" && (await turnEnded(client, terminal)))
    )
      continue;
    const claimed = claimPending(paths, (e) => ids.has(e.id)) as (
      | QueuedChange
      | QueuedQuestion
    )[];
    if (claimed.length === 0) continue;
    try {
      await createTerminalOps(client).send(
        terminal.address,
        `Fleet wake: ${claimed.map((e) => ("question" in e ? e.line : changeLine(e.change, to))).join(" | ")}`,
        {
          ...(terminal.status?.state === "idle" ? { if: "idle" as const } : {}),
          guard: "program",
        },
      );
    } catch (e) {
      releaseClaimed(paths, claimed);
      // One that may not be typed to now keeps its wakes, and the others still get theirs.
      if (e instanceof HeldError) continue;
      throw e;
    }
    finishClaimed(paths, claimed);
    told.push(`${partyName(to)} (${claimed.length})`);
  }
  return told;
}

// ---------------------------------------------------------------------------
// The watcher's side

export interface CoreView {
  terminals: readonly Terminal[];
  machines: readonly MachineView[];
}

async function withCore<T>(
  connect: ConnectOptions | undefined,
  fn: (client: HcClient) => Promise<T>,
): Promise<T> {
  const session = await connectHc({ timeoutMs: 5000, ...connect });
  try {
    const client = createHcClient(session);
    await client.hello();
    return await fn(client);
  } finally {
    session.close();
  }
}

/** Every terminal and machine the core shows; it throws when the core does not answer. */
export const coreView = (connect?: ConnectOptions): Promise<CoreView> =>
  withCore(connect, async (client) => {
    const r = await client.call("terminal.list", {});
    return { terminals: r.terminals, machines: r.machines ?? [] };
  });

export interface StandingTickOptions {
  fleetHome: string;
  /** `null`: this watcher has no core, so nothing can be compared or typed. */
  connect?: ConnectOptions | null;
  /** Stands in for the core's list (tests). */
  view?: () => Promise<CoreView>;
  seen: StandingSeen;
  log?: (line: string) => void;
}

/** The watcher's pass; what it queued goes to the log. */
export async function standingTick(o: StandingTickOptions): Promise<void> {
  if (o.view === undefined && o.connect === null) return;
  const view = await (o.view?.() ?? coreView(o.connect ?? undefined));
  const r = await standingPass({
    fleetHome: o.fleetHome,
    spacedocks: listSpacedocks({ fleetHome: o.fleetHome }),
    ...view,
    seen: o.seen,
  });
  if (r.wakes.length > 0)
    for (const l of passText({ ...r, withheld: [], problems: [] }))
      o.log?.(`orchestrators: ${l}`);
  for (const p of r.problems) o.log?.(`orchestrators: not read: ${p}`);
}

/** Tells the orchestrators what waits for them; the core is asked only when something does. */
export async function standingDeliveryTick(
  o: Pick<StandingTickOptions, "fleetHome" | "connect" | "log">,
): Promise<void> {
  const { connect, fleetHome } = o;
  if (connect === null) return;
  const paths = standingQueuePaths(fleetHome);
  giveBackClaims(paths);
  if (pendingCount(paths) === 0) return;
  for (const who of await withCore(connect, (c) =>
    deliverStanding(c, fleetHome),
  ))
    o.log?.(`orchestrators: woke ${who}`);
}
