// `fleetctl window check --split <n>` (task P30.SS2.SH1.T5): one check, its pages shared out over n windows side by side.
//
// Each share is a whole program of its own: its own folder, home, fleet, core, store and window. It visits its pages in
// every look, presses their buttons and a run of the frame's, and writes down what it saw (RunRecord) without judging it.
// The first program then puts the records together and judges them once, exactly as it judges one window's: so the
// frame's row is of every page that was open, and a fault seen by one share is a fault of the check. A share that gives
// no record fails the check.
import { readFileSync, writeFileSync } from "node:fs";
import type { Capture, Known, PageSpec, Truth } from "../src/window-check.ts";
import {
  type ButtonRule,
  type ButtonsRow,
  joinButtons,
  RULES,
} from "../src/window-check-buttons.ts";
import { WINDOW_FAULTS, type WindowFault } from "../src/window-check-faults.ts";
import type { AppPages } from "../src/window-check-pages.ts";

/** Set for a share's programs: which share it is (JSON of {@link Share}). */
export const SHARE = "FLEET_WINDOW_CHECK_SHARE";
/** The file in a share's folder that holds what it saw. */
export const RECORD = "record.json";

/** What one share does. */
export interface Share {
  /** From 1. */
  n: number;
  of: number;
  pages: string[];
  /** The frame's buttons it presses, as a stretch of {@link frameRules}: they are pressed in their own order. */
  frame: [from: number, to: number];
  /** The faults it puts into the window's own code (the check tested on itself), by id. */
  faults: string[];
}

export interface Visited {
  spec: PageSpec;
  captures: Capture[];
}
export interface Broken {
  fault: WindowFault;
  spec?: PageSpec;
  captures: Capture[];
  no?: string;
}
/** What one window saw. It is not judged yet. */
export interface RunRecord {
  tree: string;
  notes: string[];
  runFaults: string[];
  appPages?: AppPages;
  truth: Truth;
  known: Known;
  agents: unknown[];
  results: Visited[];
  /** The other looks, in the order they were visited. */
  inLooks: Visited[][];
  broken: Broken[];
  buttons: Map<string, ButtonsRow>;
}

/** The buttons of the frame that are pressed, in the order they are pressed in. */
export const frameRules = (): ButtonRule[] =>
  RULES.filter((r) => r.page === "frame" && r.skip === undefined).sort(
    (a, b) => (a.late ?? 0) - (b.late ?? 0),
  );

// Seconds, as the whole run of 28 Dec 2026 on a Mac took them. They only decide which share gets what.
const VISITS = 40;
const PRESS = 4.5;
const FAULT = 35;

/** The page whose own buttons answer the made-up fleet's one question to the person at the window. */
const ANSWERS = "mailbox";
/** The buttons of the frame that need that question still open: the arrow up marks it, the others answer it. */
const needsQuestion = (r: ButtonRule): boolean =>
  r.name === "keys:HvChatList" || /^mp-c-q[arw]-\*$/.test(r.name);
/** Whether a window answers the question on the Mailbox and then presses a button of the frame that needs it open. */
export const answeredTooSoon = (shares: readonly Share[]): boolean =>
  shares.some(
    (s) =>
      s.pages.includes(ANSWERS) &&
      frameRules()
        .slice(...s.frame)
        .some(needsQuestion),
  );

/** Share the work out so that every share is about as long. The longest pages go first, each to the shortest share. */
export function shareOut(
  n: number,
  pages: string[],
  o: { press: "page" | "frame" | "all" | "none"; faults: string[] },
): Share[] {
  const count = Math.max(1, Math.min(n, pages.length));
  const all = Array.from({ length: count }, (_, i) => ({
    share: {
      n: i + 1,
      of: count,
      pages: [] as string[],
      frame: [0, 0] as [number, number],
      faults: [] as string[],
    },
    cost: 0,
  }));
  const least = () =>
    all.reduce((a, b) => (b.cost < a.cost ? b : a)) as (typeof all)[number];
  const pagesPressed = o.press === "page" || o.press === "all";
  const costOf = (page: string) =>
    VISITS +
    (pagesPressed
      ? PRESS *
        RULES.filter((r) => r.page === page && r.skip === undefined).length
      : 0);
  for (const page of [...pages].sort((a, b) => costOf(b) - costOf(a))) {
    const to = least();
    to.share.pages.push(page);
    to.cost += costOf(page);
  }
  for (const f of o.faults) {
    const to = least();
    to.share.faults.push(f);
    to.cost += FAULT;
  }
  // The pages in the order of the check's own list: the first page is opened in a window that just started.
  for (const { share } of all)
    share.pages.sort((a, b) => pages.indexOf(a) - pages.indexOf(b));
  if (o.press === "frame" || o.press === "all") {
    // The frame's buttons fill up what is left, one stretch to a share.
    const total = frameRules().length;
    const each =
      (all.reduce((sum, a) => sum + a.cost, 0) + total * PRESS) / count;
    const deal = (none?: (typeof all)[number]) => {
      let from = 0;
      all.forEach((a, i) => {
        const room =
          a === none ? 0 : Math.max(0, Math.round((each - a.cost) / PRESS));
        const to = i === count - 1 ? total : Math.min(total, from + room);
        a.share.n = i + 1;
        a.share.frame = [from, to];
        from = to;
      });
    };
    deal();
    // The Mailbox's "Approve" answers the one question of the made-up fleet, before the frame's buttons are pressed. Its
    // window gets a stretch without the buttons that need that question open: the shares change places until it does. In one
    // window or two there is no such stretch.
    for (
      let i = 0;
      i < count && answeredTooSoon(all.map((a) => a.share));
      i++
    ) {
      const at = all.findIndex((a) => a.share.pages.includes(ANSWERS));
      const to = at === count - 1 ? 0 : at + 1;
      [all[at], all[to]] = [all[to], all[at]] as [
        (typeof all)[number],
        (typeof all)[number],
      ];
      deal();
    }
    // Where no order has such a stretch, the Mailbox's window takes none of the frame's buttons and stands anywhere but
    // last, which takes what is left (task P30.SS2.SH1.T14: one rule fewer to press on Plan was enough to get here).
    if (count > 2 && answeredTooSoon(all.map((a) => a.share))) {
      const mail = all.find((a) => a.share.pages.includes(ANSWERS));
      if (mail === all[count - 1]) all.reverse();
      deal(mail);
    }
  }
  return all.map((a) => a.share);
}

/** The share this program is, or undefined in a check of one window. */
export function thisShare(
  env: Record<string, string | undefined> = process.env,
): Share | undefined {
  return env[SHARE] ? (JSON.parse(env[SHARE]) as Share) : undefined;
}

type Packed<T> = Omit<T, "rule"> & { rule: number };
interface PackedButtons {
  pressed: Packed<ButtonsRow["pressed"][number]>[];
  skipped: Packed<ButtonsRow["skipped"][number]>[];
  alike: [number, number][];
  unwritten: ButtonsRow["unwritten"];
  notSeen: number[];
}
interface PackedRecord
  extends Omit<RunRecord, "results" | "inLooks" | "broken" | "buttons"> {
  results: { id: string; captures: Capture[] }[];
  inLooks: { id: string; captures: Capture[] }[][];
  broken: { fault: string; id?: string; captures: Capture[]; no?: string }[];
  buttons: [string, PackedButtons][];
}

/** Write a share's record. A page, a button and a fault are named, not copied: every share has the same lists. */
export function writeRecord(file: string, r: RunRecord): void {
  const at = (rule: ButtonRule) => {
    const i = RULES.indexOf(rule);
    if (i < 0) throw new Error(`"${rule.name}" is no line of the check's list`);
    return i;
  };
  const visited = (v: Visited) => ({ id: v.spec.id, captures: v.captures });
  const packed: PackedRecord = {
    ...r,
    results: r.results.map(visited),
    inLooks: r.inLooks.map((rows) => rows.map(visited)),
    broken: r.broken.map((b) => ({
      fault: b.fault.id,
      captures: b.captures,
      ...(b.spec === undefined ? {} : { id: b.spec.id }),
      ...(b.no === undefined ? {} : { no: b.no }),
    })),
    buttons: [...r.buttons].map(([id, b]) => [
      id,
      {
        pressed: b.pressed.map((p) => ({ ...p, rule: at(p.rule) })),
        skipped: b.skipped.map((s) => ({ ...s, rule: at(s.rule) })),
        alike: [...b.alike].map(([rule, n]) => [at(rule), n]),
        unwritten: b.unwritten,
        notSeen: b.notSeen.map(at),
      },
    ]),
  };
  writeFileSync(file, JSON.stringify(packed));
}

/** Read a share's record back. `specs`: every page's row, in every look, by id. */
export function readRecord(
  file: string,
  specs: Map<string, PageSpec>,
): RunRecord {
  const p = JSON.parse(readFileSync(file, "utf8")) as PackedRecord;
  const specOf = (id: string): PageSpec => {
    const s = specs.get(id);
    if (s === undefined) throw new Error(`the check has no page ${id}`);
    return s;
  };
  const rule = (i: number) => RULES[i] as ButtonRule;
  const visited = (v: { id: string; captures: Capture[] }): Visited => ({
    spec: specOf(v.id),
    captures: v.captures,
  });
  return {
    ...p,
    results: p.results.map(visited),
    inLooks: p.inLooks.map((rows) => rows.map(visited)),
    broken: p.broken.map(({ id, fault, ...b }) => ({
      ...b,
      fault: WINDOW_FAULTS.find((f) => f.id === fault) as WindowFault,
      ...(id === undefined ? {} : { spec: specOf(id) }),
    })),
    buttons: new Map(
      p.buttons.map(([id, b]) => [
        id,
        {
          pressed: b.pressed.map((x) => ({ ...x, rule: rule(x.rule) })),
          skipped: b.skipped.map((x) => ({ ...x, rule: rule(x.rule) })),
          alike: new Map(b.alike.map(([i, n]) => [rule(i), n])),
          unwritten: b.unwritten,
          notSeen: b.notSeen.map(rule),
        },
      ]),
    ),
  };
}

/** A page's visit with the made-up fleet it was read on: each share has one of its own. */
export type OnFleet = Visited & { truth: Truth; known: Known };

/** The records of several windows as one: pages in the order of `order`, and one row of buttons for each page. */
export function joinRecords(
  records: RunRecord[],
  order: string[],
): Omit<RunRecord, "results" | "inLooks" | "broken" | "tree"> & {
  trees: string[];
  results: OnFleet[];
  inLooks: OnFleet[][];
  broken: (Broken & { truth: Truth; known: Known })[];
} {
  const first = records[0];
  if (first === undefined) throw new Error("no window gave a record");
  const inOrder = <T extends Visited>(rows: T[]): T[] => {
    const place = (id: string) => order.indexOf(id.split("@")[0] as string);
    return rows.sort((a, b) => place(a.spec.id) - place(b.spec.id));
  };
  const of = <T extends object>(r: RunRecord, x: T) => ({
    ...x,
    truth: r.truth,
    known: r.known,
  });
  const looks = Math.max(...records.map((r) => r.inLooks.length));
  const rows = new Map<string, ButtonsRow[]>();
  for (const r of records)
    for (const [id, b] of r.buttons) rows.set(id, [...(rows.get(id) ?? []), b]);
  const appPages = records.find((r) => r.appPages !== undefined)?.appPages;
  return {
    trees: records.map((r) => r.tree),
    notes: records.flatMap((r, i) =>
      records.length === 1
        ? r.notes
        : r.notes.map((n) => `window ${i + 1}: ${n}`),
    ),
    runFaults: [...new Set(records.flatMap((r) => r.runFaults))],
    ...(appPages === undefined ? {} : { appPages }),
    truth: first.truth,
    known: first.known,
    agents: first.agents,
    results: inOrder(records.flatMap((r) => r.results.map((x) => of(r, x)))),
    inLooks: Array.from({ length: looks }, (_, i) =>
      inOrder(
        records.flatMap((r) => (r.inLooks[i] ?? []).map((x) => of(r, x))),
      ),
    ),
    broken: records.flatMap((r) => r.broken.map((b) => of(r, b))),
    buttons: new Map(
      [...rows].map(([id, list]) => [
        id,
        list.length === 1 ? (list[0] as ButtonsRow) : joinButtons(list),
      ]),
    ),
  };
}
