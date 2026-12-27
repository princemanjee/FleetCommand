// The wake for a ready Task nobody prepared (task P28.SS4.SH1.T1). The Director starts by itself only Tasks their
// Captain prepared (`fleetctl task prepare`). One that stands ready and unprepared for longer than the charter's
// `prepare_wait_minutes` wakes its Captain, or the next level up that runs, at the end the First Mate.
//
// A wake costs a turn, so each Task is told of once: `<fleet home>/director/prepare.json` keeps since when it stands
// and whether its wake went out, until it is prepared or closed. What is due for one agent goes to it in one line. An
// orchestrator's terminal is typed into only while it is idle; until then a later pass tries again.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { onlyShellIn } from "./agent-here.ts";
import { ancestry, RANKS, rankForLevel } from "./chain.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK } from "./dispatch.ts";
import type { Terminal } from "./herdr/types.ts";
import { joinPath, type Platform } from "./paths.ts";
import { heldBy } from "./plan-rights.ts";
import { isPrepared, type Plan } from "./plan-store.ts";
import type { Party } from "./standing-orchestrators.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { enqueueWake, wakeQueuePaths } from "./wake-queue.ts";

const PLAT = { platform: process.platform as Platform };

export const DIRECTOR_PREPARE_WOKE_KIND = "director.prepare_woke";
/** Ids named in one line; the rest is counted. */
const NAMED = 10;

/** Why the Director leaves a Task nobody prepared. */
export const unpreparedLine = (id: string): string =>
  `waiting to be prepared: fleetctl task prepare ${id} --agent <template> --try "<step>"`;

/** A Task's clock and wake, by `<spacedock>#<task>`. */
type Book = Record<string, { since: string; woke?: string }>;

export const prepareBookPath = (fleetHome: string): string =>
  joinPath(PLAT, fleetHome, "director", "prepare.json");

function readBook(file: string): Book {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { tasks?: unknown };
    return typeof v.tasks === "object" && v.tasks !== null
      ? (v.tasks as Book)
      : {};
  } catch {
    return {}; // none yet, or a broken one: at worst a Task is told of once more
  }
}

function writeBook(file: string, tasks: Book): void {
  mkdirSync(joinPath(PLAT, file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify({ tasks }, null, 2)}\n`);
  renameSync(tmp, file);
}

export interface PrepareWake {
  spacedock: string;
  tasks: string[];
  to: Party;
}

export interface PreparePass {
  fleetHome: string;
  now: number;
  waitMinutes: number;
  /** The projects whose Tasks start by themselves, with the plan read this pass; undefined: it could not be read. */
  docks: readonly { name: string; root: string; plan: Plan | undefined }[];
  /** The ready Tasks nobody prepared. */
  unprepared: readonly { spacedock: string; id: string }[];
  terminals: readonly Terminal[];
  /** Types a line into an agent's terminal; false when it is not idle now. */
  wakeAgent?: (terminal: Terminal, line: string) => Promise<boolean>;
  note: (
    root: string,
    kind: string,
    data: Record<string, unknown>,
  ) => Promise<void>;
  log?: (line: string) => void;
}

/** The nearest level above a Task that runs, with its terminal; the First Mate (no terminal) when none does. */
function nearestUp(
  plan: Plan,
  spacedock: string,
  task: string,
  terminals: readonly Terminal[],
): { to: Party; terminal?: Terminal } {
  for (const up of ancestry(plan, task).slice(0, -1).reverse()) {
    const rank = rankForLevel(up.level);
    const terminal = terminals.find(
      (t) =>
        t.labels?.[LABEL_ROLE] === rank &&
        t.labels[LABEL_SPACEDOCK] === spacedock &&
        t.labels[heldBy(rank) ?? ""]?.toLowerCase() === up.id.toLowerCase() &&
        t.state !== "finished" &&
        !onlyShellIn(t),
    );
    if (terminal !== undefined) return { to: { rank, item: up.id }, terminal };
  }
  return { to: { rank: "machine" } };
}

const partyName = (p: Party): string =>
  `the ${RANKS[p.rank].title}${p.item === undefined ? "" : ` of ${p.item}`}`;

function wakeLine(ids: readonly string[], minutes: number): string {
  const one = ids.length === 1;
  const more = ids.length - NAMED;
  const list = `${ids.slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  return `${list} ${one ? "has" : "have"} been ready for ${minutes} minutes or more and ${one ? "is" : "are"} not prepared, so the Director does not start ${one ? "it" : "them"}. Prepare ${one ? "it" : "each"}: fleetctl task prepare <task> --agent <template> --read <path> --try '<step>'`;
}

/** Wakes who must prepare the Tasks that stand past the wait. Returns the wakes that went out. */
export async function wakeForUnprepared(
  o: PreparePass,
): Promise<PrepareWake[]> {
  const file = prepareBookPath(o.fleetHome);
  const before = readBook(file);
  const at = new Date(o.now).toISOString();
  const book: Book = {};
  for (const [key, e] of Object.entries(before)) {
    const cut = key.lastIndexOf("#");
    const dock = o.docks.find((d) => d.name === key.slice(0, cut));
    if (dock !== undefined && dock.plan === undefined) {
      book[key] = e; // its plan could not be read now: nothing is known of its Tasks
      continue;
    }
    // One that is not ready now starts a new wait later, but its one wake stays told.
    const task = dock?.plan?.items.find((i) => i.id === key.slice(cut + 1));
    const over =
      dock !== undefined &&
      (task === undefined || task.status === "done" || isPrepared(task));
    if (e.woke !== undefined && !over) book[key] = e;
  }
  type Group = ReturnType<typeof nearestUp> & {
    dock: PreparePass["docks"][number];
    ids: string[];
  };
  const due = new Map<string, Group>();
  for (const t of o.unprepared) {
    const dock = o.docks.find((d) => d.name === t.spacedock);
    if (dock?.plan === undefined) continue;
    const key = `${t.spacedock}#${t.id}`;
    const e = before[key] ?? { since: at };
    book[key] = e;
    const waited = o.now - Date.parse(e.since);
    if (e.woke !== undefined || waited < o.waitMinutes * 60_000) continue;
    const up = nearestUp(dock.plan, dock.name, t.id, o.terminals);
    const who = `${dock.name} ${up.terminal?.address ?? ""}`;
    const group = due.get(who) ?? { ...up, dock, ids: [] };
    group.ids.push(t.id);
    due.set(who, group);
  }
  const woken: PrepareWake[] = [];
  for (const { dock, ids, to, terminal } of due.values()) {
    const line = wakeLine(ids, o.waitMinutes);
    try {
      if (terminal === undefined)
        enqueueWake(wakeQueuePaths(o.fleetHome), {
          id: `prepare-${dock.name}-${ids[0]}-${o.now}`,
          ts: at,
          spacedock: dock.name,
          state: "blocked",
          line,
          reason: "terminal-verb",
        });
      else if (!(await o.wakeAgent?.(terminal, `Fleet wake: ${line}`)))
        continue;
    } catch (e) {
      o.log?.(
        `director: ${partyName(to)} was not woken to prepare ${ids.join(", ")}: ${e instanceof Error ? e.message : String(e)}`,
      );
      continue;
    }
    for (const id of ids) {
      const key = `${dock.name}#${id}`;
      book[key] = { since: book[key]?.since ?? at, woke: at };
    }
    // Written at once: a pass that ends here does not tell it twice.
    writeBook(file, book);
    woken.push({ spacedock: dock.name, tasks: ids, to });
    await o.note(dock.root, DIRECTOR_PREPARE_WOKE_KIND, {
      tasks: ids,
      to: partyName(to),
      why: line.slice(0, 1000),
    });
    o.log?.(
      `director: woke ${partyName(to)} to prepare ${ids.join(", ")} (${dock.name})`,
    );
  }
  if (JSON.stringify(book) !== JSON.stringify(readBook(file)))
    writeBook(file, book);
  return woken;
}
