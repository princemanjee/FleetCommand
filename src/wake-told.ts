// One thing wakes the First Mate once, and only while it is open (task P30.SS1.SH1.T66). On 25 Dec the same six
// findings, three blocked keys and a done report woke it two or three times each: every machine has its own ledger and
// its own wake queue, both send to the one First Mate, and a wake that waited while the First Mate worked was sent after
// its cause was gone.
//
// The rule in doubt: wake. A repeat costs a little; a lost wake leaves work stuck.
//
// Before a delivery, each queued report or finding is judged twice:
//   1. Is it over? The ledger that holds its record says so by what stands after it there: its key or finding resolved,
//      or, for a `done` only, its Task landed. A `done` that is its Task's only one is over too once the plan has the
//      Task done. Such a wake leaves the queue untold.
//   2. Was it told? The First Mate's own machine keeps what the First Mate was told, `watcher/wake/told.json`. The sending
//      machine asks it (`fleetctl wake ask`, run there through herdr-core), sends, then confirms (`fleetctl wake told`).
//
// A report is named by project, Task, state, key and words, so new words are always news; a finding by its key.
//
// The clocks of two machines are never compared. Each ledger counts how often a thing ended before a record of it:
// by `resolved` or, for a report, by a message to its Task, a new dispatch, and with no key another state. The list
// keeps, for the last telling, each machine's count. A machine whose count changed has it open again: told. A machine
// not in the list yet has the same thing from its own ledger: it is dropped only when the machine that told it answers
// (`fleetctl wake stands`) that its own is open still, at the count that was told. No answer, or another count: told.
//
// Nothing is lost on the way: `ask` only reserves a thing for LEASE_MS, and until the send is confirmed another machine
// keeps its own copy queued. When the First Mate's machine cannot be asked (an older fleetctl, a cut link), the wake is
// sent on what this machine knows. A wake of any other kind is not judged.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { BERTH_PREFIX } from "./berth.ts";
import { forgetQueued } from "./change-check.ts";
import { DISPATCH_EVENT } from "./dispatch.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import { INBOX_ACCEPTED } from "./inbox.ts";
import { LAND_LANDED_EVENT } from "./land.ts";
import {
  type LedgerRecord,
  ledgerPath,
  readLedger,
  withLedgerLock,
} from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { type PlanItem, readPlan } from "./plan-store.ts";
import { REPORT_KIND, RESOLVED } from "./report.ts";
import { execOnSector, listSectors } from "./sector.ts";
import { VICE_FINDING_KIND } from "./vice-admiral.ts";
import type { WakeEntry, WakeGate } from "./wake-queue.ts";

/** How long a thing asked for stays reserved for the machine that asked, unless it confirms or lets go. */
export const LEASE_MS = 2 * 60_000;
/** Seconds the First Mate's machine has to answer, and in that time the machine it asks in turn. */
const ASK_SECONDS = 30;
const STANDS_SECONDS = 10;
/** Told things kept; the oldest go first, and a forgotten one can only be told again. */
const MAX_TOLD = 5000;

/** A queued wake as the First Mate's machine is asked about it. */
export interface Offer {
  id: string;
  spacedock: string;
  kind: string;
  /** The Task of a report; absent for a finding. */
  task?: string;
  state: string;
  key?: string;
  /** A hash of a report's words. */
  words?: string;
  /** How often this thing ended before this record, by the asker's own ledger. */
  count: number;
  /** A `done` with no other `done` of its Task since the dispatch: the Task's acceptance can only mean this one. */
  only?: boolean;
}

/** `tell` it; it is `over`; it was `told`; or another machine is telling it now, so `wait`. */
export type Verdict = "tell" | "over" | "told" | "wait";

interface Told {
  /** The machine that told it last. Absent while it was only reserved. */
  by?: string;
  /** For each machine that had it open at that telling, its count. */
  counts: Record<string, number>;
  /** Reserved for this process until then (this machine's clock). */
  lease?: { by: string; until: number };
}

interface HomeOptions {
  fleetHome?: string;
  now?: () => number;
  /** This machine's name in the list; default its host name (tests give each fleet home its own). */
  machine?: string;
}

const lower = (s: string): string => s.toLowerCase();
const canonHost = (s: string): string =>
  lower(s.trim()).replace(/\.local$/, "");
const machineName = (o: HomeOptions): string =>
  canonHost(o.machine ?? hostname());

const same = (a: unknown, b: string | undefined): boolean =>
  typeof a === "string" && b !== undefined && lower(a) === lower(b);

/** The name of the thing a wake is about, the same on every machine. */
export function thingOf(o: Offer): string {
  return JSON.stringify([
    lower(o.spacedock),
    o.kind,
    lower(o.task ?? ""),
    o.state,
    o.key ?? "",
    o.words ?? "",
  ]);
}

function taskOf(actor: string | undefined): string | undefined {
  if (actor === undefined) return undefined;
  return actor.startsWith(BERTH_PREFIX)
    ? actor.slice(BERTH_PREFIX.length)
    : actor;
}

/** The offer for a queued wake, or undefined for a kind that is not judged. */
function offerOf(e: WakeEntry): Offer | undefined {
  const base = { id: e.id, spacedock: e.spacedock, state: e.state, count: 0 };
  const key = e.key === undefined ? {} : { key: e.key };
  if (e.kind === VICE_FINDING_KIND && e.key !== undefined)
    return { ...base, ...key, kind: e.kind };
  const task = taskOf(e.actor);
  if (e.kind !== REPORT_KIND || task === undefined) return undefined;
  const words = createHash("sha256")
    .update(e.line.trim())
    .digest("hex")
    .slice(0, 16);
  return { ...base, ...key, kind: e.kind, task, words };
}

const reportOf = (r: LedgerRecord, o: Offer): boolean =>
  r.kind === REPORT_KIND && same(taskOf(r.actor), o.task);

/** Whether a record resolves the offer's key or finding. */
function resolves(r: LedgerRecord, o: Offer): boolean {
  if (r.kind !== o.kind || o.key === undefined) return false;
  if (r.data?.key !== o.key || r.data?.state !== RESOLVED) return false;
  return o.kind === VICE_FINDING_KIND || reportOf(r, o);
}

/** Whether what comes after this record is a new occasion: the same report after it is told again. */
function ends(r: LedgerRecord, o: Offer): boolean {
  if (resolves(r, o)) return true;
  if (o.kind !== REPORT_KIND) return false;
  if (r.kind === INBOX_ACCEPTED || r.kind === DISPATCH_EVENT)
    return same(r.data?.task, o.task);
  return o.key === undefined && reportOf(r, o) && r.data?.state !== o.state;
}

const landed = (r: LedgerRecord, o: Offer): boolean =>
  (r.kind === "ship.merge" || r.kind === LAND_LANDED_EVENT) &&
  same(r.data?.task, o.task);

/** What the ledger that holds the offer's record says of it. A ledger without the record says nothing. */
export function judge(
  o: Offer,
  records: readonly LedgerRecord[],
): { over: boolean; count: number; only: boolean } {
  const at = records.findIndex((r) => r.id === o.id);
  const none = { over: false, count: 0, only: false };
  if (at < 0) return none;
  const before = records.slice(0, at);
  const after = records.slice(at + 1);
  const isDone = o.kind === REPORT_KIND && o.state === "done";
  const dispatched = before.map(
    (r) => r.kind === DISPATCH_EVENT && same(r.data?.task, o.task),
  );
  return {
    over: after.some((r) => resolves(r, o) || (isDone && landed(r, o))),
    count: before.filter((r) => ends(r, o)).length,
    only:
      isDone &&
      !before
        .slice(dispatched.lastIndexOf(true) + 1)
        .some((r) => reportOf(r, o) && r.data?.state === "done"),
  };
}

/** The records and plan items of a project on this machine; empty when they cannot be read, which proves nothing. */
function projectHere(
  spacedock: string,
  o: HomeOptions,
): { records: LedgerRecord[]; items: PlanItem[] } {
  let records: LedgerRecord[] = [];
  let items: PlanItem[] = [];
  const dock = listSpacedocks({ fleetHome: o.fleetHome }).find(
    (d) => d.exists && same(d.name, spacedock),
  );
  if (dock === undefined) return { records, items };
  try {
    records = readLedger(ledgerPath(dock.path)).records;
  } catch {
    // left empty
  }
  try {
    items = readPlan(dock.path)?.items ?? [];
  } catch {
    // left empty
  }
  return { records, items };
}

/** Each project of the offers is read once. */
function projects(
  o: HomeOptions,
): (x: Offer) => ReturnType<typeof projectHere> {
  const read = new Map<string, ReturnType<typeof projectHere>>();
  return (x) => {
    const name = lower(x.spacedock);
    const got = read.get(name) ?? projectHere(name, o);
    read.set(name, got);
    return got;
  };
}

const planHasDone = (x: Offer, items: readonly PlanItem[]): boolean =>
  x.only === true && items.find((i) => same(i.id, x.task))?.status === "done";

// ---------------------------------------------------------------------------
// What the First Mate was told, kept on its own machine

export function toldFile(fleetHome: string): string {
  return joinPath(
    { platform: process.platform as Platform },
    fleetHome,
    "watcher",
    "wake",
    "told.json",
  );
}

function readTold(file: string): Map<string, Told> {
  if (!existsSync(file)) return new Map();
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { told?: unknown };
    return new Map(Array.isArray(v.told) ? (v.told as [string, Told][]) : []);
  } catch {
    return new Map(); // a broken list can only have things told again
  }
}

/** Oldest telling first. */
function writeTold(file: string, told: Map<string, Told>): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(
    tmp,
    `${JSON.stringify({ v: 2, told: [...told].slice(-MAX_TOLD) })}\n`,
  );
  renameSync(tmp, file);
}

const homeOf = (o: HomeOptions): string => o.fleetHome ?? getFleetHome();
const LOCK = { lockTimeoutMs: 10_000 };

export interface AskMessage {
  /** The asking process, for the reservation. */
  by: string;
  machine: string;
  offers: Offer[];
}

export interface ToldMessage {
  by: string;
  machine: string;
  /** Things the First Mate was sent. */
  told: { thing: string; count: number }[];
  /** Things asked for and not sent. */
  letGo: string[];
}

/** Asks a machine, by its host name, which of these are still open there at this count; the ids that are. */
export type Stands = (machine: string, offers: Offer[]) => Promise<string[]>;

/** On the machine that told them: the ids of the offers whose thing has not ended since the count given. */
export function answerWakeStands(
  offers: readonly Offer[],
  o: HomeOptions = {},
): string[] {
  const read = projects(o);
  return offers
    .filter((x) => {
      const { records } = read(x);
      return (
        records.length > 0 &&
        records.filter((r) => ends(r, x)).length === x.count
      );
    })
    .map((x) => x.id);
}

export interface AskOptions extends HomeOptions {
  stands?: Stands;
}

/** On the First Mate's machine: which of the offers to tell. Those are reserved for the asker. */
export async function answerWakeAsk(
  m: AskMessage,
  o: AskOptions = {},
): Promise<Record<string, Verdict>> {
  const file = toldFile(homeOf(o));
  const machine = canonHost(m.machine);
  const read = projects(o);
  // Told by another machine than the asker, which never had it at that telling: is it still open where it was told?
  // Asked before the lock is taken, since it may take a while.
  const ask = new Map<string, Offer[]>();
  const known = readTold(file);
  for (const x of m.offers) {
    const was = known.get(thingOf(x));
    if (was?.by === undefined || machine in was.counts) continue;
    const list = ask.get(was.by) ?? [];
    list.push({ ...x, count: was.counts[was.by] ?? -1 });
    ask.set(was.by, list);
  }
  const standing = new Set<string>();
  await Promise.all(
    [...ask].map(async ([by, offers]) => {
      try {
        const ids =
          by === machineName(o)
            ? answerWakeStands(offers, o)
            : await (o.stands ?? standsOverCore)(by, offers);
        for (const x of offers)
          if (ids.includes(x.id)) standing.add(`${x.id}|${by}|${x.count}`);
      } catch {
        // no answer: told again
      }
    }),
  );
  return withLedgerLock(file, LOCK, () => {
    const told = readTold(file);
    const now = (o.now ?? Date.now)();
    const out: Record<string, Verdict> = {};
    for (const x of m.offers) {
      if (planHasDone(x, read(x).items)) {
        out[x.id] = "over";
        continue;
      }
      const thing = thingOf(x);
      const was = told.get(thing) ?? { counts: {} };
      if (
        was.lease !== undefined &&
        was.lease.until > now &&
        was.lease.by !== m.by
      ) {
        out[x.id] = "wait";
        continue;
      }
      const covered =
        machine in was.counts
          ? was.counts[machine] === x.count
          : was.by !== undefined &&
            standing.has(`${x.id}|${was.by}|${was.counts[was.by]}`);
      if (covered) {
        out[x.id] = "told";
        told.set(thing, {
          ...was,
          counts: { ...was.counts, [machine]: x.count },
        });
      } else {
        out[x.id] = "tell";
        told.set(thing, { ...was, lease: { by: m.by, until: now + LEASE_MS } });
      }
    }
    writeTold(file, told);
    return out;
  });
}

/** On the First Mate's machine: what the asker sent, and what it lets go of. */
export async function answerWakeTold(
  m: ToldMessage,
  o: HomeOptions = {},
): Promise<void> {
  const file = toldFile(homeOf(o));
  const machine = canonHost(m.machine);
  await withLedgerLock(file, LOCK, () => {
    const told = readTold(file);
    for (const x of m.told) {
      told.delete(x.thing); // to the end: the newest telling
      told.set(x.thing, { by: machine, counts: { [machine]: x.count } });
    }
    for (const thing of m.letGo) {
      const was = told.get(thing);
      if (was?.lease?.by !== m.by) continue;
      if (was.by === undefined) told.delete(thing);
      else told.set(thing, { by: was.by, counts: was.counts });
    }
    writeTold(file, told);
  });
}

// ---------------------------------------------------------------------------
// Between machines

/** Runs `fleetctl <args>` on a machine with this text as its input, and gives what it printed. */
export type OnMachine = (
  machine: string,
  args: string[],
  input: string,
) => Promise<string>;

function overCore(client: HcClient, seconds: number): OnMachine {
  return async (machine, args, input) => {
    const program = await fleetctlOn(
      client,
      machine,
      remoteProgram(process.env),
    );
    const r = await execOnSector(client, [program, ...args], {
      on: machine,
      timeout: seconds,
      input: new TextEncoder().encode(input),
    });
    if (r.timedOut || r.code !== 0)
      throw new Error(
        `fleetctl ${args.join(" ")} ${r.timedOut ? "timed out" : `exited ${r.code}`}`,
      );
    return new TextDecoder().decode(r.stdout);
  };
}

const lastLine = (text: string): unknown =>
  JSON.parse(text.trim().split("\n").pop() ?? "");

/** `wake stands` on the machine with this host name, through this machine's core. */
const standsOverCore: Stands = async (host, offers) => {
  const session = await connectHc({ timeoutMs: 5000 });
  try {
    const client = createHcClient(session);
    await client.hello();
    const m = (await listSectors(client)).machines.find(
      (x) =>
        x.state === "connected" &&
        (canonHost(x.host ?? "") === host || canonHost(x.name) === host),
    );
    if (m === undefined) return [];
    const ids = lastLine(
      await overCore(client, STANDS_SECONDS)(
        m.name,
        ["wake", "stands"],
        JSON.stringify(offers),
      ),
    );
    return Array.isArray(ids) ? ids : [];
  } finally {
    session.close();
  }
};

export interface GateOptions extends AskOptions {
  onMachine?: OnMachine;
  log?: (line: string) => void;
}

/** The gate `deliverWakes` and the Stop hook send through. Without a client only this machine is asked. */
export function createWakeGate(
  client: HcClient | undefined,
  o: GateOptions = {},
): WakeGate {
  const me = machineName(o);
  const by = `${me}#${process.pid}`;
  const run =
    o.onMachine ??
    (client === undefined ? undefined : overCore(client, ASK_SECONDS));
  return {
    async ask(entries, machine) {
      const verdicts = new Map<string, Verdict>();
      // One thing twice in one batch: the newest speaks for it.
      const newest = new Map<string, Offer>();
      const read = projects(o);
      for (const e of entries) {
        const x = offerOf(e);
        if (x === undefined) continue;
        const { records, items } = read(x);
        const j = judge(x, records);
        x.count = j.count;
        x.only = j.only;
        if (j.over || planHasDone(x, items)) {
          verdicts.set(x.id, "over");
          continue;
        }
        const thing = thingOf(x);
        const other = newest.get(thing);
        const older = other !== undefined && other.count > x.count ? x : other;
        if (older !== undefined) verdicts.set(older.id, "told");
        if (older !== x) newest.set(thing, x);
      }
      const asked = [...newest.values()];
      let at = machine !== undefined && run !== undefined ? machine : undefined;
      if (asked.length > 0) {
        const message: AskMessage = { by, machine: me, offers: asked };
        let answer: Record<string, unknown> | undefined;
        if (at !== undefined && run !== undefined) {
          try {
            answer = lastLine(
              await run(at, ["wake", "ask"], JSON.stringify(message)),
            ) as Record<string, unknown>;
          } catch (e) {
            o.log?.(
              `wake: ${at} could not be asked what the First Mate was told (${e instanceof Error ? e.message : String(e)}); sent on what this machine knows`,
            );
            at = undefined;
          }
        }
        answer ??= await answerWakeAsk(message, o).catch(() => ({}));
        for (const x of asked) {
          const v = answer[x.id];
          verdicts.set(
            x.id,
            v === "over" || v === "told" || v === "wait" ? v : "tell",
          );
        }
      }
      const is = (e: WakeEntry): Verdict => verdicts.get(e.id) ?? "tell";
      const drop = entries.filter((e) => is(e) === "over" || is(e) === "told");
      return {
        tell: entries.filter((e) => is(e) === "tell"),
        drop,
        async settle(sent) {
          // A wake that left the queue is no change for the next sweep to tell.
          try {
            forgetQueued(
              homeOf(o),
              drop.map((e) => e.id),
            );
          } catch {
            // at worst one sweep tells it
          }
          const gone = new Set(sent.map((e) => e.id));
          const mine = asked.filter((x) => verdicts.get(x.id) === "tell");
          if (mine.length === 0) return;
          const message: ToldMessage = {
            by,
            machine: me,
            told: mine
              .filter((x) => gone.has(x.id))
              .map((x) => ({ thing: thingOf(x), count: x.count })),
            letGo: mine.filter((x) => !gone.has(x.id)).map(thingOf),
          };
          try {
            if (at !== undefined && run !== undefined)
              await run(at, ["wake", "told"], JSON.stringify(message));
            else await answerWakeTold(message, o);
          } catch (e) {
            o.log?.(
              `wake: what was sent is not on record (${e instanceof Error ? e.message : String(e)}); it may be told again`,
            );
          }
        },
      };
    },
  };
}
