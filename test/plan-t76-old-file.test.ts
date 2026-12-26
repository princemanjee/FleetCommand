// Task P30.SS1.SH1.T76, third part: the shared plan has a file name no older FleetCommand knows, and the file they know
// is a copy and an inbox (src/plan-old.ts). Here: random work by three machines for a few fixed seeds (the big run is
// dev/p30-t76-random-plans.ts), the first start, going back to the build before and forward again, a write of an old
// machine in another process while the home saves, and what is done when the copy a change was made from is gone.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Mix,
  MIXES,
  runSeed,
  unpackBefore,
} from "../dev/p30-t76-random-plans.ts";
import { findDoctorFindings } from "../src/doctor.ts";
import type { SharedPlan } from "../src/plan-merge.ts";
import { beforeV2Path, isCopy, oldPlanPath } from "../src/plan-old.ts";
import { parseShared, sharedPlanPath } from "../src/plan-share.ts";
import {
  acceptItem,
  addItem,
  authorizeItems,
  isAuthorized,
  type Plan,
  type PlanItem,
  placeItem,
  planConflicts,
  planPath,
  readPlan,
  removeItem,
  setItem,
} from "../src/plan-store.ts";
import { readUnreadable, unreadableLine } from "../src/plan-unreadable.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t76o-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const SHIP = "P1.SS1.SH1";
const T = (n: number) => `${SHIP}.T${n}`;

type Store = typeof import("../src/plan-store.ts");
let before: string | undefined;
let old: Store;
beforeAll(async () => {
  before = unpackBefore(join(base, "before"));
  if (before !== undefined)
    old = await import(join(before, "src", "plan-store.ts"));
  else console.log("the build before is not in this clone: cases skipped");
});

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

const task = (n: number, over: Partial<PlanItem> = {}) =>
  ({
    id: T(n),
    level: "task",
    parent: SHIP,
    title: `Task ${n}`,
    status: "review",
    desc: `first text ${n}`,
    ref: n,
    after: [],
    priority: "normal",
    created: `2026-12-25T10:00:00.00${n}Z`,
    ...over,
  }) as PlanItem;
function planOf(tasks: PlanItem[]): Plan {
  const lvl = (id: string, level: string, parent: string | null) => ({
    id,
    level,
    parent,
    title: id,
    status: "doing",
    desc: "",
  });
  return {
    title: "t",
    project: "t76",
    labels: {
      epic: "Planet",
      feature: "Space Station",
      sprint: "Ship",
      task: "Task",
      item: "Target",
    },
    items: [
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl(SHIP, "sprint", "P1.SS1"),
      ...tasks,
    ],
  } as Plan;
}
let n = 0;
function checkout(p: Plan = planOf([task(1), task(2), task(3)])): string {
  const dir = join(base, `home${++n}`);
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(planPath(dir), `${JSON.stringify(p, null, 1)}\n`);
  return dir;
}
const at = (p: Plan | undefined, id: string) =>
  p?.items.find((i) => i.id === id);
const byTitle = (p: Plan | undefined, title: string) =>
  p?.items.find((i) => i.title === title);
const titles = (p: Plan | undefined) =>
  (p?.items ?? []).filter((i) => i.level === "task").map((i) => i.title);
const oldFile = (dir: string) =>
  parseShared(readFileSync(oldPlanPath(dir), "utf8")) as SharedPlan;
/** An older machine sends its whole plan: `change` made to the copy it had read. */
const send = (dir: string, from: SharedPlan, change: (p: Plan) => void) => {
  const p = structuredClone(from);
  change(p);
  writeFileSync(oldPlanPath(dir), `${JSON.stringify(p, null, 1)}\n`);
};
const item = (p: Plan, id: string) => at(p, id) as PlanItem;

describe("random work by three machines", () => {
  // Some of these lost a change with an earlier version of this Task.
  const SEEDS: Record<Mix, number[]> = {
    "all-new": [1, 2, 3, 4, 5, 6, 7, 8],
    "one-old": [1, 2, 3, 4, 1092, 1261, 1370, 1462],
    "two-old": [1, 2, 165, 1007, 1147, 1237, 1282, 1382],
  };
  for (const mix of MIXES)
    test(`${mix}: every Task is there and no later change is undone`, async () => {
      if (mix !== "all-new" && before === undefined) return;
      const todo = [...SEEDS[mix]];
      const bad: string[] = [];
      const work = async () => {
        for (let s = todo.shift(); s !== undefined; s = todo.shift())
          for (const line of await runSeed(s, mix, before))
            bad.push(`seed ${s}: ${line}`);
      };
      await Promise.all(
        Array.from({ length: Math.min(8, availableParallelism()) }, work),
      );
      expect(bad).toEqual([]);
    });
});

describe("the first start and going back", () => {
  test("the old file becomes the shared plan once, with a copy kept", async () => {
    if (before === undefined) return;
    const dir = checkout();
    await old.setItem(dir, T(1), { desc: "by the build before" });
    const was = readFileSync(oldPlanPath(dir), "utf8");
    expect(existsSync(sharedPlanPath(dir))).toBe(false);
    expect(at(readPlan(dir), T(1))?.desc).toBe("by the build before");
    expect(existsSync(sharedPlanPath(dir))).toBe(true);
    expect(readFileSync(beforeV2Path(dir), "utf8")).toBe(was);
    // The old file is this build's copy from now on, and the kept copy is never written again.
    expect(isCopy(oldFile(dir))).toBe(true);
    await setItem(dir, T(1), { desc: "later" });
    expect(readFileSync(beforeV2Path(dir), "utf8")).toBe(was);
    expect(at(oldFile(dir), T(1))?.desc).toBe("later");
    expect(planConflicts(dir)).toEqual([]);
  });

  test("the build before runs again for a while, then this one: both kept their work", async () => {
    if (before === undefined) return;
    const dir = checkout();
    await old.setItem(dir, T(1), { desc: "one" });
    await setItem(dir, T(2), { desc: "two" });
    await removeItem(dir, T(3));
    // Back: it has all that this build did.
    expect(at(old.readPlan(dir), T(2))?.desc).toBe("two");
    expect(at(old.readPlan(dir), T(3))).toBeUndefined();
    await old.setItem(dir, T(1), { desc: "back" });
    await old.acceptItem(dir, T(2), "good");
    await old.addItem(dir, { level: "task", parent: SHIP, title: "made back" });
    // Forward: what it did is taken in, and nothing comes back.
    const p = readPlan(dir);
    expect(at(p, T(1))?.desc).toBe("back");
    expect(at(p, T(2))?.accepted?.words).toBe("good");
    expect(titles(p).sort()).toEqual(["Task 1", "Task 2", "made back"]);
  });

  test("an old file that cannot be read stops the first start; nothing is written over it", async () => {
    const dir = checkout();
    mkdirSync(join(dir, ".fleet-plan"), { recursive: true });
    writeFileSync(oldPlanPath(dir), '{"items": [');
    await setItem(dir, T(1), { desc: "kept here" });
    expect(readFileSync(oldPlanPath(dir), "utf8")).toBe('{"items": [');
    expect(existsSync(sharedPlanPath(dir))).toBe(false);
    expect(at(readPlan(dir), T(1))?.desc).toBe("kept here");
    expect(readUnreadable(dir)[0]?.where).toBe("here");
  });
});

describe("what an older machine sends", () => {
  test("a whole old plan changes only what that machine changed", async () => {
    const dir = checkout();
    await setItem(dir, T(1), { desc: "at first" });
    const had = oldFile(dir);
    await setItem(dir, T(1), { desc: "newer" });
    await acceptItem(dir, T(2), "good");
    const added = await addItem(dir, {
      level: "task",
      parent: SHIP,
      title: "New here",
    });
    send(dir, had, (p) => {
      item(p, T(3)).desc = "theirs";
    });
    const p = readPlan(dir);
    expect(at(p, T(1))?.desc).toBe("newer");
    expect(at(p, T(2))?.accepted?.words).toBe("good");
    expect(at(p, added.id)?.title).toBe("New here");
    expect(at(p, T(3))?.desc).toBe("theirs");
    // The copy has it all again.
    expect(isCopy(oldFile(dir))).toBe(true);
    expect(at(oldFile(dir), added.id)?.title).toBe("New here");
  });

  test("both changed one text: one stands, the other is listed", async () => {
    const dir = checkout();
    await setItem(dir, T(1), { desc: "at first" });
    const had = oldFile(dir);
    await setItem(dir, T(1), { desc: "here" });
    send(dir, had, (p) => {
      item(p, T(1)).desc = "there";
    });
    const text = at(readPlan(dir), T(1))?.desc as string;
    expect(["here", "there"]).toContain(text);
    expect(JSON.stringify(planConflicts(dir))).toContain(
      text === "here" ? "there" : "here",
    );
  });

  test("the copy it was made from is gone: the home's text and acceptance win, the old text is listed", async () => {
    const dir = checkout();
    await setItem(dir, T(1), { desc: "the home's" });
    await acceptItem(dir, T(2), "good");
    const had = oldFile(dir);
    // No mark: nothing says which copy it started from.
    delete had.conflicts;
    send(dir, had, (p) => {
      item(p, T(1)).desc = "of unknown age";
      delete item(p, T(2)).accepted;
    });
    const p = readPlan(dir);
    expect(at(p, T(1))?.desc).toBe("the home's");
    expect(at(p, T(2))?.accepted?.words).toBe("good");
    expect(JSON.stringify(planConflicts(dir))).toContain("of unknown age");
  });

  test("a removal and a block made there stand; a Task somebody changed meanwhile stays", async () => {
    const dir = checkout();
    await setItem(dir, T(1), { desc: "at first" });
    const had = oldFile(dir);
    await setItem(dir, T(3), { desc: "changed since" });
    send(dir, had, (p) => {
      p.items = p.items.filter((i) => i.id !== T(1) && i.id !== T(3));
      item(p, T(2)).status = "blocked";
      item(p, T(2)).blocked_reason = "no parts";
    });
    const p = readPlan(dir);
    expect(at(p, T(1))).toBeUndefined();
    expect(at(p, T(2))?.blocked_reason).toBe("no parts");
    expect(at(p, T(3))?.desc).toBe("changed since");
    // The next save does not drop it, and the removed one does not come back.
    await setItem(dir, T(2), { desc: "next" });
    expect(titles(readPlan(dir))).toEqual(["Task 2", "Task 3"]);
    expect(planConflicts(dir).map((c) => c.id)).toContain(T(1));
  });

  test("an id that means another Task by now is not shown there, and an edit of the first never lands on it", async () => {
    const dir = checkout();
    await setItem(dir, T(1), { desc: "at first" });
    const had = oldFile(dir);
    await removeItem(dir, T(3));
    await addItem(dir, {
      level: "task",
      id: T(3),
      parent: SHIP,
      title: "Another",
    });
    expect(byTitle(readPlan(dir), "Another")?.id).toBe(T(3));
    expect(at(oldFile(dir), T(3))).toBeUndefined();
    send(dir, had, (p) => {
      item(p, T(3)).desc = "meant for the first";
    });
    const p = readPlan(dir);
    expect(byTitle(p, "Another")?.desc).not.toBe("meant for the first");
    expect(byTitle(p, "Task 3")?.desc).toBe("meant for the first");
  });

  test("the owner's word to start a Task and the order are never lost to it; its own edit stands over an earlier one", async () => {
    if (before === undefined) return;
    const dir = checkout();
    const starts = (id: string) =>
      isAuthorized(at(readPlan(dir), id) as PlanItem);
    await setItem(dir, T(1), { status: "todo", desc: "at first" });
    await setItem(dir, T(2), { status: "todo" });
    await authorizeItems(dir, T(2), true);
    const had = oldFile(dir);
    await authorizeItems(dir, T(1), true);
    await authorizeItems(dir, T(2), false);
    await placeItem(dir, T(3), { top: true });
    send(dir, had, (p) => {
      item(p, T(1)).desc = "theirs";
    });
    expect(starts(T(1))).toBe(true);
    expect(starts(T(2))).toBe(false);
    expect(at(readPlan(dir), T(3))?.order).toBeDefined();
    // Another machine on this build still has the text it replaced, with that edit's time: the later one stands.
    const now = at(readPlan(dir), T(1)) as PlanItem;
    expect(now.desc).toBe("theirs");
    expect(
      (now.edited?.desc ?? "") > (item(had, T(1)).edited?.desc ?? ""),
    ).toBe(true);
    // The build before, at work in the same checkout, passes the marks on.
    await old.setItem(dir, T(1), { desc: "by the build before" });
    expect(starts(T(1))).toBe(true);
    expect(starts(T(2))).toBe(false);
    expect(at(readPlan(dir), T(1))?.desc).toBe("by the build before");
    expect(at(readPlan(dir), T(3))?.order).toBeDefined();
  });

  test("a Task made there in the same millisecond, under the same id, is another Task", async () => {
    const dir = checkout();
    await setItem(dir, T(1), { desc: "at first" });
    const had = oldFile(dir);
    const here = await addItem(dir, {
      level: "task",
      parent: SHIP,
      title: "Made here",
    });
    send(dir, had, (p) => {
      p.items.push(
        task(4, { title: "Made there", created: here.created as string }),
      );
    });
    expect(titles(readPlan(dir)).sort()).toEqual([
      "Made here",
      "Made there",
      "Task 1",
      "Task 2",
      "Task 3",
    ]);
    // A new title for a Task both had is still that Task.
    send(dir, oldFile(dir), (p) => {
      item(p, T(1)).title = "Another name";
    });
    expect(at(readPlan(dir), T(1))?.title).toBe("Another name");
    expect(titles(readPlan(dir)).length).toBe(5);
  });

  test("a file that is no plan is kept aside, said once, and doctor names it", async () => {
    const dir = checkout();
    rmSync(join(dir, ".git"), { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: dir });
    await setItem(dir, T(1), { desc: "at first" });
    writeFileSync(oldPlanPath(dir), '{"items": [');
    expect(at(readPlan(dir), T(1))?.desc).toBe("at first");
    const r = readUnreadable(dir).find((x) => x.where === "old-file");
    expect(readFileSync(r?.file as string, "utf8")).toBe('{"items": [');
    expect(unreadableLine(r as never)).toContain("was not taken in");
    expect(
      findDoctorFindings(dir, { fleetHome: join(base, "none") })
        .filter((f) => f.kind === "plan-unreadable")
        .map((f) => f.line),
    ).toEqual([unreadableLine(r as never)]);
    expect(isCopy(oldFile(dir))).toBe(true);
    // Deleted by the one who dealt with it: nothing is said any more.
    rmSync(r?.file as string);
    expect(readUnreadable(dir)).toEqual([]);
  });
});

test("an old machine in another process writes while the home saves: nothing is written over", async () => {
  if (before === undefined) return;
  const dir = checkout();
  await setItem(dir, T(1), { desc: "at first" });
  const mac = checkout();
  const COUNT = 25;
  const script = join(base, "old-machine.ts");
  writeFileSync(
    script,
    `const [before, mac, home] = process.argv.slice(2);
const store = await import(before + "/src/plan-store.ts");
const { syncWithHome } = await import(before + "/src/plan-home.ts");
const { folderSide } = await import(before + "/src/private-share.ts");
const sync = () => syncWithHome(mac, folderSide(home), { machine: "mac", homeName: "pc" });
await sync();
store.readPlan(mac);
for (let i = 0; i < ${COUNT}; i++) {
  await store.addItem(mac, { level: "task", parent: "${SHIP}", title: "mac " + i });
  await sync();
  store.readPlan(mac);
}
`,
  );
  let ended = false;
  const p = spawn(
    process.execPath,
    [script, before, mac.replace(/\\/g, "/"), dir.replace(/\\/g, "/")],
    { stdio: ["ignore", "inherit", "inherit"], windowsHide: true },
  );
  const code = new Promise<number | null>((done) =>
    p.on("close", (c) => {
      ended = true;
      done(c);
    }),
  );
  let mine = 0;
  while (!ended) {
    await addItem(dir, { level: "task", parent: SHIP, title: `pc ${mine++}` });
    await setItem(dir, T(2), { desc: `pc text ${mine}` });
    await new Promise((r) => setTimeout(r, 1));
  }
  expect(await code).toBe(0);
  const all = titles(readPlan(dir));
  const missing = [
    ...Array.from({ length: COUNT }, (_, i) => `mac ${i}`),
    ...Array.from({ length: mine }, (_, i) => `pc ${i}`),
    "Task 1",
    "Task 2",
    "Task 3",
  ].filter((t) => !all.includes(t));
  expect(mine).toBeGreaterThan(0);
  expect(missing).toEqual([]);
  // Nothing is left waiting beside the files.
  const left = readdirSync(join(dir, ".fleet", "ledger", "plan-old"));
  expect(left.filter((f) => f.startsWith("out-"))).toEqual([]);
  expect(left.filter((f) => f.startsWith("in-")).length).toBeLessThan(4);
});
