// One thing wakes the First Mate once, and only while it is open (task P30.SS1.SH1.T66). On 25 Dec the same six
// findings, three blocked keys and a done report woke it two or three times each: every machine has its own ledger and
// its own wake queue, both send to the one First Mate, and a wake that waited while the First Mate worked was sent after
// its cause was gone.
//
// Before a delivery, each queued report or finding is judged twice:
//   1. Is it over? This machine's ledger and plan say so: its key or finding was resolved after it, or its Task was
//      accepted or landed after it. Such a wake leaves the queue untold.
//   2. Was it told? The First Mate's own machine keeps what the First Mate was told, `watcher/wake/told.json`. The sending
//      machine asks it (`fleetctl wake ask`, run there through herdr-core), sends, then confirms (`fleetctl wake told`).
//
// A thing is named by project, Task, state and key (or finding). A report with no key is named by its words as well,
// since nothing else tells a second `done` from the first. A thing that ended and opened again is told again: ended by
// `resolved`, or, for a report, by a message to its Task or a new dispatch, so an agent that is still blocked after the
// First Mate's answer is heard.
//
// Nothing is lost on the way: `ask` only reserves a thing for LEASE_MS, and until the send is confirmed another machine
// keeps its own copy queued. When the First Mate's machine cannot be asked (an older fleetctl, a cut link), the wake is
// sent on what this machine knows: told twice is better than never. A wake of any other kind is not judged.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { BERTH_PREFIX } from "./berth.ts";
import { forgetQueued } from "./change-check.ts";
import { DISPATCH_EVENT } from "./dispatch.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import type { HcClient } from "./herdr/client.ts";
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
import { execOnSector } from "./sector.ts";
import { VICE_FINDING_KIND } from "./vice-admiral.ts";
import type { WakeEntry, WakeGate } from "./wake-queue.ts";

/** How long a thing asked for stays reserved for the machine that asked, unless it confirms or lets go. */
export const LEASE_MS = 2 * 60_000;
/** Seconds the First Mate's machine has to answer. */
const ASK_SECONDS = 30;
/** Told things kept; the oldest go first, and a forgotten one can only be told again. */
const MAX_TOLD = 5000;
/** The states a Task's acceptance or landing ends. A question stays open until it is answered. */
const ENDED_BY_LANDING = ["done", "blocked", "failed"];

/** A queued wake as the First Mate's machine is asked about it. */
export interface Offer {
  id: string;
  spacedock: string;
  kind: string;
  /** The Task of a report; absent for a finding. */
  task?: string;
  state: string;
  key?: string;
  /** A hash of the words, for a report with no key. */
  words?: string;
  ts: string;
  /** When this thing last ended before this wake, by the asker's ledger; "" when it never did. */
  since: string;
}

/** `tell` it; it is `over`; it was `told`; or another machine is telling it now, so `wait`. */
export type Verdict = "tell" | "over" | "told" | "wait";

interface Told {
  /** When the thing that was told was opened. */
  ts: string;
  /** Reserved until then (ms) and not told yet; absent once told. */
  until?: number;
  by?: string;
}

interface HomeOptions {
  fleetHome?: string;
  now?: () => number;
}

const lower = (s: string): string => s.toLowerCase();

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
  const base = { id: e.id, spacedock: e.spacedock, ts: e.ts, since: "" };
  if (e.kind === VICE_FINDING_KIND && e.key !== undefined)
    return { ...base, kind: e.kind, state: e.state, key: e.key };
  const task = taskOf(e.actor);
  if (e.kind !== REPORT_KIND || task === undefined) return undefined;
  return {
    ...base,
    kind: e.kind,
    task,
    state: e.state,
    ...(e.key === undefined
      ? {
          words: createHash("sha256")
            .update(e.line.trim())
            .digest("hex")
            .slice(0, 16),
        }
      : { key: e.key }),
  };
}

/** Whether a record resolves the offer's key or finding. */
function resolves(r: LedgerRecord, o: Offer): boolean {
  if (r.kind !== o.kind || o.key === undefined) return false;
  if (r.data?.key !== o.key || r.data?.state !== RESOLVED) return false;
  return o.kind === VICE_FINDING_KIND || same(taskOf(r.actor), o.task);
}

/** Whether what comes after this record is a new occasion: the same report after it is told again. */
function ends(r: LedgerRecord, o: Offer): boolean {
  if (resolves(r, o)) return true;
  if (o.kind !== REPORT_KIND) return false;
  if (r.kind === INBOX_ACCEPTED || r.kind === DISPATCH_EVENT)
    return same(r.data?.task, o.task);
  return (
    o.key === undefined &&
    r.kind === REPORT_KIND &&
    r.data?.state !== o.state &&
    same(taskOf(r.actor), o.task)
  );
}

const landed = (r: LedgerRecord, o: Offer): boolean =>
  (r.kind === "ship.merge" || r.kind === LAND_LANDED_EVENT) &&
  same(r.data?.task, o.task);

/** Whether the plan has the Task done, by an acceptance or a landing no older than the report. */
function planEnds(item: PlanItem | undefined, o: Offer): boolean {
  if (item?.status !== "done") return false;
  const at = [item.accepted?.at, item.completed].filter(
    (x): x is string => x !== undefined,
  );
  return at.some((x) => Date.parse(x) >= Date.parse(o.ts));
}

/** What one machine's ledger and plan say of an offer: whether it is over, and when it last ended before. */
export function judge(
  o: Offer,
  records: readonly LedgerRecord[],
  item: PlanItem | undefined,
): { over: boolean; since: string } {
  // Its own ledger has the record: order in the file decides. Another machine's has not: the times do.
  const at = records.findIndex((r) => r.id === o.id);
  let over =
    ENDED_BY_LANDING.includes(o.state) &&
    o.kind === REPORT_KIND &&
    planEnds(item, o);
  let since = "";
  records.forEach((r, i) => {
    if (at < 0 ? r.ts > o.ts : i > at) {
      if (
        resolves(r, o) ||
        (ENDED_BY_LANDING.includes(o.state) && landed(r, o))
      )
        over = true;
    } else if (i !== at && r.ts > since && ends(r, o)) since = r.ts;
  });
  return { over, since };
}

/** Judge offers by this machine's ledgers and plans. One that cannot be read says nothing is over. */
function judgeHere(
  offers: readonly Offer[],
  o: HomeOptions,
): Map<string, { over: boolean; since: string }> {
  const out = new Map<string, { over: boolean; since: string }>();
  const docks = listSpacedocks({ fleetHome: o.fleetHome });
  for (const name of new Set(offers.map((x) => lower(x.spacedock)))) {
    const dock = docks.find((d) => d.exists && lower(d.name) === name);
    if (dock === undefined) continue;
    let records: LedgerRecord[] = [];
    let items: PlanItem[] = [];
    try {
      records = readLedger(ledgerPath(dock.path)).records;
    } catch {
      // an unreadable ledger proves nothing over
    }
    try {
      items = readPlan(dock.path)?.items ?? [];
    } catch {
      // nor does an unreadable plan
    }
    for (const x of offers)
      if (lower(x.spacedock) === name)
        out.set(
          x.id,
          judge(
            x,
            records,
            items.find((i) => same(i.id, x.task)),
          ),
        );
  }
  return out;
}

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

function readTold(file: string): Record<string, Told> {
  if (!existsSync(file)) return {};
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { told?: unknown };
    return typeof v.told === "object" && v.told !== null
      ? (v.told as Record<string, Told>)
      : {};
  } catch {
    return {}; // a broken list can only have things told again
  }
}

function writeTold(file: string, told: Record<string, Told>): void {
  const kept = Object.entries(told)
    .sort((a, b) => b[1].ts.localeCompare(a[1].ts))
    .slice(0, MAX_TOLD);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(
    tmp,
    `${JSON.stringify({ v: 1, told: Object.fromEntries(kept) })}\n`,
  );
  renameSync(tmp, file);
}

const homeOf = (o: HomeOptions): string => o.fleetHome ?? getFleetHome();
const LOCK = { lockTimeoutMs: 10_000 };

export interface AskMessage {
  by: string;
  offers: Offer[];
}

export interface ToldMessage {
  by: string;
  /** Things the First Mate was sent. */
  told: { thing: string; ts: string }[];
  /** Things asked for and not sent. */
  letGo: string[];
}

/** On the First Mate's machine: which of the offers to tell. Those are reserved for the asker. */
export async function answerWakeAsk(
  m: AskMessage,
  o: HomeOptions = {},
): Promise<Record<string, Verdict>> {
  const file = toldFile(homeOf(o));
  const here = judgeHere(m.offers, o);
  return withLedgerLock(file, LOCK, () => {
    const told = readTold(file);
    const now = (o.now ?? Date.now)();
    const out: Record<string, Verdict> = {};
    for (const x of m.offers) {
      const mine = here.get(x.id);
      if (mine?.over) {
        out[x.id] = "over";
        continue;
      }
      const thing = thingOf(x);
      const was = told[thing];
      const since =
        mine !== undefined && mine.since > x.since ? mine.since : x.since;
      if (was?.until !== undefined && was.until > now && was.by !== m.by)
        out[x.id] = "wait";
      else if (was !== undefined && was.until === undefined && since < was.ts)
        out[x.id] = "told";
      else {
        out[x.id] = "tell";
        told[thing] = { ts: x.ts, until: now + LEASE_MS, by: m.by };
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
  await withLedgerLock(file, LOCK, () => {
    const told = readTold(file);
    for (const x of m.told) told[x.thing] = { ts: x.ts };
    for (const thing of m.letGo)
      if (told[thing]?.until !== undefined && told[thing]?.by === m.by)
        delete told[thing];
    writeTold(file, told);
  });
}

// ---------------------------------------------------------------------------
// The sending machine's side

export interface GateOptions extends HomeOptions {
  /** Runs `fleetctl <args>` on the First Mate's machine with this text as its input, and gives what it printed. */
  onMachine?: (
    machine: string,
    args: string[],
    input: string,
  ) => Promise<string>;
  log?: (line: string) => void;
}

function overCore(client: HcClient): NonNullable<GateOptions["onMachine"]> {
  return async (machine, args, input) => {
    const program = await fleetctlOn(
      client,
      machine,
      remoteProgram(process.env),
    );
    const r = await execOnSector(client, [program, ...args], {
      on: machine,
      timeout: ASK_SECONDS,
      input: new TextEncoder().encode(input),
    });
    if (r.timedOut || r.code !== 0)
      throw new Error(
        `fleetctl ${args.join(" ")} ${r.timedOut ? "timed out" : `exited ${r.code}`}`,
      );
    return new TextDecoder().decode(r.stdout);
  };
}

/** The gate `deliverWakes` and the Stop hook send through. Without a client only this machine is asked. */
export function createWakeGate(
  client: HcClient | undefined,
  o: GateOptions = {},
): WakeGate {
  const by = `${hostname()}#${process.pid}`;
  const run =
    o.onMachine ?? (client === undefined ? undefined : overCore(client));
  return {
    async ask(entries, machine) {
      const offers = new Map<string, Offer>();
      for (const e of entries) {
        const x = offerOf(e);
        if (x !== undefined) offers.set(e.id, x);
      }
      const verdicts = new Map<string, Verdict>();
      for (const [id, j] of judgeHere([...offers.values()], o)) {
        if (j.over) verdicts.set(id, "over");
        else (offers.get(id) as Offer).since = j.since;
      }
      // One thing twice in one batch: the newest speaks for it.
      const newest = new Map<string, Offer>();
      for (const x of offers.values()) {
        if (verdicts.has(x.id)) continue;
        const thing = thingOf(x);
        const other = newest.get(thing);
        const older = other === undefined || other.ts <= x.ts ? other : x;
        if (older !== x) newest.set(thing, x);
        if (older !== undefined) verdicts.set(older.id, "told");
      }
      const asked = [...newest.values()];
      let at = machine !== undefined && run !== undefined ? machine : undefined;
      if (asked.length > 0) {
        const message: AskMessage = { by, offers: asked };
        let answer: Record<string, unknown> | undefined;
        if (at !== undefined && run !== undefined) {
          try {
            const text = await run(
              at,
              ["wake", "ask"],
              JSON.stringify(message),
            );
            answer = JSON.parse(text.trim().split("\n").pop() ?? "");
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
            told: mine
              .filter((x) => gone.has(x.id))
              .map((x) => ({ thing: thingOf(x), ts: x.ts })),
            letGo: mine.filter((x) => !gone.has(x.id)).map(thingOf),
          };
          try {
            if (at !== undefined && run !== undefined)
              await run(at, ["wake", "told"], JSON.stringify(message));
            else await answerWakeTold(message, o);
          } catch (e) {
            o.log?.(
              `wake: what was sent is not on record (${e instanceof Error ? e.message : String(e)}); another machine may tell it again`,
            );
          }
        },
      };
    },
  };
}
