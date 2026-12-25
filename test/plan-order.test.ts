// Task P30.SS1.SH1.T61: a priority and the owner's own order on every plan level. The command line (`plan set`,
// `plan move`, `plan next`, `plan list`), what the Director would start, two machines' copies meeting (the merge,
// the fold and the plan home), an old plan file, and what the live store publishes.
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { byPriority, readyForDirector } from "../src/director.ts";
import { planChanges } from "../src/livestore-keys.ts";
import { foldPlan } from "../src/plan-fold.ts";
import { syncWithHome } from "../src/plan-home.ts";
import { mergePlans } from "../src/plan-merge.ts";
import { countedPriority, ordersFor, planOrder } from "../src/plan-order.ts";
import { sharedPlanPath } from "../src/plan-share.ts";
import {
  foldIntoPlan,
  type Level,
  type Plan,
  type PlanItem,
  placeItem,
  planPath,
  readPlan,
  setItem,
  TITLE_MAX,
  validatePlan,
} from "../src/plan-store.ts";
import { folderSide } from "../src/private-share.ts";
import { readyTasksFor } from "../src/supervisor.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-planorder-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const MADE = "2026-12-01T00:00:00.000Z";

function item(
  id: string,
  level: Level,
  extra: Partial<PlanItem> = {},
): PlanItem {
  const dot = id.lastIndexOf(".");
  return {
    id,
    level,
    parent: dot < 0 ? null : id.slice(0, dot),
    title: `The ${id}`,
    status: "todo",
    desc: "",
    created: MADE,
    ...(level === "task"
      ? { ref: 1, after: [], priority: "normal" as const }
      : {}),
    ...extra,
  };
}

/** Two Planets; the first has two Ships. Every Task is ready. No item has the new fields but the Tasks' priority. */
function oldPlan(): Plan {
  return {
    title: "t",
    project: "p",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      item("P1", "epic"),
      item("P1.SS1", "feature"),
      item("P1.SS1.SH1", "sprint"),
      item("P1.SS1.SH1.T1", "task"),
      item("P1.SS1.SH1.T1.TG1", "item"),
      item("P1.SS1.SH1.T1.TG2", "item"),
      item("P1.SS1.SH2", "sprint"),
      item("P1.SS1.SH2.T1", "task"),
      item("P2", "epic"),
      item("P2.SS1", "feature"),
      item("P2.SS1.SH1", "sprint"),
      item("P2.SS1.SH1.T1", "task"),
      item("P2.SS1.SH1.T2", "task"),
      item("P3", "epic"),
    ],
  };
}

const get = (p: Plan | undefined, id: string) =>
  p?.items.find((i) => i.id === id) as PlanItem;
const patch = (p: Plan, id: string, c: Partial<PlanItem>): Plan => ({
  ...p,
  items: p.items.map((i) => (i.id === id ? { ...i, ...c } : i)),
});
const epics = (p: Plan | undefined) =>
  planOrder(p?.items ?? [])
    .filter((i) => i.level === "epic")
    .map((i) => i.id);
/** The Tasks the Director would take, in its order. */
const starts = (p: Plan | undefined) =>
  byPriority(
    readyForDirector(
      p as Plan,
      "x",
      base,
      () => false,
      () => undefined,
    ),
  ).map((t) => t.id);

let n = 0;
/** A commissioned throwaway project holding `plan`. */
function project(plan: Plan): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  spawnSync("git", ["init", "-q", "-b", "main", dir]);
  commission(dir, { fleetHome: join(base, "fleet-home") });
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(plan, null, 1)}\n`);
  return dir;
}

async function fleetctl(root: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const [verb, ...rest] = args;
  const code = await main(
    ["plan", verb as string, "--root", root, ...rest],
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out, err: err.join("\n") };
}
async function ok(root: string, ...args: string[]): Promise<string[]> {
  const r = await fleetctl(root, ...args);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  return r.out;
}

describe("the commands", () => {
  test("plan set changes title, description and priority on every level, and nothing else of the item", async () => {
    const repo = project(oldPlan());
    for (const id of [
      "P1",
      "P1.SS1",
      "P1.SS1.SH1",
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T1.TG1",
    ]) {
      expect(
        await ok(
          repo,
          "set",
          id,
          "--title",
          `New ${id}`,
          "--desc",
          "why",
          "--priority",
          "high",
        ),
      ).toEqual([`updated ${id}: title, desc, priority`]);
      const { edited, ...rest } = get(readPlan(repo), id);
      expect(rest).toEqual({
        ...get(oldPlan(), id),
        title: `New ${id}`,
        desc: "why",
        priority: "high",
      });
      expect(Object.keys(edited ?? {}).sort()).toEqual([
        "desc",
        "priority",
        "title",
      ]);
    }
    const bad = await fleetctl(repo, "set", "P1", "--priority", "soon");
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("--priority: expected one of");
  });

  test("an item with no priority of its own shows its parent's; none takes it off again", async () => {
    const repo = project(oldPlan());
    const line = async (id: string) =>
      (await ok(repo, "show", id)).find((l) => l.startsWith("priority:"));
    expect(await line("P1.SS1.SH1")).toBe("priority: normal (none set)");
    await ok(repo, "set", "P1", "--priority", "urgent");
    expect(await line("P1")).toBe("priority: urgent");
    expect(await line("P1.SS1.SH1")).toBe("priority: urgent (from P1)");
    await ok(repo, "set", "P1.SS1", "--priority", "low");
    // What is shown is what counts: the more urgent one above still lifts it, and its own is named.
    expect(await line("P1.SS1")).toBe(
      "priority: urgent (from P1; its own is low)",
    );
    expect(await line("P1.SS1.SH1.T1")).toBe(
      "priority: urgent (from P1; its own is normal)",
    );
    await ok(repo, "set", "P1.SS1", "--priority", "none");
    expect(await line("P1.SS1.SH1")).toBe("priority: urgent (from P1)");
    // A Task can give its own up too.
    await ok(repo, "set", "P1.SS1.SH1.T1", "--priority", "none");
    expect(await line("P1.SS1.SH1.T1")).toBe("priority: urgent (from P1)");
  });

  test("a description keeps its line breaks and may be empty", async () => {
    const repo = project(oldPlan());
    for (const desc of ["one\n\ntwo\r\nthree", ""]) {
      await ok(repo, "set", "P1", "--desc", desc);
      expect(get(readPlan(repo), "P1").desc).toBe(desc);
    }
  });

  test("plan add takes a priority on any level", async () => {
    const repo = project(oldPlan());
    await ok(
      repo,
      "add",
      "--level",
      "epic",
      "--title",
      "Four",
      "--priority",
      "high",
    );
    expect(get(readPlan(repo), "P4").priority).toBe("high");
  });

  test("plan move puts an item above, below, first or last among its siblings, on every level", async () => {
    const repo = project(oldPlan());
    const order = async (...args: string[]) =>
      (await ok(repo, "list", ...args)).map((l) => l.split(" ")[0]);
    const top = () => order("--level", "epic");
    expect(await top()).toEqual(["P1", "P2", "P3"]);
    expect(await ok(repo, "move", "P3", "--above", "P2")).toEqual([
      "moved P3: 2 of 3",
    ]);
    expect(await top()).toEqual(["P1", "P3", "P2"]);
    await ok(repo, "move", "P1", "--below", "P3");
    expect(await top()).toEqual(["P3", "P1", "P2"]);
    await ok(repo, "move", "P2", "--top");
    expect(await top()).toEqual(["P2", "P3", "P1"]);
    await ok(repo, "move", "P2", "--bottom");
    expect(await top()).toEqual(["P3", "P1", "P2"]);
    expect(await ok(repo, "move", "P2", "--bottom")).toEqual([
      "no change: P2 is already 3 of 3",
    ]);
    // An item brings everything under it along.
    await ok(repo, "move", "P1.SS1.SH2", "--above", "P1.SS1.SH1");
    await ok(repo, "move", "P1.SS1.SH1.T1.TG2", "--top");
    expect(await order()).toEqual([
      "P3",
      "P1",
      "P1.SS1",
      "P1.SS1.SH2",
      "P1.SS1.SH2.T1",
      "P1.SS1.SH1",
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T1.TG2",
      "P1.SS1.SH1.T1.TG1",
      "P2",
      "P2.SS1",
      "P2.SS1.SH1",
      "P2.SS1.SH1.T1",
      "P2.SS1.SH1.T2",
    ]);
  });

  test("plan move says what is wrong and changes nothing", async () => {
    const repo = project(oldPlan());
    const before = readFileSync(planPath(repo), "utf8");
    for (const [msg, ...args] of [
      ["move needs one of", "P1"],
      ["move needs one of", "P1", "--top", "--below", "P2"],
      ["no such item: P9", "P1", "--above", "P9"],
      ["no such item: P9", "P9", "--top"],
      ["P2.SS1 is not a sibling of P1", "P1", "--above", "P2.SS1"],
      [
        "P2.SS1.SH1 is not a sibling of P1.SS1.SH1",
        "P1.SS1.SH1",
        "--below",
        "P2.SS1.SH1",
      ],
      ["cannot be moved next to itself", "P1", "--above", "P1"],
    ]) {
      const r = await fleetctl(repo, "move", ...(args as string[]));
      expect(r.code).toBe(1);
      expect(r.err).toContain(msg as string);
    }
    expect(readFileSync(planPath(repo), "utf8")).toBe(before);
  });

  test("export and import keep the priorities and the order", async () => {
    const repo = project(oldPlan());
    await ok(repo, "set", "P2", "--priority", "urgent");
    await ok(repo, "move", "P3", "--top");
    const file = join(base, "exported.json");
    await ok(repo, "export", file);
    const other = project({ ...oldPlan(), items: [] });
    await ok(other, "import", file);
    expect(readPlan(other)).toEqual(readPlan(repo) as Plan);
    expect(epics(readPlan(other))).toEqual(["P3", "P1", "P2"]);
  });

  test("plan next prints the Director's order, then the ready Tasks still in backlog", async () => {
    const repo = project(
      patch(oldPlan(), "P1.SS1.SH2.T1", { status: "backlog" }),
    );
    await ok(repo, "set", "P2", "--priority", "urgent");
    await ok(repo, "set", "P1.SS1.SH2.T1", "--priority", "urgent");
    const rows = JSON.parse((await ok(repo, "next", "--json")).join("\n"));
    expect(
      rows.map((r: Record<string, unknown>) => [
        r.id,
        r.priority,
        r.from,
        r.status,
      ]),
    ).toEqual([
      ["P2.SS1.SH1.T1", "urgent", "P2", "todo"],
      ["P2.SS1.SH1.T2", "urgent", "P2", "todo"],
      ["P1.SS1.SH1.T1", "normal", "P1.SS1.SH1.T1", "todo"],
      ["P1.SS1.SH2.T1", "urgent", "P1.SS1.SH2.T1", "backlog"],
    ]);
    const todo = rows.filter((r: { status: string }) => r.status === "todo");
    expect(todo.map((r: { id: string }) => r.id)).toEqual(
      starts(readPlan(repo)),
    );
    const text = await ok(repo, "next");
    expect(text[0]).toMatch(/^1\. +P2\.SS1\.SH1\.T1 .*\(urgent from P2\)/);
    expect(text.at(-1)).toContain("starts Tasks in todo only");
  });
});

describe("what the Director starts first", () => {
  test("a Task counts with the most urgent of its own priority and those above it", () => {
    let p = oldPlan();
    expect(starts(p)).toEqual([
      "P1.SS1.SH1.T1",
      "P1.SS1.SH2.T1",
      "P2.SS1.SH1.T1",
      "P2.SS1.SH1.T2",
    ]);
    p = patch(p, "P2", { priority: "urgent" });
    expect(starts(p).slice(0, 2)).toEqual(["P2.SS1.SH1.T1", "P2.SS1.SH1.T2"]);
    // A less urgent parent never holds an urgent Task back.
    p = patch(patch(p, "P1", { priority: "low" }), "P1.SS1.SH2.T1", {
      priority: "urgent",
    });
    expect(starts(p)[0]).toBe("P1.SS1.SH2.T1");
    expect(countedPriority(p, get(p, "P1.SS1.SH2.T1"))).toEqual({
      priority: "urgent",
      from: "P1.SS1.SH2.T1",
    });
    expect(countedPriority(p, get(p, "P1.SS1.SH1"))).toEqual({
      priority: "low",
      from: "P1",
    });
  });

  test("of two equal priorities, the item's own counts, else the nearest above it", () => {
    let p = patch(oldPlan(), "P1", { priority: "high" });
    p = patch(p, "P1.SS1", { priority: "high" });
    expect(countedPriority(p, get(p, "P1.SS1.SH1.T1"))).toEqual({
      priority: "high",
      from: "P1.SS1",
    });
    p = patch(p, "P1.SS1.SH1.T1", { priority: "high" });
    expect(countedPriority(p, get(p, "P1.SS1.SH1.T1"))).toEqual({
      priority: "high",
      from: "P1.SS1.SH1.T1",
    });
  });

  test("equally urgent Tasks nobody put in order go by ref, across Planets, as before", async () => {
    let p = oldPlan();
    const refs = {
      "P1.SS1.SH1.T1": 4,
      "P1.SS1.SH2.T1": 2,
      "P2.SS1.SH1.T1": 3,
      "P2.SS1.SH1.T2": 1,
    };
    for (const [id, ref] of Object.entries(refs)) p = patch(p, id, { ref });
    expect(starts(p)).toEqual([
      "P2.SS1.SH1.T2",
      "P1.SS1.SH2.T1",
      "P2.SS1.SH1.T1",
      "P1.SS1.SH1.T1",
    ]);
    // A Planet put first goes first; inside it, and after it, the ref still decides.
    const repo = project(p);
    await placeItem(repo, "P1", { below: "P2" });
    await placeItem(repo, "P1", { top: true });
    expect(starts(readPlan(repo))).toEqual([
      "P1.SS1.SH2.T1",
      "P1.SS1.SH1.T1",
      "P2.SS1.SH1.T2",
      "P2.SS1.SH1.T1",
    ]);
  });

  test("within one priority the owner's order decides, the Planet first", async () => {
    const repo = project(oldPlan());
    await placeItem(repo, "P2", { top: true });
    await placeItem(repo, "P2.SS1.SH1.T2", { above: "P2.SS1.SH1.T1" });
    await placeItem(repo, "P1.SS1.SH2", { above: "P1.SS1.SH1" });
    expect(starts(readPlan(repo))).toEqual([
      "P2.SS1.SH1.T2",
      "P2.SS1.SH1.T1",
      "P1.SS1.SH2.T1",
      "P1.SS1.SH1.T1",
    ]);
  });

  test("an agent's own Task goes before others as urgent, not before more urgent ones", () => {
    const p = patch(oldPlan(), "P1.SS1.SH2.T1", { priority: "urgent" });
    expect(readyTasksFor(p, "P2.SS1.SH1.T2").map((i) => i.id)).toEqual([
      "P1.SS1.SH2.T1",
      "P2.SS1.SH1.T2",
      "P1.SS1.SH1.T1",
      "P2.SS1.SH1.T1",
    ]);
  });
});

test("a title takes 200 characters, the same as in FleetView; a longer one already there stays", async () => {
  const form = (await import(
    pathToFileURL(
      join(import.meta.dir, "..", "mods", "fleet-view", "planedit.js"),
    ).href
  )) as { TITLE_MAX: number };
  expect(TITLE_MAX).toBe(form.TITLE_MAX);
  const long = "x".repeat(300);
  const repo = project(patch(oldPlan(), "P2", { title: long }));
  await expect(setItem(repo, "P1", { title: long })).rejects.toThrow(
    "the title has 300 characters; 200 is the most",
  );
  await setItem(repo, "P1", { title: "y".repeat(200) });
  await setItem(repo, "P2", { title: long, desc: "more" });
  expect(get(readPlan(repo), "P2").desc).toBe("more");
});

describe("the orders a move writes", () => {
  const row = (...orders: (number | undefined)[]) =>
    orders.map((order, i) =>
      item(`P${i + 1}`, "epic", order === undefined ? {} : { order }),
    );

  test("only the moved item changes where there is room", () => {
    expect([
      ...ordersFor(row(1000, 2000, 3000), "P3", { above: "P2" }),
    ]).toEqual([["P3", 1500]]);
  });

  test("with no room left the siblings are numbered afresh, in the order asked for", () => {
    const close = row(1, 1 + Number.EPSILON, 5);
    const orders = ordersFor(close, "P3", { above: "P2" });
    const after = close.map((i) => ({ ...i, order: orders.get(i.id) }));
    expect(planOrder(after).map((i) => i.id)).toEqual(["P1", "P3", "P2"]);
  });

  test("many moves into one place always give the order asked for", () => {
    let items = row(1000, 2000, 3000);
    for (let i = 0; i < 200; i++) {
      const now = planOrder(items);
      const last = now[2] as PlanItem;
      const orders = ordersFor(now, last.id, {
        below: (now[0] as PlanItem).id,
      });
      items = items.map((x) =>
        orders.has(x.id) ? { ...x, order: orders.get(x.id) } : x,
      );
      expect(planOrder(items).map((x) => x.id)).toEqual([
        (now[0] as PlanItem).id,
        last.id,
        (now[1] as PlanItem).id,
      ]);
    }
  });
});

describe("two copies of one plan", () => {
  const T1 = "2026-12-02T00:00:00.000Z";
  const T2 = "2026-12-03T00:00:00.000Z";
  const OPTS = { machine: "pc", now: T2 };
  const edited = (c: Partial<PlanItem>, at: string): Partial<PlanItem> => ({
    ...c,
    edited: Object.fromEntries(Object.keys(c).map((k) => [k, at])),
  });
  const owners = edited(
    { title: "Owner's name", priority: "urgent", order: 0 },
    T1,
  );

  test("an older copy never puts back an owner's edit, with or without a common base", () => {
    const mine = patch(oldPlan(), "P2", owners);
    const old = oldPlan();
    for (const base of [old, mine, undefined])
      for (const [a, z] of [
        [mine, old],
        [old, mine],
      ] as const) {
        const r = mergePlans(base, a, z, OPTS);
        expect(get(r.plan, "P2")).toEqual(get(mine, "P2"));
        expect(r.plan.items).toHaveLength(old.items.length);
        expect(r.renamed).toEqual([]);
        expect(r.added).toEqual([]);
      }
  });

  test("of two edits the later one stands, and the other is listed", () => {
    const mine = patch(oldPlan(), "P2", owners);
    const late = patch(oldPlan(), "P2", edited({ priority: "low" }, T2));
    for (const [a, z] of [
      [mine, late],
      [late, mine],
    ] as const) {
      const r = mergePlans(oldPlan(), a, z, OPTS);
      expect(get(r.plan, "P2")).toMatchObject({
        priority: "low",
        title: "Owner's name",
        order: 0,
      });
      expect(r.added.map((c) => [c.field, c.kept, c.other])).toEqual([
        ["priority", "low", "urgent"],
      ]);
    }
  });

  test("a priority taken off later stays off", () => {
    const mine = patch(oldPlan(), "P2", owners);
    const { priority: _p, ...rest } = get(mine, "P2");
    const off: Plan = {
      ...mine,
      items: mine.items.map((i) =>
        i.id === "P2"
          ? { ...rest, edited: { ...rest.edited, priority: T2 } }
          : i,
      ),
    };
    for (const [a, z] of [
      [mine, off],
      [off, mine],
    ] as const)
      expect(get(mergePlans(undefined, a, z, OPTS).plan, "P2").priority).toBe(
        undefined,
      );
  });

  test("a fold takes the later edit, adds nothing twice, and a second run changes nothing", async () => {
    const mine = patch(oldPlan(), "P2", owners);
    const from = { from: "mac", machine: "pc", now: T2 };
    // The older copy folded into the edited plan, and the other way round.
    const r = foldPlan(mine, oldPlan(), from);
    expect(r.plan.items).toEqual(mine.items);
    expect(r.edited).toEqual([]);
    const back = foldPlan(oldPlan(), mine, from);
    expect(back.edited).toEqual(["P2"]);
    expect(back.plan.items).toEqual(
      mine.items.map((i) => (i.id === "P2" ? get(back.plan, "P2") : i)),
    );
    expect(get(back.plan, "P2")).toEqual(get(mine, "P2"));
    // In the store: a fold that brings only an edit is written.
    const repo = project(oldPlan());
    await foldIntoPlan(repo, mine, "mac");
    expect(epics(readPlan(repo))).toEqual(["P2", "P1", "P3"]);
    const once = readFileSync(planPath(repo), "utf8");
    await foldIntoPlan(repo, mine, "mac");
    expect(readFileSync(planPath(repo), "utf8")).toBe(once);
  });

  test("a move records when it was made, so the later of two moves stands on both sides", async () => {
    const repo = project(oldPlan());
    const move = (place: Parameters<typeof placeItem>[2], at: string) =>
      placeItem(repo, "P2", place, { planNow: () => new Date(at) });
    await move({ top: true }, T1);
    const first = readPlan(repo) as Plan;
    expect(get(first, "P2").edited).toEqual({ order: T1 });
    await move({ bottom: true }, T2);
    const second = readPlan(repo) as Plan;
    expect(get(second, "P2").edited).toEqual({ order: T2 });
    // A sibling only numbered on the way is not an edit of it.
    expect(get(second, "P1").order).toBeDefined();
    expect(get(second, "P1").edited).toBeUndefined();
    for (const base of [oldPlan(), first, second, undefined])
      for (const [a, z] of [
        [first, second],
        [second, first],
      ] as const)
        expect(epics(mergePlans(base, a, z, OPTS).plan)).toEqual([
          "P1",
          "P3",
          "P2",
        ]);
  });

  describe("through the shared file and the plan home", () => {
    let saved: string | undefined;
    beforeEach(() => {
      saved = process.env.FLEETCTL_NO_SHARED_PLAN;
      delete process.env.FLEETCTL_NO_SHARED_PLAN;
      process.env.FLEETCTL_NO_HOME_SYNC = "1";
    });
    afterEach(() => {
      if (saved === undefined) delete process.env.FLEETCTL_NO_SHARED_PLAN;
      else process.env.FLEETCTL_NO_SHARED_PLAN = saved;
      delete process.env.FLEETCTL_NO_HOME_SYNC;
    });

    test("an older shared file put back does not undo an edit, and other changes in it still come in", async () => {
      const repo = project(oldPlan());
      await setItem(repo, "P1", { priority: "low" });
      const older = readFileSync(sharedPlanPath(repo), "utf8");
      await setItem(repo, "P2", { priority: "urgent", title: "Renamed" });
      await setItem(repo, "P1", { priority: "" });
      await placeItem(repo, "P3", { above: "P2" });
      const mine = readPlan(repo) as Plan;
      const put = JSON.parse(older) as Plan;
      get(put, "P1.SS1.SH1.T1").status = "doing";
      writeFileSync(sharedPlanPath(repo), `${JSON.stringify(put, null, 1)}\n`);
      const now = readPlan(repo) as Plan;
      for (const id of ["P1", "P2", "P3"])
        expect(get(now, id)).toEqual(get(mine, id));
      expect(epics(now)).toEqual(["P1", "P3", "P2"]);
      expect(get(now, "P1.SS1.SH1.T1").status).toBe("doing");
      // The shared file is mended too, for the other machines.
      const shared = JSON.parse(
        readFileSync(sharedPlanPath(repo), "utf8"),
      ) as Plan;
      expect(shared.items).toEqual(now.items);
    });

    test("moves and priorities set on either machine reach the other, and both read the same order", async () => {
      const pc = project(oldPlan());
      const mac = project(oldPlan());
      const sync = () =>
        syncWithHome(mac, folderSide(pc), {
          machine: "mac",
          homeName: "pc",
        });
      // The first meeting: the owner edited on the PC, the Mac holds the older copy.
      await setItem(pc, "P2", { priority: "urgent", title: "Renamed" });
      await placeItem(pc, "P3", { top: true });
      await setItem(mac, "P1", { desc: "from the mac" });
      await sync();
      for (const d of [pc, mac]) {
        const p = readPlan(d);
        expect(p?.items).toHaveLength(oldPlan().items.length);
        expect(get(p, "P2")).toMatchObject({
          priority: "urgent",
          title: "Renamed",
        });
        expect(get(p, "P1").desc).toBe("from the mac");
        expect(epics(p)).toEqual(["P3", "P1", "P2"]);
      }
      // Later, each machine moves another item before they meet again.
      await placeItem(mac, "P2", { above: "P1" });
      await placeItem(pc, "P1.SS1.SH2", { top: true });
      await sync();
      for (const d of [pc, mac]) {
        const p = readPlan(d);
        expect(epics(p)).toEqual(["P3", "P2", "P1"]);
        expect(starts(p)).toEqual([
          "P2.SS1.SH1.T1",
          "P2.SS1.SH1.T2",
          "P1.SS1.SH2.T1",
          "P1.SS1.SH1.T1",
        ]);
      }
    });
  });
});

describe("the plan file and the live store", () => {
  test("a plan file without the fields is valid and reads as it did", () => {
    expect(validatePlan(oldPlan())).toEqual([]);
    expect(planOrder(oldPlan().items)).toEqual(oldPlan().items);
  });

  test("the check refuses a wrong priority, order or edit time on any level", () => {
    const bad = patch(oldPlan(), "P1", {
      priority: "soon",
      order: "first",
      edited: { title: "yesterday", status: MADE },
    } as unknown as Partial<PlanItem>);
    const said = validatePlan(bad).join("\n");
    for (const s of [
      "P1.priority:",
      "P1.order:",
      "P1.edited.title:",
      "P1.edited.status:",
    ])
      expect(said).toContain(s);
  });

  test("a move and a priority are published for every item they change", async () => {
    const repo = project(oldPlan());
    const before = readPlan(repo);
    await setItem(repo, "P2", { priority: "urgent" });
    await placeItem(repo, "P3", { top: true });
    const puts = planChanges(
      { machine: "pc", spacedock: "x" } as Parameters<typeof planChanges>[0],
      before,
      readPlan(repo),
    ).filter((c) => c.bucket === "tasks" && c.op === "put");
    const values = puts.map((c) => (c as { value: PlanItem }).value);
    expect(values.find((v) => v.id === "P2")?.priority).toBe("urgent");
    expect(values.find((v) => v.id === "P3")?.order).toBe(0);
  });
});
