// The Orchestrator hears from the program when authorized work stands still (task P30.SS2.SH1.T18): an authorized Task
// that has not started for 30 minutes, and fewer agents running than could while authorized Tasks wait. The same reason
// is said again only after 30 minutes. What was said is kept in `<fleet home>/director/orchestrator-told.json`.
// Standard library only.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { agentMissing, CLASS_LABEL } from "./adapters.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "./dispatch.ts";
import type { Terminal } from "./herdr/types.ts";
import { waitsForOwner } from "./hold-fields.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import type { Plan, PlanItem } from "./plan-store.ts";
import { lastStatus, taskHistory } from "./teardown.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** Whether a decision of this Task, or of a Target under it, waits for the owner. */
export function heldForOwner(plan: Plan, item: PlanItem): boolean {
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

/**
 * How many of the Commanders still open reported done and wait to be landed or closed: they run nothing. One sent back
 * to work after that report counts as running while its turn goes on.
 */
export function finishedAgents(
  terminals: readonly Terminal[],
  docks: readonly { name: string; root: string }[],
): number {
  const ledgers = new Map<string, readonly LedgerRecord[]>();
  return terminals.filter((t) => {
    const task = t.labels?.[LABEL_TASK];
    if (
      task === undefined ||
      t.labels?.[LABEL_ROLE] !== "commander" ||
      !t.labels[CLASS_LABEL] ||
      t.state === "finished" ||
      t.status?.state === "working" ||
      agentMissing(t)
    )
      return false;
    const root = docks.find(
      (d) => d.name === t.labels?.[LABEL_SPACEDOCK],
    )?.root;
    if (root === undefined) return false;
    let records = ledgers.get(root);
    if (records === undefined) {
      try {
        records = readLedger(ledgerPath(root)).records;
      } catch {
        records = []; // an unreadable ledger cannot show that it finished
      }
      ledgers.set(root, records);
    }
    return lastStatus(taskHistory(records, task).reports)?.state === "done";
  }).length;
}

export const TELL_AFTER_MS = 30 * 60_000;
/** The most Tasks one line names; the rest are counted. */
const NAMED = 5;

/** An authorized Task that has not started, and what it waits for. */
export interface Standing {
  spacedock: string;
  id: string;
  title: string;
  why: string;
}

interface Told {
  reason?: string;
  at?: string;
}

interface SlotsTold extends Told {
  /** Keys (`<spacedock>#<id>`) of waiting Tasks included in the last slots alert. */
  ids?: string[];
}

interface Book {
  tasks: Record<string, Told & { since: string }>;
  slots: SlotsTold;
}

const PLAT = { platform: process.platform as Platform };
const file = (fleetHome: string) =>
  joinPath(PLAT, fleetHome, "director", "orchestrator-told.json");

function readBook(fleetHome: string): Book {
  try {
    const raw = JSON.parse(readFileSync(file(fleetHome), "utf8")) as Book;
    return { tasks: raw.tasks ?? {}, slots: raw.slots ?? {} };
  } catch {
    return { tasks: {}, slots: {} };
  }
}

const due = (t: Told, reason: string, now: number): boolean =>
  t.reason !== reason || now - Date.parse(t.at ?? "") >= TELL_AFTER_MS;

/** The first `most` of them, and how many more there are. */
export const someOf = (words: string[], most: number): string =>
  words.length <= most
    ? words.join("; ")
    : `${words.slice(0, most).join("; ")}; and ${words.length - most} more`;

const some = (words: string[]): string => someOf(words, NAMED);

/** What a Task waits for in the Director's words (`authorized.waits`), without its count of minutes. */
export const heldReason = (waits: string | undefined): string =>
  waits?.replace(/\s*\(waiting [^)]*\)$/, "") ??
  "the Director, which has not started it yet";

/**
 * Tell the Orchestrator what is due about `waiting`. `free` says how many agents run and could, only when more could.
 * A line that cannot be delivered is said again on the next pass.
 */
export async function tellOfStanding(input: {
  fleetHome: string;
  now: number;
  waiting: readonly Standing[];
  /** Projects whose plan could not be read: their Tasks keep their clocks. */
  unread?: readonly string[];
  free?: string;
  tell: (line: string) => Promise<void>;
}): Promise<string[]> {
  const { fleetHome, now, waiting } = input;
  const book = readBook(fleetHome);
  const iso = new Date(now).toISOString();
  const tasks: Book["tasks"] = {};
  for (const [key, entry] of Object.entries(book.tasks))
    if (input.unread?.includes(key.slice(0, key.lastIndexOf("#"))))
      tasks[key] = entry;
  const late: { key: string; why: string; words: string }[] = [];
  for (const t of waiting) {
    const key = `${t.spacedock}#${t.id}`;
    const entry = book.tasks[key] ?? { since: iso };
    tasks[key] = entry;
    const waited = now - Date.parse(entry.since);
    if (waited >= TELL_AFTER_MS && due(entry, t.why, now))
      late.push({
        key,
        why: t.why,
        words: `${t.id} "${t.title}" (${t.spacedock}), ${Math.floor(waited / 60_000)} min, waits for ${t.why}`,
      });
  }
  const said: string[] = [];
  const send = async (line: string): Promise<boolean> => {
    try {
      await input.tell(line);
    } catch {
      return false;
    }
    said.push(line);
    return true;
  };
  if (
    late.length > 0 &&
    (await send(
      `Authorized work cannot start: ${some(late.map((l) => l.words))}`,
    ))
  )
    for (const l of late)
      Object.assign(tasks[l.key] as Told, { reason: l.why, at: iso });
  let slots = book.slots;
  if (input.free !== undefined && waiting.length > 0) {
    const ids = [
      ...new Set(waiting.map((t) => `${t.spacedock}#${t.id}`)),
    ].sort();
    const prev = new Set(slots.ids ?? []);
    const joined = ids.some((id) => !prev.has(id));
    const slotsDue =
      slots.at === undefined ||
      now - Date.parse(slots.at) >= TELL_AFTER_MS ||
      joined;
    const parts = [...waiting]
      .sort(
        (a, b) =>
          a.id.localeCompare(b.id) || a.spacedock.localeCompare(b.spacedock),
      )
      .map((t) => `${t.id}: ${t.why}`);
    if (
      slotsDue &&
      (await send(
        `Fewer agents run than could: ${input.free}, while ${waiting.length} authorized Task${waiting.length === 1 ? " waits" : "s wait"}: ${some(parts)}`,
      ))
    )
      slots = { ids, at: iso };
  }
  const path = file(fleetHome);
  mkdirSync(joinPath(PLAT, fleetHome, "director"), { recursive: true });
  refuseRealWrite(path, "the real fleet home");
  writeFileSync(path, `${JSON.stringify({ tasks, slots }, null, 2)}\n`);
  return said;
}
