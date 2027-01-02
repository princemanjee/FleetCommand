// Each spacedock's summary in the live store: `spacedocks/<machine>.<spacedock>.summary` (task P30.SS1.SH1.T13, the owner's
// order of 23 Dec 12:16: "Dashboard: its summary numbers, not records"). FleetView loads the summaries whatever page is
// open, and a project's whole plan, decisions and agents only when a page of that project is opened.
//
// The watcher keeps it: every value it puts passes through `note`, after the values this machine already had in the store
// were passed once at its start. A summary holds how many items there are by level and status, a short row for each epic,
// feature, sprint and task that is not finished and each task finished in the last week, the agents running now or with an
// open report, and which decisions are open. So that a page need not read a whole plan (task P39.SS2.SH1.T1): how far
// every Planet and Space Station is, the Tasks made and finished on each of the last 30 days, and the newest finished.
//
// A window reads it on every page as `<...>.head`: the same without the rows, but for the ones every page draws (task
// P39.SS2.SH1.T3); the rows are in `<...>.rows`, read by the pages that draw them. `.summary` stays as it was for
// windows that read it, until every machine writes the new keys.
import { type KeyChange, liveKey } from "./livestore-keys.ts";
import { localDay } from "./session-logs.ts";

export const SUMMARY_ID = "summary";
export const HEAD_ID = "head";
export const ROWS_ID = "rows";
/** Whether `key` is one of the keys a summary is put under. */
export const isSummaryKey = (key: string): boolean =>
  [SUMMARY_ID, HEAD_ID, ROWS_ID].some((id) => key.endsWith(`.${id}`));
/** A finished task stays in the summary this long (the Dashboard lists a week of them). */
export const DONE_DAYS = 7;
/** Days a finished task keeps a row of its dates alone: the Dashboard's charts show 30, by task finished and made. */
export const DATED_DAYS = 31;
/** How many of the newest answered decisions a summary names (the Decisions page lists 20 per spacedock). */
export const RECENT_ANSWERS = 20;
/** Days, today the last, a summary counts the Tasks made and finished on. */
export const PER_DAY_DAYS = 30;
/** How many of the newest finished Tasks a summary names. */
export const NEWEST_DONE = 12;
const TITLE_CHARS = 200;

/** The buckets a summary is made of. */
export const SUMMARY_BUCKETS = ["tasks", "decisions", "agents"] as const;

type Obj = Record<string, unknown>;

export interface SummaryValue {
  /** Items by `<level>:<status>`. */
  counts: Record<string, number>;
  /** What is not finished (work items left out), and the tasks finished in the last DONE_DAYS, each as a short row;
   * a task finished or made in the last DATED_DAYS as its name and dates. */
  tasks: Obj[];
  /** How many finished tasks have no day they were finished on. */
  undated: number;
  /** The agents with a live terminal, or whose last report waits (paused, blocked, asking), by their key's last part. */
  agents: Record<string, Obj>;
  /** Open decisions (holds, permissions, approvals, questions), by their key's last part. */
  open: string[];
  /** The newest answered ones, newest first. */
  recent: string[];
  /** The Tasks under every Planet (`epic`) and Space Station (`feature`), by its id. A Ship's are on its row. */
  progress: Record<string, Progress>;
  /** The Tasks made and finished on each of the last PER_DAY_DAYS, by this machine's local day; quiet days left out. */
  perDay: Record<string, { made: number; done: number }>;
  /** The ids of the NEWEST_DONE Tasks finished last, newest first. */
  newest: string[];
  /** The Tasks of every finished Ship, by its id: it has no row to say them on. */
  finished: Record<string, Progress>;
  /** Of each Planet's Tasks, how many it had when work on the first began (task P32.SS1.SH2.T6). */
  started: Record<string, number>;
}

/** What every page reads of a summary. */
export interface SummaryHead extends Omit<SummaryValue, "tasks"> {
  /** The rows every page draws: what is blocked or in review (the Mailbox badge) and the open questions kept in the
   * plan, which say whether a blocked one waits on the owner. */
  tasks: Obj[];
  /** The status of every other Task that has a row, by parent and then the rest of its id; a finished one as the
   * second it was finished in. So a window tells that a copy of the project has moved a Task on without reading rows. */
  settled: Record<string, Record<string, string | number>>;
  /** The Tasks and Planets not finished, as the side list counts them. */
  unfinished: { tasks: number; planets: number };
}

const NEEDS = ["blocked", "review"];

/** The head of a summary. */
function headOf(v: SummaryValue): SummaryHead {
  const needs: Obj[] = [];
  const settled: SummaryHead["settled"] = {};
  const unfinished = { tasks: 0, planets: 0 };
  for (const row of v.tasks) {
    const level = row.level ?? "task";
    if (level === "item") continue;
    const id = String(row.id);
    if (row.status !== "done" && !isDecision(row)) {
      if (level === "task") unfinished.tasks++;
      else if (level === "epic") unfinished.planets++;
    }
    if (NEEDS.includes(String(row.status)) || row.held === "open") {
      needs.push(row);
      continue;
    }
    if (level !== "task") continue;
    const parent = String(row.parent ?? "");
    const under = parent !== "" && id.startsWith(`${parent}.`);
    const at = Date.parse(String(row.completed ?? ""));
    settled[under ? parent : ""] ??= {};
    (settled[under ? parent : ""] as Record<string, string | number>)[
      under ? id.slice(parent.length + 1) : id
    ] =
      row.status === "done" && !Number.isNaN(at)
        ? Math.floor(at / 1000)
        : String(row.status ?? "");
  }
  const { tasks: _, ...rest } = v;
  return { ...rest, tasks: needs, settled, unfinished };
}

interface Progress {
  done: number;
  total: number;
}

const isObj = (v: unknown): v is Obj =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

const TASK_FIELDS = [
  "id",
  "title",
  "status",
  "level",
  "parent",
  "agent",
  "assignee",
  "priority",
  "order",
  "created",
  "started",
  "completed",
  "blocked_reason",
  "held",
  "with",
  "holder",
  "since",
  "woken",
  "after",
  "accepted",
  "unhandled",
  "authorized",
  "kind",
];

/**
 * A decision kept in the plan, by the pages' own rule (counts.js isDecision): a Task (`.T<n>`) whose decision was
 * answered is a Task again, and counts as one (task P39.SS2.SH2.T6).
 */
const isDecision = (v: Obj): boolean =>
  Boolean(v.held) && !(v.held !== "open" && /\.T\d+$/.test(String(v.id ?? "")));

/** A second ticket for the same work, closed as one (counts.js isClosedDuplicate). */
const isDuplicate = (v: Obj): boolean =>
  v.status === "done" &&
  isObj(v.accepted) &&
  /^Closed as a word-for-word duplicate\b/i.test(
    String(v.accepted.words ?? ""),
  );

function taskRow(v: Obj): Obj {
  const out: Obj = {};
  for (const f of TASK_FIELDS)
    if (v[f] !== undefined && v[f] !== null && v[f] !== "")
      out[f] =
        typeof v[f] === "string"
          ? (v[f] as string).slice(0, TITLE_CHARS)
          : v[f];
  // The Task's `ref` under another name: a page shows a row's `ref` as its number by itself, and no page is to show
  // other than before (task P39.SS2.SH1.T1). A later ticket reads `num` where it means to.
  if (v.ref !== undefined && v.ref !== null) out.num = v.ref;
  // A card's button says how many comments there are; none is not said.
  if (v.comments) out.comments = v.comments;
  // When it last moved (the Mailbox dates a blocked task by it).
  const h = Array.isArray(v.history) ? v.history.at(-1) : undefined;
  if (isObj(h) && typeof h.ts === "string") out.history = [{ ts: h.ts }];
  return out;
}

const DATED_FIELDS = [
  "id",
  "num",
  "title",
  "status",
  "level",
  "parent",
  "created",
  "completed",
];

const AGENT_FIELDS = [
  "task",
  "name",
  "rank",
  "class",
  "ship",
  "terminal",
  "state",
  "line",
  "reportAt",
  "asleep",
  "sleptAt",
  "at",
];

function agentRow(v: Obj): Obj {
  const out: Obj = {};
  for (const f of AGENT_FIELDS)
    if (v[f] !== undefined)
      out[f] =
        typeof v[f] === "string"
          ? (v[f] as string).slice(0, TITLE_CHARS)
          : v[f];
  if (isObj(v.live)) out.live = { status: v.live.status, at: v.live.at };
  return out;
}

const OPEN_REPORTS = ["paused", "needs-decision", "unknown", "blocked"];

/** What the `decisions` bucket holds that waits on the owner or was answered; suggested options are not decisions. */
const DECISION_KINDS = ["hold", "permission", "approval", "asks"];

function isOpenDecision(v: Obj): boolean {
  if (v.kind === "approval") return v.status === "pending";
  if (v.kind === "asks") return Array.isArray(v.open) && v.open.length > 0;
  return !v.answer && v.state !== "answered";
}

interface Dock {
  machine: string;
  spacedock: string;
  tasks: Map<string, { row: Obj; count: string }>;
  agents: Map<string, Obj>;
  open: Set<string>;
  answered: Map<string, string>;
}

/** The summaries of one machine's spacedocks, kept from the values its watcher puts. */
export class Summaries {
  private readonly docks = new Map<string, Dock>();
  private readonly moved = new Set<string>();

  constructor(private readonly now: () => number = Date.now) {}

  /** One value put or deleted (null). Other buckets, and a plan's own name, change no summary. */
  note(bucket: string, key: string, value: unknown): void {
    if (!(SUMMARY_BUCKETS as readonly string[]).includes(bucket)) return;
    const a = key.indexOf(".");
    const b = key.indexOf(".", a + 1);
    if (a < 0 || b < 0) return;
    const id = key.slice(b + 1);
    const where = key.slice(0, b);
    if (key.slice(a + 1, b) === "_") return;
    let d = this.docks.get(where);
    if (d === undefined) {
      d = {
        machine: key.slice(0, a),
        spacedock: key.slice(a + 1, b),
        tasks: new Map(),
        agents: new Map(),
        open: new Set(),
        answered: new Map(),
      };
      this.docks.set(where, d);
    }
    this.moved.add(where);
    const v = isObj(value) ? value : null;
    if (bucket === "tasks") {
      if (id === "plan") return;
      if (v === null) d.tasks.delete(id);
      else
        d.tasks.set(id, {
          row: taskRow(v),
          // A decision kept in the plan (`held`) is no Task, and a ticket closed as a duplicate no Task done: the
          // Projects page's own rule (projectsmodel.js progressOf).
          count: `${isDecision(v) ? "decision" : isDuplicate(v) ? "duplicate" : String(v.level ?? "task")}:${String(v.status ?? "")}`,
        });
      return;
    }
    if (bucket === "agents") {
      if (
        v !== null &&
        !v.gone &&
        // One that sleeps is in every page's closed "Asleep" group, whatever it reported last (task P30.SS1.SH1.T63).
        (isObj(v.live) ||
          OPEN_REPORTS.includes(String(v.state)) ||
          v.asleep === true)
      )
        d.agents.set(id, agentRow(v));
      else d.agents.delete(id);
      return;
    }
    d.open.delete(id);
    d.answered.delete(id);
    if (v === null || !DECISION_KINDS.includes(String(v.kind))) return;
    if (isOpenDecision(v)) d.open.add(id);
    else {
      const at = isObj(v.answer) ? v.answer.at : undefined;
      if (typeof at === "string") d.answered.set(id, at);
    }
  }

  /** The summary puts for what moved since the last `sent`. */
  changes(): KeyChange[] {
    return [...this.moved].sort().flatMap((w) => {
      const d = this.docks.get(w) as Dock;
      const value = this.valueOf(d);
      const put = (id: string, v: unknown): KeyChange => ({
        bucket: "spacedocks",
        key: liveKey({ machine: d.machine, spacedock: d.spacedock }, id),
        op: "put",
        value: v,
      });
      // The rows before the head that no longer has them.
      return [
        put(SUMMARY_ID, value),
        put(ROWS_ID, { tasks: value.tasks }),
        put(HEAD_ID, headOf(value)),
      ];
    });
  }

  /** Whether a summary moved since the last `sent`. */
  pending(): boolean {
    return this.moved.size > 0;
  }

  /** The changes given last are in the store. */
  sent(): void {
    this.moved.clear();
  }

  /** What is counted by Task alone: no decision kept in the plan and no ticket closed as a duplicate. */
  private taskNumbers(
    d: Dock,
  ): Pick<SummaryValue, "progress" | "perDay" | "newest" | "started"> {
    const under = new Map<string, Obj[]>();
    const progress: Record<string, Progress> = {};
    for (const [id, { row }] of d.tasks)
      if (row.level === "epic" || row.level === "feature")
        progress[id] = { done: 0, total: 0 };
    const from = new Date(this.now());
    from.setDate(from.getDate() - (PER_DAY_DAYS - 1));
    const first = localDay(from.toISOString()) as string;
    const today = localDay(new Date(this.now()).toISOString()) as string;
    const perDay: SummaryValue["perDay"] = {};
    const count = (at: unknown, what: "made" | "done") => {
      const day = localDay(at);
      if (day === undefined || day < first || day > today) return;
      perDay[day] ??= { made: 0, done: 0 };
      perDay[day][what]++;
    };
    const finished: { id: string; at: number }[] = [];
    for (const [id, { row }] of d.tasks) {
      if (
        (row.level ?? "task") !== "task" ||
        isDecision(row) ||
        isDuplicate(row)
      )
        continue;
      const done = row.status === "done";
      count(row.created, "made");
      if (done) {
        count(row.completed, "done");
        const at = Date.parse(String(row.completed ?? ""));
        if (!Number.isNaN(at)) finished.push({ id, at });
      }
      // Up the plan to its Space Station and Planet; `seen` ends a chain that comes back to itself.
      const seen = new Set<string>();
      for (
        let up = String(row.parent ?? "");
        d.tasks.has(up) && !seen.has(up);
        up = String(d.tasks.get(up)?.row.parent ?? "")
      ) {
        seen.add(up);
        const n = progress[up];
        if (n === undefined) continue;
        if (d.tasks.get(up)?.row.level === "epic")
          under.set(up, [...(under.get(up) ?? []), row]);
        n.total++;
        if (done) n.done++;
      }
    }
    const inOrder = <T>(o: Record<string, T>): Record<string, T> =>
      Object.fromEntries(
        Object.entries(o).sort((x, y) => (x[0] < y[0] ? -1 : 1)),
      );
    const started: Record<string, number> = {};
    for (const [id, rows] of under) {
      const begun = Math.min(
        ...rows
          .map((r) => Date.parse(String(r.started ?? "")))
          .filter(Number.isFinite),
      );
      started[id] = rows.filter(
        (r) => !(Date.parse(String(r.created ?? "")) > begun),
      ).length;
    }
    return {
      started: inOrder(started),
      progress: inOrder(progress),
      perDay: inOrder(perDay),
      newest: finished
        .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))
        .slice(0, NEWEST_DONE)
        .map((x) => x.id),
    };
  }

  private valueOf(d: Dock): SummaryValue {
    const counts: Record<string, number> = {};
    const tasks: Obj[] = [];
    let undated = 0;
    const since = this.now() - DONE_DAYS * 86_400_000;
    const dated = this.now() - DATED_DAYS * 86_400_000;
    const after = (day: unknown, from: number) =>
      Date.parse(String(day ?? "")) >= from;
    // How far each Ship is (a sprint's own tasks): the finished ones have no row, so the numbers are given.
    const ships = new Map<string, { done: number; total: number }>();
    for (const { row } of d.tasks.values()) {
      if (
        (row.level ?? "task") !== "task" ||
        isDecision(row) ||
        isDuplicate(row) ||
        row.parent === undefined
      )
        continue;
      const p = String(row.parent);
      const n = ships.get(p) ?? { done: 0, total: 0 };
      n.total++;
      if (row.status === "done") n.done++;
      ships.set(p, n);
    }
    for (const { row, count } of d.tasks.values()) {
      counts[count] = (counts[count] ?? 0) + 1;
      const level = row.level ?? "task";
      if (
        row.status === "done" &&
        level === "task" &&
        !row.completed &&
        !isDecision(row)
      )
        undated++;
      if (
        row.status === "done"
          ? level === "task" && after(row.completed, since)
          : level !== "item"
      )
        tasks.push(
          level === "sprint" && ships.has(String(row.id))
            ? { ...row, progress: ships.get(String(row.id)) }
            : row,
        );
      else if (
        row.status === "done" &&
        level === "task" &&
        !isDecision(row) &&
        !isDuplicate(row)
      ) {
        if (after(row.completed, dated) || after(row.created, dated))
          tasks.push(
            Object.fromEntries(
              DATED_FIELDS.filter((f) => row[f] !== undefined).map((f) => [
                f,
                row[f],
              ]),
            ),
          );
      }
    }
    // In one order whatever order the values came in, so a watcher started again finds its summary unchanged.
    const byKey = (x: [string, unknown], y: [string, unknown]) =>
      x[0] < y[0] ? -1 : 1;
    tasks.sort((x, y) => (String(x.id) < String(y.id) ? -1 : 1));
    return {
      counts: Object.fromEntries(Object.entries(counts).sort(byKey)),
      tasks,
      undated,
      // An agent put to sleep whose Task is finished since sleeps no more: it is over.
      agents: Object.fromEntries(
        [...d.agents]
          .filter(
            ([, a]) =>
              a.live !== undefined ||
              OPEN_REPORTS.includes(String(a.state)) ||
              d.tasks.get(String(a.task ?? ""))?.row.status !== "done",
          )
          .sort(byKey),
      ),
      open: [...d.open].sort(),
      recent: [...d.answered]
        .sort((a, b) => b[1].localeCompare(a[1]))
        .slice(0, RECENT_ANSWERS)
        .map(([id]) => id),
      finished: Object.fromEntries(
        [...ships]
          .filter(([id]) => {
            const row = d.tasks.get(id)?.row;
            return row?.level === "sprint" && row.status === "done";
          })
          .sort(byKey),
      ),
      ...this.taskNumbers(d),
    };
  }
}
