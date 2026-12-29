// `fleetctl mailbox marks|mark` (task P10.SS1.SH1.T91): the FleetView Mailbox's done and snoozed marks, one set for
// the whole fleet. FleetView keeps them in `<fleet home>/mailbox.json`
// ({ "done": [id...], "notify": true, "snooze": { "<id>": "<ISO time it comes back>" } }), and each machine kept its
// own, so an item marked done on the PC still waited on the Mac. Now the plan home's file holds them: the home's
// FleetView reads and writes it as before, and every other machine's FleetView goes through these commands over
// `--fleet <home>`. `notify` (the bell) stays each machine's own, so it is never changed here.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type FleetHomeOptions, getFleetHome } from "./fleet-home.ts";
import { stripBom } from "./paths.ts";
import { tryLock } from "./publish-lock.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const MARKS_FILE = "mailbox.json";
/** As FleetView keeps it (mailbox.js changeFile): the newest 3000 done ids. */
export const MAX_DONE = 3000;

export interface MailboxMarks {
  done: string[];
  snooze: Record<string, string>;
  notify: boolean;
}

export const MARKS_USAGE = [
  "Usage: fleetctl mailbox marks [--json]",
  "       fleetctl mailbox mark <id>... (--done | --open | --snooze <ISO time> | --unsnooze)",
];

export function marksPath(o: FleetHomeOptions = {}): string {
  return join(getFleetHome(o), MARKS_FILE);
}

const live = (s: Record<string, string>, now: number) =>
  Object.fromEntries(
    Object.entries(s).filter(([, u]) => new Date(u).getTime() > now),
  );

/** The marks as the file holds them; a missing or unreadable file is no marks. Snoozes past their time are dropped. */
export function readMarks(
  o: FleetHomeOptions = {},
  now = Date.now(),
): MailboxMarks {
  let raw: unknown = {};
  try {
    raw = JSON.parse(stripBom(readFileSync(marksPath(o), "utf8"))) ?? {};
  } catch {
    raw = {};
  }
  const x = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const done = Array.isArray(x.done) ? x.done.map(String) : [];
  const snooze =
    x.snooze && typeof x.snooze === "object" && !Array.isArray(x.snooze)
      ? Object.fromEntries(
          Object.entries(x.snooze as Record<string, unknown>).map(([k, v]) => [
            k,
            String(v),
          ]),
        )
      : {};
  return { done, snooze: live(snooze, now), notify: x.notify !== false };
}

export type MarkChange =
  | { kind: "done" }
  | { kind: "open" }
  | { kind: "snooze"; until: string }
  | { kind: "unsnooze" };

/** How long a change waits for another writer's to end. */
const LOCK_MS = 5000;

/**
 * Two machines' marks reach the home at the same moment: each read the file, and the second write dropped the
 * first one's mark (task P30.SS2.SH3.T1). One writer at a time.
 */
function locked<T>(o: FleetHomeOptions, ms: number, run: () => T): T {
  const file = join(getFleetHome(o), "mailbox.lock");
  refuseRealWrite(file, "the real fleet home");
  const until = Date.now() + ms;
  let release = tryLock(file);
  while (!release) {
    if (Date.now() >= until) throw new Error("the mailbox marks are busy");
    Bun.sleepSync(20);
    release = tryLock(file);
  }
  try {
    return run();
  } finally {
    release();
  }
}

/** Apply one change to some ids and write the file whole (a temporary file renamed into place). */
export function changeMarks(
  ids: string[],
  change: MarkChange,
  o: FleetHomeOptions & { lockMs?: number } = {},
  now = Date.now(),
): MailboxMarks {
  return locked(o, o.lockMs ?? LOCK_MS, () => write(ids, change, o, now));
}

function write(
  ids: string[],
  change: MarkChange,
  o: FleetHomeOptions,
  now: number,
): MailboxMarks {
  const m = readMarks(o, now);
  const done = new Set(m.done);
  for (const id of ids) {
    if (change.kind === "done") {
      done.delete(id); // a mark made again moves to the newest end
      done.add(id);
    } else if (change.kind === "open") done.delete(id);
    else if (change.kind === "snooze") m.snooze[id] = change.until;
    else delete m.snooze[id];
  }
  const out: MailboxMarks = {
    done: [...done].slice(-MAX_DONE),
    notify: m.notify,
    snooze: live(m.snooze, now),
  };
  const file = marksPath(o);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
  renameSync(tmp, file);
  return out;
}

export function runMarksCommand(
  args: string[],
  o: FleetHomeOptions & {
    out: (l: string) => void;
    err: (l: string) => void;
  },
): number {
  const [verb, ...rest] = args;
  if (verb === "marks") {
    if (rest.some((a) => a !== "--json")) {
      for (const l of MARKS_USAGE) o.err(l);
      return 1;
    }
    o.out(JSON.stringify(readMarks(o)));
    return 0;
  }
  const ids: string[] = [];
  let change: MarkChange | undefined;
  const set = (c: MarkChange) => {
    if (change !== undefined)
      throw new Error("give one of --done, --open, --snooze, --unsnooze");
    change = c;
  };
  try {
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      if (a === "--done") set({ kind: "done" });
      else if (a === "--open") set({ kind: "open" });
      else if (a === "--unsnooze") set({ kind: "unsnooze" });
      else if (a === "--snooze") {
        const until = rest[++i];
        if (until === undefined || Number.isNaN(new Date(until).getTime()))
          throw new Error("--snooze needs an ISO time");
        set({ kind: "snooze", until: new Date(until).toISOString() });
      } else if (a === "--json") {
        // the answer is always JSON
      } else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
      else ids.push(a);
    }
    if (change === undefined || ids.length === 0)
      throw new Error(MARKS_USAGE[1] as string);
    o.out(JSON.stringify(changeMarks(ids, change, o)));
    return 0;
  } catch (e) {
    o.err(`fleetctl mailbox mark: ${(e as Error).message}`);
    return 1;
  }
}
