// An alarm when ordered work stands still, even when the First Mate is gone (task P32.SS1.SH2.T1). The watcher runs it: it
// needs neither the First Mate nor the Orchestrator, and no model.
//
//   * Ordered work is a Task with the owner's go that is not done, and one in doing or review that was dispatched without
//     it: not while a decision under it waits for the owner, nor when nothing of it moved for 24 hours before.
//   * A move is something an agent, a check or a merge did: a turn, a report, a push, a step of a landing. A line the
//     program wrote by itself is none.
//   * A step that runs (an agent's turn, a test run, a landing) is no standstill until it passes its limit: half as long
//     again as the last one of its kind took, never less than the standstill limit, and 3 times that when none is known.
//   * After `standstill_minutes` (30) with no move and no such step, one line in the team chat names the Tasks and what
//     each waits for; the First Mate is woken, or started again when it does not run. The same standstill is not said
//     again: only a move, or a Task given the go later, brings a new line.
//   * A watcher that is stopped says nothing. When the one that should tell gave no beat for that long, stopped by hand
//     too, the watcher of the next machine says so once, with the command that starts it.
//   * When the live store does not answer for that long either, a watcher that still runs cannot know that: it says once
//     that it can no longer see the other machines, and again only after the store answered and stopped anew.
//
// What was seen and said is kept in `<fleet home>/director/standstill.json`, so a new watcher does not say it again.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentState } from "./adapters.ts";
import { onlyShellIn } from "./agent-here.ts";
import { firstMateIsRemote } from "./change-check.ts";
import { isStandingTask } from "./director.ts";
import { LABEL_ROLE, LABEL_TASK } from "./dispatch.ts";
import { sameMachine } from "./dispatch-template.ts";
import { ROLE_FIGHTER } from "./fighter.ts";
import {
  listSpacedocks,
  readFleetSettings,
  spacedockMirrorDir,
  thisSector,
} from "./fleet-home.ts";
import { cleanWords } from "./fleet-news.ts";
import type { Terminal } from "./herdr/types.ts";
import { waitsForOwner } from "./hold-fields.ts";
import {
  LAND_CATCHUP_EVENT,
  LAND_LANDED_EVENT,
  LAND_STEP_EVENT,
  LAND_STUCK_EVENT,
  landStatus,
  type Waiting,
} from "./land.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import {
  FLEET_BUCKET,
  feedUser,
  readJoin,
  SECRET_FEED,
  tcpUrl,
} from "./livestore-health.ts";
import { nameToken } from "./livestore-keys.ts";
import {
  connectNats,
  kvGet,
  type NatsConn,
  streamSubjects,
} from "./livestore-nats.ts";
import { say } from "./mailbox.ts";
import { chatRoot } from "./orchestrator.ts";
import { heldReason, type Standing, someOf } from "./orchestrator-tell.ts";
import {
  isAuthorized,
  type Plan,
  type PlanItem,
  readPlan,
  updatePlan,
} from "./plan-store.ts";
import { isCommanderQuotaHeld } from "./quota-continue.ts";
import { MAX_LINE, REPORT_KIND } from "./report.ts";
import { readSecret } from "./secret-store.ts";
import { SHIP_MERGE_EVENT } from "./ship-merge.ts";
import { lastStatus, taskHistory } from "./teardown.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { runningSuites, testLockPath } from "./test-lock.ts";
import { repoOfFolder } from "./test-queue.ts";
import {
  enqueueWake,
  FIRST_MATE_ROLE,
  type WakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";

/** How long nothing may move (the fleet setting `standstill_minutes`). */
export const STANDSTILL_MS = 30 * 60_000;
/** How often the watcher looks. */
export const STANDSTILL_EVERY_MS = 30_000;
export const STANDSTILL_REASON = "standstill";
/** No look for this long (no watcher ran, or the machine slept): the count starts again. */
const GAP_MS = 5 * 60_000;
/** A step may take this much of its last run. */
const OF_LAST_RUN = 1.5;
/** A step whose kind has no last run may take this many standstill limits. */
const UNKNOWN_LIMITS = 3;
/** A Task without the owner's go that had not moved for this long before was left, not stopped. */
const DAY_MS = 24 * 60 * 60_000;
/** How often the other machines' beats are asked for, at most. */
const ASK_MS = 5 * 60_000;
/** Who writes the line: the main chat shows the Director's. */
const SPEAKER = "director";

/** The limit from the fleet's settings, in ms; null when it is turned off (0). */
export function standstillLimitMs(fleetHome: string): number | null {
  const m = readFleetSettings(fleetHome)?.standstill_minutes;
  if (m === undefined) return STANDSTILL_MS;
  return m <= 0 ? null : m * 60_000;
}

/** A function, not a Set made at load: these modules load each other in a cycle. */
const isMove = (r: LedgerRecord): boolean =>
  r.kind === REPORT_KIND
    ? String(r.actor ?? "").startsWith("cmd-")
    : [
        "usage.tokens",
        "berth.push",
        "ship.dispatch",
        "ship.resume",
        "ship.wake",
        "task.proof_run",
        "task.window_check",
        SHIP_MERGE_EVENT,
        LAND_STEP_EVENT,
        LAND_CATCHUP_EVENT,
        LAND_STUCK_EVENT,
        LAND_LANDED_EVENT,
      ].includes(r.kind);

export interface StandstillRuntime {
  /** The latest move the ledgers told of (ms). */
  moved: number;
  /** The same for each Task, by its id in small letters. */
  tasks: Map<string, number>;
  /** The projects whose ledger was read once for the moves of before this watcher. */
  read: Set<string>;
  /** When the beats of the other watchers were last asked for (ms). */
  asked: number;
}

export const createStandstillRuntime = (): StandstillRuntime => ({
  moved: 0,
  tasks: new Map(),
  read: new Set(),
  asked: 0,
});

/** The watcher hands every ledger record over once: the ledgers are not read again for this. */
export function noteMove(rt: StandstillRuntime, r: LedgerRecord): void {
  const at = Date.parse(r.ts);
  if (!isMove(r) || !Number.isFinite(at)) return;
  rt.moved = Math.max(rt.moved, at);
  noteTask(rt, r, at);
}

function noteTask(rt: StandstillRuntime, r: LedgerRecord, at: number): void {
  // A report names its Task by who made it.
  const task = String(
    r.data?.task ?? String(r.actor ?? "").replace(/^cmd-/, ""),
  ).toLowerCase();
  if (task !== "") rt.tasks.set(task, Math.max(rt.tasks.get(task) ?? 0, at));
}

/** The moves of each Task from before this watcher started, once for each project. */
function readMoves(rt: StandstillRuntime, root: string): void {
  if (rt.read.has(root)) return;
  for (const r of readLedger(ledgerPath(root)).records) {
    const at = Date.parse(r.ts);
    if (isMove(r) && Number.isFinite(at)) noteTask(rt, r, at);
  }
  rt.read.add(root);
}

/** The last sign of life of each machine's watcher, all by the live store's clock (ms). */
export interface Beats {
  /** This machine's name in the store. */
  self: string;
  now: number;
  /** The machines that have a project with ordered work. */
  machines: { name: string; at: number }[];
}

/**
 * The beats from the live store, where every joined machine's watcher puts its state every few seconds and a stopped one
 * puts nothing. Null when the store does not answer. Undefined when there is nothing to know: this machine has not
 * joined, or the store holds no beat of its own yet.
 */
export async function readBeats(
  fleetHome: string,
  docks: readonly string[],
  password: () => Promise<string> = () =>
    readSecret(SECRET_FEED, { fleetHome }),
): Promise<Beats | null | undefined> {
  const joined = readJoin(fleetHome);
  if (joined === null) return undefined;
  let c: NatsConn | undefined;
  try {
    c = await connectNats(tcpUrl(joined), {
      user: feedUser(joined.machine),
      pass: await password(),
    });
    const names = new Set([joined.machine]);
    const prefix = "$KV.spacedocks.";
    for (const d of docks)
      for (const s of await streamSubjects(
        c,
        "KV_spacedocks",
        `${prefix}*.${nameToken(d)}.listing`,
      ))
        names.add(s.slice(prefix.length).split(".")[0] as string);
    const machines: Beats["machines"] = [];
    for (const name of names) {
      const v = await kvGet(c, FLEET_BUCKET, `${name}._.machine`);
      // A name that was taken off has an empty value.
      if (v !== null && v.value !== "")
        machines.push({ name, at: Date.parse(v.time) });
    }
    const mine = machines.find((m) => m.name === joined.machine);
    return mine === undefined
      ? undefined
      : { self: joined.machine, now: mine.at, machines };
  } catch {
    return null;
  } finally {
    c?.close();
  }
}

/**
 * The watchers that gave no beat for `limit`, the one that should tell (`teller`) first, when it is this machine's turn to
 * say so: every machine before it in the order (the teller, the plan home, then by name) gave none either.
 */
function silentBefore(
  b: Beats,
  teller: string,
  home: string | undefined,
  limit: number,
): Beats["machines"] {
  const is = (m: string, name: string | undefined) =>
    name !== undefined && (m === nameToken(name) || sameMachine(m, name));
  const rank = (m: string) => (is(m, teller) ? 0 : is(m, home) ? 1 : 2);
  const order = [...b.machines].sort(
    (x, y) => rank(x.name) - rank(y.name) || x.name.localeCompare(y.name),
  );
  const before = order.slice(
    0,
    order.findIndex((m) => m.name === b.self),
  );
  return before[0] !== undefined &&
    rank(before[0].name) === 0 &&
    before.every((m) => b.now - m.at >= limit)
    ? before
    : [];
}

/** A step that runs now. */
interface Step {
  key: string;
  kind: string;
  /** Since when (ms); for an agent, since its last sign of work. */
  from: number;
}

/** Times in ms. */
interface Book {
  /** When the count started: the first look, or the first one after a gap. */
  clock: number;
  looked: number;
  moved: number;
  steps: Record<string, { kind: string; from: number; seen: number }>;
  /** How long the last run of each kind of step took. */
  lastRun: Record<string, number>;
  told?: { at: number; tasks: string[] };
  /** The last try to start the First Mate. */
  started?: number;
  /** The last stopped watcher that was told of. */
  down?: string;
  /** The live store does not answer: since when, and whether that was said. */
  blind?: { since: number; told?: boolean };
}

const bookFile = (fleetHome: string): string =>
  join(fleetHome, "director", "standstill.json");

function readBook(fleetHome: string, now: number): Book {
  const fresh = { clock: now, looked: now, moved: 0, steps: {}, lastRun: {} };
  try {
    const had = JSON.parse(
      readFileSync(bookFile(fleetHome), "utf8"),
    ) as Partial<Book>;
    return typeof had.clock === "number" ? { ...fresh, ...had } : fresh;
  } catch {
    return fresh;
  }
}

function writeBook(fleetHome: string, book: Book): void {
  const file = bookFile(fleetHome);
  const tmp = `${file}.${process.pid}.tmp`;
  mkdirSync(join(file, ".."), { recursive: true });
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(book, null, 1)}\n`);
  renameSync(tmp, file);
}

export interface StandstillOptions {
  fleetHome: string;
  wakes: WakeQueuePaths;
  /** The terminals the core shows; throws when it does not answer. */
  list: () => Promise<readonly Terminal[]>;
  /** Starts this machine's First Mate; resolves with why it could not, or undefined once it runs. */
  startMate: () => Promise<string | undefined>;
  now?: number;
  log?: (line: string) => void;
  /** The other machines' beats; default the live store's. */
  beats?: (docks: readonly string[]) => Promise<Beats | null | undefined>;
  /** The live store's password; default this fleet home's secret. */
  password?: () => Promise<string>;
  /** The machine's test lock file; tests use their own. */
  lock?: string | null;
  /** The programs a shell runs; tests pass a stand-in. */
  children?: Parameters<typeof onlyShellIn>[1];
}

interface Dock {
  name: string;
  path: string;
  plan: Plan;
  landings: Waiting[];
}

const words = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** The agents at work, the test runs of these projects and their landings. */
function stepsNow(
  rt: StandstillRuntime,
  docks: Dock[],
  agents: readonly Terminal[],
  lock: string | null,
  now: number,
): Step[] {
  const steps: Step[] = [];
  for (const t of agents) {
    if (agentState(t) !== "working") continue;
    const task = (t.labels[LABEL_TASK] ?? "").toLowerCase();
    steps.push({
      key: `agent ${t.address}`,
      kind: "agent",
      from: Math.max(t.status_ms ?? t.created_ms, rt.tasks.get(task) ?? 0),
    });
  }
  const fold = (p: string) =>
    `${p.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()}/`;
  for (const r of lock === null ? [] : runningSuites(lock)) {
    const repo = fold(r.repo ?? repoOfFolder(r.cwd) ?? r.cwd);
    if (!docks.some((d) => repo.startsWith(fold(d.path)))) continue;
    steps.push({
      key: `check ${r.pid} ${r.started}`,
      kind: `check ${r.kind ?? "agent"}`,
      from: Date.parse(r.started) || now,
    });
  }
  for (const d of docks)
    for (const w of d.landings)
      if (w.state === "landing" && w.runner_died !== true)
        steps.push({
          key: `landing ${d.name}#${w.task}`,
          kind: "landing",
          from: Date.parse(w.updated_at) || now,
        });
  // Another machine's clock can be ahead of this one's.
  return steps.map((s) => ({ ...s, from: Math.min(s.from, now) }));
}

/** Puts the steps in the book; true when one of them runs and is inside its limit. */
function followSteps(
  book: Book,
  steps: Step[],
  limit: number,
  now: number,
): boolean {
  const allowed = (kind: string): number => {
    const last = book.lastRun[kind];
    return last === undefined
      ? UNKNOWN_LIMITS * limit
      : Math.max(limit, OF_LAST_RUN * last);
  };
  const next: Book["steps"] = {};
  for (const s of steps)
    next[s.key] = { kind: s.kind, from: s.from, seen: now };
  for (const [key, was] of Object.entries(book.steps)) {
    if (next[key]?.from === was.from) continue;
    // It ended. An agent's short stretches say nothing of how long a long one takes.
    const ran = was.seen - was.from;
    book.moved = Math.max(book.moved, was.seen);
    // One that hung and was ended does not raise the limit without end.
    if (was.kind !== "agent" || ran >= limit)
      book.lastRun[was.kind] = Math.min(ran, 2 * allowed(was.kind));
  }
  book.steps = next;
  for (const s of steps) book.moved = Math.max(book.moved, s.from);
  return steps.some((s) => now - s.from <= allowed(s.kind));
}

const firstLine = (s: string | undefined): string =>
  (s ?? "").split(/\r?\n/)[0]?.trim() ?? "";

/** What a Task waits for, as the program already has it. */
function reasonOf(d: Dock, item: PlanItem, fleetHome: string): string {
  const id = item.id.toLowerCase();
  const landing = d.landings.find((w) => w.task.toLowerCase() === id);
  if (landing !== undefined)
    return `its landing, ${landing.state}${landing.reason === undefined ? "" : `: ${firstLine(landing.reason)}`}`;
  if (item.status === "review") return "the First Mate's review";
  if (item.status !== "doing") return heldReason(item.authorized?.waits);
  const held = isCommanderQuotaHeld(fleetHome, item.id);
  if (held !== undefined)
    return `its agent's usage limit, which resets at ${held.resets_at}`;
  try {
    const last = lastStatus(
      taskHistory(readLedger(ledgerPath(d.path)).records, item.id).reports,
    );
    if (last !== null && last.state !== "working")
      return `an answer to its agent's report, ${last.state}: ${firstLine(last.line)}`;
  } catch {
    // no ledger that can be read: nothing more is known
  }
  return "its agent, which does nothing";
}

const clip = (s: string, most: number): string =>
  s.length > most ? `${s.slice(0, most - 3).trimEnd()}...` : s;

/** One line of at most `max` characters that names as many Tasks as fit. */
function alarmLine(waiting: Standing[], quietMs: number, max: number): string {
  // An @name in a chat line wakes that agent.
  const each = waiting.map(
    (t) =>
      `${t.id} "${cleanWords(t.title, 60)}" (${t.spacedock}) waits for ${clip(t.why.replace(/@/g, "").replace(/\s+/g, " ").trim(), 140)}`,
  );
  const line = (n: number) =>
    `Ordered work stands still: ${someOf(each, n)}. No agent, check or merge has moved for ${Math.floor(quietMs / 60_000)} min.`;
  let n = each.length;
  while (n > 1 && line(n).length > max) n--;
  return clip(line(n), max);
}

/** Whether a decision of this Task, or of a Target under it, waits for the owner. */
function heldForOwner(plan: Plan, item: PlanItem): boolean {
  const under = new Set([
    item.id,
    ...plan.items.filter((i) => i.parent === item.id).map((i) => i.id),
  ]);
  return plan.items.some(
    (q) =>
      q.hold !== undefined &&
      q.hold.state !== "answered" &&
      waitsForOwner(q.hold) &&
      under.has(q.hold.origin),
  );
}

/** Whether a Task is ordered work that waits, `quietFrom` being when the last thing moved. */
function isOrdered(
  rt: StandstillRuntime,
  plan: Plan,
  i: PlanItem,
  quietFrom: number,
  agents: readonly Terminal[],
): boolean {
  if (i.level !== "task" || i.hold !== undefined || i.status === "done")
    return false;
  if (isStandingTask(i, plan)) return false;
  if (isAuthorized(i)) return true;
  if (i.status !== "doing" && i.status !== "review") return false;
  if (heldForOwner(plan, i)) return false;
  const id = i.id.toLowerCase();
  const moved = Math.max(
    rt.tasks.get(id) ?? 0,
    Date.parse(i.started ?? "") || 0,
    // Another machine's report is in the shared plan only.
    ...(i.unhandled ?? []).map((u) => Date.parse(u.at) || 0),
    ...agents
      .filter((t) => t.labels[LABEL_TASK]?.toLowerCase() === id)
      .map((t) => t.status_ms ?? 0),
  );
  return moved >= quietFrom - DAY_MS;
}

interface Waits {
  d: Dock;
  item: PlanItem;
}

/** Writes one line of the alarm in the team chat. */
async function sayLine(
  fleetHome: string,
  line: string,
  id: string,
): Promise<void> {
  const chat = chatRoot({ fleetHome });
  await say(chat.path, SPEAKER, "all", line, {
    mirrorDir: spacedockMirrorDir(chat.path, { fleetHome }),
    input: id,
  });
}

/** Says once that the store has not answered for `limit`: a stopped watcher elsewhere would go unseen. */
async function tellOfBlind(
  o: StandstillOptions,
  book: Book,
  waiting: Waits[],
  teller: string,
  limit: number,
  now: number,
): Promise<string | undefined> {
  book.blind ??= { since: now };
  // Across a gap (no watcher ran, or the machine slept) the store was not asked: that time does not count.
  const since = Math.max(book.blind.since, book.clock);
  if (book.blind.told === true || now - since < limit) return undefined;
  const n = waiting.length;
  const line = `This machine's watcher can no longer see the other machines: the live store has not answered for ${Math.floor((now - since) / 60_000)} min. If the watcher on ${teller} stops, nobody is told here of the ${n} ordered Task${n === 1 ? "" : "s"}: ${someOf(
    waiting.map((w) => w.item.id),
    5,
  )}.`;
  await sayLine(o.fleetHome, line, `store-unanswered-${since}`);
  book.blind.told = true;
  o.log?.(`standstill: ${line}`);
  return line;
}

/** Says that the watcher that should tell of `waiting` does not run, when it is this machine's turn to. */
async function tellOfStopped(
  rt: StandstillRuntime,
  o: StandstillOptions,
  book: Book,
  waiting: Waits[],
  teller: string,
  home: string | undefined,
  limit: number,
  now: number,
): Promise<string | undefined> {
  if (now - rt.asked < Math.min(limit / 6, ASK_MS)) return undefined;
  rt.asked = now;
  const { fleetHome } = o;
  const docks = [...new Set(waiting.map((w) => w.d.name))];
  const b = await (o.beats ?? ((d) => readBeats(fleetHome, d, o.password)))(
    docks,
  );
  if (b === null) return tellOfBlind(o, book, waiting, teller, limit, now);
  delete book.blind;
  if (b === undefined) return undefined;
  const silent = silentBefore(b, teller, home, limit);
  const [first, ...more] = silent;
  if (first === undefined) return undefined;
  // The same on every machine. The mark is in the shared plan, so the next one in turn does not say it again.
  const id = `watcher-down-${first.name}-${first.at}`;
  const marked = waiting.some((w) =>
    w.d.plan.items.some((i) => i.news?.includes(id)),
  );
  if (book.down === id || marked) return undefined;
  const min = Math.floor((b.now - first.at) / 60_000);
  const others =
    more.length === 0
      ? ""
      : ` None runs on ${clip(more.map((m) => m.name).join(", "), 100)} either.`;
  const n = waiting.length;
  const line = `The fleet watcher on ${first.name} has not run for ${min} min, and ${n} ordered Task${n === 1 ? " waits" : "s wait"}: ${someOf(
    waiting.map((w) => w.item.id),
    5,
  )}.${others} To start it, run on ${first.name}: fleetctl watch --terminal`;
  await sayLine(fleetHome, line, id);
  book.down = id;
  const w = waiting[0] as Waits;
  await updatePlan(w.d.path, {}, (p) => ({
    plan: p && {
      ...p,
      items: p.items.map((i) =>
        i.id === w.item.id
          ? { ...i, news: [...(i.news ?? []).slice(-6), id] }
          : i,
      ),
    },
    result: undefined,
  })).catch((e) => o.log?.(`standstill: not marked in the plan: ${words(e)}`));
  o.log?.(`standstill: ${line}`);
  return line;
}

/** One look. Resolves with the line it said, when it said one. */
export async function standstillPass(
  rt: StandstillRuntime,
  o: StandstillOptions,
): Promise<string | undefined> {
  const { fleetHome } = o;
  const limit = standstillLimitMs(fleetHome);
  if (limit === null) return undefined;
  const now = o.now ?? Date.now();
  const book = readBook(fleetHome, now);
  if (now - book.looked > GAP_MS) book.clock = now;
  book.looked = now;

  let terminals: readonly Terminal[] = [];
  try {
    terminals = (await o.list()).filter((t) => t.state !== "finished");
  } catch (e) {
    o.log?.(`standstill: the core did not answer (${words(e)})`);
  }
  const docks: Dock[] = [];
  let unread = false;
  for (const s of listSpacedocks({ fleetHome })) {
    if (!s.exists || s.status === "paused") continue;
    try {
      const plan = readPlan(s.path);
      if (plan === undefined) continue;
      readMoves(rt, s.path);
      docks.push({
        name: s.name,
        path: s.path,
        plan,
        landings: landStatus(s.path),
      });
    } catch (e) {
      unread = true;
      o.log?.(`standstill ${s.name}: ${words(e)}`);
    }
  }

  const agents = terminals.filter((t) =>
    ["commander", ROLE_FIGHTER].includes(t.labels[LABEL_ROLE] ?? ""),
  );
  book.moved = Math.max(
    book.moved,
    Math.min(now, Math.max(rt.moved, ...agents.map((t) => t.status_ms ?? 0))),
  );
  const lock = o.lock === undefined ? testLockPath() : o.lock;
  const runs = followSteps(
    book,
    stepsNow(rt, docks, agents, lock, now),
    limit,
    now,
  );

  const quietFrom = Math.max(book.clock, book.moved);
  const waiting = docks
    .flatMap((d) =>
      d.plan.items
        .filter((i) => isOrdered(rt, d.plan, i, quietFrom, agents))
        .map((item) => ({
          d,
          item,
          key: `${d.name}#${item.id}`,
          since: Date.parse(item.authorized?.at ?? item.started ?? "") || 0,
        })),
    )
    .sort((a, b) => a.since - b.since);

  // It moves again, or nothing is left of it: that standstill is over.
  if (
    book.told !== undefined &&
    (book.moved > book.told.at || (waiting.length === 0 && !unread))
  ) {
    delete book.told;
    delete book.started;
    withdrawWakes(o.wakes, (e) => e.reason === STANDSTILL_REASON);
  }

  const mates = terminals.filter(
    (t) => t.labels[LABEL_ROLE] === FIRST_MATE_ROLE,
  );
  const mateHere = mates.filter((t) => !t.address.includes("/"));
  const home = readFleetSettings(fleetHome)?.plan_home_sector;
  // One machine tells: the First Mate's own, and the plan home when none is in sight.
  const ours =
    mateHere.length > 0 ||
    (!firstMateIsRemote(mates) &&
      (home === undefined || home === thisSector({ fleetHome })));

  if (!ours && waiting.length > 0) {
    // The First Mate's machine should tell, or the plan home.
    const at = mates.find((t) => t.address.includes("/"))?.address;
    const teller = at?.slice(0, at.indexOf("/")) ?? (home as string);
    const line = await tellOfStopped(
      rt,
      o,
      book,
      waiting,
      teller,
      home,
      limit,
      now,
    );
    writeBook(fleetHome, book);
    return line;
  }

  const fresh = waiting.filter(
    (w) => book.told?.tasks.includes(w.key) !== true,
  );
  const due = fresh.some((w) => now - Math.max(quietFrom, w.since) >= limit);
  if (runs || !ours || waiting.length === 0 || (!due && !book.told)) {
    writeBook(fleetHome, book);
    return undefined;
  }

  const lives = mateHere.some((t) => !onlyShellIn(t, o.children));
  let mate = "The First Mate is being woken.";
  if (!lives && (due || now - (book.started ?? 0) >= limit)) {
    book.started = now;
    const why = await o.startMate().catch(words);
    o.log?.(
      `standstill: the First Mate was not running and ${why === undefined ? "was started" : `could not be started: ${why}`}`,
    );
    mate =
      why === undefined
        ? "The First Mate was not running: it was started again."
        : `The First Mate is not running and could not be started (${firstLine(why).slice(0, 120)}). To start it: fleetctl hq`;
  }
  if (!due) {
    writeBook(fleetHome, book);
    return undefined;
  }

  const what = alarmLine(
    fresh.map((w) => ({
      spacedock: w.d.name,
      id: w.item.id,
      title: w.item.title,
      why: reasonOf(w.d, w.item, fleetHome),
    })),
    now - quietFrom,
    MAX_LINE - mate.length - 1,
  );
  const line = `${what} ${mate}`;
  // The same name for the same standstill: said once, also when this ends before the book is written.
  const id = `standstill-${quietFrom}-${fresh[0]?.key}`;
  enqueueWake(o.wakes, {
    id,
    ts: new Date(now).toISOString(),
    spacedock: fresh[0]?.d.name as string,
    state: "blocked",
    line: `${what} Find out why and get it going: fleetctl bearings`,
    reason: STANDSTILL_REASON,
  });
  await sayLine(fleetHome, line, id);
  book.told = {
    at: now,
    tasks: [...(book.told?.tasks ?? []), ...fresh.map((w) => w.key)],
  };
  writeBook(fleetHome, book);
  o.log?.(`standstill: ${line}`);
  return line;
}
