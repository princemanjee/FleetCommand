// Task P30.SS1.SH1.T73: a machine never overwrites a shared plan it cannot read.
//
// On main a fleetctl that met a plan with a key it did not know read the plan home's copy as "not a plan" and sent
// its own copy over it: a new Task was lost, a blocked Task went back to todo, priorities were lost and
// `plan conflicts` said none. Here two commissioned folders stand in for the plan home (the PC) and another machine
// (the Mac), as in test/plan-home.test.ts:
//   1. a key this fleetctl does not know, on the plan or on an item, is kept through read, merge and write, and no
//      command refuses the plan;
//   2. a copy that exists but cannot be read (damaged, or a value this fleetctl does not know) is never written
//      over: both copies stay, the sync of that plan stops, doctor names it and the First Mate is told once;
//   3. the same for `.fleet-plan/plan.json` in a checkout and for git's merge driver.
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
import { commission } from "../src/commission.ts";
import { commitDecisions } from "../src/decision-files.ts";
import { findDoctorFindings, unreadablePlanLines } from "../src/doctor.ts";
import { inbox } from "../src/mailbox.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { foldPlan } from "../src/plan-fold.ts";
import { syncWithHome } from "../src/plan-home.ts";
import { mergePlans } from "../src/plan-merge.ts";
import {
  basePath,
  runMergeDriver,
  serializeShared,
  sharedPlanPath,
} from "../src/plan-share.ts";
import {
  addItem,
  type Plan,
  type PlanItem,
  planConflicts,
  planPath,
  readPlan,
  setItem,
  validatePlan,
} from "../src/plan-store.ts";
import {
  readUnreadable,
  tellFirstMateOfUnreadable,
  type UnreadablePlan,
  unreadableLine,
} from "../src/plan-unreadable.ts";
import { folderSide, shareWithOther } from "../src/private-share.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t73-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const LABELS = {
  epic: "Planet",
  feature: "Space Station",
  sprint: "Ship",
  task: "Task",
  item: "Target",
};
const NOW = "2026-12-25T09:00:00.000Z";
const SH = "P1.SS1.SH1";
const lvl = (
  id: string,
  level: "epic" | "feature" | "sprint",
  parent: string | null,
): PlanItem => ({
  id,
  level,
  parent,
  title: id,
  status: "doing",
  desc: "",
});
const task = (n: number, extra: Record<string, unknown> = {}): PlanItem =>
  ({
    id: `${SH}.T${n}`,
    level: "task",
    parent: SH,
    title: `Task ${n}`,
    status: "todo",
    desc: "",
    ref: n,
    after: [],
    priority: "normal",
    ...extra,
  }) as PlanItem;
const plan = (tasks: PlanItem[], extra: Record<string, unknown> = {}): Plan =>
  ({
    title: "FleetCommand",
    project: "FleetCommand",
    labels: LABELS,
    items: [
      lvl("P1", "epic", null),
      lvl("P1.SS1", "feature", "P1"),
      lvl(SH, "sprint", "P1.SS1"),
      ...tasks,
    ],
    ...extra,
  }) as Plan;
const raw = (p: Plan) => p as unknown as Record<string, unknown>;
const item = (p: Plan | undefined, n: number) =>
  p?.items.find((i) => i.id === `${SH}.T${n}`) as unknown as
    | Record<string, unknown>
    | undefined;

describe("a key this fleetctl does not know is kept and never a problem", () => {
  test("the plan check takes it on the plan, an item and a decision", () => {
    const p = plan(
      [
        task(1, { order: 3, rank: { a: 1 } }),
        task(2, {
          hold: {
            origin: `${SH}.T1`,
            prompt: "which?",
            options: ["a", "b"],
            reasons: "",
            state: "open",
            newer: true,
          },
        }),
      ],
      { schema: 2 },
    );
    raw(p).items = [
      ...p.items.slice(0, 3).map((i, n) => (n === 0 ? { ...i, order: 1 } : i)),
      ...p.items.slice(3),
    ];
    expect(validatePlan(p)).toEqual([]);
    // What it does know is still checked.
    expect(validatePlan(plan([task(1, { status: "frozen" })]))[0]).toContain(
      "status: expected one of",
    );
  });

  test("the merge keeps it: on an item one side set, and on the plan", () => {
    const b = plan([task(1), task(2)]);
    const ours = plan([task(1, { status: "doing" }), task(2)]);
    const theirs = plan([task(1, { order: 7 }), task(2), task(3)], {
      schema: 2,
    });
    const r = mergePlans(b, ours, theirs, { machine: "mac", now: NOW });
    expect(raw(r.plan).schema).toBe(2);
    expect(item(r.plan, 1)).toMatchObject({ order: 7, status: "doing" });
    expect(item(r.plan, 3)).toBeDefined();
    expect(r.added).toEqual([]);
    // Unchanged on both sides it stays; removed on one side it goes.
    const both = plan([task(1)], { schema: 2 });
    expect(
      raw(mergePlans(both, both, both, { machine: "mac" }).plan).schema,
    ).toBe(2);
    expect(
      raw(mergePlans(both, plan([task(1)]), both, { machine: "mac" }).plan)
        .schema,
    ).toBeUndefined();
    // With no base both sides' keys are kept.
    const none = mergePlans(
      undefined,
      plan([task(1)], { a: 1 }),
      plan([task(1)], { b: 2 }),
      { machine: "mac", now: NOW },
    );
    expect(raw(none.plan)).toMatchObject({ a: 1, b: 2 });
  });

  test("the fold keeps it", () => {
    const r = foldPlan(
      plan([task(1, { order: 4 })], { schema: 2 }),
      plan([task(1), task(2, { order: 9 })], { theirs: true }),
      { from: "mac", machine: "mac", now: NOW },
    );
    expect(raw(r.plan)).toMatchObject({ schema: 2, theirs: true });
    expect(item(r.plan, 1)?.order).toBe(4);
    expect(item(r.plan, 2)?.order).toBe(9);
    expect(validatePlan({ ...r.plan, conflicts: undefined })).toEqual([]);
  });

  test("git's merge driver keeps it, and leaves a side it cannot read alone", () => {
    const dir = join(base, "driver");
    mkdirSync(dir, { recursive: true });
    const f = (name: string, text: string) => {
      const file = join(dir, name);
      writeFileSync(file, text);
      return file;
    };
    const b = f("base.json", serializeShared(plan([task(1), task(2)])));
    const ours = f(
      "ours.json",
      serializeShared(plan([task(1, { status: "doing" }), task(2)])),
    );
    const theirs = f(
      "theirs.json",
      serializeShared(
        plan([task(1, { order: 7 }), task(2), task(3)], { schema: 2 }),
      ),
    );
    // Its own folder as the checkout: by default that is the folder the test runs in, this very checkout, which got a
    // `.fleet/ledger/plan.writer` (and with that file already there the test guard had nothing to refuse).
    const r = runMergeDriver(b, ours, theirs, {
      machine: "mac",
      now: NOW,
      root: dir,
    });
    expect(r.code).toBe(0);
    const merged = JSON.parse(readFileSync(ours, "utf8")) as Plan;
    expect(raw(merged).schema).toBe(2);
    expect(item(merged, 1)).toMatchObject({ order: 7, status: "doing" });
    expect(item(merged, 3)).toBeDefined();
    // A damaged side: not merged, and this side's file is as it was.
    const before = readFileSync(ours, "utf8");
    const bad = f("bad.json", '{ "title": "FleetCommand", "items": [');
    expect(runMergeDriver(b, ours, bad, { machine: "mac" }).code).toBe(1);
    expect(readFileSync(ours, "utf8")).toBe(before);
  });
});

describe("two machines and the plan home", () => {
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
  let n = 0;
  const fleetHome = join(base, "fleet-home");
  function checkout(name: string, p: Plan): string {
    const dir = join(base, `${name}${++n}`);
    mkdirSync(dir, { recursive: true });
    spawnSync("git", ["init", "-q", "-b", "main", dir], { encoding: "utf8" });
    commission(dir, { fleetHome });
    mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
    writeFileSync(planPath(dir), `${JSON.stringify(p, null, 1)}\n`);
    return dir;
  }
  const shared = (d: string) => readFileSync(sharedPlanPath(d), "utf8");
  const opts = { machine: "mac", homeName: "prince-desktop", now: NOW };
  /** A home and a Mac that hold one plan and have met (they share a base). */
  async function pair(): Promise<{ pc: string; mac: string }> {
    const start = plan([
      task(1),
      task(2, { priority: "high" }),
      task(3, { priority: "low" }),
    ]);
    const pc = checkout("pc", start);
    const mac = checkout("mac", start);
    // Each side shares its own copy (a plan write makes .fleet-plan/plan.json), then they meet.
    await setItem(pc, `${SH}.T1`, { desc: "shared" });
    await setItem(mac, `${SH}.T1`, { desc: "shared" });
    await syncWithHome(mac, folderSide(pc), opts);
    readPlan(pc);
    readPlan(mac);
    expect(shared(pc)).toBe(shared(mac));
    return { pc, mac };
  }
  /** What a newer fleetctl on the home wrote: the home's shared file, edited as text. */
  function newerHomeWrites(pc: string, edit: (p: Plan) => void): string {
    const p = JSON.parse(shared(pc)) as Plan;
    edit(p);
    const text = `${JSON.stringify(p, null, 1)}\n`;
    writeFileSync(sharedPlanPath(pc), text);
    return text;
  }

  test("try it 1: a sync with a home whose plan holds an unknown key loses no Task, status or priority, and keeps the key", async () => {
    const { pc, mac } = await pair();
    // The home, on a newer fleetctl: a new Task, a blocked Task, a priority changed, and keys this one never saw.
    newerHomeWrites(pc, (p) => {
      raw(p).schema = 2;
      const t1 = item(p, 1) as Record<string, unknown>;
      t1.order = 5;
      t1.status = "blocked";
      t1.blocked_reason = "waits for the owner";
      (item(p, 2) as Record<string, unknown>).priority = "urgent";
      p.items.push(task(4, { title: "Made on the home", order: 1 }));
    });
    // The Mac changed its own copy meanwhile.
    await setItem(mac, `${SH}.T3`, { desc: "the Mac's change" });
    const r = await syncWithHome(mac, folderSide(pc), opts);
    expect(r.plan).toBe("merged");
    expect(shared(pc)).toBe(shared(mac));
    for (const dir of [pc, mac]) {
      const p = readPlan(dir);
      expect(raw(p as Plan).schema).toBe(2);
      expect(item(p, 1)).toMatchObject({
        order: 5,
        status: "blocked",
        blocked_reason: "waits for the owner",
      });
      expect(item(p, 2)?.priority).toBe("urgent");
      expect(item(p, 3)).toMatchObject({
        priority: "low",
        desc: "the Mac's change",
      });
      expect(item(p, 4)).toMatchObject({ title: "Made on the home", order: 1 });
      expect(planConflicts(dir)).toEqual([]);
    }
    expect(readUnreadable(mac)).toEqual([]);
    // A later change on the Mac, to that Task and to another, keeps the keys through the write and the next sync.
    await setItem(mac, `${SH}.T1`, { desc: "edited on the Mac" });
    await addItem(mac, { level: "task", title: "More", parent: SH });
    await syncWithHome(mac, folderSide(pc), opts);
    const home = JSON.parse(shared(pc)) as Plan;
    expect(raw(home).schema).toBe(2);
    expect(item(home, 1)).toMatchObject({
      order: 5,
      status: "blocked",
      desc: "edited on the Mac",
    });
    expect(item(home, 4)?.order).toBe(1);
    expect(home.items.some((i) => i.title === "More")).toBe(true);
  });

  test("try it 3: plan list and task start work on a plan with an unknown key", async () => {
    const dir = checkout(
      "cli",
      plan([task(1, { order: 2 }), task(2)], { schema: 2 }),
    );
    const run = async (group: "plan" | "task", ...args: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runPlanCommand(group, [...args, "--root", dir], {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        home: undefined,
        homePull: async () => ({ state: "skipped", line: "test" }),
      });
      return { code, out: out.join("\n"), err: err.join("\n") };
    };
    const list = await run("plan", "list");
    expect(list.err).toBe("");
    expect(list.code).toBe(0);
    expect(list.out).toContain("Task 1");
    const start = await run("task", "start", `${SH}.T1`);
    expect(start.err).toBe("");
    expect(start.code).toBe(0);
    for (const file of [planPath(dir), sharedPlanPath(dir)]) {
      const p = JSON.parse(readFileSync(file, "utf8")) as Plan;
      expect(raw(p).schema).toBe(2);
      expect(item(p, 1)).toMatchObject({ order: 2, status: "doing" });
    }
  });

  test("try it 2: a damaged plan in the shared place is not overwritten, doctor names it, the First Mate hears once", async () => {
    const { pc, mac } = await pair();
    await setItem(mac, `${SH}.T3`, { desc: "the Mac's change" });
    const damaged = '{ "title": "FleetCommand", "items": [ { "id": "P1"';
    writeFileSync(sharedPlanPath(pc), damaged);
    const macBefore = shared(mac);
    const r = await syncWithHome(mac, folderSide(pc), opts);
    expect(r.plan).toBe("unreadable");
    expect(r.line).toContain("cannot be read");
    expect(r.line).toContain("neither copy was changed");
    // Removing a copy is never the advice.
    expect(r.line).toContain("remove nothing");
    expect(r.line).not.toMatch(/or removed/);
    // Both copies are kept as they were.
    expect(shared(pc)).toBe(damaged);
    expect(shared(mac)).toBe(macBefore);
    expect(item(readPlan(mac), 3)?.desc).toBe("the Mac's change");
    // Doctor names it.
    const found = findDoctorFindings(mac, { fleetHome }).filter(
      (f) => f.kind === "plan-unreadable",
    );
    expect(found.length).toBe(1);
    expect(found[0]?.line).toContain("prince-desktop");
    expect(found[0]?.line).toContain(".fleet-plan/v2/plan.json");
    expect(found[0]?.line).toContain("not valid JSON");
    // The First Mate is told once, however often it is found again.
    const said: string[] = [];
    const send = async (line: string) => {
      said.push(line);
    };
    expect((await tellFirstMateOfUnreadable(mac, send)).length).toBe(1);
    await syncWithHome(mac, folderSide(pc), opts);
    expect(await tellFirstMateOfUnreadable(mac, send)).toEqual([]);
    expect(said.length).toBe(1);
    expect(said[0]).toContain("prince-desktop");
    expect(shared(pc)).toBe(damaged);
    // The plan commands still work on the Mac meanwhile.
    await setItem(mac, `${SH}.T2`, { desc: "still working" });
    expect(item(readPlan(mac), 2)?.desc).toBe("still working");
    // Repaired: the next sync merges, and the record goes.
    writeFileSync(sharedPlanPath(pc), macBefore);
    expect((await syncWithHome(mac, folderSide(pc), opts)).plan).toBe("merged");
    expect(shared(pc)).toBe(shared(mac));
    expect(readUnreadable(mac)).toEqual([]);
    expect(unreadablePlanLines(mac)).toEqual([]);
  });

  test("a home plan with a value this fleetctl does not know is not overwritten either (the T61 review's loss)", async () => {
    const { pc, mac } = await pair();
    const newer = newerHomeWrites(pc, (p) => {
      (item(p, 1) as Record<string, unknown>).status = "parked";
      p.items.push(task(4, { title: "Made on the home" }));
    });
    await setItem(mac, `${SH}.T3`, { desc: "the Mac's change" });
    const macBefore = shared(mac);
    const r = await syncWithHome(mac, folderSide(pc), opts);
    expect(r.plan).toBe("unreadable");
    expect(shared(pc)).toBe(newer);
    expect(shared(mac)).toBe(macBefore);
    expect(readUnreadable(mac)[0]).toMatchObject({ where: "home" });
    expect(readUnreadable(mac)[0]?.why).toContain("status: expected one of");
    // A newer FleetCommand wrote it: the line says so and says to upgrade this machine, never to remove the copy
    // (removing it is the very loss).
    for (const line of [
      r.line,
      unreadableLine(readUnreadable(mac)[0] as UnreadablePlan),
    ]) {
      expect(line).toContain("a newer FleetCommand");
      expect(line).toContain("upgrade FleetCommand on this machine");
      expect(line).toContain("remove nothing");
      expect(line).not.toMatch(/repaired|or removed/);
    }
    // The line reaches the First Mate's mailbox in this project's chat, once.
    expect((await tellFirstMateOfUnreadable(mac)).length).toBe(1);
    expect(await tellFirstMateOfUnreadable(mac)).toEqual([]);
    const got = inbox(mac, "first-mate");
    expect(got.length).toBe(1);
    expect(got[0]?.text).toContain("plan not synced");
    expect(got[0]?.text).toContain("prince-desktop");
  });

  test("a home whose read failed is not taken for a home with no plan", async () => {
    const { pc, mac } = await pair();
    await setItem(mac, `${SH}.T3`, { desc: "the Mac's change" });
    const homeBefore = shared(pc);
    const side = folderSide(pc);
    const r = await syncWithHome(
      mac,
      {
        ...side,
        read: async () => undefined,
        failed: () => "the link dropped",
      },
      opts,
    );
    expect(r.plan).toBe("away");
    expect(r.line).toContain("the link dropped");
    expect(shared(pc)).toBe(homeBefore);
    // A dropped link is not a damaged plan, and it is recorded until a sync gets through (task P30.SS1.SH1.T76).
    expect(readUnreadable(mac)).toMatchObject([{ where: "home-away" }]);
    await syncWithHome(mac, side, opts);
    expect(readUnreadable(mac)).toEqual([]);
  });

  test("this checkout's .fleet-plan/plan.json, damaged, is not written over by a plan write", async () => {
    const dir = checkout("solo", plan([task(1), task(2)]));
    await setItem(dir, `${SH}.T1`, { desc: "shared" });
    const baseBefore = readFileSync(basePath(dir), "utf8");
    // A pull brought a file this fleetctl cannot read (or git left it half merged).
    const pulled = `<<<<<<< ours\n${shared(dir)}=======\n{}\n>>>>>>> theirs\n`;
    writeFileSync(sharedPlanPath(dir), pulled);
    await setItem(dir, `${SH}.T2`, { desc: "written meanwhile" });
    expect(shared(dir)).toBe(pulled);
    expect(readFileSync(basePath(dir), "utf8")).toBe(baseBefore);
    expect(item(readPlan(dir), 2)?.desc).toBe("written meanwhile");
    expect(readUnreadable(dir)[0]).toMatchObject({ where: "here" });
    expect(unreadablePlanLines(dir)[0]).toContain("plan.json");
    // Readable again (another machine's plan, one Task further): it merges with what was written meanwhile.
    const theirs = JSON.parse(baseBefore) as Plan;
    theirs.items.push(task(3, { title: "From the other machine" }));
    writeFileSync(sharedPlanPath(dir), `${JSON.stringify(theirs, null, 1)}\n`);
    const p = readPlan(dir);
    expect(item(p, 2)?.desc).toBe("written meanwhile");
    expect(item(p, 3)?.title).toBe("From the other machine");
    expect(readUnreadable(dir)).toEqual([]);
  });

  test("fleetctl sync's share with another Sector leaves a copy it cannot read alone, both ways", async () => {
    const { pc, mac } = await pair();
    await setItem(mac, `${SH}.T3`, { desc: "the Mac's change" });
    const damaged = "not a plan at all";
    writeFileSync(sharedPlanPath(pc), damaged);
    const macBefore = shared(mac);
    const r = await shareWithOther(mac, folderSide(pc), {
      machine: "mac",
      otherName: "windows",
      now: NOW,
    });
    expect(r.plan).toBe("unreadable");
    expect(r.line).toContain("plan NOT shared");
    expect(shared(pc)).toBe(damaged);
    expect(shared(mac)).toBe(macBefore);
    expect(readUnreadable(mac)[0]).toMatchObject({ where: "sector:windows" });
    // The other way: this machine's copy is the damaged one.
    const back = await shareWithOther(pc, folderSide(mac), {
      machine: "pc",
      otherName: "macos",
      now: NOW,
    });
    expect(back.plan).toBe("unreadable");
    expect(shared(pc)).toBe(damaged);
    expect(shared(mac)).toBe(macBefore);
  });

  test("a record of another machine's copy goes once that copy reads again, whichever sync reads it", async () => {
    const { pc, mac } = await pair();
    const good = shared(pc);
    writeFileSync(sharedPlanPath(pc), "not a plan at all");
    // `fleetctl sync` with the Sector `windows` records it...
    await shareWithOther(mac, folderSide(pc), {
      machine: "mac",
      otherName: "windows",
      now: NOW,
    });
    expect(readUnreadable(mac)[0]).toMatchObject({ where: "sector:windows" });
    expect(unreadablePlanLines(mac).length).toBe(1);
    // ...the copy is repaired, and the next read of it is the sync with the plan home, that same machine.
    writeFileSync(sharedPlanPath(pc), good);
    const r = await syncWithHome(mac, folderSide(pc), {
      ...opts,
      homeName: "windows",
    });
    expect(r.plan).not.toBe("unreadable");
    expect(readUnreadable(mac)).toEqual([]);
    expect(
      findDoctorFindings(mac, { fleetHome }).filter(
        (f) => f.kind === "plan-unreadable",
      ),
    ).toEqual([]);
  });

  test("a private repository: a plan file in conflict or unreadable is never added or committed", async () => {
    const dir = checkout("git", plan([task(1), task(2)]));
    const git = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      return `${r.stdout}${r.stderr}`.trim();
    };
    const rel = ".fleet-plan/v2/plan.json";
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    await setItem(dir, `${SH}.T1`, { desc: "shared" });
    expect(commitDecisions(dir).committed).toBe(true);
    // The other machine, on a newer fleetctl, adds a Task (with a value this one does not know).
    git("checkout", "-q", "-b", "theirs");
    const theirs = JSON.parse(shared(dir)) as Plan;
    theirs.items.push(
      task(3, { title: "Made on the other machine", status: "parked" }),
    );
    writeFileSync(sharedPlanPath(dir), `${JSON.stringify(theirs, null, 1)}\n`);
    git("commit", "-q", "-am", "theirs");
    git("checkout", "-q", "main");
    // This machine changes its plan too, then pulls: the merge driver cannot read their side and leaves the file
    // in conflict, holding this side's text.
    await setItem(dir, `${SH}.T2`, { desc: "ours" });
    expect(commitDecisions(dir).committed).toBe(true);
    git("config", "merge.fleet-plan-2.driver", "exit 1");
    git("merge", "--no-edit", "theirs");
    expect(git("ls-files", "-u", "--", rel)).not.toBe("");
    const head = git("rev-parse", "HEAD");
    // The next plan commit: nothing is added, nothing committed, both sides are still there.
    const c = commitDecisions(dir);
    expect(c.committed).toBe(false);
    expect(c.blocked).toBe(true);
    expect(c.line).toContain("git stopped a merge on");
    expect(c.line).toContain("remove nothing");
    expect(git("ls-files", "-u", "--", rel)).not.toBe("");
    expect(git("show", `:3:${rel}`)).toContain("Made on the other machine");
    expect(git("show", `:2:${rel}`)).toContain('"desc": "ours"');
    expect(git("rev-parse", "HEAD")).toBe(head);
    // Doctor names it, and the First Mate hears once.
    expect(readUnreadable(dir)[0]).toMatchObject({ where: "git", file: rel });
    const found = findDoctorFindings(dir, { fleetHome }).filter(
      (f) => f.kind === "plan-unreadable",
    );
    expect(found.map((f) => f.line).join("\n")).toContain(
      "plan and decisions not committed",
    );
    const said: string[] = [];
    const send = async (line: string) => {
      said.push(line);
    };
    await tellFirstMateOfUnreadable(dir, send);
    commitDecisions(dir);
    await tellFirstMateOfUnreadable(dir, send);
    expect(said.length).toBe(1);
    // No conflict, but the plan file is one this fleetctl cannot read (a pull brought a newer machine's): the same.
    git("merge", "--abort");
    const newer = `${JSON.stringify(theirs, null, 1)}\n`;
    writeFileSync(sharedPlanPath(dir), newer);
    const again = commitDecisions(dir);
    expect(again.blocked).toBe(true);
    expect(again.line).toContain("a newer FleetCommand");
    expect(again.line).toContain("remove nothing");
    expect(git("status", "--porcelain", "--", rel)).toBe(`M ${rel}`);
    expect(shared(dir)).toBe(newer);
    // Readable again: it commits, and the record goes.
    git("checkout", "--", rel);
    await setItem(dir, `${SH}.T1`, { desc: "later" });
    expect(commitDecisions(dir).committed).toBe(true);
    expect(readUnreadable(dir)).toEqual([]);
  });
});
