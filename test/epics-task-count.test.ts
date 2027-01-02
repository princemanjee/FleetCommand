// Task P30.SS1.SH1.T103: the Epics page and the Map counted the decisions kept in the plan as Tasks (1554 where the Plan
// page said 879). One plan with Tasks, decisions and a Task closed as a duplicate gives the same numbers on all three.
// The same in PowerShell and zsh: bun test test/epics-task-count.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type RecordedElement,
  type RecordedOp,
  setRecordElements,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", f)).href
  );
let art: Any;
let model: Any;

beforeAll(async () => {
  art = await load("artifacts.js");
  model = await load("planmodel.js");
  setRecordElements(true);
});
afterAll(() => setRecordElements(false));

const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const arg = (e: unknown, name: string) =>
  ops(e).find(([n]) => n === name)?.[1][0];
const children = (e: unknown): unknown[] =>
  ops(e)
    .filter(([n]) => n === "child" || n === "children")
    .flatMap(([n, a]) => (n === "children" ? (a[0] as unknown[]) : [a[0]]));
const byId = (e: unknown, id: string): unknown =>
  arg(e, "id") === id
    ? e
    : children(e)
        .map((c) => (c && typeof c !== "string" ? byId(c, id) : undefined))
        .find(Boolean);
const texts = (e: unknown): string[] =>
  children(e).flatMap((c) => (typeof c === "string" ? [c] : c ? texts(c) : []));
const cx: Any = { notify() {}, stop_propagation() {} };
const click = (e: unknown) => (arg(e, "on_click") as Any)(null, cx);
const t = new Proxy({}, { get: () => "#000000" });

const item = (id: string, level: string, parent: string | null, more = {}) => ({
  id,
  level,
  parent,
  title: id,
  desc: "",
  status: "backlog",
  ...more,
});
const S = "P1.SS1.SH1";
const ITEMS = [
  item("P1", "epic", null),
  item("P1.SS1", "feature", "P1"),
  item(S, "sprint", "P1.SS1"),
  item(`${S}.T1`, "task", S, { status: "done" }),
  item(`${S}.T2`, "task", S),
  item(`${S}.T3`, "task", S, { status: "blocked" }),
  item(`${S}.T4`, "task", S, {
    status: "done",
    accepted: { words: "Closed as a word-for-word duplicate of T1" },
  }),
  item(`${S}.D1`, "task", S, { status: "done", hold: { state: "answered" } }),
  item(`${S}.D2`, "task", S, { status: "done", hold: { state: "answered" } }),
  item(`${S}.D3`, "task", S, { status: "blocked", hold: { state: "open" } }),
  // A Planet with a Task and a decision of its own.
  item("P2", "epic", null),
  item("P2.T1", "task", "P2", { status: "done" }),
  item("P2.D1", "task", "P2", { status: "done", hold: { state: "answered" } }),
];

/** What the Plan page says: its header line, and each item's done and total. */
const planPage = () => {
  const m = model.buildPlanModel(ITEMS);
  const of = (id: string) => {
    const c = model.countsOf(m, id);
    return `${c.done}/${c.total}`;
  };
  return { line: model.summaryLine(m) as string, of };
};

describe("one plan with Tasks, decisions and a duplicate", () => {
  test("the Plan page: 5 Tasks listed, 2 of the 4 that count done", () => {
    const { line, of } = planPage();
    expect(line).toBe("2 Planets · 1 Space Station · 1 Ship · 5 Missions");
    expect([of("P1"), of(S), of("P2")]).toEqual(["1/3", "1/3", "1/1"]);
  });

  test("the Epics page says the same, in its line, its rows and its panel", () => {
    const { line, of } = planPage();
    const tree = () => art.planTree(t, ITEMS, "t103");
    click(byId(tree(), "mp-pt-t103-exp"));
    expect(texts(tree())).toContain(`${line} · 2 of 4 tasks done`);
    for (const id of ["P1", "P1.SS1", S, "P2"])
      expect(texts(byId(tree(), `mp-pt-t103-${id}`))).toContain(of(id));
    // Which rows are listed stays as it was: the decisions and the duplicate too.
    for (const x of ITEMS)
      expect(byId(tree(), `mp-pt-t103-${x.id}`)).toBeDefined();
    click(byId(tree(), "mp-pt-t103-P1"));
    expect(texts(byId(tree(), "mp-pt-t103-detail"))).toContain(
      "1 of 3 tasks done",
    );
  });

  test("the Map says the same, in its line, its pictures and its panel", () => {
    const { of } = planPage();
    const map = () => art.planMap(t, ITEMS, "m103");
    const words = texts(map());
    expect(words).toContain("2 of 4 tasks done");
    expect(words).toContain("1 blocked");
    expect(words).toContain(`Blocked · ${of("P1")}`);
    expect(words).toContain(of("P1.SS1"));
    expect(words).toContain(`Secured · ${of("P2")}`);
    // Every one of them is still drawn.
    for (const x of ITEMS.filter((y) => y.level === "task"))
      expect(byId(map(), `mp-pm-m103-t-${x.id}`)).toBeDefined();
    // A done one, kept between draws (task P30.SS1.SH1.T101), says what it is and opens as the others do.
    const done = byId(map(), `mp-pm-m103-t-${S}.T1`);
    expect(arg(done, "tooltip")).toBe(
      `${S}.T1\nDone · Planet 1 › Space Station 1 › Ship 1`,
    );
    click(done);
    expect(byId(map(), "mp-pm-m103-detail")).toBeDefined();
    click(byId(map(), `mp-pm-m103-t-${S}.T1`));
    expect(byId(map(), "mp-pm-m103-detail")).toBeUndefined();
    click(byId(map(), "mp-pm-m103-p-P1"));
    expect(texts(byId(map(), "mp-pm-m103-detail"))).toContain(
      "1 of 3 tasks done",
    );
  });

  test("the Map drawn short leaves only done Tasks far down for the next full draw", () => {
    const many = Array.from({ length: 5 }, (_, i) => [
      item(`P${i + 1}`, "epic", null),
      item(`P${i + 1}.T1`, "task", `P${i + 1}`, { status: "done" }),
      item(`P${i + 1}.T2`, "task", `P${i + 1}`, { status: "blocked" }),
    ]).flat();
    // 400 px wide: one Planet a row.
    const map = (shortDraw: boolean) =>
      art.planMap(t, many, "m101", null, 400, null, {
        host: { shortDraw, contentW: () => 400 },
      });
    const drawn = (shortDraw: boolean) =>
      many
        .filter((x) => x.level === "task")
        .map((x) => x.id)
        .filter((id) => byId(map(shortDraw), `mp-pm-m101-t-${id}`));
    expect(drawn(false)).toHaveLength(10);
    expect(drawn(true)).toEqual(
      drawn(false).filter((id) => !["P4.T1", "P5.T1"].includes(id)),
    );
    expect(texts(map(true))).toEqual(texts(map(false)));
  });
});
