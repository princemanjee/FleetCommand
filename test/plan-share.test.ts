// Task P8.SS1.SH1.T90: the plan travels with the project in git. The merge (src/plan-merge.ts) is tested on its
// own; then two clones of one repository stand in for the PC and the Mac (src/plan-share.ts): sharing, the first
// meeting of two plans made apart (the migration), concurrent edits merged by git's merge driver and, with no
// driver, by `fleetctl plan sync`.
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
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { commitDecisions, DECISIONS_DIR } from "../src/decision-files.ts";
import { gitStartCount } from "../src/git-run.ts";
import { holdTask } from "../src/hold.ts";
import { mergePlans, recordGone, type SharedPlan } from "../src/plan-merge.ts";
import {
  beforeSharedPath,
  ensureMergeDriver,
  finishUnmergedPlan,
  MERGE_DRIVER,
  sharedPlanPath,
  stripConflicts,
} from "../src/plan-share.ts";
import {
  addItem,
  moveItem,
  type Plan,
  type PlanItem,
  planConflicts,
  planPath,
  readPlan,
  setItem,
  syncPlan,
  validatePlan,
} from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-planshare-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const fleetHome = join(base, "home");

const LABELS = {
  epic: "Planet",
  feature: "Space Station",
  sprint: "Ship",
  task: "Task",
  item: "Target",
};

function lvl(
  id: string,
  level: "epic" | "feature" | "sprint",
  parent: string | null,
  title = id,
): PlanItem {
  return { id, level, parent, title, status: "doing", desc: "" };
}

function task(
  id: string,
  title: string,
  extra: Partial<PlanItem> = {},
  parent = "P1.SS1.SH1",
): PlanItem {
  return {
    id,
    level: "task",
    parent,
    title,
    status: "todo",
    desc: "",
    ref: Number(id.split("T").pop()),
    after: [],
    priority: "normal",
    ...extra,
  };
}

function ship(prefix = "P1", title = "Planet one"): PlanItem[] {
  return [
    lvl(prefix, "epic", null, title),
    lvl(`${prefix}.SS1`, "feature", prefix, `${title} station`),
    lvl(`${prefix}.SS1.SH1`, "sprint", `${prefix}.SS1`, `${title} ship`),
  ];
}

function planOf(items: PlanItem[]): Plan {
  return { title: "t", project: "p", labels: LABELS, items };
}

const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";
const T3 = "P1.SS1.SH1.T3";
const T4 = "P1.SS1.SH1.T4";
const OPTS = { machine: "pc", now: "2026-12-08T12:00:00.000Z" };

const byId = (p: Plan, id: string) => p.items.find((i) => i.id === id);

describe("the merge of two plans", () => {
  const start = planOf([
    ...ship(),
    task(T1, "Build the store"),
    task(T2, "Write the docs"),
  ]);
  const edit = (p: Plan, id: string, c: Partial<PlanItem>): Plan => ({
    ...p,
    items: p.items.map((i) => (i.id === id ? { ...i, ...c } : i)),
  });

  test("changes to different fields and items both stay, with nothing listed", () => {
    const ours = edit(start, T1, { title: "Build the shared store" });
    const theirs = edit(edit(start, T1, { priority: "high" }), T2, {
      status: "doing",
    });
    const r = mergePlans(start, ours, theirs, OPTS);
    expect(byId(r.plan, T1)).toMatchObject({
      title: "Build the shared store",
      priority: "high",
    });
    expect(byId(r.plan, T2)?.status).toBe("doing");
    expect(r.added).toEqual([]);
    expect(r.plan.conflicts).toBeUndefined();
  });

  test("one field changed both ways keeps this side's value and lists the other", () => {
    const r = mergePlans(
      start,
      edit(start, T1, { title: "Ours" }),
      edit(start, T1, { title: "Theirs" }),
      OPTS,
    );
    expect(byId(r.plan, T1)?.title).toBe("Ours");
    expect(r.added).toHaveLength(1);
    expect(r.added[0]).toMatchObject({
      kind: "field",
      id: T1,
      field: "title",
      kept: "Ours",
      other: "Theirs",
      on: "pc",
    });
  });

  test("a status changed both ways keeps the further one", () => {
    const r = mergePlans(
      start,
      edit(start, T1, { status: "doing" }),
      edit(start, T1, { status: "review" }),
      OPTS,
    );
    expect(byId(r.plan, T1)?.status).toBe("review");
    expect(r.added[0]).toMatchObject({ field: "status", kept: "review" });
  });

  test("notes from both sides are all kept, oldest first", () => {
    const n = (ts: string, text: string) => ({ ts, by: "admiral", text });
    const r = mergePlans(
      start,
      edit(start, T1, { notes: [n("2026-12-08T02:00:00Z", "pc")] }),
      edit(start, T1, { notes: [n("2026-12-08T01:00:00Z", "mac")] }),
      OPTS,
    );
    expect(byId(r.plan, T1)?.notes?.map((x) => x.text)).toEqual(["mac", "pc"]);
    expect(r.added).toEqual([]);
  });

  test("two machines adding the next task under one Ship keep both: one moves to a free id", () => {
    const ours = planOf([...start.items, task(T3, "PC's new task")]);
    const theirs = planOf([
      ...start.items,
      task(T3, "Mac's new task"),
      task(T4, "Mac's follow-up", { after: [T3] }),
    ]);
    const r = mergePlans(start, ours, theirs, OPTS);
    expect(validatePlan(stripConflicts(r.plan))).toEqual([]);
    // T3 on the PC (subtree 1) and T3 on the Mac (subtree 1): a tie moves the incoming one.
    expect(byId(r.plan, T3)?.title).toBe("PC's new task");
    const moved = r.plan.items.find((i) => i.title === "Mac's new task");
    expect(moved?.id).toBe("P1.SS1.SH1.T5");
    // The Mac's follow-up still follows its own task.
    expect(byId(r.plan, T4)?.after).toEqual(["P1.SS1.SH1.T5"]);
    expect(r.renamed).toEqual([
      { from: T3, to: "P1.SS1.SH1.T5", side: "theirs" },
    ]);
    expect(r.added[0]).toMatchObject({
      kind: "renumbered",
      id: "P1.SS1.SH1.T5",
      other: T3,
    });
  });

  test("removed on one side (and recorded there) and untouched on the other goes; removed and changed is kept and listed", () => {
    const left = planOf(start.items.filter((i) => i.id !== T2));
    const ours = { ...left, conflicts: recordGone(start, left, [], OPTS) };
    const theirs = edit(start, T1, { desc: "more" });
    const gone = mergePlans(start, ours, theirs, OPTS);
    expect(byId(gone.plan, T2)).toBeUndefined();
    expect(byId(gone.plan, T1)?.desc).toBe("more");
    const kept = mergePlans(
      start,
      ours,
      edit(start, T2, { status: "doing" }),
      OPTS,
    );
    expect(byId(kept.plan, T2)?.status).toBe("doing");
    expect(kept.added[0]).toMatchObject({ kind: "removed", id: T2 });
  });

  test("with no base (the migration) every item of both plans is kept and disagreements are listed", () => {
    // The PC: one small Planet P1, and its docs work as P2. The Mac: a big P1 that is other work, and the docs as P3.
    const pc = planOf([
      ...ship("P1", "PC tools"),
      task(T1, "PC task"),
      ...ship("P2", "Docs"),
      task("P2.SS1.SH1.T1", "Write the manual", {}, "P2.SS1.SH1"),
    ]);
    const mac = planOf([
      ...ship("P1", "Gambit"),
      task(T1, "Fighter one", { status: "done" }),
      task(T2, "Fighter two"),
      task(T3, "Fighter three"),
      ...ship("P3", "Docs"),
      task("P3.SS1.SH1.T1", "Write the manual", {}, "P3.SS1.SH1"),
    ]);
    const r = mergePlans(undefined, pc, mac, OPTS);
    expect(validatePlan(stripConflicts(r.plan))).toEqual([]);
    // Nothing lost: 4 + 6 + 4 items, and no item of either plan is missing.
    expect(r.plan.items).toHaveLength(pc.items.length + mac.items.length);
    for (const i of [...pc.items, ...mac.items])
      expect(r.plan.items.some((m) => m.title === i.title)).toBe(true);
    // The Mac's P1 has the bigger subtree, so it keeps P1; the PC's P1 moves with everything under it.
    expect(byId(r.plan, "P1")?.title).toBe("Gambit");
    expect(byId(r.plan, T1)?.status).toBe("done");
    const pcPlanet = r.plan.items.find((i) => i.title === "PC tools");
    expect(pcPlanet?.id).toBe("P4");
    expect(byId(r.plan, "P4.SS1.SH1.T1")?.title).toBe("PC task");
    expect(byId(r.plan, "P4.SS1.SH1.T1")?.parent).toBe("P4.SS1.SH1");
    expect(r.renamed).toEqual([{ from: "P1", to: "P4", side: "ours" }]);
    // The docs work under two ids is listed as a possible duplicate, both kept.
    const dup = r.added.filter((c) => c.kind === "duplicate");
    expect(dup.some((c) => c.id === "P2" && c.other === "P3")).toBe(true);
  });

  test("the same item on both sides with no base is merged field by field", () => {
    const pc = planOf([...ship(), task(T1, "Build", { status: "doing" })]);
    const mac = planOf([
      ...ship(),
      task(T1, "Build", { status: "done", priority: "high" }),
    ]);
    const r = mergePlans(undefined, pc, mac, OPTS);
    expect(r.plan.items).toHaveLength(4);
    // The further status wins; any other field keeps this side's value; both are listed.
    expect(byId(r.plan, T1)).toMatchObject({
      status: "done",
      priority: "normal",
    });
    expect(r.added.map((c) => [c.field, c.other])).toEqual([
      ["status", "doing"],
      ["priority", "high"],
    ]);
  });

  test("conflicts cleared on one side stay cleared", () => {
    const c = {
      at: "x",
      on: "pc",
      kind: "field" as const,
      id: T1,
      line: "l",
    };
    const b: SharedPlan = { ...start, conflicts: [c] };
    const r = mergePlans(b, { ...start }, { ...start, conflicts: [c] }, OPTS);
    expect(r.plan.conflicts).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Two machines

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function gitTry(cwd: string, ...args: string[]) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

/** The merge driver as git runs it, from this source checkout. */
function useDriver(dir: string): void {
  const bun = process.execPath.replace(/\\/g, "/");
  const cli = join(import.meta.dir, "..", "src", "cli.ts").replace(/\\/g, "/");
  for (const name of [MERGE_DRIVER, `${MERGE_DRIVER}-2`])
    git(
      dir,
      "config",
      `merge.${name}.driver`,
      `"${bun}" "${cli}" plan merge-driver %O %A %B`,
    );
}

function machine(dir: string, p: Plan | undefined): string {
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  commission(dir, { fleetHome });
  mkdirSync(join(dir, ".fleet", "ledger"), { recursive: true });
  if (p !== undefined)
    writeFileSync(planPath(dir), `${JSON.stringify(p, null, 1)}\n`);
  return dir;
}

let n = 0;
function fleet(
  pcPlan: Plan | undefined,
  macPlan: Plan | undefined,
): { pc: string; mac: string; origin: string } {
  n++;
  const origin = join(base, `origin${n}.git`);
  const seed = join(base, `seed${n}`);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", seed);
  git(seed, "config", "user.name", "Test");
  git(seed, "config", "user.email", "test@example.invalid");
  writeFileSync(join(seed, "README.md"), "x\n");
  git(seed, "add", "README.md");
  git(seed, "commit", "-q", "-m", "start");
  git(seed, "push", "-q", origin, "main");
  const pc = join(base, `pc${n}`);
  const mac = join(base, `mac${n}`);
  git(base, "clone", "-q", origin, pc);
  git(base, "clone", "-q", origin, mac);
  return { pc: machine(pc, pcPlan), mac: machine(mac, macPlan), origin };
}

/** What the background commit does: commit the shared folders, then push. */
function commitAndPush(dir: string): void {
  expect(commitDecisions(dir).committed).toBe(true);
  git(dir, "push", "-q", "origin", "main");
}

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Neither plan file has a merge driver (the shared one's is named `-2`): git merges both as text. */
const noDriver = (dir: string) => {
  for (const name of [MERGE_DRIVER, `${MERGE_DRIVER}-2`])
    gitTry(dir, "config", "--remove-section", `merge.${name}`);
};

describe("one plan on every machine", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.FLEETCTL_NO_SHARED_PLAN;
    delete process.env.FLEETCTL_NO_SHARED_PLAN;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.FLEETCTL_NO_SHARED_PLAN;
    else process.env.FLEETCTL_NO_SHARED_PLAN = saved;
  });

  const startPlan = () =>
    planOf([...ship(), task(T1, "Build the store"), task(T2, "Write docs")]);

  test("with nothing to merge or set up, git is started once for each question", async () => {
    const { pc, mac } = fleet(undefined, undefined);
    let before = gitStartCount();
    expect(await finishUnmergedPlan(pc)).toBeUndefined();
    expect(gitStartCount() - before).toBe(1);

    // No driver yet: one read of both, then each one's command and name.
    before = gitStartCount();
    ensureMergeDriver(pc);
    expect(gitStartCount() - before).toBe(5);
    // Both drivers already right: the one read says so.
    for (const name of [MERGE_DRIVER, `${MERGE_DRIVER}-2`])
      git(
        mac,
        "config",
        `merge.${name}.driver`,
        git(pc, "config", "--get", `merge.${name}.driver`),
      );
    before = gitStartCount();
    ensureMergeDriver(mac);
    expect(gitStartCount() - before).toBe(1);
  });

  test("a plan write shares the plan in .fleet-plan/ and the commit holds only it", async () => {
    const { pc } = fleet(startPlan(), undefined);
    writeFileSync(join(pc, "other.txt"), "mine\n");
    git(pc, "add", "other.txt");
    await setItem(pc, T1, { title: "Build the shared store" });
    const shared = JSON.parse(readFileSync(sharedPlanPath(pc), "utf8"));
    expect(byId(shared, T1)?.title).toBe("Build the shared store");
    expect(
      readFileSync(join(pc, ".fleet-plan", ".gitattributes"), "utf8"),
    ).toBe("plan.json merge=fleet-plan\n");
    expect(
      git(pc, "config", "--get", `merge.${MERGE_DRIVER}.driver`),
    ).toContain("plan merge-driver %O %A %B");
    const c = commitDecisions(pc);
    expect(c.committed).toBe(true);
    expect(c.line).toContain("Plan: shared");
    expect(
      git(pc, "show", "--name-only", "--format=", "HEAD").split("\n").sort(),
    ).toEqual([
      ".fleet-plan/.gitattributes",
      ".fleet-plan/plan.json",
      ".fleet-plan/v2/.gitattributes",
      ".fleet-plan/v2/plan.json",
    ]);
    expect(git(pc, "diff", "--cached", "--name-only")).toBe("other.txt");
    // The next change names the item it changed.
    await moveItem(pc, T2, "start");
    expect(commitDecisions(pc).line).toContain(`Plan: ${T2}`);
  });

  test("a shared plan over 1 MB is read back from git whole (FleetCommand's is)", async () => {
    const many = Array.from({ length: 400 }, (_, i) =>
      task(`P1.SS1.SH1.T${i + 1}`, `Task ${i + 1}`, { desc: "x".repeat(3000) }),
    );
    const { pc } = fleet(planOf([...ship(), ...many]), undefined);
    await syncPlan(pc);
    expect(readFileSync(sharedPlanPath(pc), "utf8").length).toBeGreaterThan(
      1024 * 1024,
    );
    expect(commitDecisions(pc).committed).toBe(true);
    await setItem(pc, "P1.SS1.SH1.T7", { title: "Changed" });
    // The subject names the one item changed: HEAD's copy was read whole.
    expect(commitDecisions(pc).line).toContain("Plan: P1.SS1.SH1.T7");
  });

  test("a machine with no plan of its own reads the shared one after a pull", async () => {
    const { pc, mac } = fleet(startPlan(), undefined);
    await syncPlan(pc);
    commitAndPush(pc);
    expect(readPlan(mac)).toBeUndefined();
    git(mac, "pull", "-q", "--no-rebase", "origin", "main");
    expect(readPlan(mac)?.items.map((i) => i.id)).toEqual(
      startPlan().items.map((i) => i.id),
    );
    // The read stored it here too.
    expect(existsSync(planPath(mac))).toBe(true);
  });

  test("the migration: two plans made apart meet, nothing is lost, and the conflicts are listed", async () => {
    const pcPlan = planOf([
      ...ship("P1", "PC tools"),
      task(T1, "PC task"),
      ...ship("P2", "Docs"),
    ]);
    const macPlan = planOf([
      ...ship("P1", "Gambit"),
      task(T1, "Fighter one", { status: "doing" }),
      task(T2, "Fighter two"),
      ...ship("P3", "Docs"),
    ]);
    const { pc, mac } = fleet(pcPlan, macPlan);
    await syncPlan(pc); // the PC shares first
    commitAndPush(pc);
    git(mac, "pull", "-q", "--no-rebase", "origin", "main");
    const r = await run("plan", "sync", "--root", mac);
    expect(r.code).toBe(0);
    const merged = readPlan(mac) as Plan;
    expect(merged.items).toHaveLength(
      pcPlan.items.length + macPlan.items.length,
    );
    expect(byId(merged, "P1")?.title).toBe("Gambit");
    expect(byId(merged, T1)?.status).toBe("doing");
    // The Mac's own plan from before is kept.
    expect(
      JSON.parse(readFileSync(beforeSharedPath(mac), "utf8")).items,
    ).toHaveLength(macPlan.items.length);
    const list = await run("plan", "conflicts", "--root", mac);
    expect(list.out).toContain("[renumbered]");
    expect(list.out).toContain("[duplicate]");
    // The shared file says the same, and the PC gets it with the next pull.
    commitAndPush(mac);
    git(pc, "pull", "-q", "--no-rebase", "origin", "main");
    expect(readPlan(pc)?.items).toEqual(merged.items);
    expect(planConflicts(pc).length).toBe(planConflicts(mac).length);
    // Cleared once, cleared everywhere.
    const cleared = await run(
      "plan",
      "conflicts",
      "--clear",
      "all",
      "--root",
      pc,
    );
    expect(cleared.out).toContain("cleared");
    expect(planConflicts(pc)).toEqual([]);
  });

  test("concurrent edits on two machines merge in a normal pull without losing either", async () => {
    const { pc, mac } = fleet(startPlan(), undefined);
    await syncPlan(pc);
    commitAndPush(pc);
    git(mac, "pull", "-q", "--no-rebase", "origin", "main");
    expect(readPlan(mac)?.items).toHaveLength(5);
    useDriver(pc);
    useDriver(mac);
    // Both change the plan: the PC renames T1 and adds a task; the Mac starts T2 and adds a task too.
    await setItem(pc, T1, { title: "Build the shared store" });
    await addItem(pc, {
      level: "task",
      parent: "P1.SS1.SH1",
      title: "PC's task",
    });
    await moveItem(mac, T2, "start");
    await addItem(mac, {
      level: "task",
      parent: "P1.SS1.SH1",
      title: "Mac's task",
    });
    commitAndPush(pc);
    expect(commitDecisions(mac).committed).toBe(true);
    // The Mac's push is refused (the PC pushed first); a normal pull merges with the driver.
    const pull = gitTry(
      mac,
      "pull",
      "--no-rebase",
      "--no-edit",
      "origin",
      "main",
    );
    expect(pull.status).toBe(0);
    expect(git(mac, "status", "--porcelain", "--", ".fleet-plan")).toBe("");
    const p = readPlan(mac) as Plan;
    expect(byId(p, T1)?.title).toBe("Build the shared store");
    expect(byId(p, T2)?.status).toBe("doing");
    const titles = p.items.map((i) => i.title);
    expect(titles).toContain("PC's task");
    expect(titles).toContain("Mac's task");
    expect(new Set(p.items.map((i) => i.id)).size).toBe(p.items.length);
    // One plan on both machines after the Mac pushes and the PC pulls.
    git(mac, "push", "-q", "origin", "main");
    git(pc, "pull", "-q", "--no-rebase", "origin", "main");
    expect(readPlan(pc)?.items).toEqual(p.items);
    expect(byId(readPlan(pc) as Plan, T3)?.title).toBe(byId(p, T3)?.title);
  });

  test("with no merge driver, plan sync finishes the merge git stopped on", async () => {
    const { pc, mac } = fleet(startPlan(), undefined);
    await syncPlan(pc);
    commitAndPush(pc);
    git(mac, "pull", "-q", "--no-rebase", "origin", "main");
    readPlan(mac);
    for (const d of [pc, mac]) noDriver(d);
    // A checkout fleetctl never configured: git's own text merge.
    // Both add a task at the end of the list: git's text merge stops there.
    await setItem(pc, T1, { title: "PC title" });
    await addItem(pc, {
      level: "task",
      parent: "P1.SS1.SH1",
      title: "PC's task",
    });
    await setItem(mac, T2, { title: "Mac title" });
    await addItem(mac, {
      level: "task",
      parent: "P1.SS1.SH1",
      title: "Mac's task",
    });
    for (const d of [pc, mac]) noDriver(d);
    commitAndPush(pc);
    expect(commitDecisions(mac).committed).toBe(true);
    const pull = gitTry(
      mac,
      "pull",
      "--no-rebase",
      "--no-edit",
      "origin",
      "main",
    );
    expect(pull.status, pull.stdout + pull.stderr).not.toBe(0); // git's own text merge stops on the file
    const line = await finishUnmergedPlan(mac);
    expect(line).toContain("the merge is committed");
    const p = readPlan(mac) as Plan;
    expect(byId(p, T1)?.title).toBe("PC title");
    expect(byId(p, T2)?.title).toBe("Mac title");
    const titles = p.items.map((i) => i.title);
    expect(titles).toContain("PC's task");
    expect(titles).toContain("Mac's task");
    expect(git(mac, "status", "--porcelain", "--", ".fleet-plan")).toBe("");
    expect(git(mac, "log", "-1", "--format=%P").split(" ")).toHaveLength(2);
  });

  test("a plan write made while git's merge is unfinished is kept when plan sync finishes it (P10.SS1.SH1.T174)", async () => {
    const { pc, mac } = fleet(startPlan(), undefined);
    await syncPlan(pc);
    commitAndPush(pc);
    git(mac, "pull", "-q", "--no-rebase", "origin", "main");
    readPlan(mac);
    for (const d of [pc, mac]) noDriver(d);
    await setItem(pc, T1, { title: "PC title" });
    await addItem(pc, { level: "task", parent: "P1.SS1.SH1", title: "PC's" });
    await setItem(mac, T2, { title: "Mac title" });
    await addItem(mac, { level: "task", parent: "P1.SS1.SH1", title: "Mac's" });
    for (const d of [pc, mac]) noDriver(d);
    commitAndPush(pc);
    expect(commitDecisions(mac).committed).toBe(true);
    const pull = gitTry(
      mac,
      "pull",
      "--no-rebase",
      "--no-edit",
      "origin",
      "main",
    );
    expect(pull.status, pull.stdout + pull.stderr).not.toBe(0);
    // A plan command runs before the merge is finished: it writes the shared file over git's half-merged text.
    const late = await addItem(mac, {
      level: "task",
      parent: "P1.SS1.SH1",
      title: "Made during the merge",
    });
    const line = await finishUnmergedPlan(mac);
    expect(line).toContain("the merge is committed");
    const p = readPlan(mac) as Plan;
    const titles = p.items.map((i) => i.title);
    expect(titles).toContain("Made during the merge");
    expect(titles).toContain("PC's");
    expect(titles).toContain("Mac's");
    expect(byId(p, T1)?.title).toBe("PC title");
    expect(byId(p, T2)?.title).toBe("Mac title");
    expect(late.id).toBeDefined();
  });

  test("a decision whose task moved in the merge moves its decision file too", async () => {
    // Both machines add a task T3 apart; the Mac holds a decision on its own. The PC's T3 has two Targets, so the
    // Mac's T3 (with its decision) has the smaller subtree and moves.
    const { pc, mac } = fleet(startPlan(), undefined);
    await syncPlan(pc);
    commitAndPush(pc);
    git(mac, "pull", "-q", "--no-rebase", "origin", "main");
    readPlan(mac);
    useDriver(pc);
    useDriver(mac);
    await addItem(pc, {
      level: "task",
      parent: "P1.SS1.SH1",
      title: "PC's task",
    });
    await addItem(pc, { level: "item", parent: T3, title: "Target one" });
    await addItem(pc, { level: "item", parent: T3, title: "Target two" });
    await addItem(mac, {
      level: "task",
      parent: "P1.SS1.SH1",
      title: "Mac's task",
    });
    const opts = [
      { text: "Files", recommended: true, reason: "Simple" },
      { text: "Database", recommended: false, reason: "Queryable" },
    ];
    await holdTask(
      mac,
      { origin: T3, prompt: "Mac's question?", options: opts, reasons: "r" },
      { machine: "mac" },
    );
    commitAndPush(pc);
    expect(commitDecisions(mac).committed).toBe(true);
    expect(
      gitTry(mac, "pull", "--no-rebase", "--no-edit", "origin", "main").status,
    ).toBe(0);
    const r = await run("plan", "sync", "--root", mac);
    expect(r.code).toBe(0);
    const p = readPlan(mac) as Plan;
    const macTask = p.items.find((i) => i.title === "Mac's task") as PlanItem;
    expect(macTask.id).not.toBe(T3);
    const d = p.items.find((i) => i.hold?.prompt === "Mac's question?");
    expect(d?.hold?.origin).toBe(macTask.id);
    expect(d?.id.startsWith(`${macTask.id}.D`)).toBe(true);
    expect(existsSync(join(mac, DECISIONS_DIR, `${d?.id}.json`))).toBe(true);
    expect(existsSync(join(mac, DECISIONS_DIR, `${T3}.D1.json`))).toBe(false);
  });
});
